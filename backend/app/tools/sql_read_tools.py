"""Typed, parameterized read-only SQL tools and guarded SELECT fallback."""

from datetime import datetime, timedelta
from pathlib import Path
import re
from typing import Any, Literal

from langchain_core.tools import tool
from pydantic import BaseModel, Field

from app.db.session import get_readonly_connection

ALLOWED_TABLES = frozenset(
    {"doctors", "doctor_shifts", "appointments", "waitlist", "patients"}
)

FORBIDDEN_SQL_KEYWORDS = re.compile(
    r"\b(INSERT|UPDATE|DELETE|DROP|ALTER|ATTACH|DETACH|PRAGMA|REPLACE|CREATE|VACUUM)\b",
    re.IGNORECASE,
)

TABLE_REF_PATTERN = re.compile(
    r"\b(?:FROM|JOIN)\s+([a-zA-Z_][a-zA-Z0-9_]*)",
    re.IGNORECASE,
)

LIMIT_PATTERN = re.compile(r"\bLIMIT\s+(\d+)\b", re.IGNORECASE)


def _compute_30min_slots(shift_date: str, start_time: str, end_time: str) -> list[tuple[str, str]]:
    """Generate 30-minute (start_at, end_at) ISO-8601 tuples for a shift."""
    cur = datetime.strptime(f"{shift_date} {start_time}", "%Y-%m-%d %H:%M")
    end_dt = datetime.strptime(f"{shift_date} {end_time}", "%Y-%m-%d %H:%M")
    slots: list[tuple[str, str]] = []
    while cur + timedelta(minutes=30) <= end_dt:
        nxt = cur + timedelta(minutes=30)
        slots.append((cur.strftime("%Y-%m-%dT%H:%M:%S"), nxt.strftime("%Y-%m-%dT%H:%M:%S")))
        cur = nxt
    return slots


def _matches_window(start_at: str, window: str | None) -> bool:
    """Filter slot start_at by morning (<12:00) or afternoon (>=12:00)."""
    if not window or window.lower() == "any":
        return True
    hour = int(start_at[11:13])
    if window.lower() == "morning":
        return hour < 12
    if window.lower() == "afternoon":
        return hour >= 12
    return True


def query_doctor_availability(
    specialty: str | None = None,
    date: str | None = None,
    window: str | None = None,
    doctor_name: str | None = None,
    db_path: Path | None = None,
) -> list[dict[str, Any]]:
    """Query active doctors, shifts, and open 30-min slots via mode=ro."""
    conn = get_readonly_connection(db_path)
    try:
        sql = """
            SELECT d.id AS doctor_id, d.name AS doctor_name, d.specialty, d.department,
                   d.branch, d.consultation_fee,
                   s.id AS shift_id, s.date, s.start_time, s.end_time, s.status AS shift_status
            FROM doctors d
            JOIN doctor_shifts s ON s.doctor_id = d.id
            WHERE d.active = 1 AND s.status = 'active'
        """
        params: list[Any] = []
        if specialty:
            sql += " AND LOWER(d.specialty) = LOWER(?)"
            params.append(specialty)
        if date:
            sql += " AND s.date = ?"
            params.append(date)
        if doctor_name:
            sql += " AND (LOWER(d.name) LIKE LOWER(?) OR LOWER(d.id) = LOWER(?))"
            params.extend([f"%{doctor_name}%", doctor_name.strip()])
        sql += " ORDER BY s.date ASC, d.id ASC, s.start_time ASC LIMIT 50"

        shift_rows = conn.execute(sql, params).fetchall()
        if not shift_rows:
            return []

        shift_ids = [r["shift_id"] for r in shift_rows]
        placeholders = ",".join("?" for _ in shift_ids)
        appt_rows = conn.execute(
            f"""
            SELECT shift_id, start_at, end_at
            FROM appointments
            WHERE shift_id IN ({placeholders})
              AND status IN ('confirmed', 'pending_confirmation')
            """,
            shift_ids,
        ).fetchall()

        booked_by_shift: dict[int, set[str]] = {}
        for a in appt_rows:
            booked_by_shift.setdefault(a["shift_id"], set()).add(a["start_at"])

        results: list[dict[str, Any]] = []
        for row in shift_rows:
            booked = booked_by_shift.get(row["shift_id"], set())
            open_slots = [
                {"start_at": s, "end_at": e}
                for s, e in _compute_30min_slots(row["date"], row["start_time"], row["end_time"])
                if s not in booked and _matches_window(s, window)
            ]
            if open_slots:
                results.append(
                    {
                        "doctor_id": row["doctor_id"],
                        "doctor_name": row["doctor_name"],
                        "specialty": row["specialty"],
                        "department": row["department"],
                        "branch": row["branch"],
                        "consultation_fee": row["consultation_fee"],
                        "shift_id": row["shift_id"],
                        "date": row["date"],
                        "open_slots": open_slots,
                    }
                )
        return results
    finally:
        conn.close()


def query_clinic_stats(
    metric: Literal["appointment_counts", "no_show_rate", "cancellation_rate", "waitlist_count"],
    specialty: str | None = None,
    date_from: str | None = None,
    date_to: str | None = None,
    db_path: Path | None = None,
) -> dict[str, Any]:
    """Compute clinic operational statistics via mode=ro."""
    conn = get_readonly_connection(db_path)
    try:
        if metric == "waitlist_count":
            sql = "SELECT specialty, COUNT(*) AS count FROM waitlist WHERE status = 'waiting'"
            params: list[Any] = []
            if specialty:
                sql += " AND LOWER(specialty) = LOWER(?)"
                params.append(specialty)
            sql += " GROUP BY specialty"
            rows = [dict(r) for r in conn.execute(sql, params).fetchall()]
            return {
                "metric": metric,
                "specialty": specialty,
                "total_waiting": sum(r["count"] for r in rows),
                "breakdown": rows,
            }

        sql = """
            SELECT a.status, COUNT(*) AS count
            FROM appointments a
            JOIN doctors d ON d.id = a.doctor_id
            WHERE 1=1
        """
        params = []
        if specialty:
            sql += " AND LOWER(d.specialty) = LOWER(?)"
            params.append(specialty)
        if date_from:
            sql += " AND substr(a.start_at, 1, 10) >= ?"
            params.append(date_from)
        if date_to:
            sql += " AND substr(a.start_at, 1, 10) <= ?"
            params.append(date_to)
        sql += " GROUP BY a.status"

        rows = conn.execute(sql, params).fetchall()
        counts = {r["status"]: r["count"] for r in rows}
        total = sum(counts.values())

        result: dict[str, Any] = {
            "metric": metric,
            "specialty": specialty,
            "date_from": date_from,
            "date_to": date_to,
            "total_appointments": total,
            "status_breakdown": counts,
        }
        if metric == "no_show_rate":
            result["no_show_rate"] = round(counts.get("no_show", 0) / total, 4) if total else 0.0
        elif metric == "cancellation_rate":
            result["cancellation_rate"] = round(counts.get("cancelled", 0) / total, 4) if total else 0.0
        return result
    finally:
        conn.close()


def query_patient_appointments(
    patient_id: str,
    status: str | None = None,
    db_path: Path | None = None,
) -> list[dict[str, Any]]:
    """Retrieve appointments for a specific patient via mode=ro."""
    conn = get_readonly_connection(db_path)
    try:
        sql = """
            SELECT a.id, a.patient_id, a.doctor_id, d.name AS doctor_name, d.specialty,
                   a.shift_id, a.start_at, a.end_at, a.urgency, a.status,
                   a.visit_reason, a.created_by
            FROM appointments a
            JOIN doctors d ON d.id = a.doctor_id
            WHERE a.patient_id = ?
        """
        params: list[Any] = [patient_id]
        if status:
            sql += " AND a.status = ?"
            params.append(status)
        sql += " ORDER BY a.start_at ASC LIMIT 50"
        return [dict(r) for r in conn.execute(sql, params).fetchall()]
    finally:
        conn.close()


def query_waitlist_status(
    patient_id: str | None = None,
    specialty: str | None = None,
    db_path: Path | None = None,
) -> list[dict[str, Any]]:
    """Retrieve waitlist entries via mode=ro."""
    conn = get_readonly_connection(db_path)
    try:
        sql = """
            SELECT w.id, w.patient_id, w.doctor_id, w.specialty,
                   w.desired_window, w.priority, w.status
            FROM waitlist w
            WHERE 1=1
        """
        params: list[Any] = []
        if patient_id:
            sql += " AND w.patient_id = ?"
            params.append(patient_id)
        if specialty:
            sql += " AND LOWER(w.specialty) = LOWER(?)"
            params.append(specialty)
        sql += " ORDER BY w.priority DESC, w.id ASC LIMIT 50"
        return [dict(r) for r in conn.execute(sql, params).fetchall()]
    finally:
        conn.close()


def validate_readonly_sql(query: str) -> str:
    """Validate and normalize an ad-hoc SELECT query according to strict safety rules."""
    cleaned = query.strip().rstrip(";").strip()
    if not cleaned:
        raise ValueError("SQL query cannot be empty.")
    if ";" in cleaned:
        raise ValueError("Multi-statement SQL queries are forbidden.")
    if not re.match(r"^SELECT\b", cleaned, re.IGNORECASE):
        raise ValueError("Only SELECT statements are allowed.")
    if FORBIDDEN_SQL_KEYWORDS.search(cleaned):
        raise ValueError("Query contains forbidden SQL keywords.")

    referenced = {m.lower() for m in TABLE_REF_PATTERN.findall(cleaned)}
    if not referenced:
        raise ValueError("Query must reference at least one allowed table via FROM/JOIN.")
    disallowed = referenced - ALLOWED_TABLES
    if disallowed:
        raise ValueError(f"Access to table(s) {sorted(disallowed)} is forbidden.")

    limit_match = LIMIT_PATTERN.search(cleaned)
    if limit_match:
        requested_limit = int(limit_match.group(1))
        if requested_limit > 50:
            cleaned = LIMIT_PATTERN.sub("LIMIT 50", cleaned, count=1)
    else:
        cleaned = f"{cleaned} LIMIT 50"
    return cleaned


def execute_readonly_sql(query: str, db_path: Path | None = None) -> list[dict[str, Any]]:
    """Validate and execute a single SELECT query on the mode=ro SQLite connection."""
    safe_sql = validate_readonly_sql(query)
    conn = get_readonly_connection(db_path)
    try:
        return [dict(r) for r in conn.execute(safe_sql).fetchall()]
    finally:
        conn.close()


# --- LangChain @tool wrappers ---

class DoctorAvailabilityInput(BaseModel):
    specialty: str | None = Field(default=None, description="Medical specialty, e.g. Cardiology.")
    date: str | None = Field(default=None, description="Date in YYYY-MM-DD format.")
    window: str | None = Field(default=None, description="Time window: morning, afternoon, or any.")
    doctor_name: str | None = Field(default=None, description="Partial or full doctor name.")


@tool(args_schema=DoctorAvailabilityInput)
def get_doctor_availability(
    specialty: str | None = None,
    date: str | None = None,
    window: str | None = None,
    doctor_name: str | None = None,
) -> list[dict[str, Any]]:
    """Get active doctors and their open 30-minute appointment slots."""
    return query_doctor_availability(specialty=specialty, date=date, window=window, doctor_name=doctor_name)


class ClinicStatsInput(BaseModel):
    metric: Literal["appointment_counts", "no_show_rate", "cancellation_rate", "waitlist_count"] = Field(
        description="Metric to compute."
    )
    specialty: str | None = Field(default=None, description="Optional specialty filter.")
    date_from: str | None = Field(default=None, description="Start date YYYY-MM-DD.")
    date_to: str | None = Field(default=None, description="End date YYYY-MM-DD.")


@tool(args_schema=ClinicStatsInput)
def get_clinic_stats(
    metric: Literal["appointment_counts", "no_show_rate", "cancellation_rate", "waitlist_count"],
    specialty: str | None = None,
    date_from: str | None = None,
    date_to: str | None = None,
) -> dict[str, Any]:
    """Compute clinic statistics (appointment counts, no-show rate, cancellation rate, or waitlist count)."""
    return query_clinic_stats(metric=metric, specialty=specialty, date_from=date_from, date_to=date_to)


class PatientAppointmentsInput(BaseModel):
    patient_id: str = Field(description="Patient ID, e.g. pat_001.")
    status: str | None = Field(default=None, description="Optional status filter: confirmed, cancelled, completed.")


@tool(args_schema=PatientAppointmentsInput)
def get_patient_appointments(patient_id: str, status: str | None = None) -> list[dict[str, Any]]:
    """List appointments for a given patient."""
    return query_patient_appointments(patient_id=patient_id, status=status)


class WaitlistStatusInput(BaseModel):
    patient_id: str | None = Field(default=None, description="Optional patient ID.")
    specialty: str | None = Field(default=None, description="Optional specialty filter.")


@tool(args_schema=WaitlistStatusInput)
def get_waitlist_status(patient_id: str | None = None, specialty: str | None = None) -> list[dict[str, Any]]:
    """Check current waitlist entries for a patient or specialty."""
    return query_waitlist_status(patient_id=patient_id, specialty=specialty)


class ReadonlySqlInput(BaseModel):
    query: str = Field(description="Single SELECT SQL query over doctors, doctor_shifts, appointments, waitlist, or patients.")


@tool(args_schema=ReadonlySqlInput)
def run_readonly_sql(query: str) -> list[dict[str, Any]]:
    """Fallback read-only SQL tool for ad-hoc SELECT analytics queries (max 50 rows)."""
    return execute_readonly_sql(query=query)
