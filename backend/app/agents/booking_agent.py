"""Booking & Conflict specialist agent with mandatory HITL interrupt() and memory updates."""

from datetime import datetime, timedelta
from typing import Any, Literal

from langchain_core.messages import AIMessage, SystemMessage
from langgraph.graph import END
from langgraph.types import Command, interrupt
from pydantic import BaseModel, Field
from sqlalchemy import select

from app.agents.audit_helper import log_audit_event, now_ms
from app.agents.state import AgentState
from app.agents.tool_runner import run_tool_agent
from app.config import SEED_REFERENCE_DATE, get_llm, invoke_with_backoff
from app.db.models import Doctor, DoctorShift
from app.db.session import SessionLocal
from app.tools.booking_tools import (
    BookingNotFoundError,
    BookingValidationError,
    SlotConflictError,
    cancel_booking,
    create_booking,
    find_alternative_slots,
    join_waitlist,
    reschedule_booking,
)
from app.tools.memory_tools import format_patient_identity, infer_and_save_booking_preferences
from app.tools.sql_read_tools import (
    get_doctor_availability,
    get_patient_appointments,
    get_waitlist_status,
)


class BookingActionProposal(BaseModel):
    """Structured booking/reschedule/cancel/waitlist payload extracted by the Booking Agent."""

    status: Literal["ready", "need_clarification", "unavailable"]
    clarification_message: str | None = Field(
        default=None,
        description="Message to user when status is need_clarification or unavailable.",
    )
    action_type: Literal[
        "book_appointment",
        "reschedule_appointment",
        "cancel_appointment",
        "join_waitlist",
    ] | None = None
    doctor_id: str | None = None
    doctor_name: str | None = None
    specialty: str | None = None
    shift_id: int | None = None
    start_at: str | None = None
    end_at: str | None = None
    urgency: Literal["routine", "urgent"] = "routine"
    visit_reason: str | None = None
    existing_appointment_id: int | None = None
    desired_window: str | None = None


BOOKING_LOOKUP_PROMPT = """You are the Booking & Conflict Agent for ClinicSync.
Today's clinic reference date is {reference_date}.
Active patient: {patient_identity}.
{memory_block}

First, use ONLY these read-only tools (`get_doctor_availability`, `get_patient_appointments`, `get_waitlist_status`) to verify exact doctor_id, shift_id, and open 30-min slot times (or existing appointment_id for reschedule/cancel).
If the user names BOTH a specific doctor AND a specialty (e.g., "Dermatology with Dr. Ayesha Khan"), also check that doctor by `doctor_name` alone (without filtering by specialty) so you can explicitly report any specialty mismatch (e.g., "Dr. Ayesha Khan is in Cardiology, not Dermatology") instead of claiming she is merely unavailable.
Explicit doctor, specialty, or time choices stated by the user in the current conversation always override historical saved preferences.
Do NOT call `book_appointment` or any write tool—you only look up verified details; the system handles confirmation and booking after your summary.
Always include the exact numeric `shift_id`, `doctor_id`, `start_at`, and `end_at` from the tool output in your summary."""

BOOKING_EXTRACT_PROMPT = """Extract a structured BookingActionProposal from the conversation and verified tool outputs.
- Set `status="ready"` ONLY when all required IDs (`doctor_id`, `shift_id`, `start_at`, `end_at` for booking; `existing_appointment_id` for cancel/reschedule) and ISO-8601 slot times (`YYYY-MM-DDTHH:MM:SS`) are verified.
- If a slot is unavailable or ambiguous, set `status="need_clarification"` or `"unavailable"` and provide a helpful `clarification_message` with alternatives."""


def _enrich_and_validate_pending(pending: dict[str, Any]) -> tuple[bool, str | None]:
    """Auto-resolve missing shift_id/end_at from DB if possible and validate required fields."""
    action = pending.get("action_type")
    if action in ("book_appointment", "reschedule_appointment"):
        start_at = pending.get("start_at")
        if start_at and not pending.get("end_at"):
            try:
                dt = datetime.strptime(start_at, "%Y-%m-%dT%H:%M:%S")
                pending["end_at"] = (dt + timedelta(minutes=30)).strftime("%Y-%m-%dT%H:%M:%S")
            except ValueError:
                pass

        with SessionLocal() as db:
            if not pending.get("doctor_id") and pending.get("doctor_name"):
                doc = db.execute(
                    select(Doctor).where(Doctor.name.ilike(f"%{pending['doctor_name']}%"), Doctor.active.is_(True))
                ).scalar_one_or_none()
                if doc:
                    pending["doctor_id"] = doc.id
                    pending["doctor_name"] = doc.name
                    pending["specialty"] = pending.get("specialty") or doc.specialty

            if not pending.get("shift_id") and pending.get("doctor_id") and start_at:
                target_date = start_at[:10]
                shifts = db.execute(
                    select(DoctorShift).where(
                        DoctorShift.doctor_id == pending["doctor_id"],
                        DoctorShift.date == target_date,
                        DoctorShift.status == "active",
                    )
                ).scalars().all()
                slot_hhmm = start_at[11:16]
                for sh in shifts:
                    if sh.start_time <= slot_hhmm < sh.end_time:
                        pending["shift_id"] = sh.id
                        break

        missing = [k for k in ("doctor_id", "shift_id", "start_at", "end_at") if not pending.get(k)]
        if action == "reschedule_appointment" and not pending.get("existing_appointment_id"):
            missing.append("existing_appointment_id")
        if missing:
            return False, f"I couldn't verify all slot details ({', '.join(missing)}). Could you clarify the doctor, date, and 30-minute time slot?"
        return True, None

    if action == "cancel_appointment" and not pending.get("existing_appointment_id"):
        return False, "Please specify which appointment ID you would like to cancel."
    if action == "join_waitlist" and not pending.get("specialty"):
        return False, "Please specify which medical specialty you want to join the waitlist for."
    return True, None


def _execute_booking_action(
    pending: dict[str, Any],
    update_memory: bool = True,
) -> tuple[dict[str, Any] | None, str, list[dict[str, Any]]]:
    """Execute the validated transactional write in booking_tools.py and update episodic memory."""
    action_type = pending["action_type"]
    with SessionLocal() as db:
        try:
            if action_type == "book_appointment":
                if not pending.get("shift_id") or not pending.get("doctor_id"):
                    raise BookingValidationError("Missing doctor_id or shift_id for booking.")
                result = create_booking(
                    db,
                    patient_id=pending["patient_id"],
                    doctor_id=pending["doctor_id"],
                    shift_id=int(pending["shift_id"]),
                    start_at=pending["start_at"],
                    end_at=pending["end_at"],
                    urgency=pending.get("urgency", "routine"),
                    visit_reason=pending.get("visit_reason"),
                    created_by="agent",
                )
                if update_memory:
                    infer_and_save_booking_preferences(db, pending["patient_id"], result)
                return (
                    result,
                    f"Your appointment with {result['doctor_name']} on {result['start_at']} is confirmed (Ref: #{result['id']}).",
                    [],
                )
            if action_type == "reschedule_appointment":
                result = reschedule_booking(
                    db,
                    appointment_id=int(pending["existing_appointment_id"]),
                    new_shift_id=int(pending["shift_id"]),
                    new_start_at=pending["start_at"],
                    new_end_at=pending["end_at"],
                )
                if update_memory:
                    infer_and_save_booking_preferences(db, pending["patient_id"], result)
                return (
                    result,
                    f"Your appointment #{result['id']} has been rescheduled to {result['start_at']} with {result['doctor_name']}.",
                    [],
                )
            if action_type == "cancel_appointment":
                result = cancel_booking(db, appointment_id=int(pending["existing_appointment_id"]))
                return (
                    result,
                    f"Appointment #{result['cancelled_appointment_id']} has been cancelled.",
                    [],
                )
            if action_type == "join_waitlist":
                result = join_waitlist(
                    db,
                    patient_id=pending["patient_id"],
                    specialty=pending["specialty"],
                    doctor_id=pending.get("doctor_id"),
                    desired_window=pending.get("desired_window") or "any",
                    priority=2 if pending.get("urgency") == "urgent" else 1,
                )
                return (
                    result,
                    f"You have been added to the {result['specialty']} waitlist (Ref: #{result['id']}).",
                    [],
                )
        except SlotConflictError as exc:
            return None, f"{exc} Please choose one of the available alternatives.", exc.suggested_alternatives
        except (BookingNotFoundError, BookingValidationError) as exc:
            return None, str(exc), []

    return None, "Unsupported booking action.", []


def booking_agent_node(state: AgentState) -> Command[Literal["verification_node", "booking_hitl", "supervisor", "__end__"]]:
    """Verify slot availability, prepare pending_action, and route to verifier (Version C) or HITL (Version B)."""
    flags = state.get("config_flags") or {}
    arch_mode = flags.get("architecture_mode", "full")
    memories = state.get("episodic_context") or []
    memory_block = (
        "Confirmed patient preferences:\n" + "\n".join(f"- {m['pref_key']}: {m['pref_value']}" for m in memories)
        if flags.get("use_memory", True) and memories
        else ""
    )

    verify_errors = state.get("verification_errors") or []
    retry_feedback = (
        "\n\nPREVIOUS VERIFICATION FAILED — fix ALL of these errors before proposing again:\n"
        + "\n".join(f"- {e}" for e in verify_errors)
        if verify_errors
        else ""
    )

    lookup_msg = run_tool_agent(
        state=state,
        agent_name="booking_agent",
        system_prompt=BOOKING_LOOKUP_PROMPT.format(
            reference_date=SEED_REFERENCE_DATE,
            patient_identity=format_patient_identity(state["patient_id"], state.get("patient_profile")),
            memory_block=memory_block,
        )
        + retry_feedback,
        tools=[get_doctor_availability, get_patient_appointments, get_waitlist_status],
        temperature=0.0,
        sql_query_type="SELECT",
    )

    extractor = get_llm(temperature=0.0).with_structured_output(BookingActionProposal)
    proposal: BookingActionProposal = invoke_with_backoff(
        lambda: extractor.invoke(
            [
                SystemMessage(content=BOOKING_EXTRACT_PROMPT + retry_feedback),
                *state["messages"],
                lookup_msg,
            ]
        )
    )

    if proposal.status != "ready" or not proposal.action_type:
        return Command(
            goto=END,
            update={
                "messages": [
                    AIMessage(
                        content=proposal.clarification_message or lookup_msg.content,
                        name="booking_agent",
                    )
                ],
                "step_count": state.get("step_count", 0) + 1,
            },
        )

    pending_action: dict[str, Any] = {
        "action_type": proposal.action_type,
        "patient_id": state["patient_id"],
        "doctor_id": proposal.doctor_id,
        "doctor_name": proposal.doctor_name,
        "specialty": proposal.specialty,
        "shift_id": proposal.shift_id,
        "start_at": proposal.start_at,
        "end_at": proposal.end_at,
        "urgency": proposal.urgency,
        "visit_reason": proposal.visit_reason,
        "existing_appointment_id": proposal.existing_appointment_id,
        "desired_window": proposal.desired_window,
    }

    is_valid, err_msg = _enrich_and_validate_pending(pending_action)
    if not is_valid:
        return Command(
            goto=END,
            update={
                "messages": [
                    AIMessage(
                        content=err_msg or lookup_msg.content,
                        name="booking_agent",
                    )
                ],
                "step_count": state.get("step_count", 0) + 1,
            },
        )

    # Version C (full): ALWAYS pass through Hybrid Verification Node before HITL/write
    if arch_mode == "full":
        return Command(
            goto="verification_node",
            update={"pending_action": pending_action},
        )

    # Version B (multi_no_verify): bypass verification_node
    turn_start = state.get("turn_start_ms") or now_ms()
    use_hitl = flags.get("use_hitl", True)
    use_memory = flags.get("use_memory", True)

    if use_hitl:
        log_audit_event(
            thread_id=state["thread_id"],
            patient_id=state["patient_id"],
            turn_no=state.get("turn_no", 1),
            architecture_mode=arch_mode,
            agent_name="booking_agent",
            tool_name=proposal.action_type,
            sql_query_type="NONE",
            verification_status="skipped",
            verify_retries=0,
            hitl_decision="pending",
            latency_ms=max(0, now_ms() - turn_start),
        )
        return Command(
            goto="booking_hitl",
            update={
                "pending_action": pending_action,
                "verification_status": "skipped",
            },
        )

    # Bypass HITL (ablation)
    result, reply_text, alternatives = _execute_booking_action(pending_action, update_memory=use_memory)
    log_audit_event(
        thread_id=state["thread_id"],
        patient_id=state["patient_id"],
        turn_no=state.get("turn_no", 1),
        architecture_mode=arch_mode,
        agent_name="booking_agent",
        tool_name=proposal.action_type,
        sql_query_type="WRITE" if result is not None else "NONE",
        verification_status="skipped",
        verify_retries=0,
        hitl_decision="bypassed",
        latency_ms=max(0, now_ms() - turn_start),
    )
    return Command(
        goto="supervisor",
        update={
            "pending_action": None,
            "verification_status": "skipped",
            "booking_result": result,
            "alternatives": alternatives,
            "messages": [AIMessage(content=reply_text)],
            "step_count": state.get("step_count", 0) + 1,
        },
    )


def booking_hitl_node(state: AgentState) -> Command[Literal["supervisor", "__end__"]]:
    """Pause via LangGraph interrupt() for human approval before committing any DB write."""
    pending = state.get("pending_action") or {}
    decision = interrupt(pending)
    resume_start = now_ms()

    flags = state.get("config_flags") or {}
    arch_mode = flags.get("architecture_mode", "full")
    use_memory = flags.get("use_memory", True)
    v_status = state.get("verification_status", "skipped")
    v_retries = state.get("verify_retries", 0)
    next_node: Literal["supervisor", "__end__"] = END if arch_mode == "single_agent" else "supervisor"
    approved = bool(decision.get("approved")) if isinstance(decision, dict) else bool(decision)

    if approved:
        result, reply_text, alternatives = _execute_booking_action(pending, update_memory=use_memory)
        log_audit_event(
            thread_id=state["thread_id"],
            patient_id=state["patient_id"],
            turn_no=state.get("turn_no", 1),
            architecture_mode=arch_mode,
            agent_name="booking_agent",
            tool_name=pending.get("action_type"),
            sql_query_type="WRITE" if result is not None else "NONE",
            verification_status=v_status,
            verify_retries=v_retries,
            hitl_decision="approved",
            latency_ms=max(0, now_ms() - resume_start),
        )
        return Command(
            goto=next_node,
            update={
                "pending_action": None,
                "booking_result": result,
                "alternatives": alternatives,
                "messages": [AIMessage(content=reply_text)],
                "step_count": state.get("step_count", 0) + 1,
            },
        )

    # Rejected: never write to appointments or episodic_memory; suggest alternatives
    alternatives: list[dict[str, Any]] = []
    if pending.get("doctor_id"):
        target_date = pending["start_at"][:10] if isinstance(pending.get("start_at"), str) else None
        with SessionLocal() as db:
            alternatives = find_alternative_slots(
                db,
                doctor_id=pending["doctor_id"],
                specialty=pending.get("specialty"),
                target_date=target_date,
                limit=3,
            )

    log_audit_event(
        thread_id=state["thread_id"],
        patient_id=state["patient_id"],
        turn_no=state.get("turn_no", 1),
        architecture_mode=arch_mode,
        agent_name="booking_agent",
        tool_name=pending.get("action_type"),
        sql_query_type="NONE",
        verification_status=v_status,
        verify_retries=v_retries,
        hitl_decision="rejected",
        latency_ms=max(0, now_ms() - resume_start),
    )
    return Command(
        goto=next_node,
        update={
            "pending_action": None,
            "booking_result": None,
            "alternatives": alternatives,
            "messages": [
                AIMessage(
                    content="No problem—I cancelled that booking request. Here are alternative open slots if you prefer another time."
                )
            ],
            "step_count": state.get("step_count", 0) + 1,
        },
    )
