"""Phase 1 tests: schema, WAL mode, deterministic seeding, and read-only URI enforcement."""

import sqlite3

import pytest
from sqlalchemy import text

from app.db.models import Appointment, Doctor, EpisodicMemory, Patient
from app.db.seed_db import seed_database
from app.db.session import create_clinic_engine, get_readonly_connection


def test_seed_counts_and_wal_mode(tmp_path):
    db_path = tmp_path / "clinic_test.db"
    eng = create_clinic_engine(db_path)

    counts = seed_database(reference_date="2026-05-12", target_engine=eng, clear_checkpoints=False)
    assert counts == {
        "patients": 120,
        "doctors": 18,
        "doctor_shifts": 252,
        "appointments": 180,
        "waitlist": 15,
        "episodic_memory": 24,
        "audit_logs": 0,
    }

    with eng.connect() as conn:
        journal_mode = conn.execute(text("PRAGMA journal_mode;")).scalar()
        fk_enabled = conn.execute(text("PRAGMA foreign_keys;")).scalar()
        assert str(journal_mode).lower() == "wal"
        assert fk_enabled == 1

    eng.dispose()


def test_seed_determinism_across_resets(tmp_path):
    db_path = tmp_path / "clinic_det.db"
    eng = create_clinic_engine(db_path)

    seed_database(reference_date="2026-05-12", target_engine=eng, clear_checkpoints=False)
    with eng.connect() as conn:
        snap1_patients = conn.execute(text("SELECT id, name, preferred_branch FROM patients ORDER BY id")).fetchall()
        snap1_appts = conn.execute(text("SELECT patient_id, doctor_id, start_at, status FROM appointments ORDER BY id")).fetchall()

    seed_database(reference_date="2026-05-12", target_engine=eng, clear_checkpoints=False)
    with eng.connect() as conn:
        snap2_patients = conn.execute(text("SELECT id, name, preferred_branch FROM patients ORDER BY id")).fetchall()
        snap2_appts = conn.execute(text("SELECT patient_id, doctor_id, start_at, status FROM appointments ORDER BY id")).fetchall()

    assert snap1_patients == snap2_patients
    assert snap1_appts == snap2_appts
    eng.dispose()


def test_readonly_connection_blocks_writes(tmp_path):
    db_path = tmp_path / "clinic_ro.db"
    eng = create_clinic_engine(db_path)
    seed_database(reference_date="2026-05-12", target_engine=eng, clear_checkpoints=False)
    eng.dispose()

    ro_conn = get_readonly_connection(db_path)
    try:
        rows = ro_conn.execute("SELECT id, name FROM doctors WHERE id = 'doc_001'").fetchall()
        assert len(rows) == 1
        assert rows[0]["name"] == "Dr. Ayesha Khan"

        with pytest.raises(sqlite3.OperationalError, match="readonly"):
            ro_conn.execute("DELETE FROM doctors WHERE id = 'doc_001'")
    finally:
        ro_conn.close()


def test_reserved_eval_slot_is_open(tmp_path):
    db_path = tmp_path / "clinic_slot.db"
    eng = create_clinic_engine(db_path)
    seed_database(reference_date="2026-05-12", target_engine=eng, clear_checkpoints=False)

    with eng.connect() as conn:
        conflict = conn.execute(
            text(
                "SELECT COUNT(*) FROM appointments "
                "WHERE doctor_id = 'doc_001' AND start_at = '2026-05-13T10:00:00' "
                "AND status IN ('confirmed', 'pending_confirmation')"
            )
        ).scalar()
        assert conflict == 0

    eng.dispose()


def test_audit_logs_has_architecture_and_verifier_columns(tmp_path):
    db_path = tmp_path / "clinic_audit_cols.db"
    eng = create_clinic_engine(db_path)
    seed_database(reference_date="2026-05-12", target_engine=eng, clear_checkpoints=False)

    with eng.connect() as conn:
        cols = {row[1] for row in conn.execute(text("PRAGMA table_info(audit_logs);")).fetchall()}
        assert "architecture_mode" in cols
        assert "verification_status" in cols
        assert "verify_retries" in cols

    eng.dispose()
