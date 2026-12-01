import React from 'react';
import { ArrowRightLeft, RefreshCw } from 'lucide-react';

export interface WorkflowCardProps {
  title: string;
  description: string;
  icon: React.ReactElement;
  actionLabel: string;
  onAction: () => void;
  disabled?: boolean;
  isLoading?: boolean;
  secondaryActionLabel?: string;
  onSecondaryAction?: () => void;
  secondaryIcon?: React.ReactElement;
  secondaryDisabled?: boolean;
  secondaryLoading?: boolean;
  tertiaryActionLabel?: string;
  onTertiaryAction?: () => void;
  tertiaryIcon?: React.ReactElement;
  tertiaryDisabled?: boolean;
  tertiaryLoading?: boolean;
}

export const WorkflowCard = React.memo(function WorkflowCard({
  title,
  description,
  icon,
  actionLabel,
  onAction,
  disabled,
  isLoading,
  secondaryActionLabel,
  onSecondaryAction,
  secondaryIcon,
  secondaryDisabled,
  secondaryLoading,
  tertiaryActionLabel,
  onTertiaryAction,
  tertiaryIcon,
  tertiaryDisabled,
  tertiaryLoading,
}: WorkflowCardProps) {
  const isPrimaryBusy = disabled || isLoading;
  const isSecondaryBusy = disabled || secondaryDisabled || secondaryLoading;
  const isTertiaryBusy = disabled || tertiaryDisabled || tertiaryLoading;

  return (
    <div
      className={`bg-white dark:bg-[#142924] p-5 rounded-lg border border-slate-200 dark:border-[#1E3B33] flex flex-col hover:border-slate-300 dark:hover:border-[#274D43] transition-colors ${
        disabled && !isLoading ? 'opacity-60' : ''
      }`}
    >
      <div className="flex items-start gap-2.5 mb-2">
        <span className="text-slate-600 dark:text-[#9FB3AC] mt-0.5 shrink-0" aria-hidden="true">
          {React.cloneElement(icon, {
            className: 'w-4 h-4',
          } as any)}
        </span>
        <div className="min-w-0">
          <h3 className="text-[14px] font-semibold text-slate-900 dark:text-[#E7F0ED] leading-snug">
            {title}
          </h3>
        </div>
      </div>

      <p className="text-slate-600 dark:text-[#9FB3AC] text-[13px] mb-4 leading-relaxed">
        {description}
      </p>

      <div className="mt-auto flex flex-col gap-2">
        <button
          type="button"
          onClick={onAction}
          disabled={isPrimaryBusy}
          aria-busy={isLoading}
          className="w-full py-2 px-3.5 bg-brand-primary text-white dark:text-[#062019] rounded-md font-semibold text-[13px] flex items-center justify-center gap-2 hover:bg-brand-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
        >
          {isLoading ? (
            <>
              <RefreshCw className="w-4 h-4 animate-spin" />
              <span>{actionLabel}</span>
            </>
          ) : (
            <>
              <span>{actionLabel}</span>
              <ArrowRightLeft className="w-3.5 h-3.5" />
            </>
          )}
        </button>

        {secondaryActionLabel && onSecondaryAction && (
          <button
            type="button"
            onClick={onSecondaryAction}
            disabled={isSecondaryBusy}
            aria-busy={secondaryLoading}
            className="w-full py-2 px-3.5 bg-white dark:bg-[#0F201C] text-slate-800 dark:text-[#E7F0ED] border border-slate-300 dark:border-[#1E3B33] rounded-md font-medium text-[13px] flex items-center justify-center gap-2 hover:bg-slate-50 dark:hover:bg-[#18322C] transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
          >
            {secondaryLoading ? (
              <RefreshCw className="w-4 h-4 animate-spin" />
            ) : (
              secondaryIcon ? React.cloneElement(secondaryIcon, { className: 'w-3.5 h-3.5' } as any) : <ArrowRightLeft className="w-3.5 h-3.5" />
            )}
            <span>{secondaryActionLabel}</span>
          </button>
        )}

        {tertiaryActionLabel && onTertiaryAction && (
          <button
            type="button"
            onClick={onTertiaryAction}
            disabled={isTertiaryBusy}
            aria-busy={tertiaryLoading}
            className="w-full py-2 px-3.5 bg-white dark:bg-[#0F201C] text-slate-800 dark:text-[#E7F0ED] border border-slate-300 dark:border-[#1E3B33] rounded-md font-medium text-[13px] flex items-center justify-center gap-2 hover:bg-slate-50 dark:hover:bg-[#18322C] transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
          >
            {tertiaryLoading ? (
              <RefreshCw className="w-4 h-4 animate-spin" />
            ) : (
              tertiaryIcon ? React.cloneElement(tertiaryIcon, { className: 'w-3.5 h-3.5' } as any) : <ArrowRightLeft className="w-3.5 h-3.5" />
            )}
            <span>{tertiaryActionLabel}</span>
          </button>
        )}
      </div>
    </div>
  );
});
