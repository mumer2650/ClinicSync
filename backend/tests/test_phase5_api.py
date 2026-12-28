"""Phase 5 tests: FastAPI TestClient contract tests across all 9 endpoints."""

from fastapi.testclient import TestClient
from langchain_core.messages import AIMessage
import pytest
from sqlalchemy import text
from sqlalchemy.orm import sessionmaker

from app.agents import audit_helper, booking_agent, supervisor, verification_node
from app.agents.graph import build_graph, create_sqlite_checkpointer
from app.agents.state import RouteDecision, SemanticCheckResult
from app.db import session as db_session
from app.db.seed_db import seed_database
from app.db.session import create_clinic_engine
from app.main import app
from app.routers import admin as admin_router
from app.routers import chat as chat_router
from app.tools import memory_tools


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
def api_client(tmp_path, monkeypatch):
    db_path = tmp_path / "clinic_p5.db"
    cp_path = tmp_path / "checkpoints_p5.db"
    eng = create_clinic_engine(db_path)
    seed_database(reference_date="2026-05-12", target_engine=eng, clear_checkpoints=False)

    TestSession = sessionmaker(bind=eng, autoflush=False, autocommit=False, expire_on_commit=False)

    def override_get_db():
        db = TestSession()
        try:
            yield db
        finally:
            db.close()

    monkeypatch.setattr(db_session, "engine", eng)
    monkeypatch.setattr(db_session, "SessionLocal", TestSession)
    monkeypatch.setattr(audit_helper, "SessionLocal", TestSession)
    monkeypatch.setattr(booking_agent, "SessionLocal", TestSession)
    monkeypatch.setattr(db_session, "get_clinic_db_path", lambda: db_path)
    monkeypatch.setattr(db_session, "get_checkpoints_db_path", lambda: cp_path)
    orig_get_mem = memory_tools.get_patient_memory
    orig_get_profile = memory_tools.get_patient_profile
    monkeypatch.setattr(
        chat_router,
        "get_patient_memory",
        lambda patient_id: orig_get_mem(patient_id, db_path=db_path),
    )
    monkeypatch.setattr(
        chat_router,
        "get_patient_profile",
        lambda patient_id: orig_get_profile(patient_id, db_path=db_path),
    )
    monkeypatch.setattr(
        admin_router,
        "seed_database",
        lambda reference_date="2026-05-12", clear_checkpoints=True: seed_database(
            reference_date=reference_date, target_engine=eng, clear_checkpoints=False
        ),
    )

    saver = create_sqlite_checkpointer(cp_path)
    test_graph = build_graph(checkpointer=saver)
    monkeypatch.setattr(chat_router, "get_graph", lambda: test_graph)

    app.dependency_overrides[db_session.get_db] = override_get_db
    with TestClient(app) as client:
        yield client, eng
    app.dependency_overrides.clear()
    saver.conn.close()
    eng.dispose()


def test_clinic_manual_endpoints_and_conflict(api_client):
    client, _ = api_client

    assert client.get("/health").status_code == 200

    pats = client.get("/api/patients").json()["patients"]
    assert len(pats) == 120
    assert pats[0]["id"] == "pat_001"
    assert len(pats[0]["episodic_memory"]) >= 1

    docs_res = client.get("/api/doctors?specialty=Cardiology&date=2026-05-13")
    assert docs_res.status_code == 200
    doc1 = next(d for d in docs_res.json()["doctors"] if d["id"] == "doc_001")
    shift_id = doc1["shifts"][0]["shift_id"]
    assert any(s["start_at"] == "2026-05-13T10:00:00" and s["available"] for s in doc1["shifts"][0]["slots"])

    # Manual booking
    create_res = client.post(
        "/api/appointments",
        json={
            "patient_id": "pat_001",
            "doctor_id": "doc_001",
            "shift_id": shift_id,
            "start_at": "2026-05-13T10:00:00",
            "end_at": "2026-05-13T10:30:00",
            "urgency": "routine",
            "visit_reason": "Annual checkup",
        },
    )
    assert create_res.status_code == 201
    appt = create_res.json()
    assert appt["created_by"] == "manual"

    # Duplicate booking returns 409 SLOT_CONFLICT envelope
    conflict_res = client.post(
        "/api/appointments",
        json={
            "patient_id": "pat_002",
            "doctor_id": "doc_001",
            "shift_id": shift_id,
            "start_at": "2026-05-13T10:00:00",
            "end_at": "2026-05-13T10:30:00",
        },
    )
    assert conflict_res.status_code == 409
    assert conflict_res.json()["error"]["code"] == "SLOT_CONFLICT"
    assert len(conflict_res.json()["error"]["details"]["suggested_alternatives"]) >= 1

    # List patient appointments & cancel
    list_res = client.get("/api/appointments?patient_id=pat_001")
    assert any(a["id"] == appt["id"] for a in list_res.json()["appointments"])

    del_res = client.delete(f"/api/appointments/{appt['id']}")
    assert del_res.status_code == 200
    assert del_res.json()["status"] == "cancelled"


def test_chat_hitl_escalation_audit_and_admin(api_client, monkeypatch):
    client, eng = api_client

    # 1. Emergency escalation via /chat
    esc_res = client.post(
        "/chat",
        json={
            "thread_id": "thr_api_esc",
            "patient_id": "pat_001",
            "message": "I have severe chest pain right now",
        },
    )
    assert esc_res.status_code == 200
    assert esc_res.json()["status"] == "escalated"

    # 2. HITL booking pause + resume
    with eng.connect() as conn:
        shift_id = conn.execute(
            text("SELECT id FROM doctor_shifts WHERE doctor_id = 'doc_001' AND date = '2026-05-13'")
        ).scalar_one()

    sup_llm = _FakeLLM(
        [
            RouteDecision(next_agent="booking_agent", reason="Booking requested."),
            RouteDecision(next_agent="FINISH", reason="Booking complete.", final_response="Confirmed!"),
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
                visit_reason="Checkup",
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
        lambda **_kwargs: AIMessage(content=f"Slot open in shift {shift_id}."),
    )

    pause_res = client.post(
        "/chat",
        json={
            "thread_id": "thr_api_book",
            "patient_id": "pat_001",
            "message": "Book Dr. Ayesha Khan on 2026-05-13 at 10:00 AM",
        },
    )
    assert pause_res.status_code == 200
    p_data = pause_res.json()
    assert p_data["status"] == "awaiting_approval"
    assert p_data["pending_action"]["action_type"] == "book_appointment"
    assert len(p_data["trace"]) >= 1

    resume_res = client.post(
        "/chat/resume",
        json={"thread_id": "thr_api_book", "approved": True, "user_note": None},
    )
    assert resume_res.status_code == 200
    assert resume_res.json()["status"] == "completed"
    assert resume_res.json()["booking"]["status"] == "confirmed"

    # Resuming again without interrupt returns 400 THREAD_NOT_PAUSED
    bad_resume = client.post(
        "/chat/resume",
        json={"thread_id": "thr_api_book", "approved": True},
    )
    assert bad_resume.status_code == 400
    assert bad_resume.json()["error"]["code"] == "THREAD_NOT_PAUSED"

    # Audit endpoint
    audit_res = client.get("/api/audit?thread_id=thr_api_book")
    assert audit_res.status_code == 200
    logs = audit_res.json()["logs"]
    assert any(row["hitl_decision"] == "approved" for row in logs)
    assert all("architecture_mode" in row and "verification_status" in row and "verify_retries" in row for row in logs)
    assert any(row["verification_status"] == "passed" for row in logs)

    # Admin shift toggle
    shift_res = client.patch(
        "/api/admin/shifts",
        json={"shift_id": shift_id, "status": "delayed", "delay_minutes": 30},
    )
    assert shift_res.status_code == 200
    assert shift_res.json()["status"] == "delayed"

    # Admin seed reset
    reset_res = client.post("/api/admin/seed-reset", json={"reference_date": "2026-05-12"})
    assert reset_res.status_code == 200
    assert reset_res.json()["status"] == "reset_complete"
    assert reset_res.json()["counts"]["doctors"] == 18
