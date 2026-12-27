"""Phase 3 tests: Guardrail escalation, Supervisor structured routing, step_count cap, and SqliteSaver."""

from langchain_core.messages import AIMessage, HumanMessage
import pytest
from sqlalchemy import text

from app.agents import guardrail, supervisor
from app.agents.graph import build_graph, create_sqlite_checkpointer
from app.agents.state import RouteDecision
from app.db.seed_db import seed_database
from app.db.session import SessionLocal, create_clinic_engine


@pytest.fixture(autouse=True)
def reset_default_db(tmp_path, monkeypatch):
    """Point SessionLocal and clinic.db to a temporary seeded DB for isolated graph tests."""
    db_path = tmp_path / "clinic_p3.db"
    eng = create_clinic_engine(db_path)
    seed_database(reference_date="2026-05-12", target_engine=eng, clear_checkpoints=False)

    from sqlalchemy.orm import sessionmaker
    from app.agents import audit_helper, booking_agent
    from app.db import session as db_session

    TestSession = sessionmaker(bind=eng, autoflush=False, autocommit=False, expire_on_commit=False)
    monkeypatch.setattr(db_session, "SessionLocal", TestSession)
    monkeypatch.setattr(audit_helper, "SessionLocal", TestSession)
    monkeypatch.setattr(booking_agent, "SessionLocal", TestSession)
    monkeypatch.setattr(db_session, "get_clinic_db_path", lambda: db_path)
    yield tmp_path, eng
    eng.dispose()


def _base_state(thread_id: str, user_text: str, step_count: int = 0) -> dict:
    return {
        "messages": [HumanMessage(content=user_text)],
        "thread_id": thread_id,
        "patient_id": "pat_001",
        "turn_no": 1,
        "step_count": step_count,
        "config_flags": {"use_memory": True, "use_guardrail": True, "use_hitl": False},
        "episodic_context": [],
        "pending_action": None,
        "booking_result": None,
        "alternatives": [],
        "escalated": False,
        "turn_start_ms": 1000,
    }


def test_guardrail_escalates_emergency_and_logs_audit(reset_default_db):
    tmp_path, eng = reset_default_db
    saver = create_sqlite_checkpointer(tmp_path / "cp_guardrail.db")
    graph = build_graph(checkpointer=saver)

    out = graph.invoke(
        _base_state("thr_emerg", "I have severe chest pain and shortness of breath"),
        config={"configurable": {"thread_id": "thr_emerg"}},
    )
    assert out["escalated"] is True
    assert "911" in out["messages"][-1].content

    with eng.connect() as conn:
        routes = conn.execute(
            text("SELECT supervisor_route, agent_name FROM audit_logs WHERE thread_id = 'thr_emerg'")
        ).fetchall()
        assert len(routes) == 1
        assert routes[0][0] == "ESCALATED"
        assert routes[0][1] == "guardrail"


def test_supervisor_routes_all_four_targets(reset_default_db, monkeypatch):
    tmp_path, _ = reset_default_db
    saver = create_sqlite_checkpointer(tmp_path / "cp_routes.db")

    class FakeRouter:
        def __init__(self, decisions):
            self._decisions = decisions

        def invoke(self, _messages):
            return self._decisions.pop(0)

    class FakeLLM:
        def __init__(self, decisions):
            self._decisions = decisions

        def with_structured_output(self, _schema):
            return FakeRouter(self._decisions)

    # 1. FINISH direct route
    fake_finish = FakeLLM(
        [RouteDecision(next_agent="FINISH", reason="Greeting only", final_response="Hello Sara!")]
    )
    monkeypatch.setattr(supervisor, "get_llm", lambda temperature=0.0: fake_finish)
    graph = build_graph(checkpointer=saver)
    out = graph.invoke(
        _base_state("thr_finish", "Hi there"),
        config={"configurable": {"thread_id": "thr_finish"}},
    )
    assert out["messages"][-1].content == "Hello Sara!"

    # 2. sql_analytics_agent -> FINISH
    from app.agents import sql_agent

    fake_sql = FakeLLM(
        [
            RouteDecision(next_agent="sql_analytics_agent", reason="Needs clinic stats"),
            RouteDecision(next_agent="FINISH", reason="Answered", final_response="Stats provided."),
        ]
    )
    monkeypatch.setattr(supervisor, "get_llm", lambda temperature=0.0: fake_sql)
    monkeypatch.setattr(
        sql_agent,
        "run_tool_agent",
        lambda **_kwargs: AIMessage(content="Total appointments: 180."),
    )
    out_sql = graph.invoke(
        _base_state("thr_sql", "How many appointments are in the system?"),
        config={"configurable": {"thread_id": "thr_sql"}},
    )
    assert out_sql["messages"][-1].content == "Stats provided."

    # 3. web_search_agent -> FINISH
    from app.agents import web_agent

    fake_web = FakeLLM(
        [
            RouteDecision(next_agent="web_search_agent", reason="Needs medical prep info"),
            RouteDecision(next_agent="FINISH", reason="Answered", final_response="ECG prep shared."),
        ]
    )
    monkeypatch.setattr(supervisor, "get_llm", lambda temperature=0.0: fake_web)
    monkeypatch.setattr(
        web_agent,
        "run_tool_agent",
        lambda **_kwargs: AIMessage(content="Avoid caffeine before an ECG."),
    )
    out_web = graph.invoke(
        _base_state("thr_web", "How should I prepare for an ECG?"),
        config={"configurable": {"thread_id": "thr_web"}},
    )
    assert out_web["messages"][-1].content == "ECG prep shared."

    # 4. booking_agent -> FINISH
    from app.agents import booking_agent

    fake_book = FakeLLM(
        [
            RouteDecision(next_agent="booking_agent", reason="Needs appointment booking"),
            RouteDecision(next_agent="FINISH", reason="Booking handled", final_response="Booking confirmed."),
        ]
    )
    monkeypatch.setattr(supervisor, "get_llm", lambda temperature=0.0: fake_book)
    monkeypatch.setattr(
        booking_agent,
        "run_tool_agent",
        lambda **_kwargs: AIMessage(content="Verified open slot with Dr. Ayesha Khan."),
    )
    monkeypatch.setattr(
        booking_agent,
        "get_llm",
        lambda temperature=0.0: FakeLLM(
            [
                booking_agent.BookingActionProposal(
                    status="need_clarification",
                    clarification_message="Which time slot do you prefer?",
                )
            ]
        ),
    )
    out_book = graph.invoke(
        _base_state("thr_book", "Book me with Dr. Ayesha Khan"),
        config={"configurable": {"thread_id": "thr_book"}},
    )
    assert out_book["messages"][-1].content == "Which time slot do you prefer?"


def test_step_count_cap_exits_gracefully(reset_default_db):
    tmp_path, _ = reset_default_db
    saver = create_sqlite_checkpointer(tmp_path / "cp_cap.db")
    graph = build_graph(checkpointer=saver)

    out = graph.invoke(
        _base_state("thr_cap", "Book an appointment", step_count=8),
        config={"configurable": {"thread_id": "thr_cap"}},
    )
    assert "maximum reasoning steps" in out["messages"][-1].content
