import crypto from 'crypto';
import type { TelegramInlineKeyboardMarkup } from './telegramCommandCenter.js';

export type HmisCategoryKey =
  | 'radiology'
  | 'lab'
  | 'medical_reports'
  | 'invoice_inpatient'
  | 'invoice_er';

export type HmisDateMode = 'all' | 'today' | 'last_7d' | 'specific';

export type HmisInvoiceMode = 'detailed_date' | 'summarized' | 'both';

export type HmisNurseDischargeStatus = 'MedicalDischarge' | 'FinancialDischarge';

export type HmisNurseDischargeAction =
  | 'cancel_medical'
  | 'cancel_financial'
  | 'physical_discharge';

export interface HmisNurseDischargeCase {
  episodeGuid: string;
  bedGuid: string;
  patientGuid: string;
  mrn: string;
  name: string;
  nameEn?: string;
  bed: string;
  structure?: string;
  admissionStatus: HmisNurseDischargeStatus;
  hasDischargeRequest: boolean;
  admissionDate?: string;
}

export interface HmisPatientSummary {
  patientGuid: string;
  name: string;
  mrn: string;
  age?: string;
  gender?: string;
}

export interface HmisEpisodeSummary {
  visitGuid: string;
  conditionGuid: string;
  date: string;
  type: string;
  clinic: string;
  title?: string;
}

export interface HmisInventoryCounts {
  radiology: number;
  lab: number;
  medical_reports: number;
  invoice_inpatient: number;
  invoice_er: number;
}

export interface HmisCrawlerSession {
  sessionId: string;
  chatId: string;
  step:
    | 'awaiting_query'
    | 'pick_patient'
    | 'pick_episode'
    | 'preview'
    | 'awaiting_date'
    | 'fetching'
    | 'done'
    | 'nd_list'
    | 'nd_case'
    | 'nd_confirm'
    | 'awaiting_nd_search';
  createdAt: string;
  updatedAt: string;
  query?: string;
  patients?: HmisPatientSummary[];
  selectedPatient?: HmisPatientSummary;
  episodes?: HmisEpisodeSummary[];
  selectedEpisodeIdx?: 'all' | number;
  inventoryCounts?: HmisInventoryCounts;
  inventoryDateRange?: { from?: string; to?: string };
  selectedTypes: HmisCategoryKey[];
  dateMode: HmisDateMode;
  targetDate?: string;
  invoiceMode?: HmisInvoiceMode;
  statusMessageId?: number;
  nurseDischargeCases?: HmisNurseDischargeCase[];
  nurseDischargeSearch?: string;
  selectedDischargeIdx?: number;
  pendingDischargeAction?: HmisNurseDischargeAction;
}

export interface HmisCrawlerJob {
  jobId: string;
  action:
    | 'search'
    | 'episodes'
    | 'preview'
    | 'fetch'
    | 'quick_fetch'
    | 'nurse_discharge_list'
    | 'nurse_discharge_exec';
  sessionId: string;
  chatId: string;
  createdAt: string;
  payload: Record<string, any>;
}

export interface ParsedHmisCommand {
  query: string;
  quickCategories?: HmisCategoryKey[];
  invoiceMode: HmisInvoiceMode;
}

const HMIS_SHORTCUT_CATEGORIES: Record<string, HmisCategoryKey[]> = {
  inv: ['invoice_inpatient', 'invoice_er'],
  invoice: ['invoice_inpatient', 'invoice_er'],
  invoices: ['invoice_inpatient', 'invoice_er'],
  lab: ['lab'],
  labs: ['lab'],
  rad: ['radiology'],
  radiology: ['radiology'],
  rep: ['medical_reports'],
  report: ['medical_reports'],
  reports: ['medical_reports'],
  med: ['medical_reports'],
  all: ['radiology', 'lab', 'medical_reports', 'invoice_inpatient', 'invoice_er'],
};

const HMIS_SHORTCUT_INVOICE_MODES: Record<string, HmisInvoiceMode> = {
  sum: 'summarized',
  summary: 'summarized',
  summarized: 'summarized',
  both: 'both',
  det: 'detailed_date',
  detailed: 'detailed_date',
};

export function parseHmisCommandInput(raw: string): ParsedHmisCommand {
  const clean = String(raw || '').trim();
  if (!clean) {
    return { query: '', invoiceMode: 'detailed_date' };
  }
  const tokens = clean.split(/\s+/);
  let invoiceMode: HmisInvoiceMode = 'detailed_date';
  let quickCategories: HmisCategoryKey[] | undefined;

  if (tokens.length >= 2) {
    const last = tokens[tokens.length - 1].toLowerCase();
    if (last in HMIS_SHORTCUT_INVOICE_MODES) {
      invoiceMode = HMIS_SHORTCUT_INVOICE_MODES[last];
      const prev = tokens.length >= 3 ? tokens[tokens.length - 2].toLowerCase() : '';
      if (prev in HMIS_SHORTCUT_CATEGORIES) {
        quickCategories = HMIS_SHORTCUT_CATEGORIES[prev];
        return {
          query: tokens.slice(0, -2).join(' ').trim(),
          quickCategories,
          invoiceMode,
        };
      }
    } else if (last in HMIS_SHORTCUT_CATEGORIES) {
      quickCategories = HMIS_SHORTCUT_CATEGORIES[last];
      return {
        query: tokens.slice(0, -1).join(' ').trim(),
        quickCategories,
        invoiceMode,
      };
    }
  }
  return { query: clean, invoiceMode };
}

export const HMIS_QUEUE_PATH = 'settings/hmis_crawler_queue';
export const HMIS_SESSIONS_PATH = 'settings/hmis_crawler_sessions';
export const HMIS_SESSION_TTL_MS = 30 * 60 * 1000; // 30 minutes
export const HMIS_JOB_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const HMIS_PDF_CALLBACK_DATA = 'cc:hmis_pdf';

export const ALL_HMIS_CATEGORIES: HmisCategoryKey[] = [
  'radiology',
  'lab',
  'medical_reports',
  'invoice_inpatient',
  'invoice_er',
];

const CATEGORY_LABELS: Record<HmisCategoryKey, string> = {
  radiology: 'Rad',
  lab: 'Lab',
  medical_reports: 'Med Rep',
  invoice_inpatient: 'IP Inv',
  invoice_er: 'ER Inv',
};

const ARABIC_INDIC_DIGIT_MAP: Record<string, string> = {
  '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4',
  '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
  '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4',
  '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
};

export function normalizeHmisDigits(text: string): string {
  return String(text || '')
    .split('')
    .map((ch) => ARABIC_INDIC_DIGIT_MAP[ch] ?? ch)
    .join('')
    .trim();
}

export function parseHmisDateInput(raw: string): string | null {
  const s = normalizeHmisDigits(raw);
  const iso = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(s);
  if (iso) {
    const y = Number(iso[1]);
    const m = Number(iso[2]);
    const d = Number(iso[3]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31 && y >= 2000 && y <= 2099) {
      return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }
  const dmy = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(s);
  if (dmy) {
    const d = Number(dmy[1]);
    const m = Number(dmy[2]);
    const y = Number(dmy[3]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31 && y >= 2000 && y <= 2099) {
      return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }
  return null;
}

export function extractHmisCommandQuery(text: string): string | null {
  const raw = String(text || '').trim();
  const match = /^\/hmis(?:@[A-Za-z0-9_]+)?(?:\s+([\s\S]+))?$/i.exec(raw);
  if (!match) return null;
  return (match[1] || '').trim();
}

export function generateShortId(prefix = ''): string {
  const rand = crypto.randomBytes(4).toString('hex');
  return prefix ? `${prefix}_${rand}` : rand;
}

export function formatDateModeLabel(mode: HmisDateMode, targetDate?: string): string {
  switch (mode) {
    case 'today':
      return 'Today';
    case 'last_7d':
      return 'Last 7d';
    case 'specific':
      return targetDate ? targetDate : 'Specific';
    default:
      return 'All Dates';
  }
}

export function formatInvoiceModeLabel(mode?: HmisInvoiceMode): string {
  switch (mode) {
    case 'summarized':
      return 'Summarized';
    case 'both':
      return 'Detailed + Summarized';
    default:
      return 'Company Detailed Date';
  }
}

export function nextInvoiceMode(mode?: HmisInvoiceMode): HmisInvoiceMode {
  switch (mode) {
    case 'summarized':
      return 'both';
    case 'both':
      return 'detailed_date';
    default:
      return 'summarized';
  }
}

export function totalInventoryCount(counts?: HmisInventoryCounts | null): number {
  if (!counts) return 0;
  return (
    (Number(counts.radiology) || 0) +
    (Number(counts.lab) || 0) +
    (Number(counts.medical_reports) || 0) +
    (Number(counts.invoice_inpatient) || 0) +
    (Number(counts.invoice_er) || 0)
  );
}

export function defaultSelectedTypesFromCounts(
  counts: HmisInventoryCounts
): HmisCategoryKey[] {
  return ALL_HMIS_CATEGORIES.filter((k) => (Number(counts[k]) || 0) > 0);
}

export function buildHmisPdfButtonMarkup(): TelegramInlineKeyboardMarkup {
  return {
    inline_keyboard: [[{ text: '📄 Convert to PDF', callback_data: HMIS_PDF_CALLBACK_DATA }]],
  };
}

export function buildPatientPickerView(
  session: HmisCrawlerSession
): { text: string; replyMarkup: TelegramInlineKeyboardMarkup } {
  const patients = (session.patients || []).slice(0, 8);
  const lines = [
    `🔎 Found ${session.patients?.length || 0} HMIS patient(s) for "${session.query || ''}":`,
    'Tap a patient to view their episodes:',
  ];
  const rows = patients.map((p, idx) => [
    {
      text: `${p.name.slice(0, 32)} — ${p.mrn || 'No MRN'}`,
      callback_data: `cc:hmis_p:${session.sessionId}:${idx}`,
    },
  ]);
  rows.push([{ text: '❌ Cancel', callback_data: `cc:hmis_x:${session.sessionId}` }]);
  return {
    text: lines.join('\n'),
    replyMarkup: { inline_keyboard: rows },
  };
}

export function buildEpisodePickerView(
  session: HmisCrawlerSession
): { text: string; replyMarkup: TelegramInlineKeyboardMarkup } {
  const p = session.selectedPatient;
  const episodes = session.episodes || [];
  const lines = [
    `👤 ${p?.name || 'Patient'} (MRN: ${p?.mrn || 'N/A'})`,
    `Found ${episodes.length} episode(s). Select an episode to scan available documents:`,
  ];
  const rows: Array<Array<{ text: string; callback_data: string }>> = [
    [
      {
        text: `📚 All Episodes (${episodes.length})`,
        callback_data: `cc:hmis_e:${session.sessionId}:all`,
      },
    ],
  ];
  episodes.slice(0, 8).forEach((ep, idx) => {
    const labelParts = [ep.date || 'Undated', ep.type || 'Visit'];
    if (ep.clinic) labelParts.push(ep.clinic.slice(0, 18));
    rows.push([
      {
        text: labelParts.join(' | '),
        callback_data: `cc:hmis_e:${session.sessionId}:${idx}`,
      },
    ]);
  });
  rows.push([{ text: '❌ Cancel', callback_data: `cc:hmis_x:${session.sessionId}` }]);
  return {
    text: lines.join('\n'),
    replyMarkup: { inline_keyboard: rows },
  };
}

export function buildPreviewView(
  session: HmisCrawlerSession
): { text: string; replyMarkup: TelegramInlineKeyboardMarkup } {
  const p = session.selectedPatient;
  const counts: HmisInventoryCounts = session.inventoryCounts || {
    radiology: 0,
    lab: 0,
    medical_reports: 0,
    invoice_inpatient: 0,
    invoice_er: 0,
  };
  const total = totalInventoryCount(counts);
  const episodes = session.episodes || [];
  const epLabel =
    session.selectedEpisodeIdx === 'all' || session.selectedEpisodeIdx === undefined
      ? `All Episodes (${episodes.length})`
      : (() => {
          const ep = episodes[session.selectedEpisodeIdx];
          return ep ? `${ep.date || 'Undated'} | ${ep.type || 'Visit'}` : 'Selected Episode';
        })();

  const dateLabel = formatDateModeLabel(session.dateMode, session.targetDate);
  const hasInvoices =
    (Number(counts.invoice_inpatient) || 0) > 0 ||
    (Number(counts.invoice_er) || 0) > 0 ||
    session.selectedTypes.includes('invoice_inpatient') ||
    session.selectedTypes.includes('invoice_er');
  const invoiceMode: HmisInvoiceMode = session.invoiceMode || 'detailed_date';
  const invoiceModeLabel = formatInvoiceModeLabel(invoiceMode);
  const rangeStr =
    session.inventoryDateRange?.from || session.inventoryDateRange?.to
      ? ` (${session.inventoryDateRange?.from || '?'} → ${session.inventoryDateRange?.to || '?'})`
      : '';

  const lines = [
    `📋 HMIS Preview — ${p?.name || 'Patient'} (MRN: ${p?.mrn || 'N/A'})`,
    `• Episode: ${epLabel}`,
    `• Date Filter: ${dateLabel}${session.dateMode === 'all' ? rangeStr : ''}`,
    ...(hasInvoices ? [`• Invoice Style: ${invoiceModeLabel}`] : []),
    `• Available: 🩻 Rad ${counts.radiology} · 🧪 Lab ${counts.lab} · 📋 Med Rep ${counts.medical_reports} · 🧾 IP Inv ${counts.invoice_inpatient} · 🚑 ER Inv ${counts.invoice_er}`,
    '',
    'Medical Reports, Labs & Invoices render using official HMIS print templates with a "Convert to PDF" button on each.',
  ];

  const isOn = (k: HmisCategoryKey) => session.selectedTypes.includes(k);
  const btn = (k: HmisCategoryKey, emoji: string) => ({
    text: `${isOn(k) ? '✅' : '⬜'} ${emoji} ${CATEGORY_LABELS[k]} (${counts[k] || 0})`,
    callback_data: `cc:hmis_t:${session.sessionId}:${k}`,
  });

  const rows: Array<Array<{ text: string; callback_data: string }>> = [];
  if (total > 0) {
    rows.push([
      {
        text: `⚡ Fetch All Available (${total})`,
        callback_data: `cc:hmis_fa:${session.sessionId}`,
      },
    ]);
  }
  rows.push([btn('radiology', '🩻'), btn('lab', '🧪'), btn('medical_reports', '📋')]);
  rows.push([btn('invoice_inpatient', '🧾'), btn('invoice_er', '🚑')]);
  if (hasInvoices) {
    rows.push([
      {
        text: `🧾 Invoice: ${invoiceModeLabel} ↻`,
        callback_data: `cc:hmis_im:${session.sessionId}`,
      },
    ]);
  }
  rows.push([
    {
      text: `📅 Date: ${dateLabel} ▾`,
      callback_data: `cc:hmis_dm:${session.sessionId}`,
    },
  ]);

  const actionRow: Array<{ text: string; callback_data: string }> = [
    {
      text: `🚀 Start Fetch (${session.selectedTypes.length})`,
      callback_data: `cc:hmis_go:${session.sessionId}`,
    },
  ];
  if (episodes.length > 1) {
    actionRow.push({
      text: '🔄 Episode',
      callback_data: `cc:hmis_ep:${session.sessionId}`,
    });
  }
  actionRow.push({ text: '❌ Cancel', callback_data: `cc:hmis_x:${session.sessionId}` });
  rows.push(actionRow);

  return {
    text: lines.join('\n'),
    replyMarkup: { inline_keyboard: rows },
  };
}

export function buildDatePickerView(
  session: HmisCrawlerSession
): { text: string; replyMarkup: TelegramInlineKeyboardMarkup } {
  const sid = session.sessionId;
  return {
    text: `📅 Select Date Filter for ${session.selectedPatient?.name || 'patient'}:`,
    replyMarkup: {
      inline_keyboard: [
        [
          { text: 'All Dates', callback_data: `cc:hmis_d:${sid}:all` },
          { text: 'Today', callback_data: `cc:hmis_d:${sid}:today` },
          { text: 'Last 7d', callback_data: `cc:hmis_d:${sid}:last_7d` },
        ],
        [
          { text: '✏️ Specific Date (YYYY-MM-DD)', callback_data: `cc:hmis_d:${sid}:specific` },
        ],
        [{ text: '⬅️ Back to Preview', callback_data: `cc:hmis_bp:${sid}` }],
      ],
    },
  };
}

function pruneSessionsMap(
  rawMap: Record<string, HmisCrawlerSession>,
  nowMs = Date.now()
): Record<string, HmisCrawlerSession> {
  const out: Record<string, HmisCrawlerSession> = {};
  for (const [k, s] of Object.entries(rawMap || {})) {
    if (!s || typeof s !== 'object') continue;
    const updatedMs = Date.parse(s.updatedAt || s.createdAt || '');
    if (!Number.isFinite(updatedMs) || nowMs - updatedMs <= HMIS_SESSION_TTL_MS) {
      out[k] = s;
    }
  }
  return out;
}

export function pruneHmisJobs(rawJobs: HmisCrawlerJob[], nowMs = Date.now()): HmisCrawlerJob[] {
  return (Array.isArray(rawJobs) ? rawJobs : []).filter((j) => {
    if (!j || !j.jobId) return false;
    const createdMs = Date.parse(j.createdAt || '');
    return !Number.isFinite(createdMs) || nowMs - createdMs <= HMIS_JOB_TTL_MS;
  });
}

export class HmisCrawlerStore {
  private static sessionsCache: { updatedAt: string; data: Record<string, HmisCrawlerSession> } | null = null;

  constructor(private readonly supabaseAdmin: any) {}

  private async readNode(path: string): Promise<any> {
    if (!this.supabaseAdmin) return null;
    if (path === HMIS_SESSIONS_PATH && HmisCrawlerStore.sessionsCache) {
      const { data: meta } = await this.supabaseAdmin
        .from('rtdb_nodes')
        .select('updated_at')
        .eq('path', path)
        .maybeSingle();
      if (meta?.updated_at && String(meta.updated_at) === HmisCrawlerStore.sessionsCache.updatedAt) {
        return HmisCrawlerStore.sessionsCache.data;
      }
    }
    const { data, error } = await this.supabaseAdmin
      .from('rtdb_nodes')
      .select('data, updated_at')
      .eq('path', path)
      .maybeSingle();
    if (error || !data) return null;
    if (path === HMIS_SESSIONS_PATH && data.updated_at) {
      HmisCrawlerStore.sessionsCache = {
        updatedAt: String(data.updated_at),
        data: (data.data ?? {}) as Record<string, HmisCrawlerSession>,
      };
    }
    return data.data ?? null;
  }

  private async writeNode(path: string, payload: any): Promise<void> {
    if (!this.supabaseAdmin) {
      throw new Error('Supabase admin client is not configured.');
    }
    const updatedAt = new Date().toISOString();
    const { error } = await this.supabaseAdmin.from('rtdb_nodes').upsert({
      path,
      data: payload,
      updated_at: updatedAt,
    });
    if (error) {
      throw new Error(`Failed to persist ${path}: ${error.message}`);
    }
    if (path === HMIS_SESSIONS_PATH) {
      HmisCrawlerStore.sessionsCache = {
        updatedAt,
        data: payload as Record<string, HmisCrawlerSession>,
      };
    }
  }

  public async getSessions(): Promise<Record<string, HmisCrawlerSession>> {
    const raw = (await this.readNode(HMIS_SESSIONS_PATH)) || {};
    return pruneSessionsMap(raw);
  }

  public async getSession(sessionId: string): Promise<HmisCrawlerSession | null> {
    const map = await this.getSessions();
    return map[sessionId] || null;
  }

  public async getActiveChatSession(
    chatId: string | number
  ): Promise<HmisCrawlerSession | null> {
    const map = await this.getSessions();
    const target = String(chatId);
    const matching = Object.values(map)
      .filter(
        (s) =>
          String(s.chatId) === target &&
          (s.step === 'awaiting_query' ||
            s.step === 'awaiting_date' ||
            s.step === 'awaiting_nd_search')
      )
      .sort((a, b) => Date.parse(b.updatedAt || '') - Date.parse(a.updatedAt || ''));
    return matching[0] || null;
  }

  public async saveSession(session: HmisCrawlerSession): Promise<HmisCrawlerSession> {
    const map = await this.getSessions();
    const updated: HmisCrawlerSession = {
      ...session,
      updatedAt: new Date().toISOString(),
    };
    map[updated.sessionId] = updated;
    await this.writeNode(HMIS_SESSIONS_PATH, map);
    return updated;
  }

  public async deleteSession(sessionId: string): Promise<void> {
    const map = await this.getSessions();
    if (sessionId in map) {
      delete map[sessionId];
      await this.writeNode(HMIS_SESSIONS_PATH, map);
    }
  }

  public async enqueueJob(
    job: Omit<HmisCrawlerJob, 'jobId' | 'createdAt'>
  ): Promise<HmisCrawlerJob> {
    const existing = (await this.readNode(HMIS_QUEUE_PATH)) || {};
    const jobs = pruneHmisJobs(Array.isArray(existing.jobs) ? existing.jobs : []);
    const newJob: HmisCrawlerJob = {
      ...job,
      jobId: generateShortId('hmis'),
      createdAt: new Date().toISOString(),
    };
    jobs.push(newJob);
    await this.writeNode(HMIS_QUEUE_PATH, { jobs });
    return newJob;
  }
}

export function getAllowedDischargeActions(
  item: HmisNurseDischargeCase
): HmisNurseDischargeAction[] {
  if (item.admissionStatus === 'MedicalDischarge') {
    return ['cancel_medical'];
  }
  if (item.admissionStatus === 'FinancialDischarge') {
    return item.hasDischargeRequest
      ? ['physical_discharge', 'cancel_financial']
      : ['cancel_financial'];
  }
  return [];
}

export function formatNurseDischargeActionLabel(action: HmisNurseDischargeAction): string {
  switch (action) {
    case 'cancel_medical':
      return '↩️ Cancel Medical Discharge';
    case 'cancel_financial':
      return '↩️ Cancel Financial Discharge';
    case 'physical_discharge':
      return '🚪 Physical Discharge';
  }
}

export function buildNurseDischargeListView(
  session: HmisCrawlerSession
): { text: string; replyMarkup: TelegramInlineKeyboardMarkup } {
  const sid = session.sessionId;
  const cases = session.nurseDischargeCases || [];
  const medCount = cases.filter((c) => c.admissionStatus === 'MedicalDischarge').length;
  const finCount = cases.filter((c) => c.admissionStatus === 'FinancialDischarge').length;
  const searchNote = session.nurseDischargeSearch
    ? `\n• Filter: "${session.nurseDischargeSearch}"`
    : '';
  const lines = [
    `🏥 HMIS Nurse Portal — Discharge Cases (${cases.length})${searchNote}`,
    `• 🟡 Medical Discharge: ${medCount} · 🟢 Financial Discharge: ${finCount}`,
    cases.length > 0
      ? 'Tap a patient below to see valid discharge actions:'
      : 'No active Medical/Financial Discharge cases match.',
  ];
  const rows: Array<Array<{ text: string; callback_data: string }>> = [];
  cases.slice(0, 12).forEach((c, idx) => {
    const badge = c.admissionStatus === 'FinancialDischarge' ? '🟢 Fin' : '🟡 Med';
    const bed = (c.bed || 'Bed').slice(0, 12);
    const nm = (c.name || c.nameEn || c.mrn || 'Patient').slice(0, 22);
    rows.push([
      {
        text: `${badge} | ${bed} — ${nm}`,
        callback_data: `cc:nd_p:${sid}:${idx}`,
      },
    ]);
  });
  rows.push([
    { text: '🔎 Search Room/MRN', callback_data: `cc:nd_s:${sid}` },
    { text: '🔄 Refresh', callback_data: `cc:nd_r:${sid}` },
  ]);
  rows.push([{ text: '❌ Close', callback_data: `cc:nd_x:${sid}` }]);
  return {
    text: lines.join('\n'),
    replyMarkup: { inline_keyboard: rows },
  };
}

export function buildNurseDischargeCaseView(
  session: HmisCrawlerSession
): { text: string; replyMarkup: TelegramInlineKeyboardMarkup } {
  const sid = session.sessionId;
  const idx = session.selectedDischargeIdx ?? -1;
  const c = session.nurseDischargeCases?.[idx];
  if (!c) {
    return buildNurseDischargeListView(session);
  }
  const allowed = getAllowedDischargeActions(c);
  const statusBadge =
    c.admissionStatus === 'FinancialDischarge'
      ? `🟢 Financial Discharge${c.hasDischargeRequest ? ' (Discharge Request Ready)' : ' (Awaiting Discharge Request)'}`
      : '🟡 Medical Discharge';
  const lines = [
    `🏥 Nurse Portal Case — ${c.bed || 'Bed N/A'}`,
    `• Patient: ${c.name || c.nameEn || 'Unknown'}`,
    `• MRN: ${c.mrn || 'N/A'}`,
    ...(c.structure ? [`• Unit: ${c.structure}`] : []),
    ...(c.admissionDate ? [`• Admitted: ${c.admissionDate.replace('T', ' ').split('.')[0]}`] : []),
    `• HMIS Status: ${statusBadge}`,
    '',
    'Select an action (confirmation required):',
  ];
  const rows: Array<Array<{ text: string; callback_data: string }>> = allowed.map((act) => [
    {
      text: formatNurseDischargeActionLabel(act),
      callback_data: `cc:nd_a:${sid}:${act}`,
    },
  ]);
  rows.push([
    { text: '⬅️ Back to List', callback_data: `cc:nd_b:${sid}` },
    { text: '❌ Close', callback_data: `cc:nd_x:${sid}` },
  ]);
  return {
    text: lines.join('\n'),
    replyMarkup: { inline_keyboard: rows },
  };
}

export function buildNurseDischargeConfirmView(
  session: HmisCrawlerSession
): { text: string; replyMarkup: TelegramInlineKeyboardMarkup } {
  const sid = session.sessionId;
  const idx = session.selectedDischargeIdx ?? -1;
  const c = session.nurseDischargeCases?.[idx];
  const act = session.pendingDischargeAction;
  if (!c || !act) {
    return buildNurseDischargeListView(session);
  }
  const label = formatNurseDischargeActionLabel(act);
  const warn =
    act === 'physical_discharge'
      ? '\n\n⚠️ This closes the HMIS episode and marks the bed VacantDirty (cannot be undone from Nurse Portal). No patient SMS will be sent.'
      : '\n\nThis updates the live HMIS Nurse Portal order immediately.';
  const text = [
    `⚠️ Confirm ${label}`,
    `• Patient: ${c.name || c.nameEn || 'Unknown'}`,
    `• Bed: ${c.bed || 'N/A'} | MRN: ${c.mrn || 'N/A'}`,
    `• Current Status: ${c.admissionStatus}${warn}`,
  ].join('\n');
  return {
    text,
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '✅ Confirm', callback_data: `cc:nd_c:${sid}:${act}` },
          { text: '⬅️ Back', callback_data: `cc:nd_p:${sid}:${idx}` },
        ],
        [{ text: '❌ Cancel', callback_data: `cc:nd_x:${sid}` }],
      ],
    },
  };
}
