/**
 * Shared ClinicSync Design System Primitives.
 * Calm, high-trust clinical AI palette: Crisp Slate, Clinical Teal, and Muted Indigo.
 */

const AVATAR_PALETTES = [
  "bg-teal-50 text-teal-700 border border-teal-200/70",
  "bg-indigo-50 text-indigo-700 border border-indigo-200/70",
  "bg-emerald-50 text-emerald-700 border border-emerald-200/70",
  "bg-sky-50 text-sky-700 border border-sky-200/70",
  "bg-amber-50 text-amber-700 border border-amber-200/70",
];

export function getInitials(name = "") {
  const cleaned = name.replace(/^Dr\.\s*/i, "").trim();
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function Avatar({ name, seed = "", size = "md" }) {
  const key = seed || name || "cs";
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) {
    hash = (hash * 31 + key.charCodeAt(i)) % AVATAR_PALETTES.length;
  }
  const palette = AVATAR_PALETTES[Math.abs(hash) % AVATAR_PALETTES.length];
  const sizes = {
    sm: "h-8 w-8 text-[11px]",
    md: "h-10 w-10 text-xs",
    lg: "h-11 w-11 text-sm",
  };
  return (
    <div
      className={`inline-flex shrink-0 items-center justify-center rounded-full font-semibold tracking-tight ${palette} ${
        sizes[size] || sizes.md
      }`}
    >
      {getInitials(name)}
    </div>
  );
}

/**
 * Clean surface card shared across every view.
 */
export function BentoCard({
  children,
  className = "",
  dark = false,
  padding = "p-6",
}) {
  return (
    <section
      className={`rounded-xl transition-shadow ${
        dark
          ? "bg-[#0F292E] text-white border border-teal-900/40 shadow-sm"
          : "bg-white text-slate-900 border border-slate-200/80 shadow-sm"
      } ${padding} ${className}`}
    >
      {children}
    </section>
  );
}

/**
 * Icon badge for BentoCard headers.
 */
export function IconBadge({ children, tone = "neutral" }) {
  const tones = {
    neutral: "bg-slate-100 text-slate-700 border border-slate-200/70",
    blue: "bg-teal-50 text-teal-700 border border-teal-200/70",
    teal: "bg-teal-50 text-teal-700 border border-teal-200/70",
    green: "bg-emerald-50 text-emerald-700 border border-emerald-200/70",
    violet: "bg-indigo-50 text-indigo-600 border border-indigo-200/70",
    indigo: "bg-indigo-50 text-indigo-600 border border-indigo-200/70",
    red: "bg-rose-50 text-rose-700 border border-rose-200/70",
    dark: "bg-white/10 text-white border border-white/15",
  };
  return (
    <span
      className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
        tones[tone] || tones.neutral
      }`}
    >
      {children}
    </span>
  );
}

/**
 * Unified soft-tinted semantic status pill (no harsh neon solid fills).
 */
export function StatusPill({ children, tone = "neutral", dot = false }) {
  const tones = {
    green: "bg-emerald-50 text-emerald-700 border border-emerald-200",
    solidGreen: "bg-emerald-50 text-emerald-700 border border-emerald-200",
    blue: "bg-teal-50 text-teal-700 border border-teal-200",
    teal: "bg-teal-50 text-teal-700 border border-teal-200",
    violet: "bg-indigo-50 text-indigo-700 border border-indigo-200",
    indigo: "bg-indigo-50 text-indigo-700 border border-indigo-200",
    amber: "bg-amber-50 text-amber-700 border border-amber-200",
    red: "bg-rose-50 text-rose-700 border border-rose-200",
    solidRed: "bg-rose-50 text-rose-700 border border-rose-200",
    neutral: "bg-slate-100 text-slate-600 border border-slate-200/80",
    darkGlass: "bg-white/10 text-teal-50 border border-white/15",
  };
  const dotColors = {
    green: "bg-emerald-500",
    solidGreen: "bg-emerald-500",
    blue: "bg-teal-600",
    teal: "bg-teal-600",
    violet: "bg-indigo-500",
    indigo: "bg-indigo-500",
    amber: "bg-amber-500",
    red: "bg-rose-500",
    solidRed: "bg-rose-500",
    neutral: "bg-slate-400",
    darkGlass: "bg-emerald-400",
  };
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium leading-none ${
        tones[tone] || tones.neutral
      }`}
    >
      {dot && (
        <span
          className={`h-1.5 w-1.5 rounded-full ${dotColors[tone] || dotColors.neutral}`}
        />
      )}
      {children}
    </span>
  );
}

/**
 * Clean origin pill visually distinguishing manual vs AI-agent SQLite rows.
 */
export function OriginPill({ createdBy, dark = false }) {
  const isAgent = createdBy === "agent";
  if (dark) {
    return (
      <span
        className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium border ${
          isAgent
            ? "bg-indigo-500/20 text-indigo-100 border-indigo-400/30"
            : "bg-teal-500/20 text-teal-100 border-teal-400/30"
        }`}
      >
        <span
          className={`h-1.5 w-1.5 rounded-full ${
            isAgent ? "bg-indigo-300" : "bg-teal-300"
          }`}
        />
        {isAgent ? "AI Assistant" : "Manual"}
      </span>
    );
  }
  return (
    <StatusPill tone={isAgent ? "indigo" : "teal"} dot>
      {isAgent ? "AI Assistant" : "Manual"}
    </StatusPill>
  );
}
