"""Episodic memory read/write tools (strictly gated to confirmed actions)."""

from datetime import datetime
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import EpisodicMemory
from app.db.session import get_readonly_connection


def get_patient_memory(patient_id: str, db_path: Path | str | None = None) -> list[dict[str, str]]:
    """Load confirmed long-term preferences for a patient via mode=ro."""
    conn = get_readonly_connection(db_path)
    try:
        rows = conn.execute(
            """
            SELECT pref_key, pref_value, source, updated_at
            FROM episodic_memory
            WHERE patient_id = ?
            ORDER BY id ASC
            """,
            (patient_id,),
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def upsert_preference(
    db: Session,
    patient_id: str,
    pref_key: str,
    pref_value: str,
    source: str,
) -> dict[str, str]:
    """Insert or update a confirmed patient preference in episodic_memory."""
    now_iso = datetime.now().strftime("%Y-%m-%dT%H:%M:%S")
    existing = db.execute(
        select(EpisodicMemory).where(
            EpisodicMemory.patient_id == patient_id,
            EpisodicMemory.pref_key == pref_key,
        )
    ).scalar_one_or_none()

    if existing:
        existing.pref_value = pref_value
        existing.source = source
        existing.updated_at = now_iso
    else:
        db.add(
            EpisodicMemory(
                patient_id=patient_id,
                pref_key=pref_key,
                pref_value=pref_value,
                source=source,
                updated_at=now_iso,
            )
        )
    db.commit()
    return {
        "patient_id": patient_id,
        "pref_key": pref_key,
        "pref_value": pref_value,
        "source": source,
        "updated_at": now_iso,
    }


def infer_and_save_booking_preferences(
    db: Session,
    patient_id: str,
    booking: dict[str, Any],
) -> list[dict[str, str]]:
    """Persist inferred preferences ONLY after a confirmed booking or reschedule."""
    saved: list[dict[str, str]] = []
    start_at = booking.get("start_at")
    if isinstance(start_at, str) and len(start_at) >= 13:
        hour = int(start_at[11:13])
        window = "morning" if hour < 12 else "afternoon"
        saved.append(
            upsert_preference(
                db,
                patient_id=patient_id,
                pref_key="preferred_time_window",
                pref_value=window,
                source="confirmed_booking",
            )
        )

    doctor_id = booking.get("doctor_id")
    if doctor_id:
        saved.append(
            upsert_preference(
                db,
                patient_id=patient_id,
                pref_key="preferred_doctor_id",
                pref_value=str(doctor_id),
                source="confirmed_booking",
            )
        )
    return saved
