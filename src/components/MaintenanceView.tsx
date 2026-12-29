import React, { useState, useEffect, useCallback } from 'react';
import {
 Activity,
 Play,
 Pause,
 RotateCw,
 RefreshCw,
 Server,
 Terminal,
 CheckCircle2,
 AlertTriangle,
 XCircle,
 Clock,
 Copy,
 Check,
 ShieldCheck,
 Laptop,
 Monitor,
 Smartphone,
 Upload,
} from 'lucide-react';

interface SyncLogEntry {
 id: number;
 timestamp: string;
 level: 'info' | 'warning' | 'error';
 message: string;
 runnerId: string;
 platform: string;
}

interface PendingDischargeStats {
 lastCheckedAt: string | null;
 totalDetected: number;
 addedCount: number;
 skippedDialysisCount: number;
 skippedErCount: number;
 skippedAlreadyDischargedCount: number;
 recentCases: string[];
}

interface RunnerInfo {
 runnerId: string;
 hostname: string;
 platform: 'mac' | 'windows' | 'linux' | 'android';
 osLabel: string;
 pid: number;
 startedAt: string;
 lastHeartbeatAt: string;
 onPremReachable: boolean;
 status: string;
 childPid: number | null;
 restartCount: number;
 lastCycleStartedAt: string | null;
 lastSuccessAt: string | null;
 lastError: string | null;
 nextRunEta: string | null;
 pendingDischarge: PendingDischargeStats;
 scriptSha256?: string | null;
 lastUpdateStatus?: string | null;
}

interface BridgeReleaseMeta {
 releaseId: number;
 sha256: string;
 sizeBytes: number;
 notes: string;
 publishedAt: string;
 publishedBy: string;
}

interface MaintenanceStatusResponse {
 control: {
 paused: boolean;
 desiredState: 'running' | 'paused';
 maxRunners: number;
 runNowRequestId: number;
 restartRequestId: number;
 complyForceFetchRequestId?: number;
 lastUserOpenedAt: string | null;
 updatedBy: string | null;
 updatedAt: string;
 };
 maxRunners: number;
 activeRunnersCount: number;
 runners: RunnerInfo[];
 lastDatabaseUpdatedAt: string | null;
 metadataCounts: Record<string, number> | null;
 logs: SyncLogEntry[];
 serverMode: string;
}

interface MaintenanceViewProps {
 userEmail: string;
}

function formatRelativeTime(iso: string | null | undefined): string {
 if (!iso) return 'Never';
 const dt = new Date(iso);
 if (isNaN(dt.getTime())) return iso;
 const diffSec = Math.round((Date.now() - dt.getTime()) / 1000);
 if (diffSec < 5) return 'Just now';
 if (diffSec < 60) return `${diffSec}s ago`;
 const diffMin = Math.round(diffSec / 60);
 if (diffMin < 60) return `${diffMin}m ago`;
 const diffHr = Math.round(diffMin / 60);
 return `${diffHr}h ${diffMin % 60}m ago`;
}

export function MaintenanceView({ userEmail }: MaintenanceViewProps) {
 const [statusData, setStatusData] = useState<MaintenanceStatusResponse | null>(null);
 const [loading, setLoading] = useState<boolean>(true);
 const [actionLoading, setActionLoading] = useState<string | null>(null);
 const [logFilter, setLogFilter] = useState<'all' | 'info' | 'warning' | 'error'>('all');
 const [copiedLogs, setCopiedLogs] = useState<boolean>(false);
 const [errorMsg, setErrorMsg] = useState<string | null>(null);
 const [actionFeedback, setActionFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
 const [bridgeRelease, setBridgeRelease] = useState<BridgeReleaseMeta | null>(null);
 const [otaFileName, setOtaFileName] = useState<string>('');
 const [otaScriptText, setOtaScriptText] = useState<string>('');
 const [otaNotes, setOtaNotes] = useState<string>('');
 const [otaPushing, setOtaPushing] = useState<boolean>(false);
 const [otaMessage, setOtaMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

 const [envUrl, setEnvUrl] = useState<string>('');
 const [envKey, setEnvKey] = useState<string>('');
 const [envHours, setEnvHours] = useState<string>('');
 const [envTgToken, setEnvTgToken] = useState<string>('');
 const [envBusy, setEnvBusy] = useState<string | null>(null);
 const [envStatus, setEnvStatus] = useState<{ action: string; status: string; detail: string; keys: string[]; appliedAt: string; requestedAt: string } | null>(null);
 const [envMessage, setEnvMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

 const fetchEnvStatus = useCallback(async () => {
  try {
   const res = await fetch('/api/admin/bridge-env', { headers: { 'x-user-email': userEmail } });
   if (!res.ok) return;
   const json = await res.json();
   if (json?.success) setEnvStatus(json.env || null);
  } catch {
   // Non-fatal
  }
 }, [userEmail]);

 useEffect(() => {
  fetchEnvStatus();
  const t = setInterval(() => { if (!document.hidden) fetchEnvStatus(); }, 15000);
  return () => clearInterval(t);
 }, [fetchEnvStatus]);

 const sendEnvAction = async (action: 'push' | 'revert' | 'disable' | 'push_tg_server') => {
  setEnvMessage(null);
  const values: Record<string, string> = {};
  let useServerTelegramToken = false;
  if (action === 'push_tg_server') {
   useServerTelegramToken = true;
  } else if (action === 'push') {
   if (envUrl.trim()) values.ELITE_COMPLY_SUPABASE_URL = envUrl.trim();
   if (envKey.trim()) values.ELITE_COMPLY_SUPABASE_SERVICE_KEY = envKey.trim();
   if (envHours.trim()) values.ELITE_COMPLY_SCHEDULE_HOURS = envHours.trim();
   if (envTgToken.trim()) values.TELEGRAM_BOT_TOKEN = envTgToken.trim();
   if (Object.keys(values).length === 0) {
    setEnvMessage({ type: 'err', text: 'Enter at least one value to push.' });
    return;
   }
   if (envUrl.trim() || envKey.trim() || envHours.trim()) {
    values.ELITE_COMPLY_ENABLED = '1';
   }
  }
  if (action !== 'push' && action !== 'push_tg_server' && !window.confirm(action === 'revert' ? 'Revert pushed env keys to the previous backup on the Android bridge?' : 'Disable Elite-Comply on the Android bridge?')) return;
  setEnvBusy(action);
  try {
   const res = await fetch('/api/admin/bridge-env', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-user-email': userEmail },
    body: JSON.stringify({
     action: action === 'push_tg_server' ? 'push' : action,
     values: action === 'push' ? values : undefined,
     useServerTelegramToken: useServerTelegramToken || undefined,
     email: userEmail,
    }),
   });
   const json = await res.json();
   if (!res.ok || !json?.success) throw new Error(json?.error || `Request failed (HTTP ${res.status})`);
   if (action === 'push') { setEnvKey(''); setEnvUrl(''); setEnvHours(''); setEnvTgToken(''); }
   setEnvMessage({ type: 'ok', text: `Queued ${action === 'push_tg_server' ? 'TELEGRAM_BOT_TOKEN push' : action}. The Android bridge applies it within ~10s and restarts itself.` });
   await fetchEnvStatus();
  } catch (err: any) {
   setEnvMessage({ type: 'err', text: err?.message || 'Failed to queue env change.' });
  } finally {
   setEnvBusy(null);
  }
 };

 const fetchBridgeRelease = useCallback(async () => {
  try {
   const res = await fetch('/api/admin/bridge-release', {
    headers: { 'x-user-email': userEmail },
   });
   if (!res.ok) return;
   const json = await res.json();
   if (json?.success) {
    setBridgeRelease(json.release || null);
   }
  } catch {
   // Non-fatal
  }
 }, [userEmail]);

 const fetchStatus = useCallback(async () => {
 try {
 const res = await fetch('/api/maintenance/sync-status', {
 headers: { 'x-user-email': userEmail },
 });
 if (!res.ok) {
 throw new Error(`Status HTTP ${res.status}`);
 }
 const json = await res.json();
 setStatusData(json);
 setErrorMsg(null);
 } catch (err: any) {
 setErrorMsg(err?.message || 'Failed to load sync status');
 } finally {
 setLoading(false);
 }
 }, [userEmail]);

 useEffect(() => {
 fetchStatus();
 fetchBridgeRelease();
 const timer = setInterval(() => {
 if (!document.hidden) {
 fetchStatus();
 }
 }, 60000);
 return () => clearInterval(timer);
 }, [fetchStatus, fetchBridgeRelease]);

 const handleOtaFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
  const file = e.target.files?.[0];
  if (!file) return;
  setOtaFileName(file.name);
  setOtaMessage(null);
  try {
   const text = await file.text();
   setOtaScriptText(text);
  } catch {
   setOtaMessage({ type: 'err', text: 'Failed to read selected .py file.' });
  }
 };

 const handlePushBridgeRelease = async () => {
  if (!otaScriptText) {
   setOtaMessage({ type: 'err', text: 'Please select sync_powerbi_relational.py first.' });
   return;
  }
  setOtaPushing(true);
  setOtaMessage(null);
  try {
   const res = await fetch('/api/admin/bridge-release', {
    method: 'POST',
    headers: {
     'Content-Type': 'application/json',
     'x-user-email': userEmail,
    },
    body: JSON.stringify({
     scriptContent: otaScriptText,
     notes: otaNotes,
     email: userEmail,
    }),
   });
   const json = await res.json();
   if (!res.ok || !json?.success) {
    throw new Error(json?.error || `Upload failed (HTTP ${res.status})`);
   }
   setBridgeRelease(json.release);
   setOtaNotes('');
   setOtaScriptText('');
   setOtaFileName('');
   setOtaMessage({
    type: 'ok',
    text: `Published release #${json.release.releaseId} (SHA-256: ${String(json.release.sha256).slice(0, 12)}). Android runner will self-update on its next poll.`,
   });
   await fetchStatus();
  } catch (err: any) {
   setOtaMessage({ type: 'err', text: err?.message || 'Failed to publish bridge script.' });
  } finally {
   setOtaPushing(false);
  }
 };

 const sendControlAction = async (action: 'run-now' | 'comply-force-fetch' | 'restart' | 'pause' | 'resume') => {
 setActionLoading(action);
 setActionFeedback(null);
 try {
 const res = await fetch('/api/maintenance/sync-control', {
 method: 'POST',
 headers: {
 'Content-Type': 'application/json',
 'x-user-email': userEmail,
 },
 body: JSON.stringify({ action, email: userEmail }),
 });
 const json = await res.json();
 if (!res.ok || json?.error) {
 throw new Error(json?.error || `Request failed (HTTP ${res.status})`);
 }
 if (json?.status) {
 setStatusData(json.status);
 } else {
 await fetchStatus();
 }
 if (action === 'comply-force-fetch') {
 setActionFeedback({
 type: 'ok',
 text: 'Queued Comply Force Fetch. The active bridge runner will execute the Elite-Comply export only within ~10–20s.',
 });
 }
 } catch (err: any) {
 const msg = err?.message || `Failed to execute ${action}`;
 setErrorMsg(msg);
 if (action === 'comply-force-fetch') {
 setActionFeedback({ type: 'err', text: msg });
 }
 } finally {
 setActionLoading(null);
 }
 };

 const isPaused = Boolean(statusData?.control?.paused);
 const runners = statusData?.runners || [];
 const onPremRunners = runners.filter((r) => r.onPremReachable);
 const macRunner = runners.find((r) => r.platform === 'mac');
 const winRunner = runners.find((r) => r.platform === 'windows');
 const androidRunner = runners.find((r) => r.platform === 'linux' || r.platform === 'android');

 const latestPendingStats =
 runners.find((r) => r.pendingDischarge?.lastCheckedAt)?.pendingDischarge || null;

 const filteredLogs = (statusData?.logs || []).filter((l) =>
 logFilter === 'all' ? true : l.level === logFilter
 );

 const handleCopyLogs = () => {
 const text = filteredLogs
 .map((l) => `[${l.timestamp}] [${l.platform.toUpperCase()}] [${l.level.toUpperCase()}] ${l.message}`)
 .join('\n');
 navigator.clipboard.writeText(text);
 setCopiedLogs(true);
 setTimeout(() => setCopiedLogs(false), 2000);
 };

 return (
 <section className="space-y-6 animate-fade-in">
 <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-200 dark:border-emerald-500/20">
 <div>
 <h3 className="text-lg font-bold text-slate-900 dark:text-slate-50 ">
 Automated Sync Script Status
 </h3>
 </div>
 <div className="flex flex-wrap items-center gap-2">
 <button
 type="button"
 onClick={() => sendControlAction('run-now')}
 disabled={actionLoading !== null}
 aria-busy={actionLoading === 'run-now'}
 className="flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-semibold text-white dark:text-[#062019] bg-brand-primary hover:bg-brand-hover disabled:opacity-50 rounded-md transition-colors cursor-pointer"
 >
 <Play className="w-3.5 h-3.5 fill-current" />
 {actionLoading === 'run-now' ? 'Triggering...' : 'Run now'}
 </button>

 <button
 type="button"
 onClick={() => sendControlAction('comply-force-fetch')}
 disabled={actionLoading !== null}
 aria-busy={actionLoading === 'comply-force-fetch'}
 title="Run only the Elite-Comply Occupancy export on the active bridge runner"
 className="flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-semibold text-emerald-900 dark:text-[#A7F3D0] bg-emerald-50 dark:bg-emerald-500/15 hover:bg-emerald-100 dark:hover:bg-emerald-500/25 border border-emerald-300 dark:border-emerald-500/40 disabled:opacity-50 rounded-md transition-colors cursor-pointer"
 >
 <ShieldCheck className={`w-3.5 h-3.5 ${actionLoading === 'comply-force-fetch' ? 'animate-pulse' : ''}`} />
 {actionLoading === 'comply-force-fetch' ? 'Triggering Comply...' : 'Comply Force Fetch'}
 </button>

 <button
 onClick={() => sendControlAction('restart')}
 disabled={actionLoading !== null}
 className="flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-slate-800 dark:text-[#E7F0ED] bg-white dark:bg-[#142924] hover:bg-slate-50 dark:hover:bg-[#18322C] border border-slate-200 dark:border-[#1E3B33] disabled:opacity-50 rounded-md transition-colors cursor-pointer"
 >
 <RotateCw className={`w-3.5 h-3.5 ${actionLoading === 'restart' ? 'animate-spin' : ''}`} />
 Restart
 </button>

 {isPaused ? (
 <button
 onClick={() => sendControlAction('resume')}
 disabled={actionLoading !== null}
 className="flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-semibold text-white dark:text-[#062019] bg-brand-primary hover:bg-brand-hover disabled:opacity-50 rounded-md transition-colors cursor-pointer"
 >
 <Play className="w-3.5 h-3.5" />
 Resume auto-sync
 </button>
 ) : (
 <button
 onClick={() => sendControlAction('pause')}
 disabled={actionLoading !== null}
 className="flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-amber-900 dark:text-[#FDE68A] bg-amber-50 dark:bg-amber-500/15 hover:bg-amber-100 dark:hover:bg-amber-500/25 border border-amber-300 dark:border-amber-500/40 disabled:opacity-50 rounded-md transition-colors cursor-pointer"
 >
 <Pause className="w-3.5 h-3.5" />
 Pause
 </button>
 )}

 <button
 onClick={fetchStatus}
 disabled={loading}
 className="p-2 text-slate-600 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg transition"
 title="Refresh Status"
 >
 <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
 </button>
 </div>
 </div>

 {errorMsg && (
 <div className="bg-rose-50 border border-rose-200 text-rose-700 px-4 py-3 rounded-lg text-[13px] font-semibold flex items-center gap-2">
 <AlertTriangle className="w-4 h-4 shrink-0" />
 <span>{errorMsg}</span>
 </div>
 )}

 {actionFeedback && (
 <div
 role="status"
 className={`px-4 py-3 rounded-lg text-[13px] font-medium flex items-center gap-2 border ${
 actionFeedback.type === 'ok'
 ? 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-200 dark:border-emerald-800/60'
 : 'bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-950/40 dark:text-rose-200 dark:border-rose-800/60'
 }`}
 >
 {actionFeedback.type === 'ok' ? (
 <CheckCircle2 className="w-4 h-4 shrink-0" />
 ) : (
 <AlertTriangle className="w-4 h-4 shrink-0" />
 )}
 <span>{actionFeedback.text}</span>
 </div>
 )}

 {/* Top KPI Cards */}
 <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
 {/* Global State Card */}
 <div className="bg-white/70 backdrop-blur-md rounded-lg border border-slate-200/80 p-5 ">
 <div className="flex items-center justify-between mb-3">
 <span className="text-[13px] font-extrabold text-slate-400">
 Global Sync State
 </span>
 <Activity className="w-4 h-4 text-teal-600" />
 </div>
 <div className="flex items-center gap-2.5">
 {isPaused ? (
 <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[13px] font-extrabold bg-amber-100 text-amber-800">
 <Pause className="w-3.5 h-3.5" /> Paused by Admin
 </span>
 ) : onPremRunners.length > 0 ? (
 <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[13px] font-extrabold bg-emerald-100 text-emerald-800">
 <CheckCircle2 className="w-3.5 h-3.5" /> Auto-Run Active ({onPremRunners.length}/3 Online)
 </span>
 ) : (
 <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[13px] font-extrabold bg-slate-100 text-slate-700">
 <Clock className="w-3.5 h-3.5" /> Waiting for On-Prem Runner (0/3)
 </span>
 )}
 </div>
 <div className="mt-4 pt-3 border-t border-slate-100 text-[13px] text-slate-500 space-y-1">
 <div className="flex justify-between">
 <span>Last DB Commit:</span>
 <span className="font-bold text-slate-700">
 {formatRelativeTime(statusData?.lastDatabaseUpdatedAt)}
 </span>
 </div>
 <div className="flex justify-between">
 <span>Last App Open Signal:</span>
 <span className="font-semibold text-slate-600">
 {formatRelativeTime(statusData?.control?.lastUserOpenedAt)}
 </span>
 </div>
 </div>
 </div>

 {/* 3 Runners Slot Status (Mac + Windows + Android/Linux) */}
 <div className="bg-white/70 backdrop-blur-md rounded-lg border border-slate-200/80 p-5 ">
 <div className="flex items-center justify-between mb-3">
 <span className="text-[13px] font-extrabold text-slate-400">
 Dedicated Runners (Max 3)
 </span>
 <Server className="w-4 h-4 text-teal-600" />
 </div>
 <div className="space-y-2.5 text-[13px]">
 <div className="flex items-center justify-between p-2.5 rounded-lg bg-slate-50 border border-slate-100">
 <div className="flex items-center gap-2">
 <Laptop className="w-4 h-4 text-slate-700" />
 <div>
 <div className="font-extrabold text-slate-800">Runner #1 — macOS</div>
 <div className="text-[13px] text-slate-500">
 {macRunner ? `${macRunner.hostname} (PID ${macRunner.childPid || macRunner.pid})` : 'Offline'}
 </div>
 </div>
 </div>
 <span
 className={`px-2 py-0.5 rounded-md text-[13px] font-medium border ${
 macRunner?.onPremReachable
 ? 'bg-emerald-50 dark:bg-[#0F201C] text-[#047857] dark:text-[#6EE7B7] border-emerald-200 dark:border-[#10B981]/50'
 : 'bg-slate-100 dark:bg-[#0F201C] text-slate-700 dark:text-[#9FB3AC] border-slate-200 dark:border-[#1E3B33]'
 }`}
 >
 {macRunner ? macRunner.status : 'offline'}
 </span>
 </div>

 <div className="flex items-center justify-between p-2.5 rounded-lg bg-slate-50 border border-slate-100">
 <div className="flex items-center gap-2">
 <Monitor className="w-4 h-4 text-slate-800" />
 <div>
 <div className="font-extrabold text-slate-800">Runner #2 — Windows</div>
 <div className="text-[13px] text-slate-500">
 {winRunner ? `${winRunner.hostname} (PID ${winRunner.childPid || winRunner.pid})` : 'Offline'}
 </div>
 </div>
 </div>
 <span
 className={`px-2 py-0.5 rounded-md text-[13px] font-medium border ${
 winRunner?.onPremReachable
 ? 'bg-emerald-50 dark:bg-[#0F201C] text-[#047857] dark:text-[#6EE7B7] border-emerald-200 dark:border-[#10B981]/50'
 : 'bg-slate-100 dark:bg-[#0F201C] text-slate-700 dark:text-[#9FB3AC] border-slate-200 dark:border-[#1E3B33]'
 }`}
 >
 {winRunner ? winRunner.status : 'offline'}
 </span>
 </div>

 <div className="flex items-center justify-between p-2.5 rounded-lg bg-slate-50 border border-slate-100">
 <div className="flex items-center gap-2">
 <Smartphone className="w-4 h-4 text-emerald-700" />
 <div>
 <div className="font-extrabold text-slate-800">Runner #3 — Android / Linux</div>
 <div className="text-[13px] text-slate-500">
 {androidRunner
 ? `${androidRunner.hostname === 'localhost' ? 'Android Phone (Termux)' : androidRunner.hostname} (PID ${androidRunner.childPid || androidRunner.pid})`
 : 'Offline'}
 </div>
 </div>
 </div>
 <span
 className={`px-2 py-0.5 rounded-md text-[13px] font-medium border ${
 androidRunner?.onPremReachable
 ? 'bg-emerald-50 dark:bg-[#0F201C] text-[#047857] dark:text-[#6EE7B7] border-emerald-200 dark:border-[#10B981]/50'
 : 'bg-slate-100 dark:bg-[#0F201C] text-slate-700 dark:text-[#9FB3AC] border-slate-200 dark:border-[#1E3B33]'
 }`}
 >
 {androidRunner ? androidRunner.status : 'offline'}
 </span>
 </div>
 </div>
 </div>

 {/* HMIS Pending Discharge Card */}
 <div className="bg-white/70 backdrop-blur-md rounded-lg border border-slate-200/80 p-5 ">
 <div className="flex items-center justify-between mb-3">
 <span className="text-[13px] font-extrabold text-slate-400">
 Nurse Portal Pending Discharges
 </span>
 <ShieldCheck className="w-4 h-4 text-teal-600" />
 </div>
 <div className="grid grid-cols-4 gap-2 text-center my-2">
 <div className="p-2 rounded-lg bg-slate-50">
 <div className="text-base font-extrabold text-slate-800">
 {latestPendingStats?.totalDetected ?? 0}
 </div>
 <div className="text-[13px] text-slate-500 font-semibold">Found</div>
 </div>
 <div className="p-2 rounded-lg bg-emerald-50">
 <div className="text-base font-extrabold text-emerald-700">
 {latestPendingStats?.addedCount ?? 0}
 </div>
 <div className="text-[13px] text-emerald-700 font-semibold">Discharged</div>
 </div>
 <div className="p-2 rounded-lg bg-amber-50">
 <div className="text-base font-extrabold text-amber-700">
 {latestPendingStats?.skippedDialysisCount ?? 0}
 </div>
 <div className="text-[13px] text-amber-700 font-semibold">Dialysis Ignored</div>
 </div>
 <div className="p-2 rounded-lg bg-rose-50">
 <div className="text-base font-extrabold text-rose-700">
 {latestPendingStats?.skippedErCount ?? 0}
 </div>
 <div className="text-[13px] text-rose-700 font-semibold">ER Ignored</div>
 </div>
 </div>
 <div className="text-[13px] text-slate-500 mt-2 flex justify-between">
 <span>Last Checked:</span>
 <span className="font-bold text-slate-700">
 {formatRelativeTime(latestPendingStats?.lastCheckedAt)}
 </span>
 </div>
 </div>
 </div>

 {/* Live Terminal Logs */}
 <div className="bg-slate-900 rounded-lg border border-slate-800 overflow-hidden">
 <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-5 py-3.5 bg-slate-950 border-b border-slate-800">
 <div className="flex items-center gap-2 text-slate-200 text-[13px] font-extrabold ">
 <Terminal className="w-4 h-4 text-teal-400" />
 <span>Live `sync_powerbi_relational.py` Output Stream</span>
 <span className="text-[13px] px-2 py-0.5 rounded-full bg-slate-800 text-slate-400 font-mono">
 {filteredLogs.length} lines
 </span>
 </div>
 <div className="flex items-center gap-2">
 {(['all', 'info', 'warning', 'error'] as const).map((lvl) => (
 <button
 key={lvl}
 onClick={() => setLogFilter(lvl)}
 className={`px-2.5 py-1 rounded-lg text-[13px] font-extrabold transition ${
 logFilter === lvl
 ? 'bg-brand-primary text-white dark:text-[#062019]'
 : 'bg-slate-800 text-slate-300 hover:text-white'
 }`}
 >
 {lvl}
 </button>
 ))}
 <button
 onClick={handleCopyLogs}
 className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-[13px] font-extrabold bg-slate-800 text-slate-300 hover:bg-slate-700 transition"
 >
 {copiedLogs ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
 {copiedLogs ? 'Copied' : 'Copy'}
 </button>
 </div>
 </div>

 <div className="p-4 max-h-[420px] overflow-y-auto font-mono text-[13px] space-y-1.5 custom-scrollbar">
 {filteredLogs.length === 0 ? (
 <div className="text-slate-500 py-8 text-center">
 No sync logs recorded yet. Start the Mac or Windows runner on-premises or click "Run Now".
 </div>
 ) : (
 filteredLogs.map((l) => (
 <div key={`${l.runnerId}-${l.id}`} className="flex items-start gap-2 leading-relaxed">
 <span className="text-slate-500 shrink-0 select-none">
 {new Date(l.timestamp).toLocaleTimeString('en-US', { timeZone: 'Africa/Cairo' })}
 </span>
 <span
 className={`px-1.5 py-0.2 rounded text-[13px] font-bold shrink-0 ${
 l.platform === 'mac'
 ? 'bg-slate-800 text-teal-300'
 : 'bg-blue-950 text-slate-600'
 }`}
 >
 {l.platform}
 </span>
 <span
 className={
 l.level === 'error'
 ? 'text-rose-400 font-semibold break-all'
 : l.level === 'warning'
 ? 'text-amber-300 break-all'
 : l.message.includes('[HMIS Pending]')
 ? 'text-emerald-300 font-semibold break-all'
 : 'text-slate-200 break-all'
 }
 >
 {l.message}
 </span>
 </div>
 ))
 )}
 </div>
 </div>

 {/* Remote Android Bridge Env (Elite-Comply keys only, merge-only) */}
  <div className="bg-white dark:bg-[#0F241E] border border-slate-200 dark:border-[#1E3B33] rounded-xl p-5 space-y-4">
   <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
    <div className="flex items-center gap-2.5">
     <Smartphone className="w-4 h-4 text-slate-700 dark:text-[#C8DCD5]" />
     <h3 className="text-[15px] font-semibold text-slate-900 dark:text-[#EAF3F0]">Remote Bridge Env (Elite-Comply)</h3>
    </div>
    {envStatus ? (
     <span className="text-[12px] font-mono text-slate-600 dark:text-[#9FB3AC]">
      Last: {envStatus.action} · {envStatus.status}{envStatus.detail ? ` (${envStatus.detail})` : ''} · {formatRelativeTime(envStatus.appliedAt || envStatus.requestedAt)}
     </span>
    ) : (
     <span className="text-[12px] text-slate-500 dark:text-[#9FB3AC]">No env change yet</span>
    )}
   </div>
   <p className="text-[12.5px] text-slate-600 dark:text-[#9FB3AC]">
    Merges only <code className="font-mono">ELITE_COMPLY_*</code> keys into the phone's <code className="font-mono">.env</code> (all other lines untouched). Backs up the last 3 versions, then restarts the bridge. Secrets are cleared from the database after one use.
   </p>
   <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
    <input type="text" value={envUrl} onChange={(e) => setEnvUrl(e.target.value)} placeholder="https://<ref>.supabase.co" autoComplete="off" className="px-3 py-2 text-[13px] rounded-md border border-slate-200 dark:border-[#1E3B33] bg-white dark:bg-[#0B1B16] text-slate-900 dark:text-[#EAF3F0]" />
    <input type="password" value={envKey} onChange={(e) => setEnvKey(e.target.value)} placeholder="Service role key" autoComplete="off" className="px-3 py-2 text-[13px] rounded-md border border-slate-200 dark:border-[#1E3B33] bg-white dark:bg-[#0B1B16] text-slate-900 dark:text-[#EAF3F0]" />
    <input type="text" value={envHours} onChange={(e) => setEnvHours(e.target.value)} placeholder="Cairo hours (1,7,13,19)" className="px-3 py-2 text-[13px] rounded-md border border-slate-200 dark:border-[#1E3B33] bg-white dark:bg-[#0B1B16] text-slate-900 dark:text-[#EAF3F0]" />
    <input type="password" value={envTgToken} onChange={(e) => setEnvTgToken(e.target.value)} placeholder="TELEGRAM_BOT_TOKEN (optional)" autoComplete="off" className="px-3 py-2 text-[13px] rounded-md border border-slate-200 dark:border-[#1E3B33] bg-white dark:bg-[#0B1B16] text-slate-900 dark:text-[#EAF3F0]" />
   </div>
   <div className="flex flex-wrap gap-2.5">
    <button type="button" onClick={() => sendEnvAction('push')} disabled={envBusy !== null} className="inline-flex items-center gap-2 px-4 py-2 rounded-md text-[13px] font-medium bg-slate-900 hover:bg-slate-800 dark:bg-[#194035] dark:hover:bg-[#1F4E41] text-white border border-slate-900 dark:border-[#265D4E] transition disabled:opacity-50">
     <Upload className="w-3.5 h-3.5" />{envBusy === 'push' ? 'Queuing...' : 'Push Env'}
    </button>
    <button type="button" onClick={() => sendEnvAction('push_tg_server')} disabled={envBusy !== null} className="inline-flex items-center gap-2 px-4 py-2 rounded-md text-[13px] font-medium bg-emerald-700 hover:bg-emerald-800 dark:bg-[#1B4D3E] dark:hover:bg-[#236350] text-white border border-emerald-700 dark:border-[#2F7D65] transition disabled:opacity-50">
     <Upload className="w-3.5 h-3.5" />{envBusy === 'push_tg_server' ? 'Pushing...' : 'Push Server Telegram Token'}
    </button>
    <button type="button" onClick={() => sendEnvAction('revert')} disabled={envBusy !== null} className="inline-flex items-center gap-2 px-4 py-2 rounded-md text-[13px] font-medium border border-slate-300 dark:border-[#265D4E] text-slate-800 dark:text-[#EAF3F0] hover:bg-slate-100 dark:hover:bg-[#132C25] transition disabled:opacity-50">
     <RotateCw className="w-3.5 h-3.5" />{envBusy === 'revert' ? 'Queuing...' : 'Revert Env'}
    </button>
    <button type="button" onClick={() => sendEnvAction('disable')} disabled={envBusy !== null} className="inline-flex items-center gap-2 px-4 py-2 rounded-md text-[13px] font-medium border border-rose-300 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition disabled:opacity-50">
     {envBusy === 'disable' ? 'Queuing...' : 'Disable Elite-Comply'}
    </button>
   </div>
   {envMessage && (
    <div className={`text-[12.5px] px-3 py-2 rounded-md border ${envMessage.type === 'ok' ? 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-200 dark:border-emerald-800/60' : 'bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-950/40 dark:text-rose-200 dark:border-rose-800/60'}`}>{envMessage.text}</div>
   )}
  </div>

  {/* Remote Android Bridge OTA Update */}
 <div className="bg-white dark:bg-[#0F241E] border border-slate-200 dark:border-[#1E3B33] rounded-xl p-5 space-y-4">
  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
   <div className="flex items-center gap-2.5">
    <Smartphone className="w-4 h-4 text-slate-700 dark:text-[#C8DCD5]" />
    <h3 className="text-[15px] font-semibold text-slate-900 dark:text-[#EAF3F0]">
     Remote Android Bridge Update (OTA)
    </h3>
   </div>
   {bridgeRelease ? (
    <span className="text-[12px] font-mono text-slate-600 dark:text-[#9FB3AC]">
     Published SHA: {bridgeRelease.sha256.slice(0, 12)} · {formatRelativeTime(bridgeRelease.publishedAt)}
    </span>
   ) : (
    <span className="text-[12px] text-slate-500 dark:text-[#9FB3AC]">No OTA release published yet</span>
   )}
  </div>

  <p className="text-[12.5px] text-slate-600 dark:text-[#9FB3AC]">
   Upload an updated <code className="font-mono">sync_powerbi_relational.py</code> to push it to the on-premise Android runner. The runner verifies SHA-256 and Python syntax, backs up <code className="font-mono">.bak</code>, swaps atomically, and auto-rolls back if startup fails.
  </p>

  {bridgeRelease?.notes && (
   <div className="text-[12.5px] px-3 py-2 rounded-md bg-slate-50 dark:bg-[#0B1B16] border border-slate-200 dark:border-[#1E3B33] text-slate-700 dark:text-[#C8DCD5]">
    <span className="font-medium">Last release notes:</span> {bridgeRelease.notes}
   </div>
  )}

  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
   <label className="inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-md border border-slate-300 dark:border-[#265D4E] bg-slate-50 dark:bg-[#0B1B16] text-[13px] font-medium text-slate-800 dark:text-[#EAF3F0] cursor-pointer hover:bg-slate-100 dark:hover:bg-[#132C25] transition">
    <Upload className="w-3.5 h-3.5" />
    <span>{otaFileName || 'Choose sync_powerbi_relational.py'}</span>
    <input
     type="file"
     accept=".py,text/x-python"
     onChange={handleOtaFileSelected}
     className="hidden"
    />
   </label>

   <input
    type="text"
    value={otaNotes}
    onChange={(e) => setOtaNotes(e.target.value)}
    placeholder="Optional release notes (e.g. OR-to-Room & rollover fix)"
    className="flex-1 px-3 py-2 text-[13px] rounded-md border border-slate-200 dark:border-[#1E3B33] bg-white dark:bg-[#0B1B16] text-slate-900 dark:text-[#EAF3F0] placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-slate-400"
   />

   <button
    type="button"
    onClick={handlePushBridgeRelease}
    disabled={otaPushing || !otaScriptText}
    className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-md text-[13px] font-medium bg-slate-900 hover:bg-slate-800 dark:bg-[#194035] dark:hover:bg-[#1F4E41] text-white border border-slate-900 dark:border-[#265D4E] transition disabled:opacity-50"
   >
    <Upload className="w-3.5 h-3.5" />
    {otaPushing ? 'Publishing...' : 'Push Update to Android'}
   </button>
  </div>

  {otaMessage && (
   <div
    className={`text-[12.5px] px-3 py-2 rounded-md border ${
     otaMessage.type === 'ok'
      ? 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-200 dark:border-emerald-800/60'
      : 'bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-950/40 dark:text-rose-200 dark:border-rose-800/60'
    }`}
   >
    {otaMessage.text}
   </div>
  )}
 </div>
 </section>
 );
}
export default MaintenanceView;
