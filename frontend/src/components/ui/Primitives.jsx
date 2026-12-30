/**
 * Shared ClinicSync Design System Primitives.
 * Clean, understated clinical UI — plain text statuses, minimal borders, no badge clutter.
 */

export function getInitials(name = "") {
  const cleaned = name.replace(/^Dr\.\s*/i, "").trim();
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function Avatar({ name, size = "md" }) {
  const sizes = {
    sm: "h-7 w-7 text-[11px]",
    md: "h-9 w-9 text-xs",
    lg: "h-10 w-10 text-sm",
  };
  return (
    <div
      className={`inline-flex shrink-0 items-center justify-center rounded-full bg-slate-100 font-semibold text-slate-600 ${
        sizes[size] || sizes.md
      }`}
    >
      {getInitials(name)}
    </div>
  );
}

/**
 * Clean white surface card (or Medical Blue summary card when dark=true).
 */
export function BentoCard({
  children,
  className = "",
  dark = false,
  padding = "p-5",
}) {
  return (
    <section
      className={`rounded-xl ${
        dark
          ? "bg-[#2E7CF6] text-white"
          : "bg-white text-slate-900 border border-slate-200/80"
      } ${padding} ${className}`}
    >
      {children}
    </section>
  );
}

/**
 * Kept as a passthrough so callers stay intact without decorative circular icon boxes.
 */
export function IconBadge() {
  return null;
}

/**
 * Plain inline status text — no rounded pill boxes.
 */
export function StatusPill({ children, tone = "neutral" }) {
  const tones = {
    green: "text-emerald-700",
    solidGreen: "text-emerald-700",
    blue: "text-[#2E7CF6]",
    teal: "text-[#2E7CF6]",
    violet: "text-indigo-600",
    indigo: "text-indigo-600",
    amber: "text-amber-700",
    red: "text-rose-600",
    solidRed: "text-rose-600",
    neutral: "text-slate-500",
    darkGlass: "text-blue-100",
  };
  return (
    <span className={`inline-flex items-center text-xs font-medium ${tones[tone] || tones.neutral}`}>
      {children}
    </span>
  );
}

/**
 * Simple text label distinguishing manual vs AI-agent bookings.
 */
export function OriginPill({ createdBy, dark = false }) {
  const isAgent = createdBy === "agent";
  if (dark) {
    return (
      <span className="text-xs font-medium text-blue-100">
        {isAgent ? "Booked via AI" : "Booked manually"}
      </span>
    );
  }
  return (
    <span className={`text-[11px] font-medium ${isAgent ? "text-indigo-600" : "text-slate-500"}`}>
      {isAgent ? "AI Assistant" : "Manual"}
    </span>
  );
}
