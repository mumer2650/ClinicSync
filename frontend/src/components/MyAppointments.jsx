import { useMemo, useState } from "react";
import apiClient from "../api/client";
import { formatDateTimeLabel } from "../api/constants";
import {
  Avatar,
  BentoCard,
  IconBadge,
  OriginPill,
  StatusPill,
} from "./ui/Primitives";

function AppointmentStatus({ status }) {
  if (status === "confirmed") {
    return <StatusPill tone="solidGreen">Confirmed</StatusPill>;
  }
  if (status === "cancelled") {
    return <StatusPill tone="red">Cancelled</StatusPill>;
  }
  if (status === "completed") {
    return <StatusPill tone="green">Completed</StatusPill>;
  }
  if (status === "pending_confirmation") {
    return <StatusPill tone="amber">Pending</StatusPill>;
  }
  return <StatusPill tone="neutral">{status}</StatusPill>;
}

/**
 * MyAppointments — Clean patient schedule card showing Manual vs AI Assistant
 * bookings from the shared SQLite database with inline soft-cancellation.
 */
export default function MyAppointments({
  appointments,
  patientName,
  loading,
  onCancelled,
}) {
  const [filter, setFilter] = useState("active");
  const [confirmingId, setConfirmingId] = useState(null);
  const [cancellingId, setCancellingId] = useState(null);
  const [cancelError, setCancelError] = useState(null);

  const counts = useMemo(() => {
    const active = appointments.filter(
      (a) => a.status === "confirmed" || a.status === "pending_confirmation"
    ).length;
    const cancelled = appointments.filter((a) => a.status === "cancelled").length;
    return { active, all: appointments.length, cancelled };
  }, [appointments]);

  const visibleAppointments = useMemo(() => {
    if (filter === "active") {
      return appointments.filter(
        (a) => a.status === "confirmed" || a.status === "pending_confirmation"
      );
    }
    if (filter === "cancelled") {
      return appointments.filter((a) => a.status === "cancelled");
    }
    return appointments;
  }, [appointments, filter]);

  const handleConfirmCancel = async (appointmentId) => {
    setCancellingId(appointmentId);
    setCancelError(null);
    try {
      const result = await apiClient.cancelAppointment(appointmentId);
      setConfirmingId(null);
      onCancelled(result);
    } catch (err) {
      setCancelError(err?.message || "Failed to cancel appointment.");
    } finally {
      setCancellingId(null);
    }
  };

  return (
    <BentoCard padding="p-6">
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-3">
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
                d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4"
              />
            </svg>
          </IconBadge>
          <div>
            <h2 className="text-[15px] font-semibold tracking-tight text-[#16181D]">
              My Appointments
            </h2>
            <p className="text-xs text-slate-400">
              {patientName || "Active patient schedule"}
            </p>
          </div>
        </div>
        <span className="tabular-nums rounded-full bg-[#F4F5F9] px-2.5 py-1 text-xs font-semibold text-[#16181D]">
          {counts.active}
        </span>
      </div>

      {/* Segmented Filter Pills */}
      <div className="mt-4 grid grid-cols-3 gap-1 rounded-full bg-[#F4F5F9] p-1 text-xs font-medium">
        {[
          { id: "active", label: `Upcoming (${counts.active})` },
          { id: "all", label: `All (${counts.all})` },
          { id: "cancelled", label: `Cancelled (${counts.cancelled})` },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setFilter(tab.id)}
            className={`rounded-full py-1.5 transition ${
              filter === tab.id
                ? "bg-[#16181D] text-white shadow-2xs"
                : "text-slate-500 hover:text-[#16181D]"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Appointments List */}
      <div className="clean-scroll mt-4 max-h-[520px] space-y-2.5 overflow-y-auto pr-0.5">
        {cancelError && (
          <div className="rounded-2xl bg-[#FEF2F2] px-3.5 py-2.5 text-xs font-medium text-[#DC2626]">
            {cancelError}
          </div>
        )}

        {loading && (
          <div className="space-y-2.5">
            {[1, 2, 3].map((n) => (
              <div
                key={n}
                className="animate-pulse rounded-[18px] bg-[#FAFBFD] p-3.5"
              >
                <div className="flex items-center gap-3">
                  <div className="h-8 w-8 rounded-full bg-slate-200/80" />
                  <div className="space-y-1.5">
                    <div className="h-3 w-28 rounded-full bg-slate-200/80" />
                    <div className="h-2.5 w-36 rounded-full bg-slate-100" />
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        {!loading && visibleAppointments.length === 0 && (
          <div className="rounded-[20px] bg-[#FAFBFD] px-4 py-10 text-center">
            <p className="text-xs font-semibold text-[#16181D]">
              No {filter === "all" ? "" : `${filter} `}appointments
            </p>
            <p className="mt-1 text-[11px] text-slate-400">
              Select a time slot on the left to schedule a visit.
            </p>
          </div>
        )}

        {!loading &&
          visibleAppointments.map((appt) => {
            const canCancel =
              appt.status === "confirmed" ||
              appt.status === "pending_confirmation";
            const isConfirming = confirmingId === appt.id;
            const isCancelling = cancellingId === appt.id;

            return (
              <div
                key={appt.id}
                className={`rounded-[18px] border p-3.5 transition ${
                  appt.status === "cancelled"
                    ? "border-slate-100 bg-[#FAFBFD] opacity-70"
                    : "border-slate-100 bg-[#FAFBFD] hover:border-slate-200 hover:bg-white"
                }`}
              >
                <div className="flex items-start justify-between gap-2.5">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Avatar
                      name={appt.doctor_name}
                      seed={appt.doctor_id}
                      size="sm"
                    />
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-[#16181D]">
                        {appt.doctor_name}
                      </p>
                      <p className="truncate text-[11px] text-slate-400">
                        {appt.specialty}
                      </p>
                    </div>
                  </div>
                  <OriginPill createdBy={appt.created_by} />
                </div>

                <div className="mt-2.5 flex items-center justify-between gap-2 text-xs">
                  <span className="tabular-nums font-semibold text-[#16181D]">
                    {formatDateTimeLabel(appt.start_at, appt.end_at)}
                  </span>
                  <span className="tabular-nums text-[11px] text-slate-400">
                    #{appt.id}
                  </span>
                </div>

                {appt.visit_reason && (
                  <p className="mt-1 line-clamp-1 text-[11px] text-slate-500">
                    {appt.visit_reason}
                  </p>
                )}

                <div className="mt-3 flex items-center justify-between gap-2 border-t border-slate-100 pt-2.5">
                  <div className="flex items-center gap-1.5">
                    <AppointmentStatus status={appt.status} />
                    {appt.urgency && appt.urgency !== "routine" && (
                      <StatusPill tone="amber">{appt.urgency}</StatusPill>
                    )}
                  </div>

                  {canCancel && !isConfirming && (
                    <button
                      type="button"
                      onClick={() => {
                        setCancelError(null);
                        setConfirmingId(appt.id);
                      }}
                      className="rounded-full px-2.5 py-1 text-[11px] font-semibold text-slate-500 transition hover:bg-[#FEF2F2] hover:text-[#DC2626]"
                    >
                      Cancel
                    </button>
                  )}

                  {canCancel && isConfirming && (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={isCancelling}
                        onClick={() => setConfirmingId(null)}
                        className="rounded-full bg-[#F4F5F9] px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-200/70"
                      >
                        Keep
                      </button>
                      <button
                        type="button"
                        disabled={isCancelling}
                        onClick={() => handleConfirmCancel(appt.id)}
                        className="rounded-full bg-[#EF4444] px-3 py-1 text-[11px] font-semibold text-white hover:bg-[#DC2626] disabled:opacity-50"
                      >
                        {isCancelling ? "..." : "Confirm"}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
      </div>
    </BentoCard>
  );
}
