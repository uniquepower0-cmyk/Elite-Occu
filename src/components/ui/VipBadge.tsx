import React from 'react';
import { Crown } from 'lucide-react';

export interface VipBadgeProps {
  size?: 'sm' | 'md';
  className?: string;
}

export const VipBadge: React.FC<VipBadgeProps> = ({ size = 'sm', className = '' }) => {
  const sizeClasses =
    size === 'md'
      ? 'px-2 py-0.5 text-[13px] gap-1.5'
      : 'px-1.5 py-0.5 text-[13px] gap-1';

  return (
    <span
      title="VIP Patient"
      className={`inline-flex items-center font-semibold rounded-md bg-amber-50 text-amber-900 border border-amber-300 dark:bg-amber-500/15 dark:text-[#FBBF24] dark:border-amber-500/40 shrink-0 leading-none ${sizeClasses} ${className}`}
    >
      <Crown className={size === 'md' ? 'w-3.5 h-3.5 text-amber-700 dark:text-[#F59E0B]' : 'w-3 h-3 text-amber-700 dark:text-[#F59E0B]'} />
      VIP
    </span>
  );
};
