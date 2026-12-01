import React, { useState, useEffect, useMemo } from 'react';
import { 
  Calendar, 
  FileSpreadsheet, 
  Download, 
  RefreshCw, 
  Clock, 
  Activity, 
  CheckCircle2, 
  AlertCircle, 
  Search, 
  Camera,
  Database,
  Building2,
  Trash2,
  AlertTriangle
} from 'lucide-react';
import { useToast } from '../context/ToastContext';
import { EmptyState } from './ui/EmptyState';
import { ErrorBanner } from './ui/ErrorBanner';
import { TableSkeleton } from './ui/TableSkeleton';
import { VipBadge } from './ui/VipBadge';

interface ORHistoryViewProps {
  onNotify?: (msg: string) => void;
  refreshTrigger?: number;
  isVipFn?: (name?: string | null) => boolean;
}

const REGEX_YMD = /^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})$/;
const REGEX_DMY = /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/;

/**
 * Format any date string to standard DD-MM-YYYY (day first, month second, year third)
 */
export const formatDateDDMMYYYY = (dateStr: string | null | undefined): string => {
  if (!dateStr) return '';
  const s = String(dateStr).trim();
  if (!s) return '';

  // 1. Check YYYY-MM-DD or YYYY/MM/DD
  const ymdMatch = s.match(REGEX_YMD);
  if (ymdMatch) {
    const yr = ymdMatch[1];
    const mo = String(parseInt(ymdMatch[2], 10)).padStart(2, '0');
    const dy = String(parseInt(ymdMatch[3], 10)).padStart(2, '0');
    return `${dy}-${mo}-${yr}`;
  }

  // 2. Check DD-MM-YYYY or MM-DD-YYYY or DD/MM/YYYY
  const dmyMatch = s.match(REGEX_DMY);
  if (dmyMatch) {
    const n1 = parseInt(dmyMatch[1], 10);
    const n2 = parseInt(dmyMatch[2], 10);
    const yr = dmyMatch[3];
    let dy = n1;
    let mo = n2;
    if (n2 > 12 && n1 <= 12) {
      dy = n2;
      mo = n1;
    } else if (n1 > 12 && n2 <= 12) {
      dy = n1;
      mo = n2;
    } else {
      // Both <= 12: Check if n1 corresponds to current month (e.g. 10 for October, 06 for day 6)
      const now = new Date();
      const curMo = now.getMonth() + 1;
      const curDy = now.getDate();
      if (n1 === curMo && n2 === curDy) {
        dy = curDy;
        mo = curMo;
      } else {
        dy = n1;
        mo = n2;
      }
    }
    return `${String(dy).padStart(2, '0')}-${String(mo).padStart(2, '0')}-${yr}`;
  }

  return s;
};

export const ORHistoryView: React.FC<ORHistoryViewProps> = ({ onNotify, refreshTrigger, isVipFn }) => {
  const toast = useToast();
  const [dates, setDates] = useState<string[]>([]);
  const [futureDateSet, setFutureDateSet] = useState<Set<string>>(new Set());
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [loadingDates, setLoadingDates] = useState<boolean>(true);
  const [datesError, setDatesError] = useState<string | null>(null);
  const [loadingDetail, setLoadingDetail] = useState<boolean>(false);
  const [detailData, setDetailData] = useState<any>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState<string | null>(null);
  const [searchFilter, setSearchFilter] = useState<string>('');
  const [takingSnapshot, setTakingSnapshot] = useState<boolean>(false);
  const [deletingSnapshot, setDeletingSnapshot] = useState<boolean>(false);
  const [cairoStatus, setCairoStatus] = useState<any>(null);

  const isFirstRender = React.useRef(true);

  const fetchStatus = async () => {
    try {
      const res = await fetch('/api/history/status');
      if (res.ok) {
        const data = await res.json();
        setCairoStatus(data);
      }
    } catch (e) {
      console.warn('Could not fetch Cairo status:', e);
    }
  };

  const fetchDates = async () => {
    setLoadingDates(true);
    setDatesError(null);
    try {
      const res = await fetch('/api/history/or/dates');
      if (res.ok) {
        const data = await res.json();
        const raw = data.dates || [];
        const available: string[] = raw.map((item: any) => typeof item === 'string' ? item : item.date).filter(Boolean);
        const fSet = new Set<string>();
        for (const item of raw) {
          if (item && typeof item === 'object' && item.isFuture && item.date) {
            fSet.add(item.date);
          }
        }
        setFutureDateSet(fSet);
        setDates(available);
        if (available.length > 0) {
          if (!selectedDate || !available.includes(selectedDate)) {
            const todayStr = cairoStatus?.cairoDate || new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
            const preferred = available.includes(todayStr)
              ? todayStr
              : (available.find(d => d <= todayStr && !fSet.has(d)) || available[0]);
            setSelectedDate(preferred);
          }
        } else {
          setSelectedDate('');
          setDetailData(null);
        }
      } else {
        setDatesError('Server returned an error while loading OR archive dates.');
      }
    } catch (err: any) {
      console.error('Failed to fetch OR history dates:', err);
      setDatesError(err?.message || 'Network request failed while loading OR dates.');
    } finally {
      setLoadingDates(false);
    }
  };

  const fetchDetail = async (dateStr: string) => {
    if (!dateStr) {
      setDetailData(null);
      return;
    }
    setLoadingDetail(true);
    setDetailError(null);
    try {
      const res = await fetch(`/api/history/or/detail?date=${encodeURIComponent(dateStr)}`);
      if (res.ok) {
        const data = await res.json();
        setDetailData(data);
      } else {
        setDetailData(null);
        setDetailError(`Server returned an error (${res.status}) while retrieving OR records for ${dateStr}.`);
      }
    } catch (err: any) {
      console.error('Failed to fetch OR detail for date:', dateStr, err);
      setDetailData(null);
      setDetailError(err?.message || 'Network connection failed while fetching OR records.');
    } finally {
      setLoadingDetail(false);
    }
  };

  useEffect(() => {
    Promise.all([fetchStatus(), fetchDates()]);
  }, []);

  useEffect(() => {
    if (selectedDate) {
      fetchDetail(selectedDate);
    } else {
      setDetailData(null);
    }
  }, [selectedDate]);

  useEffect(() => {
    if (isFirstRender.current) {
      isFirstRender.current = false;
      return;
    }
    if (refreshTrigger === undefined) return;
    fetchStatus();
    fetchDates().then(() => {
      setSelectedDate(prev => {
        if (prev) fetchDetail(prev);
        return prev;
      });
    });
  }, [refreshTrigger]);

  const handleDeleteSnapshot = async () => {
    if (!selectedDate) return;
    if (!window.confirm(`Are you sure you want to permanently delete the OR snapshot for date ${formatDateDDMMYYYY(selectedDate)}?`)) return;
    setDeletingSnapshot(true);
    try {
      const res = await fetch(`/api/history/or/snapshot?date=${encodeURIComponent(selectedDate)}`, {
        method: 'DELETE'
      });
      const data = await res.json();
      if (res.ok) {
        const msg = `OR reference snapshot for ${formatDateDDMMYYYY(selectedDate)} deleted successfully.`;
        toast.success(msg);
        if (onNotify) onNotify(msg);
        setSelectedDate('');
        setDetailData(null);
        await fetchDates();
      } else {
        toast.error(data.error || 'Failed to delete OR snapshot.');
      }
    } catch (err: any) {
      toast.error('Error deleting OR snapshot: ' + err.message);
    } finally {
      setDeletingSnapshot(false);
    }
  };

  const handleTakeManualSnapshot = async () => {
    setTakingSnapshot(true);
    try {
      const res = await fetch('/api/history/or/snapshot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date: cairoStatus?.cairoDate || undefined })
      });
      const data = await res.json();
      if (res.ok) {
        const msg = `OR snapshot successfully archived for ${formatDateDDMMYYYY(data.snapshot?.date) || 'today'}`;
        toast.success(msg);
        if (onNotify) onNotify(msg);
        await fetchDates();
        if (data.snapshot?.date) {
          setSelectedDate(data.snapshot.date);
        }
      } else {
        toast.error(data.error || 'Failed to capture OR snapshot.');
      }
    } catch (err: any) {
      toast.error('Error taking OR snapshot: ' + err.message);
    } finally {
      setTakingSnapshot(false);
    }
  };

  const handleDownload = async (url: string, defaultFilename: string, label: string) => {
    setDownloading(label);
    try {
      const res = await fetch(url);
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({ error: 'Download failed' }));
        throw new Error(errJson.error || `Server returned ${res.status}`);
      }
      const blob = await res.blob();
      const disposition = res.headers.get('content-disposition');
      let filename = defaultFilename;
      if (disposition && disposition.includes('filename=')) {
        const match = disposition.match(/filename="?([^"]+)"?/);
        if (match && match[1]) filename = match[1];
      }
      const blobUrl = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(blobUrl);
      toast.success(`Downloaded ${label} successfully`);
    } catch (err: any) {
      console.error('OR Download error:', err);
      toast.error(`Failed to download report: ${err.message}`);
    } finally {
      setDownloading(null);
    }
  };

  const filteredCases = useMemo(() => {
    const list = detailData?.orList || [];
    if (!searchFilter.trim()) return list;
    const q = searchFilter.toLowerCase();
    return list.filter((c: any) =>
      (c.patientName && c.patientName.toLowerCase().includes(q)) ||
      (c.surgeon && c.surgeon.toLowerCase().includes(q)) ||
      (c.operation && c.operation.toLowerCase().includes(q)) ||
      (c.orRoom && c.orRoom.toLowerCase().includes(q)) ||
      (c.mrn && String(c.mrn).toLowerCase().includes(q)) ||
      (c.room && c.room.toLowerCase().includes(q))
    );
  }, [detailData?.orList, searchFilter]);

  return (
    <div className="space-y-6 animate-fade-in" id="or-history-container">
      {/* Top Banner */}
      <div className="bg-white dark:bg-[#142924] border border-slate-200 dark:border-[#1E3B33] rounded-lg p-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-200 dark:border-[#1E3B33] pb-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900 dark:text-[#E7F0ED]">OR reference archives</h2>
            <p className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mt-0.5">
              Operating room schedule and timeline reference snapshots saved by date.
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              id="take-or-snapshot-btn"
              onClick={handleTakeManualSnapshot}
              disabled={takingSnapshot}
              type="button"
              className="px-4 py-2 bg-brand-primary hover:bg-brand-hover text-white dark:text-[#062019] text-[13px] font-semibold rounded-md transition-colors flex items-center gap-2 disabled:opacity-50 cursor-pointer"
            >
              <Camera size={15} />
              {takingSnapshot ? 'Archiving snapshot...' : 'Take OR reference snapshot'}
            </button>
            <button
              id="refresh-or-history-btn"
              onClick={() => { fetchDates(); if (selectedDate) fetchDetail(selectedDate); }}
              type="button"
              className="p-2 rounded-md border border-slate-200 dark:border-[#1E3B33] hover:bg-slate-100 dark:hover:bg-[#18322C] text-slate-700 dark:text-[#E7F0ED] transition-colors cursor-pointer"
              title="Refresh dates"
              aria-label="Refresh OR archive dates"
            >
              <RefreshCw size={16} />
            </button>
          </div>
        </div>

        {/* Schedule & Persistence Notice */}
        <div className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-3 text-[13px]">
          <div className="bg-slate-50 dark:bg-[#0F201C] border border-slate-200 dark:border-[#1E3B33] rounded-lg p-3.5 flex items-start gap-2.5">
            <Clock size={16} className="text-slate-600 dark:text-[#9FB3AC] shrink-0 mt-0.5" />
            <div>
              <div className="font-semibold text-slate-900 dark:text-[#E7F0ED]">30-day rolling OR archive</div>
              <div className="text-slate-600 dark:text-[#9FB3AC] text-[13px] mt-0.5">
                Retains up to <strong>30 days</strong> of OR snapshots ({dates.length}/30 stored). Saving day 31 automatically evicts the oldest day from RTDB &amp; database.
              </div>
            </div>
          </div>

          <div className="bg-slate-50 dark:bg-[#0F201C] border border-slate-200 dark:border-[#1E3B33] rounded-lg p-3.5 flex items-start gap-2.5">
            <Building2 size={16} className="text-slate-600 dark:text-[#9FB3AC] shrink-0 mt-0.5" />
            <div>
              <div className="font-semibold text-slate-900 dark:text-[#E7F0ED]">Permanent OR cumulative analytics</div>
              <div className="text-slate-600 dark:text-[#9FB3AC] text-[13px] mt-0.5">
                <strong>MTD &amp; Monthly OR Utilization Analytics</strong> are preserved forever even after raw 30-day schedules are pruned.
              </div>
            </div>
          </div>

          <div className="bg-white dark:bg-[#142924] border border-slate-200 dark:border-[#1E3B33] rounded-lg p-3.5 flex items-start gap-2.5">
            <Database size={16} className="text-slate-600 dark:text-[#9FB3AC] shrink-0 mt-0.5" />
            <div>
              <div className="font-medium text-slate-600 dark:text-[#9FB3AC] text-[13px]">Current Cairo time</div>
              <div className="text-slate-900 dark:text-[#E7F0ED] text-[13px] mt-1 font-mono tabular-nums font-semibold">
                {cairoStatus?.cairoTime || 'Loading time...'}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Date Selector and Download Hub */}
      <div className="bg-white dark:bg-[#142924] border border-slate-200 dark:border-[#1E3B33] rounded-lg p-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 mb-5">
          <div className="flex flex-col sm:flex-row sm:items-center gap-3">
            <label htmlFor="or-history-date-select" className="text-[13px] font-medium text-slate-700 dark:text-[#9FB3AC]">
              Select reference date:
            </label>
            <div className="relative">
              <select
                id="or-history-date-select"
                value={selectedDate}
                onChange={(e) => setSelectedDate(e.target.value)}
                disabled={loadingDates || dates.length === 0}
                className="appearance-none bg-white dark:bg-[#0F201C] border border-slate-300 dark:border-[#1E3B33] text-slate-900 dark:text-[#E7F0ED] font-medium text-[13px] rounded-md py-2 pl-3.5 pr-9 focus:outline-none focus:ring-2 focus:ring-brand-primary min-w-[200px]"
              >
                {dates.length === 0 ? (
                  <option value="">No historical dates found</option>
                ) : (
                  dates.map((d) => {
                    const isToday = d === cairoStatus?.cairoDate || formatDateDDMMYYYY(d) === formatDateDDMMYYYY(cairoStatus?.cairoDate);
                    const isFuture = futureDateSet.has(d) || Boolean(cairoStatus?.cairoDate && d > cairoStatus.cairoDate);
                    return (
                      <option key={d} value={d}>
                        {formatDateDDMMYYYY(d)} {isToday ? '(Today)' : isFuture ? '(Scheduled)' : ''}
                      </option>
                    );
                  })
                )}
              </select>
              <Calendar size={15} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-500 dark:text-[#9FB3AC] pointer-events-none" />
            </div>

            {selectedDate && (futureDateSet.has(selectedDate) || Boolean(cairoStatus?.cairoDate && selectedDate > cairoStatus.cairoDate)) && (
              <span className="px-2.5 py-1 rounded-md bg-slate-100 dark:bg-[#18322C] text-slate-700 dark:text-[#E7F0ED] border border-slate-200 dark:border-[#1E3B33] text-[13px] font-medium">
                Scheduled (read-only)
              </span>
            )}

            {selectedDate && !(futureDateSet.has(selectedDate) || Boolean(cairoStatus?.cairoDate && selectedDate > cairoStatus.cairoDate)) && (
              <button
                type="button"
                id="delete-or-snapshot-btn"
                onClick={handleDeleteSnapshot}
                disabled={deletingSnapshot || loadingDetail}
                className="px-3 py-2 rounded-md border border-red-300 dark:border-red-500/40 text-red-700 dark:text-[#FCA5A5] hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors flex items-center gap-1.5 text-[13px] font-semibold disabled:opacity-50 cursor-pointer"
                title={`Delete reference snapshot for ${formatDateDDMMYYYY(selectedDate)}`}
              >
                <Trash2 size={14} className="shrink-0" />
                <span>{deletingSnapshot ? 'Deleting...' : 'Delete'}</span>
              </button>
            )}

            {loadingDates && (
              <span className="text-[13px] text-slate-600 dark:text-[#9FB3AC] flex items-center gap-1.5">
                <RefreshCw size={13} className="animate-spin" />
                Loading dates...
              </span>
            )}
          </div>

          {/* Primary Action: Download Combined OR Sheet */}
          {selectedDate && (
            <div className="flex items-center gap-3 flex-wrap">
              <button
                id="download-historical-or-combined-btn"
                onClick={() => handleDownload(
                  `/api/reports/or_combined?date=${encodeURIComponent(selectedDate)}`,
                  `Combined_OR_Refined_Report_${formatDateDDMMYYYY(selectedDate)}.xlsx`,
                  'Combined OR Sheet'
                )}
                disabled={!!downloading || loadingDetail}
                type="button"
                className="px-4 py-2.5 bg-brand-primary hover:bg-brand-hover text-white dark:text-[#062019] text-[13px] font-semibold rounded-md flex items-center gap-2 transition-colors disabled:opacity-50 cursor-pointer"
              >
                <FileSpreadsheet size={16} />
                {downloading === 'Combined OR Sheet'
                  ? 'Generating combined OR workbook...'
                  : `Download combined OR sheet (${formatDateDDMMYYYY(selectedDate)})`}
              </button>
            </div>
          )}
        </div>

        {/* Individual OR Reports */}
        {selectedDate && (
          <div className="pt-4 border-t border-slate-200 dark:border-[#1E3B33]">
            <h4 className="text-[13px] font-medium text-slate-600 dark:text-[#9FB3AC] mb-3">
              Individual OR reports for {formatDateDDMMYYYY(selectedDate)}
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
              <button
                onClick={() => handleDownload(
                  `/api/reports/or_list_refined?date=${encodeURIComponent(selectedDate)}`,
                  `Operating_Room_Schedule_Refined_${formatDateDDMMYYYY(selectedDate)}.xlsx`,
                  'OR Schedule'
                )}
                disabled={!!downloading}
                type="button"
                className="px-3.5 py-2.5 bg-white dark:bg-[#0F201C] border border-slate-200 dark:border-[#1E3B33] hover:bg-slate-50 dark:hover:bg-[#18322C] rounded-md text-left flex items-center justify-between text-[13px] font-medium text-slate-900 dark:text-[#E7F0ED] transition-colors cursor-pointer"
              >
                <span className="truncate">OR schedule</span>
                <Download size={14} className="text-slate-500 dark:text-[#9FB3AC] shrink-0 ml-2" />
              </button>

              <button
                onClick={() => handleDownload(
                  `/api/reports/or_timeline_refined?date=${encodeURIComponent(selectedDate)}`,
                  `Operating_Room_Timeline_Graphics_${formatDateDDMMYYYY(selectedDate)}.xlsx`,
                  'OR Timeline'
                )}
                disabled={!!downloading}
                type="button"
                className="px-3.5 py-2.5 bg-white dark:bg-[#0F201C] border border-slate-200 dark:border-[#1E3B33] hover:bg-slate-50 dark:hover:bg-[#18322C] rounded-md text-left flex items-center justify-between text-[13px] font-medium text-slate-900 dark:text-[#E7F0ED] transition-colors cursor-pointer"
              >
                <span className="truncate">OR timeline graphics</span>
                <Download size={14} className="text-slate-500 dark:text-[#9FB3AC] shrink-0 ml-2" />
              </button>

              <button
                onClick={() => handleDownload(
                  `/api/reports/or_reconciliation_refined?date=${encodeURIComponent(selectedDate)}`,
                  `Operating_Room_Reconciliation_Report_${formatDateDDMMYYYY(selectedDate)}.xlsx`,
                  'OR Reconciliation'
                )}
                disabled={!!downloading}
                type="button"
                className="px-3.5 py-2.5 bg-white dark:bg-[#0F201C] border border-slate-200 dark:border-[#1E3B33] hover:bg-slate-50 dark:hover:bg-[#18322C] rounded-md text-left flex items-center justify-between text-[13px] font-medium text-slate-900 dark:text-[#E7F0ED] transition-colors cursor-pointer"
              >
                <span className="truncate">OR reconciliation report</span>
                <Download size={14} className="text-slate-500 dark:text-[#9FB3AC] shrink-0 ml-2" />
              </button>

              <button
                onClick={() => handleDownload(
                  `/api/reports/or_over_list_refined?date=${encodeURIComponent(selectedDate)}`,
                  `Over_Listed_OR_Cases_${formatDateDDMMYYYY(selectedDate)}.xlsx`,
                  'Over List'
                )}
                disabled={!!downloading}
                type="button"
                className="px-3.5 py-2.5 bg-white dark:bg-[#0F201C] border border-slate-200 dark:border-[#1E3B33] hover:bg-slate-50 dark:hover:bg-[#18322C] rounded-md text-left flex items-center justify-between text-[13px] font-medium text-slate-900 dark:text-[#E7F0ED] transition-colors cursor-pointer"
              >
                <span className="truncate">Over-listed OR cases</span>
                <Download size={14} className="text-slate-500 dark:text-[#9FB3AC] shrink-0 ml-2" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Stats and Case List */}
      {selectedDate && (
        <div className="space-y-6">
          {loadingDetail && !detailData ? (
            <TableSkeleton rows={5} cols={8} />
          ) : detailError ? (
            <ErrorBanner
              title={`Failed to load OR snapshot for ${formatDateDDMMYYYY(selectedDate)}`}
              message={detailError}
              onRetry={() => fetchDetail(selectedDate)}
            />
          ) : (detailData && detailData.found !== false && (detailData.totalCases > 0 || (detailData.orList && detailData.orList.length > 0))) ? (
            <>
              {/* Plain Figure Row */}
              <div className="bg-white dark:bg-[#142924] border border-slate-200 dark:border-[#1E3B33] rounded-lg grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 dark:divide-[#1E3B33]">
                <div className="p-4">
                  <div className="text-[13px] font-medium text-slate-600 dark:text-[#9FB3AC]">Total surgical cases</div>
                  <div className="text-[26px] font-semibold tabular-nums text-slate-900 dark:text-[#10B981] mt-1 leading-tight">{detailData.totalCases || 0}</div>
                  <div className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mt-1">Scheduled OR operations</div>
                </div>

                <div className="p-4">
                  <div className="text-[13px] font-medium text-slate-600 dark:text-[#9FB3AC]">Inpatients matched (IN)</div>
                  <div className="text-[26px] font-semibold tabular-nums text-slate-900 dark:text-[#E7F0ED] mt-1 leading-tight">{detailData.matched || 0}</div>
                  <div className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mt-1">Matched to active occupancy</div>
                </div>

                <div className="p-4">
                  <div className="text-[13px] font-medium text-slate-600 dark:text-[#9FB3AC]">Outpatients / ambulatory (OUT)</div>
                  <div className="text-[26px] font-semibold tabular-nums text-slate-900 dark:text-[#E7F0ED] mt-1 leading-tight">{detailData.outpatients || 0}</div>
                  <div className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mt-1">External / day surgery</div>
                </div>
              </div>

              {/* OR Cases Table Preview */}
              <div className="bg-white dark:bg-[#142924] border border-slate-200 dark:border-[#1E3B33] rounded-lg p-5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
                  <div className="flex items-center gap-2">
                    <Activity size={17} className="text-slate-600 dark:text-[#9FB3AC]" />
                    <h3 className="text-base font-semibold text-slate-900 dark:text-[#E7F0ED]">
                      Historical OR cases list ({filteredCases.length} of {detailData.totalCases || 0})
                    </h3>
                  </div>

                  <div className="relative w-full sm:w-72">
                    <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 dark:text-[#9FB3AC]" />
                    <input
                      type="text"
                      value={searchFilter}
                      onChange={(e) => setSearchFilter(e.target.value)}
                      placeholder="Filter surgeon, patient, procedure, room..."
                      aria-label="Filter operating room archives by patient, surgeon, or procedure"
                      className="w-full text-[13px] pl-9 pr-3 py-2 border border-slate-300 dark:border-[#1E3B33] rounded-md focus:outline-none focus:ring-2 focus:ring-brand-primary bg-white dark:bg-[#0F201C] text-slate-900 dark:text-[#E7F0ED]"
                    />
                  </div>
                </div>

                {filteredCases.length === 0 ? (
                  <EmptyState
                    icon={Activity}
                    title="No matching surgical cases"
                    description={searchFilter.trim() ? `No OR records found matching "${searchFilter}".` : "No OR records found in this snapshot archive."}
                    action={searchFilter.trim() ? { label: "Clear filter", onClick: () => setSearchFilter("") } : undefined}
                  />
                ) : (
                  <div className="overflow-x-auto custom-scrollbar border border-slate-200 dark:border-[#1E3B33] rounded-lg max-h-[420px] overflow-y-auto">
                    <table className="w-full text-left text-[13px] border-collapse min-w-[760px]">
                      <thead className="sticky top-0 bg-slate-50 dark:bg-[#142924] text-slate-600 dark:text-[#9FB3AC] font-semibold text-[13px] border-b border-slate-200 dark:border-[#1E3B33]">
                        <tr>
                          <th className="py-2.5 px-3">#</th>
                          <th className="py-2.5 px-3">OR room</th>
                          <th className="py-2.5 px-3">MRN</th>
                          <th className="py-2.5 px-3">Patient name</th>
                          <th className="py-2.5 px-3">Surgeon</th>
                          <th className="py-2.5 px-3">Operation / procedure</th>
                          <th className="py-2.5 px-3">Status</th>
                          <th className="py-2.5 px-3">Hospital bed</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-[#1E3B33] bg-white dark:bg-[#142924] text-slate-800 dark:text-[#E7F0ED]">
                        {filteredCases.map((c: any, idx: number) => (
                          <tr key={idx} className="hover:bg-slate-50 dark:hover:bg-[#18322C] transition-colors">
                            <td className="py-2.5 px-3 text-slate-600 dark:text-[#9FB3AC] font-mono tabular-nums text-[13px]">{idx + 1}</td>
                            <td className="py-2.5 px-3 font-semibold text-slate-900 dark:text-[#10B981] font-mono text-[13px]">{c.orRoom || '-'}</td>
                            <td className="py-2.5 px-3 text-slate-600 dark:text-[#9FB3AC] font-mono tabular-nums text-[13px]">{c.mrn || '-'}</td>
                            <td className="py-2.5 px-3 font-semibold text-[14px] text-slate-900 dark:text-[#E7F0ED]">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span>{c.patientName || '-'}</span>
                                {isVipFn?.(c.patientName) && <VipBadge />}
                              </div>
                            </td>
                            <td className="py-2.5 px-3 text-slate-700 dark:text-[#9FB3AC] text-[13px]">{c.surgeon || c.surgeonName || '-'}</td>
                            <td className="py-2.5 px-3 text-slate-700 dark:text-[#9FB3AC] text-[13px] max-w-[200px] truncate" title={c.operation || c.arOperationName || c.engOperationName}>{c.operation || c.arOperationName || c.engOperationName || '-'}</td>
                            <td className="py-2.5 px-3">
                              {c.isDischarged ? (
                                <span className="px-2 py-0.5 rounded-md text-[13px] font-medium bg-red-50 dark:bg-red-500/15 text-red-700 dark:text-[#FCA5A5] border border-red-200 dark:border-red-500/40">
                                  Discharged
                                </span>
                              ) : (
                                <span className={`px-2 py-0.5 rounded-md text-[13px] font-medium border ${
                                  c.realStatus === 'IN'
                                    ? 'bg-emerald-50 dark:bg-[#10B981]/15 text-emerald-800 dark:text-[#6EE7B7] border-emerald-200 dark:border-[#10B981]/40'
                                    : 'bg-slate-100 dark:bg-[#18322C] text-slate-700 dark:text-[#E7F0ED] border-slate-200 dark:border-[#1E3B33]'
                                }`}>
                                  {c.realStatus || 'OUT'}
                                </span>
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-slate-900 dark:text-[#E7F0ED] font-semibold font-mono text-[13px]">{c.admittedRoom || c.dischargedFromRoom || c.room || '-'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="bg-white dark:bg-[#142924] border border-slate-200 dark:border-[#1E3B33] rounded-lg p-8 text-center text-slate-600 dark:text-[#9FB3AC] text-[13px] font-medium">
              No detailed OR record found for {formatDateDDMMYYYY(selectedDate)}.
            </div>
          )}
        </div>
      )}
    </div>
  );
};
