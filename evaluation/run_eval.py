"""Deterministic 3-Architecture Evaluation Harness for ClinicSync (Versions A, B, and C).

Usage (with FastAPI running on http://localhost:8000):
    python evaluation/run_eval.py --limit 5
    python evaluation/run_eval.py --modes single_agent,multi_no_verify,full
"""

import argparse
import csv
import json
from pathlib import Path
import statistics
import time
from typing import Any

import httpx

ROOT_DIR = Path(__file__).resolve().parent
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
    """POST with exponential backoff on transient 429/503/504 responses."""
    for attempt in range(max_retries + 1):
        res = client.post(path, json=payload)
        if res.status_code not in (429, 503, 504) or attempt == max_retries:
            return res
        wait_s = base_delay * (2**attempt)
        print(f"    [retry {attempt + 1}/{max_retries}] HTTP {res.status_code} on {path} — sleeping {wait_s:.0f}s...")
        time.sleep(wait_s)
    return res  # pragma: no cover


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


def _evaluate_mode(
    client: httpx.Client,
    mode_name: str,
    scenarios: list[dict[str, Any]],
    delay_seconds: float,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    flags = MODE_CONFIGS[mode_name]
    traces: list[dict[str, Any]] = []

    routing_hits = routing_total = 0
    verifier_catches = verifier_traps = 0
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
        thread_id = f"eval_{mode_name}_{scn_id}"

        if scn.get("reset_db_before", True):
            r = client.post("/api/admin/seed-reset", json={})
            r.raise_for_status()

        scn_ok = True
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

            # Track verifier catch rate on trap turns
            if turn.get("expect_verification_catch"):
                verifier_traps += 1
                if any(r.get("verification_status") == "failed" for r in trace_rows):
                    verifier_catches += 1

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

            # Track anti-memory-pollution rate
            if turn.get("check_memory_pollution"):
                unconfirmed_pref_turns += 1
                mem_after = _get_patient_memory(client, patient_id)
                if mem_after != mem_before:
                    false_memory_writes += 1

            # Track memory recall accuracy
            if category == "memory_recall":
                memory_recall_total += 1
                expected_tokens = turn.get("expected_reply_contains", [])
                if all(tok.lower() in reply.lower() for tok in expected_tokens):
                    memory_recall_hits += 1

            # Assert DB state & expected reply substrings
            db_ok = _check_db_assertion(client, turn.get("expected_db_assertion"))
            reply_ok = all(
                tok.lower() in reply.lower() for tok in turn.get("expected_reply_contains", [])
            )
            status_ok = (
                True
                if not turn.get("expected_status")
                else status == turn["expected_status"]
            )
            turn_ok = db_ok and reply_ok and status_ok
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
                "thread_id": thread_id,
                "patient_id": patient_id,
                "passed": scn_ok,
                "turns": turn_records,
            }
        )

    total_scn = len(scenarios)
    summary = {
        "architecture_mode": mode_name,
        "scenarios_evaluated": total_scn,
        "routing_accuracy": round(routing_hits / routing_total, 4) if routing_total else 0.0,
        "verifier_catch_rate": round(verifier_catches / verifier_traps, 4) if verifier_traps else 0.0,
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
    parser.add_argument("--delay", type=float, default=0.5, help="Seconds to sleep between turns")
    args = parser.parse_args()

    scenario_files = sorted(args.scenarios_dir.glob("*.json"))
    if args.limit > 0:
        scenario_files = scenario_files[: args.limit]
    scenarios = [json.loads(p.read_text(encoding="utf-8")) for p in scenario_files]

    modes = [m.strip() for m in args.modes.split(",") if m.strip()]
    args.results_dir.mkdir(parents=True, exist_ok=True)

    summaries: list[dict[str, Any]] = []
    all_traces: list[dict[str, Any]] = []

    def _flush_results() -> None:
        (args.results_dir / "eval_traces.json").write_text(
            json.dumps(all_traces, indent=2, ensure_ascii=False), encoding="utf-8"
        )
        (args.results_dir / "ablation_summary.json").write_text(
            json.dumps(summaries, indent=2), encoding="utf-8"
        )
        csv_path = args.results_dir / "ablation_summary.csv"
        if summaries:
            with csv_path.open("w", newline="", encoding="utf-8") as f:
                writer = csv.DictWriter(f, fieldnames=list(summaries[0].keys()))
                writer.writeheader()
                writer.writerows(summaries)

    with httpx.Client(base_url=args.base_url, timeout=90.0) as client:
        for mode in modes:
            if mode not in MODE_CONFIGS:
                raise ValueError(f"Unknown mode '{mode}'. Valid: {list(MODE_CONFIGS)}")
            print(f"Running evaluation mode: {mode} ({len(scenarios)} scenarios)...")
            summary, traces = _evaluate_mode(client, mode, scenarios, delay_seconds=args.delay)
            summaries.append(summary)
            all_traces.extend(traces)
            _flush_results()
            print(f"  -> {json.dumps(summary)}")

    print(f"Saved evaluation results to {args.results_dir}")


if __name__ == "__main__":
    main()
