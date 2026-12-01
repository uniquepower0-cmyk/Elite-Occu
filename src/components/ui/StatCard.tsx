import React, { useState } from 'react';
import { Copy, Check, ArrowUpRight } from 'lucide-react';

export interface StatCardProps {
  label: string;
  value: string;
  subValue: string;
  icon: React.ReactElement;
  color?: string;
  onCopy?: () => void;
  copyLabel?: string;
  highlighted?: boolean;
  progress?: number;
  badge?: string;
  onClick?: () => void;
}

export const StatCard = React.memo(function StatCard({
  label,
  value,
  subValue,
  icon,
  color,
  onCopy,
  copyLabel,
  highlighted,
  badge,
  onClick,
}: StatCardProps) {
  const [copied, setCopied] = useState(false);

  const valueColorClass =
    highlighted
      ? 'text-[#047857] dark:text-[#10B981]'
      : color === 'rose' || color === 'red'
        ? 'text-red-700 dark:text-[#FCA5A5]'
        : color === 'amber' || color === 'yellow' || color === 'orange'
          ? 'text-amber-800 dark:text-[#FBBF24]'
          : 'text-slate-900 dark:text-[#E7F0ED]';

  const interactiveClasses = onClick
    ? 'cursor-pointer hover:bg-slate-50 dark:hover:bg-[#18322C] transition-colors'
    : '';

  return (
    <div
      onClick={onClick}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      onKeyDown={
        onClick
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onClick();
              }
            }
          : undefined
      }
      className={`px-4 py-3.5 flex flex-col justify-start h-full min-w-0 bg-transparent group ${interactiveClasses}`}
    >
      {/* Top Row: Plain sentence-case label + monochrome inline icon */}
      <div className="flex items-center justify-between gap-2 mb-1.5">
        <span className="text-[13px] font-medium text-slate-600 dark:text-[#9FB3AC] leading-snug min-w-0 break-words">
          {label}
        </span>
        <span className="text-slate-500 dark:text-[#9FB3AC] shrink-0" aria-hidden="true">
          {React.cloneElement(icon, { className: 'w-4 h-4' } as any)}
        </span>
      </div>

      {/* Primary Figure */}
      <div className="min-w-0">
        <div className="flex items-baseline justify-between gap-2">
          <div className={`text-[26px] font-semibold tabular-nums leading-tight ${valueColorClass}`}>
            {value}
          </div>
          {badge && (
            <span className="px-2 py-0.5 rounded-full text-[13px] font-medium font-mono bg-slate-100 text-slate-700 dark:bg-[#18322C] dark:text-[#E7F0ED] shrink-0">
              {badge}
            </span>
          )}
        </div>
        <div className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mt-1 flex items-center justify-between gap-1.5 min-w-0">
          <span className="leading-snug break-words">{subValue}</span>
          {onClick && (
            <ArrowUpRight className="w-3.5 h-3.5 text-slate-500 dark:text-[#9FB3AC] opacity-60 group-hover:opacity-100 transition-opacity shrink-0" />
          )}
        </div>
      </div>

      {/* Optional Copy Action */}
      {onCopy && (
        <div className="mt-auto pt-3 border-t border-slate-200 dark:border-[#1E3B33]">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onCopy();
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            }}
            className={`w-full px-3 py-1.5 text-[13px] font-medium transition-colors flex items-center justify-center gap-1.5 border rounded-md cursor-pointer ${
              copied
                ? 'bg-emerald-50 text-emerald-800 border-emerald-300 dark:bg-[#10B981]/15 dark:text-[#6EE7B7] dark:border-[#10B981]/40'
                : 'bg-white hover:bg-slate-50 text-slate-800 border-slate-200 dark:bg-[#0F201C] dark:hover:bg-[#18322C] dark:text-[#E7F0ED] dark:border-[#1E3B33]'
            }`}
            title={copyLabel || 'Copy patients list'}
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-700 dark:text-[#10B981] shrink-0" />
                <span>Copied!</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5 text-slate-600 dark:text-[#9FB3AC] shrink-0" />
                <span className="leading-tight whitespace-nowrap">{copyLabel || 'Copy patients list'}</span>
              </>
            )}
          </button>
        </div>
      )}
    </div>
  );
});
