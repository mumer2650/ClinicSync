"""Compiled LangGraph StateGraph with SqliteSaver checkpointing."""

from pathlib import Path
import sqlite3

from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.checkpoint.sqlite import SqliteSaver
from langgraph.graph import START, StateGraph

from app.agents.booking_agent import booking_agent_node, booking_hitl_node
from app.agents.guardrail import guardrail_node
from app.agents.single_agent import single_agent_node
from app.agents.sql_agent import sql_analytics_node
from app.agents.state import AgentState
from app.agents.supervisor import supervisor_node
from app.agents.verification_node import verification_node
from app.agents.web_agent import web_search_node
from app.db.session import get_checkpoints_db_path


def create_sqlite_checkpointer(checkpoints_path: Path | None = None) -> SqliteSaver:
    """Create a WAL-enabled SqliteSaver checkpointer on checkpoints.db."""
    target = checkpoints_path or get_checkpoints_db_path()
    target.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(target), check_same_thread=False, timeout=5.0)
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA busy_timeout=5000;")
    saver = SqliteSaver(conn)
    saver.setup()
    return saver


def build_graph(checkpointer: BaseCheckpointSaver | None = None):
    """Build and compile the ClinicSync multi-agent StateGraph."""
    builder = StateGraph(AgentState)
    builder.add_node("guardrail", guardrail_node)
    builder.add_node("supervisor", supervisor_node)
    builder.add_node("single_agent", single_agent_node)
    builder.add_node("sql_analytics_agent", sql_analytics_node)
    builder.add_node("web_search_agent", web_search_node)
    builder.add_node("booking_agent", booking_agent_node)
    builder.add_node("verification_node", verification_node)
    builder.add_node("booking_hitl", booking_hitl_node)

    builder.add_edge(START, "guardrail")

    active_saver = checkpointer if checkpointer is not None else create_sqlite_checkpointer()
    return builder.compile(checkpointer=active_saver)
