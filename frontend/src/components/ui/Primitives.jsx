/**
 * Shared ClinicSync Design System Primitives.
 * Used uniformly across Phase 2 (Clinic Portal), Phase 3 (AI Assistant),
 * and Phase 4 (Admin & Audit) for a cohesive bento-style product UI.
 */

const AVATAR_PALETTES = [
  "bg-[#EEF4FF] text-[#1D63FF]",
  "bg-[#ECFDF3] text-[#15803D]",
  "bg-[#F4EEFF] text-[#6D28D9]",
  "bg-[#FFF4ED] text-[#C2410C]",
  "bg-[#ECFEFF] text-[#0E7490]",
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
 * Clean bento surface card shared across every view.
 */
export function BentoCard({
  children,
  className = "",
  dark = false,
  padding = "p-6",
}) {
  return (
    <section
      className={`rounded-[24px] transition-shadow ${
        dark
          ? "bg-[#16181D] text-white shadow-[0_12px_32px_-12px_rgba(22,24,29,0.45)]"
          : "bg-white text-[#16181D] border border-slate-200/70 shadow-[0_2px_16px_-4px_rgba(15,23,42,0.05)]"
      } ${padding} ${className}`}
    >
      {children}
    </section>
  );
}

/**
 * Circular icon badge for BentoCard headers (Moneed / Neutrade signature).
 */
export function IconBadge({ children, tone = "neutral" }) {
  const tones = {
    neutral: "bg-[#F4F5F9] text-[#16181D]",
    blue: "bg-[#EEF4FF] text-[#1D63FF]",
    green: "bg-[#ECFDF3] text-[#16A34A]",
    violet: "bg-[#F4EEFF] text-[#7C3AED]",
    red: "bg-[#FEF2F2] text-[#DC2626]",
    dark: "bg-white/10 text-white",
  };
  return (
    <span
      className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${
        tones[tone] || tones.neutral
      }`}
    >
      {children}
    </span>
  );
}

/**
 * Unified semantic status pill.
 */
export function StatusPill({ children, tone = "neutral", dot = false }) {
  const tones = {
    green: "bg-[#ECFDF3] text-[#15803D]",
    solidGreen: "bg-[#16A34A] text-white",
    blue: "bg-[#EEF4FF] text-[#1D63FF]",
    violet: "bg-[#F4EEFF] text-[#6D28D9]",
    amber: "bg-[#FFF7ED] text-[#C2410C]",
    red: "bg-[#FEF2F2] text-[#DC2626]",
    solidRed: "bg-[#EF4444] text-white",
    neutral: "bg-[#F4F5F9] text-slate-600",
    darkGlass: "bg-white/12 text-white/90",
  };
  const dotColors = {
    green: "bg-[#16A34A]",
    blue: "bg-[#1D63FF]",
    violet: "bg-[#7C3AED]",
    amber: "bg-[#EA580C]",
    red: "bg-[#DC2626]",
    neutral: "bg-slate-400",
    darkGlass: "bg-emerald-400",
  };
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold leading-none ${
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
        className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ${
          isAgent
            ? "bg-[#7C3AED]/25 text-violet-200"
            : "bg-[#1D63FF]/25 text-blue-200"
        }`}
      >
        <span
          className={`h-1.5 w-1.5 rounded-full ${
            isAgent ? "bg-violet-400" : "bg-blue-400"
          }`}
        />
        {isAgent ? "AI Assistant" : "Manual"}
      </span>
    );
  }
  return (
    <StatusPill tone={isAgent ? "violet" : "blue"} dot>
      {isAgent ? "AI Assistant" : "Manual"}
    </StatusPill>
  );
}
