import { useMemo } from "react";
import { BentoCard, IconBadge, StatusPill } from "./ui/Primitives";

function routeTone(route) {
  if (route === "booking_agent") return "green";
  if (route === "sql_analytics_agent") return "blue";
  if (route === "web_search_agent") return "violet";
  if (route === "ESCALATED") return "solidRed";
  return "neutral";
}

function verifierTone(status) {
  if (status === "passed") return "solidGreen";
  if (status === "failed") return "solidRed";
  return "neutral";
}

function hitlTone(decision) {
  if (decision === "approved") return "solidGreen";
  if (decision === "pending") return "amber";
  if (decision === "rejected") return "solidRed";
  if (decision === "bypassed") return "violet";
  return "neutral";
}

/**
 * AuditDrawer — Collapsible live execution trace inspector showing supervisor
 * routes, route reasons, tools invoked, SQL query types, HITL outcomes, and
 * latency for the active chat thread (backed by GET /api/audit?thread_id=).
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
    const latestRoute = logs.length
      ? logs[logs.length - 1].supervisor_route
      : "—";
    return { avgLatency, latestRoute };
  }, [logs]);

  return (
    <BentoCard padding="p-5" className="flex h-[680px] flex-col">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-4">
        <div className="flex items-center gap-2.5 min-w-0">
          <IconBadge tone="blue">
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
            <h3 className="text-sm font-semibold text-[#16181D]">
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
            className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-[#F4F5F9] text-slate-500 transition hover:bg-slate-200/70 hover:text-[#16181D] disabled:opacity-50"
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
              className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-[#F4F5F9] text-slate-500 transition hover:bg-slate-200/70 hover:text-[#16181D]"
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
        <div className="rounded-2xl bg-[#F4F5F9] px-3 py-2.5">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
            Trace Events
          </p>
          <p className="tabular-nums mt-0.5 text-base font-bold text-[#16181D]">
            {logs.length}
          </p>
        </div>
        <div className="rounded-2xl bg-[#F4F5F9] px-3 py-2.5">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
            Avg Latency
          </p>
          <p className="tabular-nums mt-0.5 text-base font-bold text-[#16181D]">
            {summary.avgLatency} ms
          </p>
        </div>
      </div>

      {/* Trace Timeline */}
      <div className="clean-scroll mt-4 flex-1 space-y-2.5 overflow-y-auto pr-0.5">
        {logs.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center rounded-[20px] bg-[#FAFBFD] px-5 text-center">
            <p className="text-xs font-semibold text-[#16181D]">
              No trace events yet
            </p>
            <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
              Send a message to inspect Supervisor routing decisions, SQL read/write
              boundaries, tool calls, and HITL status in real time.
            </p>
          </div>
        ) : (
          logs.map((row) => (
            <article
              key={row.id}
              className="rounded-[18px] border border-slate-100 bg-[#FAFBFD] p-3.5 text-xs transition hover:border-slate-200 hover:bg-white"
            >
              <div className="flex items-center justify-between gap-2">
                <StatusPill tone={routeTone(row.supervisor_route)}>
                  {row.supervisor_route || row.agent_name || "supervisor"}
                </StatusPill>
                <span className="tabular-nums text-[11px] font-semibold text-slate-400">
                  Turn {row.turn_no} · {row.latency_ms ?? 0}ms
                </span>
              </div>

              {row.route_reason && (
                <p className="mt-2 leading-relaxed text-slate-600">
                  {row.route_reason}
                </p>
              )}

              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                {row.architecture_mode && (
                  <StatusPill tone="neutral">{row.architecture_mode}</StatusPill>
                )}
                {row.tool_name && (
                  <span className="rounded-full bg-white px-2.5 py-0.5 font-mono text-[10px] font-medium text-slate-600 ring-1 ring-slate-200/80">
                    {row.tool_name}
                  </span>
                )}
                {row.sql_query_type && row.sql_query_type !== "NONE" && (
                  <StatusPill
                    tone={row.sql_query_type === "WRITE" ? "amber" : "blue"}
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
            </article>
          ))
        )}
      </div>
    </BentoCard>
  );
}
