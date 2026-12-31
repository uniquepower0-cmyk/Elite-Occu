import React, { useState, useMemo } from 'react';
import {
 TrendingUp,
 ChevronDown,
 ChevronUp,
 Calendar,
 AlertCircle,
 Clock,
 Building2,
 CheckCircle2,
 History
} from 'lucide-react';
import {
 ResponsiveContainer,
 ComposedChart,
 Bar,
 Line,
 XAxis,
 YAxis,
 CartesianGrid,
 Tooltip,
 Legend,
 Cell
} from 'recharts';
import {
 CumulativeBedData,
 useCumulativeBedHistory
} from '../hooks/useCumulativeOccupancy';

interface CumulativeOccupancyPanelProps {
 data: CumulativeBedData | null;
 loading: boolean;
 error: string | null;
}

export const CumulativeOccupancyPanel: React.FC<CumulativeOccupancyPanelProps> = ({
 data,
 loading,
 error
}) => {
 const [isOpen, setIsOpen] = useState(false);
 const [activeTab, setActiveTab] = useState<'trend' | 'history'>('trend');
 const { history, loading: historyLoading } = useCumulativeBedHistory(isOpen);

 // Compute daily chart points with running cumulative rate
 const chartData = useMemo(() => {
 if (!data || !data.days || data.days.length === 0) return [];

 let runningPtDays = 0;
 let runningBedDays = 0;

 return data.days.map((d) => {
 const dailyInpatientPct = d.inpatientCapacity > 0
 ? Math.round((d.inpatientOccupied / d.inpatientCapacity) * 1000) / 10
 : 0;
 
 runningPtDays += (d.inpatientOccupied || 0);
 runningBedDays += (d.inpatientCapacity || 0);

 const runningRate = runningBedDays > 0
 ? Math.round((runningPtDays / runningBedDays) * 1000) / 10
 : 0;

 const dayNum = d.date.split('-')[2] || d.date;

 return {
 date: d.date,
 dayLabel: `Day ${parseInt(dayNum, 10)}`,
 dailyOccupied: d.inpatientOccupied,
 dailyCapacity: d.inpatientCapacity,
 dailyRate: dailyInpatientPct,
 cumulativeRate: runningRate,
 isProvisional: d.source === 'provisional',
 source: d.source,
 };
 });
 }, [data]);

 if (error) {
 return (
 <div className="bg-amber-50 border border-amber-200 rounded-lg p-4 text-[13px] text-amber-800 flex items-center gap-2">
 <AlertCircle className="w-4 h-4 shrink-0 text-amber-600" />
 <span>Cumulative occupancy data notice: {error}</span>
 </div>
 );
 }

 return (
 <div className="surface-card rounded-xl overflow-hidden transition-colors">
 {/* Header bar / Toggle */}
 <div
 onClick={() => setIsOpen(!isOpen)}
 className="px-5 py-4 flex items-center justify-between cursor-pointer hover:bg-black/[0.02] dark:hover:bg-white/[0.02] transition-colors select-none"
 >
 <div className="flex items-center gap-3">
 <TrendingUp className="w-4 h-4 text-[var(--accent-text)] shrink-0" strokeWidth={1.5} />
 <div>
 <div className="flex items-center gap-2.5 flex-wrap">
 <span className="text-[14px] font-medium text-[var(--text-primary)]">
 Month-to-date cumulative occupancy
 </span>
 {data?.includesProvisional && (
 <span className="inline-flex items-center gap-1.5 text-[12px] font-mono text-[var(--accent-text)]">
 <span className="w-1.5 h-1.5 rounded-full bg-[var(--brand-accent)]" />
 Live provisional today
 </span>
 )}
 {data?.isFinalized && (
 <span className="inline-flex items-center gap-1 text-[12px] font-mono text-[var(--text-muted)]">
 <CheckCircle2 className="w-3.5 h-3.5" strokeWidth={1.5} />
 Finalized month
 </span>
 )}
 </div>
 <p className="text-[12px] text-[var(--text-muted)] mt-0.5 tabular-nums">
 {data ? (
 <>
 Inpatient <strong className="font-medium text-[var(--accent-text)]">{data.inpatient.rate.toFixed(1)}%</strong> ({data.inpatient.patientDays.toLocaleString()} patient-days) · Total hospital <strong className="font-medium text-[var(--text-secondary)]">{data.total.rate.toFixed(1)}%</strong> · {data.daysRecorded} of {data.daysInMonth} days recorded
 </>
 ) : (
 'Loading cumulative daily metrics'
 )}
 </p>
 </div>
 </div>

 <div className="flex items-center gap-2 shrink-0">
 <span className="text-[12px] font-medium text-[var(--text-secondary)] whitespace-nowrap">
 {isOpen ? 'Hide details' : 'Show details'}
 </span>
 {isOpen ? (
 <ChevronUp className="w-4 h-4 text-[var(--text-muted)]" strokeWidth={1.5} />
 ) : (
 <ChevronDown className="w-4 h-4 text-[var(--text-muted)]" strokeWidth={1.5} />
 )}
 </div>
 </div>

 {/* Expandable Content */}
 {isOpen && (
 <div className="border-t border-slate-200/80 dark:border-emerald-500/20 p-5 bg-[#f8fafc] dark:bg-[#0b1815]">
 {/* Sub Navigation */}
 <div className="flex items-center justify-between mb-4">
 <div className="flex items-center gap-1 bg-slate-100 dark:bg-[#142924] p-1 rounded-lg border border-slate-200/60 dark:border-emerald-500/15">
 <button
 onClick={() => setActiveTab('trend')}
 className={`px-3 py-1.5 rounded-lg text-[13px] font-bold transition cursor-pointer ${
 activeTab === 'trend'
 ? 'bg-white dark:bg-[#0f201c] text-slate-800 dark:text-slate-100 '
 : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
 }`}
 >
 Current Month Daily Trend
 </button>
 <button
 onClick={() => setActiveTab('history')}
 className={`px-3 py-1.5 rounded-lg text-[13px] font-bold transition cursor-pointer flex items-center gap-1.5 ${
 activeTab === 'history'
 ? 'bg-white dark:bg-[#0f201c] text-slate-800 dark:text-slate-100 '
 : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
 }`}
 >
 <History className="w-3.5 h-3.5" />
 Past Months History ({history.length})
 </button>
 </div>

 {/* Quick KPI summary badges */}
 {data && (
 <div className="hidden sm:flex items-center gap-3 text-[13px]">
 <div className="bg-white px-3 py-1.5 rounded-lg border border-slate-200 ">
 <span className="text-slate-400 text-[13px] font-bold block">Inpatient Bed-Days</span>
 <span className="font-bold text-slate-800">{data.inpatient.patientDays} / {data.inpatient.bedDays}</span>
 </div>
 <div className="bg-white px-3 py-1.5 rounded-lg border border-slate-200 ">
 <span className="text-slate-400 text-[13px] font-bold block">Missing Days</span>
 <span className={`font-bold ${data.missingDays.length > 0 ? 'text-amber-600' : 'text-slate-800'}`}>
 {data.missingDays.length}
 </span>
 </div>
 </div>
 )}
 </div>

 {activeTab === 'trend' ? (
 <div>
 {chartData.length === 0 ? (
 <div className="h-64 flex flex-col items-center justify-center text-slate-400 text-[13px]">
 <Calendar className="w-8 h-8 mb-2 opacity-50" />
 No daily census records captured for this month yet.
 </div>
 ) : (
 <div className="w-full h-72 pb-3">
 <ResponsiveContainer width="100%" height="100%">
 <ComposedChart data={chartData} margin={{ top: 10, right: 20, left: 0, bottom: 20 }}>
 <CartesianGrid strokeDasharray="3 3" stroke="rgba(148, 163, 184, 0.25)" />
 <XAxis
 dataKey="dayLabel"
 tick={{ fontSize: 13, fill: '#94a3b8' }}
 stroke="rgba(148, 163, 184, 0.35)"
 />
 <YAxis
 unit="%"
 domain={[0, 100]}
 tick={{ fontSize: 13, fill: '#94a3b8' }}
 stroke="rgba(148, 163, 184, 0.35)"
 />
 <Tooltip
 content={({ active, payload }) => {
 if (active && payload && payload.length) {
 const p = payload[0].payload;
 return (
 <div className="bg-slate-900 text-white p-3 rounded-lg text-[13px] space-y-1 border border-slate-800">
 <div className="font-bold border-b border-slate-700 pb-1 flex items-center justify-between gap-3">
 <span>{p.date}</span>
 {p.isProvisional && (
 <span className="text-amber-400 text-[13px] font-semibold">Provisional (Live)</span>
 )}
 {p.source === 'backfill' && (
 <span className="text-slate-600 text-[13px] font-semibold">Backfilled</span>
 )}
 </div>
 <div className="text-slate-300">
 Daily Inpatient Occupied: <strong className="text-white">{p.dailyOccupied} / {p.dailyCapacity}</strong>
 </div>
 <div className="text-emerald-400 font-semibold">
 Daily Inpatient Rate: {p.dailyRate}%
 </div>
 <div className="text-slate-600 font-bold pt-1 border-t border-slate-800">
 Running Cumulative MTD: {p.cumulativeRate}%
 </div>
 </div>
 );
 }
 return null;
 }}
 />
 <Legend
 verticalAlign="top"
 height={36}
 formatter={(val) => <span className="text-[13px] font-semibold text-slate-700 dark:text-slate-200">{val}</span>}
 />
 <Bar
 name="Daily Inpatient Rate (%)"
 dataKey="dailyRate"
 fill="#059669"
 radius={[6, 6, 0, 0]}
 barSize={18}
 >
 {chartData.map((entry, index) => (
 <Cell
 key={`cell-${index}`}
 fill={entry.isProvisional ? '#0284c7' : (entry.source === 'backfill' ? '#818cf8' : '#059669')}
 opacity={entry.isProvisional ? 0.85 : 0.9}
 />
 ))}
 </Bar>
 <Line
 name="Running Cumulative MTD Rate (%)"
 type="monotone"
 dataKey="cumulativeRate"
 stroke="#4f46e5"
 strokeWidth={2.5}
 dot={{ r: 3, fill: '#4f46e5' }}
 activeDot={{ r: 6 }}
 />
 </ComposedChart>
 </ResponsiveContainer>
 <div className="flex flex-wrap items-center justify-center gap-6 mt-2 text-[13px] text-slate-500 dark:text-slate-300">
 <span className="flex items-center gap-1.5">
 <span className="w-3 h-3 rounded-xs bg-[#059669]" /> Official Closed Day
 </span>
 <span className="flex items-center gap-1.5">
 <span className="w-3 h-3 rounded-xs bg-[#0284c7]" /> Today Provisional (Live)
 </span>
 <span className="flex items-center gap-1.5">
 <span className="w-3 h-3 rounded-xs bg-[#818cf8]" /> Snapshot Backfill
 </span>
 <span className="flex items-center gap-1.5">
 <span className="w-3 h-1 bg-[#4f46e5]" /> Running MTD Rate
 </span>
 </div>
 </div>
 )}
 </div>
 ) : (
 <div className="overflow-x-auto">
 {history.length === 0 ? (
 <div className="py-12 text-center text-[13px] text-slate-400">
 <History className="w-8 h-8 mx-auto mb-2 opacity-50" />
 No finalized historical months saved yet. Completed months will appear here locked automatically at the end of each month.
 </div>
 ) : (
 <table className="w-full text-left text-[13px] border-collapse">
 <thead>
 <tr className="border-b border-slate-200 text-slate-400 text-[13px] font-bold">
 <th className="py-2.5 px-3">Month</th>
 <th className="py-2.5 px-3">Inpatient Rate</th>
 <th className="py-2.5 px-3">Total Hospital Rate</th>
 <th className="py-2.5 px-3">Inpatient Pt-Days</th>
 <th className="py-2.5 px-3">Days Recorded</th>
 <th className="py-2.5 px-3">Finalized At</th>
 </tr>
 </thead>
 <tbody className="divide-y divide-slate-100">
 {history.map((row: any) => (
 <tr key={row.month} className="hover:bg-slate-50/80 transition font-medium">
 <td className="py-2.5 px-3 font-bold text-slate-800">
 {row.month ? String(row.month).slice(0, 7) : '—'}
 </td>
 <td className="py-2.5 px-3 font-bold text-emerald-700">
 {row.inpatient_rate}%
 </td>
 <td className="py-2.5 px-3 text-slate-700">
 {row.total_rate}%
 </td>
 <td className="py-2.5 px-3 text-slate-600">
 {row.inpatient_patient_days} / {row.inpatient_bed_days}
 </td>
 <td className="py-2.5 px-3 text-slate-600">
 {row.days_recorded} / {row.days_in_month}
 </td>
 <td className="py-2.5 px-3 text-slate-400 text-[13px]">
 {row.finalized_at ? new Date(row.finalized_at).toLocaleDateString() : '—'}
 </td>
 </tr>
 ))}
 </tbody>
 </table>
 )}
 </div>
 )}
 </div>
 )}
 </div>
 );
};
