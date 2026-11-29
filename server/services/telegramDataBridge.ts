import { EventEmitter } from 'events';
import type { Express } from 'express';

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
  | 'admissions'
  | 'discharges'
  | 'dialysis'
  | 'debts'
  | 'transfers'
  | 'vip'
  | 'or_schedule'
  | 'opd'
  | 'opd_live'
  | 'procedures'
  | 'approvals'
  | 'sync_status';

export const HOSPITAL_DATA_SECTIONS: HospitalDataSection[] = [
  'summary',
  'occupancy',
  'admissions',
  'discharges',
  'dialysis',
  'debts',
  'transfers',
  'vip',
  'or_schedule',
  'opd',
  'opd_live',
  'procedures',
  'approvals',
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
  'vip',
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
  // If every word is a generic stopword or a YYYY-MM-DD date, treat as unfiltered
  const words = raw.split(/\s+/).filter(Boolean);
  const meaningful = words.filter(
    (w) => !GENERIC_SEARCH_STOPWORDS.has(w) && !/^\d{4}-\d{2}-\d{2}$/.test(w)
  );
  return meaningful.join(' ').trim();
}

function filterByQuery<T>(
  items: T[],
  query?: string,
  maxItems = 35
): { unfilteredTotal: number; total: number; shown: number; items: T[] } {
  const q = normalizeSearchQuery(query);
  const filtered = q
    ? items.filter((item) => JSON.stringify(item).toLowerCase().includes(q))
    : items;
  return {
    unfilteredTotal: items.length,
    total: filtered.length,
    shown: Math.min(filtered.length, maxItems),
    items: filtered.slice(0, maxItems),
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

  const enrichedOccupancy =
    losData.length > 0 && activePatients.length === 0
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
      : activePatients.map((p: any) => {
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

  if (section === 'summary') {
    const totalPositiveDebt = debts.reduce((sum: number, d: any) => {
      const rem = parseFloat(String(d?.remaining ?? d?.balance ?? d?.amount ?? 0).replace(/[^0-9.-]+/g, ''));
      return sum + (Number.isFinite(rem) && rem > 0 ? rem : 0);
    }, 0);
    return {
      section: 'summary',
      dateLabel: preview?.dateLabel || cleanDate || 'current',
      counts: {
        activePatients: activePatients.length,
        inpatientsWithSpecialty: losData.length,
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
    transfers,
  };

  const targetList = sectionMap[section] || [];
  return {
    section,
    dateLabel: preview?.dateLabel || cleanDate || 'current',
    ...(section === 'occupancy' && Object.keys(bySpecialty).length > 0 ? { bySpecialty } : {}),
    ...filterByQuery(targetList, searchQuery || undefined, 40),
  };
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
