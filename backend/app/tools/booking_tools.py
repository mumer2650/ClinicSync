"""Transactional Python/SQLAlchemy write tools for bookings, reschedules, cancellations, and waitlist."""

from typing import Any

from sqlalchemy import and_, or_, select, text
from sqlalchemy.orm import Session

from app.db.models import Appointment, Doctor, DoctorShift, Patient, Waitlist
from app.tools.sql_read_tools import _compute_30min_slots


class BookingNotFoundError(Exception):
    """Raised when a referenced patient, doctor, shift, or appointment does not exist."""


class BookingValidationError(Exception):
    """Raised when a shift is inactive or slot parameters are invalid."""


class SlotConflictError(Exception):
    """Raised when a requested slot overlaps an active appointment."""

    def __init__(
        self,
        message: str,
        doctor_id: str,
        conflicting_appointment_id: int,
        suggested_alternatives: list[dict[str, Any]],
    ) -> None:
        super().__init__(message)
        self.doctor_id = doctor_id
        self.conflicting_appointment_id = conflicting_appointment_id
        self.suggested_alternatives = suggested_alternatives


def _ensure_immediate_tx(db: Session) -> None:
    """Acquire an immediate SQLite write lock when starting a new transaction."""
    if not db.in_transaction():
        db.execute(text("BEGIN IMMEDIATE"))


def _appointment_to_dict(appt: Appointment, doctor: Doctor) -> dict[str, Any]:
    """Serialize an Appointment + Doctor into the Shared API Contract shape."""
    return {
        "id": appt.id,
        "patient_id": appt.patient_id,
        "doctor_id": appt.doctor_id,
        "doctor_name": doctor.name,
        "specialty": doctor.specialty,
        "shift_id": appt.shift_id,
        "start_at": appt.start_at,
        "end_at": appt.end_at,
        "urgency": appt.urgency,
        "status": appt.status,
        "visit_reason": appt.visit_reason,
        "created_by": appt.created_by,
    }


def find_alternative_slots(
    db: Session,
    doctor_id: str,
    specialty: str | None = None,
    target_date: str | None = None,
    limit: int = 3,
) -> list[dict[str, Any]]:
    """Find up to `limit` open 30-min slots for the same doctor (or same specialty)."""
    shift_stmt = (
        select(DoctorShift, Doctor)
        .join(Doctor, Doctor.id == DoctorShift.doctor_id)
        .where(Doctor.active.is_(True), DoctorShift.status == "active")
    )
    if target_date:
        shift_stmt = shift_stmt.where(DoctorShift.date >= target_date)
    shift_stmt = shift_stmt.where(
        or_(DoctorShift.doctor_id == doctor_id, Doctor.specialty == specialty)
        if specialty
        else DoctorShift.doctor_id == doctor_id
    ).order_by(
        # Prefer the same doctor first, then chronological date/time
        (DoctorShift.doctor_id != doctor_id),
        DoctorShift.date.asc(),
        DoctorShift.start_time.asc(),
    )

    alternatives: list[dict[str, Any]] = []
    for shift, doc in db.execute(shift_stmt).all():
        booked = {
            row[0]
            for row in db.execute(
                select(Appointment.start_at).where(
                    Appointment.shift_id == shift.id,
                    Appointment.status.in_(["confirmed", "pending_confirmation"]),
                )
            ).all()
        }
        for s_at, e_at in _compute_30min_slots(shift.date, shift.start_time, shift.end_time):
            if s_at not in booked:
                alternatives.append(
                    {
                        "doctor_id": doc.id,
                        "doctor_name": doc.name,
                        "shift_id": shift.id,
                        "start_at": s_at,
                        "end_at": e_at,
                    }
                )
                if len(alternatives) >= limit:
                    return alternatives
    return alternatives


def create_booking(
    db: Session,
    patient_id: str,
    doctor_id: str,
    shift_id: int,
    start_at: str,
    end_at: str,
    urgency: str = "routine",
    visit_reason: str | None = None,
    created_by: str = "agent",
) -> dict[str, Any]:
    """Create a confirmed appointment inside a transactional overlap check."""
    try:
        _ensure_immediate_tx(db)

        patient = db.get(Patient, patient_id)
        if not patient:
            raise BookingNotFoundError(f"Patient '{patient_id}' not found.")

        doctor = db.get(Doctor, doctor_id)
        if not doctor or not doctor.active:
            raise BookingNotFoundError(f"Active doctor '{doctor_id}' not found.")

        shift = db.get(DoctorShift, shift_id)
        if not shift or shift.doctor_id != doctor_id:
            raise BookingNotFoundError(f"Shift {shift_id} for doctor '{doctor_id}' not found.")
        if shift.status != "active":
            raise BookingValidationError(f"Shift {shift_id} is not active (status={shift.status}).")

        valid_slots = _compute_30min_slots(shift.date, shift.start_time, shift.end_time)
        if (start_at, end_at) not in valid_slots:
            raise BookingValidationError(
                f"Slot {start_at} - {end_at} does not fall on a valid 30-minute boundary for shift {shift_id}."
            )

        conflict = db.execute(
            select(Appointment).where(
                Appointment.doctor_id == doctor_id,
                Appointment.status.in_(["confirmed", "pending_confirmation"]),
                Appointment.start_at < end_at,
                Appointment.end_at > start_at,
            )
        ).scalar_one_or_none()

        if conflict:
            alternatives = find_alternative_slots(
                db, doctor_id=doctor_id, specialty=doctor.specialty, target_date=shift.date, limit=3
            )
            db.rollback()
            raise SlotConflictError(
                message=f"Slot {start_at} - {end_at} for {doctor.name} is already booked.",
                doctor_id=doctor_id,
                conflicting_appointment_id=conflict.id,
                suggested_alternatives=alternatives,
            )

        appt = Appointment(
            patient_id=patient_id,
            doctor_id=doctor_id,
            shift_id=shift_id,
            start_at=start_at,
            end_at=end_at,
            urgency=urgency,
            status="confirmed",
            visit_reason=visit_reason,
            created_by=created_by,
        )
        db.add(appt)
        db.commit()
        db.refresh(appt)
        return _appointment_to_dict(appt, doctor)
    except Exception:
        if db.in_transaction():
            db.rollback()
        raise


def reschedule_booking(
    db: Session,
    appointment_id: int,
    new_shift_id: int,
    new_start_at: str,
    new_end_at: str,
) -> dict[str, Any]:
    """Reschedule an existing confirmed appointment to a new open 30-min slot."""
    try:
        _ensure_immediate_tx(db)

        appt = db.get(Appointment, appointment_id)
        if not appt:
            raise BookingNotFoundError(f"Appointment {appointment_id} not found.")
        if appt.status == "cancelled":
            raise BookingValidationError(f"Cannot reschedule cancelled appointment {appointment_id}.")

        new_shift = db.get(DoctorShift, new_shift_id)
        if not new_shift or new_shift.status != "active":
            raise BookingValidationError(f"Target shift {new_shift_id} is unavailable.")

        doctor = db.get(Doctor, new_shift.doctor_id)
        if not doctor or not doctor.active:
            raise BookingNotFoundError(f"Doctor '{new_shift.doctor_id}' not found.")

        valid_slots = _compute_30min_slots(new_shift.date, new_shift.start_time, new_shift.end_time)
        if (new_start_at, new_end_at) not in valid_slots:
            raise BookingValidationError(
                f"Slot {new_start_at} - {new_end_at} is not a valid 30-min slot in shift {new_shift_id}."
            )

        conflict = db.execute(
            select(Appointment).where(
                Appointment.id != appointment_id,
                Appointment.doctor_id == new_shift.doctor_id,
                Appointment.status.in_(["confirmed", "pending_confirmation"]),
                Appointment.start_at < new_end_at,
                Appointment.end_at > new_start_at,
            )
        ).scalar_one_or_none()

        if conflict:
            alternatives = find_alternative_slots(
                db, doctor_id=new_shift.doctor_id, specialty=doctor.specialty, target_date=new_shift.date, limit=3
            )
            db.rollback()
            raise SlotConflictError(
                message=f"Slot {new_start_at} - {new_end_at} for {doctor.name} is already booked.",
                doctor_id=new_shift.doctor_id,
                conflicting_appointment_id=conflict.id,
                suggested_alternatives=alternatives,
            )

        appt.doctor_id = new_shift.doctor_id
        appt.shift_id = new_shift_id
        appt.start_at = new_start_at
        appt.end_at = new_end_at
        db.commit()
        db.refresh(appt)
        return _appointment_to_dict(appt, doctor)
    except Exception:
        if db.in_transaction():
            db.rollback()
        raise


def cancel_booking(db: Session, appointment_id: int) -> dict[str, Any]:
    """Soft-cancel an appointment and promote the top matching waitlist entry."""
    try:
        _ensure_immediate_tx(db)

        appt = db.get(Appointment, appointment_id)
        if not appt:
            raise BookingNotFoundError(f"Appointment {appointment_id} not found.")
        if appt.status == "cancelled":
            return {
                "cancelled_appointment_id": appt.id,
                "status": "cancelled",
                "waitlist_promoted": None,
            }

        doctor = db.get(Doctor, appt.doctor_id)
        appt.status = "cancelled"

        waitlist_promoted: dict[str, Any] | None = None
        if doctor:
            top_wait = db.execute(
                select(Waitlist)
                .where(
                    Waitlist.status == "waiting",
                    Waitlist.specialty == doctor.specialty,
                    or_(Waitlist.doctor_id == doctor.id, Waitlist.doctor_id.is_(None)),
                )
                .order_by(Waitlist.priority.desc(), Waitlist.id.asc())
                .limit(1)
            ).scalar_one_or_none()

            if top_wait:
                top_wait.status = "notified"
                waitlist_promoted = {
                    "waitlist_id": top_wait.id,
                    "patient_id": top_wait.patient_id,
                    "new_status": "notified",
                }

        db.commit()
        return {
            "cancelled_appointment_id": appt.id,
            "status": "cancelled",
            "waitlist_promoted": waitlist_promoted,
        }
    except Exception:
        if db.in_transaction():
            db.rollback()
        raise


def join_waitlist(
    db: Session,
    patient_id: str,
    specialty: str,
    doctor_id: str | None = None,
    desired_window: str = "any",
    priority: int = 1,
) -> dict[str, Any]:
    """Add a patient to the clinic waitlist."""
    patient = db.get(Patient, patient_id)
    if not patient:
        raise BookingNotFoundError(f"Patient '{patient_id}' not found.")
    if doctor_id:
        doc = db.get(Doctor, doctor_id)
        if not doc:
            raise BookingNotFoundError(f"Doctor '{doctor_id}' not found.")

    entry = Waitlist(
        patient_id=patient_id,
        doctor_id=doctor_id,
        specialty=specialty,
        desired_window=desired_window,
        priority=priority,
        status="waiting",
    )
    db.add(entry)
    db.commit()
    db.refresh(entry)
    return {
        "id": entry.id,
        "patient_id": entry.patient_id,
        "doctor_id": entry.doctor_id,
        "specialty": entry.specialty,
        "desired_window": entry.desired_window,
        "priority": entry.priority,
        "status": entry.status,
    }
