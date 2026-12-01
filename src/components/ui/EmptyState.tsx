import React from 'react';
import { LucideIcon } from 'lucide-react';

export interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  description: string;
  action?: {
    label: string;
    onClick: () => void;
  };
  className?: string;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  icon: Icon,
  title,
  description,
  action,
  className = '',
}) => {
  return (
    <div
      role="status"
      className={`flex flex-col items-center justify-center p-8 text-center bg-white dark:bg-[#142924] rounded-lg border border-dashed border-slate-300 dark:border-[#1E3B33] my-4 ${className}`}
    >
      <Icon className="w-6 h-6 text-slate-500 dark:text-[#9FB3AC] mb-2.5" aria-hidden="true" />
      <h4 className="text-[14px] font-semibold text-slate-900 dark:text-[#E7F0ED] mb-1">{title}</h4>
      <p className="text-[13px] text-slate-600 dark:text-[#9FB3AC] max-w-sm mb-4 leading-relaxed">{description}</p>
      {action && (
        <button
          type="button"
          onClick={action.onClick}
          className="px-4 py-2 text-[13px] font-semibold text-slate-900 dark:text-[#E7F0ED] bg-slate-100 dark:bg-[#18322C] hover:bg-slate-200 dark:hover:bg-[#1E3B33] border border-slate-200 dark:border-[#1E3B33] rounded-md transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary"
        >
          {action.label}
        </button>
      )}
    </div>
  );
};

export default EmptyState;
