import { formatArabicWeekdayAndDate } from '../procedureExcelGenerator.js';

export type CronJobKey =
  | 'whatsapp_morning'
  | 'whatsapp_night'
  | 'opd_purge'
  | 'daily_reset'
  | 'manual_whatsapp';

export type CronReportItemKey =
  | 'combined_sheets'
  | 'simple_or_list'
  | 'endoscopy_list'
  | 'cathlab_list'
  | 'opd_schedule'
  | 'empty_rooms_ascending'
  | 'vip_cases_text'
  | 'vip_sbar_text';

export type ReportDayMode = 'today' | 'tomorrow';

export interface SelectedReportItem {
  key: CronReportItemKey;
  dayMode?: ReportDayMode;
}

export interface CronRunItemOutcome {
  key: CronReportItemKey;
  label: string;
  dayMode?: ReportDayMode;
  targetDate?: string;
  status: 'sent' | 'sent_empty_notice' | 'skipped' | 'error';
  sentCount: number;
  note?: string;
}

export interface CronRunRecord {
  id: string;
  jobKey: CronJobKey;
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

export interface CronMonitorStorePayload {
  runs: CronRunRecord[];
  lastAutoRunByJob: Record<string, string>;
  updatedAt: string;
}

export const CRON_HISTORY_NODE_PATH = 'state/cron_monitor_history';
export const MAX_CRON_HISTORY_RUNS = 60;
const CACHE_TTL_MS = 30_000;

export const REPORT_ITEM_LABELS: Record<CronReportItemKey, string> = {
  combined_sheets: "Combined Mohanad's Sheets (All Images)",
  simple_or_list: 'Simple OR List Sheet',
  endoscopy_list: 'Endoscopy List Sheet',
  cathlab_list: 'Cath Lab List Sheet',
  opd_schedule: 'OPD Schedule Sheet',
  empty_rooms_ascending: 'Empty Rooms (Ascending by Floor & Room)',
  vip_cases_text: 'Formatted VIP Cases (Text)',
  vip_sbar_text: 'VIP Cases SBAR Notes (Text)',
};

export function buildMorning9amItems(): SelectedReportItem[] {
  return [
    { key: 'combined_sheets', dayMode: 'today' },
    { key: 'simple_or_list', dayMode: 'today' },
    { key: 'endoscopy_list', dayMode: 'today' },
    { key: 'cathlab_list', dayMode: 'today' },
    { key: 'opd_schedule', dayMode: 'today' },
    { key: 'empty_rooms_ascending', dayMode: 'today' },
    { key: 'vip_cases_text', dayMode: 'today' },
    { key: 'vip_sbar_text', dayMode: 'today' },
  ];
}

export function buildNight1150pmItems(): SelectedReportItem[] {
  return [
    { key: 'combined_sheets', dayMode: 'today' },
    { key: 'simple_or_list', dayMode: 'tomorrow' },
    { key: 'endoscopy_list', dayMode: 'tomorrow' },
    { key: 'cathlab_list', dayMode: 'tomorrow' },
    { key: 'opd_schedule', dayMode: 'tomorrow' },
    { key: 'empty_rooms_ascending', dayMode: 'today' },
    { key: 'vip_cases_text', dayMode: 'today' },
    { key: 'vip_sbar_text', dayMode: 'today' },
  ];
}

export interface VipSbarEntryInput {
  patientName: string;
  room: string;
  physician?: string;
  updatedDate?: string;
  sbarText: string;
}

/**
 * Formats matched VIP SBAR medical updates into emoji-free WhatsApp text message(s).
 * Splits cleanly between patients if total length exceeds maxChunkChars so Green API
 * never truncates long clinical handover notes.
 */
export function formatVipSbarMessageChunks(
  entries: VipSbarEntryInput[],
  dateLabel: string,
  maxChunkChars = 3500
): string[] {
  if (!Array.isArray(entries) || entries.length === 0) {
    return [];
  }

  const blocks = entries.map((e, idx) => {
    const lines = [`${idx + 1}- *${e.patientName}* | ${e.room}`];
    if (e.physician && e.physician !== '-') {
      lines.push(`Physician: ${e.physician}`);
    }
    if (e.updatedDate && e.updatedDate !== '-') {
      lines.push(`Updated: ${e.updatedDate}`);
    }
    lines.push(`SBAR: ${e.sbarText || 'خطة علاجية تحت المتابعة السريرية'}`);
    return lines.join('\n');
  });

  const baseHeader = `*VIP Cases SBAR Medical Updates (${dateLabel})*`;
  const singleAttempt = `${baseHeader}\n\n${blocks.join('\n\n')}`;
  if (singleAttempt.length <= maxChunkChars) {
    return [singleAttempt];
  }

  const rawChunks: string[][] = [];
  let current: string[] = [];
  let currentLen = baseHeader.length + 18;

  for (const block of blocks) {
    if (current.length > 0 && currentLen + block.length + 2 > maxChunkChars) {
      rawChunks.push(current);
      current = [block];
      currentLen = baseHeader.length + 18 + block.length;
    } else {
      current.push(block);
      currentLen += block.length + 2;
    }
  }
  if (current.length > 0) {
    rawChunks.push(current);
  }

  const totalParts = rawChunks.length;
  return rawChunks.map(
    (partBlocks, i) =>
      `*VIP Cases SBAR Medical Updates (${dateLabel}) - Part ${i + 1}/${totalParts}*\n\n${partBlocks.join('\n\n')}`
  );
}

/**
 * Exact Arabic empty-case WhatsApp text notices for Endoscopy and Cath Lab.
 * Reuses formatArabicWeekdayAndDate so weekday & Arabic-Indic date match Excel headers verbatim.
 */
export function buildEmptyProcedureWhatsAppNotice(
  unit: 'endoscopy' | 'cathlab',
  isoDate: string
): string {
  const arabicDate = formatArabicWeekdayAndDate(isoDate) || isoDate;
  if (unit === 'endoscopy') {
    return `لا يوجد حالات مناظير ليوم ${arabicDate}`;
  }
  return `لا يوجد حالات قسطرة مجدولة ليوم ${arabicDate}`;
}

/**
 * Lightweight secret verification for external schedulers (cron-job.org) and Vercel Cron.
 * - If CRON_SECRET is set in env, requires matching Bearer token, x-cron-secret header, or ?secret= query.
 * - Always allows requests carrying Vercel's internal x-vercel-cron header when no custom secret mismatch occurs.
 */
export function isAuthorizedCronRequest(req: {
  headers?: Record<string, any>;
  query?: Record<string, any>;
}): boolean {
  const configuredSecret = String(process.env.CRON_SECRET || '').trim();
  if (!configuredSecret) {
    return true;
  }

  const authHeader = String(req.headers?.['authorization'] || req.headers?.['Authorization'] || '').trim();
  const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';
  const headerSecret = String(req.headers?.['x-cron-secret'] || '').trim();
  const querySecret = String(req.query?.secret || '').trim();

  return (
    bearerToken === configuredSecret ||
    headerSecret === configuredSecret ||
    querySecret === configuredSecret
  );
}

export interface MinimalSupabaseClient {
  from: (table: string) => any;
}

export class CronMonitorHistoryStore {
  private supabase: MinimalSupabaseClient | null;
  private cache: { payload: CronMonitorStorePayload; fetchedAt: number } | null = null;

  constructor(supabase: MinimalSupabaseClient | null) {
    this.supabase = supabase;
  }

  private createEmptyPayload(): CronMonitorStorePayload {
    return {
      runs: [],
      lastAutoRunByJob: {},
      updatedAt: new Date().toISOString(),
    };
  }

  private normalizePayload(raw: any): CronMonitorStorePayload {
    const runs = Array.isArray(raw?.runs) ? raw.runs.slice(0, MAX_CRON_HISTORY_RUNS) : [];
    const lastAutoRunByJob =
      raw?.lastAutoRunByJob && typeof raw.lastAutoRunByJob === 'object'
        ? { ...raw.lastAutoRunByJob }
        : {};
    return {
      runs,
      lastAutoRunByJob,
      updatedAt: typeof raw?.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
    };
  }

  public async read(force = false): Promise<CronMonitorStorePayload> {
    if (!force && this.cache && Date.now() - this.cache.fetchedAt < CACHE_TTL_MS) {
      return this.cache.payload;
    }
    if (!this.supabase) {
      const empty = this.cache?.payload || this.createEmptyPayload();
      this.cache = { payload: empty, fetchedAt: Date.now() };
      return empty;
    }

    try {
      const { data, error } = await this.supabase
        .from('rtdb_nodes')
        .select('data')
        .eq('path', CRON_HISTORY_NODE_PATH)
        .maybeSingle();

      if (error) {
        console.warn('[CronMonitor] Non-fatal read warning:', error.message || error);
        return this.cache?.payload || this.createEmptyPayload();
      }

      const payload = this.normalizePayload(data?.data);
      this.cache = { payload, fetchedAt: Date.now() };
      return payload;
    } catch (err: any) {
      console.warn('[CronMonitor] Non-fatal read exception:', err?.message || err);
      return this.cache?.payload || this.createEmptyPayload();
    }
  }

  public async hasAutoRunForDate(jobKey: CronJobKey, cairoDateStr: string): Promise<boolean> {
    const state = await this.read(true);
    return state.lastAutoRunByJob[jobKey] === cairoDateStr;
  }

  public async recordRun(
    record: CronRunRecord,
    autoRunDateKey?: string
  ): Promise<CronMonitorStorePayload> {
    const current = await this.read(true);

    // Keep each run record compact to minimize Supabase egress & storage
    const compactRecord: CronRunRecord = {
      ...record,
      summary: String(record.summary || '').slice(0, 240),
      errors: Array.isArray(record.errors) && record.errors.length > 0
        ? record.errors.slice(0, 6).map((e) => String(e).slice(0, 200))
        : undefined,
      items: Array.isArray(record.items) && record.items.length > 0
        ? record.items.map((it) => ({
            key: it.key,
            label: it.label,
            dayMode: it.dayMode,
            targetDate: it.targetDate,
            status: it.status,
            sentCount: it.sentCount,
            note: it.note ? String(it.note).slice(0, 120) : undefined,
          }))
        : undefined,
    };

    const nextRuns = [compactRecord, ...current.runs].slice(0, MAX_CRON_HISTORY_RUNS);
    const nextAutoMap = { ...current.lastAutoRunByJob };
    if (autoRunDateKey && (record.status === 'success' || record.status === 'partial')) {
      nextAutoMap[record.jobKey] = autoRunDateKey;
    }

    const nextPayload: CronMonitorStorePayload = {
      runs: nextRuns,
      lastAutoRunByJob: nextAutoMap,
      updatedAt: new Date().toISOString(),
    };

    this.cache = { payload: nextPayload, fetchedAt: Date.now() };

    if (this.supabase) {
      try {
        const { error } = await this.supabase.from('rtdb_nodes').upsert({
          path: CRON_HISTORY_NODE_PATH,
          data: nextPayload,
          updated_at: nextPayload.updatedAt,
        });
        if (error) {
          console.warn('[CronMonitor] Non-fatal upsert warning:', error.message || error);
        }
      } catch (err: any) {
        console.warn('[CronMonitor] Non-fatal upsert exception:', err?.message || err);
      }
    }

    return nextPayload;
  }
}
