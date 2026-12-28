import { formatArabicWeekdayAndDate } from '../procedureExcelGenerator.js';
import type { WhatsAppRecipientChannel } from './greenApiService.js';

export type CronJobKey =
  | 'whatsapp_morning'
  | 'whatsapp_early_discharge'
  | 'whatsapp_night'
  | 'whatsapp_vip_sbar_midnight'
  | 'opd_purge'
  | 'daily_reset'
  | 'manual_whatsapp';

export type CronReportItemKey =
  | 'combined_sheets'
  | 'insured_non_cash'
  | 'early_discharge_cases'
  | 'simple_or_list'
  | 'endoscopy_list'
  | 'cathlab_list'
  | 'opd_schedule'
  | 'empty_rooms_ascending'
  | 'vip_cases_text'
  | 'vip_sbar_text';

export type ReportDayMode = 'today' | 'tomorrow';

export type CombinedSheetPart =
  | 'occupancy'
  | 'admissions'
  | 'dialysis'
  | 'discharges'
  | 'debts'
  | 'transfers';

export interface SelectedReportItem {
  key: CronReportItemKey;
  dayMode?: ReportDayMode;
  combinedSubset?: CombinedSheetPart[];
  targets?: WhatsAppRecipientChannel[];
  partTargets?: Partial<Record<CombinedSheetPart, WhatsAppRecipientChannel[]>>;
}

export interface CronRunItemOutcome {
  key: CronReportItemKey;
  label: string;
  dayMode?: ReportDayMode;
  targetDate?: string;
  targets?: WhatsAppRecipientChannel[];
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
  deliveredChannels?: WhatsAppRecipientChannel[];
  node?: string;
  commitSha?: string;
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
  insured_non_cash: 'Insured & Non-Cash Patients',
  early_discharge_cases: 'Early Discharge Cases Sheet',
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
    { key: 'vip_sbar_text', dayMode: 'today', targets: ['deputy'] },
  ];
}

export function buildEarlyDischarge215amItems(): SelectedReportItem[] {
  return [
    { key: 'early_discharge_cases', dayMode: 'today', targets: ['elite_buzz', 'doctor_call'] },
  ];
}

export function buildNight1150pmItems(): SelectedReportItem[] {
  return [
    {
      key: 'combined_sheets',
      dayMode: 'today',
      targets: ['deputy'],
      partTargets: { occupancy: ['deputy', 'doctor_call'] },
    },
    { key: 'insured_non_cash', dayMode: 'today', targets: ['elite_buzz'] },
    { key: 'simple_or_list', dayMode: 'tomorrow', targets: ['deputy', 'doctor_call'] },
    { key: 'endoscopy_list', dayMode: 'tomorrow', targets: ['deputy'] },
    { key: 'cathlab_list', dayMode: 'tomorrow', targets: ['deputy'] },
    { key: 'opd_schedule', dayMode: 'tomorrow', targets: ['deputy'] },
    { key: 'empty_rooms_ascending', dayMode: 'today', targets: ['elite_buzz'] },
    { key: 'vip_cases_text', dayMode: 'today', targets: ['deputy'] },
  ];
}

export function buildMidnight1230amVipSbarItems(): SelectedReportItem[] {
  return [{ key: 'vip_sbar_text', dayMode: 'today', targets: ['deputy'] }];
}

export interface VipSbarEntryInput {
  patientName: string;
  room: string;
  physician?: string;
  writtenBy?: string;
  updatedDateTime?: string;
  sbarText: string;
}

/**
 * Formats a date/time string (YYYY-MM-DD HH:MM[:SS], DD-MM-YYYY HH:MM, M/D/YY H:MM, etc.)
 * into "DD/MM/YYYY hh:mm AM/PM" preserving time when present.
 */
export function formatDateTimeDisplay12h(raw: string): string {
  const s = String(raw || '').trim();
  if (!s || s === '-') return '';

  const formatParts = (day: number, month: number, year: number, hour?: number, minute?: number): string => {
    const fullYear = year < 100 ? 2000 + year : year;
    const dd = String(day).padStart(2, '0');
    const mm = String(month).padStart(2, '0');
    if (hour === undefined || minute === undefined || isNaN(hour) || isNaN(minute)) {
      return `${dd}/${mm}/${fullYear}`;
    }
    const period = hour >= 12 ? 'PM' : 'AM';
    const h12 = hour % 12 === 0 ? 12 : hour % 12;
    const hh = String(h12).padStart(2, '0');
    const mi = String(minute).padStart(2, '0');
    return `${dd}/${mm}/${fullYear} ${hh}:${mi} ${period}`;
  };

  // 1) ISO: YYYY-MM-DD[ T]HH:MM[:SS]
  const isoMatch = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::\d{2})?)?/);
  if (isoMatch) {
    return formatParts(
      parseInt(isoMatch[3], 10),
      parseInt(isoMatch[2], 10),
      parseInt(isoMatch[1], 10),
      isoMatch[4] !== undefined ? parseInt(isoMatch[4], 10) : undefined,
      isoMatch[5] !== undefined ? parseInt(isoMatch[5], 10) : undefined
    );
  }

  // 2) DD-MM-YYYY HH:MM or DD/MM/YYYY HH:MM
  const dmyMatch = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})(?:\s+(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?)?/i);
  if (dmyMatch) {
    const first = parseInt(dmyMatch[1], 10);
    const second = parseInt(dmyMatch[2], 10);
    const yearRaw = parseInt(dmyMatch[3], 10);
    // 2-digit year like "10/7/26 0:30" comes from PowerBI US M/D/YY format
    const isUsShort = dmyMatch[3].length === 2 && first <= 12;
    const day = isUsShort ? second : first;
    const month = isUsShort ? first : second;
    let hour = dmyMatch[4] !== undefined ? parseInt(dmyMatch[4], 10) : undefined;
    const minute = dmyMatch[5] !== undefined ? parseInt(dmyMatch[5], 10) : undefined;
    const ampm = dmyMatch[6]?.toUpperCase();
    if (hour !== undefined && ampm) {
      if (ampm === 'PM' && hour < 12) hour += 12;
      if (ampm === 'AM' && hour === 12) hour = 0;
    }
    return formatParts(day, month, yearRaw, hour, minute);
  }

  return s;
}

/**
 * Extracts the SBAR note author ("Written by") and date+time from colAI/notes
 * (e.g. "Amr Mohamed Fawzy Mohamed - 2026-10-07 00:30:55 - Situation: ..."),
 * falling back to colAG / creationDate with time preserved.
 */
export function extractSbarAuthorAndTimestamp(plan: any): {
  writtenBy: string;
  updatedDateTime: string;
} {
  const rawNotes = String(plan?.colAI || plan?.notes || '').trim();
  let writtenBy = String(plan?.writtenBy || plan?.createdBy || '').trim();
  let rawTimestamp = '';

  const prefixMatch = rawNotes.match(
    /^\s*([^-\r\n]+?)\s*-\s*(\d{4}-\d{2}-\d{2}\s+\d{1,2}:\d{2}(?::\d{2})?)\s*-/
  );
  if (prefixMatch) {
    if (!writtenBy) {
      writtenBy = prefixMatch[1].replace(/\s+/g, ' ').trim();
    }
    rawTimestamp = prefixMatch[2].trim();
  }

  if (!rawTimestamp) {
    rawTimestamp = String(plan?.creationDate || plan?.updateDate || plan?.colAG || plan?.colAF || '').trim();
  }

  return {
    writtenBy,
    updatedDateTime: formatDateTimeDisplay12h(rawTimestamp),
  };
}

/**
 * Formats matched VIP SBAR medical updates into emoji-free WhatsApp text messages,
 * sending ONE patient per message so Deputy can read/forward each VIP case cleanly.
 * If an individual patient's SBAR note exceeds maxChunkChars, it splits that patient's
 * note cleanly into numbered parts so Green API never truncates long clinical handovers.
 */
export function formatVipSbarMessageChunks(
  entries: VipSbarEntryInput[],
  headerDateTimeLabel: string,
  maxChunkChars = 3500
): string[] {
  if (!Array.isArray(entries) || entries.length === 0) {
    return [];
  }

  const total = entries.length;
  const messages: string[] = [];

  entries.forEach((e, idx) => {
    const countSuffix = total > 1 ? ` — ${idx + 1}/${total}` : '';
    const header = `*VIP Case SBAR Medical Update (${headerDateTimeLabel})${countSuffix}*`;

    const metaLines = [`*${e.patientName}* | ${e.room}`];
    if (e.physician && e.physician !== '-') {
      metaLines.push(`Physician: ${e.physician}`);
    }
    if (e.writtenBy && e.writtenBy !== '-') {
      metaLines.push(`Written by: ${e.writtenBy}`);
    }
    if (e.updatedDateTime && e.updatedDateTime !== '-') {
      metaLines.push(`Updated: ${e.updatedDateTime}`);
    }

    const sbarText = e.sbarText || 'خطة علاجية تحت المتابعة السريرية';
    const fullMessage = `${header}\n\n${metaLines.join('\n')}\nSBAR: ${sbarText}`;

    if (fullMessage.length <= maxChunkChars) {
      messages.push(fullMessage);
      return;
    }

    // Safety split if a single patient's SBAR exceeds maxChunkChars
    const prefix = `${header}\n\n${metaLines.join('\n')}\nSBAR: `;
    const sliceLimit = Math.max(200, maxChunkChars - prefix.length - 16);
    const parts: string[] = [];
    for (let offset = 0; offset < sbarText.length; offset += sliceLimit) {
      parts.push(sbarText.slice(offset, offset + sliceLimit));
    }
    parts.forEach((part, partIdx) => {
      const partHeader = `*VIP Case SBAR Medical Update (${headerDateTimeLabel})${countSuffix} (Part ${partIdx + 1}/${parts.length})*`;
      messages.push(`${partHeader}\n\n${metaLines.join('\n')}\nSBAR: ${part}`);
    });
  });

  return messages;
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
    return `لا يوجد حالات مناظير مجدولة ليوم ${arabicDate}`;
  }
  return `لا يوجد حالات قسطرة مجدولة ليوم ${arabicDate}`;
}

/**
 * Exact Arabic closed-day WhatsApp text notice when no OPD schedule is available for targetDate.
 */
export function buildEmptyOpdWhatsAppNotice(isoDate: string): string {
  const arabicDate = formatArabicWeekdayAndDate(isoDate) || isoDate;
  return `العيادات الخارجية متوقفة ليوم ${arabicDate}`;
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

  /**
   * Claims today's auto-run slot BEFORE generating images or sending WhatsApp messages.
   * Uses an atomic INSERT-only Postgres lock row (unique path `locks/cron/<jobKey>/<date>`)
   * to eliminate the Primary/Mirror or scheduler-retry race window.
   */
  public async claimAutoRunForDate(jobKey: CronJobKey, cairoDateStr: string): Promise<boolean> {
    const lockPath = `locks/cron/${jobKey}/${cairoDateStr}`;
    const nowMs = Date.now();
    const lockTtlMs = 24 * 60 * 60 * 1000;

    if (this.supabase) {
      try {
        const table: any = this.supabase.from('rtdb_nodes');
        if (typeof table.insert === 'function') {
          const nowIso = new Date(nowMs).toISOString();
          const { error } = await table.insert({
            path: lockPath,
            data: { claimedAt: nowMs, expiresAt: nowMs + lockTtlMs, jobKey, date: cairoDateStr },
            updated_at: nowIso,
          });
          if (error) {
            const isDuplicate = error.code === '23505' || /duplicate key/i.test(String(error.message || ''));
            if (isDuplicate) {
              // Check if existing lock is expired; otherwise another node already owns today's slot
              const { data: existing } = await this.supabase
                .from('rtdb_nodes')
                .select('data, updated_at')
                .eq('path', lockPath)
                .maybeSingle();
              const exp = Number((existing?.data as any)?.expiresAt || 0);
              if (!Number.isFinite(exp) || exp > nowMs) {
                return false;
              }
              if (typeof table.delete === 'function') {
                await this.supabase.from('rtdb_nodes').delete().eq('path', lockPath);
                const retry = await table.insert({
                  path: lockPath,
                  data: { claimedAt: nowMs, expiresAt: nowMs + lockTtlMs, jobKey, date: cairoDateStr },
                  updated_at: nowIso,
                });
                if (retry?.error) return false;
              } else {
                return false;
              }
            } else {
              console.warn('[CronMonitor] Non-fatal atomic lock insert warning:', error.message || error);
            }
          }
        }
      } catch (lockErr: any) {
        console.warn('[CronMonitor] Non-fatal atomic lock exception:', lockErr?.message || lockErr);
      }
    }

    const current = await this.read(true);
    if (current.lastAutoRunByJob[jobKey] === cairoDateStr) {
      return false;
    }

    const nextPayload: CronMonitorStorePayload = {
      runs: current.runs,
      lastAutoRunByJob: {
        ...current.lastAutoRunByJob,
        [jobKey]: cairoDateStr,
      },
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
          console.warn('[CronMonitor] Non-fatal claim upsert warning:', error.message || error);
        }
      } catch (err: any) {
        console.warn('[CronMonitor] Non-fatal claim upsert exception:', err?.message || err);
      }
    }

    return true;
  }

  /**
   * Releases a previously claimed auto-run slot if the run failed completely with 0 messages sent.
   */
  public async releaseAutoRunForDate(jobKey: CronJobKey, cairoDateStr: string): Promise<void> {
    if (this.supabase) {
      try {
        const table: any = this.supabase.from('rtdb_nodes');
        if (typeof table.delete === 'function') {
          await table.delete().eq('path', `locks/cron/${jobKey}/${cairoDateStr}`);
        }
      } catch (lockErr: any) {
        console.warn('[CronMonitor] Non-fatal atomic lock release warning:', lockErr?.message || lockErr);
      }
    }

    const current = await this.read(true);
    if (current.lastAutoRunByJob[jobKey] !== cairoDateStr) {
      return;
    }

    const nextAutoMap = { ...current.lastAutoRunByJob };
    delete nextAutoMap[jobKey];

    const nextPayload: CronMonitorStorePayload = {
      runs: current.runs,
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
          console.warn('[CronMonitor] Non-fatal release upsert warning:', error.message || error);
        }
      } catch (err: any) {
        console.warn('[CronMonitor] Non-fatal release upsert exception:', err?.message || err);
      }
    }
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
      node: record.node ? String(record.node).slice(0, 24) : undefined,
      commitSha: record.commitSha ? String(record.commitSha).slice(0, 12) : undefined,
      errors: Array.isArray(record.errors) && record.errors.length > 0
        ? record.errors.slice(0, 6).map((e) => String(e).slice(0, 200))
        : undefined,
      deliveredChannels: Array.isArray(record.deliveredChannels) && record.deliveredChannels.length > 0
        ? record.deliveredChannels
        : undefined,
      items: Array.isArray(record.items) && record.items.length > 0
        ? record.items.map((it) => ({
            key: it.key,
            label: it.label,
            dayMode: it.dayMode,
            targetDate: it.targetDate,
            targets: Array.isArray(it.targets) && it.targets.length > 0 ? it.targets : undefined,
            status: it.status,
            sentCount: it.sentCount,
            note: it.note ? String(it.note).slice(0, 120) : undefined,
          }))
        : undefined,
    };

    const existingWithoutDup = current.runs.filter((r) => r.id !== compactRecord.id);
    const nextRuns = [compactRecord, ...existingWithoutDup].slice(0, MAX_CRON_HISTORY_RUNS);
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
