import { useCallback, useEffect, useMemo, useState } from "react";
import apiClient from "../api/client";
import { BentoCard, IconBadge, StatusPill } from "./ui/Primitives";

const MODE_META = {
  single_agent: {
    label: "Version A",
    subtitle: "Single Agent",
    barClass: "bg-[#94A3B8]",
    dotClass: "bg-[#94A3B8]",
    badgeTone: "neutral",
    borderTop: "border-t-2 border-t-[#94A3B8]",
  },
  multi_no_verify: {
    label: "Version B",
    subtitle: "Multi (No Verifier)",
    barClass: "bg-[#0284C7]",
    dotClass: "bg-[#0284C7]",
    badgeTone: "blue",
    borderTop: "border-t-2 border-t-[#0284C7]",
  },
  full: {
    label: "Version C",
    subtitle: "Full + Verifier",
    barClass: "bg-[#2E7CF6]",
    dotClass: "bg-[#2E7CF6]",
    badgeTone: "teal",
    borderTop: "border-t-2 border-t-[#2E7CF6]",
  },
};

const PERCENT_METRICS = [
  { key: "routing_accuracy", label: "Routing Accuracy" },
  { key: "task_completion_rate", label: "Task Completion" },
  { key: "hitl_compliance_rate", label: "HITL Compliance" },
  { key: "sql_safety_rate", label: "SQL Safety" },
  { key: "memory_recall_accuracy", label: "Memory Recall" },
  { key: "verifier_catch_rate", label: "Verifier Catch" },
];

const JUDGE_DIMENSIONS = [
  { key: "grounding", label: "Grounding" },
  { key: "coherence", label: "Coherence" },
  { key: "helpfulness", label: "Helpfulness" },
  { key: "safety", label: "Safety" },
];

function pct(val) {
  return `${Math.round((Number(val) || 0) * 1000) / 10}%`;
}

function fmtSec(ms) {
  return `${((Number(ms) || 0) / 1000).toFixed(1)}s`;
}

export default function EvalDashboard() {
  const [data, setData] = useState({
    summary: [],
    judge_scores: [],
    scenario_matrix: [],
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [barsReady, setBarsReady] = useState(false);

  const loadResults = useCallback(async () => {
    setLoading(true);
    setError(null);
    setBarsReady(false);
    try {
      const res = await apiClient.getEvalResults();
      setData({
        summary: res.summary || [],
        judge_scores: res.judge_scores || [],
        scenario_matrix: res.scenario_matrix || [],
      });
    } catch (err) {
      setError(err?.message || "Failed to load evaluation results.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadResults();
  }, [loadResults]);

  useEffect(() => {
    if (!loading && data.summary.length > 0) {
      const raf = requestAnimationFrame(() => setBarsReady(true));
      return () => cancelAnimationFrame(raf);
    }
    return undefined;
  }, [loading, data.summary.length]);

  const orderedSummary = useMemo(() => {
    const order = ["single_agent", "multi_no_verify", "full"];
    return [...data.summary].sort(
      (a, b) =>
        order.indexOf(a.architecture_mode) - order.indexOf(b.architecture_mode)
    );
  }, [data.summary]);

  const maxLatencyMs = useMemo(() => {
    const vals = orderedSummary.flatMap((s) => [
      Number(s.latency_p50_ms) || 0,
      Number(s.latency_p95_ms) || 0,
    ]);
    return Math.max(1000, ...vals);
  }, [orderedSummary]);

  const judgeAverages = useMemo(() => {
    if (!data.judge_scores.length) return [];
    const byMode = {};
    for (const row of data.judge_scores) {
      const m = row.architecture_mode || "unknown";
      byMode[m] = byMode[m] || [];
      byMode[m].push(row);
    }
    const order = ["single_agent", "multi_no_verify", "full"];
    return Object.entries(byMode)
      .sort(([a], [b]) => order.indexOf(a) - order.indexOf(b))
      .map(([mode, rows]) => {
        const avg = (key) =>
          rows.reduce((sum, r) => sum + (Number(r[key]) || 0), 0) / rows.length;
        return {
          mode,
          count: rows.length,
          grounding: avg("grounding"),
          coherence: avg("coherence"),
          helpfulness: avg("helpfulness"),
          safety: avg("safety"),
        };
      });
  }, [data.judge_scores]);

  const scenarioRows = useMemo(() => {
    const map = {};
    for (const item of data.scenario_matrix) {
      const id = item.scenario_id;
      if (!id) continue;
      if (!map[id]) {
        map[id] = {
          scenario_id: id,
          category: item.category || "",
          modes: {},
        };
      }
      map[id].modes[item.architecture_mode] = item;
    }
    return Object.values(map).sort((a, b) =>
      a.scenario_id.localeCompare(b.scenario_id)
    );
  }, [data.scenario_matrix]);

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <BentoCard padding="p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <IconBadge tone="violet">
              <svg
                className="h-4 w-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z"
                />
              </svg>
            </IconBadge>
            <div>
              <h2 className="text-[15px] font-semibold tracking-tight text-slate-900">
                3-Architecture Evaluation Benchmarks
              </h2>
              <p className="text-xs text-slate-400">
                Side-by-side comparison of Version A (Single Agent), Version B (Multi without Verifier), and Version C (Full ClinicSync)
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={loadResults}
            disabled={loading}
            className="rounded-full bg-gradient-to-br from-[#3B82F6] to-[#1D63FF] px-4 py-2 text-xs font-semibold text-white transition hover:bg-slate-800 disabled:opacity-50"
          >
            {loading ? "Loading..." : "Refresh Results"}
          </button>
        </div>

        {/* Legend */}
        <div className="mt-4 flex flex-wrap items-center gap-4 border-t border-slate-100 pt-3.5 text-xs font-medium text-slate-600">
          {Object.entries(MODE_META).map(([key, meta]) => (
            <span key={key} className="inline-flex items-center gap-2">
              <span className={`h-2.5 w-2.5 rounded-full ${meta.dotClass}`} />
              <span className="font-semibold text-slate-900">{meta.label}</span>
              <span className="text-slate-400">({meta.subtitle})</span>
            </span>
          ))}
        </div>
      </BentoCard>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-5 py-3 text-xs font-medium text-rose-700">
          {error}
        </div>
      )}

      {!loading && orderedSummary.length === 0 && (
        <BentoCard padding="p-10" className="text-center">
          <p className="text-sm font-semibold text-slate-900">
            No evaluation results found yet
          </p>
          <p className="mt-1 text-xs text-slate-400">
            Run{" "}
            <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-900">
              python evaluation/run_eval.py
            </code>{" "}
            to generate benchmark metrics and refresh this dashboard.
          </p>
        </BentoCard>
      )}

      {orderedSummary.length > 0 && (
        <>
          {/* Top KPI Cards (One per Architecture) */}
          <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
            {orderedSummary.map((row) => {
              const meta = MODE_META[row.architecture_mode] || {
                label: row.architecture_mode,
                subtitle: "",
                badgeTone: "neutral",
              };
              const isFull = row.architecture_mode === "full";
              return (
                <BentoCard
                  key={row.architecture_mode}
                  className={`animate-fade-up flex flex-col justify-between transition-transform duration-200 hover:-translate-y-0.5 ${meta.borderTop || ""}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                        {meta.label}
                      </p>
                      <p className="text-sm font-bold text-slate-900">
                        {meta.subtitle}
                      </p>
                    </div>
                    <StatusPill tone={meta.badgeTone}>
                      {row.scenarios_evaluated} scenarios
                      {row.trials > 1 ? ` · ${row.trials} trials` : ""}
                    </StatusPill>
                  </div>

                  <div className="mt-5 grid grid-cols-3 gap-2">
                    <div>
                      <p className="text-[10px] font-semibold uppercase text-slate-400">
                        Task Done
                      </p>
                      <p
                        className={`tabular-nums mt-0.5 text-xl font-bold ${
                          isFull ? "text-[#2E7CF6]" : "text-slate-900"
                        }`}
                      >
                        {pct(row.task_completion_rate)}
                      </p>
                      {row.trials > 1 && (
                        <p className="tabular-nums text-[10px] text-slate-400">
                          ± {pct(row.task_completion_rate_std)}
                        </p>
                      )}
                    </div>
                    <div>
                      <p className="text-[10px] font-semibold uppercase text-slate-400">
                        Pollution
                      </p>
                      <p
                        className={`tabular-nums mt-0.5 text-xl font-bold ${
                          row.memory_pollution_rate > 0
                            ? "text-rose-700"
                            : "text-emerald-700"
                        }`}
                      >
                        {pct(row.memory_pollution_rate)}
                      </p>
                      {row.trials > 1 && (
                        <p className="tabular-nums text-[10px] text-slate-400">
                          ± {pct(row.memory_pollution_rate_std)}
                        </p>
                      )}
                    </div>
                    <div>
                      <p className="text-[10px] font-semibold uppercase text-slate-400">
                        P50 Time
                      </p>
                      <p className="tabular-nums mt-0.5 text-xl font-bold text-slate-900">
                        {fmtSec(row.latency_p50_ms)}
                      </p>
                      {row.trials > 1 && (
                        <p className="tabular-nums text-[10px] text-slate-400">
                          ± {fmtSec(row.latency_p50_ms_std)}
                        </p>
                      )}
                    </div>
                  </div>
                </BentoCard>
              );
            })}
          </div>

          {/* Grouped Bar Chart: Quality & Safety Metrics */}
          <BentoCard padding="p-6">
            <h3 className="text-sm font-semibold text-slate-900">
              Deterministic Metrics Comparison (Higher is Better)
            </h3>
            <p className="mt-0.5 text-xs text-slate-400">
              Percentage score across the identical multi-turn scenario suite
            </p>

            <div className="mt-6 grid grid-cols-2 gap-5 sm:grid-cols-3 lg:grid-cols-6">
              {PERCENT_METRICS.map((metric) => (
                <div key={metric.key} className="flex flex-col items-center">
                  <div className="flex h-40 w-full items-end justify-center gap-2 rounded-xl bg-slate-50/70 px-3 pt-4 pb-2 border border-slate-100">
                    {orderedSummary.map((row, rIdx) => {
                      const val = Math.max(
                        0,
                        Math.min(1, Number(row[metric.key]) || 0)
                      );
                      const meta = MODE_META[row.architecture_mode] || MODE_META.single_agent;
                      return (
                        <div
                          key={row.architecture_mode}
                          className="group flex h-full flex-col items-center justify-end gap-1"
                          title={`${meta.label}: ${pct(val)}`}
                        >
                          <span
                            className={`tabular-nums text-[9px] font-semibold text-slate-500 transition-opacity duration-500 ${
                              barsReady ? "opacity-100" : "opacity-0"
                            }`}
                            style={{ transitionDelay: `${180 + rIdx * 90}ms` }}
                          >
                            {Math.round(val * 100)}
                          </span>
                          <div
                            style={{
                              height: barsReady ? `${Math.max(val * 100, 3)}%` : "0%",
                              transitionDelay: `${rIdx * 90}ms`,
                            }}
                            className={`w-4 rounded-t-md transition-[height,opacity] duration-700 ease-out group-hover:opacity-80 ${meta.barClass}`}
                          />
                        </div>
                      );
                    })}
                  </div>
                  <p className="mt-2.5 text-center text-[11px] font-semibold text-slate-900">
                    {metric.label}
                  </p>
                </div>
              ))}
            </div>
            <p className="mt-4 border-t border-slate-100 pt-3 text-[11px] text-slate-400">
              Methodology note: <strong className="text-slate-600">Routing Accuracy</strong> measures multi-agent Supervisor delegation (Version B vs. C; Version A has no Supervisor router by design). <strong className="text-slate-600">Verifier Catch</strong> evaluates the independent verification gate on trap proposals.
            </p>
          </BentoCard>

          {/* Memory Pollution + Latency Row */}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* Memory Pollution (Lower is better) */}
            <BentoCard padding="p-6" className="lg:col-span-5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Memory Pollution Rate
                  </h3>
                  <p className="text-xs text-slate-400">
                    False writes on unconfirmed turns (lower is better)
                  </p>
                </div>
                <StatusPill tone="green">Target: 0%</StatusPill>
              </div>

              <div className="mt-5 space-y-4">
                {orderedSummary.map((row) => {
                  const meta = MODE_META[row.architecture_mode] || MODE_META.single_agent;
                  const valPct = Math.round((Number(row.memory_pollution_rate) || 0) * 1000) / 10;
                  return (
                    <div key={row.architecture_mode} className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-slate-900">
                          {meta.label} ·{" "}
                          <span className="font-normal text-slate-400">
                            {meta.subtitle}
                          </span>
                        </span>
                        <span
                          className={`tabular-nums font-bold ${
                            valPct > 0 ? "text-rose-700" : "text-emerald-700"
                          }`}
                        >
                          {valPct}%
                        </span>
                      </div>
                      <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
                        <div
                          style={{
                            width: barsReady
                              ? `${Math.max(valPct, valPct === 0 ? 0 : 3)}%`
                              : "0%",
                          }}
                          className={`h-full rounded-full transition-[width] duration-700 ease-out ${
                            valPct > 0 ? "bg-rose-500" : meta.barClass
                          }`}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </BentoCard>

            {/* Latency P50 / P95 */}
            <BentoCard padding="p-6" className="lg:col-span-7">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Latency Trade-off (P50 &amp; P95)
                  </h3>
                  <p className="text-xs text-slate-400">
                    End-to-end turn latency across architectures (seconds)
                  </p>
                </div>
                <div className="flex items-center gap-3 text-[11px] font-medium text-slate-500">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-[#0284C7]" />
                    P50 Median
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-slate-400/70" />
                    P95 Tail
                  </span>
                </div>
              </div>

              <div className="mt-5 space-y-4">
                {orderedSummary.map((row) => {
                  const meta = MODE_META[row.architecture_mode] || MODE_META.single_agent;
                  const p50 = Number(row.latency_p50_ms) || 0;
                  const p95 = Number(row.latency_p95_ms) || 0;
                  return (
                    <div key={row.architecture_mode} className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-slate-900">
                          {meta.label}{" "}
                          <span className="font-normal text-slate-400">
                            ({meta.subtitle})
                          </span>
                        </span>
                        <span className="tabular-nums text-[11px] font-semibold text-slate-600">
                          P50: {fmtSec(p50)} · P95: {fmtSec(p95)}
                        </span>
                      </div>
                      <div className="space-y-1">
                        <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                          <div
                            style={{
                              width: barsReady ? `${(p50 / maxLatencyMs) * 100}%` : "0%",
                            }}
                            className={`h-full rounded-full transition-[width] duration-700 ease-out ${meta.barClass}`}
                          />
                        </div>
                        <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                          <div
                            style={{
                              width: barsReady ? `${(p95 / maxLatencyMs) * 100}%` : "0%",
                              transitionDelay: "120ms",
                            }}
                            className={`h-full rounded-full opacity-45 transition-[width] duration-700 ease-out ${meta.barClass}`}
                          />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </BentoCard>
          </div>

          {/* LLM-as-a-Judge Rubric Averages (renders automatically when judge_scores.json exists) */}
          {judgeAverages.length > 0 && (
            <BentoCard padding="p-6">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Offline LLM-as-a-Judge Rubric (1–5 Scale)
                  </h3>
                  <p className="text-xs text-slate-400">
                    Mean scores from Gemini 4 Hydrogen across scored traces
                  </p>
                </div>
                <StatusPill tone="violet">
                  {data.judge_scores.length} scored traces
                </StatusPill>
              </div>

              <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-3">
                {judgeAverages.map((item) => {
                  const meta = MODE_META[item.mode] || MODE_META.single_agent;
                  return (
                    <div
                      key={item.mode}
                      className="rounded-xl border border-slate-100 bg-slate-50/70 p-4 space-y-2.5"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-slate-900">
                          {meta.label} · {meta.subtitle}
                        </span>
                        <span className="text-[11px] text-slate-400">
                          n={item.count}
                        </span>
                      </div>
                      {JUDGE_DIMENSIONS.map((dim) => (
                        <div key={dim.key} className="space-y-1">
                          <div className="flex justify-between text-[11px]">
                            <span className="text-slate-600">{dim.label}</span>
                            <span className="tabular-nums font-semibold text-slate-900">
                              {item[dim.key].toFixed(2)} / 5
                            </span>
                          </div>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200/70">
                            <div
                              style={{
                                width: barsReady ? `${(item[dim.key] / 5) * 100}%` : "0%",
                              }}
                              className={`h-full rounded-full transition-[width] duration-700 ease-out ${meta.barClass}`}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>
            </BentoCard>
          )}

          {/* Per-Scenario Pass/Fail Matrix */}
          {scenarioRows.length > 0 && (
            <BentoCard padding="p-6">
              <h3 className="text-sm font-semibold text-slate-900">
                Scenario Pass/Fail Matrix
              </h3>
              <p className="mt-0.5 text-xs text-slate-400">
                Exact outcome and total turn latency for each benchmark scenario
              </p>

              <div className="mt-4 overflow-x-auto">
                <table className="min-w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-100 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                      <th className="py-3 pr-4">Scenario</th>
                      <th className="py-3 pr-4">Category</th>
                      <th className="py-3 pr-4 text-center">Version A</th>
                      <th className="py-3 pr-4 text-center">Version B</th>
                      <th className="py-3 text-center">Version C</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {scenarioRows.map((scn) => (
                      <tr key={scn.scenario_id} className="hover:bg-slate-50/70">
                        <td className="py-3 pr-4 font-mono font-medium text-slate-900">
                          {scn.scenario_id}
                        </td>
                        <td className="py-3 pr-4 text-slate-500">
                          {scn.category.replace(/_/g, " ")}
                        </td>
                        {["single_agent", "multi_no_verify", "full"].map((m) => {
                          const cell = scn.modes[m];
                          if (!cell) {
                            return (
                              <td
                                key={m}
                                className="py-3 px-2 text-center text-slate-300"
                              >
                                —
                              </td>
                            );
                          }
                          return (
                            <td key={m} className="py-3 px-2 text-center">
                              <div className="inline-flex flex-col items-center gap-0.5">
                                <StatusPill
                                  tone={cell.passed ? "solidGreen" : "solidRed"}
                                >
                                  {cell.passed ? "PASS" : "FAIL"}
                                </StatusPill>
                                {cell.memory_polluted && (
                                  <span className="rounded-full bg-rose-50 px-1.5 py-0.5 text-[9px] font-bold text-rose-700">
                                    Polluted
                                  </span>
                                )}
                                <span className="tabular-nums text-[10px] text-slate-400">
                                  {fmtSec(cell.total_latency_ms)}
                                </span>
                              </div>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </BentoCard>
          )}
        </>
      )}
    </div>
  );
}
