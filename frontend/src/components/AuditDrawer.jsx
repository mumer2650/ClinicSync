import { useMemo } from "react";
import { BentoCard, IconBadge, StatusPill } from "./ui/Primitives";

function stepLabel(row) {
  if (row.supervisor_route === "ESCALATED" || row.agent_name === "guardrail") {
    return "Guardrail";
  }
  if (row.agent_name === "verification_node") return "Verifier";
  if (row.hitl_decision && row.hitl_decision !== "n/a") return "HITL";
  if (row.supervisor_route === "FINISH") return "FINISH";
  if (row.agent_name === "booking_agent" || row.supervisor_route === "booking_agent") {
    return "Booking";
  }
  if (row.agent_name === "sql_analytics_agent" || row.supervisor_route === "sql_analytics_agent") {
    return "SQL Agent";
  }
  if (row.agent_name === "web_search_agent" || row.supervisor_route === "web_search_agent") {
    return "Web Agent";
  }
  if (row.agent_name === "single_agent" || row.supervisor_route === "single_agent") {
    return "Single Agent";
  }
  return "Supervisor";
}

function stepDotClass(row) {
  const label = stepLabel(row);
  if (label === "Guardrail") return "bg-rose-500 ring-rose-100";
  if (label === "Verifier") {
    return row.verification_status === "failed"
      ? "bg-rose-500 ring-rose-100"
      : "bg-emerald-500 ring-emerald-100";
  }
  if (label === "HITL") {
    if (row.hitl_decision === "approved") return "bg-emerald-500 ring-emerald-100";
    if (row.hitl_decision === "rejected") return "bg-rose-500 ring-rose-100";
    return "bg-amber-500 ring-amber-100";
  }
  if (label === "Booking") return "bg-[#2E7CF6] ring-blue-100";
  if (label === "FINISH") return "bg-slate-600 ring-slate-200";
  if (label === "SQL Agent") return "bg-sky-600 ring-sky-100";
  if (label === "Web Agent") return "bg-indigo-500 ring-indigo-100";
  return "bg-indigo-600 ring-indigo-100";
}

function routeTone(route) {
  if (route === "booking_agent") return "teal";
  if (route === "sql_analytics_agent") return "blue";
  if (route === "web_search_agent") return "indigo";
  if (route === "ESCALATED") return "red";
  return "neutral";
}

function verifierTone(status) {
  if (status === "passed") return "green";
  if (status === "failed") return "red";
  return "neutral";
}

function hitlTone(decision) {
  if (decision === "approved") return "green";
  if (decision === "pending") return "amber";
  if (decision === "rejected") return "red";
  if (decision === "bypassed") return "indigo";
  return "neutral";
}

/**
 * AuditDrawer — Vertical timeline execution trace inspector showing Guardrail,
 * Supervisor, specialist tools, Verifier, HITL outcomes, and FINISH steps.
 */
export default function AuditDrawer({
  threadId,
  logs = [],
  loading = false,
  onRefresh,
  onClose,
}) {
  const summary = useMemo(() => {
    const totalLatency = logs.reduce(
      (sum, row) => sum + (Number(row.latency_ms) || 0),
      0
    );
    const avgLatency = logs.length ? Math.round(totalLatency / logs.length) : 0;
    return { avgLatency };
  }, [logs]);

  return (
    <BentoCard padding="p-5" className="flex h-[calc(100vh-104px)] min-h-[540px] flex-col">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-4">
        <div className="flex items-center gap-2.5 min-w-0">
          <IconBadge tone="teal">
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
                d="M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"
              />
            </svg>
          </IconBadge>
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-slate-900">
              Agent Trace
            </h3>
            <p className="truncate font-mono text-[10px] text-slate-400">
              {threadId}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            title="Refresh trace logs"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200/80 bg-slate-50 text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50"
          >
            <svg
              className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
              />
            </svg>
          </button>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              title="Close trace drawer"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200/80 bg-slate-50 text-slate-500 transition hover:bg-slate-100 hover:text-slate-900"
            >
              <svg
                className="h-3.5 w-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M6 18L18 6M6 6l12 12"
                />
              </svg>
            </button>
          )}
        </div>
      </div>

      {/* Compact Metrics Strip */}
      <div className="mt-3.5 grid grid-cols-2 gap-2">
        <div className="rounded-lg border border-slate-200/70 bg-slate-50 px-3 py-2.5">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
            Trace Events
          </p>
          <p className="tabular-nums mt-0.5 text-base font-bold text-slate-900">
            {logs.length}
          </p>
        </div>
        <div className="rounded-lg border border-slate-200/70 bg-slate-50 px-3 py-2.5">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
            Avg Latency
          </p>
          <p className="tabular-nums mt-0.5 text-base font-bold text-slate-900">
            {summary.avgLatency} ms
          </p>
        </div>
      </div>

      {/* Vertical Timeline */}
      <div className="clean-scroll mt-4 flex-1 overflow-y-auto pr-1">
        {logs.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/70 px-5 text-center">
            <p className="text-xs font-semibold text-slate-900">
              No trace events yet
            </p>
            <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
              Send a message to trace Guardrail, Supervisor routing, Verifier
              checks, SQL boundaries, and HITL status step by step.
            </p>
          </div>
        ) : (
          <div className="relative pl-6">
            {/* Continuous vertical timeline line */}
            <div
              className="absolute left-[9px] top-3 bottom-3 w-px bg-slate-200"
              aria-hidden="true"
            />
            <div className="space-y-3">
              {logs.map((row) => {
                const label = stepLabel(row);
                return (
                  <article key={row.id} className="relative">
                    <span
                      className={`absolute -left-[21px] top-3.5 h-2.5 w-2.5 rounded-full ring-4 ${stepDotClass(
                        row
                      )}`}
                      aria-hidden="true"
                    />
                    <div className="rounded-xl border border-slate-200/80 bg-white p-3 text-xs transition hover:border-slate-300/90 hover:shadow-sm">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <span className="text-[11px] font-semibold text-slate-900">
                            {label}
                          </span>
                          {row.supervisor_route &&
                            row.supervisor_route !== "FINISH" &&
                            row.supervisor_route !== "ESCALATED" && (
                              <StatusPill tone={routeTone(row.supervisor_route)}>
                                {row.supervisor_route}
                              </StatusPill>
                            )}
                        </div>
                        <span className="tabular-nums text-[10px] font-medium text-slate-400">
                          T{row.turn_no} · {row.latency_ms ?? 0}ms
                        </span>
                      </div>

                      {row.route_reason && (
                        <p className="mt-1.5 leading-relaxed text-slate-600">
                          {row.route_reason}
                        </p>
                      )}

                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        {row.tool_name && (
                          <span className="rounded bg-slate-50 px-2 py-0.5 font-mono text-[10px] font-medium text-slate-600 border border-slate-200/80">
                            {row.tool_name}
                          </span>
                        )}
                        {row.sql_query_type && row.sql_query_type !== "NONE" && (
                          <StatusPill
                            tone={row.sql_query_type === "WRITE" ? "amber" : "teal"}
                          >
                            SQL: {row.sql_query_type}
                          </StatusPill>
                        )}
                        {row.verification_status && (
                          <StatusPill tone={verifierTone(row.verification_status)}>
                            Verify: {row.verification_status}
                            {row.verify_retries > 0 ? ` (${row.verify_retries})` : ""}
                          </StatusPill>
                        )}
                        {row.hitl_decision && row.hitl_decision !== "n/a" && (
                          <StatusPill tone={hitlTone(row.hitl_decision)}>
                            HITL: {row.hitl_decision}
                          </StatusPill>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </BentoCard>
  );
}
