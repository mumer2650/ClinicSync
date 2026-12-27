"""Phase 4 tests: HITL interrupt/resume, episodic memory gating, and audit continuity."""

from langchain_core.messages import AIMessage, HumanMessage
from langgraph.types import Command
import pytest
from sqlalchemy import text
from sqlalchemy.orm import Session, sessionmaker

from app.agents import audit_helper, booking_agent, supervisor, verification_node
from app.agents.graph import build_graph, create_sqlite_checkpointer
from app.agents.state import RouteDecision, SemanticCheckResult
from app.db import session as db_session
from app.db.seed_db import seed_database
from app.db.session import create_clinic_engine
from app.tools.memory_tools import get_patient_memory, upsert_preference


@pytest.fixture()
def isolated_env(tmp_path, monkeypatch):
    db_path = tmp_path / "clinic_p4.db"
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

    yield tmp_path, db_path, eng, TestSession, shift_id
    eng.dispose()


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


def _setup_booking_mocks(monkeypatch, shift_id: int):
    sup_llm = _FakeLLM(
        [
            RouteDecision(next_agent="booking_agent", reason="User wants to book an appointment."),
            RouteDecision(next_agent="FINISH", reason="Booking step complete.", final_response="Done!"),
        ]
    )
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
                urgency="routine",
                visit_reason="Routine cardiology follow-up",
            )
        ]
    )
    monkeypatch.setattr(supervisor, "get_llm", lambda temperature=0.0: sup_llm)
    monkeypatch.setattr(booking_agent, "get_llm", lambda temperature=0.0: book_llm)
    monkeypatch.setattr(
        verification_node,
        "get_llm",
        lambda temperature=0.0: _FakeLLM([SemanticCheckResult(passed=True, errors=[])]),
    )
    monkeypatch.setattr(
        booking_agent,
        "run_tool_agent",
        lambda **_kwargs: AIMessage(content=f"Slot 2026-05-13T10:00:00 open in shift {shift_id}."),
    )


def _initial_state(thread_id: str, patient_id: str = "pat_001", use_hitl: bool = True) -> dict:
    return {
        "messages": [HumanMessage(content="Book me with Dr. Ayesha Khan on 2026-05-13 at 10:00 AM")],
        "thread_id": thread_id,
        "patient_id": patient_id,
        "turn_no": 1,
        "step_count": 0,
        "config_flags": {"use_memory": True, "use_guardrail": True, "use_hitl": use_hitl},
        "episodic_context": [],
        "pending_action": None,
        "booking_result": None,
        "alternatives": [],
        "escalated": False,
        "turn_start_ms": 1000,
    }


def test_hitl_approve_commits_booking_updates_memory_and_audit(isolated_env, monkeypatch):
    tmp_path, db_path, eng, _, shift_id = isolated_env
    _setup_booking_mocks(monkeypatch, shift_id)

    saver = create_sqlite_checkpointer(tmp_path / "cp_approve.db")
    graph = build_graph(checkpointer=saver)
    cfg = {"configurable": {"thread_id": "thr_approve"}}

    paused = graph.invoke(_initial_state("thr_approve", patient_id="pat_003", use_hitl=True), config=cfg)
    assert "__interrupt__" in paused
    assert paused["__interrupt__"][0].value["action_type"] == "book_appointment"

    # While paused: zero rows written to appointments
    with eng.connect() as conn:
        cnt = conn.execute(
            text("SELECT COUNT(*) FROM appointments WHERE patient_id = 'pat_003' AND start_at = '2026-05-13T10:00:00'")
        ).scalar()
        assert cnt == 0

    # Resume with approval
    resumed = graph.invoke(Command(resume={"approved": True, "user_note": None}), config=cfg)
    assert "__interrupt__" not in resumed
    assert resumed["booking_result"]["status"] == "confirmed"
    assert resumed["booking_result"]["created_by"] == "agent"

    # Memory updated only after confirmed booking
    memories = get_patient_memory("pat_003", db_path=db_path)
    assert any(m["pref_key"] == "preferred_doctor_id" and m["pref_value"] == "doc_001" for m in memories)

    # Audit logs have pending -> approved on the same turn_no=1
    with eng.connect() as conn:
        decisions = conn.execute(
            text("SELECT hitl_decision, sql_query_type, turn_no FROM audit_logs WHERE thread_id = 'thr_approve' ORDER BY id")
        ).fetchall()
        assert ("pending", "NONE", 1) in decisions
        assert ("approved", "WRITE", 1) in decisions


def test_hitl_reject_blocks_write_and_suggests_alternatives(isolated_env, monkeypatch):
    tmp_path, db_path, eng, _, shift_id = isolated_env
    _setup_booking_mocks(monkeypatch, shift_id)

    saver = create_sqlite_checkpointer(tmp_path / "cp_reject.db")
    graph = build_graph(checkpointer=saver)
    cfg = {"configurable": {"thread_id": "thr_reject"}}

    paused = graph.invoke(_initial_state("thr_reject", patient_id="pat_004", use_hitl=True), config=cfg)
    assert "__interrupt__" in paused

    resumed = graph.invoke(Command(resume={"approved": False, "user_note": "Too early"}), config=cfg)
    assert resumed["booking_result"] is None
    assert len(resumed["alternatives"]) >= 1

    with eng.connect() as conn:
        cnt = conn.execute(
            text("SELECT COUNT(*) FROM appointments WHERE patient_id = 'pat_004' AND start_at = '2026-05-13T10:00:00'")
        ).scalar()
        assert cnt == 0

        decisions = conn.execute(
            text("SELECT hitl_decision, sql_query_type, turn_no FROM audit_logs WHERE thread_id = 'thr_reject' ORDER BY id")
        ).fetchall()
        assert ("pending", "NONE", 1) in decisions
        assert ("rejected", "NONE", 1) in decisions

    # Memory must NOT be written on rejection
    memories = get_patient_memory("pat_004", db_path=db_path)
    assert not any(m["pref_key"] == "preferred_doctor_id" and m["pref_value"] == "doc_001" for m in memories)


def test_hitl_bypass_for_baseline_ablation(isolated_env, monkeypatch):
    tmp_path, _, eng, _, shift_id = isolated_env
    _setup_booking_mocks(monkeypatch, shift_id)

    saver = create_sqlite_checkpointer(tmp_path / "cp_bypass.db")
    graph = build_graph(checkpointer=saver)
    cfg = {"configurable": {"thread_id": "thr_bypass"}}

    out = graph.invoke(_initial_state("thr_bypass", patient_id="pat_006", use_hitl=False), config=cfg)
    assert "__interrupt__" not in out
    assert out["booking_result"]["status"] == "confirmed"

    with eng.connect() as conn:
        decisions = conn.execute(
            text("SELECT hitl_decision, sql_query_type FROM audit_logs WHERE thread_id = 'thr_bypass'")
        ).fetchall()
        assert ("bypassed", "WRITE") in decisions


def test_episodic_memory_read_and_upsert(isolated_env):
    _, db_path, _, TestSession, _ = isolated_env
    initial = get_patient_memory("pat_001", db_path=db_path)
    assert any(m["pref_key"] == "preferred_time_window" and m["pref_value"] == "morning" for m in initial)

    with TestSession() as db:
        upsert_preference(db, "pat_001", "preferred_time_window", "afternoon", "user_stated")

    updated = get_patient_memory("pat_001", db_path=db_path)
    windows = [m for m in updated if m["pref_key"] == "preferred_time_window"]
    assert len(windows) == 1
    assert windows[0]["pref_value"] == "afternoon"
