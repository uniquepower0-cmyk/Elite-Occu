import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Clock,
  Send,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  ChevronDown,
  ChevronUp,
  CheckSquare,
  Square,
  ShieldCheck,
  Download,
  Trash2,
} from 'lucide-react';

type CronReportItemKey =
  | 'combined_sheets'
  | 'insured_non_cash'
  | 'early_discharge_cases'
  | 'simple_or_list'
  | 'endoscopy_list'
  | 'cathlab_list'
  | 'opd_schedule'
  | 'empty_rooms_ascending'
  | 'vip_cases_text'
  | 'vip_sbar_text';

type ReportDayMode = 'today' | 'tomorrow';
type WhatsAppRecipientChannel = 'deputy' | 'elite_buzz' | 'doctor_call';

interface RecipientChannelStatus {
  channel: WhatsAppRecipientChannel;
  label: string;
  envKey: string;
  configured: boolean;
  count: number;
}

interface CronScheduleInfo {
  jobKey: string;
  name: string;
  scheduleLabel: string;
  provider: string;
  endpoint: string;
  lastAutoRunDate: string | null;
}

interface CronRunItemOutcome {
  key: CronReportItemKey;
  label: string;
  dayMode?: ReportDayMode;
  targetDate?: string;
  status: 'sent' | 'sent_empty_notice' | 'skipped' | 'error';
  sentCount: number;
  note?: string;
}

interface CronRunRecord {
  id: string;
  jobKey: string;
  label: string;
  triggerSource: 'cron_job_org' | 'vercel_cron' | 'manual_ui' | 'external_cron';
  triggeredBy: string;
  startedAt: string;
  cairoTime: string;
  durationMs: number;
  status: 'success' | 'partial' | 'skipped' | 'error';
  sentImages: number;
  sentTexts: number;
  skippedCount: number;
  summary: string;
  items?: CronRunItemOutcome[];
  errors?: string[];
}

interface CronMonitorPayload {
  success: boolean;
  cairoTime: string;
  cairoDate: string;
  earlyDischargeRooms?: {
    text: string;
    rooms: string[];
    count: number;
    updatedAt: string | null;
  };
  greenApiConfigured: boolean;
  senderConfigured?: boolean;
  listenerConfigured?: boolean;
  targetGroupCount: number;
  recipients?: Record<WhatsAppRecipientChannel, RecipientChannelStatus>;
  cronSecretConfigured: boolean;
  schedules: CronScheduleInfo[];
  runs: CronRunRecord[];
  updatedAt: string;
}

interface CronMonitorViewProps {
  userEmail: string;
}

const MANUAL_ITEMS: Array<{
  key: CronReportItemKey;
  label: string;
  description: string;
  supportsDayMode: boolean;
  kindLabel: string;
}> = [
  {
    key: 'combined_sheets',
    label: "Combined Mohanad's Sheets",
    description: 'Occupancy, Admissions, Dialysis, Discharges, Debts, and Transfers images.',
    supportsDayMode: false,
    kindLabel: 'Images',
  },
  {
    key: 'insured_non_cash',
    label: 'Insured & Non-Cash Patients',
    description: 'Active insured and contracted patients grouped by company.',
    supportsDayMode: false,
    kindLabel: 'Image',
  },
  {
    key: 'early_discharge_cases',
    label: 'Early Discharge Cases Sheet',
    description: 'Early discharge rooms matched to occupancy and grouped by zone, or bilingual empty notice if none.',
    supportsDayMode: true,
    kindLabel: 'Image / Text',
  },
  {
    key: 'simple_or_list',
    label: 'Simple OR List',
    description: 'Operating room schedule image for the chosen day.',
    supportsDayMode: true,
    kindLabel: 'Image',
  },
  {
    key: 'endoscopy_list',
    label: 'Endoscopy List',
    description: 'Endoscopy schedule image, or Arabic empty-day message if there are no cases.',
    supportsDayMode: true,
    kindLabel: 'Image / Text',
  },
  {
    key: 'cathlab_list',
    label: 'Cath Lab List',
    description: 'Cath Lab schedule image, or Arabic empty-day message if there are no cases.',
    supportsDayMode: true,
    kindLabel: 'Image / Text',
  },
  {
    key: 'opd_schedule',
    label: 'OPD Schedule',
    description: 'Refined OPD doctors schedule image, or Arabic closed-day message if no clinics are scheduled.',
    supportsDayMode: true,
    kindLabel: 'Image / Text',
  },
  {
    key: 'empty_rooms_ascending',
    label: 'Empty Rooms (Ascending by Floor & Room)',
    description: 'Current vacant rooms ordered by floor and room number.',
    supportsDayMode: false,
    kindLabel: 'Image',
  },
  {
    key: 'vip_cases_text',
    label: 'Formatted VIP Cases',
    description: 'Current admitted VIP cases formatted as a WhatsApp text message.',
    supportsDayMode: false,
    kindLabel: 'Text',
  },
  {
    key: 'vip_sbar_text',
    label: 'VIP Cases SBAR Notes',
    description: 'Current VIP medical SBAR handover notes sent as WhatsApp text.',
    supportsDayMode: false,
    kindLabel: 'Text',
  },
];

export function CronMonitorView({ userEmail }: CronMonitorViewProps) {
  const [data, setData] = useState<CronMonitorPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedKeys, setSelectedKeys] = useState<Record<CronReportItemKey, boolean>>({
    combined_sheets: true,
    insured_non_cash: true,
    early_discharge_cases: true,
    simple_or_list: true,
    endoscopy_list: true,
    cathlab_list: true,
    opd_schedule: true,
    empty_rooms_ascending: true,
    vip_cases_text: true,
    vip_sbar_text: true,
  });
  const [dayModes, setDayModes] = useState<Record<string, ReportDayMode>>({
    early_discharge_cases: 'today',
    simple_or_list: 'today',
    endoscopy_list: 'today',
    cathlab_list: 'today',
    opd_schedule: 'today',
  });
  const [combinedMode, setCombinedMode] = useState<'all' | 'occ_debts'>('all');
  const [selectedTargets, setSelectedTargets] = useState<Record<WhatsAppRecipientChannel, boolean>>({
    deputy: true,
    elite_buzz: false,
    doctor_call: false,
  });
  const [forceEdTarget, setForceEdTarget] = useState<WhatsAppRecipientChannel | 'custom'>('elite_buzz');
  const [forceEdCustomChatId, setForceEdCustomChatId] = useState<string>('');
  const [forceEdDayMode, setForceEdDayMode] = useState<ReportDayMode>('today');
  const [edActionLoading, setEdActionLoading] = useState<'fetch' | 'clear' | null>(null);
  const [edActionFeedback, setEdActionFeedback] = useState<{ ok: boolean; message: string } | null>(null);
  const [triggeringLabel, setTriggeringLabel] = useState<string | null>(null);
  const [lastTriggerFeedback, setLastTriggerFeedback] = useState<{
    ok: boolean;
    message: string;
    items?: CronRunItemOutcome[];
    errors?: string[];
  } | null>(null);

  const [historyFilter, setHistoryFilter] = useState<'all' | 'scheduled' | 'manual' | 'errors'>('all');
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);

  const fetchMonitorData = useCallback(
    async (force = false) => {
      if (force) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await fetch(`/api/cron/monitor${force ? '?force=1' : ''}`, {
          headers: { 'x-user-email': userEmail },
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json.success) {
          throw new Error(json.error || `Request failed (${res.status})`);
        }
        setData(json);
      } catch (err: any) {
        setError(err?.message || 'Could not load cron status. Try refreshing.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [userEmail]
  );

  useEffect(() => {
    fetchMonitorData(false);
  }, [fetchMonitorData]);

  const selectedCount = useMemo(
    () => Object.values(selectedKeys).filter(Boolean).length,
    [selectedKeys]
  );

  const toggleItem = (key: CronReportItemKey) => {
    setSelectedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const setAllSelected = (val: boolean) => {
    setSelectedKeys({
      combined_sheets: val,
      insured_non_cash: val,
      early_discharge_cases: val,
      simple_or_list: val,
      endoscopy_list: val,
      cathlab_list: val,
      opd_schedule: val,
      empty_rooms_ascending: val,
      vip_cases_text: val,
      vip_sbar_text: val,
    });
  };

  const setProcedureDayModes = (mode: ReportDayMode) => {
    setDayModes({
      early_discharge_cases: mode,
      simple_or_list: mode,
      endoscopy_list: mode,
      cathlab_list: mode,
      opd_schedule: mode,
    });
  };

  const executeManualTrigger = async (
    payload:
      | {
          preset: 'early_discharge_215am' | 'morning_9am' | 'night_1150pm' | 'vip_sbar_midnight';
          targets?: WhatsAppRecipientChannel[];
          forceChatId?: string;
          dayMode?: ReportDayMode;
        }
      | {
          items: Array<{ key: CronReportItemKey; dayMode?: ReportDayMode; combinedSubset?: string[] }>;
          targets?: WhatsAppRecipientChannel[];
          forceChatId?: string;
        },
    actionLabel: string
  ) => {
    setTriggeringLabel(actionLabel);
    setLastTriggerFeedback(null);
    try {
      const res = await fetch('/api/cron/manual-trigger', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-user-email': userEmail,
        },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok && !json.items) {
        throw new Error(json.error || `Request failed (${res.status})`);
      }
      const hasErr = Array.isArray(json.errors) && json.errors.length > 0;
      const imgCount = json.sentImages || 0;
      const txtCount = json.sentTexts || 0;
      const sec = ((json.durationMs || 0) / 1000).toFixed(1);
      setLastTriggerFeedback({
        ok: Boolean(json.success) && !hasErr,
        message: `Finished in ${sec}s: sent ${imgCount} ${imgCount === 1 ? 'image' : 'images'} and ${txtCount} ${txtCount === 1 ? 'text' : 'texts'}${hasErr ? ` (${json.errors.length} failed)` : ''}.`,
        items: json.items || [],
        errors: json.errors || [],
      });
      await fetchMonitorData(true);
    } catch (err: any) {
      setLastTriggerFeedback({
        ok: false,
        message: err?.message || 'Could not send to WhatsApp. Try again.',
      });
    } finally {
      setTriggeringLabel(null);
    }
  };

  const activeTargetList = useMemo(
    () => (['deputy', 'elite_buzz', 'doctor_call'] as WhatsAppRecipientChannel[]).filter((t) => selectedTargets[t]),
    [selectedTargets]
  );

  const toggleTarget = (ch: WhatsAppRecipientChannel) => {
    setSelectedTargets((prev) => ({ ...prev, [ch]: !prev[ch] }));
  };

  const handleForceFetchEarlyDischarge = async () => {
    setEdActionLoading('fetch');
    setEdActionFeedback(null);
    try {
      const res = await fetch('/api/cron/early-discharge/force-fetch', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-user-email': userEmail,
        },
        body: JSON.stringify({ dayMode: forceEdDayMode }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json.error || `Request failed (${res.status})`);
      }
      setEdActionFeedback({
        ok: true,
        message: json.message || 'Queued Power BI Early Discharge fetch. Refreshing shortly...',
      });
      window.setTimeout(() => {
        void fetchMonitorData(true);
      }, 6000);
    } catch (err: any) {
      setEdActionFeedback({
        ok: false,
        message: err?.message || 'Could not queue Early Discharge force fetch.',
      });
    } finally {
      setEdActionLoading(null);
    }
  };

  const handleForceClearEarlyDischarge = async () => {
    setEdActionLoading('clear');
    setEdActionFeedback(null);
    try {
      const res = await fetch('/api/cron/early-discharge/force-clear', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-user-email': userEmail,
        },
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json.error || `Request failed (${res.status})`);
      }
      setEdActionFeedback({
        ok: true,
        message: json.message || 'Early Discharge rooms list cleared.',
      });
      await fetchMonitorData(true);
    } catch (err: any) {
      setEdActionFeedback({
        ok: false,
        message: err?.message || 'Could not clear Early Discharge rooms.',
      });
    } finally {
      setEdActionLoading(null);
    }
  };

  const handleForceSendEarlyDischarge = () => {
    const channelLabels: Record<WhatsAppRecipientChannel, string> = {
      deputy: 'Deputy',
      elite_buzz: 'Elite Buzz Group',
      doctor_call: 'Doctor Call',
    };
    if (forceEdTarget === 'custom') {
      const trimmed = forceEdCustomChatId.trim();
      if (!trimmed) {
        setLastTriggerFeedback({
          ok: false,
          message: 'Enter a WhatsApp group/chat ID (e.g. 120363...@g.us) before force sending.',
        });
        return;
      }
      executeManualTrigger(
        {
          preset: 'early_discharge_215am',
          dayMode: forceEdDayMode,
          forceChatId: trimmed,
        },
        `Force sending Early Discharge to ${trimmed}...`
      );
      return;
    }
    executeManualTrigger(
      {
        preset: 'early_discharge_215am',
        dayMode: forceEdDayMode,
        targets: [forceEdTarget],
      },
      `Force sending Early Discharge to ${channelLabels[forceEdTarget]}...`
    );
  };

  const handleSendSelected = () => {
    const items = MANUAL_ITEMS.filter((it) => selectedKeys[it.key]).map((it) => ({
      key: it.key,
      dayMode: it.supportsDayMode ? (dayModes[it.key] || 'today') : 'today',
      ...(it.key === 'combined_sheets' && combinedMode === 'occ_debts'
        ? { combinedSubset: ['occupancy', 'debts'] }
        : {}),
    }));
    if (items.length === 0 || activeTargetList.length === 0) return;
    executeManualTrigger({ items, targets: activeTargetList }, `Sending ${items.length} selected...`);
  };

  const filteredRuns = useMemo(() => {
    const runs = data?.runs || [];
    if (historyFilter === 'scheduled') {
      return runs.filter((r) => r.triggerSource !== 'manual_ui');
    }
    if (historyFilter === 'manual') {
      return runs.filter((r) => r.triggerSource === 'manual_ui');
    }
    if (historyFilter === 'errors') {
      return runs.filter((r) => r.status === 'error' || r.status === 'partial');
    }
    return runs;
  }, [data?.runs, historyFilter]);

  const statusBadge = (status: CronRunRecord['status']) => {
    switch (status) {
      case 'success':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[12px] font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30">
            <CheckCircle2 className="w-3.5 h-3.5" /> Sent
          </span>
        );
      case 'partial':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[12px] font-semibold bg-amber-50 text-amber-800 border border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30">
            <AlertTriangle className="w-3.5 h-3.5" /> Partial
          </span>
        );
      case 'skipped':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[12px] font-semibold bg-slate-100 text-slate-700 border border-slate-200 dark:bg-[#18322C] dark:text-[#9FB3AC] dark:border-[#1E3B33]">
            <Clock className="w-3.5 h-3.5" /> Skipped
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[12px] font-semibold bg-rose-50 text-rose-800 border border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30">
            <XCircle className="w-3.5 h-3.5" /> Failed
          </span>
        );
    }
  };

  if (loading && !data) {
    return (
      <div className="flex flex-col items-center justify-center py-14 text-slate-600 dark:text-[#9FB3AC]">
        <RefreshCw className="w-6 h-6 animate-spin mb-3 text-brand-primary" />
        <p className="text-[13px]">Loading cron monitor...</p>
      </div>
    );
  }

  return (
    <section className="space-y-6 animate-fade-in">
      {/* Header Status Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-200 dark:border-[#1E3B33]">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[12px] font-semibold border ${
                data?.greenApiConfigured
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30'
                  : 'bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30'
              }`}
            >
              <span className={`w-2 h-2 rounded-full ${data?.greenApiConfigured ? 'bg-emerald-500' : 'bg-rose-500'}`} />
              Sender {data?.greenApiConfigured ? `ready (${data.targetGroupCount} ${data.targetGroupCount === 1 ? 'target' : 'targets'})` : 'not configured'}
            </span>
            {typeof data?.listenerConfigured === 'boolean' && (
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[12px] font-medium border ${
                  data.listenerConfigured
                    ? 'bg-slate-50 text-slate-700 border-slate-200 dark:bg-[#142924] dark:text-[#E7F0ED] dark:border-[#1E3B33]'
                    : 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30'
                }`}
              >
                <span className={`w-2 h-2 rounded-full ${data.listenerConfigured ? 'bg-emerald-500' : 'bg-amber-500'}`} />
                Listener {data.listenerConfigured ? 'configured' : 'not set'}
              </span>
            )}
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[12px] font-medium border ${
                data?.cronSecretConfigured
                  ? 'bg-slate-50 text-slate-700 border-slate-200 dark:bg-[#142924] dark:text-[#E7F0ED] dark:border-[#1E3B33]'
                  : 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30'
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              {data?.cronSecretConfigured ? 'Cron secret set' : 'Cron secret missing'}
            </span>
          </div>
          <p className="text-[13px] text-slate-600 dark:text-[#9FB3AC]">
            Cairo time: <span className="font-mono tabular-nums font-medium text-slate-800 dark:text-[#E7F0ED]">{data?.cairoTime || '-'}</span>
          </p>
        </div>

        <button
          type="button"
          onClick={() => fetchMonitorData(true)}
          disabled={refreshing || !!triggeringLabel}
          className="flex items-center gap-2 px-3.5 py-2 text-[13px] font-semibold text-slate-800 dark:text-[#E7F0ED] bg-white dark:bg-[#142924] border border-slate-200 dark:border-[#1E3B33] hover:bg-slate-50 dark:hover:bg-[#18322C] disabled:opacity-50 rounded-md transition-colors cursor-pointer self-start sm:self-auto"
        >
          <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
          {refreshing ? 'Refreshing...' : 'Refresh'}
        </button>
      </div>

      {error && (
        <div className="bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/35 text-rose-800 dark:text-rose-200 px-4 py-3 rounded-lg text-[13px] font-medium flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Scheduled Jobs Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        {(data?.schedules || []).map((sched) => (
          <div
            key={sched.jobKey}
            className="bg-white dark:bg-[#142924] rounded-lg border border-slate-200 dark:border-[#1E3B33] p-4 flex flex-col justify-between gap-3"
          >
            <div>
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-[14px] font-semibold text-slate-900 dark:text-[#E7F0ED]">
                  {sched.name}
                </h4>
                <Clock className="w-4 h-4 text-brand-primary shrink-0" />
              </div>
              <p className="text-[13px] font-medium text-brand-primary mt-1">
                {sched.scheduleLabel}
              </p>
              <p className="text-[12px] text-slate-600 dark:text-[#9FB3AC] mt-0.5">
                {sched.provider}
              </p>
            </div>
            <div className="pt-2.5 border-t border-slate-200 dark:border-[#1E3B33] flex items-center justify-between gap-2 text-[12px]">
              <span className="font-mono text-slate-600 dark:text-[#9FB3AC] truncate">{sched.endpoint}</span>
              <span className="font-medium text-slate-800 dark:text-[#E7F0ED] tabular-nums shrink-0">
                {sched.lastAutoRunDate ? sched.lastAutoRunDate : 'Not run yet'}
              </span>
            </div>
          </div>
        ))}
      </div>

      {/* Force Send Early Discharge Sheet to Specific Group */}
      <div className="bg-white dark:bg-[#142924] rounded-lg border border-slate-200 dark:border-[#1E3B33] p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-3.5 border-b border-slate-200 dark:border-[#1E3B33]">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h4 className="text-[15px] font-semibold text-slate-900 dark:text-[#E7F0ED]">
                Force send Early Discharge sheet
              </h4>
              {data?.earlyDischargeRooms && (
                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[11.5px] font-medium bg-slate-100 dark:bg-[#0F201C] border border-slate-200 dark:border-[#1E3B33] text-slate-700 dark:text-[#9FB3AC]">
                  Loaded: <strong className="text-slate-900 dark:text-[#E7F0ED]">{data.earlyDischargeRooms.count}</strong>
                  {data.earlyDischargeRooms.rooms.length > 0
                    ? ` (${data.earlyDischargeRooms.rooms.slice(0, 5).join(', ')}${data.earlyDischargeRooms.rooms.length > 5 ? ', …' : ''})`
                    : ' (empty)'}
                </span>
              )}
            </div>
            <p className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mt-0.5">
              Force fetch from Power BI, clear the list, or immediately send the Early Discharge Cases sheet to one specific WhatsApp group.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 self-start lg:self-auto">
            <div className="inline-flex rounded-md border border-slate-200 dark:border-[#1E3B33] overflow-hidden shrink-0 text-[12px] font-medium">
              <button
                type="button"
                onClick={() => setForceEdDayMode('today')}
                className={`px-3 py-1.5 cursor-pointer transition-colors ${
                  forceEdDayMode === 'today'
                    ? 'bg-brand-primary text-white dark:text-[#062019] font-semibold'
                    : 'bg-white dark:bg-[#0F201C] text-slate-600 dark:text-[#9FB3AC] hover:bg-slate-50 dark:hover:bg-[#18322C]'
                }`}
              >
                Today
              </button>
              <button
                type="button"
                onClick={() => setForceEdDayMode('tomorrow')}
                className={`px-3 py-1.5 cursor-pointer transition-colors ${
                  forceEdDayMode === 'tomorrow'
                    ? 'bg-brand-primary text-white dark:text-[#062019] font-semibold'
                    : 'bg-white dark:bg-[#0F201C] text-slate-600 dark:text-[#9FB3AC] hover:bg-slate-50 dark:hover:bg-[#18322C]'
                }`}
              >
                Tomorrow
              </button>
            </div>
            <button
              type="button"
              disabled={!!edActionLoading || !!triggeringLabel}
              onClick={handleForceFetchEarlyDischarge}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-semibold text-slate-800 dark:text-[#E7F0ED] bg-white dark:bg-[#0F201C] border border-slate-200 dark:border-[#1E3B33] hover:bg-slate-50 dark:hover:bg-[#18322C] disabled:opacity-50 rounded-md transition-colors cursor-pointer"
            >
              {edActionLoading === 'fetch' ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5 text-brand-primary" />
              )}
              {edActionLoading === 'fetch' ? 'Fetching...' : 'Force fetch'}
            </button>
            <button
              type="button"
              disabled={!!edActionLoading || !!triggeringLabel}
              onClick={handleForceClearEarlyDischarge}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-semibold text-rose-700 dark:text-rose-300 bg-rose-50/70 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 hover:bg-rose-100/80 dark:hover:bg-rose-500/20 disabled:opacity-50 rounded-md transition-colors cursor-pointer"
            >
              {edActionLoading === 'clear' ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Trash2 className="w-3.5 h-3.5" />
              )}
              {edActionLoading === 'clear' ? 'Clearing...' : 'Force clear'}
            </button>
          </div>
        </div>

        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[12.5px] font-semibold text-slate-700 dark:text-[#E7F0ED] mr-1">
              Target group:
            </span>
            {(
              [
                { key: 'elite_buzz', label: 'Elite Buzz Group' },
                { key: 'doctor_call', label: 'Doctor Call' },
                { key: 'deputy', label: 'Deputy' },
                { key: 'custom', label: 'Custom Group ID' },
              ] as Array<{ key: WhatsAppRecipientChannel | 'custom'; label: string }>
            ).map(({ key, label }) => {
              const active = forceEdTarget === key;
              const configured = key !== 'custom' ? data?.recipients?.[key]?.configured : undefined;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setForceEdTarget(key)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[12.5px] font-medium border transition-colors cursor-pointer ${
                    active
                      ? 'bg-brand-primary/10 text-brand-primary border-brand-primary/50 font-semibold'
                      : 'bg-white dark:bg-[#0F201C] text-slate-700 dark:text-[#9FB3AC] border-slate-200 dark:border-[#1E3B33] hover:bg-slate-50 dark:hover:bg-[#18322C]'
                  }`}
                >
                  <span>{label}</span>
                  {configured === false && (
                    <span className="text-[10.5px] text-amber-600 dark:text-amber-400">(unset)</span>
                  )}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            disabled={!!triggeringLabel || (forceEdTarget === 'custom' && !forceEdCustomChatId.trim())}
            onClick={handleForceSendEarlyDischarge}
            className="flex items-center justify-center gap-2 px-4 py-2 text-[13px] font-semibold text-white dark:text-[#062019] bg-brand-primary hover:bg-brand-hover disabled:opacity-50 rounded-md transition-colors cursor-pointer shrink-0"
          >
            {triggeringLabel && triggeringLabel.startsWith('Force sending Early Discharge') ? (
              <>
                <RefreshCw className="w-4 h-4 animate-spin" />
                Sending...
              </>
            ) : (
              <>
                <Send className="w-4 h-4" />
                Force send to{' '}
                {forceEdTarget === 'elite_buzz'
                  ? 'Elite Buzz Group'
                  : forceEdTarget === 'doctor_call'
                  ? 'Doctor Call'
                  : forceEdTarget === 'deputy'
                  ? 'Deputy'
                  : 'Custom Group'}
              </>
            )}
          </button>
        </div>

        {forceEdTarget === 'custom' && (
          <div className="flex flex-col sm:flex-row sm:items-center gap-2 pt-1">
            <label
              htmlFor="force-ed-custom-chat-id"
              className="text-[12.5px] font-medium text-slate-700 dark:text-[#E7F0ED] shrink-0"
            >
              WhatsApp Group / Chat ID:
            </label>
            <input
              id="force-ed-custom-chat-id"
              type="text"
              value={forceEdCustomChatId}
              onChange={(e) => setForceEdCustomChatId(e.target.value)}
              placeholder="e.g. 120363123456789012@g.us"
              className="flex-1 max-w-md px-3 py-1.5 text-[13px] font-mono rounded-md border border-slate-200 dark:border-[#1E3B33] bg-slate-50 dark:bg-[#0F201C] text-slate-900 dark:text-[#E7F0ED] focus:outline-none focus:ring-2 focus:ring-brand-primary/40"
            />
          </div>
        )}

        {edActionFeedback && (
          <div
            className={`rounded-md border px-3 py-2 text-[12.5px] font-medium ${
              edActionFeedback.ok
                ? 'border-emerald-200 dark:border-emerald-500/35 bg-emerald-50 dark:bg-emerald-500/15 text-emerald-900 dark:text-emerald-200'
                : 'border-rose-200 dark:border-rose-500/35 bg-rose-50 dark:bg-rose-500/15 text-rose-900 dark:text-rose-200'
            }`}
          >
            {edActionFeedback.message}
          </div>
        )}
      </div>

      {/* Manual WhatsApp Send Card */}
      <div className="bg-white dark:bg-[#142924] rounded-lg border border-slate-200 dark:border-[#1E3B33] p-5 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-200 dark:border-[#1E3B33]">
          <div>
            <h4 className="text-[15px] font-semibold text-slate-900 dark:text-[#E7F0ED]">
              Manual WhatsApp send
            </h4>
            <p className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mt-0.5">
              Send a full schedule bundle or pick individual sheets to send now via WhatsApp.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!!triggeringLabel}
              onClick={() => executeManualTrigger({ preset: 'morning_9am' }, 'Sending 9:00 AM bundle...')}
              className="px-3.5 py-2 text-[13px] font-semibold text-slate-800 dark:text-[#E7F0ED] bg-white dark:bg-[#0F201C] border border-slate-200 dark:border-[#1E3B33] hover:bg-slate-50 dark:hover:bg-[#18322C] disabled:opacity-50 rounded-md transition-colors cursor-pointer"
            >
              Send 9:00 AM bundle
            </button>
            <button
              type="button"
              disabled={!!triggeringLabel}
              onClick={() => executeManualTrigger({ preset: 'night_1150pm' }, 'Sending 11:50 PM bundle...')}
              className="px-3.5 py-2 text-[13px] font-semibold text-slate-800 dark:text-[#E7F0ED] bg-white dark:bg-[#0F201C] border border-slate-200 dark:border-[#1E3B33] hover:bg-slate-50 dark:hover:bg-[#18322C] disabled:opacity-50 rounded-md transition-colors cursor-pointer"
            >
              Send 11:50 PM bundle
            </button>
          </div>
        </div>

        {/* Recipient Target Picker (for custom selected items) */}
        <div className="flex flex-wrap items-center gap-2 p-3 rounded-md bg-slate-50 dark:bg-[#0F201C] border border-slate-200 dark:border-[#1E3B33]">
          <span className="text-[12.5px] font-semibold text-slate-700 dark:text-[#E7F0ED] mr-1">
            Custom send targets:
          </span>
          {(
            [
              { key: 'deputy', label: 'Deputy' },
              { key: 'elite_buzz', label: 'Elite Buzz Group' },
              { key: 'doctor_call', label: 'Doctor Call' },
            ] as Array<{ key: WhatsAppRecipientChannel; label: string }>
          ).map(({ key, label }) => {
            const active = selectedTargets[key];
            const configured = data?.recipients?.[key]?.configured;
            return (
              <button
                key={key}
                type="button"
                onClick={() => toggleTarget(key)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[12px] font-medium border transition-colors cursor-pointer ${
                  active
                    ? 'bg-brand-primary/10 text-brand-primary border-brand-primary/40'
                    : 'bg-white dark:bg-[#142924] text-slate-600 dark:text-[#9FB3AC] border-slate-200 dark:border-[#1E3B33]'
                }`}
              >
                {active ? <CheckSquare className="w-3.5 h-3.5" /> : <Square className="w-3.5 h-3.5" />}
                <span>{label}</span>
                {configured === false && (
                  <span className="text-[10.5px] text-amber-600 dark:text-amber-400">(unset)</span>
                )}
              </button>
            );
          })}
        </div>

        {/* Selection Controls */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
            <button
              type="button"
              onClick={() => setAllSelected(true)}
              className="px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-[#1E3B33] bg-white dark:bg-[#0F201C] text-slate-700 dark:text-[#E7F0ED] hover:bg-slate-50 dark:hover:bg-[#18322C] font-medium cursor-pointer"
            >
              Select all
            </button>
            <button
              type="button"
              onClick={() => setAllSelected(false)}
              className="px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-[#1E3B33] bg-white dark:bg-[#0F201C] text-slate-700 dark:text-[#E7F0ED] hover:bg-slate-50 dark:hover:bg-[#18322C] font-medium cursor-pointer"
            >
              Clear
            </button>
            <span className="text-slate-300 dark:text-[#274D43]">|</span>
            <span className="text-slate-600 dark:text-[#9FB3AC]">OR / Endoscopy / Cath Lab / OPD day:</span>
            <button
              type="button"
              onClick={() => setProcedureDayModes('today')}
              className="px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-[#1E3B33] bg-white dark:bg-[#0F201C] text-slate-700 dark:text-[#E7F0ED] hover:bg-slate-50 dark:hover:bg-[#18322C] font-medium cursor-pointer"
            >
              Today
            </button>
            <button
              type="button"
              onClick={() => setProcedureDayModes('tomorrow')}
              className="px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-[#1E3B33] bg-white dark:bg-[#0F201C] text-slate-700 dark:text-[#E7F0ED] hover:bg-slate-50 dark:hover:bg-[#18322C] font-medium cursor-pointer"
            >
              Tomorrow
            </button>
          </div>

          <button
            type="button"
            disabled={!!triggeringLabel || selectedCount === 0}
            onClick={handleSendSelected}
            className="flex items-center gap-2 px-4 py-2 text-[13px] font-semibold text-white dark:text-[#062019] bg-brand-primary hover:bg-brand-hover disabled:opacity-50 rounded-md transition-colors cursor-pointer"
          >
            {triggeringLabel ? (
              <>
                <RefreshCw className="w-4 h-4 animate-spin" />
                {triggeringLabel}
              </>
            ) : (
              <>
                <Send className="w-4 h-4" />
                Send selected ({selectedCount})
              </>
            )}
          </button>
        </div>

        {/* Checklist */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {MANUAL_ITEMS.map((item) => {
            const checked = selectedKeys[item.key];
            const currentMode = dayModes[item.key] || 'today';
            return (
              <div
                key={item.key}
                className={`rounded-lg border p-3.5 transition-colors flex items-start justify-between gap-3 ${
                  checked
                    ? 'border-brand-primary/50 bg-brand-light/70 dark:border-brand-primary/40 dark:bg-brand-primary/10'
                    : 'border-slate-200 dark:border-[#1E3B33] bg-slate-50/60 dark:bg-[#0F201C]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => toggleItem(item.key)}
                  className="flex items-start gap-2.5 text-left flex-1 cursor-pointer"
                >
                  {checked ? (
                    <CheckSquare className="w-4 h-4 text-brand-primary mt-0.5 shrink-0" />
                  ) : (
                    <Square className="w-4 h-4 text-slate-400 dark:text-[#6B857D] mt-0.5 shrink-0" />
                  )}
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[13.5px] font-semibold text-slate-900 dark:text-[#E7F0ED]">
                        {item.label}
                      </span>
                      <span className="text-[11px] font-medium px-1.5 py-0.5 rounded bg-slate-100 dark:bg-[#18322C] border border-slate-200 dark:border-[#1E3B33] text-slate-600 dark:text-[#9FB3AC]">
                        {item.kindLabel}
                      </span>
                    </div>
                    <p className="text-[12.5px] text-slate-600 dark:text-[#9FB3AC] mt-0.5">
                      {item.description}
                    </p>
                  </div>
                </button>

                {item.key === 'combined_sheets' && (
                  <div className="inline-flex rounded-md border border-slate-200 dark:border-[#1E3B33] overflow-hidden shrink-0 text-[12px] font-medium">
                    <button
                      type="button"
                      onClick={() => setCombinedMode('all')}
                      className={`px-2.5 py-1 cursor-pointer transition-colors ${
                        combinedMode === 'all'
                          ? 'bg-brand-primary text-white dark:text-[#062019] font-semibold'
                          : 'bg-white dark:bg-[#0F201C] text-slate-600 dark:text-[#9FB3AC] hover:bg-slate-50 dark:hover:bg-[#18322C]'
                      }`}
                    >
                      All 6
                    </button>
                    <button
                      type="button"
                      onClick={() => setCombinedMode('occ_debts')}
                      className={`px-2.5 py-1 cursor-pointer transition-colors ${
                        combinedMode === 'occ_debts'
                          ? 'bg-brand-primary text-white dark:text-[#062019] font-semibold'
                          : 'bg-white dark:bg-[#0F201C] text-slate-600 dark:text-[#9FB3AC] hover:bg-slate-50 dark:hover:bg-[#18322C]'
                      }`}
                    >
                      Occ &amp; Debts
                    </button>
                  </div>
                )}

                {item.supportsDayMode && (
                  <div className="inline-flex rounded-md border border-slate-200 dark:border-[#1E3B33] overflow-hidden shrink-0 text-[12px] font-medium">
                    <button
                      type="button"
                      onClick={() => setDayModes((prev) => ({ ...prev, [item.key]: 'today' }))}
                      className={`px-2.5 py-1 cursor-pointer transition-colors ${
                        currentMode === 'today'
                          ? 'bg-brand-primary text-white dark:text-[#062019] font-semibold'
                          : 'bg-white dark:bg-[#0F201C] text-slate-600 dark:text-[#9FB3AC] hover:bg-slate-50 dark:hover:bg-[#18322C]'
                      }`}
                    >
                      Today
                    </button>
                    <button
                      type="button"
                      onClick={() => setDayModes((prev) => ({ ...prev, [item.key]: 'tomorrow' }))}
                      className={`px-2.5 py-1 cursor-pointer transition-colors ${
                        currentMode === 'tomorrow'
                          ? 'bg-brand-primary text-white dark:text-[#062019] font-semibold'
                          : 'bg-white dark:bg-[#0F201C] text-slate-600 dark:text-[#9FB3AC] hover:bg-slate-50 dark:hover:bg-[#18322C]'
                      }`}
                    >
                      Tomorrow
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Last Manual Send Result */}
        {lastTriggerFeedback && (
          <div
            className={`rounded-lg border p-3.5 text-[13px] space-y-2 ${
              lastTriggerFeedback.ok
                ? 'border-emerald-200 dark:border-emerald-500/35 bg-emerald-50 dark:bg-emerald-500/15 text-emerald-900 dark:text-emerald-200'
                : 'border-amber-200 dark:border-amber-500/35 bg-amber-50 dark:bg-amber-500/15 text-amber-900 dark:text-amber-200'
            }`}
          >
            <div className="font-semibold">{lastTriggerFeedback.message}</div>
            {lastTriggerFeedback.items && lastTriggerFeedback.items.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[12px]">
                {lastTriggerFeedback.items.map((it, idx) => (
                  <div
                    key={`${it.key}_${idx}`}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md bg-white/80 dark:bg-[#0F201C] border border-slate-200/70 dark:border-[#1E3B33]"
                  >
                    <span className="font-medium text-slate-800 dark:text-[#E7F0ED] truncate">
                      {it.label}{it.dayMode === 'tomorrow' ? ' (Tomorrow)' : ''}
                    </span>
                    <span className="font-mono text-[11.5px] text-slate-600 dark:text-[#9FB3AC] shrink-0">
                      {it.status === 'sent_empty_notice' ? 'empty notice' : it.status}
                      {it.note ? ` · ${it.note}` : ''}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {lastTriggerFeedback.errors && lastTriggerFeedback.errors.length > 0 && (
              <ul className="list-disc pl-5 text-[12px] text-rose-700 dark:text-rose-300">
                {lastTriggerFeedback.errors.map((e, i) => (
                  <li key={i}>{e}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      {/* Trigger History Table */}
      <div className="bg-white dark:bg-[#142924] rounded-lg border border-slate-200 dark:border-[#1E3B33] p-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-5 pb-4 border-b border-slate-200 dark:border-[#1E3B33]">
          <div>
            <h4 className="text-[15px] font-semibold text-slate-900 dark:text-[#E7F0ED]">
              Cron trigger history
            </h4>
            <p className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mt-0.5">
              Last 60 scheduled and manual runs. Click a row to see per-sheet details.
            </p>
          </div>

          <div className="inline-flex rounded-md border border-slate-200 dark:border-[#1E3B33] overflow-hidden text-[12.5px] font-medium self-start sm:self-auto">
            {([
              { id: 'all', label: 'All' },
              { id: 'scheduled', label: 'Scheduled' },
              { id: 'manual', label: 'Manual' },
              { id: 'errors', label: 'Errors' },
            ] as const).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setHistoryFilter(tab.id)}
                className={`px-3 py-1.5 cursor-pointer transition-colors ${
                  historyFilter === tab.id
                    ? 'bg-brand-primary text-white dark:text-[#062019] font-semibold'
                    : 'bg-white dark:bg-[#0F201C] text-slate-700 dark:text-[#9FB3AC] hover:bg-slate-50 dark:hover:bg-[#18322C]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {filteredRuns.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-slate-600 dark:text-[#9FB3AC] border border-dashed border-slate-300 dark:border-[#1E3B33] rounded-lg">
            <Clock className="w-7 h-7 mb-3 text-slate-500 dark:text-[#9FB3AC]" />
            <p className="text-[14px] font-medium text-slate-900 dark:text-[#E7F0ED]">
              No runs recorded yet
            </p>
            <p className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mt-1">
              Scheduled runs and manual sends will show up here.
            </p>
          </div>
        ) : (
          <div className="overflow-auto max-h-[520px] border border-slate-200 dark:border-[#1E3B33] rounded-lg custom-scrollbar">
            <table className="w-full text-left text-[13px] border-collapse min-w-[680px]">
              <thead className="sticky top-0 bg-slate-50 dark:bg-[#142924] z-10 border-b border-slate-200 dark:border-[#1E3B33]">
                <tr className="text-slate-600 dark:text-[#9FB3AC] font-semibold text-[13px]">
                  <th className="py-3 pl-4 pr-3">Cairo time</th>
                  <th className="py-3 px-3">Job</th>
                  <th className="py-3 px-3">Source</th>
                  <th className="py-3 px-3">Status</th>
                  <th className="py-3 px-3">Summary</th>
                  <th className="py-3 pl-3 pr-4 text-right">Duration</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-[#1E3B33]">
                {filteredRuns.map((run) => {
                  const isExpanded = expandedRunId === run.id;
                  const hasDetails = Boolean((run.items && run.items.length > 0) || (run.errors && run.errors.length > 0));
                  return (
                    <React.Fragment key={run.id}>
                      <tr
                        onClick={() => hasDetails && setExpandedRunId(isExpanded ? null : run.id)}
                        className={`${hasDetails ? 'cursor-pointer hover:bg-slate-50 dark:hover:bg-[#18322C]' : ''} transition-colors`}
                      >
                        <td className="py-3 pl-4 pr-3 font-mono tabular-nums text-[12.5px] whitespace-nowrap text-slate-700 dark:text-[#9FB3AC]">
                          {run.cairoTime}
                        </td>
                        <td className="py-3 px-3 font-semibold text-slate-900 dark:text-[#E7F0ED]">
                          <div className="flex items-center gap-1.5">
                            {hasDetails && (isExpanded ? <ChevronUp className="w-3.5 h-3.5 text-slate-500" /> : <ChevronDown className="w-3.5 h-3.5 text-slate-500" />)}
                            <span>{run.label}</span>
                          </div>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <span className="px-2 py-0.5 rounded-md text-[12px] font-medium bg-slate-100 dark:bg-[#18322C] border border-slate-200 dark:border-[#1E3B33] text-slate-700 dark:text-[#E7F0ED]">
                            {run.triggerSource === 'manual_ui'
                              ? `Manual (${run.triggeredBy.split('@')[0]})`
                              : run.triggerSource === 'cron_job_org'
                              ? 'cron-job.org'
                              : run.triggerSource === 'vercel_cron'
                              ? 'Vercel Cron'
                              : 'External'}
                          </span>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">{statusBadge(run.status)}</td>
                        <td className="py-3 px-3 text-slate-700 dark:text-[#9FB3AC] max-w-[300px] truncate">
                          {run.summary}
                        </td>
                        <td className="py-3 pl-3 pr-4 text-right font-mono tabular-nums text-[12.5px] whitespace-nowrap text-slate-600 dark:text-[#9FB3AC]">
                          {run.durationMs >= 1000 ? `${(run.durationMs / 1000).toFixed(1)}s` : `${run.durationMs}ms`}
                        </td>
                      </tr>
                      {isExpanded && hasDetails && (
                        <tr className="bg-slate-50/70 dark:bg-[#0F201C]">
                          <td colSpan={6} className="px-4 py-3 space-y-2.5">
                            {run.items && run.items.length > 0 && (
                              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                                {run.items.map((it, idx) => (
                                  <div
                                    key={`${it.key}_${idx}`}
                                    className="rounded-md border border-slate-200 dark:border-[#1E3B33] bg-white dark:bg-[#142924] px-3 py-2 text-[12px]"
                                  >
                                    <div className="flex items-center justify-between gap-2">
                                      <span className="font-semibold text-slate-900 dark:text-[#E7F0ED] truncate">
                                        {it.label}
                                      </span>
                                      <span className="font-mono text-[11px] text-brand-primary shrink-0">
                                        {it.status === 'sent_empty_notice' ? 'empty notice' : it.status}
                                      </span>
                                    </div>
                                    <div className="text-[11.5px] text-slate-600 dark:text-[#9FB3AC] mt-0.5 truncate">
                                      {it.targetDate ? `${it.targetDate} · ` : ''}{it.note || `${it.sentCount} sent`}
                                    </div>
                                  </div>
                                ))}
                              </div>
                            )}
                            {run.errors && run.errors.length > 0 && (
                              <div className="rounded-md bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/35 p-2.5 text-[12px] text-rose-800 dark:text-rose-200 space-y-1">
                                <div className="font-semibold">Errors</div>
                                {run.errors.map((errMsg, idx) => (
                                  <div key={idx} className="font-mono">{errMsg}</div>
                                ))}
                              </div>
                            )}
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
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

export default CronMonitorView;
