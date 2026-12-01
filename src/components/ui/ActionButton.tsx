import React from 'react';

export interface ActionButtonProps {
  icon: React.ReactElement;
  label: string;
  onClick: () => void;
  loading?: boolean;
}

export const ActionButton = React.memo(function ActionButton({ icon, label, onClick, loading }: ActionButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={loading}
      aria-busy={loading}
      className="w-full text-left px-3.5 py-2.5 min-h-[44px] text-[13px] bg-white dark:bg-[#142924] border border-slate-200 dark:border-[#1E3B33] text-slate-800 dark:text-[#E7F0ED] rounded-md hover:bg-slate-50 dark:hover:bg-[#18322C] transition-colors flex items-center gap-2.5 font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
    >
      {React.cloneElement(icon, { className: `w-4 h-4 shrink-0 ${loading ? 'animate-spin text-brand-primary' : 'text-slate-600 dark:text-[#9FB3AC]'}` } as any)}
      <span>{label}</span>
    </button>
  );
});
