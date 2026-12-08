import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Clock,
  Download,
  FileWarning,
  Pause,
  Play,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { EmptyState } from './ui/EmptyState';

export interface DamaCaseItem {
  idMessage: string;
  cairoDate: string;
  dateTimeDisplay: string;
  timestampSec: number;
  patientName: string;
  mrn: string;
  rawBarcode?: string;
  location: string;
  damaType: 'Financial' | 'Personal';
  physician?: string;
  requestedBy?: string;
  phone?: string;
}

interface DamaDataResponse {
  damaDate: string;
  items: DamaCaseItem[];
  totalCount: number;
  financialCount: number;
  personalCount: number;
  paused?: boolean;
  updatedAt: string | null;
  sourceGroupId?: string;
}

interface DamaTrackingViewProps {
  onCountChange?: (count: number) => void;
}

type DamaFilter = 'all' | 'Financial' | 'Personal';

function formatRelativeSync(iso: string | null): string {
  if (!iso) return 'Not synced yet';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  return `${diffHr}h ago`;
}

export const DamaTrackingView: React.FC<DamaTrackingViewProps> = ({ onCountChange }) => {
  const [data, setData] = useState<DamaDataResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [downloading, setDownloading] = useState<boolean>(false);
  const [togglingPause, setTogglingPause] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState<DamaFilter>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');

  const fetchDamaData = useCallback(
    async (forceSync = false) => {
      if (forceSync) setRefreshing(true);
      else setLoading(true);
      setErrorMsg(null);
      try {
        const res = await fetch(forceSync ? '/api/dama/sync' : '/api/dama/data', {
          method: forceSync ? 'POST' : 'GET',
        });
        if (!res.ok) throw new Error('request_failed');
        const json: DamaDataResponse = await res.json();
        setData(json);
        onCountChange?.(Array.isArray(json.items) ? json.items.length : 0);
      } catch {
        setErrorMsg("Couldn't load DAMA cases. Try refreshing.");
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [onCountChange],
  );

  useEffect(() => {
    fetchDamaData(false);
  }, [fetchDamaData]);

  const handleDownloadSheet = async () => {
    setDownloading(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/reports/dama_refined');
      if (!res.ok) throw new Error('download_failed');
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const fileDate = data?.damaDate || new Date().toLocaleDateString('sv', { timeZone: 'Africa/Cairo' });
      a.download = `DAMA_Cases_${fileDate}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
    } catch {
      setErrorMsg("Couldn't generate the DAMA sheet. Try again.");
    } finally {
      setDownloading(false);
    }
  };

  const handleTogglePause = async () => {
    const nextPaused = !Boolean(data?.paused);
    setTogglingPause(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/dama/pause', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paused: nextPaused }),
      });
      if (!res.ok) throw new Error('pause_failed');
      const json: DamaDataResponse = await res.json();
      setData(json);
      onCountChange?.(Array.isArray(json.items) ? json.items.length : 0);
    } catch {
      setErrorMsg("Couldn't update DAMA tracking status. Try again.");
    } finally {
      setTogglingPause(false);
    }
  };

  const items = data?.items || [];
  const isPaused = Boolean(data?.paused);
  const financialCount = data?.financialCount ?? items.filter((i) => i.damaType === 'Financial').length;
  const personalCount = data?.personalCount ?? items.filter((i) => i.damaType === 'Personal').length;

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (typeFilter !== 'all' && item.damaType !== typeFilter) return false;
      if (q) {
        const hay = `${item.patientName} ${item.mrn} ${item.location} ${item.damaType}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, typeFilter, searchQuery]);

  return (
    <section className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-4 border-b border-slate-200 dark:border-[#1E3B33]">
        <div>
          <h3 className="text-lg font-bold text-slate-900 dark:text-[#E7F0ED] tracking-tight">
            DAMA Tracking
          </h3>
          <p className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mt-0.5 flex items-center gap-2 flex-wrap">
            <span>Daily log from WhatsApp group</span>
            <span aria-hidden="true">·</span>
            <span className="inline-flex items-center gap-1">
              <Clock className="w-3.5 h-3.5" />
              Resets at 11:59 PM Cairo
            </span>
            {data?.updatedAt && (
              <>
                <span aria-hidden="true">·</span>
                <span>Updated {formatRelativeSync(data.updatedAt)}</span>
              </>
            )}
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={handleDownloadSheet}
            disabled={downloading || loading}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-[13px] font-semibold bg-brand-primary hover:bg-brand-hover text-white dark:text-[#062019] disabled:opacity-50 transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            {downloading ? 'Preparing sheet...' : 'Download sheet'}
          </button>
          <button
            type="button"
            onClick={handleTogglePause}
            disabled={togglingPause || loading}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-[13px] font-medium border disabled:opacity-50 transition-colors cursor-pointer ${
              isPaused
                ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200 border-amber-200 dark:border-amber-800/60 hover:bg-amber-100 dark:hover:bg-amber-950/60'
                : 'bg-white dark:bg-[#142924] text-slate-800 dark:text-[#E7F0ED] border-slate-200 dark:border-[#1E3B33] hover:bg-slate-50 dark:hover:bg-[#18322C]'
            }`}
          >
            {isPaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
            {togglingPause ? 'Updating...' : isPaused ? 'Resume' : 'Pause'}
          </button>
          <button
            type="button"
            onClick={() => fetchDamaData(true)}
            disabled={refreshing || loading}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-[13px] font-medium bg-white dark:bg-[#142924] text-slate-800 dark:text-[#E7F0ED] border border-slate-200 dark:border-[#1E3B33] hover:bg-slate-50 dark:hover:bg-[#18322C] disabled:opacity-50 transition-colors cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            {refreshing ? 'Refreshing...' : 'Refresh'}
          </button>
        </div>
      </div>

      {isPaused && (
        <div
          role="status"
          className="px-4 py-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/50 text-amber-900 dark:text-amber-200 text-[13px]"
        >
          DAMA tracking is paused. New WhatsApp messages and alerts are held until you resume.
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="px-4 py-3 rounded-lg bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-500/30 text-rose-800 dark:text-rose-200 text-[13px] font-medium"
        >
          {errorMsg}
        </div>
      )}

      {/* Compact Metric Row */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="p-4 rounded-lg bg-white dark:bg-[#142924] border border-slate-200 dark:border-[#1E3B33]">
          <div className="text-[13px] font-medium text-slate-600 dark:text-[#9FB3AC]">Total today</div>
          <div className="mt-1 text-2xl font-semibold tabular-nums text-slate-900 dark:text-[#E7F0ED]">
            {items.length}
          </div>
        </div>
        <div className="p-4 rounded-lg bg-white dark:bg-[#142924] border border-slate-200 dark:border-[#1E3B33]">
          <div className="text-[13px] font-medium text-slate-600 dark:text-[#9FB3AC]">Financial</div>
          <div className="mt-1 text-2xl font-semibold tabular-nums text-amber-800 dark:text-amber-300">
            {financialCount}
          </div>
        </div>
        <div className="p-4 rounded-lg bg-white dark:bg-[#142924] border border-slate-200 dark:border-[#1E3B33]">
          <div className="text-[13px] font-medium text-slate-600 dark:text-[#9FB3AC]">Personal</div>
          <div className="mt-1 text-2xl font-semibold tabular-nums text-slate-900 dark:text-[#E7F0ED]">
            {personalCount}
          </div>
        </div>
      </div>

      {/* Controls */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="inline-flex rounded-md p-0.5 bg-slate-100 dark:bg-[#0F201C] border border-slate-200 dark:border-[#1E3B33] self-start">
          {(
            [
              { id: 'all', label: `All (${items.length})` },
              { id: 'Financial', label: `Financial (${financialCount})` },
              { id: 'Personal', label: `Personal (${personalCount})` },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setTypeFilter(tab.id)}
              className={`px-3 py-1.5 rounded text-[13px] font-medium transition-colors cursor-pointer ${
                typeFilter === tab.id
                  ? 'bg-white dark:bg-[#142924] text-slate-900 dark:text-[#E7F0ED] shadow-2xs'
                  : 'text-slate-600 dark:text-[#9FB3AC] hover:text-slate-900 dark:hover:text-[#E7F0ED]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="relative sm:w-72">
          <Search className="w-4 h-4 text-slate-500 dark:text-[#9FB3AC] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search name, MRN, or location"
            aria-label="Search DAMA cases"
            className="w-full pl-9 pr-8 py-2 rounded-md text-[13px] bg-white dark:bg-[#142924] border border-slate-200 dark:border-[#1E3B33] text-slate-900 dark:text-[#E7F0ED] placeholder:text-slate-500 dark:placeholder:text-[#9FB3AC] focus:outline-none focus:ring-2 focus:ring-brand-primary/30"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Clear search"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-800 dark:hover:text-[#E7F0ED] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Viewer Table */}
      {loading ? (
        <div className="h-48 rounded-lg bg-slate-100 dark:bg-[#142924] animate-pulse border border-slate-200 dark:border-[#1E3B33]" />
      ) : filteredItems.length === 0 ? (
        <div className="rounded-lg bg-white dark:bg-[#142924] border border-slate-200 dark:border-[#1E3B33]">
          <EmptyState
            icon={FileWarning}
            title={items.length === 0 ? 'No DAMA cases recorded today.' : 'No matching DAMA cases.'}
            description={
              items.length === 0
                ? 'Cases posted to the hospital DAMA WhatsApp group appear here automatically.'
                : 'Try adjusting the type filter or search term.'
            }
            action={
              items.length === 0
                ? { label: 'Refresh', onClick: () => fetchDamaData(true) }
                : {
                    label: 'Clear filters',
                    onClick: () => {
                      setTypeFilter('all');
                      setSearchQuery('');
                    },
                  }
            }
          />
        </div>
      ) : (
        <div className="rounded-lg bg-white dark:bg-[#142924] border border-slate-200 dark:border-[#1E3B33] overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[680px]">
              <thead>
                <tr className="bg-slate-50 dark:bg-[#0F201C] border-b border-slate-200 dark:border-[#1E3B33] text-[12px] font-semibold text-slate-600 dark:text-[#9FB3AC]">
                  <th className="py-3 px-4">Date &amp; time</th>
                  <th className="py-3 px-4">Patient name</th>
                  <th className="py-3 px-4">MRN</th>
                  <th className="py-3 px-4">Location</th>
                  <th className="py-3 px-4">DAMA type</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-[#1E3B33] text-[13px]">
                {filteredItems.map((item) => {
                  const isFinancial = item.damaType === 'Financial';
                  return (
                    <tr
                      key={item.idMessage}
                      className="hover:bg-slate-50 dark:hover:bg-[#18322C] transition-colors"
                    >
                      <td className="py-3 px-4 font-mono tabular-nums text-slate-700 dark:text-[#9FB3AC] whitespace-nowrap">
                        {item.dateTimeDisplay || item.cairoDate}
                      </td>
                      <td className="py-3 px-4 font-semibold text-slate-900 dark:text-[#E7F0ED]">
                        <div>{item.patientName}</div>
                        {item.physician && (
                          <div className="text-[12px] font-normal text-slate-500 dark:text-[#9FB3AC] mt-0.5">
                            Dr. {item.physician}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums text-slate-800 dark:text-[#E7F0ED] whitespace-nowrap">
                        {item.mrn || '—'}
                      </td>
                      <td className="py-3 px-4 text-slate-700 dark:text-[#E7F0ED]">
                        {item.location || '—'}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center px-2.5 py-0.5 rounded-md text-[12px] font-medium border ${
                            isFinancial
                              ? 'bg-amber-50 dark:bg-amber-950/35 text-amber-900 dark:text-amber-300 border-amber-200 dark:border-amber-500/35'
                              : 'bg-slate-100 dark:bg-[#0F201C] text-slate-800 dark:text-[#E7F0ED] border-slate-200 dark:border-[#1E3B33]'
                          }`}
                        >
                          {item.damaType}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
};

export default DamaTrackingView;
