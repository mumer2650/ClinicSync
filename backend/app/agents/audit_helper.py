"""Helper for writing structured rows to audit_logs."""

from datetime import datetime
import time

from app.config import MODEL_NAME
from app.db.models import AuditLog
from app.db.session import SessionLocal


def now_ms() -> int:
    """Return current epoch time in milliseconds."""
    return int(time.time() * 1000)


def log_audit_event(
    *,
    thread_id: str,
    patient_id: str,
    turn_no: int,
    architecture_mode: str = "full",
    supervisor_route: str | None = None,
    route_reason: str | None = None,
    agent_name: str | None = None,
    tool_name: str | None = None,
    sql_query_type: str = "NONE",
    verification_status: str | None = None,
    verify_retries: int = 0,
    hitl_decision: str = "n/a",
    latency_ms: int | None = None,
    model_used: str = MODEL_NAME,
) -> int:
    """Persist a single audit_logs row and return its generated ID."""
    with SessionLocal() as db:
        row = AuditLog(
            thread_id=thread_id,
            patient_id=patient_id,
            turn_no=turn_no,
            architecture_mode=architecture_mode,
            supervisor_route=supervisor_route,
            route_reason=route_reason,
            agent_name=agent_name,
            tool_name=tool_name,
            sql_query_type=sql_query_type,
            model_used=model_used,
            verification_status=verification_status,
            verify_retries=verify_retries,
            hitl_decision=hitl_decision,
            latency_ms=latency_ms,
            timestamp=datetime.now().strftime("%Y-%m-%dT%H:%M:%S"),
        )
        db.add(row)
        db.commit()
        db.refresh(row)
        return row.id
