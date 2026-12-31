import { EventEmitter } from 'events';
import type { Express } from 'express';
import { normalizeArabicText } from './telegramNlu.js';

const NON_INPATIENT_EXCLUSION_KEYWORDS = [
  'homecare',
  'home care',
  'dialysis',
  'غسيل',
  'well baby',
  'wellbaby',
  'cath lab',
  'cathlab',
  'cath',
  'endoscopy',
  'endo',
  'day case',
  'daycase',
  'outpatient',
  'companion',
  'مرافق',
];

export function isNonInpatientRow(patient: Record<string, any>): boolean {
  const room = String(patient?.room || '').trim().toLowerCase();
  const combined = `${room} ${String(patient?.contractor || '')} ${String(patient?.name || '')}`.toLowerCase();
  if (/^or[\s-]*\d*/i.test(room) || /\bor\s*-\s*\d+/i.test(room)) return true;
  return NON_INPATIENT_EXCLUSION_KEYWORDS.some((kw) => combined.includes(kw));
}

export interface ReportCatalogEntry {
  id: string;
  label: string;
  category: 'Core & Combined' | 'Occupancy & Rooms' | 'Patients & Finance' | 'OR & Procedures' | 'OPD' | 'Executive';
  route: string;
  defaultFileName: string;
  supportsDate?: boolean;
}

export const REPORT_CATALOG: ReportCatalogEntry[] = [
  // Core & Combined
  {
    id: 'refined_combined',
    label: "Refined Combined Sheet (Mohanad's Sheets)",
    category: 'Core & Combined',
    route: '/api/reports/combined?refined=true',
    defaultFileName: 'Combined_Hospital_Refined_Report.xlsx',
    supportsDate: true,
  },
  {
    id: 'duty_combined',
    label: 'Combined Duty Manager Sheet',
    category: 'Core & Combined',
    route: '/api/reports/combined',
    defaultFileName: 'Combined_Hospital_Report.xlsx',
    supportsDate: true,
  },
  {
    id: 'medical_director_combined',
    label: 'Medical Director Combined Report',
    category: 'Core & Combined',
    route: '/api/reports/medical_director_combined',
    defaultFileName: 'Medical_Director_Combined_Report.xlsx',
    supportsDate: true,
  },
  {
    id: 'unified',
    label: 'Unified Occupancy / Entry / Exit Sheet',
    category: 'Core & Combined',
    route: '/api/reports/unified',
    defaultFileName: 'Unified_Hospital_Report.xlsx',
  },

  // Occupancy & Rooms
  {
    id: 'occupancy_refined',
    label: 'Refined Occupancy Sheet (Grid)',
    category: 'Occupancy & Rooms',
    route: '/api/reports/occupancy_formatted?refined=true',
    defaultFileName: 'Refined_Occupancy_Sheet.xlsx',
    supportsDate: true,
  },
  {
    id: 'occupancy_standard',
    label: 'Standard Formatted Occupancy Sheet',
    category: 'Occupancy & Rooms',
    route: '/api/reports/occupancy_formatted',
    defaultFileName: 'Occupancy_Formatted.xlsx',
    supportsDate: true,
  },
  {
    id: 'dr_mounir_occupancy',
    label: 'Dr. Mounir Occupancy Sheet',
    category: 'Occupancy & Rooms',
    route: '/api/reports/dr-mounir-occupancy',
    defaultFileName: 'Dr_Mounir_Occupancy_Sheet.xlsx',
    supportsDate: true,
  },
  {
    id: 'occupancy_charts_dashboard',
    label: 'Occupancy Analytics Dashboard (Charts Mimic)',
    category: 'Occupancy & Rooms',
    route: '/api/reports/occupancy_charts_dashboard',
    defaultFileName: 'Occupancy_Charts_Dashboard.xlsx',
    supportsDate: true,
  },
  {
    id: 'inpatient_by_floor_accommodation',
    label: 'Inpatient Occupancy by Floor & Accommodation',
    category: 'Occupancy & Rooms',
    route: '/api/reports/inpatient_occupancy_by_floor_accommodation',
    defaultFileName: 'Inpatient_Occupancy_By_Floor_Accommodation.xlsx',
    supportsDate: true,
  },
  {
    id: 'vacant_by_category',
    label: 'Empty Rooms by Category',
    category: 'Occupancy & Rooms',
    route: '/api/reports/vacant_by_category',
    defaultFileName: 'Vacant_Rooms_By_Category.xlsx',
    supportsDate: true,
  },
  {
    id: 'vacant_rooms_ascending',
    label: 'Empty Rooms (Ascending by Floor & Room)',
    category: 'Occupancy & Rooms',
    route: '/api/reports/vacant_rooms_ascending',
    defaultFileName: 'Vacant_Rooms_Ascending.xlsx',
    supportsDate: true,
  },
  {
    id: 'closed_units_summary',
    label: 'Closed Units Occupancy Summary (ICU/NICU/CCU/SICU)',
    category: 'Occupancy & Rooms',
    route: '/api/reports/closed_units_summary',
    defaultFileName: 'Closed_Units_Summary.xlsx',
    supportsDate: true,
  },
  {
    id: 'inpatient_summary',
    label: 'Inpatient Summary Sheet',
    category: 'Occupancy & Rooms',
    route: '/api/reports/inpatient_summary',
    defaultFileName: 'Inpatient_Summary.xlsx',
    supportsDate: true,
  },

  // Patients & Finance
  {
    id: 'entries',
    label: 'Daily Admissions / Entries Sheet',
    category: 'Patients & Finance',
    route: '/api/reports/entry_formatted?refined=true',
    defaultFileName: 'Daily_Admissions_Refined.xlsx',
    supportsDate: true,
  },
  {
    id: 'exits',
    label: 'Discharges / Exits Sheet',
    category: 'Patients & Finance',
    route: '/api/reports/exit_formatted?refined=true',
    defaultFileName: 'Daily_Exits_Refined.xlsx',
    supportsDate: true,
  },
  {
    id: 'dialysis',
    label: 'Dialysis Patients Sheet',
    category: 'Patients & Finance',
    route: '/api/reports/dialysis_formatted?refined=true',
    defaultFileName: 'Dialysis_Refined.xlsx',
    supportsDate: true,
  },
  {
    id: 'debts',
    label: 'Cash Debts Sheet',
    category: 'Patients & Finance',
    route: '/api/reports/debts_formatted?refined=true',
    defaultFileName: 'Cash_Debts_Refined.xlsx',
    supportsDate: true,
  },
  {
    id: 'insured_debts',
    label: 'Insured Debts Sheet',
    category: 'Patients & Finance',
    route: '/api/reports/insured_debts_formatted?refined=true',
    defaultFileName: 'Insured_Debts_Refined.xlsx',
    supportsDate: true,
  },
  {
    id: 'insured_non_cash',
    label: 'Insured Non-Cash Sheet',
    category: 'Patients & Finance',
    route: '/api/reports/insured_non_cash_formatted',
    defaultFileName: 'Insured_Non_Cash.xlsx',
    supportsDate: true,
  },
  {
    id: 'transfers',
    label: 'Patient Transfers Sheet',
    category: 'Patients & Finance',
    route: '/api/reports/transfers_formatted?refined=true',
    defaultFileName: 'Patient_Transfers_Refined.xlsx',
    supportsDate: true,
  },
  {
    id: 'early_discharge',
    label: 'Early Discharge Cases Sheet',
    category: 'Patients & Finance',
    route: '/api/reports/early_discharge_cases',
    defaultFileName: 'Early_Discharge_Cases.xlsx',
    supportsDate: true,
  },
  {
    id: 'exceeding_alos',
    label: 'Exceeding ALOS Refined Sheet',
    category: 'Patients & Finance',
    route: '/api/reports/exceeding_alos_refined',
    defaultFileName: 'Exceeding_ALOS_Refined.xlsx',
    supportsDate: true,
  },
  {
    id: 'companion_refined',
    label: 'Refined Companion Status Sheet',
    category: 'Patients & Finance',
    route: '/api/reports/companion_status_refined',
    defaultFileName: 'Companion_Status_Refined.xlsx',
    supportsDate: true,
  },
  {
    id: 'companion_standard',
    label: 'Standard Companion Status Sheet',
    category: 'Patients & Finance',
    route: '/api/reports/companion_status',
    defaultFileName: 'Companion_Status.xlsx',
    supportsDate: true,
  },

  // OR & Procedures
  {
    id: 'or_combined',
    label: 'OR Combined Report',
    category: 'OR & Procedures',
    route: '/api/reports/or_combined',
    defaultFileName: 'OR_Combined_Report.xlsx',
    supportsDate: true,
  },
  {
    id: 'or_timeline_refined',
    label: 'OR Timeline Refined Sheet',
    category: 'OR & Procedures',
    route: '/api/reports/or_timeline_refined',
    defaultFileName: 'OR_Timeline_Refined.xlsx',
    supportsDate: true,
  },
  {
    id: 'or_list_refined',
    label: 'OR List Refined Sheet',
    category: 'OR & Procedures',
    route: '/api/reports/or_list_refined',
    defaultFileName: 'OR_List_Refined.xlsx',
    supportsDate: true,
  },
  {
    id: 'or_list_simple_refined',
    label: 'OR Simple List Refined Sheet',
    category: 'OR & Procedures',
    route: '/api/reports/or_list_simple_refined',
    defaultFileName: 'OR_Simple_List_Refined.xlsx',
    supportsDate: true,
  },
  {
    id: 'or_reconciliation_refined',
    label: 'OR Reconciliation Refined Sheet',
    category: 'OR & Procedures',
    route: '/api/reports/or_reconciliation_refined',
    defaultFileName: 'OR_Reconciliation_Refined.xlsx',
    supportsDate: true,
  },
  {
    id: 'or_over_list_refined',
    label: 'OR Over List Refined Sheet',
    category: 'OR & Procedures',
    route: '/api/reports/or_over_list_refined',
    defaultFileName: 'OR_Over_List_Refined.xlsx',
    supportsDate: true,
  },
  {
    id: 'or_admissions',
    label: 'OR Admissions Sheet',
    category: 'OR & Procedures',
    route: '/api/reports/or_admissions',
    defaultFileName: 'OR_Admissions.xlsx',
    supportsDate: true,
  },
  {
    id: 'endoscopy_refined',
    label: 'Endoscopy Refined Schedule Sheet',
    category: 'OR & Procedures',
    route: '/api/reports/endoscopy_refined',
    defaultFileName: 'Endoscopy_Refined.xlsx',
  },
  {
    id: 'cathlab_refined',
    label: 'Cath Lab Refined Schedule Sheet',
    category: 'OR & Procedures',
    route: '/api/reports/cathlab_refined',
    defaultFileName: 'CathLab_Refined.xlsx',
  },

  // OPD
  {
    id: 'opd_refined',
    label: 'OPD Schedule Refined Sheet',
    category: 'OPD',
    route: '/api/reports/opd_refined',
    defaultFileName: 'OPD_Schedule_Refined.xlsx',
  },
  {
    id: 'opd_timeline',
    label: 'OPD Timeline Sheet',
    category: 'OPD',
    route: '/api/reports/opd_timeline',
    defaultFileName: 'OPD_Timeline.xlsx',
  },
  {
    id: 'opd_housing',
    label: 'OPD Housing / Clinic Assignment Sheet',
    category: 'OPD',
    route: '/api/reports/opd_housing',
    defaultFileName: 'OPD_Housing.xlsx',
  },

  // Executive
  {
    id: 'los_sheet',
    label: 'Length of Stay (LOS) Sheet',
    category: 'Executive',
    route: '/api/reports/los_sheet',
    defaultFileName: 'LOS_Sheet.xlsx',
    supportsDate: true,
  },
  {
    id: 'specialty_occupancy',
    label: 'Inpatients By Specialty Sheet',
    category: 'Executive',
    route: '/api/reports/specialty_occupancy',
    defaultFileName: 'Inpatients_By_Specialty.xlsx',
    supportsDate: true,
  },
];

export const REPORT_CATALOG_MAP = new Map<string, ReportCatalogEntry>(
  REPORT_CATALOG.map((entry) => [entry.id, entry])
);

export const REPORT_ID_LIST: string[] = REPORT_CATALOG.map((entry) => entry.id);

export function formatAvailableReportsCatalog(): string {
  const byCat = new Map<string, ReportCatalogEntry[]>();
  for (const item of REPORT_CATALOG) {
    const arr = byCat.get(item.category) || [];
    arr.push(item);
    byCat.set(item.category, arr);
  }
  const lines: string[] = [];
  for (const [category, items] of byCat.entries()) {
    lines.push(`${category}:`);
    for (const item of items) {
      lines.push(`- ${item.id}: ${item.label}`);
    }
  }
  return lines.join('\n');
}

export interface InternalHttpResponse {
  statusCode: number;
  headers: Record<string, string>;
  buffer: Buffer;
}

/**
 * Invokes an Express GET route in-process without making an external HTTP request
 * (zero extra Vercel function invocations).
 */
export function invokeExpressGet(
  app: Express,
  urlPath: string
): Promise<InternalHttpResponse> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const headers: Record<string, string> = {};
    let finished = false;

    const reqEmitter = new EventEmitter() as any;
    reqEmitter.method = 'GET';
    reqEmitter.url = urlPath;
    reqEmitter.originalUrl = urlPath;
    reqEmitter.headers = {
      host: 'internal.local',
      accept: '*/*',
    };
    reqEmitter.socket = { remoteAddress: '127.0.0.1' };
    reqEmitter.connection = reqEmitter.socket;
    reqEmitter.httpVersion = '1.1';
    reqEmitter.httpVersionMajor = 1;
    reqEmitter.httpVersionMinor = 1;
    reqEmitter.resume = () => reqEmitter;
    reqEmitter.pause = () => reqEmitter;

    const resEmitter = new EventEmitter() as any;
    resEmitter.statusCode = 200;
    resEmitter.statusMessage = 'OK';
    resEmitter.headersSent = false;
    resEmitter.writableEnded = false;
    resEmitter.finished = false;
    resEmitter.locals = {};

    resEmitter.setHeader = (name: string, value: any) => {
      headers[String(name).toLowerCase()] = Array.isArray(value)
        ? value.join(', ')
        : String(value);
      return resEmitter;
    };
    resEmitter.getHeader = (name: string) => headers[String(name).toLowerCase()];
    resEmitter.getHeaders = () => ({ ...headers });
    resEmitter.hasHeader = (name: string) =>
      Object.prototype.hasOwnProperty.call(headers, String(name).toLowerCase());
    resEmitter.removeHeader = (name: string) => {
      delete headers[String(name).toLowerCase()];
    };
    resEmitter.writeHead = (statusCode: number, statusMessageOrHeaders?: any, maybeHeaders?: any) => {
      resEmitter.statusCode = statusCode;
      resEmitter.headersSent = true;
      const hdrs =
        typeof statusMessageOrHeaders === 'object' && statusMessageOrHeaders !== null
          ? statusMessageOrHeaders
          : maybeHeaders;
      if (hdrs && typeof hdrs === 'object') {
        for (const [k, v] of Object.entries(hdrs)) {
          resEmitter.setHeader(k, v);
        }
      }
      return resEmitter;
    };
    resEmitter.write = (chunk: any, encoding?: BufferEncoding) => {
      if (chunk !== undefined && chunk !== null) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), encoding || 'utf-8'));
      }
      resEmitter.headersSent = true;
      return true;
    };
    resEmitter.end = (chunk?: any, encoding?: BufferEncoding) => {
      if (finished) return resEmitter;
      if (chunk !== undefined && chunk !== null) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), encoding || 'utf-8'));
      }
      finished = true;
      resEmitter.headersSent = true;
      resEmitter.writableEnded = true;
      resEmitter.finished = true;
      resEmitter.emit('finish');
      resolve({
        statusCode: resEmitter.statusCode,
        headers,
        buffer: Buffer.concat(chunks),
      });
      return resEmitter;
    };

    try {
      (app as any)(reqEmitter, resEmitter, (err: any) => {
        if (!finished) {
          finished = true;
          reject(err || new Error(`Unhandled route: ${urlPath}`));
        }
      });
    } catch (err) {
      if (!finished) {
        finished = true;
        reject(err);
      }
    }
  });
}

function extractFilenameFromDisposition(disposition: string | undefined, fallback: string): string {
  if (!disposition) return fallback;
  const utf8Match = disposition.match(/filename\*=UTF-8''([^;\s]+)/i);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1]);
    } catch {
      return utf8Match[1];
    }
  }
  const simpleMatch = disposition.match(/filename="?([^";\n]+)"?/i);
  if (simpleMatch?.[1]) {
    return simpleMatch[1].trim();
  }
  return fallback;
}

export async function fetchReportBufferById(
  app: Express,
  reportId: string,
  date?: string | null
): Promise<{ buffer: Buffer; fileName: string; label: string }> {
  const entry = REPORT_CATALOG_MAP.get(reportId);
  if (!entry) {
    throw new Error(
      `Unknown report_id "${reportId}". Use list_available_reports to inspect valid IDs.`
    );
  }

  let route = entry.route;
  const cleanDate = (date || '').trim();
  if (cleanDate && entry.supportsDate) {
    route += (route.includes('?') ? '&' : '?') + `date=${encodeURIComponent(cleanDate)}`;
  }

  const res = await invokeExpressGet(app, route);
  if (res.statusCode < 200 || res.statusCode >= 300) {
    let errMsg = `HTTP ${res.statusCode}`;
    try {
      const parsed = JSON.parse(res.buffer.toString('utf-8'));
      if (parsed?.error) errMsg = String(parsed.error);
    } catch {
      const txt = res.buffer.toString('utf-8').slice(0, 200);
      if (txt) errMsg = txt;
    }
    throw new Error(`Could not generate "${entry.label}": ${errMsg}`);
  }

  const fileName = extractFilenameFromDisposition(
    res.headers['content-disposition'],
    entry.defaultFileName
  );
  return {
    buffer: res.buffer,
    fileName,
    label: entry.label,
  };
}

export type HospitalDataSection =
  | 'summary'
  | 'occupancy'
  | 'vacant_rooms'
  | 'admissions'
  | 'discharges'
  | 'dialysis'
  | 'debts'
  | 'cash_debts'
  | 'insured_debts'
  | 'transfers'
  | 'vip'
  | 'companion_status'
  | 'early_discharge'
  | 'pending_discharge'
  | 'medical_plans'
  | 'exceeding_alos'
  | 'los_ranking'
  | 'or_schedule'
  | 'or_over_list'
  | 'opd'
  | 'opd_live'
  | 'procedures'
  | 'approvals'
  | 'cumulative_occupancy'
  | 'cumulative_or'
  | 'history_dates'
  | 'changelog'
  | 'sync_status';

export const HOSPITAL_DATA_SECTIONS: HospitalDataSection[] = [
  'summary',
  'occupancy',
  'vacant_rooms',
  'admissions',
  'discharges',
  'dialysis',
  'cash_debts',
  'insured_debts',
  'transfers',
  'vip',
  'companion_status',
  'early_discharge',
  'pending_discharge',
  'medical_plans',
  'exceeding_alos',
  'los_ranking',
  'or_schedule',
  'or_over_list',
  'opd',
  'opd_live',
  'procedures',
  'approvals',
  'cumulative_occupancy',
  'cumulative_or',
  'history_dates',
  'changelog',
  'sync_status',
];

const GENERIC_SEARCH_STOPWORDS = new Set([
  'all',
  'today',
  'yesterday',
  'tomorrow',
  'current',
  'live',
  'list',
  'case',
  'cases',
  'patient',
  'patients',
  'admitted',
  'active',
  'or',
  'opd',
  'sheet',
  'report',
  'data',
  'status',
  'count',
  'total',
  'اليوم',
  'امس',
  'أمس',
  'حالات',
  'المرضى',
  'مرضى',
]);

function normalizeSearchQuery(query?: string): string {
  const raw = (query || '').trim().toLowerCase();
  if (!raw) return '';
  if (GENERIC_SEARCH_STOPWORDS.has(raw)) return '';
  // Only discard the query if EVERY word is a generic stopword or YYYY-MM-DD date;
  // otherwise preserve the exact phrase (e.g. "ICU VIP 6", "OR - 5") so substring matches work!
  const words = raw.split(/\s+/).filter(Boolean);
  const hasMeaningfulWord = words.some(
    (w) => !GENERIC_SEARCH_STOPWORDS.has(w) && !/^\d{4}-\d{2}-\d{2}$/.test(w)
  );
  return hasMeaningfulWord ? raw : '';
}

function filterByQuery<T>(
  items: T[],
  query?: string,
  maxItems = 35
): { unfilteredTotal: number; total: number; shown: number; items: T[]; emptyHint?: string } {
  const q = normalizeArabicText(normalizeSearchQuery(query)).toLowerCase();
  const qCompact = q.replace(/\s+/g, '');
  const filtered = q
    ? items.filter((item) => {
        const hay = normalizeArabicText(JSON.stringify(item)).toLowerCase();
        if (hay.includes(q)) return true;
        // Also match space-collapsed room codes like "icu4" vs "icu 4"
        if (qCompact.length >= 3 && hay.replace(/\s+/g, '').includes(qCompact)) return true;
        return false;
      })
    : items;
  return {
    unfilteredTotal: items.length,
    total: filtered.length,
    shown: Math.min(filtered.length, maxItems),
    items: filtered.slice(0, maxItems),
    ...(filtered.length === 0 && items.length > 0 && q
      ? {
          emptyHint: `No items matched filter "${q}", though ${items.length} unfiltered records exist in this section.`,
        }
      : {}),
  };
}

function parseFormattedVipText(formattedText: string): Array<{ index: number; name: string; room: string }> {
  const results: Array<{ index: number; name: string; room: string }> = [];
  const lines = String(formattedText || '').split(/\r?\n/);
  for (const line of lines) {
    const match = line.trim().match(/^(\d+)\s*[-.)]\s*(.+?)\s*\|\s*(.+)$/);
    if (match) {
      results.push({
        index: Number(match[1]),
        name: match[2].trim(),
        room: match[3].trim(),
      });
    }
  }
  return results;
}

async function fetchInternalJson(app: Express, urlPath: string): Promise<any> {
  const res = await invokeExpressGet(app, urlPath);
  const text = res.buffer.toString('utf-8');
  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw new Error(`Internal endpoint ${urlPath} failed (HTTP ${res.statusCode}): ${text.slice(0, 200)}`);
  }
  return JSON.parse(text);
}

/**
 * Fetches compact, token-efficient hospital data for Nemotron tool calls.
 */
export async function queryHospitalData(
  app: Express,
  section: HospitalDataSection,
  date?: string | null,
  searchQuery?: string | null
): Promise<Record<string, any>> {
  const cleanDate = (date || '').trim();
  const dateSuffix = cleanDate ? `?date=${encodeURIComponent(cleanDate)}` : '';

  if (section === 'sync_status') {
    const syncData = await fetchInternalJson(app, '/api/database/auto-sync-status');
    return { section, syncStatus: syncData };
  }

  if (section === 'vacant_rooms') {
    const vacant = await fetchInternalJson(app, '/api/occupancy/vacant-rooms');
    const byCategory: Record<string, string[]> = vacant?.byCategory || vacant || {};
    const rawQ = normalizeArabicText(searchQuery || '').toLowerCase();
    // Support floor queries ("floor 3", "3rd floor", "التالت", "الدور التالت", "floor 4", "الرابع")
    const floorPrefix =
      /\b(floor\s*3|3rd\s*floor)\b|التالت|الثالث/.test(rawQ)
        ? '3'
        : /\b(floor\s*4|4th\s*floor)\b|الرابع/.test(rawQ)
        ? '4'
        : null;
    const q = floorPrefix ? '' : normalizeArabicText(normalizeSearchQuery(searchQuery || undefined)).toLowerCase();

    if (floorPrefix || q) {
      const filteredByCategory: Record<string, string[]> = {};
      let matchCount = 0;
      for (const [cat, rooms] of Object.entries(byCategory)) {
        if (!Array.isArray(rooms)) continue;
        const catMatches = q ? normalizeArabicText(cat).toLowerCase().includes(q) : false;
        const matchingRooms = floorPrefix
          ? rooms.filter((r) => String(r).trim().startsWith(floorPrefix))
          : catMatches
          ? rooms
          : rooms.filter((r) => normalizeArabicText(String(r)).toLowerCase().includes(q));
        if (matchingRooms.length > 0) {
          filteredByCategory[cat] = matchingRooms;
          matchCount += matchingRooms.length;
        }
      }
      return {
        section,
        ...(floorPrefix ? { floorFilter: `Floor ${floorPrefix}` } : {}),
        unfilteredTotal: vacant?.totalVacant ?? Object.values(byCategory).reduce((s, a) => s + (Array.isArray(a) ? a.length : 0), 0),
        total: matchCount,
        byCategory: filteredByCategory,
      };
    }
    return {
      section,
      total: vacant?.totalVacant ?? Object.values(byCategory).reduce((s, a) => s + (Array.isArray(a) ? a.length : 0), 0),
      byCategory,
    };
  }

  if (section === 'history_dates') {
    const [occDates, orDates, logDates] = await Promise.all([
      fetchInternalJson(app, '/api/history/occupancy/dates').catch(() => ({ dates: [] })),
      fetchInternalJson(app, '/api/history/or/dates').catch(() => ({ dates: [] })),
      fetchInternalJson(app, '/api/history/changelog/dates').catch(() => ({ dates: [] })),
    ]);
    return {
      section,
      occupancyHistoryDates: (occDates?.dates || []).slice(0, 35),
      orHistoryAndFutureDates: (orDates?.dates || []).slice(0, 45).map((d: any) =>
        typeof d === 'string'
          ? d
          : { date: d.date, isFuture: Boolean(d.isFuture), totalCases: d.summary?.totalCases }
      ),
      changelogDates: (logDates?.dates || []).slice(0, 35),
    };
  }

  if (section === 'changelog') {
    const cl = await fetchInternalJson(app, `/api/history/changelog${dateSuffix}`);
    const entries = Array.isArray(cl?.entries) ? cl.entries : [];
    const compact = entries.map((e: any) => ({
      time: e.cairoTime || e.timestamp,
      type: e.type,
      summary: e.summary || e.message || e.description,
      details: e.details || e.diff || undefined,
    }));
    return {
      section,
      date: cl?.date || cleanDate || 'today',
      ...filterByQuery(compact, searchQuery || undefined, 40),
    };
  }

  if (section === 'cumulative_occupancy') {
    const monthParam = cleanDate ? `?month=${encodeURIComponent(cleanDate.slice(0, 7))}` : '';
    const [mtd, hist] = await Promise.all([
      fetchInternalJson(app, `/api/occupancy/cumulative${monthParam}`),
      fetchInternalJson(app, '/api/occupancy/cumulative/history?limit=6').catch(() => ({ summaries: [] })),
    ]);
    return {
      section,
      monthToDate: mtd,
      recentMonths: hist?.summaries || [],
    };
  }

  if (section === 'cumulative_or') {
    const monthParam = cleanDate ? `?month=${encodeURIComponent(cleanDate.slice(0, 7))}` : '';
    const [mtd, hist] = await Promise.all([
      fetchInternalJson(app, `/api/or/cumulative${monthParam}`),
      fetchInternalJson(app, '/api/or/cumulative/history?limit=6').catch(() => ({ summaries: [] })),
    ]);
    return {
      section,
      monthToDate: mtd,
      recentMonths: hist?.summaries || [],
    };
  }

  if (section === 'early_discharge') {
    const ed = await fetchInternalJson(app, '/api/early-discharge-rooms');
    const lines = String(ed?.text || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    return {
      section,
      rawText: ed?.text || '',
      ...filterByQuery(lines, searchQuery || undefined, 50),
    };
  }

  if (section === 'pending_discharge') {
    const pd = await fetchInternalJson(app, '/api/pending-discharge');
    const lines = String(pd?.text || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    return {
      section,
      rawText: pd?.text || '',
      ...filterByQuery(lines, searchQuery || undefined, 50),
    };
  }

  if (section === 'medical_plans' || section === 'exceeding_alos' || section === 'los_ranking' || section === 'insured_debts' || section === 'companion_status' || section === 'or_over_list') {
    const occData = await fetchInternalJson(app, '/api/occupancy/data');

    if (section === 'medical_plans') {
      const plans: any[] = Array.isArray(occData?.medicalPlans) ? occData.medicalPlans : [];
      const compact = plans.map((p) => ({
        room: p.room || p.colB || '',
        mrn: p.mrn || '',
        name: p.name || p.colD || '',
        physician: p.physician || p.colW || '',
        specialty: p.specialty || p.colX || '',
        contractor: p.contractor || p.colM || '',
        updatedAt: p.colAG || '',
        planText: String(p.planText || p.colAH || '').slice(0, 600),
      }));
      return {
        section,
        ...filterByQuery(compact, searchQuery || undefined, 15),
      };
    }

    if (section === 'exceeding_alos' || section === 'los_ranking') {
      const losList: any[] = Array.isArray(occData?.losData) ? occData.losData : [];
      const mapped = losList
        .map((p) => ({
          room: p.room || p.colB || '',
          mrn: p.mrn || p.colC || '',
          name: p.name || p.colD || '',
          physician: p.physician || p.colW || '',
          specialty: p.specialty || p.colX || '',
          diagnosis: p.diagnosis || p.colO || '',
          contractor: p.contractor || p.colM || '',
          los: Number(p.los || 0),
          alos: Number(p.alos || 0),
          variance: Number(p.variance ?? (Number(p.los || 0) - Number(p.alos || 0))),
        }))
        .filter((p) => (section === 'exceeding_alos' ? p.alos > 0 && p.los > p.alos : true))
        .sort((a, b) => (section === 'exceeding_alos' ? b.variance - a.variance : b.los - a.los));
      return {
        section,
        ...filterByQuery(mapped, searchQuery || undefined, 30),
      };
    }

    if (section === 'insured_debts') {
      const rows: any[] = Array.isArray(occData?.insuredDebtRows) ? occData.insuredDebtRows : [];
      return {
        section,
        ...filterByQuery(rows, searchQuery || undefined, 35),
      };
    }

    if (section === 'companion_status') {
      const rows: any[] = Array.isArray(occData?.companionStatus) ? occData.companionStatus : [];
      return {
        section,
        ...filterByQuery(rows, searchQuery || undefined, 35),
      };
    }

    if (section === 'or_over_list') {
      const rows: any[] = Array.isArray(occData?.overList) ? occData.overList : [];
      return {
        section,
        ...filterByQuery(rows, searchQuery || undefined, 35),
      };
    }
  }

  if (section === 'vip') {
    const vipFormatted = await fetchInternalJson(app, `/api/vip-cases/formatted${dateSuffix}`);
    const formattedText = String(vipFormatted?.text || '');
    const parsedCases = parseFormattedVipText(formattedText);
    return {
      section,
      dateLabel: cleanDate || 'current',
      formattedText,
      ...filterByQuery(parsedCases, searchQuery || undefined, 50),
    };
  }

  if (section === 'opd') {
    const opdData = await fetchInternalJson(app, '/api/opd/data');
    const sessions = Array.isArray(opdData?.sessions)
      ? opdData.sessions
      : Array.isArray(opdData?.items)
      ? opdData.items
      : Array.isArray(opdData)
      ? opdData
      : [];
    return {
      section,
      opdDate: opdData?.opdDate || opdData?.date || null,
      updatedAt: opdData?.updatedAt || null,
      ...filterByQuery(sessions, searchQuery || undefined, 40),
    };
  }

  if (section === 'opd_live') {
    const live = await fetchInternalJson(app, '/api/opd/live');
    const clinics = live?.data?.clinics || live?.data?.items || [];
    return {
      section,
      available: live?.available,
      updatedAt: live?.updatedAt,
      isStale: live?.isStale,
      summary: live?.data?.summary || live?.data?.totals || null,
      ...filterByQuery(Array.isArray(clinics) ? clinics : [], searchQuery || undefined, 40),
    };
  }

  if (section === 'procedures') {
    const proc = await fetchInternalJson(app, '/api/procedures/data');
    const cathItems = Array.isArray(proc?.cathlab?.items) ? proc.cathlab.items : [];
    const endoItems = Array.isArray(proc?.endoscopy?.items) ? proc.endoscopy.items : [];
    return {
      section,
      cathlab: {
        updatedAt: proc?.cathlab?.updatedAt || null,
        ...filterByQuery(cathItems, searchQuery || undefined, 25),
      },
      endoscopy: {
        updatedAt: proc?.endoscopy?.updatedAt || null,
        ...filterByQuery(endoItems, searchQuery || undefined, 25),
      },
    };
  }

  if (section === 'approvals') {
    const appr = await fetchInternalJson(app, '/api/approvals/data');
    const items = appr?.data?.items || appr?.data?.records || [];
    return {
      section,
      available: appr?.available,
      updatedAt: appr?.updatedAt,
      isStale: appr?.isStale,
      summary: appr?.data?.summary || null,
      ...filterByQuery(Array.isArray(items) ? items : [], searchQuery || undefined, 35),
    };
  }

  if (section === 'or_schedule') {
    const orPath = cleanDate
      ? `/api/history/or/detail?date=${encodeURIComponent(cleanDate)}`
      : '/api/occupancy/data';
    const data = await fetchInternalJson(app, orPath);
    const rawOrList = Array.isArray(data?.orList)
      ? data.orList
      : Array.isArray(data?.orData)
      ? data.orData
      : Array.isArray(data?.data?.orList)
      ? data.data.orList
      : [];
    const compactOr = rawOrList.map((item: any) => ({
      serial: item.serial,
      patientName: item.patientName || item.name,
      mrn: item.mrn || '',
      orRoom: item.orRoom || item.room || '',
      startTime: item.startTime || '',
      endTime: item.endTime || '',
      surgeonName: item.surgeonName || item.physician || '',
      operation: item.arOperationName || item.operationName || item.operation || '',
      contractor: item.contractorName || item.contractor || '',
      status: item.realStatus || item.status || '',
      admittedRoom: item.admittedRoom || item.currentRoom || '',
    }));
    return {
      section,
      date: data?.date || cleanDate || 'current',
      totalCases: typeof data?.totalCases === 'number' ? data.totalCases : compactOr.length,
      matchedInpatients: typeof data?.matched === 'number' ? data.matched : undefined,
      outpatients: typeof data?.outpatients === 'number' ? data.outpatients : undefined,
      ...filterByQuery(compactOr, searchQuery || undefined, 40),
    };
  }

  // Occupancy / Admissions / Discharges / Dialysis / Debts / Transfers / Summary
  const [preview, liveOccData] = await Promise.all([
    fetchInternalJson(app, `/api/reports/refined-combined-preview${dateSuffix}`),
    !cleanDate
      ? fetchInternalJson(app, '/api/occupancy/data').catch(() => null)
      : Promise.resolve(null),
  ]);

  const activePatients = Array.isArray(preview?.activePatients) ? preview.activePatients : [];
  const entries = Array.isArray(preview?.entries) ? preview.entries : [];
  const dialysis = Array.isArray(preview?.dialysis) ? preview.dialysis : [];
  const discharged = Array.isArray(preview?.discharged) ? preview.discharged : [];
  const debts = Array.isArray(preview?.debts) ? preview.debts : [];
  const transfers = Array.isArray(preview?.transfers) ? preview.transfers : [];
  const losData: any[] = Array.isArray(liveOccData?.losData) ? liveOccData.losData : [];

  // Index losData by MRN and by normalized room+name so occupancy patients get specialty, diagnosis & LOS
  const losByMrn = new Map<string, any>();
  const losByRoom = new Map<string, any>();
  const bySpecialty: Record<string, number> = {};
  for (const item of losData) {
    const spec = String(item?.specialty || item?.colX || '').trim();
    if (spec) {
      bySpecialty[spec] = (bySpecialty[spec] || 0) + 1;
    }
    const mrnKey = String(item?.mrn || item?.colC || '').trim();
    if (mrnKey) losByMrn.set(mrnKey, item);
    const roomKey = String(item?.room || item?.colB || '').trim().toLowerCase();
    if (roomKey) losByRoom.set(roomKey, item);
  }

  const activeInpatientsOnly = activePatients.filter((p: any) => !isNonInpatientRow(p));
  const excludedNonInpatientsCount = Math.max(0, activePatients.length - activeInpatientsOnly.length);

  const enrichedOccupancy =
    losData.length > 0 && activeInpatientsOnly.length === 0
      ? losData.map((item: any) => ({
          room: item.room || item.colB,
          name: item.name || item.colD,
          mrn: item.mrn || item.colC,
          physician: item.physician || item.colW,
          specialty: item.specialty || item.colX || '',
          diagnosis: item.diagnosis || item.colO || '',
          contractor: item.contractor || item.colM || '',
          admissionDate: item.date || item.colA || '',
          los: item.los,
          alos: item.alos,
        }))
      : activeInpatientsOnly.map((p: any) => {
          const mrnKey = String(p.mrn || '').trim();
          const roomKey = String(p.room || '').trim().toLowerCase();
          const losMatch = (mrnKey && losByMrn.get(mrnKey)) || (roomKey && losByRoom.get(roomKey));
          return {
            room: p.room,
            name: p.name,
            mrn: p.mrn || losMatch?.mrn || '',
            physician: p.physician || p.doctor || losMatch?.physician || '',
            specialty: p.specialty || losMatch?.specialty || losMatch?.colX || '',
            diagnosis: p.diagnosis || losMatch?.diagnosis || losMatch?.colO || '',
            contractor: p.contractor || losMatch?.contractor || '',
            admissionDate: p.date || p.admissionDate || losMatch?.date || '',
            los: losMatch?.los,
            alos: losMatch?.alos,
          };
        });

  const authoritativeAdmittedCount =
    losData.length > 0 && !cleanDate ? losData.length : enrichedOccupancy.length;

  if (section === 'summary') {
    const totalPositiveDebt = debts.reduce((sum: number, d: any) => {
      const rem = parseFloat(String(d?.remaining ?? d?.balance ?? d?.amount ?? 0).replace(/[^0-9.-]+/g, ''));
      return sum + (Number.isFinite(rem) && rem > 0 ? rem : 0);
    }, 0);
    return {
      section: 'summary',
      dateLabel: preview?.dateLabel || cleanDate || 'current',
      counts: {
        admittedInpatientsCount: authoritativeAdmittedCount,
        excludedNonInpatientsCount,
        vipCount: typeof liveOccData?.vipCount === 'number' ? liveOccData.vipCount : undefined,
        orListCount: typeof liveOccData?.orListCount === 'number' ? liveOccData.orListCount : undefined,
        todayAdmissions: entries.length,
        dialysisSessions: dialysis.length,
        todayDischarges: discharged.length,
        cashDebtCases: debts.length,
        totalPositiveCashDebt: Number(totalPositiveDebt.toFixed(2)),
        transfers: transfers.length,
      },
      bySpecialty,
    };
  }

  const sectionMap: Record<string, any[]> = {
    occupancy: enrichedOccupancy,
    admissions: entries,
    discharges: discharged,
    dialysis,
    debts,
    cash_debts: debts,
    transfers,
  };

  const targetList = sectionMap[section] || [];
  return {
    section,
    dateLabel: preview?.dateLabel || cleanDate || 'current',
    ...(section === 'occupancy'
      ? {
          admittedInpatientsCount: authoritativeAdmittedCount,
          excludedNonInpatientsCount,
          ...(Object.keys(bySpecialty).length > 0 ? { bySpecialty } : {}),
        }
      : {}),
    ...filterByQuery(targetList, searchQuery || undefined, 40),
  };
}

/**
 * 360° cross-app patient / room lookup combining occupancy, specialty/LOS, SBAR medical plan,
 * VIP status, cash & insured debts, companion, transfers, OR list, approvals, procedures & pending discharge.
 */
export async function lookupPatientAcrossApp(
  app: Express,
  query: string
): Promise<Record<string, any>> {
  const q = normalizeArabicText(query || '').toLowerCase();
  if (!q) {
    return { error: 'Please provide a patient name, room number, or MRN to look up.' };
  }
  const qCompact = q.replace(/[\s\-_/]+/g, '');
  // Normalize unit bed queries like "icu 1" -> matches "ICU Bed 1" / "ICU Room 1" (and NOT "ICU Bed 10")
  const unitBedMatch = q.match(
    /^(icu\s*vip|vip\s*icu|vip\s*isolation|icu|sicu|ccu|nicu|picu|er)\s*(?:bed|room)?\s*#?\s*(\d{1,2}[ab]?)$/i
  );
  const unitBedRe = unitBedMatch
    ? new RegExp(
        `(?:^|[^a-z0-9])${unitBedMatch[1].replace(/\s+/g, '\\s*')}\\s*(?:bed|room)?\\s*#?\\s*${unitBedMatch[2]}(?=$|[^0-9])`,
        'i'
      )
    : null;

  const [occData, vipFormatted, approvalsData, proceduresData] = await Promise.all([
    fetchInternalJson(app, '/api/occupancy/data').catch(() => ({})),
    fetchInternalJson(app, '/api/vip-cases/formatted').catch(() => ({ text: '' })),
    fetchInternalJson(app, '/api/approvals/data').catch(() => ({})),
    fetchInternalJson(app, '/api/procedures/data').catch(() => ({})),
  ]);

  const matches = (obj: any) => {
    const hay = normalizeArabicText(JSON.stringify(obj || '')).toLowerCase();
    if (unitBedRe) {
      return unitBedRe.test(hay);
    }
    if (hay.includes(q)) return true;
    const hayNoBed = hay.replace(/\b(?:bed|room)\b/g, '').replace(/[\s\-_/]+/g, '');
    return qCompact.length >= 3 && hayNoBed.includes(qCompact);
  };

  const losMatches = (Array.isArray(occData?.losData) ? occData.losData : [])
    .filter(matches)
    .slice(0, 10)
    .map((p: any) => ({
      room: p.room || p.colB,
      mrn: p.mrn || p.colC,
      name: p.name || p.colD,
      physician: p.physician || p.colW,
      specialty: p.specialty || p.colX,
      diagnosis: p.diagnosis || p.colO,
      contractor: p.contractor || p.colM,
      admissionDate: p.date || p.colA,
      los: p.los,
      alos: p.alos,
    }));

  const rawRowMatches = (Array.isArray(occData?.rows) ? occData.rows.slice(3) : [])
    .filter(matches)
    .slice(0, 10)
    .map((r: any[]) => ({
      room: r[0],
      name: r[1],
      physician: r[2],
      contractor: r[3],
      admissionDate: r[4],
      mrn: r[5],
    }));

  const medicalPlans = (Array.isArray(occData?.medicalPlans) ? occData.medicalPlans : [])
    .filter(matches)
    .slice(0, 5)
    .map((p: any) => ({
      room: p.room || p.colB,
      name: p.name || p.colD,
      mrn: p.mrn,
      updatedAt: p.colAG,
      planText: String(p.planText || p.colAH || '').slice(0, 1200),
    }));

  const vipMatches = parseFormattedVipText(vipFormatted?.text || '').filter(matches);
  const cashDebts = (Array.isArray(occData?.debtRows) ? occData.debtRows : []).filter(matches).slice(0, 5);
  const insuredDebts = (Array.isArray(occData?.insuredDebtRows) ? occData.insuredDebtRows : []).filter(matches).slice(0, 5);
  const companions = (Array.isArray(occData?.companionStatus) ? occData.companionStatus : []).filter(matches).slice(0, 5);
  const transfers = (Array.isArray(occData?.transfers) ? occData.transfers : []).filter(matches).slice(0, 5);
  const orCases = (Array.isArray(occData?.orList) ? occData.orList : []).filter(matches).slice(0, 5);
  const discharged = (Array.isArray(occData?.dischargedRows) ? occData.dischargedRows : []).filter(matches).slice(0, 5);
  const approvals = (Array.isArray(approvalsData?.data?.items) ? approvalsData.data.items : []).filter(matches).slice(0, 5);
  const cathlab = (Array.isArray(proceduresData?.cathlab?.items) ? proceduresData.cathlab.items : []).filter(matches).slice(0, 5);
  const endoscopy = (Array.isArray(proceduresData?.endoscopy?.items) ? proceduresData.endoscopy.items : []).filter(matches).slice(0, 5);
  const pendingDischargeLines = String(occData?.pendingDischargePatientsText || '')
    .split(/\r?\n/)
    .filter((l) => l.toLowerCase().includes(q));

  return {
    query,
    inpatientDetails: losMatches.length > 0 ? losMatches : rawRowMatches,
    isVipMatch: vipMatches.length > 0,
    vipMatches,
    medicalPlans,
    cashDebts,
    insuredDebts,
    companions,
    transfers,
    orCases,
    dischargedToday: discharged,
    approvals,
    cathlab,
    endoscopy,
    pendingDischarge: pendingDischargeLines,
  };
}

/**
 * Aggregates full system health: Cloudflare Gateway ping, WhatsApp Green API state,
 * Power BI sync status, Supabase DB status, and optional recent login audit logs.
 */
export async function getFullSystemHealth(
  app: Express,
  options: { includeGateway?: boolean; includeLogins?: boolean; freshGateway?: boolean } = {},
  fetchImpl: typeof fetch = fetch
): Promise<Record<string, any>> {
  const includeGateway = options.includeGateway !== false;
  const includeLogins = Boolean(options.includeLogins);

  const [gateway, whatsapp, syncStatus, dbStatus, logins] = await Promise.all([
    includeGateway
      ? fetchGatewayPingStatus(Boolean(options.freshGateway), fetchImpl).catch((e) => ({
          error: e?.message || 'Gateway check failed',
        }))
      : Promise.resolve(undefined),
    fetchInternalJson(app, '/api/whatsapp/status').catch((e) => ({
      error: e?.message || 'WhatsApp status failed',
    })),
    fetchInternalJson(app, '/api/database/auto-sync-status').catch((e) => ({
      error: e?.message || 'Sync status failed',
    })),
    fetchInternalJson(app, '/api/db-status').catch((e) => ({
      error: e?.message || 'DB status failed',
    })),
    includeLogins
      ? fetchInternalJson(app, '/api/logins').catch((e) => ({
          error: e?.message || 'Login logs failed',
        }))
      : Promise.resolve(undefined),
  ]);

  const result: Record<string, any> = {
    whatsapp,
    syncStatus,
    database: {
      status: dbStatus?.status,
      provider: dbStatus?.provider,
      stateRowsCount: dbStatus?.stateRowsCount,
      memoryStatus: dbStatus?.memoryStatus,
      error: dbStatus?.error,
    },
  };

  if (includeGateway) {
    result.gateway = gateway;
  }
  if (includeLogins) {
    const rawLogs = Array.isArray(logins) ? logins : logins?.logs || [];
    result.recentLogins = rawLogs.slice(0, 20).map((l: any) => ({
      email: l.email,
      displayName: l.displayName,
      timestamp: l.timestamp,
      ipAddress: l.ipAddress,
    }));
  }
  return result;
}

const DEFAULT_GATEWAY_CHECK_URL = 'https://elite-occu-gateway.pages.dev/api/check';

export async function fetchGatewayPingStatus(
  fresh = false,
  fetchImpl: typeof fetch = fetch
): Promise<Record<string, any>> {
  const baseOrigin = (process.env.GATEWAY_ORIGIN || '').split(',')[0].trim().replace(/\/+$/, '');
  const baseUrl = baseOrigin ? `${baseOrigin}/api/check` : DEFAULT_GATEWAY_CHECK_URL;
  const url = fresh ? `${baseUrl}?fresh=1` : baseUrl;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`Gateway check failed (HTTP ${res.status}): ${text.slice(0, 200)}`);
    }
    return JSON.parse(text);
  } finally {
    clearTimeout(timer);
  }
}
