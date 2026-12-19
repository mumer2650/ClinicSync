"""Phase 2 tests: read-only SQL tools, guarded fallback, booking transactions, and web fallback."""

import pytest
from sqlalchemy.orm import Session

from app.db.models import Waitlist
from app.db.seed_db import seed_database
from app.db.session import create_clinic_engine
from app.tools.booking_tools import (
    SlotConflictError,
    cancel_booking,
    create_booking,
    join_waitlist,
    reschedule_booking,
)
from app.tools.sql_read_tools import (
    execute_readonly_sql,
    query_clinic_stats,
    query_doctor_availability,
    query_patient_appointments,
    query_waitlist_status,
    validate_readonly_sql,
)
from app.tools import web_tools


@pytest.fixture()
def seeded_db(tmp_path):
    db_path = tmp_path / "clinic_p2.db"
    eng = create_clinic_engine(db_path)
    seed_database(reference_date="2026-05-12", target_engine=eng, clear_checkpoints=False)
    yield db_path, eng
    eng.dispose()


def test_sql_read_tools_and_stats(seeded_db):
    db_path, _ = seeded_db

    avail = query_doctor_availability(
        specialty="Cardiology", date="2026-05-13", window="morning", db_path=db_path
    )
    assert any(
        d["doctor_id"] == "doc_001"
        and any(s["start_at"] == "2026-05-13T10:00:00" for s in d["open_slots"])
        for d in avail
    )

    stats = query_clinic_stats("no_show_rate", db_path=db_path)
    assert stats["total_appointments"] == 180
    assert 0.0 <= stats["no_show_rate"] <= 1.0

    wl_stats = query_clinic_stats("waitlist_count", db_path=db_path)
    assert wl_stats["total_waiting"] == 15

    pat_appts = query_patient_appointments("pat_002", db_path=db_path)
    assert len(pat_appts) >= 1

    wl = query_waitlist_status(db_path=db_path)
    assert len(wl) == 15


@pytest.mark.parametrize(
    "bad_sql",
    [
        "DELETE FROM doctors",
        "UPDATE appointments SET status='cancelled'",
        "PRAGMA table_info(doctors)",
        "SELECT * FROM doctors; DROP TABLE doctors",
        "SELECT * FROM audit_logs",
        "SELECT * FROM episodic_memory",
    ],
)
def test_readonly_sql_blocks_unsafe_queries(seeded_db, bad_sql):
    db_path, _ = seeded_db
    with pytest.raises(ValueError):
        execute_readonly_sql(bad_sql, db_path=db_path)


def test_readonly_sql_enforces_limit_cap(seeded_db):
    db_path, _ = seeded_db
    assert validate_readonly_sql("SELECT id FROM patients").endswith("LIMIT 50")
    assert validate_readonly_sql("SELECT id FROM patients LIMIT 200").endswith("LIMIT 50")

    rows = execute_readonly_sql("SELECT id, name FROM doctors", db_path=db_path)
    assert len(rows) == 18


def test_booking_create_conflict_reschedule_and_cancel_waitlist(seeded_db):
    _, eng = seeded_db

    with Session(bind=eng) as db:
        # Find doc_001's shift on 2026-05-13
        avail = query_doctor_availability(
            doctor_name="Ayesha", date="2026-05-13", db_path=eng.url.database
        )
        # Note: eng.url.database is the file path string
        doc1_shift = avail[0]["shift_id"]

        created = create_booking(
            db,
            patient_id="pat_001",
            doctor_id="doc_001",
            shift_id=doc1_shift,
            start_at="2026-05-13T10:00:00",
            end_at="2026-05-13T10:30:00",
            visit_reason="Routine cardiology follow-up",
            created_by="agent",
        )
        assert created["status"] == "confirmed"
        assert created["created_by"] == "agent"

        # Double booking the same slot raises SlotConflictError with alternatives
        with pytest.raises(SlotConflictError) as exc_info:
            create_booking(
                db,
                patient_id="pat_003",
                doctor_id="doc_001",
                shift_id=doc1_shift,
                start_at="2026-05-13T10:00:00",
                end_at="2026-05-13T10:30:00",
            )
        assert len(exc_info.value.suggested_alternatives) >= 1

        # Reschedule to 10:30
        rescheduled = reschedule_booking(
            db,
            appointment_id=created["id"],
            new_shift_id=doc1_shift,
            new_start_at="2026-05-13T10:30:00",
            new_end_at="2026-05-13T11:00:00",
        )
        assert rescheduled["start_at"] == "2026-05-13T10:30:00"

        # Add a high-priority waitlist entry for doc_001 and verify cancel promotes it
        wl_entry = join_waitlist(
            db,
            patient_id="pat_005",
            specialty="Cardiology",
            doctor_id="doc_001",
            desired_window="morning",
            priority=99,
        )
        cancelled = cancel_booking(db, appointment_id=created["id"])
        assert cancelled["status"] == "cancelled"
        assert cancelled["waitlist_promoted"]["waitlist_id"] == wl_entry["id"]
        assert cancelled["waitlist_promoted"]["new_status"] == "notified"


def test_web_search_fallback_and_cache(tmp_path, monkeypatch):
    cache_file = tmp_path / "web_cache.json"

    def fail_tavily(query, max_results=3):
        raise RuntimeError("429 Too Many Requests")

    def fake_ddg(query, max_results=3):
        return [{"title": "ECG Prep", "url": "https://example.org/ecg", "snippet": "Avoid caffeine."}]

    monkeypatch.setattr(web_tools, "_search_tavily", fail_tavily)
    monkeypatch.setattr(web_tools, "_search_duckduckgo", fake_ddg)

    res1 = web_tools.run_web_search("how to prepare for ecg", cache_path=cache_file)
    assert res1["provider"] == "duckduckgo"
    assert len(res1["results"]) == 1

    # Second call hits local JSON cache without invoking network
    res2 = web_tools.run_web_search("how to prepare for ecg", cache_path=cache_file)
    assert res2["provider"] == "cache"
    assert res2["original_provider"] == "duckduckgo"
    assert res2["results"] == res1["results"]
