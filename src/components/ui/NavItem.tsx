import React from 'react';

export interface NavItemProps {
  active: boolean;
  onClick: () => void;
  icon: React.ReactElement;
  label: string;
  highlighted?: boolean;
  badge?: string;
}

export const NavItem = React.memo(function NavItem({
  active,
  onClick,
  icon,
  label,
  badge,
}: NavItemProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex items-center justify-between w-full px-3 py-2 min-h-[36px] rounded-lg transition-colors text-[14px] relative cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary text-left border ${
        active
          ? 'surface-active text-[var(--text-primary)] font-medium'
          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-black/[0.03] dark:hover:bg-white/[0.03] border-transparent font-normal'
      }`}
    >
      <div className="flex items-center gap-2.5 min-w-0">
        {React.cloneElement(icon, {
          strokeWidth: 1.5,
          className: `w-4 h-4 shrink-0 ${
            active
              ? 'text-[var(--accent-text)]'
              : 'text-[var(--text-muted)]'
          }`,
        } as any)}
        <span className="leading-snug truncate">{label}</span>
      </div>
      {badge && (
        <span className="text-[12px] font-mono font-normal shrink-0 ml-2 tabular-nums text-[var(--text-muted)]">
          {badge}
        </span>
      )}
    </button>
  );
});
