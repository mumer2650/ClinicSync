"""Medical Info & Web Search specialist agent."""

from typing import Literal

from langgraph.types import Command

from app.agents.state import AgentState
from app.agents.tool_runner import run_tool_agent
from app.tools.web_tools import web_search

WEB_AGENT_PROMPT = """You are the Medical Info & Web Search Agent for ClinicSync.
Use `web_search` to answer general health preparation questions (e.g. fasting before blood work, ECG preparation), public health guidelines, or general clinic policies.

Rules:
- Clearly state that this is general educational information from external web sources, NOT a medical diagnosis or prescription.
- Do NOT claim external web results are internal clinic records.
- Keep your answer concise, accurate, and grounded in the search results.
- Format your answer cleanly in Markdown with a short disclaimer line at the top followed by bold section headings and scannable bullet points (no walls of text)."""


def web_search_node(state: AgentState) -> Command[Literal["supervisor"]]:
    """Answer general health prep and policy questions via Tavily/DuckDuckGo."""
    ai_msg = run_tool_agent(
        state=state,
        agent_name="web_search_agent",
        system_prompt=WEB_AGENT_PROMPT,
        tools=[web_search],
        temperature=0.2,
        sql_query_type="NONE",
    )
    return Command(
        goto="supervisor",
        update={
            "messages": [ai_msg],
            "step_count": state.get("step_count", 0) + 1,
        },
    )
