import { useCallback, useEffect, useMemo, useState } from "react";
import apiClient from "../api/client";
import {
  SEED_REFERENCE_DATE,
  SPECIALTIES,
  addDaysIso,
  formatShortDate,
} from "../api/constants";
import { Avatar, BentoCard, IconBadge, StatusPill } from "./ui/Primitives";

const SHIFT_STATUS_OPTIONS = [
  { value: "active", label: "Active" },
  { value: "delayed", label: "Delayed" },
  { value: "cancelled", label: "Cancelled" },
];

const DELAY_MINUTES_OPTIONS = [15, 30, 45, 60];

function medianLatency(logs) {
  const vals = logs
    .map((l) => Number(l.latency_ms))
    .filter((n) => Number.isFinite(n) && n >= 0)
    .sort((a, b) => a - b);
  if (vals.length === 0) return 0;
  const mid = Math.floor(vals.length / 2);
  return vals.length % 2 === 1
    ? vals[mid]
    : Math.round((vals[mid - 1] + vals[mid]) / 2);
}

/**
 * AdminPanel — Receptionist & Clinic Operations Console backed by
 * PATCH /api/admin/shifts, POST /api/admin/seed-reset, and GET /api/audit.
 */
export default function AdminPanel({
  auditLogs,
  onRefreshAudit,
  onShiftUpdated,
  onResetComplete,
}) {
  const [shiftDate, setShiftDate] = useState(SEED_REFERENCE_DATE);
  const [specialtyFilter, setSpecialtyFilter] = useState("");
  const [doctors, setDoctors] = useState([]);
  const [shiftsLoading, setShiftsLoading] = useState(true);
  const [delayMinutes, setDelayMinutes] = useState(30);
  const [updatingShiftId, setUpdatingShiftId] = useState(null);
  const [shiftFeedback, setShiftFeedback] = useState(null);
  const [panelError, setPanelError] = useState(null);

  // Seed reset inline confirmation
  const [resetRefDate, setResetRefDate] = useState(SEED_REFERENCE_DATE);
  const [confirmingReset, setConfirmingReset] = useState(false);
  const [resetting, setResetting] = useState(false);

  // Audit table filters
  const [routeFilter, setRouteFilter] = useState("");
  const [threadQuery, setThreadQuery] = useState("");

  const quickDates = useMemo(
    () => [
      { label: `Today · ${formatShortDate(SEED_REFERENCE_DATE)}`, value: SEED_REFERENCE_DATE },
      { label: formatShortDate(addDaysIso(SEED_REFERENCE_DATE, 1)), value: addDaysIso(SEED_REFERENCE_DATE, 1) },
      { label: formatShortDate(addDaysIso(SEED_REFERENCE_DATE, 2)), value: addDaysIso(SEED_REFERENCE_DATE, 2) },
    ],
    []
  );

  const loadShifts = useCallback(async (date, specialty) => {
    setShiftsLoading(true);
    setPanelError(null);
    try {
      const res = await apiClient.getDoctors({
        date,
        specialty: specialty || undefined,
      });
      setDoctors(res.doctors || []);
    } catch (err) {
      setPanelError(err?.message || "Unable to load doctor shifts.");
    } finally {
      setShiftsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadShifts(shiftDate, specialtyFilter);
  }, [shiftDate, specialtyFilter, loadShifts]);

  // Flatten doctor shifts for clean receptionist management table
  const flatShifts = useMemo(() => {
    const rows = [];
    for (const doc of doctors) {
      for (const sh of doc.shifts || []) {
        const totalSlots = (sh.slots || []).length;
        const bookedSlots = (sh.slots || []).filter(
          (sl) => sl.appointment_id !== null
        ).length;
        rows.push({
          ...sh,
          doctor_id: doc.id,
          doctor_name: doc.name,
          specialty: doc.specialty,
          branch: doc.branch,
          totalSlots,
          bookedSlots,
        });
      }
    }
    return rows;
  }, [doctors]);

  const shiftStats = useMemo(() => {
    const active = flatShifts.filter((s) => s.status === "active").length;
    const delayed = flatShifts.filter((s) => s.status === "delayed").length;
    const cancelled = flatShifts.filter((s) => s.status === "cancelled").length;
    const total = flatShifts.length;
    return {
      active,
      delayed,
      cancelled,
      total,
      activePct: total ? Math.round((active / total) * 100) : 0,
      delayedPct: total ? Math.round((delayed / total) * 100) : 0,
      cancelledPct: total ? Math.round((cancelled / total) * 100) : 0,
    };
  }, [flatShifts]);

  const auditStats = useMemo(() => {
    const approved = auditLogs.filter((r) => r.hitl_decision === "approved").length;
    const rejected = auditLogs.filter((r) => r.hitl_decision === "rejected").length;
    const escalated = auditLogs.filter((r) => r.supervisor_route === "ESCALATED").length;
    const p50 = medianLatency(auditLogs);
    return { total: auditLogs.length, approved, rejected, escalated, p50 };
  }, [auditLogs]);

  const filteredLogs = useMemo(() => {
    const q = threadQuery.trim().toLowerCase();
    return auditLogs.filter((row) => {
      if (routeFilter && row.supervisor_route !== routeFilter) return false;
      if (
        q &&
        !(row.thread_id || "").toLowerCase().includes(q) &&
        !(row.patient_id || "").toLowerCase().includes(q) &&
        !(row.tool_name || "").toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [auditLogs, routeFilter, threadQuery]);

  const handleUpdateShift = async (shiftRow, nextStatus) => {
    if (shiftRow.status === nextStatus) return;
    setUpdatingShiftId(shiftRow.shift_id);
    setPanelError(null);
    setShiftFeedback(null);

    try {
      const res = await apiClient.updateShift({
        shift_id: shiftRow.shift_id,
        status: nextStatus,
        delay_minutes: nextStatus === "delayed" ? delayMinutes : null,
      });

      setDoctors((prev) =>
        prev.map((doc) => ({
          ...doc,
          shifts: (doc.shifts || []).map((sh) =>
            sh.shift_id === shiftRow.shift_id
              ? {
                  ...sh,
                  status: res.status,
                  slots: (sh.slots || []).map((sl) => ({
                    ...sl,
                    available: res.status === "active" && !sl.appointment_id,
                  })),
                }
              : sh
          ),
        }))
      );

      setShiftFeedback(
        `${shiftRow.doctor_name} (${shiftRow.start_time}–${shiftRow.end_time}) updated to ${res.status}. ${res.affected_appointments_count} active appointment${
          res.affected_appointments_count === 1 ? "" : "s"
        } affected.`
      );
      onShiftUpdated?.();
    } catch (err) {
      setPanelError(err?.message || "Failed to update shift status.");
    } finally {
      setUpdatingShiftId(null);
    }
  };

  const handleConfirmReset = async () => {
    setResetting(true);
    setPanelError(null);
    setShiftFeedback(null);
    try {
      const res = await apiClient.resetSeed({ reference_date: resetRefDate });
      setConfirmingReset(false);
      setShiftDate(res.reference_date || SEED_REFERENCE_DATE);
      setSpecialtyFilter("");
      await loadShifts(res.reference_date || SEED_REFERENCE_DATE, "");
      onResetComplete?.(res);
    } catch (err) {
      setPanelError(err?.message || "Database seed reset failed.");
    } finally {
      setResetting(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Top Bento KPI Row */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Shift Health Summary */}
        <BentoCard className="lg:col-span-4 flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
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
                    d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"
                  />
                </svg>
              </IconBadge>
              <span className="text-sm font-semibold text-slate-900">
                Shift Operations
              </span>
            </div>
            <StatusPill tone="neutral">{formatShortDate(shiftDate)}</StatusPill>
          </div>

          <div className="mt-4">
            <p className="tabular-nums text-[34px] font-bold leading-none tracking-tight text-slate-900">
              {shiftsLoading ? "—" : shiftStats.total}
            </p>
            <p className="mt-1 text-xs text-slate-400">
              Total doctor shifts scheduled
            </p>
          </div>

          <div className="mt-5 space-y-2.5">
            <div className="flex h-2 w-full overflow-hidden rounded-full bg-slate-100">
              <div
                style={{ width: `${shiftStats.activePct}%` }}
                className="bg-teal-700 transition-all"
              />
              <div
                style={{ width: `${shiftStats.delayedPct}%` }}
                className="bg-amber-400 transition-all"
              />
              <div
                style={{ width: `${shiftStats.cancelledPct}%` }}
                className="bg-rose-600 transition-all"
              />
            </div>
            <div className="flex items-center justify-between text-[11px] font-medium text-slate-500">
              <span>Active ({shiftStats.active})</span>
              <span>Delayed ({shiftStats.delayed})</span>
              <span>Cancelled ({shiftStats.cancelled})</span>
            </div>
          </div>
        </BentoCard>

        {/* Agent Audit Telemetry */}
        <BentoCard className="lg:col-span-4 flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <IconBadge tone="green">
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
              <span className="text-sm font-semibold text-slate-900">
                Audit Telemetry
              </span>
            </div>
            <StatusPill tone="green">P50 · {auditStats.p50}ms</StatusPill>
          </div>

          <div className="mt-4">
            <p className="tabular-nums text-[34px] font-bold leading-none tracking-tight text-slate-900">
              {auditStats.total}
            </p>
            <p className="mt-1 text-xs text-slate-400">
              Logged routing &amp; tool events
            </p>
          </div>

          <div className="mt-5 grid grid-cols-3 gap-2 text-center">
            <div className="rounded-2xl bg-emerald-50 py-2">
              <p className="tabular-nums text-sm font-bold text-emerald-700">
                {auditStats.approved}
              </p>
              <p className="text-[10px] font-semibold text-emerald-700/80">
                Approved
              </p>
            </div>
            <div className="rounded-2xl bg-amber-50 py-2">
              <p className="tabular-nums text-sm font-bold text-amber-700">
                {auditStats.rejected}
              </p>
              <p className="text-[10px] font-semibold text-amber-700/80">
                Rejected
              </p>
            </div>
            <div className="rounded-2xl bg-rose-50 py-2">
              <p className="tabular-nums text-sm font-bold text-rose-700">
                {auditStats.escalated}
              </p>
              <p className="text-[10px] font-semibold text-rose-700/80">
                Escalated
              </p>
            </div>
          </div>
        </BentoCard>

        {/* Clean Light Baseline Reset Card */}
        <BentoCard className="lg:col-span-4 flex flex-col justify-between border-t-2 border-t-rose-500">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-rose-700">
              Database Baseline
            </span>
            <StatusPill tone="neutral">SQLite + Checkpoints</StatusPill>
          </div>

          <div className="mt-3">
            <p className="text-base font-bold text-slate-900">
              Deterministic Clinic Reset
            </p>
            <p className="mt-1 text-xs leading-relaxed text-slate-500">
              Restores doctors, shifts, appointments, waitlist, episodic memory,
              and LangGraph checkpoints to a clean baseline.
            </p>
          </div>

          <div className="mt-4 space-y-2.5 border-t border-slate-100 pt-3.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="admin-reset-date"
                className="text-[11px] font-medium text-slate-600"
              >
                Reference Date
              </label>
              <input
                id="admin-reset-date"
                type="date"
                value={resetRefDate}
                onChange={(e) => setResetRefDate(e.target.value)}
                className="tabular-nums rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-900 shadow-2xs focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/15"
              />
            </div>

            {!confirmingReset ? (
              <button
                type="button"
                onClick={() => setConfirmingReset(true)}
                className="w-full rounded-lg border border-rose-200 bg-rose-50 px-4 py-2 text-xs font-semibold text-rose-700 transition hover:bg-rose-100"
              >
                Reset Seed Database
              </button>
            ) : (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={resetting}
                  onClick={() => setConfirmingReset(false)}
                  className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={resetting}
                  onClick={handleConfirmReset}
                  className="flex-1 rounded-lg bg-rose-600 px-3 py-2 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                >
                  {resetting ? "Resetting..." : "Confirm Reset"}
                </button>
              </div>
            )}
          </div>
        </BentoCard>
      </div>

      {/* Inline Feedback / Error */}
      {panelError && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-5 py-3 text-xs font-medium text-rose-700">
          {panelError}
        </div>
      )}
      {shiftFeedback && (
        <div className="flex items-center justify-between rounded-xl border border-blue-200/80 bg-teal-50 px-5 py-3 text-xs font-medium text-teal-700">
          <span>{shiftFeedback}</span>
          <button
            type="button"
            onClick={() => setShiftFeedback(null)}
            className="font-semibold hover:underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Doctor Shift Control Console (PATCH /api/admin/shifts) */}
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
                  d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
                />
              </svg>
            </IconBadge>
            <div>
              <h2 className="text-[15px] font-semibold tracking-tight text-slate-900">
                Doctor Shift Management
              </h2>
              <p className="text-xs text-slate-400">
                Toggle shift availability or mark delays to update scheduling in real time
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-1 rounded-full bg-slate-100 p-1">
              {quickDates.map((d) => (
                <button
                  key={d.value}
                  type="button"
                  onClick={() => setShiftDate(d.value)}
                  className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                    shiftDate === d.value
                      ? "bg-teal-700 text-white"
                      : "text-slate-500 hover:text-slate-900"
                  }`}
                >
                  {d.label}
                </button>
              ))}
            </div>

            <select
              aria-label="Filter shifts by specialty"
              value={specialtyFilter}
              onChange={(e) => setSpecialtyFilter(e.target.value)}
              className="rounded-full border border-slate-200/80 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-900 focus:border-teal-600 focus:outline-none"
            >
              <option value="">All Specialties</option>
              {SPECIALTIES.map((spec) => (
                <option key={spec} value={spec}>
                  {spec}
                </option>
              ))}
            </select>

            <input
              type="date"
              aria-label="Select shift date"
              value={shiftDate}
              onChange={(e) => setShiftDate(e.target.value)}
              className="rounded-full border border-slate-200/80 bg-white px-3 py-1.5 text-xs font-medium text-slate-900 focus:border-teal-600 focus:outline-none"
            />

            <select
              aria-label="Default delay minutes"
              value={delayMinutes}
              onChange={(e) => setDelayMinutes(Number(e.target.value))}
              className="rounded-full border border-slate-200/80 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 focus:border-teal-600 focus:outline-none"
            >
              {DELAY_MINUTES_OPTIONS.map((m) => (
                <option key={m} value={m}>
                  Delay: +{m} min
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Shifts List */}
        <div className="mt-5 space-y-2.5">
          {shiftsLoading && (
            <div className="space-y-2.5">
              {[1, 2, 3].map((n) => (
                <div
                  key={n}
                  className="h-16 animate-pulse rounded-xl bg-slate-50/70"
                />
              ))}
            </div>
          )}

          {!shiftsLoading && flatShifts.length === 0 && (
            <div className="rounded-xl bg-slate-50/70 py-10 text-center text-xs text-slate-400">
              No shifts scheduled for {shiftDate}
              {specialtyFilter ? ` in ${specialtyFilter}` : ""}.
            </div>
          )}

          {!shiftsLoading &&
            flatShifts.map((row) => {
              const isBusy = updatingShiftId === row.shift_id;
              return (
                <div
                  key={row.shift_id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-100 bg-slate-50/70 px-4 py-3.5 transition hover:border-slate-200/80 hover:bg-white"
                >
                  <div className="flex items-center gap-3 min-w-[220px]">
                    <Avatar
                      name={row.doctor_name}
                      seed={row.doctor_id}
                      size="sm"
                    />
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-xs font-semibold text-slate-900">
                          {row.doctor_name}
                        </p>
                        <StatusPill tone="blue">{row.specialty}</StatusPill>
                      </div>
                      <p className="tabular-nums mt-0.5 text-[11px] text-slate-400">
                        Shift #{row.shift_id} · {row.start_time} – {row.end_time} ·{" "}
                        {row.branch} · {row.bookedSlots}/{row.totalSlots} booked
                      </p>
                    </div>
                  </div>

                  {/* 3-State Segmented Shift Toggle */}
                  <div className="inline-flex items-center gap-1 rounded-full bg-slate-100 p-1">
                    {SHIFT_STATUS_OPTIONS.map((opt) => {
                      const active = row.status === opt.value;
                      let activeClass = "bg-teal-700 text-white";
                      if (active && opt.value === "active") {
                        activeClass = "bg-emerald-600 text-white shadow-2xs";
                      } else if (active && opt.value === "delayed") {
                        activeClass = "bg-amber-600 text-white shadow-2xs";
                      } else if (active && opt.value === "cancelled") {
                        activeClass = "bg-rose-600 text-white shadow-2xs";
                      }
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleUpdateShift(row, opt.value)}
                          className={`rounded-full px-3 py-1 text-[11px] font-semibold transition disabled:opacity-50 ${
                            active
                              ? activeClass
                              : "text-slate-500 hover:text-slate-900"
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
        </div>
      </BentoCard>

      {/* Global Audit Log Table (GET /api/audit) */}
      <BentoCard padding="p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4">
          <div className="flex items-center gap-2.5">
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
                  d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"
                />
              </svg>
            </IconBadge>
            <div>
              <h3 className="text-[15px] font-semibold text-slate-900">
                Audit Trail
              </h3>
              <p className="text-xs text-slate-400">
                Complete routing, SQL safety, and HITL decision history
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={threadQuery}
              onChange={(e) => setThreadQuery(e.target.value)}
              placeholder="Search thread, patient, tool..."
              className="w-48 rounded-full border border-slate-200/80 bg-slate-100 px-3.5 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-teal-600 focus:bg-white focus:outline-none"
            />
            <select
              aria-label="Filter audit logs by route"
              value={routeFilter}
              onChange={(e) => setRouteFilter(e.target.value)}
              className="rounded-full border border-slate-200/80 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-900 focus:border-teal-600 focus:outline-none"
            >
              <option value="">All Routes</option>
              <option value="booking_agent">booking_agent</option>
              <option value="sql_analytics_agent">sql_analytics_agent</option>
              <option value="web_search_agent">web_search_agent</option>
              <option value="ESCALATED">ESCALATED</option>
              <option value="FINISH">FINISH</option>
            </select>
            <button
              type="button"
              onClick={onRefreshAudit}
              className="rounded-full bg-slate-100 px-3.5 py-1.5 text-xs font-semibold text-slate-600 transition hover:bg-slate-200/70"
            >
              Refresh
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="min-w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-100 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                <th className="py-3 pr-4">Thread / Patient</th>
                <th className="py-3 pr-4">Route</th>
                <th className="py-3 pr-4">Tool</th>
                <th className="py-3 pr-4">SQL</th>
                <th className="py-3 pr-4">Verifier</th>
                <th className="py-3 pr-4">HITL</th>
                <th className="py-3 text-right">Latency</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredLogs.slice(0, 50).map((row) => (
                <tr key={row.id} className="hover:bg-slate-50/70">
                  <td className="py-3.5 pr-4">
                    <p className="font-mono font-medium text-slate-900">
                      {row.thread_id}
                    </p>
                    <p className="text-[11px] text-slate-400">
                      Turn {row.turn_no} · {row.patient_id}
                      {row.architecture_mode ? ` · ${row.architecture_mode}` : ""}
                    </p>
                  </td>
                  <td className="py-3.5 pr-4">
                    <p className="font-semibold text-slate-900">
                      {row.supervisor_route || "—"}
                    </p>
                    {row.route_reason && (
                      <p className="max-w-xs truncate text-[11px] text-slate-400">
                        {row.route_reason}
                      </p>
                    )}
                  </td>
                  <td className="py-3.5 pr-4 font-mono text-slate-500">
                    {row.tool_name || "—"}
                  </td>
                  <td className="py-3.5 pr-4">
                    <StatusPill
                      tone={
                        row.sql_query_type === "WRITE"
                          ? "amber"
                          : row.sql_query_type === "SELECT"
                            ? "blue"
                            : "neutral"
                      }
                    >
                      {row.sql_query_type || "NONE"}
                    </StatusPill>
                  </td>
                  <td className="py-3.5 pr-4">
                    {row.verification_status ? (
                      <StatusPill
                        tone={
                          row.verification_status === "passed"
                            ? "solidGreen"
                            : row.verification_status === "failed"
                              ? "solidRed"
                              : "neutral"
                        }
                      >
                        {row.verification_status}
                        {row.verify_retries > 0 ? ` (${row.verify_retries})` : ""}
                      </StatusPill>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                  <td className="py-3.5 pr-4">
                    <StatusPill
                      tone={
                        row.hitl_decision === "approved"
                          ? "solidGreen"
                          : row.hitl_decision === "pending"
                            ? "amber"
                            : row.hitl_decision === "rejected"
                              ? "solidRed"
                              : row.hitl_decision === "bypassed"
                                ? "violet"
                                : "neutral"
                      }
                    >
                      {row.hitl_decision || "n/a"}
                    </StatusPill>
                  </td>
                  <td className="tabular-nums py-3.5 text-right font-semibold text-slate-600">
                    {row.latency_ms ?? 0} ms
                  </td>
                </tr>
              ))}
              {filteredLogs.length === 0 && (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-slate-400">
                    No matching audit records found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </BentoCard>
    </div>
  );
}
