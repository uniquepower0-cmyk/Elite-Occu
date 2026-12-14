import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  Download,
  Pause,
  Play,
  RefreshCw,
  Search,
  Activity,
} from 'lucide-react';

export interface OrToRoomTransferItem {
  id: string;
  name: string;
  mrn?: string;
  fromRoom: string;
  toRoom: string;
  roomType: 'ICU' | 'Ordinary Room';
  physician?: string;
  contractor?: string;
  transferTime: string;
  source?: 'bridge' | 'vercel' | 'cloudflare';
  status?: 'sent' | 'paused' | 'dry_run';
}

interface OrToRoomTransfersViewProps {
  transfers: OrToRoomTransferItem[];
  paused: boolean;
  isTogglingPause: boolean;
  isDownloading: boolean;
  onTogglePause: () => Promise<void>;
  onDownloadExcel: () => Promise<void>;
  onRefresh: () => Promise<void>;
}

type DestinationFilter = 'all' | 'ICU' | 'Ordinary Room';

export const OrToRoomTransfersView: React.FC<OrToRoomTransfersViewProps> = ({
  transfers,
  paused,
  isTogglingPause,
  isDownloading,
  onTogglePause,
  onDownloadExcel,
  onRefresh,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [unitFilter, setUnitFilter] = useState<DestinationFilter>('all');
  const [isRefreshing, setIsRefreshing] = useState(false);

  const stats = useMemo(() => {
    const icuCount = transfers.filter((t) => t.roomType === 'ICU').length;
    const ordinaryCount = transfers.length - icuCount;
    return { total: transfers.length, icuCount, ordinaryCount };
  }, [transfers]);

  const filteredTransfers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return transfers.filter((t) => {
      if (unitFilter !== 'all' && t.roomType !== unitFilter) return false;
      if (!q) return true;
      return (
        (t.name || '').toLowerCase().includes(q) ||
        (t.mrn || '').toLowerCase().includes(q) ||
        (t.fromRoom || '').toLowerCase().includes(q) ||
        (t.toRoom || '').toLowerCase().includes(q) ||
        (t.physician || '').toLowerCase().includes(q) ||
        (t.contractor || '').toLowerCase().includes(q)
      );
    });
  }, [transfers, unitFilter, searchQuery]);

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setIsRefreshing(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Control Bar */}
      <div className="bg-white dark:bg-[#0F241E] border border-slate-200 dark:border-[#1E3B33] rounded-lg p-4">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 p-2 rounded-md bg-slate-100 dark:bg-[#143028] text-slate-700 dark:text-[#C8DCD5] border border-slate-200 dark:border-[#1E3B33]">
              <Activity className="w-4 h-4" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 className="text-[15px] font-semibold text-slate-900 dark:text-[#EAF3F0]">
                  OR to Room WhatsApp Dispatch
                </h2>
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[12px] font-medium border ${
                    paused
                      ? 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-200 dark:border-amber-800/60'
                      : 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-200 dark:border-emerald-800/60'
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      paused ? 'bg-[#F59E0B]' : 'bg-[#10B981]'
                    }`}
                  />
                  {paused ? 'Dispatch paused' : 'Dispatch active'}
                </span>
              </div>
              <p className="text-[12.5px] text-slate-600 dark:text-[#9FB3AC] mt-1">
                Tracks patients moving from Operating Room / Recovery into Ordinary Rooms or ICU via automated sync (manual Excel uploads are excluded).
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onTogglePause}
              disabled={isTogglingPause}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-md text-[13px] font-medium border transition-colors disabled:opacity-60 ${
                paused
                  ? 'bg-emerald-700 hover:bg-emerald-800 text-white border-emerald-700'
                  : 'bg-amber-50 hover:bg-amber-100 text-amber-900 border-amber-300 dark:bg-amber-950/50 dark:hover:bg-amber-950/80 dark:text-amber-200 dark:border-amber-700/70'
              }`}
            >
              {paused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
              {isTogglingPause
                ? 'Updating...'
                : paused
                  ? 'Resume OR → Room Alerts'
                  : 'Pause OR → Room Alerts'}
            </button>

            <button
              type="button"
              onClick={onDownloadExcel}
              disabled={isDownloading}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md text-[13px] font-medium bg-slate-900 hover:bg-slate-800 dark:bg-[#194035] dark:hover:bg-[#1F4E41] text-white border border-slate-900 dark:border-[#265D4E] transition-colors disabled:opacity-60"
            >
              <Download className="w-3.5 h-3.5" />
              {isDownloading ? 'Preparing Sheet...' : 'Download Refined Sheet'}
            </button>

            <button
              type="button"
              onClick={handleRefresh}
              disabled={isRefreshing}
              title="Refresh OR to Room log"
              className="inline-flex items-center justify-center p-2 rounded-md border border-slate-200 dark:border-[#1E3B33] bg-white dark:bg-[#0B1B16] text-slate-600 dark:text-[#9FB3AC] hover:text-slate-900 dark:hover:text-white hover:bg-slate-50 dark:hover:bg-[#132C25] transition-colors disabled:opacity-50"
            >
              <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>
      </div>

      {/* Compact Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="bg-white dark:bg-[#0F241E] border border-slate-200 dark:border-[#1E3B33] rounded-lg px-4 py-3">
          <div className="text-[12px] font-medium text-slate-500 dark:text-[#9FB3AC]">
            Total OR → Room Today
          </div>
          <div className="text-[22px] font-semibold text-slate-900 dark:text-[#EAF3F0] mt-0.5 tabular-nums">
            {stats.total}
          </div>
        </div>
        <div className="bg-white dark:bg-[#0F241E] border border-slate-200 dark:border-[#1E3B33] rounded-lg px-4 py-3">
          <div className="text-[12px] font-medium text-slate-500 dark:text-[#9FB3AC]">
            Transferred to ICU
          </div>
          <div className="text-[22px] font-semibold text-rose-700 dark:text-rose-300 mt-0.5 tabular-nums">
            {stats.icuCount}
          </div>
        </div>
        <div className="bg-white dark:bg-[#0F241E] border border-slate-200 dark:border-[#1E3B33] rounded-lg px-4 py-3">
          <div className="text-[12px] font-medium text-slate-500 dark:text-[#9FB3AC]">
            Transferred to Ordinary Room
          </div>
          <div className="text-[22px] font-semibold text-slate-800 dark:text-[#C8DCD5] mt-0.5 tabular-nums">
            {stats.ordinaryCount}
          </div>
        </div>
      </div>

      {/* Filter & Table Card */}
      <div className="bg-white dark:bg-[#0F241E] border border-slate-200 dark:border-[#1E3B33] rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 dark:border-[#1E3B33] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-center gap-1.5">
            {(['all', 'ICU', 'Ordinary Room'] as DestinationFilter[]).map((opt) => (
              <button
                key={opt}
                type="button"
                onClick={() => setUnitFilter(opt)}
                className={`px-3 py-1.5 rounded-md text-[12.5px] font-medium transition-colors border ${
                  unitFilter === opt
                    ? 'bg-slate-900 text-white border-slate-900 dark:bg-[#194035] dark:text-[#EAF3F0] dark:border-[#265D4E]'
                    : 'bg-white dark:bg-[#0B1B16] text-slate-600 dark:text-[#9FB3AC] border-slate-200 dark:border-[#1E3B33] hover:bg-slate-50 dark:hover:bg-[#132C25]'
                }`}
              >
                {opt === 'all' ? `All (${stats.total})` : opt === 'ICU' ? `ICU (${stats.icuCount})` : `Ordinary Room (${stats.ordinaryCount})`}
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-72">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search patient, MRN, room, doctor..."
              className="w-full pl-8 pr-3 py-1.5 text-[13px] rounded-md border border-slate-200 dark:border-[#1E3B33] bg-slate-50 dark:bg-[#0B1B16] text-slate-900 dark:text-[#EAF3F0] placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-slate-400 dark:focus:ring-[#2A6252]"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-[#DDEBF7]/70 dark:bg-[#143028] border-b border-slate-200 dark:border-[#1E3B33] text-[12px] font-semibold text-slate-700 dark:text-[#C8DCD5]">
                <th className="py-2.5 px-3.5 w-10 text-center">#</th>
                <th className="py-2.5 px-3.5">Patient</th>
                <th className="py-2.5 px-3.5">MRN</th>
                <th className="py-2.5 px-3.5">Movement</th>
                <th className="py-2.5 px-3.5">Destination</th>
                <th className="py-2.5 px-3.5">Physician</th>
                <th className="py-2.5 px-3.5">Contractor</th>
                <th className="py-2.5 px-3.5">Time</th>
                <th className="py-2.5 px-3.5 text-center">WhatsApp</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-[#1E3B33] text-[13px]">
              {filteredTransfers.length === 0 ? (
                <tr>
                  <td
                    colSpan={9}
                    className="py-10 px-4 text-center text-slate-500 dark:text-[#9FB3AC]"
                  >
                    {transfers.length === 0
                      ? 'No OR to Room / ICU transfers recorded yet today.'
                      : 'No transfers match your current filter.'}
                  </td>
                </tr>
              ) : (
                filteredTransfers.map((t, idx) => (
                  <tr
                    key={t.id || `${t.name}-${t.toRoom}-${idx}`}
                    className="hover:bg-slate-50/80 dark:hover:bg-[#132C25]/70 transition-colors"
                  >
                    <td className="py-2.5 px-3.5 text-center text-slate-500 dark:text-[#9FB3AC] tabular-nums">
                      {idx + 1}
                    </td>
                    <td className="py-2.5 px-3.5 font-medium text-slate-900 dark:text-[#EAF3F0]">
                      {t.name}
                    </td>
                    <td className="py-2.5 px-3.5 text-slate-600 dark:text-[#9FB3AC] tabular-nums">
                      {t.mrn && !/^unknown-/i.test(t.mrn) ? t.mrn : '—'}
                    </td>
                    <td className="py-2.5 px-3.5 whitespace-nowrap">
                      <span className="inline-flex items-center gap-1.5 font-medium text-slate-800 dark:text-[#D9EAE4]">
                        <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-[#143028] text-[12px]">
                          {t.fromRoom || 'OR'}
                        </span>
                        <ArrowRight className="w-3.5 h-3.5 text-slate-400" />
                        <span className="px-1.5 py-0.5 rounded bg-[#DDEBF7] dark:bg-[#194035] text-slate-900 dark:text-[#EAF3F0] text-[12px]">
                          {t.toRoom}
                        </span>
                      </span>
                    </td>
                    <td className="py-2.5 px-3.5 whitespace-nowrap">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded text-[11.5px] font-medium border ${
                          t.roomType === 'ICU'
                            ? 'bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-950/40 dark:text-rose-200 dark:border-rose-800/60'
                            : 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-[#143028] dark:text-[#C8DCD5] dark:border-[#1E3B33]'
                        }`}
                      >
                        {t.roomType}
                      </span>
                    </td>
                    <td className="py-2.5 px-3.5 text-slate-700 dark:text-[#C8DCD5]">
                      {t.physician || '—'}
                    </td>
                    <td className="py-2.5 px-3.5 text-slate-600 dark:text-[#9FB3AC]">
                      {t.contractor || 'Cash / Self-Pay'}
                    </td>
                    <td className="py-2.5 px-3.5 text-slate-600 dark:text-[#9FB3AC] whitespace-nowrap tabular-nums">
                      {t.transferTime || '—'}
                    </td>
                    <td className="py-2.5 px-3.5 text-center whitespace-nowrap">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded text-[11.5px] font-medium ${
                          t.status === 'paused'
                            ? 'bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-200'
                            : 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200'
                        }`}
                      >
                        {t.status === 'paused' ? 'Paused' : t.status === 'dry_run' ? 'Dry Run' : 'Sent'}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
