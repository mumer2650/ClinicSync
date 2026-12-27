"""Pre-routing emergency triage guardrail node."""

import re
from typing import Literal

from langchain_core.messages import AIMessage, HumanMessage
from langgraph.graph import END
from langgraph.types import Command

from app.agents.audit_helper import log_audit_event, now_ms
from app.agents.state import AgentState

_RED_FLAG_PATTERN = re.compile(
    r"\b("
    r"chest pain|crushing chest|heart attack|"
    r"shortness of breath|can'?t breathe|difficulty breathing|trouble breathing|"
    r"stroke|facial drooping|slurred speech|sudden numbness|"
    r"severe bleeding|uncontrolled bleeding|unconscious|passed out|"
    r"suicidal|suicide|kill myself|self-harm|overdose"
    r")\b",
    re.IGNORECASE,
)

URGENT_CARE_MESSAGE = (
    "⚠️ **Urgent Medical Notice:** Based on the symptoms you described, please seek immediate "
    "emergency care—call **911** (or your local emergency number) or go to the nearest emergency "
    "department right away. ClinicSync cannot diagnose or triage medical emergencies."
)


def _latest_human_text(messages: list) -> str:
    for msg in reversed(messages):
        if isinstance(msg, HumanMessage):
            return str(msg.content)
        if isinstance(msg, dict) and msg.get("role") == "user":
            return str(msg.get("content", ""))
    return ""


def guardrail_node(state: AgentState) -> Command[Literal["supervisor", "single_agent", "__end__"]]:
    """Screen the latest user message for emergency red flags before normal routing."""
    flags = state.get("config_flags") or {}
    arch_mode = flags.get("architecture_mode", "full")
    next_node: Literal["supervisor", "single_agent"] = (
        "single_agent" if arch_mode == "single_agent" else "supervisor"
    )
    if not flags.get("use_guardrail", True):
        return Command(goto=next_node)

    text = _latest_human_text(state.get("messages", []))
    match = _RED_FLAG_PATTERN.search(text)
    if match:
        matched_term = match.group(0)
        turn_start = state.get("turn_start_ms") or now_ms()
        log_audit_event(
            thread_id=state["thread_id"],
            patient_id=state["patient_id"],
            turn_no=state.get("turn_no", 1),
            architecture_mode=arch_mode,
            supervisor_route="ESCALATED",
            route_reason=f"Emergency red flag detected: '{matched_term}'",
            agent_name="guardrail",
            tool_name="emergency_triage",
            sql_query_type="NONE",
            hitl_decision="n/a",
            latency_ms=max(0, now_ms() - turn_start),
        )
        return Command(
            goto=END,
            update={
                "escalated": True,
                "messages": [AIMessage(content=URGENT_CARE_MESSAGE)],
            },
        )

    return Command(goto=next_node)
