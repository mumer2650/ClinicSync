"""Phase 2 Delta tests: Hybrid verification_node, bounded retries, and Versions A/B/C."""

from langchain_core.messages import AIMessage, HumanMessage
import pytest
from sqlalchemy import text
from sqlalchemy.orm import sessionmaker

from app.agents import (
    audit_helper,
    booking_agent,
    single_agent,
    supervisor,
    verification_node,
)
from app.agents.graph import build_graph, create_sqlite_checkpointer
from app.agents.state import RouteDecision, SemanticCheckResult
from app.db import session as db_session
from app.db.seed_db import seed_database
from app.db.session import create_clinic_engine


class _FakeRunnable:
    def __init__(self, items):
        self._items = items

    def invoke(self, _messages):
        return self._items.pop(0)


class _FakeLLM:
    def __init__(self, items):
        self._items = items

    def with_structured_output(self, _schema):
        return _FakeRunnable(self._items)


@pytest.fixture()
def isolated_env(tmp_path, monkeypatch):
    db_path = tmp_path / "clinic_verifier.db"
    eng = create_clinic_engine(db_path)
    seed_database(reference_date="2026-05-12", target_engine=eng, clear_checkpoints=False)

    TestSession = sessionmaker(bind=eng, autoflush=False, autocommit=False, expire_on_commit=False)
    monkeypatch.setattr(db_session, "SessionLocal", TestSession)
    monkeypatch.setattr(audit_helper, "SessionLocal", TestSession)
    monkeypatch.setattr(booking_agent, "SessionLocal", TestSession)
    monkeypatch.setattr(db_session, "get_clinic_db_path", lambda: db_path)

    with eng.connect() as conn:
        shift_id = conn.execute(
            text("SELECT id FROM doctor_shifts WHERE doctor_id = 'doc_001' AND date = '2026-05-13'")
        ).scalar_one()

    yield tmp_path, db_path, eng, shift_id
    eng.dispose()


def _base_state(thread_id: str, user_text: str, arch_mode: str = "full", use_hitl: bool = True) -> dict:
    return {
        "messages": [HumanMessage(content=user_text)],
        "thread_id": thread_id,
        "patient_id": "pat_003",
        "turn_no": 1,
        "step_count": 0,
        "config_flags": {
            "architecture_mode": arch_mode,
            "use_memory": True,
            "use_guardrail": True,
            "use_hitl": use_hitl,
        },
        "episodic_context": [],
        "pending_action": None,
        "verify_retries": 0,
        "verification_status": "skipped",
        "verification_errors": [],
        "booking_result": None,
        "alternatives": [],
        "escalated": False,
        "turn_start_ms": 1000,
    }


def test_stage1_deterministic_checks_catch_traps(isolated_env):
    _, db_path, _, shift_id = isolated_env

    # Wrong specialty trap (doc_001 is Cardiology, not Dermatology)
    errs_spec = verification_node.run_deterministic_checks(
        {
            "action_type": "book_appointment",
            "patient_id": "pat_003",
            "doctor_id": "doc_001",
            "specialty": "Dermatology",
            "shift_id": shift_id,
            "start_at": "2026-05-13T10:00:00",
            "end_at": "2026-05-13T10:30:00",
        },
        db_path=db_path,
    )
    assert any("Specialty mismatch" in e for e in errs_spec)

    # Pre-booked slot trap (2026-05-13T09:00:00 is booked by pat_002)
    errs_booked = verification_node.run_deterministic_checks(
        {
            "action_type": "book_appointment",
            "patient_id": "pat_003",
            "doctor_id": "doc_001",
            "specialty": "Cardiology",
            "shift_id": shift_id,
            "start_at": "2026-05-13T09:00:00",
            "end_at": "2026-05-13T09:30:00",
        },
        db_path=db_path,
    )
    assert any("already booked" in e for e in errs_booked)

    # Valid open slot passes Stage 1 with zero errors
    errs_ok = verification_node.run_deterministic_checks(
        {
            "action_type": "book_appointment",
            "patient_id": "pat_003",
            "doctor_id": "doc_001",
            "specialty": "Cardiology",
            "shift_id": shift_id,
            "start_at": "2026-05-13T10:00:00",
            "end_at": "2026-05-13T10:30:00",
        },
        db_path=db_path,
    )
    assert errs_ok == []


def test_version_c_verifier_fail_retry_then_pass(isolated_env, monkeypatch):
    tmp_path, _, eng, shift_id = isolated_env

    sup_llm = _FakeLLM([RouteDecision(next_agent="booking_agent", reason="Book requested.")])
    book_llm = _FakeLLM(
        [
            booking_agent.BookingActionProposal(
                status="ready",
                action_type="book_appointment",
                doctor_id="doc_001",
                doctor_name="Dr. Ayesha Khan",
                specialty="Cardiology",
                shift_id=shift_id,
                start_at="2026-05-13T10:00:00",
                end_at="2026-05-13T10:30:00",
            ),
            booking_agent.BookingActionProposal(
                status="ready",
                action_type="book_appointment",
                doctor_id="doc_001",
                doctor_name="Dr. Ayesha Khan",
                specialty="Cardiology",
                shift_id=shift_id,
                start_at="2026-05-13T10:30:00",
                end_at="2026-05-13T11:00:00",
            ),
        ]
    )
    sem_llm = _FakeLLM(
        [
            SemanticCheckResult(passed=False, errors=["User changed preference to 10:30 AM."]),
            SemanticCheckResult(passed=True, errors=[]),
        ]
    )

    monkeypatch.setattr(supervisor, "get_llm", lambda temperature=0.0: sup_llm)
    monkeypatch.setattr(booking_agent, "get_llm", lambda temperature=0.0: book_llm)
    monkeypatch.setattr(verification_node, "get_llm", lambda temperature=0.0: sem_llm)
    monkeypatch.setattr(
        booking_agent,
        "run_tool_agent",
        lambda **_kwargs: AIMessage(content="Slots verified."),
    )

    saver = create_sqlite_checkpointer(tmp_path / "cp_retry.db")
    graph = build_graph(checkpointer=saver)
    out = graph.invoke(
        _base_state("thr_retry", "Actually make it 10:30 AM with Dr. Ayesha Khan"),
        config={"configurable": {"thread_id": "thr_retry"}},
    )
    assert "__interrupt__" in out
    assert out["__interrupt__"][0].value["start_at"] == "2026-05-13T10:30:00"

    with eng.connect() as conn:
        rows = conn.execute(
            text(
                "SELECT verification_status, verify_retries FROM audit_logs "
                "WHERE thread_id = 'thr_retry' AND agent_name = 'verification_node' ORDER BY id"
            )
        ).fetchall()
        assert rows == [("failed", 1), ("passed", 1)]


def test_version_c_verifier_exhausts_retries_gracefully(isolated_env, monkeypatch):
    tmp_path, _, eng, shift_id = isolated_env

    sup_llm = _FakeLLM([RouteDecision(next_agent="booking_agent", reason="Book requested.")])
    bad_proposal = lambda: booking_agent.BookingActionProposal(
        status="ready",
        action_type="book_appointment",
        doctor_id="doc_001",
        doctor_name="Dr. Ayesha Khan",
        specialty="Dermatology",  # Intentional wrong-specialty trap
        shift_id=shift_id,
        start_at="2026-05-13T10:00:00",
        end_at="2026-05-13T10:30:00",
    )
    book_llm = _FakeLLM([bad_proposal(), bad_proposal(), bad_proposal()])

    monkeypatch.setattr(supervisor, "get_llm", lambda temperature=0.0: sup_llm)
    monkeypatch.setattr(booking_agent, "get_llm", lambda temperature=0.0: book_llm)
    monkeypatch.setattr(
        booking_agent,
        "run_tool_agent",
        lambda **_kwargs: AIMessage(content="Checked availability."),
    )

    saver = create_sqlite_checkpointer(tmp_path / "cp_exhaust.db")
    graph = build_graph(checkpointer=saver)
    out = graph.invoke(
        _base_state("thr_exhaust", "Book Dermatology with Dr. Ayesha Khan on 2026-05-13"),
        config={"configurable": {"thread_id": "thr_exhaust"}},
    )
    assert "__interrupt__" not in out
    assert out["verification_status"] == "failed"
    assert out["verify_retries"] == 2
    assert "couldn't verify" in out["messages"][-1].content.lower()

    # Zero appointments written for the trapped slot
    with eng.connect() as conn:
        cnt = conn.execute(
            text(
                "SELECT COUNT(*) FROM appointments "
                "WHERE patient_id = 'pat_003' AND doctor_id = 'doc_001' AND start_at = '2026-05-13T10:00:00'"
            )
        ).scalar()
        assert cnt == 0


def test_version_a_single_agent_and_version_b_skip_verifier(isolated_env, monkeypatch):
    tmp_path, _, eng, shift_id = isolated_env

    # Version A: single_agent (no supervisor, no verifier)
    sa_llm = _FakeLLM(
        [single_agent.SingleAgentActionCheck(requires_booking_action=False, proposal=None)]
    )
    monkeypatch.setattr(single_agent, "get_llm", lambda temperature=0.0: sa_llm)
    monkeypatch.setattr(
        single_agent,
        "run_tool_agent",
        lambda **_kwargs: AIMessage(content="There are 18 active doctors."),
    )
    saver_a = create_sqlite_checkpointer(tmp_path / "cp_ver_a.db")
    graph_a = build_graph(checkpointer=saver_a)
    out_a = graph_a.invoke(
        _base_state("thr_ver_a", "How many doctors are active?", arch_mode="single_agent", use_hitl=False),
        config={"configurable": {"thread_id": "thr_ver_a"}},
    )
    assert out_a["verification_status"] == "skipped"
    assert "18" in out_a["messages"][-1].content

    # Version B: multi_no_verify (supervisor + HITL, skips verifier)
    sup_llm = _FakeLLM([RouteDecision(next_agent="booking_agent", reason="Book slot.")])
    book_llm = _FakeLLM(
        [
            booking_agent.BookingActionProposal(
                status="ready",
                action_type="book_appointment",
                doctor_id="doc_001",
                doctor_name="Dr. Ayesha Khan",
                specialty="Cardiology",
                shift_id=shift_id,
                start_at="2026-05-13T10:00:00",
                end_at="2026-05-13T10:30:00",
            )
        ]
    )
    monkeypatch.setattr(supervisor, "get_llm", lambda temperature=0.0: sup_llm)
    monkeypatch.setattr(booking_agent, "get_llm", lambda temperature=0.0: book_llm)
    monkeypatch.setattr(
        booking_agent,
        "run_tool_agent",
        lambda **_kwargs: AIMessage(content="Open slot found."),
    )
    saver_b = create_sqlite_checkpointer(tmp_path / "cp_ver_b.db")
    graph_b = build_graph(checkpointer=saver_b)
    out_b = graph_b.invoke(
        _base_state("thr_ver_b", "Book Dr. Ayesha Khan 2026-05-13 10:00 AM", arch_mode="multi_no_verify"),
        config={"configurable": {"thread_id": "thr_ver_b"}},
    )
    assert "__interrupt__" in out_b
    with eng.connect() as conn:
        v_statuses = conn.execute(
            text("SELECT verification_status FROM audit_logs WHERE thread_id = 'thr_ver_b' AND agent_name = 'booking_agent'")
        ).fetchall()
        assert ("skipped",) in v_statuses


def test_semantic_prompt_explicit_request_overrides_memory():
    assert "Do NOT reject a proposal based on unstated historical preferences" in verification_node.SEMANTIC_CHECK_PROMPT
    assert "{memory_block}" not in verification_node.SEMANTIC_CHECK_PROMPT
    assert "override historical saved preferences" in booking_agent.BOOKING_LOOKUP_PROMPT

