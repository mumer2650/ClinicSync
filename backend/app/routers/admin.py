"""Admin, shift simulation, audit log, and deterministic seed-reset endpoints."""

import json
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.config import SEED_REFERENCE_DATE
from app.db.models import Appointment, AuditLog, DoctorShift
from app.db.seed_db import seed_database
from app.db.session import get_db
from app.errors import ApiError
from app.routers.chat import reset_graph_cache

_EVAL_RESULTS_DIR = Path(__file__).resolve().parents[3] / "evaluation" / "results"

router = APIRouter(prefix="/api", tags=["admin"])


class ShiftUpdateRequest(BaseModel):
    shift_id: int
    status: Literal["active", "delayed", "cancelled"]
    delay_minutes: int | None = None


class SeedResetRequest(BaseModel):
    reference_date: str | None = None


@router.get("/audit")
def get_audit_logs(
    thread_id: str | None = Query(default=None),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Return audit_logs rows filtered by thread_id, or the latest 100 rows."""
    stmt = select(AuditLog)
    if thread_id:
        stmt = stmt.where(AuditLog.thread_id == thread_id).order_by(AuditLog.id.asc())
    else:
        stmt = stmt.order_by(AuditLog.id.desc()).limit(100)

    rows = db.execute(stmt).scalars().all()
    return {
        "logs": [
            {
                "id": r.id,
                "thread_id": r.thread_id,
                "patient_id": r.patient_id,
                "turn_no": r.turn_no,
                "architecture_mode": r.architecture_mode,
                "supervisor_route": r.supervisor_route,
                "route_reason": r.route_reason,
                "agent_name": r.agent_name,
                "tool_name": r.tool_name,
                "sql_query_type": r.sql_query_type,
                "model_used": r.model_used,
                "verification_status": r.verification_status,
                "verify_retries": r.verify_retries,
                "hitl_decision": r.hitl_decision,
                "latency_ms": r.latency_ms,
                "timestamp": r.timestamp,
            }
            for r in rows
        ]
    }


@router.patch("/admin/shifts")
def update_shift_status(
    req: ShiftUpdateRequest,
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Toggle a doctor shift status (active/delayed/cancelled) for conflict & admin demos."""
    shift = db.get(DoctorShift, req.shift_id)
    if not shift:
        raise ApiError(status_code=404, code="NOT_FOUND", message=f"Shift {req.shift_id} not found.")

    shift.status = req.status
    affected_count = (
        db.execute(
            select(func.count(Appointment.id)).where(
                Appointment.shift_id == shift.id,
                Appointment.status.in_(["confirmed", "pending_confirmation"]),
            )
        ).scalar()
        or 0
    )
    db.commit()
    return {
        "shift_id": shift.id,
        "status": shift.status,
        "affected_appointments_count": affected_count,
    }


@router.post("/admin/seed-reset")
def reset_seed(req: SeedResetRequest | None = None) -> dict[str, Any]:
    """Wipe and re-seed clinic.db and checkpoints.db to deterministic baseline."""
    ref_date = (req.reference_date if req and req.reference_date else SEED_REFERENCE_DATE)
    reset_graph_cache()
    counts = seed_database(reference_date=ref_date, clear_checkpoints=True)
    return {
        "status": "reset_complete",
        "reference_date": ref_date,
        "counts": counts,
    }


def _read_json_if_exists(path: Path) -> list[dict[str, Any]]:
    if not path.exists():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except (json.JSONDecodeError, OSError):
        return []


@router.get("/admin/eval-results")
def get_eval_results() -> dict[str, Any]:
    """Return deterministic A/B/C summaries, judge scores, and scenario pass/fail matrix."""
    summary = _read_json_if_exists(_EVAL_RESULTS_DIR / "ablation_summary.json")
    judge_scores = _read_json_if_exists(_EVAL_RESULTS_DIR / "judge_scores.json")
    raw_traces = _read_json_if_exists(_EVAL_RESULTS_DIR / "eval_traces.json")

    scenario_matrix = [
        {
            "scenario_id": t.get("scenario_id"),
            "category": t.get("category"),
            "architecture_mode": t.get("architecture_mode"),
            "passed": bool(t.get("passed")),
            "memory_polluted": bool(
                t.get("memory_polluted")
                or any(bool(turn.get("memory_polluted")) for turn in (t.get("turns") or []))
            ),
            "turn_count": len(t.get("turns") or []),
            "total_latency_ms": round(
                sum(float(turn.get("latency_ms") or 0) for turn in (t.get("turns") or [])),
                1,
            ),
        }
        for t in raw_traces
    ]

    return {
        "summary": summary,
        "judge_scores": judge_scores,
        "scenario_matrix": scenario_matrix,
    }
