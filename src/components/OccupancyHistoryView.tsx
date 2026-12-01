import React, { useState, useEffect, useMemo } from 'react';
import { 
  Calendar, 
  FileSpreadsheet, 
  Download, 
  RefreshCw, 
  Clock, 
  ShieldCheck, 
  Users, 
  ArrowRightLeft, 
  CreditCard, 
  Search, 
  CheckCircle2, 
  AlertCircle,
  Database,
  Camera,
  LogOut,
  Tag,
  Filter,
  AlertTriangle
} from 'lucide-react';
import { formatDateDDMMYYYY } from './ORHistoryView';
import { useToast } from '../context/ToastContext';
import { EmptyState } from './ui/EmptyState';
import { ErrorBanner } from './ui/ErrorBanner';
import { TableSkeleton } from './ui/TableSkeleton';
import { VipBadge } from './ui/VipBadge';

interface OccupancyHistoryViewProps {
  onNotify?: (msg: string) => void;
  /** Increment this to force a silent re-fetch of dates and detail */
  refreshTrigger?: number;
  isVipFn?: (name?: string | null) => boolean;
}

export const OccupancyHistoryView: React.FC<OccupancyHistoryViewProps> = ({ onNotify, refreshTrigger, isVipFn }) => {
  const toast = useToast();
  const [dates, setDates] = useState<string[]>([]);
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [loadingDates, setLoadingDates] = useState<boolean>(true);
  const [datesError, setDatesError] = useState<string | null>(null);
  const [loadingDetail, setLoadingDetail] = useState<boolean>(false);
  const [detailData, setDetailData] = useState<any>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState<string | null>(null);
  const [searchFilter, setSearchFilter] = useState<string>('');
  const [takingSnapshot, setTakingSnapshot] = useState<boolean>(false);
  const [cairoStatus, setCairoStatus] = useState<any>(null);
  const [activeTab, setActiveTab] = useState<'inpatients' | 'discharges' | 'transfers'>('inpatients');

  // Track whether the initial mount already ran so refreshTrigger only fires on subsequent changes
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
      const res = await fetch('/api/history/occupancy/dates');
      if (res.ok) {
        const data = await res.json();
        const raw = data.dates || [];
        const available: string[] = raw.map((item: any) => typeof item === 'string' ? item : item.date).filter(Boolean);
        setDates(available);
        if (available.length > 0) {
          // Default to newest date if not already selected
          if (!selectedDate || !available.includes(selectedDate)) {
            setSelectedDate(available[0]);
          }
        }
      } else {
        setDatesError('Server returned an error fetching occupancy archive dates.');
      }
    } catch (err: any) {
      console.error('Failed to fetch occupancy history dates:', err);
      setDatesError(err?.message || 'Network error fetching occupancy archive dates.');
    } finally {
      setLoadingDates(false);
    }
  };

  const fetchDetail = async (dateStr: string) => {
    if (!dateStr) return;
    setLoadingDetail(true);
    setDetailError(null);
    try {
      const res = await fetch(`/api/history/occupancy/detail?date=${encodeURIComponent(dateStr)}&_t=${Date.now()}`, {
        cache: 'no-store'
      });
      if (res.ok) {
        const data = await res.json();
        setDetailData(data);
      } else {
        setDetailData(null);
        setDetailError(`Server returned an error (${res.status}) while loading records for ${dateStr}.`);
      }
    } catch (err: any) {
      console.error('Failed to fetch occupancy detail for date:', dateStr, err);
      setDetailData(null);
      setDetailError(err?.message || 'Network connection failed while fetching snapshot data.');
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
    }
  }, [selectedDate]);

  // Re-fetch silently whenever the parent signals a DB change via refreshTrigger
  useEffect(() => {
    if (isFirstRender.current) {
      isFirstRender.current = false;
      return;
    }
    if (refreshTrigger === undefined) return;
    console.log('[OccupancyHistoryView] refreshTrigger changed — re-fetching dates and detail...');
    fetchStatus();
    fetchDates().then(() => {
      // After dates refresh, also re-fetch current detail
      setSelectedDate(prev => {
        if (prev) fetchDetail(prev);
        return prev;
      });
    });
  }, [refreshTrigger]);


  const handleTakeManualSnapshot = async () => {
    setTakingSnapshot(true);
    try {
      const res = await fetch('/api/history/occupancy/snapshot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date: cairoStatus?.cairoDate || undefined })
      });
      const data = await res.json();
      if (res.ok) {
        const msg = `Snapshot successfully archived for ${formatDateDDMMYYYY(data.snapshot?.date) || 'today'}`;
        toast.success(msg);
        if (onNotify) onNotify(msg);
        await fetchDates();
        if (data.snapshot?.date) {
          setSelectedDate(data.snapshot.date);
        }
      } else {
        toast.error(data.error || 'Failed to capture snapshot.');
      }
    } catch (err: any) {
      toast.error('Error taking snapshot: ' + err.message);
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
      console.error('Download error:', err);
      toast.error(`Failed to download report: ${err.message}`);
    } finally {
      setDownloading(null);
    }
  };

  const filteredPatients = useMemo(() => {
    const list = detailData?.patients || [];
    if (!searchFilter.trim()) return list;
    const q = searchFilter.toLowerCase();
    return list.filter((p: any) =>
      (p.name && p.name.toLowerCase().includes(q)) ||
      (p.room && p.room.toLowerCase().includes(q)) ||
      (p.doctor && p.doctor.toLowerCase().includes(q)) ||
      (p.contractor && p.contractor.toLowerCase().includes(q)) ||
      (p.mrn && p.mrn.toLowerCase().includes(q)) ||
      (p.floor && p.floor.toLowerCase().includes(q))
    );
  }, [detailData?.patients, searchFilter]);

  const dischargedList: any[] = detailData?.dischargedPatients || [];

  const filteredDischarges = useMemo(() => {
    if (!searchFilter.trim()) return dischargedList;
    const q = searchFilter.toLowerCase();
    return dischargedList.filter((p: any) =>
      (p.name && p.name.toLowerCase().includes(q)) ||
      (p.room && p.room.toLowerCase().includes(q)) ||
      (p.doctor && p.doctor.toLowerCase().includes(q)) ||
      (p.contractor && p.contractor.toLowerCase().includes(q))
    );
  }, [dischargedList, searchFilter]);

  const transfersList: any[] = detailData?.transfers || [];

  const filteredTransfers = useMemo(() => {
    if (!searchFilter.trim()) return transfersList;
    const q = searchFilter.toLowerCase();
    return transfersList.filter((t: any) =>
      (t.name && t.name.toLowerCase().includes(q)) ||
      (t.originalRoom && t.originalRoom.toLowerCase().includes(q)) ||
      (t.currentRoom && t.currentRoom.toLowerCase().includes(q)) ||
      (t.physician && t.physician.toLowerCase().includes(q)) ||
      (t.contractor && t.contractor.toLowerCase().includes(q))
    );
  }, [transfersList, searchFilter]);

  return (
    <div className="space-y-6 animate-fade-in" id="occupancy-history-container">
      {/* Top Banner & Cairo Schedule Indicator */}
      <div className="bg-white dark:bg-[#142924] border border-slate-200 dark:border-[#1E3B33] rounded-lg p-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-200 dark:border-[#1E3B33] pb-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900 dark:text-[#E7F0ED]">Reference archives</h2>
            <p className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mt-0.5">
              Saved snapshots preserved by date at reset and daily auto-reset at 11:59 PM (Egyptian time).
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              id="take-occupancy-snapshot-btn"
              onClick={handleTakeManualSnapshot}
              disabled={takingSnapshot}
              type="button"
              className="px-4 py-2 bg-brand-primary hover:bg-brand-hover text-white dark:text-[#062019] text-[13px] font-semibold rounded-md transition-colors flex items-center gap-2 disabled:opacity-50 cursor-pointer"
            >
              <Camera size={15} />
              {takingSnapshot ? 'Archiving snapshot...' : 'Take reference snapshot now'}
            </button>
            <button
              id="refresh-occupancy-history-btn"
              onClick={() => { fetchDates(); if (selectedDate) fetchDetail(selectedDate); }}
              type="button"
              className="p-2 rounded-md border border-slate-200 dark:border-[#1E3B33] hover:bg-slate-100 dark:hover:bg-[#18322C] text-slate-700 dark:text-[#E7F0ED] transition-colors cursor-pointer"
              title="Refresh dates"
              aria-label="Refresh archive dates"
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
              <div className="font-semibold text-slate-900 dark:text-[#E7F0ED]">30-day rolling archive and auto-reset</div>
              <div className="text-slate-600 dark:text-[#9FB3AC] text-[13px] mt-0.5">
                Retains up to <strong>30 days</strong> of daily snapshots ({dates.length}/30 stored). Saving day 31 automatically evicts the oldest day from RTDB &amp; database.
              </div>
            </div>
          </div>

          <div className="bg-slate-50 dark:bg-[#0F201C] border border-slate-200 dark:border-[#1E3B33] rounded-lg p-3.5 flex items-start gap-2.5">
            <ShieldCheck size={16} className="text-slate-600 dark:text-[#9FB3AC] shrink-0 mt-0.5" />
            <div>
              <div className="font-semibold text-slate-900 dark:text-[#E7F0ED]">Permanent MTD analytics and VIP cases</div>
              <div className="text-slate-600 dark:text-[#9FB3AC] text-[13px] mt-0.5">
                <strong>MTD &amp; Monthly Cumulative Analytics</strong> and <strong>VIP Cases</strong> entered in the textbox are preserved forever.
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

      {/* Date Selector and Download Action Hub */}
      <div className="bg-white dark:bg-[#142924] border border-slate-200 dark:border-[#1E3B33] rounded-lg p-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 mb-5">
          <div className="flex flex-col sm:flex-row sm:items-center gap-3">
            <label htmlFor="history-date-select" className="text-[13px] font-medium text-slate-700 dark:text-[#9FB3AC]">
              Select reference date:
            </label>
            <div className="relative">
              <select
                id="history-date-select"
                value={selectedDate}
                onChange={(e) => setSelectedDate(e.target.value)}
                disabled={loadingDates || dates.length === 0}
                className="appearance-none bg-white dark:bg-[#0F201C] border border-slate-300 dark:border-[#1E3B33] text-slate-900 dark:text-[#E7F0ED] font-medium text-[13px] rounded-md py-2 pl-3.5 pr-9 focus:outline-none focus:ring-2 focus:ring-brand-primary min-w-[200px]"
              >
                {dates.length === 0 ? (
                  <option value="">No historical dates found</option>
                ) : (
                  dates.map((d) => (
                    <option key={d} value={d}>
                      {formatDateDDMMYYYY(d)} {d === cairoStatus?.cairoDate || formatDateDDMMYYYY(d) === formatDateDDMMYYYY(cairoStatus?.cairoDate) ? '(Today)' : ''}
                    </option>
                  ))
                )}
              </select>
              <Calendar size={15} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-500 dark:text-[#9FB3AC] pointer-events-none" />
            </div>

            {loadingDates && (
              <span className="text-[13px] text-slate-600 dark:text-[#9FB3AC] flex items-center gap-1.5">
                <RefreshCw size={13} className="animate-spin" />
                Loading dates...
              </span>
            )}
          </div>

          {/* Quick Primary Download: Combined Sheet in Mohanad's Sheets */}
          {selectedDate && (
            <div className="flex items-center gap-3 flex-wrap">
              <button
                id="download-historical-refined-combined-btn"
                onClick={() => handleDownload(
                  `/api/reports/combined?refined=true&date=${encodeURIComponent(selectedDate)}`,
                  `Combined_Hospital_Refined_Report_${formatDateDDMMYYYY(selectedDate)}.xlsx`,
                  'Refined Combined Sheet'
                )}
                disabled={!!downloading || loadingDetail}
                type="button"
                className="px-4 py-2.5 bg-brand-primary hover:bg-brand-hover text-white dark:text-[#062019] text-[13px] font-semibold rounded-md flex items-center gap-2 transition-colors disabled:opacity-50 cursor-pointer"
              >
                <FileSpreadsheet size={16} />
                {downloading === 'Refined Combined Sheet'
                  ? 'Generating combined sheet...'
                  : `Download combined sheet (${formatDateDDMMYYYY(selectedDate)})`}
              </button>
            </div>
          )}
        </div>

        {/* Other Historical Reports Dropdown / Action Grid */}
        {selectedDate && (
          <div className="pt-4 border-t border-slate-200 dark:border-[#1E3B33]">
            <h4 className="text-[13px] font-medium text-slate-600 dark:text-[#9FB3AC] mb-3">
              Individual historical sheets for {formatDateDDMMYYYY(selectedDate)}
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
              <button
                onClick={() => handleDownload(
                  `/api/reports/combined?date=${encodeURIComponent(selectedDate)}`,
                  `Combined_Hospital_Report_${formatDateDDMMYYYY(selectedDate)}.xlsx`,
                  'Standard Combined'
                )}
                disabled={!!downloading}
                type="button"
                className="px-3.5 py-2.5 bg-white dark:bg-[#0F201C] border border-slate-200 dark:border-[#1E3B33] hover:bg-slate-50 dark:hover:bg-[#18322C] rounded-md text-left flex items-center justify-between text-[13px] font-medium text-slate-900 dark:text-[#E7F0ED] transition-colors cursor-pointer"
              >
                <span className="truncate">Standard combined sheet</span>
                <Download size={14} className="text-slate-500 dark:text-[#9FB3AC] shrink-0 ml-2" />
              </button>

              <button
                onClick={() => handleDownload(
                  `/api/reports/occupancy_formatted?date=${encodeURIComponent(selectedDate)}`,
                  `Formatted_Occupancy_${formatDateDDMMYYYY(selectedDate)}.xlsx`,
                  'Formatted Occupancy'
                )}
                disabled={!!downloading}
                type="button"
                className="px-3.5 py-2.5 bg-white dark:bg-[#0F201C] border border-slate-200 dark:border-[#1E3B33] hover:bg-slate-50 dark:hover:bg-[#18322C] rounded-md text-left flex items-center justify-between text-[13px] font-medium text-slate-900 dark:text-[#E7F0ED] transition-colors cursor-pointer"
              >
                <span className="truncate">Formatted occupancy sheet</span>
                <Download size={14} className="text-slate-500 dark:text-[#9FB3AC] shrink-0 ml-2" />
              </button>

              <button
                onClick={() => handleDownload(
                  `/api/reports/preview_occupancy_formatted?date=${encodeURIComponent(selectedDate)}`,
                  `Colored_Structured_Grid_Occupancy_${formatDateDDMMYYYY(selectedDate)}.xlsx`,
                  'Grid Occupancy'
                )}
                disabled={!!downloading}
                type="button"
                className="px-3.5 py-2.5 bg-white dark:bg-[#0F201C] border border-slate-200 dark:border-[#1E3B33] hover:bg-slate-50 dark:hover:bg-[#18322C] rounded-md text-left flex items-center justify-between text-[13px] font-medium text-slate-900 dark:text-[#E7F0ED] transition-colors cursor-pointer"
              >
                <span className="truncate">Grid occupancy sheet</span>
                <Download size={14} className="text-slate-500 dark:text-[#9FB3AC] shrink-0 ml-2" />
              </button>

              <button
                onClick={() => handleDownload(
                  `/api/reports/medical_director_combined?date=${encodeURIComponent(selectedDate)}`,
                  `Medical_Director_Combined_Report_${formatDateDDMMYYYY(selectedDate)}.xlsx`,
                  'Medical Director Combined'
                )}
                disabled={!!downloading}
                type="button"
                className="px-3.5 py-2.5 bg-white dark:bg-[#0F201C] border border-slate-200 dark:border-[#1E3B33] hover:bg-slate-50 dark:hover:bg-[#18322C] rounded-md text-left flex items-center justify-between text-[13px] font-medium text-slate-900 dark:text-[#E7F0ED] transition-colors cursor-pointer"
              >
                <span className="truncate">Medical Director combined report</span>
                <Download size={14} className="text-slate-500 dark:text-[#9FB3AC] shrink-0 ml-2" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Snapshot Details and Metric Counters */}
      {selectedDate && (
        <div className="space-y-6">
          {loadingDetail && !detailData ? (
            <TableSkeleton rows={6} cols={7} />
          ) : detailError ? (
            <ErrorBanner
              title={`Failed to load snapshot for ${formatDateDDMMYYYY(selectedDate)}`}
              message={detailError}
              onRetry={() => fetchDetail(selectedDate)}
            />
          ) : detailData ? (
            <>
              {/* Snapshot State Indicator: Live vs Closed Archive */}
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div className="flex items-center gap-2 text-[13px] font-medium text-slate-700 dark:text-[#E7F0ED]">
                  {detailData.isHistorical ? (
                    <span className="inline-flex items-center gap-2 px-3 py-1 rounded-md border border-slate-200 dark:border-[#1E3B33] bg-white dark:bg-[#142924]">
                      <span className="w-2 h-2 rounded-full bg-slate-400"></span>
                      Closed archive (23:59 snapshot)
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-2 px-3 py-1 rounded-md border border-slate-200 dark:border-[#1E3B33] bg-white dark:bg-[#142924]">
                      <span className="w-2 h-2 rounded-full bg-[#10B981]"></span>
                      Live operational census (before rollover)
                    </span>
                  )}
                </div>
              </div>

              {/* Plain Figure Row */}
              <div className="bg-white dark:bg-[#142924] border border-slate-200 dark:border-[#1E3B33] rounded-lg grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 dark:divide-[#1E3B33]">
                <button
                  type="button"
                  onClick={() => setActiveTab('inpatients')}
                  className={`text-left p-4 transition-colors cursor-pointer ${
                    activeTab === 'inpatients'
                      ? 'bg-slate-50 dark:bg-[#18322C]'
                      : 'hover:bg-slate-50 dark:hover:bg-[#18322C]/60'
                  }`}
                >
                  <div className="text-[13px] font-medium text-slate-600 dark:text-[#9FB3AC]">Inpatients</div>
                  <div className="text-[26px] font-semibold tabular-nums text-slate-900 dark:text-[#10B981] mt-1 leading-tight">{detailData.totalOccupancy || 0}</div>
                  <div className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mt-1">Active occupancy</div>
                </button>

                <div className="p-4">
                  <div className="text-[13px] font-medium text-slate-600 dark:text-[#9FB3AC]">Entries</div>
                  <div className="text-[26px] font-semibold tabular-nums text-slate-900 dark:text-[#E7F0ED] mt-1 leading-tight">{detailData.entriesCount || 0}</div>
                  <div className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mt-1">Recorded admissions</div>
                </div>

                <button
                  type="button"
                  onClick={() => setActiveTab('discharges')}
                  className={`text-left p-4 transition-colors cursor-pointer ${
                    activeTab === 'discharges'
                      ? 'bg-slate-50 dark:bg-[#18322C]'
                      : 'hover:bg-slate-50 dark:hover:bg-[#18322C]/60'
                  }`}
                >
                  <div className="text-[13px] font-medium text-slate-600 dark:text-[#9FB3AC] flex items-center justify-between gap-1">
                    <span>Discharges</span>
                    <span className="text-[13px] text-slate-600 dark:text-[#9FB3AC]">Persistent</span>
                  </div>
                  <div className="text-[26px] font-semibold tabular-nums text-slate-900 dark:text-[#E7F0ED] mt-1 leading-tight">{detailData.dischargesCount || dischargedList.length}</div>
                  <div className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mt-1">Recorded discharges</div>
                </button>

                <div className="p-4">
                  <div className="text-[13px] font-medium text-slate-600 dark:text-[#9FB3AC]">Dialysis</div>
                  <div className="text-[26px] font-semibold tabular-nums text-slate-900 dark:text-[#E7F0ED] mt-1 leading-tight">{detailData.dialysisCount || 0}</div>
                  <div className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mt-1">Sessions</div>
                </div>

                <div className="p-4">
                  <div className="text-[13px] font-medium text-slate-600 dark:text-[#9FB3AC]">Debts</div>
                  <div className="text-[26px] font-semibold tabular-nums text-slate-900 dark:text-[#E7F0ED] mt-1 leading-tight">{detailData.debtsCount || 0}</div>
                  <div className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mt-1">Cash overdues</div>
                </div>

                <div className="p-4">
                  <div className="text-[13px] font-medium text-slate-600 dark:text-[#9FB3AC]">Transfers</div>
                  <div className="text-[26px] font-semibold tabular-nums text-slate-900 dark:text-[#E7F0ED] mt-1 leading-tight">{detailData.transfersCount || 0}</div>
                  <div className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mt-1">Room changes</div>
                </div>
              </div>

              {/* Patient Records Preview for the Historical Date */}
              <div className="bg-white dark:bg-[#142924] border border-slate-200 dark:border-[#1E3B33] rounded-lg p-5">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-4 border-b border-slate-200 dark:border-[#1E3B33] pb-3">
                  {/* Tab Selector */}
                  <div className="flex items-center gap-2 flex-wrap">
                    <button
                      onClick={() => setActiveTab('inpatients')}
                      type="button"
                      className={`px-3.5 py-2 rounded-md text-[13px] font-semibold transition-colors flex items-center gap-2 cursor-pointer border ${
                        activeTab === 'inpatients'
                          ? 'bg-brand-primary text-white dark:text-[#062019] border-brand-primary'
                          : 'bg-white dark:bg-[#0F201C] text-slate-700 dark:text-[#E7F0ED] border-slate-200 dark:border-[#1E3B33] hover:bg-slate-50 dark:hover:bg-[#18322C]'
                      }`}
                    >
                      <Users size={15} />
                      Active inpatients ({filteredPatients.length} / {detailData.totalOccupancy || 0})
                    </button>

                    <button
                      onClick={() => setActiveTab('discharges')}
                      type="button"
                      className={`px-3.5 py-2 rounded-md text-[13px] font-semibold transition-colors flex items-center gap-2 cursor-pointer border ${
                        activeTab === 'discharges'
                          ? 'bg-brand-primary text-white dark:text-[#062019] border-brand-primary'
                          : 'bg-white dark:bg-[#0F201C] text-slate-700 dark:text-[#E7F0ED] border-slate-200 dark:border-[#1E3B33] hover:bg-slate-50 dark:hover:bg-[#18322C]'
                      }`}
                    >
                      <LogOut size={15} />
                      Discharged cases ({filteredDischarges.length} / {dischargedList.length})
                    </button>

                    <button
                      onClick={() => setActiveTab('transfers')}
                      type="button"
                      className={`px-3.5 py-2 rounded-md text-[13px] font-semibold transition-colors flex items-center gap-2 cursor-pointer border ${
                        activeTab === 'transfers'
                          ? 'bg-brand-primary text-white dark:text-[#062019] border-brand-primary'
                          : 'bg-white dark:bg-[#0F201C] text-slate-700 dark:text-[#E7F0ED] border-slate-200 dark:border-[#1E3B33] hover:bg-slate-50 dark:hover:bg-[#18322C]'
                      }`}
                    >
                      <ArrowRightLeft size={15} />
                      Transfers ({filteredTransfers.length} / {transfersList.length})
                    </button>
                  </div>

                  {/* Search and Filters */}
                  <div className="flex items-center gap-2 flex-wrap">
                    <div className="relative w-full sm:w-64">
                      <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 dark:text-[#9FB3AC]" />
                      <input
                        type="text"
                        value={searchFilter}
                        onChange={(e) => setSearchFilter(e.target.value)}
                        placeholder="Filter by name, room, doctor..."
                        aria-label="Filter archived patients by name, room, or physician"
                        className="w-full text-[13px] pl-9 pr-3 py-2 border border-slate-300 dark:border-[#1E3B33] rounded-md focus:outline-none focus:ring-2 focus:ring-brand-primary bg-white dark:bg-[#0F201C] text-slate-900 dark:text-[#E7F0ED]"
                      />
                    </div>
                  </div>
                </div>

                {/* Tab: Inpatients */}
                {activeTab === 'inpatients' && (
                  filteredPatients.length === 0 ? (
                    <EmptyState
                      icon={Users}
                      title="No matching inpatients"
                      description={searchFilter.trim() ? `No active inpatients found matching "${searchFilter}".` : "No inpatients found in this snapshot archive."}
                      action={searchFilter.trim() ? { label: "Clear filter", onClick: () => setSearchFilter("") } : undefined}
                    />
                  ) : (
                    <div className="overflow-x-auto custom-scrollbar border border-slate-200 dark:border-[#1E3B33] rounded-lg max-h-[420px] overflow-y-auto">
                      <table className="w-full text-left text-[13px] border-collapse min-w-[760px]">
                        <thead className="sticky top-0 bg-slate-50 dark:bg-[#142924] text-slate-600 dark:text-[#9FB3AC] font-semibold text-[13px] border-b border-slate-200 dark:border-[#1E3B33]">
                          <tr>
                            <th className="py-2.5 px-3">#</th>
                            <th className="py-2.5 px-3">Room</th>
                            <th className="py-2.5 px-3">MRN</th>
                            <th className="py-2.5 px-3">Patient name</th>
                            <th className="py-2.5 px-3">Physician</th>
                            <th className="py-2.5 px-3">Contractor</th>
                            <th className="py-2.5 px-3">Floor</th>
                            <th className="py-2.5 px-3">Category</th>
                            <th className="py-2.5 px-3">LOS</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200 dark:divide-[#1E3B33] bg-white dark:bg-[#142924] text-slate-800 dark:text-[#E7F0ED]">
                          {filteredPatients.map((pt: any, idx: number) => (
                            <tr key={idx} className="hover:bg-slate-50 dark:hover:bg-[#18322C] transition-colors">
                              <td className="py-2.5 px-3 text-slate-600 dark:text-[#9FB3AC] font-mono tabular-nums text-[13px]">{idx + 1}</td>
                              <td className="py-2.5 px-3 font-semibold text-slate-900 dark:text-[#10B981] font-mono text-[13px]">{pt.room}</td>
                              <td className="py-2.5 px-3 text-slate-600 dark:text-[#9FB3AC] font-mono tabular-nums text-[13px]">{pt.mrn || '-'}</td>
                              <td className="py-2.5 px-3 font-semibold text-[14px] text-slate-900 dark:text-[#E7F0ED]">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span>{pt.name}</span>
                                  {(pt.isVip || isVipFn?.(pt.name)) && <VipBadge />}
                                </div>
                              </td>
                              <td className="py-2.5 px-3 text-slate-700 dark:text-[#9FB3AC] text-[13px]">{pt.doctor || '-'}</td>
                              <td className="py-2.5 px-3 text-slate-700 dark:text-[#9FB3AC] text-[13px]">{pt.contractor || '-'}</td>
                              <td className="py-2.5 px-3 text-slate-600 dark:text-[#9FB3AC] text-[13px]">{pt.floor || '-'}</td>
                              <td className="py-2.5 px-3 text-slate-600 dark:text-[#9FB3AC] text-[13px]">{pt.category || '-'}</td>
                              <td className="py-2.5 px-3 text-slate-900 dark:text-[#E7F0ED] font-semibold font-mono tabular-nums text-[13px]">{pt.los || '-'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )
                )}

                {/* Tab: Discharges */}
                {activeTab === 'discharges' && (
                  filteredDischarges.length === 0 ? (
                    <EmptyState
                      icon={LogOut}
                      title="No matching discharges"
                      description={searchFilter.trim() ? `No discharged patients found matching "${searchFilter}".` : "No discharged patient records found in this snapshot."}
                      action={searchFilter.trim() ? { label: "Clear filter", onClick: () => setSearchFilter("") } : undefined}
                    />
                  ) : (
                    <div className="overflow-x-auto custom-scrollbar border border-slate-200 dark:border-[#1E3B33] rounded-lg max-h-[420px] overflow-y-auto">
                      <table className="w-full text-left text-[13px] border-collapse min-w-[680px]">
                        <thead className="sticky top-0 bg-slate-50 dark:bg-[#142924] text-slate-600 dark:text-[#9FB3AC] font-semibold text-[13px] border-b border-slate-200 dark:border-[#1E3B33]">
                          <tr>
                            <th className="py-2.5 px-3">#</th>
                            <th className="py-2.5 px-3">Room</th>
                            <th className="py-2.5 px-3">Patient name</th>
                            <th className="py-2.5 px-3">Physician</th>
                            <th className="py-2.5 px-3">Contractor</th>
                            <th className="py-2.5 px-3">Admission date</th>
                            <th className="py-2.5 px-3">Discharge date</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200 dark:divide-[#1E3B33] bg-white dark:bg-[#142924] text-slate-800 dark:text-[#E7F0ED]">
                          {filteredDischarges.map((pt: any, idx: number) => (
                            <tr key={idx} className="hover:bg-slate-50 dark:hover:bg-[#18322C] transition-colors">
                              <td className="py-2.5 px-3 text-slate-600 dark:text-[#9FB3AC] font-mono tabular-nums text-[13px]">{idx + 1}</td>
                              <td className="py-2.5 px-3 font-semibold text-slate-900 dark:text-[#10B981] font-mono text-[13px]">{pt.room || '-'}</td>
                              <td className="py-2.5 px-3 font-semibold text-[14px] text-slate-900 dark:text-[#E7F0ED]">
                                <div className="flex items-center gap-2">
                                  <span>{pt.name}</span>
                                  {(pt.isVip || isVipFn?.(pt.name)) && <VipBadge />}
                                </div>
                              </td>
                              <td className="py-2.5 px-3 text-slate-700 dark:text-[#9FB3AC] text-[13px]">{pt.doctor || '-'}</td>
                              <td className="py-2.5 px-3 text-slate-700 dark:text-[#9FB3AC] text-[13px]">{pt.contractor || '-'}</td>
                              <td className="py-2.5 px-3 text-slate-600 dark:text-[#9FB3AC] font-mono tabular-nums text-[13px]">{pt.admissionDate || '-'}</td>
                              <td className="py-2.5 px-3 text-red-700 dark:text-[#FCA5A5] font-mono tabular-nums text-[13px] font-semibold">{pt.dischargeDate || '-'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )
                )}

                {/* Tab: Transfers */}
                {activeTab === 'transfers' && (
                  filteredTransfers.length === 0 ? (
                    <EmptyState
                      icon={ArrowRightLeft}
                      title="No matching transfers"
                      description={searchFilter.trim() ? `No room transfer events found matching "${searchFilter}".` : "No room transfer records found in this snapshot."}
                      action={searchFilter.trim() ? { label: "Clear filter", onClick: () => setSearchFilter("") } : undefined}
                    />
                  ) : (
                    <div className="overflow-x-auto custom-scrollbar border border-slate-200 dark:border-[#1E3B33] rounded-lg max-h-[420px] overflow-y-auto">
                      <table className="w-full text-left text-[13px] border-collapse min-w-[760px]">
                        <thead className="sticky top-0 bg-slate-50 dark:bg-[#142924] text-slate-600 dark:text-[#9FB3AC] font-semibold text-[13px] border-b border-slate-200 dark:border-[#1E3B33]">
                          <tr>
                            <th className="py-2.5 px-3">#</th>
                            <th className="py-2.5 px-3">Patient name</th>
                            <th className="py-2.5 px-3">From room</th>
                            <th className="py-2.5 px-3">To room</th>
                            <th className="py-2.5 px-3">Transfer path</th>
                            <th className="py-2.5 px-3">Physician</th>
                            <th className="py-2.5 px-3">Contractor</th>
                            <th className="py-2.5 px-3">Date</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200 dark:divide-[#1E3B33] bg-white dark:bg-[#142924] text-slate-800 dark:text-[#E7F0ED]">
                          {filteredTransfers.map((t: any, idx: number) => {
                            const steps = Array.isArray(t.steps) && t.steps.length > 0 ? t.steps : [];
                            return (
                              <tr key={idx} className="hover:bg-slate-50 dark:hover:bg-[#18322C] transition-colors">
                                <td className="py-2.5 px-3 text-slate-600 dark:text-[#9FB3AC] font-mono tabular-nums text-[13px]">{idx + 1}</td>
                                <td className="py-2.5 px-3 font-semibold text-[14px] text-slate-900 dark:text-[#E7F0ED]">
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <span>{t.name}</span>
                                    {isVipFn?.(t.name) && <VipBadge />}
                                  </div>
                                </td>
                                <td className="py-2.5 px-3 font-mono font-semibold text-slate-700 dark:text-[#9FB3AC] text-[13px]">{t.originalRoom || '-'}</td>
                                <td className="py-2.5 px-3 font-mono font-semibold text-slate-900 dark:text-[#10B981] text-[13px]">{t.currentRoom || '-'}</td>
                                <td className="py-2.5 px-3">
                                  {steps.length > 0 ? (
                                    <div className="flex items-center gap-1 flex-wrap">
                                      <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-[#18322C] font-mono text-[13px] text-slate-800 dark:text-[#E7F0ED]">{t.originalRoom}</span>
                                      {steps.map((s: any, sIdx: number) => (
                                        <React.Fragment key={sIdx}>
                                          <span className="text-slate-500 dark:text-[#9FB3AC] text-[13px]">→</span>
                                          <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-[#18322C] font-mono text-[13px] text-slate-900 dark:text-[#E7F0ED] font-semibold">{s.toRoom}</span>
                                        </React.Fragment>
                                      ))}
                                    </div>
                                  ) : (
                                    <span className="font-mono text-slate-600 dark:text-[#9FB3AC] text-[13px]">{t.originalRoom} → {t.currentRoom}</span>
                                  )}
                                </td>
                                <td className="py-2.5 px-3 text-slate-700 dark:text-[#9FB3AC] text-[13px]">{t.physician || '-'}</td>
                                <td className="py-2.5 px-3 text-slate-700 dark:text-[#9FB3AC] text-[13px]">{t.contractor || '-'}</td>
                                <td className="py-2.5 px-3 text-slate-600 dark:text-[#9FB3AC] font-mono tabular-nums text-[13px]">{t.date || '-'}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )
                )}
              </div>
            </>
          ) : (
            <div className="bg-white dark:bg-[#142924] border border-slate-200 dark:border-[#1E3B33] rounded-lg p-8 text-center text-slate-600 dark:text-[#9FB3AC] text-[13px] font-medium">
              No detailed occupancy record found for {formatDateDDMMYYYY(selectedDate)}.
            </div>
          )}
        </div>
      )}
    </div>
  );
};
