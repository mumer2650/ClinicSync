"""SQLAlchemy ORM models for ClinicSync domain tables."""

from sqlalchemy import (
    Boolean,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


class Base(DeclarativeBase):
    """Base declarative class for all ClinicSync models."""


class Patient(Base):
    """Synthetic outpatient record."""

    __tablename__ = "patients"

    id: Mapped[str] = mapped_column(String(20), primary_key=True)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    phone: Mapped[str | None] = mapped_column(String(30), nullable=True)
    language_pref: Mapped[str] = mapped_column(String(10), default="en", nullable=False)
    preferred_branch: Mapped[str | None] = mapped_column(String(50), nullable=True)

    appointments: Mapped[list["Appointment"]] = relationship(back_populates="patient")
    waitlist_entries: Mapped[list["Waitlist"]] = relationship(back_populates="patient")
    memories: Mapped[list["EpisodicMemory"]] = relationship(back_populates="patient")


class Doctor(Base):
    """Outpatient clinic physician."""

    __tablename__ = "doctors"
    __table_args__ = (Index("ix_doctors_specialty", "specialty"),)

    id: Mapped[str] = mapped_column(String(20), primary_key=True)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    specialty: Mapped[str] = mapped_column(String(60), nullable=False)
    department: Mapped[str | None] = mapped_column(String(60), nullable=True)
    branch: Mapped[str | None] = mapped_column(String(50), nullable=True)
    consultation_fee: Mapped[int] = mapped_column(Integer, nullable=False)
    active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)

    shifts: Mapped[list["DoctorShift"]] = relationship(back_populates="doctor")
    appointments: Mapped[list["Appointment"]] = relationship(back_populates="doctor")


class DoctorShift(Base):
    """Scheduled clinic shift for a doctor on a given date."""

    __tablename__ = "doctor_shifts"
    __table_args__ = (Index("ix_shifts_doc_date", "doctor_id", "date"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    doctor_id: Mapped[str] = mapped_column(
        String(20), ForeignKey("doctors.id"), nullable=False
    )
    date: Mapped[str] = mapped_column(String(10), nullable=False)  # YYYY-MM-DD
    start_time: Mapped[str] = mapped_column(String(5), nullable=False)  # HH:MM
    end_time: Mapped[str] = mapped_column(String(5), nullable=False)  # HH:MM
    status: Mapped[str] = mapped_column(String(20), default="active", nullable=False)

    doctor: Mapped["Doctor"] = relationship(back_populates="shifts")
    appointments: Mapped[list["Appointment"]] = relationship(back_populates="shift")


class Appointment(Base):
    """Booked, completed, or cancelled 30-minute clinic appointment."""

    __tablename__ = "appointments"
    __table_args__ = (
        Index("ix_appt_doc_start", "doctor_id", "start_at"),
        Index("ix_appt_patient", "patient_id"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    patient_id: Mapped[str] = mapped_column(
        String(20), ForeignKey("patients.id"), nullable=False
    )
    doctor_id: Mapped[str] = mapped_column(
        String(20), ForeignKey("doctors.id"), nullable=False
    )
    shift_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("doctor_shifts.id"), nullable=False
    )
    start_at: Mapped[str] = mapped_column(String(19), nullable=False)  # ISO-8601
    end_at: Mapped[str] = mapped_column(String(19), nullable=False)  # ISO-8601
    urgency: Mapped[str] = mapped_column(String(20), default="routine", nullable=False)
    status: Mapped[str] = mapped_column(String(20), default="confirmed", nullable=False)
    visit_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[str] = mapped_column(String(10), nullable=False)  # manual | agent

    patient: Mapped["Patient"] = relationship(back_populates="appointments")
    doctor: Mapped["Doctor"] = relationship(back_populates="appointments")
    shift: Mapped["DoctorShift"] = relationship(back_populates="appointments")


class Waitlist(Base):
    """Patient waitlist entry for a doctor or specialty."""

    __tablename__ = "waitlist"
    __table_args__ = (
        Index("ix_waitlist_spec_status", "specialty", "status", "priority"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    patient_id: Mapped[str] = mapped_column(
        String(20), ForeignKey("patients.id"), nullable=False
    )
    doctor_id: Mapped[str | None] = mapped_column(
        String(20), ForeignKey("doctors.id"), nullable=True
    )
    specialty: Mapped[str] = mapped_column(String(60), nullable=False)
    desired_window: Mapped[str | None] = mapped_column(String(30), nullable=True)
    priority: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    status: Mapped[str] = mapped_column(String(20), default="waiting", nullable=False)

    patient: Mapped["Patient"] = relationship(back_populates="waitlist_entries")


class EpisodicMemory(Base):
    """Long-term confirmed patient preferences."""

    __tablename__ = "episodic_memory"
    __table_args__ = (
        UniqueConstraint("patient_id", "pref_key", name="uq_memory_patient_key"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    patient_id: Mapped[str] = mapped_column(
        String(20), ForeignKey("patients.id"), nullable=False
    )
    pref_key: Mapped[str] = mapped_column(String(50), nullable=False)
    pref_value: Mapped[str] = mapped_column(String(120), nullable=False)
    source: Mapped[str] = mapped_column(String(30), nullable=False)
    updated_at: Mapped[str] = mapped_column(String(19), nullable=False)  # ISO-8601

    patient: Mapped["Patient"] = relationship(back_populates="memories")


class AuditLog(Base):
    """Full execution, routing, SQL, verification, and HITL audit trail."""

    __tablename__ = "audit_logs"
    __table_args__ = (Index("ix_audit_thread", "thread_id", "turn_no"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    thread_id: Mapped[str] = mapped_column(String(64), nullable=False)
    patient_id: Mapped[str] = mapped_column(String(20), nullable=False)
    turn_no: Mapped[int] = mapped_column(Integer, nullable=False)
    architecture_mode: Mapped[str] = mapped_column(String(20), default="full", nullable=False)
    supervisor_route: Mapped[str | None] = mapped_column(String(40), nullable=True)
    route_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    agent_name: Mapped[str | None] = mapped_column(String(40), nullable=True)
    tool_name: Mapped[str | None] = mapped_column(String(60), nullable=True)
    sql_query_type: Mapped[str | None] = mapped_column(String(10), nullable=True)
    model_used: Mapped[str | None] = mapped_column(String(50), nullable=True)
    verification_status: Mapped[str | None] = mapped_column(String(16), nullable=True)
    verify_retries: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    hitl_decision: Mapped[str | None] = mapped_column(String(20), nullable=True)
    latency_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    timestamp: Mapped[str] = mapped_column(String(19), nullable=False)  # ISO-8601
