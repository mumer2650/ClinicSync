import { useEffect, useState } from "react";
import apiClient, { ApiClientError } from "../api/client";
import { URGENCY_LEVELS, formatDateTimeLabel } from "../api/constants";
import { Avatar, StatusPill } from "./ui/Primitives";

/**
 * BookingModal — Clean manual appointment confirmation dialog backed by
 * POST /api/appointments with full 409 SLOT_CONFLICT alternative recovery.
 */
export default function BookingModal({
  selection,
  patient,
  onClose,
  onBooked,
}) {
  const [target, setTarget] = useState(null);
  const [urgency, setUrgency] = useState("routine");
  const [visitReason, setVisitReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState(null);
  const [conflictInfo, setConflictInfo] = useState(null);

  useEffect(() => {
    if (!selection) {
      setTarget(null);
      return;
    }
    setTarget({
      doctor_id: selection.doctor.id,
      doctor_name: selection.doctor.name,
      specialty: selection.doctor.specialty,
      branch: selection.doctor.branch,
      consultation_fee: selection.doctor.consultation_fee,
      shift_id: selection.shift.shift_id,
      start_at: selection.slot.start_at,
      end_at: selection.slot.end_at,
    });
    setUrgency("routine");
    setVisitReason("");
    setErrorMsg(null);
    setConflictInfo(null);
  }, [selection]);

  useEffect(() => {
    if (!selection) return;
    const onKeyDown = (e) => {
      if (e.key === "Escape" && !submitting) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selection, submitting, onClose]);

  if (!selection || !target || !patient) return null;

  const submitBooking = async (overrideTarget = null) => {
    const active = overrideTarget || target;
    setSubmitting(true);
    setErrorMsg(null);
    setConflictInfo(null);

    try {
      const created = await apiClient.createAppointment({
        patient_id: patient.id,
        doctor_id: active.doctor_id,
        shift_id: active.shift_id,
        start_at: active.start_at,
        end_at: active.end_at,
        urgency,
        visit_reason: visitReason.trim() || null,
      });
      onBooked(created);
    } catch (err) {
      if (err instanceof ApiClientError && err.code === "SLOT_CONFLICT") {
        setConflictInfo({
          message: err.message,
          alternatives: err.details?.suggested_alternatives || [],
        });
      } else {
        setErrorMsg(err?.message || "Unable to confirm appointment.");
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleSelectAlternative = (alt) => {
    const next = {
      ...target,
      doctor_id: alt.doctor_id || target.doctor_id,
      doctor_name: alt.doctor_name || target.doctor_name,
      shift_id: alt.shift_id,
      start_at: alt.start_at,
      end_at: alt.end_at,
    };
    setTarget(next);
    submitBooking(next);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#16181D]/45 p-4 backdrop-blur-[3px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="booking-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div className="w-full max-w-md overflow-hidden rounded-[28px] bg-white shadow-[0_24px_60px_-16px_rgba(15,23,42,0.3)]">
        {/* Top Modal Bar */}
        <div className="flex items-center justify-between px-6 pt-5 pb-3">
          <div>
            <h3
              id="booking-modal-title"
              className="text-base font-bold tracking-tight text-[#16181D]"
            >
              Confirm Appointment
            </h3>
            <p className="text-xs text-slate-400">
              Booking for {patient.name}
            </p>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Close booking modal"
            className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-[#F4F5F9] text-slate-500 transition hover:bg-slate-200/70 hover:text-[#16181D]"
          >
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
                d="M6 18L18 6M6 6l12 12"
              />
            </svg>
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            submitBooking();
          }}
          className="space-y-4 px-6 pb-6 pt-2"
        >
          {/* Sleek Dark Focus Summary Card */}
          <div className="rounded-[22px] bg-[#16181D] p-4 text-white">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <Avatar
                  name={target.doctor_name}
                  seed={target.doctor_id}
                  size="md"
                />
                <div>
                  <p className="text-sm font-semibold">{target.doctor_name}</p>
                  <p className="text-xs text-white/60">
                    {target.specialty} · {target.branch}
                  </p>
                </div>
              </div>
              <StatusPill tone="darkGlass">Manual</StatusPill>
            </div>

            <div className="mt-4 flex items-center justify-between border-t border-white/10 pt-3 text-xs">
              <div>
                <p className="text-[11px] text-white/50">Selected Window</p>
                <p className="tabular-nums mt-0.5 font-semibold text-white">
                  {formatDateTimeLabel(target.start_at, target.end_at)}
                </p>
              </div>
              <div className="text-right">
                <p className="text-[11px] text-white/50">Consultation Fee</p>
                <p className="tabular-nums mt-0.5 font-semibold text-emerald-400">
                  PKR {Number(target.consultation_fee).toLocaleString()}
                </p>
              </div>
            </div>
          </div>

          {/* Urgency Pill Selector */}
          <div>
            <label className="block text-xs font-semibold text-[#16181D]">
              Urgency
            </label>
            <div className="mt-1.5 grid grid-cols-3 gap-1.5 rounded-full bg-[#F4F5F9] p-1">
              {URGENCY_LEVELS.map((opt) => {
                const active = urgency === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setUrgency(opt.value)}
                    className={`rounded-full py-1.5 text-xs font-semibold transition ${
                      active
                        ? "bg-[#16181D] text-white shadow-2xs"
                        : "text-slate-500 hover:text-[#16181D]"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Visit Reason */}
          <div>
            <label
              htmlFor="booking-visit-reason"
              className="block text-xs font-semibold text-[#16181D]"
            >
              Reason for Visit{" "}
              <span className="font-normal text-slate-400">(optional)</span>
            </label>
            <textarea
              id="booking-visit-reason"
              rows={2}
              value={visitReason}
              onChange={(e) => setVisitReason(e.target.value)}
              placeholder="Briefly describe your visit (e.g., Routine follow-up, ECG review)"
              className="mt-1.5 w-full resize-none rounded-2xl border border-slate-200/80 bg-[#FAFBFD] px-3.5 py-2.5 text-xs text-[#16181D] placeholder:text-slate-400 focus:border-[#1D63FF] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1D63FF]/15"
            />
          </div>

          {/* 409 SLOT_CONFLICT Recovery Panel */}
          {conflictInfo && (
            <div className="rounded-2xl border border-amber-200 bg-[#FFF7ED] p-3.5 text-xs space-y-2.5">
              <div>
                <p className="font-semibold text-amber-900">
                  This slot was just taken
                </p>
                <p className="mt-0.5 text-amber-800/90">
                  {conflictInfo.message}
                </p>
              </div>
              {conflictInfo.alternatives.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-amber-900/70">
                    Nearest Open Slots
                  </p>
                  {conflictInfo.alternatives.map((alt) => (
                    <button
                      key={`${alt.shift_id}-${alt.start_at}`}
                      type="button"
                      disabled={submitting}
                      onClick={() => handleSelectAlternative(alt)}
                      className="flex w-full items-center justify-between rounded-xl bg-white px-3 py-2 text-left shadow-2xs transition hover:ring-1 hover:ring-[#1D63FF]"
                    >
                      <div>
                        <p className="font-semibold text-[#16181D]">
                          {alt.doctor_name || target.doctor_name}
                        </p>
                        <p className="tabular-nums text-[11px] text-slate-500">
                          {formatDateTimeLabel(alt.start_at, alt.end_at)}
                        </p>
                      </div>
                      <span className="rounded-full bg-[#EEF4FF] px-2.5 py-1 text-[11px] font-semibold text-[#1D63FF]">
                        Book
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Error Notice */}
          {errorMsg && (
            <div className="rounded-2xl bg-[#FEF2F2] px-3.5 py-2.5 text-xs font-medium text-[#DC2626]">
              {errorMsg}
            </div>
          )}

          {/* Action Buttons */}
          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="rounded-full bg-[#F4F5F9] px-5 py-2.5 text-xs font-semibold text-slate-600 transition hover:bg-slate-200/70 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-full bg-[#1D63FF] px-5 py-2.5 text-xs font-semibold text-white shadow-[0_6px_18px_-6px_rgba(29,99,255,0.65)] transition hover:bg-[#1552DB] disabled:opacity-50"
            >
              {submitting ? "Confirming..." : "Confirm Appointment"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
