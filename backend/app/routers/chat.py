"""Chat and HITL resume endpoints backed by the compiled LangGraph StateGraph."""

from typing import Any, Literal

from fastapi import APIRouter, Depends
from langchain_core.messages import HumanMessage
from langgraph.types import Command
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.agents.audit_helper import now_ms
from app.agents.graph import build_graph
from app.db.models import AuditLog
from app.db.session import get_db
from app.errors import ApiError
from app.tools.memory_tools import get_patient_memory, get_patient_profile

router = APIRouter(tags=["chat"])

_GRAPH_INSTANCE: Any = None


def get_graph() -> Any:
    """Return a lazily compiled StateGraph singleton."""
    global _GRAPH_INSTANCE
    if _GRAPH_INSTANCE is None:
        _GRAPH_INSTANCE = build_graph()
    return _GRAPH_INSTANCE


def reset_graph_cache() -> None:
    """Reset the cached StateGraph so checkpoints.db can be wiped cleanly."""
    global _GRAPH_INSTANCE
    if _GRAPH_INSTANCE is not None:
        checkpointer = getattr(_GRAPH_INSTANCE, "checkpointer", None)
        conn = getattr(checkpointer, "conn", None)
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass
    _GRAPH_INSTANCE = None


class ConfigFlags(BaseModel):
    architecture_mode: Literal["single_agent", "multi_no_verify", "full"] = "full"
    use_memory: bool = True
    use_guardrail: bool = True
    use_hitl: bool = True


class ChatRequest(BaseModel):
    thread_id: str
    patient_id: str
    message: str
    config_flags: ConfigFlags = Field(default_factory=ConfigFlags)


class ChatResumeRequest(BaseModel):
    thread_id: str
    approved: bool
    user_note: str | None = None


def _serialize_audit_row(row: AuditLog) -> dict[str, Any]:
    return {
        "id": row.id,
        "thread_id": row.thread_id,
        "patient_id": row.patient_id,
        "turn_no": row.turn_no,
        "architecture_mode": row.architecture_mode,
        "supervisor_route": row.supervisor_route,
        "route_reason": row.route_reason,
        "agent_name": row.agent_name,
        "tool_name": row.tool_name,
        "sql_query_type": row.sql_query_type,
        "model_used": row.model_used,
        "verification_status": row.verification_status,
        "verify_retries": row.verify_retries,
        "hitl_decision": row.hitl_decision,
        "latency_ms": row.latency_ms,
        "timestamp": row.timestamp,
    }


def _build_pending_reply(pending: dict[str, Any]) -> str:
    action = pending.get("action_type", "booking")
    doc_name = pending.get("doctor_name") or pending.get("specialty") or "the clinic"
    start_at = pending.get("start_at") or ""
    if action == "cancel_appointment":
        return f"Please confirm cancelling appointment #{pending.get('existing_appointment_id')}."
    if action == "join_waitlist":
        return f"Please confirm joining the {pending.get('specialty', '')} waitlist."
    return f"I found an open slot with {doc_name} at {start_at}. Please confirm to finalize your {action.replace('_', ' ')}."


@router.post("/chat")
def post_chat(req: ChatRequest, db: Session = Depends(get_db)) -> dict[str, Any]:
    """Execute one turn of the multi-agent LangGraph workflow."""
    flags = req.config_flags.model_dump()
    max_turn = db.execute(
        select(func.max(AuditLog.turn_no)).where(AuditLog.thread_id == req.thread_id)
    ).scalar()
    turn_no = (max_turn or 0) + 1

    episodic_context = get_patient_memory(req.patient_id) if flags.get("use_memory", True) else []
    patient_profile = get_patient_profile(req.patient_id)

    initial_state = {
        "messages": [HumanMessage(content=req.message)],
        "thread_id": req.thread_id,
        "patient_id": req.patient_id,
        "patient_profile": patient_profile,
        "turn_no": turn_no,
        "step_count": 0,
        "config_flags": flags,
        "episodic_context": episodic_context,
        "pending_action": None,
        "verify_retries": 0,
        "verification_status": "skipped",
        "verification_errors": [],
        "booking_result": None,
        "alternatives": [],
        "escalated": False,
        "turn_start_ms": now_ms(),
    }

    graph = get_graph()
    out = graph.invoke(initial_state, config={"configurable": {"thread_id": req.thread_id}})

    if "__interrupt__" in out and out["__interrupt__"]:
        pending_action = out["__interrupt__"][0].value
        status_str = "awaiting_approval"
        reply = _build_pending_reply(pending_action)
    else:
        pending_action = None
        status_str = "escalated" if out.get("escalated") else "completed"
        msgs = out.get("messages") or []
        reply = str(msgs[-1].content) if msgs else ""

    trace_rows = (
        db.execute(
            select(AuditLog)
            .where(AuditLog.thread_id == req.thread_id, AuditLog.turn_no == turn_no)
            .order_by(AuditLog.id.asc())
        )
        .scalars()
        .all()
    )

    return {
        "thread_id": req.thread_id,
        "turn_no": turn_no,
        "status": status_str,
        "reply": reply,
        "pending_action": pending_action,
        "trace": [_serialize_audit_row(r) for r in trace_rows],
    }


@router.post("/chat/resume")
def post_chat_resume(req: ChatResumeRequest) -> dict[str, Any]:
    """Resume a paused HITL LangGraph thread via Command(resume=...)."""
    graph = get_graph()
    cfg = {"configurable": {"thread_id": req.thread_id}}
    state_snapshot = graph.get_state(cfg)

    has_interrupt = bool(
        state_snapshot
        and getattr(state_snapshot, "tasks", None)
        and any(getattr(t, "interrupts", None) for t in state_snapshot.tasks)
    )
    if not has_interrupt:
        raise ApiError(
            status_code=400,
            code="THREAD_NOT_PAUSED",
            message=f"Thread '{req.thread_id}' has no active HITL interrupt to resume.",
        )

    out = graph.invoke(
        Command(resume={"approved": req.approved, "user_note": req.user_note}),
        config=cfg,
    )

    booking = out.get("booking_result")
    alternatives = out.get("alternatives") or []
    turn_no = out.get("turn_no", 1)
    msgs = out.get("messages") or []
    reply = str(msgs[-1].content) if msgs else ""

    if req.approved and booking is None and alternatives:
        raise ApiError(
            status_code=409,
            code="SLOT_CONFLICT",
            message="The requested slot was booked while awaiting approval.",
            details={"alternatives": alternatives},
        )

    return {
        "thread_id": req.thread_id,
        "turn_no": turn_no,
        "status": "completed",
        "reply": reply,
        "booking": booking,
        "alternatives": alternatives,
    }
