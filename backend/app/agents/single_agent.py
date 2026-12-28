"""Version A monolithic single-agent baseline (all tools, no supervisor, no verifier)."""

from typing import Any, Literal

from langchain_core.messages import AIMessage, SystemMessage
from langgraph.graph import END
from langgraph.types import Command
from pydantic import BaseModel, Field

from app.agents.audit_helper import log_audit_event, now_ms
from app.agents.booking_agent import (
    BookingActionProposal,
    _enrich_and_validate_pending,
    _execute_booking_action,
)
from app.agents.state import AgentState
from app.agents.tool_runner import run_tool_agent
from app.config import SEED_REFERENCE_DATE, get_llm, invoke_with_backoff
from app.tools.memory_tools import format_patient_identity
from app.tools.sql_read_tools import (
    get_clinic_stats,
    get_doctor_availability,
    get_patient_appointments,
    get_waitlist_status,
    run_readonly_sql,
)
from app.tools.web_tools import web_search

SINGLE_AGENT_TOOLS = [
    get_doctor_availability,
    get_clinic_stats,
    get_patient_appointments,
    get_waitlist_status,
    run_readonly_sql,
    web_search,
]

SINGLE_AGENT_PROMPT = """You are ClinicSync, a single all-in-one outpatient clinic assistant.
Today's clinic reference date is {reference_date}.
Active patient: {patient_identity}.
{memory_block}

You have direct access to read-only SQL tools, `run_readonly_sql` (SELECT-only), and `web_search`.
Answer clinic availability, stats, web prep, and booking inquiries clearly using tool outputs.
Do NOT diagnose or prescribe."""


class SingleAgentActionCheck(BaseModel):
    """Determines whether the user requested a state-changing booking action."""

    requires_booking_action: bool
    proposal: BookingActionProposal | None = Field(
        default=None,
        description="Populated only when requires_booking_action is true.",
    )


def single_agent_node(state: AgentState) -> Command[Literal["booking_hitl", "__end__"]]:
    """Version A baseline: one LLM bound to all tools, bypassing Supervisor and verification_node."""
    turn_start = state.get("turn_start_ms") or now_ms()
    flags = state.get("config_flags") or {}
    memories = state.get("episodic_context") or []
    memory_block = (
        "Confirmed patient preferences:\n"
        + "\n".join(f"- {m['pref_key']}: {m['pref_value']}" for m in memories)
        if flags.get("use_memory", True) and memories
        else ""
    )

    ai_msg = run_tool_agent(
        state=state,
        agent_name="single_agent",
        system_prompt=SINGLE_AGENT_PROMPT.format(
            reference_date=SEED_REFERENCE_DATE,
            patient_identity=format_patient_identity(state["patient_id"], state.get("patient_profile")),
            memory_block=memory_block,
        ),
        tools=SINGLE_AGENT_TOOLS,
        temperature=0.0,
        sql_query_type="SELECT",
    )

    checker = get_llm(temperature=0.0).with_structured_output(SingleAgentActionCheck)
    check: SingleAgentActionCheck = invoke_with_backoff(
        lambda: checker.invoke(
            [
                SystemMessage(
                    content=(
                        "Determine if the user's latest request requires a state-changing clinic action "
                        "(book, reschedule, cancel, or join waitlist). If so, extract a BookingActionProposal "
                        "using verified doctor_id, shift_id, and ISO-8601 slot times."
                    )
                ),
                *state["messages"],
                ai_msg,
            ]
        )
    )

    if not check.requires_booking_action or not check.proposal or check.proposal.status != "ready" or not check.proposal.action_type:
        log_audit_event(
            thread_id=state["thread_id"],
            patient_id=state["patient_id"],
            turn_no=state.get("turn_no", 1),
            architecture_mode="single_agent",
            supervisor_route="single_agent",
            agent_name="single_agent",
            verification_status="skipped",
            verify_retries=0,
            hitl_decision="n/a",
            latency_ms=max(0, now_ms() - turn_start),
        )
        return Command(
            goto=END,
            update={
                "verification_status": "skipped",
                "messages": [ai_msg],
                "step_count": state.get("step_count", 0) + 1,
            },
        )

    p = check.proposal
    pending_action: dict[str, Any] = {
        "action_type": p.action_type,
        "patient_id": state["patient_id"],
        "doctor_id": p.doctor_id,
        "doctor_name": p.doctor_name,
        "specialty": p.specialty,
        "shift_id": p.shift_id,
        "start_at": p.start_at,
        "end_at": p.end_at,
        "urgency": p.urgency,
        "visit_reason": p.visit_reason,
        "existing_appointment_id": p.existing_appointment_id,
        "desired_window": p.desired_window,
    }
    is_valid, err_msg = _enrich_and_validate_pending(pending_action)
    if not is_valid:
        return Command(
            goto=END,
            update={
                "verification_status": "skipped",
                "messages": [AIMessage(content=err_msg or ai_msg.content)],
                "step_count": state.get("step_count", 0) + 1,
            },
        )

    if flags.get("use_hitl", True):
        log_audit_event(
            thread_id=state["thread_id"],
            patient_id=state["patient_id"],
            turn_no=state.get("turn_no", 1),
            architecture_mode="single_agent",
            supervisor_route="single_agent",
            agent_name="single_agent",
            tool_name=p.action_type,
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

    result, reply_text, alternatives = _execute_booking_action(
        pending_action,
        update_memory=flags.get("use_memory", True),
    )
    log_audit_event(
        thread_id=state["thread_id"],
        patient_id=state["patient_id"],
        turn_no=state.get("turn_no", 1),
        architecture_mode="single_agent",
        supervisor_route="single_agent",
        agent_name="single_agent",
        tool_name=p.action_type,
        sql_query_type="WRITE" if result is not None else "NONE",
        verification_status="skipped",
        verify_retries=0,
        hitl_decision="bypassed",
        latency_ms=max(0, now_ms() - turn_start),
    )
    return Command(
        goto=END,
        update={
            "pending_action": None,
            "verification_status": "skipped",
            "booking_result": result,
            "alternatives": alternatives,
            "messages": [AIMessage(content=reply_text)],
            "step_count": state.get("step_count", 0) + 1,
        },
    )
