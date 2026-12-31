import React, { useState } from 'react';
import { Copy, Check, ArrowUpRight } from 'lucide-react';

export interface StatCardProps {
  label: string;
  value: string;
  subValue: string;
  icon?: React.ReactElement;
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
      ? 'text-[var(--accent-text)]'
      : color === 'rose' || color === 'red'
        ? 'text-[var(--danger-text)]'
        : color === 'amber' || color === 'yellow' || color === 'orange'
          ? 'text-[var(--warning-text)]'
          : 'text-[var(--text-primary)]';

  const interactiveClasses = onClick
    ? 'cursor-pointer hover:bg-black/[0.02] dark:hover:bg-white/[0.025] transition-colors'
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
      className={`px-5 py-4 flex flex-col justify-start h-full min-w-0 bg-transparent group ${interactiveClasses}`}
    >
      {/* Top Row: Plain sentence-case label + optional icon */}
      <div className="flex items-center justify-between gap-2 mb-2">
        <span className="text-[13px] font-normal text-[var(--text-secondary)] leading-snug min-w-0 break-words">
          {label}
        </span>
        {icon && (
          <span className="text-[var(--text-muted)] shrink-0" aria-hidden="true">
            {React.cloneElement(icon, { className: 'w-4 h-4', strokeWidth: 1.5 } as any)}
          </span>
        )}
      </div>

      {/* Primary Figure */}
      <div className="min-w-0">
        <div className="flex items-baseline justify-between gap-2">
          <div className={`text-[28px] font-medium tabular-nums tracking-display leading-8 ${valueColorClass}`}>
            {value}
          </div>
          {badge && (
            <span className="text-[12px] font-normal font-mono tabular-nums text-[var(--text-muted)] shrink-0">
              {badge}
            </span>
          )}
        </div>
        <div className="text-[12px] text-[var(--text-muted)] mt-1.5 flex items-center justify-between gap-2 min-w-0">
          <span className="leading-snug break-words">{subValue}</span>
          {onClick && (
            <ArrowUpRight className="w-3.5 h-3.5 text-[var(--text-muted)] opacity-60 group-hover:opacity-100 transition-opacity shrink-0" strokeWidth={1.5} />
          )}
        </div>
      </div>

      {/* Optional Copy Action */}
      {onCopy && (
        <div className="mt-auto pt-3 border-t border-[var(--border-subtle)]">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onCopy();
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            }}
            className={`w-full h-8 px-3 text-[12px] font-medium transition-colors flex items-center justify-center gap-1.5 border rounded-md cursor-pointer ${
              copied
                ? 'bg-[var(--brand-soft)] text-[var(--accent-text)] border-[var(--brand-accent)]/30'
                : 'bg-[var(--bg-app)] hover:bg-[var(--bg-elevated)] text-[var(--text-secondary)] border-[var(--border-subtle)]'
            }`}
            title={copyLabel || 'Copy patients list'}
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" strokeWidth={1.5} />
                <span>Copied</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" strokeWidth={1.5} />
                <span className="leading-tight whitespace-nowrap">{copyLabel || 'Copy patients list'}</span>
              </>
            )}
          </button>
        </div>
      )}
    </div>
  );
});
