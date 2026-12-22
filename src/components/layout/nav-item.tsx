"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

interface NavItemProps {
  label: string;
  icon: string;
  href: string;
  color?: string;
  /**
   * Optional numeric badge rendered to the right of the label.
   * Only shown when defined and > 0. Used to surface counts that
   * need attention (e.g. broken-link files).
   */
  badge?: number;
  /**
   * Text for the badge's title/aria-label (default "broken").
   * E.g. "errors" → title="5 errors".
   */
  badgeTitle?: string;
}

const accentColors: Record<string, string> = {
  amber: "hover:bg-amber-500/10",
  cyan: "hover:bg-cyan-500/10",
  teal: "hover:bg-teal-500/10",
  green: "hover:bg-green-500/10",
  primary: "hover:bg-primary/10",
  violet: "hover:bg-violet-500/10",
  rose: "hover:bg-rose-500/10",
  lime: "hover:bg-lime-500/10",
};

const iconColors: Record<string, string> = {
  amber: "text-amber-500",
  cyan: "text-cyan-500",
  teal: "text-teal-500",
  green: "text-green-500",
  primary: "text-primary",
  violet: "text-violet-500",
  rose: "text-rose-500",
  lime: "text-lime-500",
};

export function NavItem({ label, icon, href, color = "primary", badge, badgeTitle = "broken" }: NavItemProps) {
  const pathname = usePathname();
  const isActive = pathname === href;
  const showBadge = typeof badge === "number" && badge > 0;

  return (
    <Link
      href={href}
      aria-label={label}
      aria-current={isActive ? "page" : undefined}
      className={`
        flex min-h-11 items-center gap-3 px-4 py-2 text-sm font-medium transition-colors mx-2 rounded-[var(--radius-button)] border-l-2
        ${isActive ? "border-primary bg-primary/10 text-on-surface shadow-sm" : "border-transparent text-on-surface-variant hover:bg-surface-container/60 hover:text-on-surface"}
        ${accentColors[color] ?? accentColors.primary}
      `}
    >
      <span aria-hidden="true" className={`material-symbols-outlined text-xl ${iconColors[color] ?? iconColors.primary}`}>{icon}</span>
      <span>{label}</span>
      {showBadge && (
        <span
          className="ml-auto inline-flex items-center justify-center min-w-[20px] h-[18px] px-1.5 text-[10px] font-mono font-semibold rounded-[var(--radius-pill)]"
          style={{
            background: "var(--color-badge-error-bg)",
            color: "var(--color-badge-error-fg)",
            border: "1px solid var(--color-badge-error-border)",
          }}
          title={`${badge} ${badgeTitle}`}
        >
          {badge > 99 ? "99+" : badge}
        </span>
      )}
    </Link>
  );
}
