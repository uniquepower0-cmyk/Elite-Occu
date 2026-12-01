import React from 'react';
import { AlertTriangle, RefreshCw, X } from 'lucide-react';

export interface ErrorBannerProps {
  title?: string;
  message: string;
  onRetry?: () => void;
  onDismiss?: () => void;
  className?: string;
}

export const ErrorBanner: React.FC<ErrorBannerProps> = ({
  title = 'Something went wrong',
  message,
  onRetry,
  onDismiss,
  className = '',
}) => {
  return (
    <div
      role="alert"
      className={`p-4 bg-red-50 dark:bg-red-500/15 border border-red-200 dark:border-red-500/40 rounded-lg flex items-start justify-between gap-3 text-red-900 dark:text-[#FCA5A5] my-3 ${className}`}
    >
      <div className="flex items-start gap-3">
        <AlertTriangle className="w-5 h-5 text-red-600 dark:text-[#EF4444] shrink-0 mt-0.5" aria-hidden="true" />
        <div>
          <h5 className="text-[13px] font-semibold text-red-900 dark:text-[#E7F0ED]">{title}</h5>
          <p className="text-[13px] text-red-800 dark:text-[#FCA5A5] mt-0.5 leading-relaxed">{message}</p>
        </div>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="px-3 py-1.5 bg-[#EF4444] hover:bg-red-600 text-white rounded-md text-[13px] font-semibold flex items-center gap-1.5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
          >
            <RefreshCw size={13} aria-hidden="true" />
            Retry
          </button>
        )}
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss error banner"
            className="p-1.5 text-red-700 dark:text-[#FCA5A5] hover:bg-red-100 dark:hover:bg-red-500/20 rounded-md transition-colors cursor-pointer"
          >
            <X size={14} />
          </button>
        )}
      </div>
    </div>
  );
};

export default ErrorBanner;
