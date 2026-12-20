"""Manual clinic portal endpoints: patients, doctors/slots, and appointments."""

from typing import Any

from fastapi import APIRouter, Depends, Query, status
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import SEED_REFERENCE_DATE
from app.db.models import Appointment, Doctor, DoctorShift, EpisodicMemory, Patient
from app.db.session import get_db
from app.errors import ApiError
from app.tools.booking_tools import (
    BookingNotFoundError,
    BookingValidationError,
    SlotConflictError,
    cancel_booking,
    create_booking,
)
from app.tools.sql_read_tools import _compute_30min_slots

router = APIRouter(prefix="/api", tags=["clinic"])


class ManualAppointmentRequest(BaseModel):
    patient_id: str
    doctor_id: str
    shift_id: int
    start_at: str
    end_at: str
    urgency: str = "routine"
    visit_reason: str | None = None


@router.get("/patients")
def list_patients(db: Session = Depends(get_db)) -> dict[str, Any]:
    """List patients and their confirmed episodic memory preferences."""
    patients = db.execute(select(Patient).order_by(Patient.id.asc())).scalars().all()
    memories = db.execute(select(EpisodicMemory).order_by(EpisodicMemory.id.asc())).scalars().all()

    mem_by_patient: dict[str, list[dict[str, str]]] = {}
    for m in memories:
        mem_by_patient.setdefault(m.patient_id, []).append(
            {"pref_key": m.pref_key, "pref_value": m.pref_value, "source": m.source}
        )

    return {
        "patients": [
            {
                "id": p.id,
                "name": p.name,
                "phone": p.phone,
                "language_pref": p.language_pref,
                "preferred_branch": p.preferred_branch,
                "episodic_memory": mem_by_patient.get(p.id, []),
            }
            for p in patients
        ]
    }


@router.get("/doctors")
def list_doctors(
    specialty: str | None = Query(default=None),
    date: str | None = Query(default=None),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """List active doctors with their shifts and computed 30-min slot availability."""
    target_date = date or SEED_REFERENCE_DATE
    doc_stmt = select(Doctor).where(Doctor.active.is_(True)).order_by(Doctor.id.asc())
    if specialty:
        doc_stmt = doc_stmt.where(Doctor.specialty.ilike(specialty))
    doctors = db.execute(doc_stmt).scalars().all()

    shifts = (
        db.execute(
            select(DoctorShift)
            .where(DoctorShift.date == target_date)
            .order_by(DoctorShift.doctor_id.asc(), DoctorShift.start_time.asc())
        )
        .scalars()
        .all()
    )
    shift_ids = [s.id for s in shifts]
    booked_by_shift: dict[int, dict[str, int]] = {}
    if shift_ids:
        appts = (
            db.execute(
                select(Appointment).where(
                    Appointment.shift_id.in_(shift_ids),
                    Appointment.status.in_(["confirmed", "pending_confirmation"]),
                )
            )
            .scalars()
            .all()
        )
        for a in appts:
            booked_by_shift.setdefault(a.shift_id, {})[a.start_at] = a.id

    shifts_by_doc: dict[str, list[dict[str, Any]]] = {}
    for s in shifts:
        booked = booked_by_shift.get(s.id, {})
        slots = [
            {
                "start_at": s_at,
                "end_at": e_at,
                "available": (s.status == "active" and s_at not in booked),
                "appointment_id": booked.get(s_at),
            }
            for s_at, e_at in _compute_30min_slots(s.date, s.start_time, s.end_time)
        ]
        shifts_by_doc.setdefault(s.doctor_id, []).append(
            {
                "shift_id": s.id,
                "date": s.date,
                "start_time": s.start_time,
                "end_time": s.end_time,
                "status": s.status,
                "slots": slots,
            }
        )

    return {
        "date": target_date,
        "doctors": [
            {
                "id": d.id,
                "name": d.name,
                "specialty": d.specialty,
                "department": d.department,
                "branch": d.branch,
                "consultation_fee": d.consultation_fee,
                "active": d.active,
                "shifts": shifts_by_doc.get(d.id, []),
            }
            for d in doctors
        ],
    }


@router.get("/appointments")
def list_appointments(
    patient_id: str | None = Query(default=None),
    status_filter: str | None = Query(default=None, alias="status"),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """List appointments for a patient (or all if patient_id omitted)."""
    stmt = (
        select(Appointment, Doctor)
        .join(Doctor, Doctor.id == Appointment.doctor_id)
        .order_by(Appointment.start_at.asc())
    )
    if patient_id:
        stmt = stmt.where(Appointment.patient_id == patient_id)
    if status_filter:
        stmt = stmt.where(Appointment.status == status_filter)

    rows = db.execute(stmt.limit(100)).all()
    return {
        "appointments": [
            {
                "id": a.id,
                "patient_id": a.patient_id,
                "doctor_id": a.doctor_id,
                "doctor_name": d.name,
                "specialty": d.specialty,
                "shift_id": a.shift_id,
                "start_at": a.start_at,
                "end_at": a.end_at,
                "urgency": a.urgency,
                "status": a.status,
                "visit_reason": a.visit_reason,
                "created_by": a.created_by,
            }
            for a, d in rows
        ]
    }


@router.post("/appointments", status_code=status.HTTP_201_CREATED)
def create_manual_appointment(
    req: ManualAppointmentRequest,
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Create a manual appointment (created_by='manual') with overlap protection."""
    try:
        return create_booking(
            db,
            patient_id=req.patient_id,
            doctor_id=req.doctor_id,
            shift_id=req.shift_id,
            start_at=req.start_at,
            end_at=req.end_at,
            urgency=req.urgency,
            visit_reason=req.visit_reason,
            created_by="manual",
        )
    except SlotConflictError as exc:
        raise ApiError(
            status_code=409,
            code="SLOT_CONFLICT",
            message=str(exc),
            details={
                "doctor_id": exc.doctor_id,
                "conflicting_appointment_id": exc.conflicting_appointment_id,
                "suggested_alternatives": exc.suggested_alternatives,
            },
        ) from exc
    except BookingNotFoundError as exc:
        raise ApiError(status_code=404, code="NOT_FOUND", message=str(exc)) from exc
    except BookingValidationError as exc:
        raise ApiError(status_code=400, code="VALIDATION_ERROR", message=str(exc)) from exc


@router.delete("/appointments/{appointment_id}")
def cancel_manual_appointment(
    appointment_id: int,
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Soft-cancel an appointment and promote the top matching waitlist entry."""
    try:
        return cancel_booking(db, appointment_id=appointment_id)
    except BookingNotFoundError as exc:
        raise ApiError(status_code=404, code="NOT_FOUND", message=str(exc)) from exc
