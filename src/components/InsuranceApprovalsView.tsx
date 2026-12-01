import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Building2,
  CheckCircle2,
  Clock,
  Filter,
  RefreshCw,
  Search,
  ShieldAlert,
  UserCheck,
  X,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  LabelList,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useTheme } from '../context/ThemeContext';
import type { ApprovalSeverity, InsuranceApprovalItem, InsuranceApprovalsPayload } from '../types';

interface InsuranceApprovalsViewProps {
  initialData?: InsuranceApprovalsPayload | null;
  onSelectPatientByMrn?: (mrn: string, room: string) => void;
  onDataLoaded?: (data: InsuranceApprovalsPayload | null) => void;
}

function formatSyncTime(iso?: string | null): string {
  if (!iso) return 'Not synced yet';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatApprovalStatusLabel(status: string): string {
  if (!status) return '—';
  if (status.toLowerCase().includes('needupdate')) return 'Need update after admission';
  if (status === 'ApprovalsForEverything') return 'Approvals for everything';
  if (status === 'NoNeedForApprovalinPricelist') return 'No approval needed';
  return status;
}

function wrapTwoLines(text: string, maxCharsPerLine = 22): string[] {
  const clean = String(text || '').trim();
  if (clean.length <= maxCharsPerLine) return [clean];
  const words = clean.split(/\s+/);
  let line1 = '';
  let line2 = '';
  for (const w of words) {
    if (!line1) {
      line1 = w;
    } else if ((line1 + ' ' + w).length <= maxCharsPerLine) {
      line1 += ' ' + w;
    } else {
      line2 = line2 ? `${line2} ${w}` : w;
    }
  }
  if (!line2) {
    return [clean.slice(0, maxCharsPerLine), clean.slice(maxCharsPerLine)];
  }
  return [line1, line2];
}

export const InsuranceApprovalsView: React.FC<InsuranceApprovalsViewProps> = ({
  initialData = null,
  onSelectPatientByMrn,
  onDataLoaded,
}) => {
  const { isDark } = useTheme();
  const [payload, setPayload] = useState<InsuranceApprovalsPayload | null>(initialData);
  const [loading, setLoading] = useState<boolean>(!initialData);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [severityFilter, setSeverityFilter] = useState<'all' | 'bottlenecks' | ApprovalSeverity>('bottlenecks');
  const [contractorFilter, setContractorFilter] = useState<string>('');
  const [agentFilter, setAgentFilter] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [groupTab, setGroupTab] = useState<'contractor' | 'agent'>('contractor');

  const loadApprovals = async (forceRefresh = false) => {
    if (forceRefresh) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const res = await fetch(forceRefresh ? '/api/approvals/data?refresh=1' : '/api/approvals/data');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const next = json?.data ?? null;
      setPayload(next);
      onDataLoaded?.(next);
    } catch (err: any) {
      setError(err?.message || 'Failed to load insurance approvals feed');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    if (initialData) {
      setPayload(initialData);
      setLoading(false);
    } else {
      loadApprovals(false);
    }
  }, [initialData]);

  const filteredItems = useMemo(() => {
    const items = payload?.items || [];
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (severityFilter === 'bottlenecks' && item.severity === 'ok') return false;
      if (severityFilter !== 'all' && severityFilter !== 'bottlenecks' && item.severity !== severityFilter) {
        return false;
      }
      if (contractorFilter && item.contractor !== contractorFilter) return false;
      if (agentFilter && item.agentName !== agentFilter) return false;
      if (q) {
        const hay = `${item.patientName} ${item.mrn} ${item.room} ${item.contractor} ${item.physician} ${item.agentName} ${item.invoiceComment}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [payload, severityFilter, contractorFilter, agentFilter, searchQuery]);

  const chartData = useMemo(() => {
    const list = groupTab === 'contractor'
      ? (payload?.summary?.byContractor || [])
      : (payload?.summary?.byAgent || []);
    return list
      .filter((g) => g.rejected > 0 || g.pending > 0 || g.inProgress > 0 || g.bottlenecks > 0)
      .slice(0, 8)
      .map((g) => {
        const label = groupTab === 'contractor' ? (g.contractor || 'Unassigned') : (g.agent || 'Unassigned');
        const openCount = (g.pending || 0) + (g.inProgress || 0);
        const total = (g.rejected || 0) + openCount;
        return {
          name: label,
          fullName: label,
          Rejected: g.rejected || 0,
          Open: openCount,
          Pending: g.pending || 0,
          InProgress: g.inProgress || 0,
          total,
        };
      });
  }, [payload, groupTab]);

  const summary = payload?.summary;
  const chartHeight = Math.max(260, chartData.length * 46 + 28);
  const axisColor = isDark ? '#E7F0ED' : '#1E293B';
  const gridColor = isDark ? '#1E3B33' : '#E2E8F0';

  return (
    <section className="space-y-6">
      {/* Sync status bar */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-4 border-b border-slate-200 dark:border-[#1E3B33]">
        <div className="flex items-center gap-3 flex-wrap text-[13px]">
          <span className="inline-flex items-center gap-1.5 text-slate-700 dark:text-[#E7F0ED] font-medium">
            <Clock className="w-4 h-4 text-brand-primary" />
            On-premises auto-sync: <span className="font-mono tabular-nums">{formatSyncTime(payload?.updatedAt)}</span>
          </span>
          {payload?.isStale && (
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md text-[13px] font-medium bg-amber-50 text-amber-900 border border-amber-300 dark:bg-amber-500/15 dark:text-[#FBBF24] dark:border-amber-500/40">
              <AlertTriangle className="w-3.5 h-3.5" />
              Stale (&gt;90m)
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => loadApprovals(true)}
          disabled={refreshing || loading}
          className="inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-md text-[13px] font-semibold bg-white dark:bg-[#142924] text-slate-800 dark:text-[#E7F0ED] border border-slate-200 dark:border-[#1E3B33] hover:bg-slate-50 dark:hover:bg-[#18322C] transition-colors cursor-pointer disabled:opacity-50"
          aria-label="Refresh insurance approvals data"
        >
          <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
          {refreshing ? 'Refreshing...' : 'Refresh'}
        </button>
      </div>

      {error && (
        <div className="p-4 rounded-lg bg-red-50 dark:bg-red-500/15 border border-red-200 dark:border-red-500/40 text-red-900 dark:text-[#FCA5A5] text-[13px] font-medium flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="h-24 rounded-lg bg-slate-100 dark:bg-[#142924] animate-pulse" />
          ))}
        </div>
      ) : !payload || !summary ? (
        <div className="p-10 rounded-lg bg-white dark:bg-[#142924] border border-slate-200 dark:border-[#1E3B33] text-center">
          <ShieldAlert className="w-8 h-8 text-slate-500 dark:text-[#9FB3AC] mx-auto mb-3" />
          <p className="text-[14px] font-semibold text-slate-900 dark:text-[#E7F0ED]">
            No insurance approvals snapshot synced yet
          </p>
          <p className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mt-1">
            Data populates automatically from the on-premises hospital Python sync runner.
          </p>
        </div>
      ) : (
        <>
          {/* Plain Figure Row */}
          <div className="bg-white dark:bg-[#142924] border border-slate-200 dark:border-[#1E3B33] rounded-lg grid grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 dark:divide-[#1E3B33]">
            <div className="p-4">
              <div className="text-[13px] font-medium text-slate-600 dark:text-[#9FB3AC]">Blocked patients</div>
              <div className="mt-1.5 flex items-baseline gap-2">
                <span className="text-[26px] font-semibold tabular-nums text-red-700 dark:text-[#FCA5A5] leading-tight">
                  {summary.patientsWithBottlenecks}
                </span>
                <span className="text-[13px] text-slate-600 dark:text-[#9FB3AC] tabular-nums">
                  / {summary.totalPatients} tracked
                </span>
              </div>
            </div>

            <div className="p-4">
              <div className="text-[13px] font-medium text-slate-600 dark:text-[#9FB3AC]">Rejected requests</div>
              <div className="mt-1.5 flex items-baseline gap-2">
                <span className="text-[26px] font-semibold tabular-nums text-slate-900 dark:text-[#E7F0ED] leading-tight">
                  {summary.totalRejected}
                </span>
                <span className="text-[13px] text-slate-600 dark:text-[#9FB3AC] tabular-nums">
                  of {summary.totalRequests} total
                </span>
              </div>
            </div>

            <div className="p-4">
              <div className="text-[13px] font-medium text-slate-600 dark:text-[#9FB3AC]">Pending / in progress</div>
              <div className="mt-1.5 flex items-baseline gap-2 flex-wrap">
                <span className="text-[26px] font-semibold tabular-nums text-amber-800 dark:text-[#FBBF24] leading-tight">
                  {summary.totalPending + summary.totalInProgress}
                </span>
                <span className="text-[13px] text-slate-600 dark:text-[#9FB3AC] tabular-nums">
                  ({summary.totalPending} pend · {summary.totalInProgress} active)
                </span>
              </div>
            </div>

            <div className="p-4">
              <div className="text-[13px] font-medium text-slate-600 dark:text-[#9FB3AC]">Need post-admission update</div>
              <div className="mt-1.5 flex items-baseline gap-2">
                <span className="text-[26px] font-semibold tabular-nums text-slate-900 dark:text-[#10B981] leading-tight">
                  {summary.needUpdateCount}
                </span>
                <span className="text-[13px] text-slate-600 dark:text-[#9FB3AC] tabular-nums">
                  {summary.totalClosed} closed
                </span>
              </div>
            </div>
          </div>

          {/* Bottleneck Breakdown Chart & Filter Chips */}
          {chartData.length > 0 && (
            <div className="p-5 rounded-lg bg-white dark:bg-[#142924] border border-slate-200 dark:border-[#1E3B33]">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-4">
                <div>
                  <h4 className="text-[15px] font-semibold text-slate-900 dark:text-[#E7F0ED]">
                    Bottlenecks by {groupTab === 'contractor' ? 'insurance contractor' : 'approval agent'}
                  </h4>
                  <p className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mt-0.5">
                    Select a contractor or agent below to filter the table
                  </p>
                </div>
                <div className="inline-flex rounded-md p-0.5 bg-slate-100 dark:bg-[#0F201C] border border-slate-200 dark:border-[#1E3B33]">
                  <button
                    type="button"
                    onClick={() => setGroupTab('contractor')}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[13px] font-semibold cursor-pointer transition-colors ${
                      groupTab === 'contractor'
                        ? 'bg-brand-primary text-white dark:text-[#062019]'
                        : 'text-slate-700 dark:text-[#9FB3AC]'
                    }`}
                  >
                    <Building2 className="w-3.5 h-3.5" />
                    Contractors
                  </button>
                  <button
                    type="button"
                    onClick={() => setGroupTab('agent')}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[13px] font-semibold cursor-pointer transition-colors ${
                      groupTab === 'agent'
                        ? 'bg-brand-primary text-white dark:text-[#062019]'
                        : 'text-slate-700 dark:text-[#9FB3AC]'
                    }`}
                  >
                    <UserCheck className="w-3.5 h-3.5" />
                    Agents
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-4 text-[13px] text-slate-600 dark:text-[#9FB3AC] mb-3">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-3 h-3 rounded-sm bg-[#EF4444] inline-block" />
                  Rejected
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-3 h-3 rounded-sm bg-[#10B981] inline-block" />
                  Open (pending &amp; in progress)
                </span>
              </div>

              <div className="w-full" style={{ height: chartHeight }}>
                <ResponsiveContainer width="100%" height={chartHeight}>
                  <BarChart
                    data={chartData}
                    layout="vertical"
                    margin={{ top: 6, right: 44, left: 6, bottom: 6 }}
                    barSize={18}
                  >
                    <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke={gridColor} />
                    <XAxis
                      type="number"
                      allowDecimals={false}
                      tick={{ fontSize: 13, fill: axisColor }}
                      axisLine={{ stroke: gridColor }}
                      tickLine={false}
                    />
                    <YAxis
                      type="category"
                      dataKey="fullName"
                      width={195}
                      interval={0}
                      axisLine={false}
                      tickLine={false}
                      tick={(props: any) => {
                        const { x, y, payload: tickPayload } = props;
                        const lines = wrapTwoLines(tickPayload?.value || '', 24);
                        return (
                          <g transform={`translate(${x},${y})`}>
                            <text
                              x={-6}
                              y={0}
                              textAnchor="end"
                              fill={axisColor}
                              fontSize={13}
                              fontWeight={500}
                            >
                              {lines.length === 1 ? (
                                <tspan x={-6} dy="0.35em">{lines[0]}</tspan>
                              ) : (
                                <>
                                  <tspan x={-6} dy="-0.25em">{lines[0]}</tspan>
                                  <tspan x={-6} dy="1.2em">{lines[1]}</tspan>
                                </>
                              )}
                            </text>
                          </g>
                        );
                      }}
                    />
                    <Tooltip
                      cursor={{ fill: isDark ? 'rgba(16, 185, 129, 0.08)' : 'rgba(15, 23, 42, 0.04)' }}
                      content={({ active, payload: tipPayload }) => {
                        if (!active || !tipPayload || !tipPayload.length) return null;
                        const row = tipPayload[0].payload;
                        return (
                          <div className="bg-white dark:bg-[#0F201C] text-slate-900 dark:text-[#E7F0ED] px-3 py-2 rounded-md border border-slate-200 dark:border-[#1E3B33] text-[13px] space-y-1">
                            <div className="font-semibold">{row.fullName}</div>
                            <div className="font-mono tabular-nums text-slate-700 dark:text-[#9FB3AC]">
                              Rejected: <strong className="text-red-700 dark:text-[#FCA5A5]">{row.Rejected}</strong> · Pending: <strong>{row.Pending}</strong> · Active: <strong>{row.InProgress}</strong>
                            </div>
                          </div>
                        );
                      }}
                    />
                    <Bar dataKey="Rejected" stackId="a" fill="#EF4444" isAnimationActive={false} radius={[0, 0, 0, 0]}>
                      <LabelList
                        dataKey="total"
                        position="right"
                        content={(props: any) => {
                          const { x = 0, y = 0, width = 0, height = 0, index } = props;
                          const row = chartData[index];
                          if (!row || row.Open > 0 || row.total <= 0) return null;
                          return (
                            <text
                              x={Number(x) + Number(width) + 8}
                              y={Number(y) + Number(height) / 2 + 4}
                              fill={axisColor}
                              fontSize={13}
                              fontWeight={600}
                            >
                              {row.total}
                            </text>
                          );
                        }}
                      />
                    </Bar>
                    <Bar dataKey="Open" stackId="a" fill="#10B981" isAnimationActive={false} radius={[0, 4, 4, 0]}>
                      <LabelList
                        dataKey="total"
                        position="right"
                        fill={axisColor}
                        fontSize={13}
                        fontWeight={600}
                        offset={8}
                      />
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>

              <div className="flex flex-wrap gap-2 mt-4">
                {chartData.map((row) => {
                  const isActive = groupTab === 'contractor'
                    ? contractorFilter === row.fullName
                    : agentFilter === row.fullName;
                  return (
                    <button
                      key={row.fullName}
                      type="button"
                      onClick={() => {
                        if (groupTab === 'contractor') {
                          setContractorFilter(isActive ? '' : row.fullName);
                          setAgentFilter('');
                        } else {
                          setAgentFilter(isActive ? '' : row.fullName);
                          setContractorFilter('');
                        }
                      }}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-[13px] font-medium border transition-colors cursor-pointer max-w-full text-left break-words ${
                        isActive
                          ? 'bg-brand-primary text-white dark:text-[#062019] border-brand-primary'
                          : 'bg-slate-50 dark:bg-[#0F201C] text-slate-800 dark:text-[#E7F0ED] border-slate-200 dark:border-[#1E3B33] hover:border-brand-primary'
                      }`}
                    >
                      <span className="break-words">{row.fullName}</span>
                      <span className="font-mono text-[13px] shrink-0 opacity-85 tabular-nums">
                        {row.Rejected > 0 ? `${row.Rejected} rej` : `${row.Pending + row.InProgress} open`}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Filter Bar */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="flex items-center gap-2 flex-wrap">
              <Filter className="w-4 h-4 text-slate-500 dark:text-[#9FB3AC]" />
              {(
                [
                  { id: 'bottlenecks', label: `Bottlenecks (${summary.patientsWithBottlenecks})` },
                  { id: 'critical', label: 'Critical / rejected' },
                  { id: 'warning', label: 'Pending / active' },
                  { id: 'all', label: `All patients (${summary.totalPatients})` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setSeverityFilter(tab.id)}
                  className={`px-3 py-1.5 rounded-md text-[13px] font-semibold border transition-colors cursor-pointer ${
                    severityFilter === tab.id
                      ? 'bg-brand-primary text-white dark:text-[#062019] border-brand-primary'
                      : 'bg-white dark:bg-[#142924] text-slate-700 dark:text-[#E7F0ED] border-slate-200 dark:border-[#1E3B33] hover:bg-slate-50 dark:hover:bg-[#18322C]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
              {(contractorFilter || agentFilter) && (
                <button
                  type="button"
                  onClick={() => {
                    setContractorFilter('');
                    setAgentFilter('');
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-[13px] font-medium bg-slate-100 dark:bg-[#18322C] text-slate-800 dark:text-[#E7F0ED] border border-slate-200 dark:border-[#1E3B33] cursor-pointer max-w-full"
                >
                  <X className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">Clear {contractorFilter || agentFilter}</span>
                </button>
              )}
            </div>

            <div className="relative w-full md:w-72">
              <Search className="w-4 h-4 text-slate-500 dark:text-[#9FB3AC] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search patient, MRN, room, comment..."
                className="w-full pl-9 pr-3 py-2 rounded-md text-[13px] bg-white dark:bg-[#0F201C] border border-slate-300 dark:border-[#1E3B33] text-slate-900 dark:text-[#E7F0ED]"
              />
            </div>
          </div>

          {/* Patient Table */}
          <div className="rounded-lg bg-white dark:bg-[#142924] border border-slate-200 dark:border-[#1E3B33] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 dark:bg-[#142924] border-b border-slate-200 dark:border-[#1E3B33] text-[13px] font-semibold text-slate-600 dark:text-[#9FB3AC]">
                    <th className="py-3 px-4">Severity</th>
                    <th className="py-3 px-4">Room / patient</th>
                    <th className="py-3 px-4">Contractor &amp; agent</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Requests (rej / open / done)</th>
                    <th className="py-3 px-4">Invoice comment</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-[#1E3B33] text-[13px]">
                  {filteredItems.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-10 text-center text-slate-600 dark:text-[#9FB3AC]">
                        No approval records match the active filter.
                      </td>
                    </tr>
                  ) : (
                    filteredItems.map((item: InsuranceApprovalItem, idx) => (
                      <tr
                        key={`${item.mrn || item.room}-${idx}`}
                        onClick={() => onSelectPatientByMrn?.(item.mrn, item.room)}
                        className={`hover:bg-slate-50 dark:hover:bg-[#18322C] transition-colors ${
                          onSelectPatientByMrn ? 'cursor-pointer' : ''
                        }`}
                      >
                        <td className="py-3 px-4 whitespace-nowrap">
                          {item.severity === 'critical' ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-red-50 text-red-700 border border-red-200 dark:bg-red-500/15 dark:text-[#FCA5A5] dark:border-red-500/40 font-semibold">
                              <AlertCircle className="w-3.5 h-3.5" />
                              Critical
                            </span>
                          ) : item.severity === 'warning' ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50 text-amber-900 border border-amber-300 dark:bg-amber-500/15 dark:text-[#FBBF24] dark:border-amber-500/40 font-semibold">
                              <AlertTriangle className="w-3.5 h-3.5" />
                              Pending
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 border border-slate-200 dark:bg-[#18322C] dark:text-[#E7F0ED] dark:border-[#1E3B33] font-medium">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Clear
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-[#0F201C] border border-slate-200 dark:border-[#1E3B33] font-mono text-[13px] font-semibold text-slate-800 dark:text-[#10B981]">
                              {item.room || '—'}
                            </span>
                            <span className="font-semibold text-[14px] text-slate-900 dark:text-[#E7F0ED]">
                              {item.patientName || 'Unnamed'}
                            </span>
                          </div>
                          <div className="text-[13px] text-slate-600 dark:text-[#9FB3AC] font-mono mt-0.5">
                            MRN {item.mrn || '—'} · LOS {item.los}d{item.physician ? ` · Dr. ${item.physician}` : ''}
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-medium text-slate-900 dark:text-[#E7F0ED]">{item.contractor}</div>
                          {item.agentName && (
                            <div className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mt-0.5">
                              Agent: {item.agentName}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4">
                          <span className="text-slate-800 dark:text-[#E7F0ED] font-medium">
                            {formatApprovalStatusLabel(item.status)}
                          </span>
                          {item.uploadedApprovals > 0 && (
                            <div className="text-[13px] text-[#047857] dark:text-[#10B981] mt-0.5 tabular-nums">
                              {item.uploadedApprovals} uploaded
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap font-mono tabular-nums">
                          <span className={item.rejectedRequests > 0 ? 'text-red-700 dark:text-[#FCA5A5] font-semibold' : 'text-slate-600 dark:text-[#9FB3AC]'}>
                            {item.rejectedRequests} rej
                          </span>
                          <span className="text-slate-400 dark:text-[#9FB3AC] mx-1">/</span>
                          <span className={item.pendingRequests + item.inProgressRequests > 0 ? 'text-amber-800 dark:text-[#FBBF24] font-semibold' : 'text-slate-600 dark:text-[#9FB3AC]'}>
                            {item.pendingRequests + item.inProgressRequests} open
                          </span>
                          <span className="text-slate-400 dark:text-[#9FB3AC] mx-1">/</span>
                          <span className="text-slate-700 dark:text-[#E7F0ED]">{item.closedRequests} done</span>
                        </td>
                        <td className="py-3 px-4 max-w-xs">
                          <p className="text-slate-700 dark:text-[#9FB3AC] line-clamp-2" title={item.invoiceComment}>
                            {item.invoiceComment || '—'}
                          </p>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </section>
  );
};
