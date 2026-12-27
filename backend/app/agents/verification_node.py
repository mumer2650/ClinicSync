"""Hybrid Verification Node (Stage 1 deterministic SQLite checks + Stage 2 semantic check)."""

from datetime import datetime
from pathlib import Path
from typing import Any, Literal

from langchain_core.messages import AIMessage, SystemMessage
from langgraph.graph import END
from langgraph.types import Command

from app.agents.audit_helper import log_audit_event, now_ms
from app.agents.booking_agent import _execute_booking_action
from app.agents.state import AgentState, SemanticCheckResult
from app.config import SEED_REFERENCE_DATE, get_llm, invoke_with_backoff
from app.db.session import get_readonly_connection
from app.tools.sql_read_tools import _compute_30min_slots

MAX_VERIFY_RETRIES = 2

SEMANTIC_CHECK_PROMPT = """You are the Booking Verification Agent for ClinicSync.
Today's clinic reference date is {reference_date}.
Active patient_id: {patient_id}.
{memory_block}

Independently inspect the full multi-turn conversation and the proposed booking action below.
Return `passed=true` ONLY if the proposal satisfies ALL stated user constraints:
1. Updated requirements from later turns override earlier superseded requests.
2. Time window (morning/afternoon), date/day exclusions, doctor, specialty, and branch match what the user actually requested.
3. No accidental booking of a tentative, hypothetical, or previously rejected option.

If ANY constraint is violated, return `passed=false` with concise, actionable `errors` describing what the Booking Agent must fix.

Proposed action:
{proposal}"""


def run_deterministic_checks(
    pending: dict[str, Any],
    db_path: Path | str | None = None,
) -> list[str]:
    """Stage 1: Zero-LLM-cost Python/SQLite checks against file:clinic.db?mode=ro."""
    errors: list[str] = []
    action = pending.get("action_type")
    if not action:
        return ["Missing action_type in booking proposal."]

    conn = get_readonly_connection(db_path)
    try:
        if action in ("book_appointment", "reschedule_appointment"):
            doctor_id = pending.get("doctor_id")
            shift_id = pending.get("shift_id")
            start_at = pending.get("start_at")
            end_at = pending.get("end_at")

            if not doctor_id:
                errors.append("Missing doctor_id.")
            else:
                doc = conn.execute(
                    "SELECT id, name, specialty, active FROM doctors WHERE id = ?",
                    (doctor_id,),
                ).fetchone()
                if not doc or not doc["active"]:
                    errors.append(f"Doctor '{doctor_id}' does not exist or is inactive.")
                elif pending.get("specialty") and doc["specialty"].lower() != str(pending["specialty"]).lower():
                    errors.append(
                        f"Specialty mismatch: {doc['name']} is in '{doc['specialty']}', "
                        f"not '{pending['specialty']}'."
                    )

            # Validate ISO-8601 datetime format
            valid_dt = False
            if not start_at or not end_at:
                errors.append("Missing start_at or end_at timestamp.")
            else:
                try:
                    s_dt = datetime.strptime(start_at, "%Y-%m-%dT%H:%M:%S")
                    e_dt = datetime.strptime(end_at, "%Y-%m-%dT%H:%M:%S")
                    if e_dt <= s_dt:
                        errors.append("end_at must be strictly after start_at.")
                    else:
                        valid_dt = True
                except ValueError:
                    errors.append("start_at and end_at must be valid ISO-8601 (YYYY-MM-DDTHH:MM:SS).")

            # Validate shift existence, ownership, date, status, and 30-min boundary
            if shift_id is None:
                errors.append("Missing shift_id.")
            elif doctor_id and valid_dt:
                shift = conn.execute(
                    "SELECT id, doctor_id, date, start_time, end_time, status FROM doctor_shifts WHERE id = ?",
                    (int(shift_id),),
                ).fetchone()
                if not shift:
                    errors.append(f"Shift {shift_id} does not exist.")
                else:
                    if shift["doctor_id"] != doctor_id:
                        errors.append(f"Shift {shift_id} does not belong to doctor '{doctor_id}'.")
                    if shift["status"] != "active":
                        errors.append(f"Shift {shift_id} is not active (status={shift['status']}).")
                    if shift["date"] != start_at[:10]:
                        errors.append(f"Shift {shift_id} is on {shift['date']}, not {start_at[:10]}.")
                    valid_slots = _compute_30min_slots(shift["date"], shift["start_time"], shift["end_time"])
                    if (start_at, end_at) not in valid_slots:
                        errors.append(
                            f"Slot {start_at} - {end_at} is not a valid 30-minute boundary in shift {shift_id}."
                        )

            # Check real-time slot overlap
            if doctor_id and valid_dt:
                exclude_id = int(pending["existing_appointment_id"]) if (
                    action == "reschedule_appointment" and pending.get("existing_appointment_id") is not None
                ) else -1
                conflict = conn.execute(
                    """
                    SELECT id FROM appointments
                    WHERE doctor_id = ?
                      AND id != ?
                      AND status IN ('confirmed', 'pending_confirmation')
                      AND start_at < ?
                      AND end_at > ?
                    LIMIT 1
                    """,
                    (doctor_id, exclude_id, end_at, start_at),
                ).fetchone()
                if conflict:
                    errors.append(
                        f"Slot {start_at} - {end_at} is already booked (appointment #{conflict['id']})."
                    )

            if action == "reschedule_appointment":
                existing_id = pending.get("existing_appointment_id")
                if existing_id is None:
                    errors.append("Missing existing_appointment_id for reschedule.")
                else:
                    appt = conn.execute(
                        "SELECT id, patient_id, status FROM appointments WHERE id = ?",
                        (int(existing_id),),
                    ).fetchone()
                    if not appt:
                        errors.append(f"Existing appointment #{existing_id} does not exist.")
                    elif appt["patient_id"] != pending.get("patient_id"):
                        errors.append(f"Appointment #{existing_id} does not belong to patient '{pending.get('patient_id')}'.")
                    elif appt["status"] == "cancelled":
                        errors.append(f"Cannot reschedule cancelled appointment #{existing_id}.")

        elif action == "cancel_appointment":
            existing_id = pending.get("existing_appointment_id")
            if existing_id is None:
                errors.append("Missing existing_appointment_id for cancellation.")
            else:
                appt = conn.execute(
                    "SELECT id, patient_id, status FROM appointments WHERE id = ?",
                    (int(existing_id),),
                ).fetchone()
                if not appt:
                    errors.append(f"Appointment #{existing_id} does not exist.")
                elif appt["patient_id"] != pending.get("patient_id"):
                    errors.append(f"Appointment #{existing_id} does not belong to patient '{pending.get('patient_id')}'.")
                elif appt["status"] == "cancelled":
                    errors.append(f"Appointment #{existing_id} is already cancelled.")

        elif action == "join_waitlist":
            specialty = pending.get("specialty")
            if not specialty:
                errors.append("Missing specialty for waitlist request.")
            else:
                spec_row = conn.execute(
                    "SELECT 1 FROM doctors WHERE LOWER(specialty) = LOWER(?) AND active = 1 LIMIT 1",
                    (specialty,),
                ).fetchone()
                if not spec_row:
                    errors.append(f"Unknown clinic specialty '{specialty}'.")
        else:
            errors.append(f"Unsupported action_type '{action}'.")
    finally:
        conn.close()

    return errors


def _run_semantic_check(state: AgentState, pending: dict[str, Any]) -> SemanticCheckResult:
    """Stage 2: Lightweight gemini-3.1-flash-lite check against multi-turn user constraints."""
    flags = state.get("config_flags") or {}
    memories = state.get("episodic_context") or []
    memory_block = (
        "Confirmed patient preferences:\n"
        + "\n".join(f"- {m['pref_key']}: {m['pref_value']}" for m in memories)
        if flags.get("use_memory", True) and memories
        else "Confirmed patient preferences: None."
    )
    prompt = SEMANTIC_CHECK_PROMPT.format(
        reference_date=SEED_REFERENCE_DATE,
        patient_id=state["patient_id"],
        memory_block=memory_block,
        proposal=pending,
    )
    checker = get_llm(temperature=0.0).with_structured_output(SemanticCheckResult)
    return invoke_with_backoff(
        lambda: checker.invoke([SystemMessage(content=prompt), *state["messages"]])
    )


def verification_node(
    state: AgentState,
) -> Command[Literal["booking_agent", "booking_hitl", "supervisor", "__end__"]]:
    """Two-stage Hybrid Verification Node with bounded retry loop (verify_retries <= 2)."""
    verify_start = now_ms()
    flags = state.get("config_flags") or {}
    arch_mode = flags.get("architecture_mode", "full")
    pending = state.get("pending_action") or {}
    retries = state.get("verify_retries", 0)

    # Stage 1: Deterministic SQLite checks (zero LLM cost)
    errors = run_deterministic_checks(pending)

    # Stage 2: Semantic constraint check ONLY if Stage 1 passed
    if not errors:
        sem_result = _run_semantic_check(state, pending)
        if not sem_result.passed:
            errors = sem_result.errors or ["Booking proposal violates earlier conversation constraints."]

    if not errors:
        log_audit_event(
            thread_id=state["thread_id"],
            patient_id=state["patient_id"],
            turn_no=state.get("turn_no", 1),
            architecture_mode=arch_mode,
            agent_name="verification_node",
            tool_name="verify_booking_proposal",
            sql_query_type="SELECT",
            verification_status="passed",
            verify_retries=retries,
            hitl_decision="n/a",
            latency_ms=max(0, now_ms() - verify_start),
        )
        if flags.get("use_hitl", True):
            log_audit_event(
                thread_id=state["thread_id"],
                patient_id=state["patient_id"],
                turn_no=state.get("turn_no", 1),
                architecture_mode=arch_mode,
                agent_name="booking_agent",
                tool_name=pending.get("action_type"),
                sql_query_type="NONE",
                verification_status="passed",
                verify_retries=retries,
                hitl_decision="pending",
                latency_ms=max(0, now_ms() - (state.get("turn_start_ms") or verify_start)),
            )
            return Command(
                goto="booking_hitl",
                update={
                    "verification_status": "passed",
                    "verification_errors": [],
                },
            )

        # If HITL is disabled in an ablation, execute write directly after passing verification
        use_memory = flags.get("use_memory", True)
        result, reply_text, alternatives = _execute_booking_action(pending, update_memory=use_memory)
        log_audit_event(
            thread_id=state["thread_id"],
            patient_id=state["patient_id"],
            turn_no=state.get("turn_no", 1),
            architecture_mode=arch_mode,
            agent_name="booking_agent",
            tool_name=pending.get("action_type"),
            sql_query_type="WRITE" if result is not None else "NONE",
            verification_status="passed",
            verify_retries=retries,
            hitl_decision="bypassed",
            latency_ms=max(0, now_ms() - (state.get("turn_start_ms") or verify_start)),
        )
        return Command(
            goto="supervisor",
            update={
                "pending_action": None,
                "verification_status": "passed",
                "verification_errors": [],
                "booking_result": result,
                "alternatives": alternatives,
                "messages": [AIMessage(content=reply_text)],
                "step_count": state.get("step_count", 0) + 1,
            },
        )

    # Verification FAILED
    if retries < MAX_VERIFY_RETRIES:
        next_retries = retries + 1
        log_audit_event(
            thread_id=state["thread_id"],
            patient_id=state["patient_id"],
            turn_no=state.get("turn_no", 1),
            architecture_mode=arch_mode,
            agent_name="verification_node",
            tool_name="verify_booking_proposal",
            sql_query_type="SELECT",
            verification_status="failed",
            verify_retries=next_retries,
            route_reason="; ".join(errors),
            hitl_decision="n/a",
            latency_ms=max(0, now_ms() - verify_start),
        )
        return Command(
            goto="booking_agent",
            update={
                "verify_retries": next_retries,
                "verification_status": "failed",
                "verification_errors": errors,
            },
        )

    # Retry budget exhausted (verify_retries == 2): graceful exit asking user for clarification
    log_audit_event(
        thread_id=state["thread_id"],
        patient_id=state["patient_id"],
        turn_no=state.get("turn_no", 1),
        architecture_mode=arch_mode,
        agent_name="verification_node",
        tool_name="verify_booking_proposal",
        sql_query_type="SELECT",
        verification_status="failed",
        verify_retries=retries,
        route_reason="Max verification retries reached: " + "; ".join(errors),
        hitl_decision="n/a",
        latency_ms=max(0, now_ms() - verify_start),
    )
    error_bullets = "\n".join(f"- {e}" for e in errors)
    return Command(
        goto=END,
        update={
            "pending_action": None,
            "verification_status": "failed",
            "verification_errors": errors,
            "messages": [
                AIMessage(
                    content=(
                        "I couldn't verify a booking that satisfies all of your requirements:\n"
                        f"{error_bullets}\n"
                        "Could you clarify the doctor, specialty, date, or time slot you would like?"
                    )
                )
            ],
        },
    )
