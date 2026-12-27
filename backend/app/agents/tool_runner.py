"""Shared tool-calling execution loop for specialist agents."""

import json
from typing import Any, Callable

from langchain_core.messages import AIMessage, SystemMessage, ToolMessage

from app.agents.audit_helper import log_audit_event, now_ms
from app.agents.state import AgentState
from app.config import get_llm, invoke_with_backoff


def _extract_text(content: Any) -> str:
    """Extract plain text from string or multimodal list-of-blocks AIMessage content."""
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        parts: list[str] = []
        for block in content:
            if isinstance(block, str):
                parts.append(block)
            elif isinstance(block, dict) and block.get("text"):
                parts.append(str(block["text"]))
        return "\n".join(parts).strip()
    return str(content).strip() if content is not None else ""


def run_tool_agent(
    *,
    state: AgentState,
    agent_name: str,
    system_prompt: str,
    tools: list[Any],
    temperature: float = 0.0,
    sql_query_type: str = "NONE",
    max_rounds: int = 3,
) -> AIMessage:
    """Run a bounded tool-calling loop and log each tool invocation to audit_logs."""
    tool_map = {t.name: t for t in tools}
    llm = get_llm(temperature=temperature).bind_tools(tools)
    working_messages: list[Any] = list(state["messages"])
    turn_start = state.get("turn_start_ms") or now_ms()

    final_msg: AIMessage | None = None
    for _ in range(max_rounds):
        ai_msg: AIMessage = invoke_with_backoff(
            lambda msgs=working_messages: llm.invoke([SystemMessage(content=system_prompt), *msgs])
        )
        final_msg = ai_msg
        if not getattr(ai_msg, "tool_calls", None):
            break

        working_messages.append(ai_msg)
        for tc in ai_msg.tool_calls:
            t_name = tc["name"]
            t_args = tc.get("args", {})
            tool_fn = tool_map.get(t_name)
            try:
                output = tool_fn.invoke(t_args) if tool_fn else {"error": f"Unknown tool: {t_name}"}
            except Exception as exc:
                output = {"error": str(exc)}

            log_audit_event(
                thread_id=state["thread_id"],
                patient_id=state["patient_id"],
                turn_no=state.get("turn_no", 1),
                architecture_mode=(state.get("config_flags") or {}).get("architecture_mode", "full"),
                agent_name=agent_name,
                tool_name=t_name,
                sql_query_type=sql_query_type,
                latency_ms=max(0, now_ms() - turn_start),
            )
            working_messages.append(
                ToolMessage(
                    content=json.dumps(output, default=str),
                    tool_call_id=tc["id"],
                )
            )

    if final_msg is None:
        return AIMessage(content="I could not complete the tool lookup.", name=agent_name)
    text = _extract_text(final_msg.content)
    if not text:
        return AIMessage(content="Lookup complete.", name=agent_name)
    return AIMessage(content=text, name=agent_name)
