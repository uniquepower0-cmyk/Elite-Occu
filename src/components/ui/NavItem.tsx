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
      className={`flex items-center justify-between w-full px-2.5 py-2 min-h-[36px] rounded-md transition-colors text-[13px] font-medium relative cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary text-left ${
        active
          ? 'bg-emerald-50 dark:bg-[#10B981]/15 text-[#047857] dark:text-[#E7F0ED] font-semibold border border-emerald-200 dark:border-[#10B981]/35'
          : 'text-slate-700 dark:text-[#9FB3AC] hover:text-slate-900 dark:hover:text-[#E7F0ED] hover:bg-slate-100 dark:hover:bg-[#142924] border border-transparent'
      }`}
    >
      <div className="flex items-center gap-2.5 min-w-0">
        {React.cloneElement(icon, {
          className: `w-4 h-4 shrink-0 ${
            active
              ? 'text-[#047857] dark:text-[#10B981]'
              : 'text-slate-500 dark:text-[#9FB3AC]'
          }`,
        } as any)}
        <span className="leading-snug">{label}</span>
      </div>
      {badge && (
        <span
          className={`text-[13px] font-mono font-medium px-2 py-0.5 rounded-full shrink-0 ml-2 tabular-nums ${
            active
              ? 'bg-emerald-100 dark:bg-[#10B981]/20 text-[#047857] dark:text-[#E7F0ED]'
              : 'bg-slate-100 dark:bg-[#142924] text-slate-700 dark:text-[#9FB3AC]'
          }`}
        >
          {badge}
        </span>
      )}
    </button>
  );
});
