import React, { createContext, useContext, useState, useCallback, useMemo } from 'react';
import { CheckCircle2, AlertCircle, Info, AlertTriangle, X } from 'lucide-react';

export type ToastType = 'success' | 'error' | 'info' | 'warning';

export interface ToastItem {
 id: string;
 type: ToastType;
 message: string;
 duration?: number;
 action?: {
 label: string;
 onClick: () => void;
 };
}

interface ToastContextValue {
 showToast: (message: string, type?: ToastType, options?: { duration?: number; action?: { label: string; onClick: () => void } }) => string;
 removeToast: (id: string) => void;
 success: (message: string, options?: { duration?: number; action?: { label: string; onClick: () => void } }) => string;
 error: (message: string, options?: { duration?: number; action?: { label: string; onClick: () => void } }) => string;
 info: (message: string, options?: { duration?: number; action?: { label: string; onClick: () => void } }) => string;
 warning: (message: string, options?: { duration?: number; action?: { label: string; onClick: () => void } }) => string;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
 const [toasts, setToasts] = useState<ToastItem[]>([]);

 const removeToast = useCallback((id: string) => {
 setToasts((prev) => prev.filter((t) => t.id !== id));
 }, []);

 const showToast = useCallback(
 (message: string, type: ToastType = 'info', options?: { duration?: number; action?: { label: string; onClick: () => void } }) => {
 const id = Math.random().toString(36).substring(2, 9) + Date.now().toString(36);
 const duration = options?.duration ?? (type === 'error' ? 6000 : 4000);
 const newToast: ToastItem = {
 id,
 type,
 message,
 duration,
 action: options?.action,
 };

 setToasts((prev) => [...prev, newToast]);

 if (duration > 0) {
 setTimeout(() => {
 removeToast(id);
 }, duration);
 }

 return id;
 },
 [removeToast]
 );

 const success = useCallback(
 (msg: string, opt?: { duration?: number; action?: { label: string; onClick: () => void } }) =>
 showToast(msg, 'success', opt),
 [showToast]
 );

 const error = useCallback(
 (msg: string, opt?: { duration?: number; action?: { label: string; onClick: () => void } }) =>
 showToast(msg, 'error', opt),
 [showToast]
 );

 const info = useCallback(
 (msg: string, opt?: { duration?: number; action?: { label: string; onClick: () => void } }) =>
 showToast(msg, 'info', opt),
 [showToast]
 );

 const warning = useCallback(
 (msg: string, opt?: { duration?: number; action?: { label: string; onClick: () => void } }) =>
 showToast(msg, 'warning', opt),
 [showToast]
 );

 const value = useMemo(
 () => ({
 showToast,
 removeToast,
 success,
 error,
 info,
 warning,
 }),
 [showToast, removeToast, success, error, info, warning]
 );

 return (
 <ToastContext.Provider value={value}>
 {children}
 {/* Floating Toast Container */}
 <div
 aria-live="polite"
 className="fixed bottom-5 right-5 z-[9999] flex flex-col gap-2.5 max-w-md w-full pointer-events-none px-4 sm:px-0"
 >
 {toasts.map((toast) => {
 const isError = toast.type === 'error';
 const isSuccess = toast.type === 'success';
 const isWarning = toast.type === 'warning';

 return (
 <div
 key={toast.id}
 role={isError ? 'alert' : 'status'}
 className={`pointer-events-auto flex items-start gap-3 p-3.5 rounded-xl border transition-opacity duration-150 ${
 isError
 ? 'bg-red-50 dark:bg-[#241617] border-red-200 dark:border-red-500/35 text-red-900 dark:text-[#F28B8E]'
 : isSuccess
 ? 'bg-emerald-50 dark:bg-[#14201C] border-emerald-200 dark:border-emerald-500/30 text-emerald-900 dark:text-[#EDEDED]'
 : isWarning
 ? 'bg-amber-50 dark:bg-[#241F14] border-amber-200 dark:border-amber-500/35 text-amber-900 dark:text-[#F3C46B]'
 : 'surface-popover text-[var(--text-primary)]'
 }`}
 >
 <div className="shrink-0 mt-0.5">
 {isError && <AlertCircle className="w-5 h-5 text-rose-600" />}
 {isSuccess && <CheckCircle2 className="w-5 h-5 text-emerald-600" />}
 {isWarning && <AlertTriangle className="w-5 h-5 text-amber-600" />}
 {!isError && !isSuccess && !isWarning && <Info className="w-5 h-5 text-slate-600" />}
 </div>

 <div className="flex-1 text-[13px] font-medium leading-relaxed">
 <span>{toast.message}</span>
 {toast.action && (
 <div className="mt-2">
 <button
 type="button"
 onClick={() => {
 toast.action?.onClick();
 removeToast(toast.id);
 }}
 className="px-2.5 py-1 text-[12px] font-medium rounded-md bg-black/10 hover:bg-black/15 transition-colors cursor-pointer"
 >
 {toast.action.label}
 </button>
 </div>
 )}
 </div>

 <button
 type="button"
 onClick={() => removeToast(toast.id)}
 aria-label="Close notification"
 className="shrink-0 p-1 rounded-lg hover:bg-black/10 text-current opacity-70 hover:opacity-100 transition-opacity cursor-pointer"
 >
 <X size={14} />
 </button>
 </div>
 );
 })}
 </div>
 </ToastContext.Provider>
 );
};

export const useToast = (): ToastContextValue => {
 const context = useContext(ToastContext);
 if (!context) {
 throw new Error('useToast must be used within a ToastProvider');
 }
 return context;
};
