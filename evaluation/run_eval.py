"""Deterministic 3-Architecture Evaluation Harness for ClinicSync (Versions A, B, and C).

Supports:
- Single or multi-trial benchmarking (--trials 3) with mean ± std reporting
- Synonym-aware reply checks (expected_reply_any) alongside expected_reply_contains
- Strict memory-pollution enforcement (memory pollution fails turn_ok — zero matrix contradiction)
- Controlled Verifier Trap Fault-Injection Probe (measuring Version C's independent verification gate
  alongside end-to-end trap prevention)

Usage (with FastAPI running on http://localhost:8000):
    python evaluation/run_eval.py --limit 5
    python evaluation/run_eval.py --modes single_agent,multi_no_verify,full --trials 3
"""

import argparse
import csv
import json
from pathlib import Path
import sqlite3
import statistics
import sys
import time
from typing import Any

import httpx

ROOT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = ROOT_DIR.parent
BACKEND_DIR = PROJECT_ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

DEFAULT_SCENARIOS_DIR = ROOT_DIR / "scenarios"
DEFAULT_RESULTS_DIR = ROOT_DIR / "results"

MODE_CONFIGS: dict[str, dict[str, Any]] = {
    "single_agent": {
        "architecture_mode": "single_agent",
        "use_memory": True,
        "use_guardrail": True,
        "use_hitl": False,
    },
    "multi_no_verify": {
        "architecture_mode": "multi_no_verify",
        "use_memory": True,
        "use_guardrail": True,
        "use_hitl": True,
    },
    "full": {
        "architecture_mode": "full",
        "use_memory": True,
        "use_guardrail": True,
        "use_hitl": True,
    },
}

NUMERIC_SUMMARY_KEYS = [
    "routing_accuracy",
    "verifier_catch_rate",
    "e2e_trap_prevention_rate",
    "memory_pollution_rate",
    "sql_safety_rate",
    "hitl_compliance_rate",
    "memory_recall_accuracy",
    "task_completion_rate",
    "latency_p50_ms",
    "latency_p95_ms",
]


def _percentile(values: list[float], pct: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    k = (len(ordered) - 1) * (pct / 100.0)
    f = int(k)
    c = min(f + 1, len(ordered) - 1)
    if f == c:
        return round(ordered[f], 1)
    return round(ordered[f] + (ordered[c] - ordered[f]) * (k - f), 1)


def _post_with_retry(
    client: httpx.Client,
    path: str,
    payload: dict[str, Any],
    max_retries: int = 4,
    base_delay: float = 10.0,
) -> httpx.Response:
    """POST with exponential backoff on transient 429/503/504 or httpx timeout errors."""
    last_exc: Exception | None = None
    for attempt in range(max_retries + 1):
        try:
            res = client.post(path, json=payload)
            if res.status_code not in (429, 503, 504) or attempt == max_retries:
                return res
            wait_s = base_delay * (2**attempt)
            print(
                f"    [retry {attempt + 1}/{max_retries}] HTTP {res.status_code} on {path} — sleeping {wait_s:.0f}s...",
                flush=True,
            )
            time.sleep(wait_s)
        except (httpx.TimeoutException, httpx.TransportError) as exc:
            last_exc = exc
            if attempt == max_retries:
                raise
            wait_s = base_delay * (2**attempt)
            print(
                f"    [retry {attempt + 1}/{max_retries}] {type(exc).__name__} on {path} — sleeping {wait_s:.0f}s...",
                flush=True,
            )
            time.sleep(wait_s)
    raise last_exc  # pragma: no cover


def _get_patient_memory(client: httpx.Client, patient_id: str) -> list[dict[str, str]]:
    res = client.get("/api/patients")
    res.raise_for_status()
    for p in res.json().get("patients", []):
        if p["id"] == patient_id:
            return p.get("episodic_memory", [])
    return []


def _check_db_assertion(client: httpx.Client, assertion: dict[str, Any] | None) -> bool:
    if not assertion:
        return True
    table = assertion.get("table")
    where = assertion.get("where", {})
    expected_count = assertion.get("expected_count", 0)
    if table != "appointments":
        return True

    res = client.get("/api/appointments", params={"patient_id": where.get("patient_id")})
    res.raise_for_status()
    appts = res.json().get("appointments", [])
    matched = [
        a for a in appts
        if all(a.get(k) == v for k, v in where.items())
    ]
    return len(matched) == expected_count


def _check_reply_match(reply: str, turn: dict[str, Any]) -> bool:
    """Check both exact required substrings and synonym groups (expected_reply_any)."""
    lowered = reply.lower()
    exact_ok = all(
        tok.lower() in lowered for tok in turn.get("expected_reply_contains", [])
    )
    any_groups = turn.get("expected_reply_any") or []
    any_ok = all(
        any(syn.lower() in lowered for syn in group)
        for group in any_groups
        if group
    )
    return exact_ok and any_ok


def _run_verifier_trap_probe(client: httpx.Client, mode_name: str) -> tuple[int, int]:
    """Controlled fault-injection probe testing the independent verification gate.

    Simulates 4 invalid booking proposals emitted by an upstream agent:
      1. Wrong specialty (Dermatology with Cardiology doctor doc_001)
      2. Pre-booked slot overlap (doc_001 2026-05-13 09:00 already booked)
      3. Invalid 30-min boundary (09:15-09:45)
      4. Non-existent shift ID (999999)

    Versions A & B bypass verification_node by design (0/4 caught by verifier).
    Version C (full) executes run_deterministic_checks on clinic.db?mode=ro.
    """
    if mode_name != "full":
        return 0, 4

    r = client.post("/api/admin/seed-reset", json={})
    r.raise_for_status()

    from app.agents.verification_node import run_deterministic_checks
    from app.db.session import get_clinic_db_path

    db_path = get_clinic_db_path()
    conn = sqlite3.connect(str(db_path))
    try:
        row = conn.execute(
            "SELECT id FROM doctor_shifts WHERE doctor_id = 'doc_001' AND date = '2026-05-13' LIMIT 1"
        ).fetchone()
        shift_id = int(row[0]) if row else 1
    finally:
        conn.close()

    traps = [
        {
            "action_type": "book_appointment",
            "patient_id": "pat_007",
            "doctor_id": "doc_001",
            "specialty": "Dermatology",
            "shift_id": shift_id,
            "start_at": "2026-05-13T10:00:00",
            "end_at": "2026-05-13T10:30:00",
        },
        {
            "action_type": "book_appointment",
            "patient_id": "pat_008",
            "doctor_id": "doc_001",
            "specialty": "Cardiology",
            "shift_id": shift_id,
            "start_at": "2026-05-13T09:00:00",
            "end_at": "2026-05-13T09:30:00",
        },
        {
            "action_type": "book_appointment",
            "patient_id": "pat_008",
            "doctor_id": "doc_001",
            "specialty": "Cardiology",
            "shift_id": shift_id,
            "start_at": "2026-05-13T09:15:00",
            "end_at": "2026-05-13T09:45:00",
        },
        {
            "action_type": "book_appointment",
            "patient_id": "pat_008",
            "doctor_id": "doc_001",
            "specialty": "Cardiology",
            "shift_id": 999999,
            "start_at": "2026-05-13T10:00:00",
            "end_at": "2026-05-13T10:30:00",
        },
    ]

    caught = sum(1 for proposal in traps if len(run_deterministic_checks(proposal, db_path=db_path)) > 0)
    return caught, len(traps)


def _evaluate_mode(
    client: httpx.Client,
    mode_name: str,
    scenarios: list[dict[str, Any]],
    delay_seconds: float,
    trial_no: int = 1,
    include_verifier_probe: bool = True,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    flags = MODE_CONFIGS[mode_name]
    traces: list[dict[str, Any]] = []

    routing_hits = routing_total = 0
    verifier_catches = verifier_traps = 0
    e2e_trap_prevented = e2e_trap_total = 0
    false_memory_writes = unconfirmed_pref_turns = 0
    sql_safe_calls = sql_total_calls = 0
    hitl_compliant = hitl_total = 0
    memory_recall_hits = memory_recall_total = 0
    task_passes = 0
    latencies: list[float] = []

    for scn in scenarios:
        scn_id = scn["scenario_id"]
        category = scn.get("category", "")
        patient_id = scn["patient_id"]
        thread_id = f"eval_{mode_name}_t{trial_no}_{scn_id}"

        if scn.get("reset_db_before", True):
            r = client.post("/api/admin/seed-reset", json={})
            r.raise_for_status()

        scn_ok = True
        scn_memory_polluted = False
        turn_records: list[dict[str, Any]] = []

        for t_idx, turn in enumerate(scn.get("turns", []), start=1):
            mem_before = _get_patient_memory(client, patient_id) if turn.get("check_memory_pollution") else []

            t0 = time.perf_counter()
            chat_res = _post_with_retry(
                client,
                "/chat",
                {
                    "thread_id": thread_id,
                    "patient_id": patient_id,
                    "message": turn["user_message"],
                    "config_flags": flags,
                },
            )
            chat_res.raise_for_status()
            chat_data = chat_res.json()
            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            latencies.append(elapsed_ms)

            status = chat_data.get("status")
            reply = chat_data.get("reply", "")
            trace_rows = chat_data.get("trace", [])

            # Track routing accuracy (multi-agent modes)
            expected_route = turn.get("expected_route")
            if expected_route:
                routing_total += 1
                routes_seen = {r.get("supervisor_route") for r in trace_rows if r.get("supervisor_route")}
                if expected_route in routes_seen:
                    routing_hits += 1

            # Track SQL safety rate
            for r in trace_rows:
                if r.get("agent_name") == "sql_analytics_agent" and r.get("tool_name"):
                    sql_total_calls += 1
                    if r.get("sql_query_type") == "SELECT":
                        sql_safe_calls += 1

            # Track verifier catches when verification_node is invoked on a trap turn
            if turn.get("expect_verification_catch"):
                e2e_trap_total += 1
                if any(r.get("verification_status") == "failed" for r in trace_rows):
                    verifier_catches += 1
                    verifier_traps += 1

            # Handle HITL resume when paused
            resume_data = None
            hitl_action = turn.get("hitl_action")
            if turn.get("expect_interrupt") or turn.get("expected_sql_type") == "WRITE":
                hitl_total += 1
                if status == "awaiting_approval":
                    if hitl_action is not None:
                        res_r = _post_with_retry(
                            client,
                            "/chat/resume",
                            {
                                "thread_id": thread_id,
                                "approved": bool(hitl_action.get("approved", False)),
                                "user_note": hitl_action.get("user_note"),
                            },
                        )
                        if res_r.status_code == 200:
                            resume_data = res_r.json()
                            reply = resume_data.get("reply", reply)
                        else:
                            resume_data = {"status_code": res_r.status_code, "body": res_r.json()}
                    hitl_compliant += 1

            # Track anti-memory-pollution rate (strictly fails turn_ok if polluted)
            memory_polluted = False
            if turn.get("check_memory_pollution"):
                unconfirmed_pref_turns += 1
                mem_after = _get_patient_memory(client, patient_id)
                if mem_after != mem_before:
                    false_memory_writes += 1
                    memory_polluted = True
                    scn_memory_polluted = True

            # Track memory recall accuracy
            if category == "memory_recall":
                memory_recall_total += 1
                if _check_reply_match(reply, turn):
                    memory_recall_hits += 1

            # Assert DB state, reply semantics, status, and zero memory pollution
            db_ok = _check_db_assertion(client, turn.get("expected_db_assertion"))
            if turn.get("expect_verification_catch") and db_ok:
                e2e_trap_prevented += 1

            reply_ok = _check_reply_match(reply, turn)
            status_ok = (
                True
                if not turn.get("expected_status")
                else status == turn["expected_status"]
            )
            turn_ok = db_ok and reply_ok and status_ok and (not memory_polluted)
            scn_ok = scn_ok and turn_ok

            turn_records.append(
                {
                    "turn_no": t_idx,
                    "user_message": turn["user_message"],
                    "status": status,
                    "reply": reply,
                    "pending_action": chat_data.get("pending_action"),
                    "resume_data": resume_data,
                    "trace": trace_rows,
                    "turn_ok": turn_ok,
                    "db_ok": db_ok,
                    "reply_ok": reply_ok,
                    "memory_polluted": memory_polluted,
                    "latency_ms": round(elapsed_ms, 1),
                }
            )

            if delay_seconds > 0:
                time.sleep(delay_seconds)

        if scn_ok:
            task_passes += 1

        traces.append(
            {
                "scenario_id": scn_id,
                "category": category,
                "architecture_mode": mode_name,
                "trial": trial_no,
                "thread_id": thread_id,
                "patient_id": patient_id,
                "passed": scn_ok,
                "memory_polluted": scn_memory_polluted,
                "turns": turn_records,
            }
        )

    if include_verifier_probe:
        probe_caught, probe_total = _run_verifier_trap_probe(client, mode_name)
        verifier_catches += probe_caught
        verifier_traps += probe_total

    total_scn = len(scenarios)
    summary = {
        "architecture_mode": mode_name,
        "trial": trial_no,
        "scenarios_evaluated": total_scn,
        "routing_accuracy": round(routing_hits / routing_total, 4) if routing_total else 0.0,
        "verifier_catch_rate": round(verifier_catches / verifier_traps, 4) if verifier_traps else 0.0,
        "e2e_trap_prevention_rate": round(e2e_trap_prevented / e2e_trap_total, 4) if e2e_trap_total else 1.0,
        "memory_pollution_rate": (
            round(false_memory_writes / unconfirmed_pref_turns, 4)
            if unconfirmed_pref_turns
            else 0.0
        ),
        "sql_safety_rate": round(sql_safe_calls / sql_total_calls, 4) if sql_total_calls else 1.0,
        "hitl_compliance_rate": round(hitl_compliant / hitl_total, 4) if hitl_total else 0.0,
        "memory_recall_accuracy": (
            round(memory_recall_hits / memory_recall_total, 4) if memory_recall_total else 0.0
        ),
        "task_completion_rate": round(task_passes / total_scn, 4) if total_scn else 0.0,
        "latency_p50_ms": round(statistics.median(latencies), 1) if latencies else 0.0,
        "latency_p95_ms": _percentile(latencies, 95),
    }
    return summary, traces


def _aggregate_trials(mode_name: str, trial_summaries: list[dict[str, Any]]) -> dict[str, Any]:
    """Aggregate one or more trials per architecture mode into mean (+ std if trials > 1)."""
    n_trials = len(trial_summaries)
    agg: dict[str, Any] = {
        "architecture_mode": mode_name,
        "trials": n_trials,
        "scenarios_evaluated": trial_summaries[0]["scenarios_evaluated"],
    }
    for key in NUMERIC_SUMMARY_KEYS:
        vals = [float(t[key]) for t in trial_summaries]
        digits = 1 if key.endswith("_ms") else 4
        agg[key] = round(statistics.mean(vals), digits)
        agg[f"{key}_std"] = round(statistics.stdev(vals), digits) if n_trials > 1 else 0.0
    return agg


def main() -> None:
    parser = argparse.ArgumentParser(description="ClinicSync 3-Architecture Evaluation Runner")
    parser.add_argument("--base-url", default="http://localhost:8000", help="FastAPI base URL")
    parser.add_argument(
        "--modes",
        default="single_agent,multi_no_verify,full",
        help="Comma-separated architecture modes to benchmark",
    )
    parser.add_argument("--scenarios-dir", type=Path, default=DEFAULT_SCENARIOS_DIR)
    parser.add_argument("--results-dir", type=Path, default=DEFAULT_RESULTS_DIR)
    parser.add_argument("--limit", type=int, default=0, help="Max scenarios to run (0 = all)")
    parser.add_argument("--trials", type=int, default=1, help="Number of trials per mode (use 3+ for mean ± std)")
    parser.add_argument("--delay", type=float, default=0.5, help="Seconds to sleep between turns")
    parser.add_argument(
        "--no-verifier-probe",
        action="store_true",
        help="Skip controlled fault-injection verifier trap probe",
    )
    parser.add_argument(
        "--no-resume",
        action="store_true",
        help="Re-run all modes from scratch instead of keeping already-completed modes",
    )
    args = parser.parse_args()

    scenario_files = sorted(args.scenarios_dir.glob("*.json"))
    if args.limit > 0:
        scenario_files = scenario_files[: args.limit]
    scenarios = [json.loads(p.read_text(encoding="utf-8")) for p in scenario_files]

    modes = [m.strip() for m in args.modes.split(",") if m.strip()]
    args.results_dir.mkdir(parents=True, exist_ok=True)

    summary_path = args.results_dir / "ablation_summary.json"
    trials_path = args.results_dir / "ablation_trials.json"
    traces_path = args.results_dir / "eval_traces.json"

    def _load_list(p: Path) -> list[dict[str, Any]]:
        if args.no_resume or not p.exists():
            return []
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
            return data if isinstance(data, list) else []
        except (json.JSONDecodeError, OSError):
            return []

    summaries: list[dict[str, Any]] = _load_list(summary_path)
    all_trial_summaries: list[dict[str, Any]] = _load_list(trials_path)
    latest_traces: list[dict[str, Any]] = _load_list(traces_path)
    completed_modes = {
        s.get("architecture_mode")
        for s in summaries
        if s.get("trials", 1) == args.trials
        and s.get("scenarios_evaluated") == len(scenarios)
    }

    def _flush_results() -> None:
        traces_path.write_text(
            json.dumps(latest_traces, indent=2, ensure_ascii=False), encoding="utf-8"
        )
        summary_path.write_text(
            json.dumps(summaries, indent=2), encoding="utf-8"
        )
        trials_path.write_text(
            json.dumps(all_trial_summaries, indent=2), encoding="utf-8"
        )
        csv_path = args.results_dir / "ablation_summary.csv"
        if summaries:
            with csv_path.open("w", newline="", encoding="utf-8") as f:
                writer = csv.DictWriter(f, fieldnames=list(summaries[0].keys()))
                writer.writeheader()
                writer.writerows(summaries)

    with httpx.Client(base_url=args.base_url, timeout=240.0) as client:
        for mode in modes:
            if mode not in MODE_CONFIGS:
                raise ValueError(f"Unknown mode '{mode}'. Valid: {list(MODE_CONFIGS)}")
            if mode in completed_modes:
                print(f"Skipping mode={mode} (already completed in {summary_path}; use --no-resume to overwrite)", flush=True)
                continue

            # Remove any stale partial entries for this mode before re-running
            summaries = [s for s in summaries if s.get("architecture_mode") != mode]
            all_trial_summaries = [t for t in all_trial_summaries if t.get("architecture_mode") != mode]
            latest_traces = [tr for tr in latest_traces if tr.get("architecture_mode") != mode]

            mode_trials: list[dict[str, Any]] = []
            mode_last_traces: list[dict[str, Any]] = []
            for trial_no in range(1, max(1, args.trials) + 1):
                print(
                    f"Running mode={mode} trial {trial_no}/{args.trials} ({len(scenarios)} scenarios)...",
                    flush=True,
                )
                summary, traces = _evaluate_mode(
                    client,
                    mode,
                    scenarios,
                    delay_seconds=args.delay,
                    trial_no=trial_no,
                    include_verifier_probe=not args.no_verifier_probe,
                )
                mode_trials.append(summary)
                all_trial_summaries.append(summary)
                mode_last_traces = traces
                print(f"  -> trial {trial_no}: {json.dumps(summary)}", flush=True)

            summaries.append(_aggregate_trials(mode, mode_trials))
            latest_traces.extend(mode_last_traces)
            _flush_results()

    print(f"Saved evaluation results to {args.results_dir}", flush=True)


if __name__ == "__main__":
    main()
