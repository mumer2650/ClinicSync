import { useMemo, useState } from "react";
import {
  SEED_REFERENCE_DATE,
  SPECIALTIES,
  addDaysIso,
  formatShortDate,
} from "../api/constants";
import { Avatar, BentoCard, IconBadge, StatusPill } from "./ui/Primitives";

function formatSlotStart(isoString) {
  return isoString ? isoString.slice(11, 16) : "";
}

function ShiftBadge({ status }) {
  if (status === "active") {
    return (
      <StatusPill tone="green" dot>
        Active
      </StatusPill>
    );
  }
  if (status === "delayed") {
    return (
      <StatusPill tone="amber" dot>
        Delayed
      </StatusPill>
    );
  }
  return (
    <StatusPill tone="red" dot>
      Cancelled
    </StatusPill>
  );
}

/**
 * DoctorList — Production outpatient directory with specialty, date, and search
 * filters plus interactive 30-minute availability pills backed by GET /api/doctors.
 */
export default function DoctorList({
  doctors,
  loading,
  selectedSpecialty,
  selectedDate,
  onSpecialtyChange,
  onDateChange,
  onSelectSlot,
  onRefresh,
}) {
  const [searchQuery, setSearchQuery] = useState("");
  const [onlyAvailable, setOnlyAvailable] = useState(false);

  const quickDates = useMemo(
    () => [
      { label: `Today · ${formatShortDate(SEED_REFERENCE_DATE)}`, value: SEED_REFERENCE_DATE },
      { label: formatShortDate(addDaysIso(SEED_REFERENCE_DATE, 1)), value: addDaysIso(SEED_REFERENCE_DATE, 1) },
      { label: formatShortDate(addDaysIso(SEED_REFERENCE_DATE, 2)), value: addDaysIso(SEED_REFERENCE_DATE, 2) },
    ],
    []
  );

  const filteredDoctors = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return doctors.filter((doc) => {
      const matchesQuery =
        !q ||
        doc.name.toLowerCase().includes(q) ||
        doc.specialty.toLowerCase().includes(q) ||
        (doc.branch || "").toLowerCase().includes(q) ||
        (doc.department || "").toLowerCase().includes(q);
      if (!matchesQuery) return false;
      if (!onlyAvailable) return true;
      return (doc.shifts || []).some(
        (sh) =>
          sh.status === "active" &&
          (sh.slots || []).some((sl) => sl.available)
      );
    });
  }, [doctors, searchQuery, onlyAvailable]);

  return (
    <BentoCard padding="p-6">
      {/* Card Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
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
          <div>
            <h2 className="text-[15px] font-semibold tracking-tight text-[#16181D]">
              Doctors &amp; Availability
            </h2>
            <p className="text-xs text-slate-400">
              Click an open 30-minute time pill to book directly
            </p>
          </div>
        </div>

        {/* Right Header Controls */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <svg
              className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M21 21l-4.35-4.35M10.5 18a7.5 7.5 0 100-15 7.5 7.5 0 000 15z"
              />
            </svg>
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search doctor or branch"
              className="w-44 rounded-full border border-slate-200/80 bg-[#F4F5F9] py-1.5 pl-8 pr-3 text-xs text-[#16181D] placeholder:text-slate-400 transition focus:w-52 focus:border-[#1D63FF] focus:bg-white focus:outline-none"
            />
          </div>

          <select
            aria-label="Filter by Specialty"
            value={selectedSpecialty}
            onChange={(e) => onSpecialtyChange(e.target.value)}
            className="rounded-full border border-slate-200/80 bg-white px-3.5 py-1.5 text-xs font-medium text-[#16181D] transition hover:border-slate-300 focus:border-[#1D63FF] focus:outline-none"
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
            aria-label="Select Date"
            value={selectedDate}
            onChange={(e) => onDateChange(e.target.value)}
            className="rounded-full border border-slate-200/80 bg-white px-3 py-1.5 text-xs font-medium text-[#16181D] transition hover:border-slate-300 focus:border-[#1D63FF] focus:outline-none"
          />

          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            title="Refresh availability"
            className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-slate-200/80 bg-white text-slate-500 transition hover:border-slate-300 hover:text-[#16181D] disabled:opacity-50"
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
        </div>
      </div>

      {/* Sub-bar: Quick Dates + Available Only Pill */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-4">
        <div className="inline-flex flex-wrap items-center gap-1 rounded-full bg-[#F4F5F9] p-1">
          {quickDates.map((d) => {
            const active = selectedDate === d.value;
            return (
              <button
                key={d.value}
                type="button"
                onClick={() => onDateChange(d.value)}
                className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                  active
                    ? "bg-[#16181D] text-white shadow-2xs"
                    : "text-slate-500 hover:text-[#16181D]"
                }`}
              >
                {d.label}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => setOnlyAvailable((prev) => !prev)}
          className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition ${
            onlyAvailable
              ? "bg-[#EEF4FF] text-[#1D63FF]"
              : "bg-[#F4F5F9] text-slate-600 hover:text-[#16181D]"
          }`}
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              onlyAvailable ? "bg-[#1D63FF]" : "bg-slate-400"
            }`}
          />
          Open slots only
        </button>
      </div>

      {/* Doctors List */}
      <div className="mt-4 space-y-3">
        {loading && (
          <div className="space-y-3">
            {[1, 2, 3].map((n) => (
              <div
                key={n}
                className="animate-pulse rounded-[20px] border border-slate-100 bg-[#FAFBFD] p-4"
              >
                <div className="flex items-center gap-3">
                  <div className="h-10 w-10 rounded-full bg-slate-200/80" />
                  <div className="space-y-2">
                    <div className="h-3.5 w-36 rounded-full bg-slate-200/80" />
                    <div className="h-2.5 w-48 rounded-full bg-slate-100" />
                  </div>
                </div>
                <div className="mt-4 flex gap-2">
                  {[1, 2, 3, 4, 5].map((s) => (
                    <div key={s} className="h-7 w-16 rounded-full bg-slate-200/60" />
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        {!loading && filteredDoctors.length === 0 && (
          <div className="rounded-[20px] bg-[#FAFBFD] px-6 py-12 text-center">
            <p className="text-sm font-semibold text-[#16181D]">
              No doctors match your current filter
            </p>
            <p className="mt-1 text-xs text-slate-400">
              Try clearing the search query or selecting a different date or specialty.
            </p>
            {(selectedSpecialty || searchQuery || onlyAvailable) && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery("");
                  setOnlyAvailable(false);
                  if (selectedSpecialty) onSpecialtyChange("");
                }}
                className="mt-4 rounded-full bg-[#16181D] px-4 py-1.5 text-xs font-medium text-white transition hover:bg-slate-800"
              >
                Reset Filters
              </button>
            )}
          </div>
        )}

        {!loading &&
          filteredDoctors.map((doctor) => {
            const shifts = doctor.shifts || [];
            const openCount = shifts.reduce(
              (acc, sh) =>
                acc + (sh.slots || []).filter((sl) => sl.available).length,
              0
            );

            return (
              <article
                key={doctor.id}
                className="rounded-[20px] border border-slate-100 bg-[#FAFBFD] p-4 transition hover:border-slate-200/90 hover:bg-white hover:shadow-[0_4px_16px_-6px_rgba(15,23,42,0.06)]"
              >
                {/* Doctor Header Row */}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <Avatar name={doctor.name} seed={doctor.id} size="md" />
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-semibold text-[#16181D]">
                          {doctor.name}
                        </h3>
                        <StatusPill tone="blue">{doctor.specialty}</StatusPill>
                      </div>
                      <p className="mt-0.5 text-xs text-slate-400">
                        {doctor.department} · {doctor.branch}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-4">
                    <div className="text-right">
                      <p className="tabular-nums text-sm font-bold text-[#16181D]">
                        PKR {Number(doctor.consultation_fee).toLocaleString()}
                      </p>
                      <p className="text-[11px] font-medium text-slate-400">
                        {openCount > 0 ? (
                          <span className="text-[#16A34A]">
                            {openCount} slot{openCount === 1 ? "" : "s"} open
                          </span>
                        ) : (
                          "Fully booked"
                        )}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Shifts & Tactile Time Pills */}
                {shifts.length === 0 ? (
                  <p className="mt-3 rounded-2xl bg-white/80 px-3.5 py-2 text-xs text-slate-400">
                    No shifts scheduled for {formatShortDate(selectedDate)}.
                  </p>
                ) : (
                  <div className="mt-3.5 space-y-2.5">
                    {shifts.map((shift) => (
                      <div
                        key={shift.shift_id}
                        className="rounded-2xl border border-slate-100/90 bg-white p-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="tabular-nums text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                            Shift · {shift.start_time} – {shift.end_time}
                          </span>
                          <ShiftBadge status={shift.status} />
                        </div>

                        {shift.status !== "active" ? (
                          <p className="mt-2 text-xs text-slate-400">
                            Bookings unavailable while this shift is{" "}
                            <span className="font-medium text-slate-600">
                              {shift.status}
                            </span>
                            .
                          </p>
                        ) : (
                          <div className="mt-2.5 flex flex-wrap gap-1.5">
                            {(shift.slots || []).map((slot) => {
                              const label = formatSlotStart(slot.start_at);
                              if (!slot.available) {
                                return (
                                  <span
                                    key={slot.start_at}
                                    title={`Booked (Ref #${slot.appointment_id})`}
                                    className="tabular-nums inline-flex items-center rounded-full bg-[#F4F5F9] px-3 py-1.5 text-xs font-medium text-slate-400 line-through select-none"
                                  >
                                    {label}
                                  </span>
                                );
                              }
                              return (
                                <button
                                  key={slot.start_at}
                                  type="button"
                                  onClick={() =>
                                    onSelectSlot({ doctor, shift, slot })
                                  }
                                  className="tabular-nums inline-flex items-center rounded-full border border-slate-200/90 bg-white px-3.5 py-1.5 text-xs font-semibold text-[#16181D] transition hover:border-[#1D63FF] hover:bg-[#1D63FF] hover:text-white focus:outline-none focus:ring-2 focus:ring-[#1D63FF]/30"
                                >
                                  {label}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </article>
            );
          })}
      </div>
    </BentoCard>
  );
}
