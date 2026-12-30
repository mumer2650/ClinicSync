"""Deterministic synthetic data generator for ClinicSync."""

from datetime import date, datetime, timedelta
import os
import random

from faker import Faker
from sqlalchemy import Engine
from sqlalchemy.orm import Session

from app.db.models import (
    Appointment,
    Base,
    Doctor,
    DoctorShift,
    EpisodicMemory,
    Patient,
    Waitlist,
)
from app.db.session import SessionLocal, engine, reset_checkpoints_db

DEFAULT_REFERENCE_DATE = "2026-12-30"

SPECIALTIES = [
    ("Cardiology", "Internal Medicine", 2500),
    ("Dermatology", "Outpatient Specialties", 2000),
    ("Pediatrics", "Child Health", 1800),
    ("Orthopedics", "Musculoskeletal", 2400),
    ("Neurology", "Neurosciences", 2800),
    ("General Medicine", "Primary Care", 1500),
]

BRANCHES = ["Main Campus", "North Clinic", "Westside Center"]

PAKISTANI_FIRST_NAMES = [
    "Ali", "Ahmed", "Usman", "Bilal", "Hamza", "Zain", "Omar", "Hassan", "Hussain", "Saad",
    "Taha", "Fahad", "Kamran", "Faisal", "Salman", "Imran", "Tariq", "Waqas", "Adnan", "Danish",
    "Ayesha", "Fatima", "Zainab", "Hira", "Sana", "Amna", "Maryam", "Maham", "Anam", "Areeba",
    "Iqra", "Nimra", "Rabia", "Sadia", "Komal", "Nadia", "Bushra", "Hafsa", "Mahnoor", "Laiba",
]

PAKISTANI_LAST_NAMES = [
    "Khan", "Ahmed", "Ali", "Malik", "Raza", "Sheikh", "Siddiqui", "Qureshi", "Butt", "Chaudhry",
    "Hussain", "Iqbal", "Javed", "Mahmood", "Mirza", "Farooq", "Abbas", "Aslam", "Shah", "Baig",
    "Nawaz", "Yousaf", "Tahir", "Riaz", "Akram", "Mughal", "Bhatti", "Ghafoor", "Zafar", "Saeed",
]

VISIT_REASONS = {
    "Cardiology": ["Routine cardiology follow-up", "Blood pressure check", "ECG review", "Palpitations consult"],
    "Dermatology": ["Skin rash evaluation", "Acne follow-up", "Mole check", "Eczema consult"],
    "Pediatrics": ["Well-child visit", "Vaccination review", "Fever follow-up", "Growth check"],
    "Orthopedics": ["Knee pain assessment", "Back stiffness consult", "Post-fracture review", "Shoulder strain"],
    "Neurology": ["Migraine follow-up", "Dizziness evaluation", "Nerve tingling consult", "Sleep disturbance"],
    "General Medicine": ["Annual checkup", "Lab results review", "Mild flu symptoms", "General wellness"],
}


def _generate_slots(shift_date: str, start_time: str, end_time: str) -> list[tuple[str, str]]:
    """Return 30-minute (start_at, end_at) ISO-8601 tuples for a shift."""
    base_dt = datetime.strptime(f"{shift_date} {start_time}", "%Y-%m-%d %H:%M")
    end_dt = datetime.strptime(f"{shift_date} {end_time}", "%Y-%m-%d %H:%M")
    slots: list[tuple[str, str]] = []
    cur = base_dt
    while cur + timedelta(minutes=30) <= end_dt:
        nxt = cur + timedelta(minutes=30)
        slots.append((cur.strftime("%Y-%m-%dT%H:%M:%S"), nxt.strftime("%Y-%m-%dT%H:%M:%S")))
        cur = nxt
    return slots


def seed_database(
    reference_date: str | None = None,
    target_engine: Engine | None = None,
    clear_checkpoints: bool = True,
) -> dict[str, int]:
    """Wipe and deterministically re-seed clinic.db (and optionally checkpoints.db)."""
    ref_str = reference_date or os.getenv("SEED_REFERENCE_DATE", DEFAULT_REFERENCE_DATE)
    ref_date = date.fromisoformat(ref_str)

    rng = random.Random(42)
    fake = Faker()
    fake.seed_instance(42)

    active_engine = target_engine or engine
    Base.metadata.drop_all(bind=active_engine)
    Base.metadata.create_all(bind=active_engine)

    if clear_checkpoints:
        reset_checkpoints_db()

    session_factory = (
        SessionLocal if target_engine is None else
        lambda: Session(bind=active_engine, autoflush=False, autocommit=False, expire_on_commit=False)
    )

    with session_factory() as db:
        # 1. Seed 120 Patients (pat_001 is Sara Ahmed to match API/eval specs)
        patients: list[Patient] = [
            Patient(
                id="pat_001",
                name="Sara Ahmed",
                phone="+92-300-1112233",
                language_pref="en",
                preferred_branch="Main Campus",
            )
        ]
        for i in range(2, 121):
            patients.append(
                Patient(
                    id=f"pat_{i:03d}",
                    name=f"{rng.choice(PAKISTANI_FIRST_NAMES)} {rng.choice(PAKISTANI_LAST_NAMES)}",
                    phone=f"+92-3{rng.randint(0, 4)}{rng.randint(0, 9)}-{rng.randint(1000000, 9999999)}",
                    language_pref=rng.choices(["en", "ur"], weights=[0.85, 0.15])[0],
                    preferred_branch=rng.choice(BRANCHES),
                )
            )
        db.add_all(patients)

        # 2. Seed 18 Doctors (3 per specialty; doc_001 is Dr. Ayesha Khan)
        doctors: list[Doctor] = [
            Doctor(
                id="doc_001",
                name="Dr. Ayesha Khan",
                specialty="Cardiology",
                department="Internal Medicine",
                branch="Main Campus",
                consultation_fee=2500,
                active=True,
            )
        ]
        doc_idx = 2
        used_doctor_names: set[str] = {"Dr. Ayesha Khan"}
        for spec_idx, (specialty, department, base_fee) in enumerate(SPECIALTIES):
            count_for_spec = 2 if spec_idx == 0 else 3
            for j in range(count_for_spec):
                doc_name = f"Dr. {rng.choice(PAKISTANI_FIRST_NAMES)} {rng.choice(PAKISTANI_LAST_NAMES)}"
                while doc_name in used_doctor_names:
                    doc_name = f"Dr. {rng.choice(PAKISTANI_FIRST_NAMES)} {rng.choice(PAKISTANI_LAST_NAMES)}"
                used_doctor_names.add(doc_name)
                doctors.append(
                    Doctor(
                        id=f"doc_{doc_idx:03d}",
                        name=doc_name,
                        specialty=specialty,
                        department=department,
                        branch=BRANCHES[(doc_idx + j) % len(BRANCHES)],
                        consultation_fee=base_fee + rng.choice([0, 200, 500]),
                        active=True,
                    )
                )
                doc_idx += 1
        db.add_all(doctors)
        db.flush()

        # 3. Seed 252 Doctor Shifts (14 shifts per doctor across [-14, +13] days)
        shifts: list[DoctorShift] = []
        for d_i, doc in enumerate(doctors):
            # 7 historical shifts (every 2 days in [-14, -1]) + 7 future shifts (every 2 days in [0, +13])
            past_offsets = [-(14 - 2 * k) for k in range(7)]
            future_offsets = [2 * k + (d_i % 2) for k in range(7)]
            # Ensure doc_001 always has a morning shift on ref_date + 1 (2026-05-13)
            if doc.id == "doc_001":
                future_offsets = [0, 1, 3, 5, 7, 9, 11]

            for offset in past_offsets + future_offsets:
                s_date = (ref_date + timedelta(days=offset)).isoformat()
                if doc.id == "doc_001" and offset == 1:
                    start_t, end_t = "09:00", "12:00"
                elif rng.random() < 0.5:
                    start_t, end_t = "09:00", "12:00"
                else:
                    start_t, end_t = "14:00", "17:00"
                shifts.append(
                    DoctorShift(
                        doctor_id=doc.id,
                        date=s_date,
                        start_time=start_t,
                        end_time=end_t,
                        status="active",
                    )
                )
        db.add_all(shifts)
        db.flush()

        # 4. Seed 180 Appointments (historical completed/cancelled/no_show + future confirmed)
        doc_by_id = {d.id: d for d in doctors}
        appointments: list[Appointment] = []
        booked_keys: set[tuple[str, str]] = set()

        past_shifts = [s for s in shifts if s.date < ref_str]
        future_shifts = [s for s in shifts if s.date >= ref_str]

        # ~135 historical appointments
        while len(appointments) < 135:
            sh = rng.choice(past_shifts)
            slots = _generate_slots(sh.date, sh.start_time, sh.end_time)
            start_at, end_at = rng.choice(slots)
            if (sh.doctor_id, start_at) in booked_keys:
                continue
            booked_keys.add((sh.doctor_id, start_at))
            pat = rng.choice(patients)
            spec = doc_by_id[sh.doctor_id].specialty
            status = rng.choices(["completed", "cancelled", "no_show"], weights=[0.75, 0.15, 0.10])[0]
            appointments.append(
                Appointment(
                    patient_id=pat.id,
                    doctor_id=sh.doctor_id,
                    shift_id=sh.id,
                    start_at=start_at,
                    end_at=end_at,
                    urgency=rng.choices(["routine", "urgent"], weights=[0.9, 0.1])[0],
                    status=status,
                    visit_reason=rng.choice(VISIT_REASONS[spec]),
                    created_by=rng.choices(["manual", "agent"], weights=[0.6, 0.4])[0],
                )
            )

        # Reserve 2026-05-13T10:00:00 for doc_001 as open; pre-book 09:00-09:30 for realism
        doc1_next_shift = next(
            s for s in future_shifts
            if s.doctor_id == "doc_001" and s.date == (ref_date + timedelta(days=1)).isoformat()
        )
        reserved_open = f"{doc1_next_shift.date}T10:00:00"
        first_slot_start, first_slot_end = _generate_slots(
            doc1_next_shift.date, doc1_next_shift.start_time, doc1_next_shift.end_time
        )[0]
        booked_keys.add(("doc_001", first_slot_start))
        appointments.append(
            Appointment(
                patient_id="pat_002",
                doctor_id="doc_001",
                shift_id=doc1_next_shift.id,
                start_at=first_slot_start,
                end_at=first_slot_end,
                urgency="routine",
                status="confirmed",
                visit_reason="Blood pressure check",
                created_by="manual",
            )
        )

        # Fill up to 180 total appointments with future confirmed bookings
        while len(appointments) < 180:
            sh = rng.choice(future_shifts)
            slots = _generate_slots(sh.date, sh.start_time, sh.end_time)
            start_at, end_at = rng.choice(slots)
            if sh.doctor_id == "doc_001" and start_at == reserved_open:
                continue
            if (sh.doctor_id, start_at) in booked_keys:
                continue
            booked_keys.add((sh.doctor_id, start_at))
            pat = rng.choice(patients)
            spec = doc_by_id[sh.doctor_id].specialty
            appointments.append(
                Appointment(
                    patient_id=pat.id,
                    doctor_id=sh.doctor_id,
                    shift_id=sh.id,
                    start_at=start_at,
                    end_at=end_at,
                    urgency="routine",
                    status="confirmed",
                    visit_reason=rng.choice(VISIT_REASONS[spec]),
                    created_by=rng.choices(["manual", "agent"], weights=[0.5, 0.5])[0],
                )
            )
        db.add_all(appointments)

        # 5. Seed 15 Waitlist entries (mix of doctor-specific and specialty-wide)
        waitlist_entries: list[Waitlist] = []
        for idx in range(15):
            doc = doctors[idx % len(doctors)]
            waitlist_entries.append(
                Waitlist(
                    patient_id=patients[(idx + 10) % len(patients)].id,
                    doctor_id=doc.id if idx % 3 != 0 else None,
                    specialty=doc.specialty,
                    desired_window=rng.choice(["morning", "afternoon", "any"]),
                    priority=rng.choice([1, 2, 3]),
                    status="waiting",
                )
            )
        db.add_all(waitlist_entries)

        # 6. Seed 24 Episodic Memory rows (pat_001 has morning preference)
        mem_ts = f"{ref_str}T08:00:00"
        memories: list[EpisodicMemory] = [
            EpisodicMemory(
                patient_id="pat_001",
                pref_key="preferred_time_window",
                pref_value="morning",
                source="confirmed_booking",
                updated_at=mem_ts,
            ),
            EpisodicMemory(
                patient_id="pat_001",
                pref_key="preferred_branch",
                pref_value="Main Campus",
                source="user_stated",
                updated_at=mem_ts,
            ),
        ]
        for idx in range(2, 24):
            pat = patients[idx]
            key, val = (
                ("preferred_time_window", rng.choice(["morning", "afternoon"]))
                if idx % 2 == 0
                else ("preferred_doctor_id", doctors[idx % len(doctors)].id)
            )
            memories.append(
                EpisodicMemory(
                    patient_id=pat.id,
                    pref_key=key,
                    pref_value=val,
                    source="confirmed_booking",
                    updated_at=mem_ts,
                )
            )
        db.add_all(memories)
        db.commit()

        return {
            "patients": len(patients),
            "doctors": len(doctors),
            "doctor_shifts": len(shifts),
            "appointments": len(appointments),
            "waitlist": len(waitlist_entries),
            "episodic_memory": len(memories),
            "audit_logs": 0,
        }


if __name__ == "__main__":
    counts = seed_database()
    print(f"Seed complete: {counts}")
