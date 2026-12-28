"""Read-only SQL Analytics specialist agent."""

from typing import Literal

from langgraph.types import Command

from app.agents.state import AgentState
from app.agents.tool_runner import run_tool_agent
from app.config import SEED_REFERENCE_DATE
from app.tools.memory_tools import format_patient_identity
from app.tools.sql_read_tools import (
    get_clinic_stats,
    get_doctor_availability,
    get_patient_appointments,
    get_waitlist_status,
    run_readonly_sql,
)

SQL_AGENT_PROMPT = """You are the SQL Analytics Agent for ClinicSync.
Today's clinic reference date is {reference_date}.
Active patient: {patient_identity}.

Use ONLY your read-only tools to answer availability, schedule, appointment, waitlist, or clinic statistics questions:
- Prefer `get_doctor_availability`, `get_clinic_stats`, `get_patient_appointments`, and `get_waitlist_status`.
- Use `run_readonly_sql` ONLY if the typed tools cannot answer an ad-hoc SELECT analytics question.
- Report exact numbers, doctor names, dates, and slot times directly from tool outputs. Never invent data.
- Format responses cleanly in Markdown: use a short bold heading, bullet list (one slot/item per bullet), or a compact Markdown table—never a single dense paragraph."""

SQL_TOOLS = [
    get_doctor_availability,
    get_clinic_stats,
    get_patient_appointments,
    get_waitlist_status,
    run_readonly_sql,
]


def sql_analytics_node(state: AgentState) -> Command[Literal["supervisor"]]:
    """Answer read-only clinic data and analytics queries."""
    prompt = SQL_AGENT_PROMPT.format(
        reference_date=SEED_REFERENCE_DATE,
        patient_identity=format_patient_identity(state["patient_id"], state.get("patient_profile")),
    )
    ai_msg = run_tool_agent(
        state=state,
        agent_name="sql_analytics_agent",
        system_prompt=prompt,
        tools=SQL_TOOLS,
        temperature=0.0,
        sql_query_type="SELECT",
    )
    return Command(
        goto="supervisor",
        update={
            "messages": [ai_msg],
            "step_count": state.get("step_count", 0) + 1,
        },
    )
