import { useState } from "react";
import { formatDateTimeLabel } from "../api/constants";
import { StatusPill } from "./ui/Primitives";

const ACTION_TITLES = {
  book_appointment: "Approve Appointment Booking",
  reschedule_appointment: "Approve Appointment Reschedule",
  cancel_appointment: "Approve Appointment Cancellation",
  join_waitlist: "Approve Waitlist Request",
};

/**
 * HitlCard — Interactive Human-in-the-Loop approval card rendered inside the
 * AI Assistant chat whenever POST /chat returns status="awaiting_approval".
 */
export default function HitlCard({
  pendingAction,
  decisionState = "pending", // "pending" | "approved" | "rejected"
  busy = false,
  onDecision,
}) {
  const [userNote, setUserNote] = useState("");
  const [showNoteInput, setShowNoteInput] = useState(false);

  if (!pendingAction) return null;

  const actionType = pendingAction.action_type || "book_appointment";
  const title = ACTION_TITLES[actionType] || "Confirm Action";
  const isResolved = decisionState !== "pending";

  return (
    <div className="mt-3 overflow-hidden rounded-[22px] bg-[#16181D] p-4 text-white shadow-[0_12px_28px_-12px_rgba(22,24,29,0.5)]">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-white/10 text-amber-300">
            <svg
              className="h-3.5 w-3.5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M12 9v2m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
              />
            </svg>
          </span>
          <p className="text-xs font-semibold tracking-tight text-white">
            {title}
          </p>
        </div>

        {decisionState === "pending" && (
          <StatusPill tone="amber" dot>
            Awaiting Approval
          </StatusPill>
        )}
        {decisionState === "approved" && (
          <StatusPill tone="solidGreen">Approved</StatusPill>
        )}
        {decisionState === "rejected" && (
          <StatusPill tone="solidRed">Rejected</StatusPill>
        )}
      </div>

      {/* Action Metadata */}
      <div className="mt-3.5 space-y-2 rounded-2xl bg-white/[0.06] p-3.5 text-xs">
        {pendingAction.doctor_name && (
          <div className="flex items-center justify-between gap-3">
            <span className="text-white/50">Doctor</span>
            <span className="font-semibold text-white">
              {pendingAction.doctor_name}
            </span>
          </div>
        )}

        {pendingAction.specialty && (
          <div className="flex items-center justify-between gap-3">
            <span className="text-white/50">Specialty</span>
            <span className="text-white/90">{pendingAction.specialty}</span>
          </div>
        )}

        {pendingAction.start_at && (
          <div className="flex items-center justify-between gap-3">
            <span className="text-white/50">Time Slot</span>
            <span className="tabular-nums font-semibold text-emerald-400">
              {formatDateTimeLabel(pendingAction.start_at, pendingAction.end_at)}
            </span>
          </div>
        )}

        {pendingAction.existing_appointment_id && (
          <div className="flex items-center justify-between gap-3">
            <span className="text-white/50">Existing Ref</span>
            <span className="font-mono font-semibold text-white">
              #{pendingAction.existing_appointment_id}
            </span>
          </div>
        )}

        {pendingAction.desired_window && (
          <div className="flex items-center justify-between gap-3">
            <span className="text-white/50">Preferred Window</span>
            <span className="capitalize text-white/90">
              {pendingAction.desired_window}
            </span>
          </div>
        )}

        {pendingAction.urgency && (
          <div className="flex items-center justify-between gap-3">
            <span className="text-white/50">Urgency</span>
            <span className="capitalize text-white/90">
              {pendingAction.urgency}
            </span>
          </div>
        )}

        {pendingAction.visit_reason && (
          <div className="flex items-start justify-between gap-3 border-t border-white/10 pt-2">
            <span className="text-white/50 shrink-0">Reason</span>
            <span className="text-right text-white/85">
              {pendingAction.visit_reason}
            </span>
          </div>
        )}
      </div>

      {/* Interactive Controls when Pending */}
      {!isResolved && (
        <div className="mt-3.5 space-y-2.5">
          {showNoteInput ? (
            <input
              type="text"
              value={userNote}
              onChange={(e) => setUserNote(e.target.value)}
              disabled={busy}
              placeholder="Optional note (e.g., prefer later slot if rejecting)..."
              className="w-full rounded-full border border-white/15 bg-white/10 px-3.5 py-2 text-xs text-white placeholder:text-white/40 focus:border-[#1D63FF] focus:outline-none"
            />
          ) : (
            <button
              type="button"
              onClick={() => setShowNoteInput(true)}
              className="text-[11px] font-medium text-white/50 transition hover:text-white/80"
            >
              + Add an optional note
            </button>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => onDecision(true, userNote.trim() || null)}
              className="flex-1 rounded-full bg-[#1D63FF] px-4 py-2 text-xs font-semibold text-white shadow-[0_6px_18px_-6px_rgba(29,99,255,0.7)] transition hover:bg-[#1552DB] disabled:opacity-50"
            >
              {busy ? "Processing..." : "Approve & Confirm"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => onDecision(false, userNote.trim() || null)}
              className="rounded-full bg-white/10 px-4 py-2 text-xs font-semibold text-white/90 transition hover:bg-[#EF4444] hover:text-white disabled:opacity-50"
            >
              Reject
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
