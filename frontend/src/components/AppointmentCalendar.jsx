import { useMemo } from "react";
import { SEED_REFERENCE_DATE, formatShortDate } from "../api/constants";
import { BentoCard } from "./ui/Primitives";

const WEEKDAYS = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"];

/**
 * Interactive month calendar inspired by the Medicore dashboard right sidebar.
 * Highlights the selected date in Medical Blue, today in soft rose, and
 * patient appointment dates with a subtle blue indicator dot.
 */
export default function AppointmentCalendar({
  selectedDate,
  appointments = [],
  onSelectDate,
}) {
  const activeIso = selectedDate || SEED_REFERENCE_DATE;
  const [year, month] = activeIso.split("-").map(Number);

  const monthLabel = useMemo(() => {
    const dt = new Date(Date.UTC(year, month - 1, 1));
    return dt.toLocaleDateString("en-US", {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    });
  }, [year, month]);

  const bookedDays = useMemo(() => {
    const set = new Set();
    for (const appt of appointments) {
      if (
        (appt.status === "confirmed" || appt.status === "pending_confirmation") &&
        appt.start_at
      ) {
        set.add(appt.start_at.slice(0, 10));
      }
    }
    return set;
  }, [appointments]);

  const cells = useMemo(() => {
    const firstDay = new Date(Date.UTC(year, month - 1, 1));
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    // Convert JS Sunday=0..Saturday=6 into Monday=0..Sunday=6
    const startOffset = (firstDay.getUTCDay() + 6) % 7;
    const items = [];
    for (let i = 0; i < startOffset; i += 1) {
      items.push(null);
    }
    for (let day = 1; day <= daysInMonth; day += 1) {
      const iso = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      items.push({ day, iso });
    }
    return items;
  }, [year, month]);

  const upcomingCount = useMemo(
    () =>
      appointments.filter(
        (a) => a.status === "confirmed" || a.status === "pending_confirmation"
      ).length,
    [appointments]
  );

  return (
    <BentoCard padding="p-5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-base font-bold tracking-tight text-slate-900">
          Appointments{" "}
          <span className="tabular-nums font-semibold text-slate-400">
            ({upcomingCount})
          </span>
        </h3>
        <span className="tabular-nums text-[13px] font-semibold text-slate-500">
          {formatShortDate(activeIso)} {year}
        </span>
      </div>

      <p className="mt-1 text-xs font-semibold text-slate-500">{monthLabel}</p>

      <div className="mt-4 grid grid-cols-7 gap-y-2 text-center">
        {WEEKDAYS.map((wd) => (
          <span
            key={wd}
            className="text-[11px] font-bold tracking-wide text-slate-400"
          >
            {wd}
          </span>
        ))}

        {cells.map((cell, idx) => {
          if (!cell) {
            return <span key={`empty-${idx}`} />;
          }
          const isSelected = cell.iso === activeIso;
          const isToday = cell.iso === SEED_REFERENCE_DATE;
          const hasBooking = bookedDays.has(cell.iso);

          return (
            <button
              key={cell.iso}
              type="button"
              onClick={() => onSelectDate(cell.iso)}
              className="group relative mx-auto flex h-9 w-9 items-center justify-center rounded-full text-[13px] transition focus:outline-none"
              title={hasBooking ? `${cell.iso} (booked visit)` : cell.iso}
            >
              <span
                className={`tabular-nums flex h-9 w-9 items-center justify-center rounded-full transition ${
                  isSelected
                    ? "bg-[#2563EB] font-bold text-white shadow-[0_6px_14px_-4px_rgba(37,99,235,0.55)]"
                    : isToday
                      ? "bg-rose-50 font-bold text-rose-500 ring-1 ring-rose-200"
                      : hasBooking
                        ? "bg-blue-50 font-bold text-[#2563EB] hover:bg-blue-100"
                        : "font-semibold text-slate-700 hover:bg-slate-100"
                }`}
              >
                {cell.day}
              </span>
              {hasBooking && !isSelected && (
                <span className="absolute -bottom-0.5 h-1.5 w-1.5 rounded-full bg-[#2563EB]" />
              )}
            </button>
          );
        })}
      </div>
    </BentoCard>
  );
}
