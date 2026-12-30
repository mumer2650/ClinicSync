/**
 * Shared domain constants aligned with ClinicSync's backend schema.
 */

export const SEED_REFERENCE_DATE =
  import.meta.env?.VITE_SEED_REFERENCE_DATE || "2026-12-30";

export const SPECIALTIES = [
  "Cardiology",
  "Dermatology",
  "Pediatrics",
  "Orthopedics",
  "Neurology",
  "General Medicine",
];

export const URGENCY_LEVELS = [
  { value: "routine", label: "Routine" },
  { value: "soon", label: "Soon" },
  { value: "urgent", label: "Urgent" },
];

export function addDaysIso(isoDate, offset) {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + offset));
  return dt.toISOString().slice(0, 10);
}

export function formatShortDate(isoDate) {
  if (!isoDate) return "";
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

export function formatTimeRange(startAt, endAt) {
  if (!startAt) return "";
  const start = startAt.slice(11, 16);
  const end = endAt ? endAt.slice(11, 16) : "";
  return end ? `${start} – ${end}` : start;
}

export function formatDateTimeLabel(startAt, endAt) {
  if (!startAt) return "";
  const dateLabel = formatShortDate(startAt.slice(0, 10));
  return `${dateLabel} · ${formatTimeRange(startAt, endAt)}`;
}
