"""LangGraph AgentState and Pydantic RouteDecision schemas."""

from typing import Annotated, Any, Literal, TypedDict

from langgraph.graph.message import add_messages
from pydantic import BaseModel, Field


class RouteDecision(BaseModel):
    """Structured routing output produced by the Supervisor Agent."""

    next_agent: Literal[
        "sql_analytics_agent",
        "web_search_agent",
        "booking_agent",
        "FINISH",
    ]
    reason: str = Field(description="Concise justification logged to audit_logs.")
    final_response: str | None = Field(
        default=None,
        description="Populated only when next_agent == 'FINISH'.",
    )


class AgentState(TypedDict):
    """Shared graph state persisted across turns via SqliteSaver."""

    messages: Annotated[list, add_messages]
    thread_id: str
    patient_id: str
    turn_no: int
    step_count: int
    config_flags: dict[str, bool]
    episodic_context: list[dict[str, str]]
    pending_action: dict[str, Any] | None
    booking_result: dict[str, Any] | None
    alternatives: list[dict[str, Any]]
    escalated: bool
    turn_start_ms: int
