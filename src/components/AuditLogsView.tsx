import React from 'react';
import { RefreshCw, Clock } from 'lucide-react';

export interface LoginAuditLog {
  id: string;
  userId: string;
  email: string;
  displayName: string;
  timestamp: string;
}

export interface AuditLogsViewProps {
  loginLogs: LoginAuditLog[];
  loadingLogs: boolean;
  onRefreshLogs: () => void;
}

export function AuditLogsView({
  loginLogs,
  loadingLogs,
  onRefreshLogs,
}: AuditLogsViewProps) {
  return (
    <section className="space-y-6 animate-fade-in">
      <div className="bg-white dark:bg-[#142924] rounded-lg border border-slate-200 dark:border-[#1E3B33] p-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-5 pb-4 border-b border-slate-200 dark:border-[#1E3B33]">
          <div>
            <h4 className="text-[15px] font-semibold text-slate-900 dark:text-[#E7F0ED]">Active authentication logs</h4>
            <p className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mt-0.5">
              Tracks user authentication and access sessions through Google SSO (limit: 100 entries).
            </p>
          </div>
          <button
            type="button"
            onClick={onRefreshLogs}
            disabled={loadingLogs}
            className="flex items-center gap-2 px-3.5 py-2 text-[13px] font-semibold text-slate-800 dark:text-[#E7F0ED] bg-white dark:bg-[#0F201C] border border-slate-200 dark:border-[#1E3B33] hover:bg-slate-50 dark:hover:bg-[#18322C] rounded-md transition-colors cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${loadingLogs ? 'animate-spin' : ''}`} />
            Refresh logs
          </button>
        </div>

        {loadingLogs && loginLogs.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-slate-600 dark:text-[#9FB3AC]">
            <RefreshCw className="w-7 h-7 animate-spin mb-3 text-brand-primary" />
            <p className="text-[13px]">Loading audit logs...</p>
          </div>
        ) : loginLogs.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-slate-600 dark:text-[#9FB3AC] border border-dashed border-slate-300 dark:border-[#1E3B33] rounded-lg">
            <Clock className="w-7 h-7 mb-3 text-slate-500 dark:text-[#9FB3AC]" />
            <p className="text-[14px] font-medium text-slate-900 dark:text-[#E7F0ED]">No recent login records found</p>
            <p className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mt-1">Activities will be tracked here dynamically.</p>
          </div>
        ) : (
          <div className="overflow-auto max-h-[520px] border border-slate-200 dark:border-[#1E3B33] rounded-lg custom-scrollbar">
            <table className="w-full text-left text-[13px] border-collapse min-w-[560px]">
              <thead className="sticky top-0 bg-slate-50 dark:bg-[#142924] z-10 border-b border-slate-200 dark:border-[#1E3B33]">
                <tr className="text-slate-600 dark:text-[#9FB3AC] font-semibold text-[13px]">
                  <th className="py-3 pl-4">User (display name)</th>
                  <th className="py-3">Email address</th>
                  <th className="py-3">Session date &amp; time</th>
                  <th className="py-3 text-right pr-4">Security ID</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-[#1E3B33]">
                {loginLogs.map((log) => {
                  const d = new Date(log.timestamp);
                  const localDate = !isNaN(d.getTime()) ? d.toLocaleString('en-GB', { timeZone: 'Africa/Cairo' }) : (log.timestamp || new Date().toLocaleString('en-GB', { timeZone: 'Africa/Cairo' }));
                  return (
                    <tr key={log.id} className="hover:bg-slate-50 dark:hover:bg-[#18322C] transition-colors">
                      <td className="py-3 pl-4 font-semibold text-[14px] text-slate-900 dark:text-[#E7F0ED] flex items-center gap-2.5">
                        <div className="w-7 h-7 rounded-md bg-slate-100 dark:bg-[#18322C] border border-slate-200 dark:border-[#1E3B33] text-slate-800 dark:text-[#E7F0ED] flex items-center justify-center text-[13px] font-semibold shrink-0">
                          {log.displayName ? log.displayName.charAt(0).toUpperCase() : (log.email ? log.email.charAt(0).toUpperCase() : '?')}
                        </div>
                        <span className="truncate max-w-[180px]" title={log.displayName || 'Unnamed User'}>
                          {log.displayName || 'Unnamed User'}
                        </span>
                      </td>
                      <td className="py-3 text-slate-700 dark:text-[#9FB3AC] font-mono text-[13px]">{log.email}</td>
                      <td className="py-3 text-slate-700 dark:text-[#9FB3AC] font-mono tabular-nums text-[13px]">{localDate}</td>
                      <td className="py-3 text-right pr-4 font-mono text-[13px] text-slate-600 dark:text-[#9FB3AC] select-all">{log.id}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}

export default AuditLogsView;
