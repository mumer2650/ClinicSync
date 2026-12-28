"""Structured-output Supervisor Agent for routing between specialist agents."""

from typing import Literal

from langchain_core.messages import AIMessage, SystemMessage
from langgraph.graph import END
from langgraph.types import Command

from app.agents.audit_helper import log_audit_event, now_ms
from app.agents.state import AgentState, RouteDecision
from app.config import MAX_STEPS_PER_TURN, SEED_REFERENCE_DATE, get_llm, invoke_with_backoff
from app.tools.memory_tools import format_patient_identity

SUPERVISOR_SYSTEM_PROMPT = """You are the Supervisor Orchestrator for ClinicSync, an outpatient clinic & appointment assistant.
Today's clinic reference date is {reference_date}.
Active patient: {patient_identity}.
{memory_block}

Route each user request to exactly ONE next_agent using structured output:
- "sql_analytics_agent": Questions about doctor availability, open slots, schedules, existing patient appointments, waitlist status, or clinic statistics (no-show rates, counts).
- "web_search_agent": General health preparation questions (e.g. fasting before blood tests, ECG prep), public medical guidelines, or general clinic policy info.
- "booking_agent": Requests to book, reschedule, cancel an appointment, or join the waitlist.
- "FINISH": When the specialist has already answered the user's question or completed the request, or for simple greetings/clarifications that need no tools. Populate `final_response` ONLY when `next_agent == "FINISH"`.

CRITICAL ROUTING RULE:
If the latest message is from a specialist agent (prefixed with `[From sql_analytics_agent]`, `[From web_search_agent]`, or `[From booking_agent]`) and it answers the user's request, you MUST return `next_agent="FINISH"` and put the full, clear, user-facing answer in `final_response` using clean Markdown formatting (short headings, bold labels, bullet points or a concise Markdown table for slots/stats/steps—never one dense paragraph). Preserve ALL exact numbers, doctor names, dates, and slot times. Never re-route to the same specialist agent to repeat work it just completed.

Clinical safety rule: ClinicSync provides scheduling, clinic navigation, and general preparation info only—never diagnose or prescribe.
Always provide a concise `reason` for your routing choice."""


def _format_memory_block(state: AgentState) -> str:
    flags = state.get("config_flags") or {}
    if not flags.get("use_memory", True):
        return ""
    memories = state.get("episodic_context") or []
    if not memories:
        return "Confirmed patient preferences: None recorded yet."
    lines = [f"- {m['pref_key']}: {m['pref_value']}" for m in memories]
    return "Confirmed patient preferences (episodic memory):\n" + "\n".join(lines)


def supervisor_node(
    state: AgentState,
) -> Command[Literal["sql_analytics_agent", "web_search_agent", "booking_agent", "__end__"]]:
    """Route to the next specialist agent or FINISH using structured output."""
    step_count = state.get("step_count", 0)
    turn_start = state.get("turn_start_ms") or now_ms()
    arch_mode = (state.get("config_flags") or {}).get("architecture_mode", "full")

    if step_count >= MAX_STEPS_PER_TURN:
        log_audit_event(
            thread_id=state["thread_id"],
            patient_id=state["patient_id"],
            turn_no=state.get("turn_no", 1),
            architecture_mode=arch_mode,
            supervisor_route="FINISH",
            route_reason=f"Reached step_count cap ({MAX_STEPS_PER_TURN}).",
            agent_name="supervisor",
            latency_ms=max(0, now_ms() - turn_start),
        )
        return Command(
            goto=END,
            update={
                "messages": [
                    AIMessage(
                        content="I reached the maximum reasoning steps for this turn. Please clarify or narrow your request."
                    )
                ]
            },
        )

    prompt = SUPERVISOR_SYSTEM_PROMPT.format(
        reference_date=SEED_REFERENCE_DATE,
        patient_identity=format_patient_identity(state["patient_id"], state.get("patient_profile")),
        memory_block=_format_memory_block(state),
    )

    llm = get_llm(temperature=0.0).with_structured_output(RouteDecision)
    supervisor_messages = [
        AIMessage(content=f"[From {m.name}]: {m.content}")
        if isinstance(m, AIMessage) and getattr(m, "name", None)
        else m
        for m in state["messages"]
    ]
    decision: RouteDecision = invoke_with_backoff(
        lambda: llm.invoke([SystemMessage(content=prompt), *supervisor_messages])
    )

    log_audit_event(
        thread_id=state["thread_id"],
        patient_id=state["patient_id"],
        turn_no=state.get("turn_no", 1),
        architecture_mode=arch_mode,
        supervisor_route=decision.next_agent,
        route_reason=decision.reason,
        agent_name="supervisor",
        latency_ms=max(0, now_ms() - turn_start),
    )

    if decision.next_agent == "FINISH":
        reply = decision.final_response or "How else can I assist you today?"
        return Command(
            goto=END,
            update={
                "step_count": step_count + 1,
                "messages": [AIMessage(content=reply)],
            },
        )

    return Command(
        goto=decision.next_agent,
        update={"step_count": step_count + 1},
    )
