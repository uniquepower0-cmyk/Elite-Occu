import crypto from 'crypto';
import { cleanContractorForDisplay } from './contractorOfficers.js';
import { isCompanionBed, isProcedureOrTemporaryRoom } from './nameUtils.js';
import { greenApiSenderService, getRecipientChatIds } from './services/greenApiService.js';

export interface VipDischargeCandidate {
  name?: string | null;
  room?: string | null;
  bed?: string | null;
  mrn?: string | null;
  contractor?: string | null;
  dischargeType?: string | null;
  source?: string | null;
  dischargeDate?: string | null;
  admissionDate?: string | null;
  date?: string | null;
}

export interface VipAdmissionCandidate {
  name?: string | null;
  room?: string | null;
  bed?: string | null;
  mrn?: string | null;
  physician?: string | null;
  contractor?: string | null;
  date?: string | null;
  admissionDate?: string | null;
}

export interface VipErAdmissionCandidate {
  name?: string | null;
  room?: string | null;
  bed?: string | null;
  mrn?: string | null;
  episodeGuid?: string | null;
  physician?: string | null;
  contractor?: string | null;
  date?: string | null;
  admissionDate?: string | null;
}

export interface VipErDischargeCandidate {
  name?: string | null;
  room?: string | null;
  bed?: string | null;
  mrn?: string | null;
  episodeGuid?: string | null;
  contractor?: string | null;
  source?: string | null;
  dischargeDate?: string | null;
  admissionDate?: string | null;
  date?: string | null;
}

export interface NotifyVipErAdmissionsParams {
  admissions: VipErAdmissionCandidate[];
  isVipFn: (name: string) => boolean;
  notifiedKeys: string[];
  paused: boolean;
  dryRun?: boolean;
  targetGroups?: string[];
  cairoTime?: string;
  cairoToday?: string;
  sendFn?: (message: string, groupIds: string[]) => Promise<void>;
  claimKeyFn?: (key: string) => Promise<boolean>;
  releaseKeyFn?: (key: string) => Promise<void>;
}

export interface NotifyVipErDischargesParams {
  discharges: VipErDischargeCandidate[];
  isVipFn: (name: string) => boolean;
  notifiedKeys: string[];
  paused: boolean;
  dryRun?: boolean;
  targetGroups?: string[];
  cairoTime?: string;
  cairoToday?: string;
  sendFn?: (message: string, groupIds: string[]) => Promise<void>;
  claimKeyFn?: (key: string) => Promise<boolean>;
  releaseKeyFn?: (key: string) => Promise<void>;
}

export interface NotifyVipDischargesParams {
  discharges: VipDischargeCandidate[];
  isVipFn: (name: string) => boolean;
  notifiedKeys: string[];
  notifiedAtMap?: Record<string, number>;
  admissionNotifiedAtMap?: Record<string, number>;
  paused: boolean;
  includeManualDischarges?: boolean;
  dryRun?: boolean;
  targetGroups?: string[];
  cairoTime?: string;
  cairoToday?: string;
  nowMs?: number;
  recentDischargeCooldownMs?: number;
  sendFn?: (message: string, groupIds: string[]) => Promise<void>;
  claimKeyFn?: (key: string) => Promise<boolean>;
  releaseKeyFn?: (key: string) => Promise<void>;
}

export interface NotifyVipAdmissionsParams {
  admissions: VipAdmissionCandidate[];
  isVipFn: (name: string) => boolean;
  notifiedKeys: string[];
  paused: boolean;
  dryRun?: boolean;
  targetGroups?: string[];
  cairoTime?: string;
  cairoToday?: string;
  alreadyDischargedKeys?: string[];
  sendFn?: (message: string, groupIds: string[]) => Promise<void>;
  claimKeyFn?: (key: string) => Promise<boolean>;
  releaseKeyFn?: (key: string) => Promise<void>;
}

/**
 * Resolves the canonical deployment node label ('primary' | 'mirror' | custom).
 * Checks NODE_LABEL -> VERCEL_NODE_LABEL -> automatic mirror detection from Vercel host URLs.
 */
export function resolveDeploymentNodeLabel(
  env: Record<string, string | undefined> = process.env,
): string {
  const explicit = String(env.NODE_LABEL || env.VERCEL_NODE_LABEL || '').trim().toLowerCase();
  if (explicit) return explicit;
  const hostHint = String(env.VERCEL_PROJECT_PRODUCTION_URL || env.VERCEL_URL || '').trim().toLowerCase();
  if (hostHint.includes('elite-occu-mirror')) return 'mirror';
  return 'primary';
}

/**
 * Determines whether the current deployment node should run background VIP WhatsApp
 * reconciliation automatically (e.g., on Supabase hydration / read refreshes).
 *
 * - Disabled globally when `VIP_AUTOMATION_DISABLED=true|1`.
 * - On mirror deployments (`NODE_LABEL=mirror` / `VERCEL_NODE_LABEL=mirror`), skipped by default
 *   while Primary is healthy so Primary and Mirror sharing one Supabase DB never race.
 *   Set `VIP_AUTOMATION_ALLOW_MIRROR=true|1` to always enable background alerts on mirror.
 */
export function shouldNodeRunBackgroundVipAutomation(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const disabled = String(env.VIP_AUTOMATION_DISABLED || '').trim().toLowerCase();
  if (disabled === 'true' || disabled === '1') return false;
  const nodeLabel = resolveDeploymentNodeLabel(env);
  if (nodeLabel === 'mirror') {
    const allowMirror = String(env.VIP_AUTOMATION_ALLOW_MIRROR || '').trim().toLowerCase();
    return allowMirror === 'true' || allowMirror === '1';
  }
  return true;
}

const DEFAULT_PRIMARY_APP_URL = 'https://elite-occu.vercel.app';
const PRIMARY_HEALTH_TTL_MS = 60_000;
let primaryHealthCache: { checkedAtMs: number; healthy: boolean } | null = null;

export function resetPrimaryHealthCacheForTests(): void {
  primaryHealthCache = null;
}

/**
 * Lightweight probe of Primary's `/api/ping` endpoint (3s timeout, 60s cache)
 * used by Mirror deployments to avoid duplicate crons / background VIP alerts
 * while automatically taking over if Primary is down or quota-exhausted.
 */
export async function isPrimaryNodeHealthy(options?: {
  primaryUrl?: string;
  fetchFn?: typeof fetch;
  force?: boolean;
  timeoutMs?: number;
}): Promise<boolean> {
  const now = Date.now();
  if (!options?.force && primaryHealthCache && now - primaryHealthCache.checkedAtMs < PRIMARY_HEALTH_TTL_MS) {
    return primaryHealthCache.healthy;
  }

  const base = String(
    options?.primaryUrl ||
      process.env.PRIMARY_APP_URL ||
      DEFAULT_PRIMARY_APP_URL,
  )
    .trim()
    .replace(/\/+$/, '');

  const fetcher = options?.fetchFn || globalThis.fetch;
  const timeoutMs = options?.timeoutMs ?? 3000;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  let healthy = false;
  try {
    const res = await fetcher(`${base}/api/ping`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller?.signal,
    });
    if (res && res.ok) {
      const json: any = await res.json().catch(() => null);
      const nodeLabel = json && typeof json.node === 'string' ? json.node.trim().toLowerCase() : '';
      healthy = Boolean(json && json.ok === true && (!nodeLabel || nodeLabel === 'primary'));
    }
  } catch {
    healthy = false;
  } finally {
    if (timer) clearTimeout(timer);
  }

  primaryHealthCache = { checkedAtMs: Date.now(), healthy };
  return healthy;
}

export interface NotifyVipEventsResult {
  notifiedKeys: string[];
  sentCount: number;
  suppressedCount: number;
}

export type NotifyVipDischargesResult = NotifyVipEventsResult;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Formats the current Cairo timestamp as `YYYY-MM-DD HH:mm`.
 */
export function formatCairoDischargeTime(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  const hour = map.hour === '24' ? '00' : (map.hour || '00');
  return `${map.year}-${map.month}-${map.day} ${hour}:${map.minute}`;
}

/**
 * Normalizes a contractor string for VIP alerts, stripping numeric
 * prefixes and noise words, and falling back to "Cash / Self-Pay".
 */
export function normalizeContractorForVipAlert(contractor?: string | null): string {
  if (contractor === undefined || contractor === null) return 'Cash / Self-Pay';
  let s = String(contractor).trim();
  s = s.replace(/^\d+\s*[-–—]\s*/, '').trim();
  s = cleanContractorForDisplay(s);
  return s || 'Cash / Self-Pay';
}

function normalizePhysicianForVipAlert(physician?: string | null): string {
  const raw = String(physician || '').trim();
  if (!raw || raw === '-' || raw === 'null' || raw === 'undefined') return '—';
  return /^dr\.?\s/i.test(raw) ? raw : `Dr. ${raw}`;
}

/**
 * Formats the Option 1 + Contractor VIP discharge WhatsApp notification.
 */
export function formatVipDischargeMessage(params: {
  patientName: string;
  roomNumber: string;
  contractor?: string | null;
  cairoTime?: string;
}): string {
  const name = String(params.patientName || '').trim() || 'Unknown';
  const room = String(params.roomNumber || '').trim() || '—';
  const contractor = normalizeContractorForVipAlert(params.contractor);
  const timeStr = params.cairoTime || formatCairoDischargeTime();

  return [
    '👑 *VIP Patient Discharged*',
    '━━━━━━━━━━━━━━━━━━━━',
    `• *Name:* ${name}`,
    `• *Room:* ${room}`,
    `• *Contractor:* ${contractor}`,
    '• *Status:* Discharged ✅',
    `• *Time:* ${timeStr}`,
    '━━━━━━━━━━━━━━━━━━━━',
    '_Elite Hospital Occupancy Manager_',
  ].join('\n');
}

/**
 * Formats the New VIP Patient Admitted WhatsApp notification.
 */
export function formatVipAdmissionMessage(params: {
  patientName: string;
  roomNumber: string;
  physician?: string | null;
  contractor?: string | null;
  cairoTime?: string;
}): string {
  const name = String(params.patientName || '').trim() || 'Unknown';
  const room = String(params.roomNumber || '').trim() || '—';
  const physician = normalizePhysicianForVipAlert(params.physician);
  const contractor = normalizeContractorForVipAlert(params.contractor);
  const timeStr = params.cairoTime || formatCairoDischargeTime();

  return [
    '👑 *New VIP Patient Admitted*',
    '━━━━━━━━━━━━━━━━━━━━',
    `• *Name:* ${name}`,
    `• *Room:* ${room}`,
    `• *Physician:* ${physician}`,
    `• *Contractor:* ${contractor}`,
    '• *Status:* Admitted 🏥',
    `• *Time:* ${timeStr}`,
    '━━━━━━━━━━━━━━━━━━━━',
    '_Elite Hospital Occupancy Manager_',
  ].join('\n');
}

function normalizeOptionalContractorForErVipAlert(contractor?: string | null): string {
  const raw = String(contractor || '').trim();
  if (!raw || raw === '-' || raw === '—' || raw.toLowerCase() === 'null' || raw.toLowerCase() === 'undefined') {
    return '';
  }
  const stripped = raw.replace(/^\d+\s*[-–—]\s*/, '').trim();
  const cleaned = cleanContractorForDisplay(stripped);
  return cleaned || '';
}

/**
 * Formats the VIP Patient in ER (Admitted) WhatsApp notification.
 * Room is always `ER`, and Contractor is omitted unless HMIS provides a real non-empty value.
 */
export function formatVipErAdmissionMessage(params: {
  patientName: string;
  physician?: string | null;
  contractor?: string | null;
  cairoTime?: string;
}): string {
  const name = String(params.patientName || '').trim() || 'Unknown';
  const physician = normalizePhysicianForVipAlert(params.physician);
  const contractor = normalizeOptionalContractorForErVipAlert(params.contractor);
  const timeStr = params.cairoTime || formatCairoDischargeTime();

  const lines = [
    '🚨👑 *VIP Patient in ER (Admitted)*',
    '━━━━━━━━━━━━━━━━━━━━',
    `• *Name:* ${name}`,
    '• *Room:* ER',
    `• *Physician:* ${physician}`,
  ];
  if (contractor) {
    lines.push(`• *Contractor:* ${contractor}`);
  }
  lines.push(
    '• *Status:* ER Visit Active 🚑',
    `• *Time:* ${timeStr}`,
    '━━━━━━━━━━━━━━━━━━━━',
    '_Elite Hospital Occupancy Manager_',
  );
  return lines.join('\n');
}

/**
 * Formats the VIP Patient Discharged from ER WhatsApp notification.
 * Room is always `ER`, and Contractor is omitted unless HMIS provides a real non-empty value.
 */
export function formatVipErDischargeMessage(params: {
  patientName: string;
  contractor?: string | null;
  cairoTime?: string;
}): string {
  const name = String(params.patientName || '').trim() || 'Unknown';
  const contractor = normalizeOptionalContractorForErVipAlert(params.contractor);
  const timeStr = params.cairoTime || formatCairoDischargeTime();

  const lines = [
    '🚨👑 *VIP Patient Discharged from ER*',
    '━━━━━━━━━━━━━━━━━━━━',
    `• *Name:* ${name}`,
    '• *Room:* ER',
  ];
  if (contractor) {
    lines.push(`• *Contractor:* ${contractor}`);
  }
  lines.push(
    '• *Status:* Discharged from ER ✅',
    `• *Time:* ${timeStr}`,
    '━━━━━━━━━━━━━━━━━━━━',
    '_Elite Hospital Occupancy Manager_',
  );
  return lines.join('\n');
}

export const ROLLING_VIP_DEDUP_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days (prevents 24h re-alerts for multi-day VIP stays)
export const RECENT_VIP_DISCHARGE_COOLDOWN_MS = 24 * 60 * 60 * 1000; // 24 hours (blocks cross-midnight replays unless a newer admission occurred)

function formatCairoIsoDateFromMs(tsMs: number): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date(tsMs));
}

/**
 * Returns true if the patient (`baseKey`) already has a recent discharge notification
 * (either on the same Cairo date — including legacy bare keys — or within `cooldownMs`,
 * default 24h) with NO newer admission in between.
 *
 * Prevents cross-midnight duplicate discharge alerts when a discharge item lacks
 * `dischargeDate` (or stays in HMIS Pending Financial Discharge across 00:00 Cairo),
 * while still allowing genuine readmissions on later dates or after a newer admission.
 */
export function hasRecentUninterruptedDischarge(params: {
  baseKey: string;
  discDate?: string;
  admissionDate?: string | null;
  notifiedKeys?: string[];
  notifiedAtMap?: Record<string, number>;
  admissionNotifiedAtMap?: Record<string, number>;
  nowMs?: number;
  cooldownMs?: number;
}): boolean {
  const baseKey = String(params.baseKey || '').trim();
  if (!baseKey) return false;

  const nowMs = params.nowMs ?? Date.now();
  const cooldownMs = params.cooldownMs ?? RECENT_VIP_DISCHARGE_COOLDOWN_MS;
  const discDate = extractIsoDatePart(params.discDate);
  const admIsoDate = extractIsoDatePart(params.admissionDate);

  let latestDiscTs = -Infinity;
  let latestDiscDate = '';

  const considerEntry = (k: string, ts?: number) => {
    if (k !== baseKey && !k.startsWith(`${baseKey}@`)) return;
    const keyDate = k.includes('@') ? extractIsoDatePart(k.slice(k.indexOf('@') + 1)) : '';
    const tsNum = typeof ts === 'number' && Number.isFinite(ts) ? ts : NaN;
    const effectiveDate = keyDate || (Number.isFinite(tsNum) ? formatCairoIsoDateFromMs(tsNum) : '');
    if (Number.isFinite(tsNum) && tsNum > latestDiscTs) {
      latestDiscTs = tsNum;
      if (effectiveDate) latestDiscDate = effectiveDate;
    } else if (!Number.isFinite(tsNum) && effectiveDate && (!latestDiscDate || effectiveDate > latestDiscDate)) {
      latestDiscDate = effectiveDate;
    }
  };

  if (params.notifiedAtMap && typeof params.notifiedAtMap === 'object') {
    for (const [k, v] of Object.entries(params.notifiedAtMap)) {
      considerEntry(k, Number(v));
    }
  }
  for (const k of params.notifiedKeys || []) {
    if (!params.notifiedAtMap || !(k in params.notifiedAtMap)) {
      considerEntry(k, undefined);
    }
  }

  if (!Number.isFinite(latestDiscTs) && !latestDiscDate) return false;

  let hasNewerAdmission = false;
  if (admIsoDate && latestDiscDate && admIsoDate > latestDiscDate) {
    hasNewerAdmission = true;
  }
  if (
    !hasNewerAdmission &&
    params.admissionNotifiedAtMap &&
    typeof params.admissionNotifiedAtMap === 'object' &&
    Number.isFinite(latestDiscTs)
  ) {
    for (const [k, v] of Object.entries(params.admissionNotifiedAtMap)) {
      if (k !== baseKey && !k.startsWith(`${baseKey}@`)) continue;
      const admTs = Number(v);
      if (Number.isFinite(admTs) && admTs > latestDiscTs) {
        hasNewerAdmission = true;
        break;
      }
    }
  }
  if (hasNewerAdmission) return false;

  // 1. Same-day guard (also covers legacy bare keys migrated to `@YYYY-MM-DD`)
  if (discDate && latestDiscDate && latestDiscDate === discDate) {
    return true;
  }

  // 2. Cross-midnight 24h cooldown guard
  if (Number.isFinite(latestDiscTs) && cooldownMs > 0 && nowMs - latestDiscTs < cooldownMs) {
    return true;
  }

  return false;
}

/**
 * Returns true for non-inpatient / excluded beds that must never trigger VIP Admission or Discharge alerts
 * (Companions, Dialysis Room 323, Home Care, Well Baby, Day Case).
 */
export function isExcludedFromVipAlertsRoom(room?: string | null): boolean {
  const raw = String(room || '').trim();
  if (!raw) return false;
  if (isCompanionBed(raw)) return true;
  if (raw.includes('323')) return true;
  const low = raw.toLowerCase();
  return (
    low.includes('homecare') ||
    low.includes('home care') ||
    low.includes('رعاية منزلية') ||
    low.includes('رعايه منزليه') ||
    low.includes('wellbaby') ||
    low.includes('well baby') ||
    low.includes('well-baby') ||
    low.includes('daycase') ||
    low.includes('day case')
  );
}

/**
 * Extracts a normalized `YYYY-MM-DD` date string from common Power BI / HMIS formats
 * (`YYYY-MM-DD`, `DD-MM-YYYY`, `DD/MM/YYYY`, `M/D/YY`). Returns `''` if unparseable.
 */
export function extractIsoDatePart(rawDate?: string | null): string {
  const s = String(rawDate || '').trim();
  if (!s) return '';

  const iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) {
    return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
  }

  const dmy = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})/);
  if (dmy) {
    const first = parseInt(dmy[1], 10);
    const second = parseInt(dmy[2], 10);
    const yearRaw = parseInt(dmy[3], 10);
    const fullYear = yearRaw < 100 ? 2000 + yearRaw : yearRaw;
    const isUsShort = dmy[3].length === 2 && first <= 12;
    const day = isUsShort ? second : first;
    const month = isUsShort ? first : second;
    return `${fullYear}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  return '';
}

/**
 * Checks whether a raw admission date string (YYYY-MM-DD, DD-MM-YYYY, DD/MM/YYYY, M/D/YY)
 * matches the target Cairo date (`YYYY-MM-DD`).
 * When `cairoTime` is within the midnight grace window (00:00–00:30 Cairo), yesterday's
 * date is also accepted so late-night admissions (e.g. 23:55) first seen at 00:02 are not dropped.
 */
export function isAdmissionDateMatchingCairoDay(
  rawDate: string | null | undefined,
  cairoToday: string,
  cairoTime?: string,
): boolean {
  const target = String(cairoToday || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(target)) return false;
  const norm = extractIsoDatePart(rawDate);
  if (!norm) return false;
  if (norm === target) return true;

  if (cairoTime) {
    const timeMatch = String(cairoTime).match(/(?:^|\s|T)(\d{1,2}):(\d{2})/);
    if (timeMatch) {
      const hh = parseInt(timeMatch[1], 10);
      const mm = parseInt(timeMatch[2], 10);
      if (hh === 0 && mm <= 30) {
        const dt = new Date(`${target}T00:00:00Z`);
        if (!Number.isNaN(dt.getTime())) {
          dt.setUTCDate(dt.getUTCDate() - 1);
          const yesterday = dt.toISOString().slice(0, 10);
          if (norm === yesterday) return true;
        }
      }
    }
  }
  return false;
}

/**
 * Builds a stay/date-scoped VIP deduplication key (`mrn:<digits>@<YYYY-MM-DD>`) when a valid
 * date is available, falling back to the canonical base key (`mrn:<digits>` / `name:<norm>`).
 * Scoping by date ensures multi-day stays never re-alert while genuine readmissions on a later
 * date always trigger fresh admission & discharge alerts.
 */
export function buildVipEventDedupKey(
  patient: { mrn?: string | null; name?: string | null },
  scopeDate?: string | null,
): string {
  const baseKey = buildVipDischargeKey(patient);
  if (!baseKey) return '';
  const isoDate = extractIsoDatePart(scopeDate);
  return isoDate ? `${baseKey}@${isoDate}` : baseKey;
}

/**
 * Builds an episode-scoped deduplication key for ER VIP events.
 * Prefers HMIS `episodeGuid` (`er_ep:<guid>`) so cross-midnight ER stays and
 * `FinancialDischarge` -> bed-vacated transitions collapse into a single alert,
 * while genuine repeat ER visits with a new `episodeGuid` fire normally.
 */
export function buildVipErEventDedupKey(
  patient: { episodeGuid?: string | null; mrn?: string | null; name?: string | null },
  scopeDate?: string | null,
): string {
  const rawEp = String(patient?.episodeGuid || '').trim().toLowerCase();
  if (rawEp && rawEp !== 'null' && rawEp !== 'undefined') {
    return `er_ep:${rawEp}`;
  }
  const baseKey = buildVipDischargeKey(patient);
  if (!baseKey) return '';
  const isoDate = extractIsoDatePart(scopeDate);
  return isoDate ? `er:${baseKey}@${isoDate}` : `er:${baseKey}`;
}

/**
 * Merges a legacy string[] key list with a timestamp map (`Record<string, number>`)
 * and prunes any entry older than `ttlMs` (default 24h).
 * Legacy keys without a timestamp receive `nowMs` so existing notified patients
 * are never re-sent during migration or across daily rollover.
 */
const BURST_KEY_MAX_TTL_MS = 10 * 60 * 1000;

export function pruneRollingDedupMap(
  rawMap: unknown,
  legacyKeys?: unknown,
  nowMs: number = Date.now(),
  ttlMs: number = ROLLING_VIP_DEDUP_TTL_MS,
): Record<string, number> {
  const safeTtlMs = Math.max(0, ttlMs);
  const cutoff = nowMs - safeTtlMs;
  const burstCutoff = nowMs - Math.min(safeTtlMs, BURST_KEY_MAX_TTL_MS);
  const result: Record<string, number> = {};

  if (rawMap && typeof rawMap === 'object' && !Array.isArray(rawMap)) {
    for (const [k, v] of Object.entries(rawMap as Record<string, unknown>)) {
      const key = String(k || '').trim();
      const ts = typeof v === 'number' ? v : Number(v);
      const effectiveCutoff = key.startsWith('burst:') ? burstCutoff : cutoff;
      if (key && Number.isFinite(ts) && ts >= effectiveCutoff) {
        result[key] = ts;
      }
    }
  }

  if (Array.isArray(legacyKeys)) {
    for (const rawKey of legacyKeys) {
      const key = String(rawKey || '').trim();
      if (key && !(key in result)) {
        result[key] = nowMs;
      }
    }
  }

  return result;
}

/**
 * Extracts active (non-expired) keys from a rolling dedup map.
 */
export function getActiveDedupKeys(
  rawMap: unknown,
  legacyKeys?: unknown,
  nowMs: number = Date.now(),
  ttlMs: number = ROLLING_VIP_DEDUP_TTL_MS,
): string[] {
  return Object.keys(pruneRollingDedupMap(rawMap, legacyKeys, nowMs, ttlMs));
}

/**
 * Builds a canonical deduplication key from MRN digits or collapsed name.
 */
export function buildVipDischargeKey(patient: { mrn?: string | null; name?: string | null }): string {
  const rawMrn = String(patient?.mrn || '').trim();
  const mrnDigits = rawMrn.replace(/\D+/g, '');
  if (mrnDigits.length > 0 && !/^0+$/.test(mrnDigits)) {
    return `mrn:${mrnDigits}`;
  }
  const normName = String(patient?.name || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
  return normName ? `name:${normName}` : '';
}

/**
 * Resolves target WhatsApp chats for VIP alerts from GREEN_API_VIP_DISCHARGE_GROUP_IDS
 * or defaults to Deputy (GREEN_API_DEPUTY_CHAT_ID).
 */
export function getVipDischargeTargetGroups(
  env: Record<string, string | undefined> = process.env
): string[] {
  const override = (env.GREEN_API_VIP_DISCHARGE_GROUP_IDS || '').trim();
  if (override) {
    return override.split(',').map((g) => g.trim()).filter(Boolean);
  }
  return getRecipientChatIds('deputy', env);
}

/**
 * Signs a VIP sync event payload with HMAC-SHA256 over `${timestampSec}.${rawBody}`.
 */
export function signVipSyncEventPayload(rawBody: string, timestampSec: number, secret: string): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`${timestampSec}.${rawBody}`, 'utf8')
    .digest('hex');
}

/**
 * Verifies an incoming VIP sync event request from the hospital runner using constant-time HMAC comparison.
 */
export function verifyVipSyncEventRequest(params: {
  rawBody: string;
  timestampHeader?: string;
  signatureHeader?: string;
  secret: string;
  nowSec?: number;
}): { ok: boolean; error?: string } {
  const { rawBody, timestampHeader, signatureHeader, secret } = params;
  if (!secret) return { ok: false, error: 'Missing server signing secret' };
  const tsNum = Number(timestampHeader);
  if (!timestampHeader || !Number.isFinite(tsNum)) {
    return { ok: false, error: 'Invalid or missing X-VIP-Alert-Timestamp' };
  }
  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - tsNum) > 300) {
    return { ok: false, error: 'Expired VIP sync event timestamp' };
  }
  const sig = String(signatureHeader || '').trim().toLowerCase();
  if (!sig) return { ok: false, error: 'Missing X-VIP-Alert-Signature' };

  const expected = signVipSyncEventPayload(rawBody, Math.trunc(tsNum), secret);
  const sigBuf = Buffer.from(sig, 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { ok: false, error: 'Invalid VIP sync event signature' };
  }
  return { ok: true };
}

async function processVipAlertBatch<T extends { name?: string | null; room?: string | null; bed?: string | null; mrn?: string | null }>(params: {
  items: T[];
  isVipFn: (name: string) => boolean;
  notifiedKeys: string[];
  paused: boolean;
  dryRun?: boolean;
  targetGroups?: string[];
  sendFn?: (message: string, groupIds: string[]) => Promise<void>;
  claimKeyFn?: (key: string) => Promise<boolean>;
  releaseKeyFn?: (key: string) => Promise<void>;
  shouldSkipItem?: (item: T) => boolean;
  skipExcludedRoomCheck?: boolean;
  getKey?: (item: T) => string;
  formatMessage: (item: T) => string;
  label: string;
}): Promise<NotifyVipEventsResult> {
  const notifiedSet = new Set<string>(Array.isArray(params.notifiedKeys) ? params.notifiedKeys : []);
  const orderedKeys: string[] = Array.isArray(params.notifiedKeys) ? [...params.notifiedKeys] : [];
  const addKey = (k: string) => {
    if (!notifiedSet.has(k)) {
      notifiedSet.add(k);
      orderedKeys.push(k);
    }
  };

  const targetGroups = params.targetGroups ?? getVipDischargeTargetGroups();
  const isDryRun = Boolean(params.dryRun) || process.env.VIP_DISCHARGE_WHATSAPP_DRY_RUN === '1';

  let sentCount = 0;
  let suppressedCount = 0;

  for (const p of params.items || []) {
    if (!p || params.shouldSkipItem?.(p)) continue;

    const name = String(p.name || '').trim();
    const room = String(p.room || '').trim();
    const bed = String(p.bed || room).trim();
    if (!name) continue;

    if (params.skipExcludedRoomCheck) {
      if (isCompanionBed(bed) || isCompanionBed(room)) continue;
    } else if (isExcludedFromVipAlertsRoom(bed) || isExcludedFromVipAlertsRoom(room)) {
      continue;
    }

    if (!params.isVipFn(name)) continue;

    const key = params.getKey ? params.getKey(p) : buildVipDischargeKey(p);
    const baseKey = buildVipDischargeKey(p);
    // Respect exact stay-scoped key; also respect legacy bare key ONLY if key itself is bare
    // (if key is date-scoped like `mrn:123@2026-12-27`, a bare legacy key won't block a new stay,
    //  unless the caller explicitly included it in notifiedKeys for the same day).
    if (!key || notifiedSet.has(key) || (key === baseKey && notifiedSet.has(baseKey))) continue;

    if (params.paused) {
      console.log(`[VIP WhatsApp] Automation is paused; suppressing ${params.label} alert for ${name} (${room || '—'})`);
      addKey(key);
      suppressedCount++;
      continue;
    }

    const message = params.formatMessage(p);

    if (isDryRun) {
      console.log(`[VIP WhatsApp][DRY-RUN] Would send ${params.label}:\n${message}`);
      addKey(key);
      sentCount++;
      continue;
    }

    if (targetGroups.length === 0) {
      console.warn(`[VIP WhatsApp] No target group IDs configured; skipping ${params.label} send for ${name}.`);
      continue;
    }

    let claimed = false;
    if (params.claimKeyFn) {
      try {
        claimed = await params.claimKeyFn(key);
      } catch (claimErr: any) {
        console.warn(`[VIP WhatsApp] Claim check warning (${params.label}) for ${name}:`, claimErr?.message || claimErr);
        continue;
      }
      if (!claimed) {
        addKey(key);
        continue;
      }
    }

    try {
      if (params.sendFn) {
        await params.sendFn(message, targetGroups);
      } else {
        const results = await greenApiSenderService.broadcastTextMessage(message, targetGroups);
        const anySuccess = results.some((r) => r.success);
        if (!anySuccess) {
          console.error(`[VIP WhatsApp] All group sends failed (${params.label}):`, results);
          if (claimed && params.releaseKeyFn) {
            try { await params.releaseKeyFn(key); } catch (_) {}
          }
          continue;
        }
      }
      addKey(key);
      sentCount++;
      await sleep(300);
    } catch (err: any) {
      console.error(`[VIP WhatsApp] Non-fatal error sending VIP ${params.label} alert for ${name}:`, err?.message || err);
      if (claimed && params.releaseKeyFn) {
        try { await params.releaseKeyFn(key); } catch (_) {}
      }
    }
  }

  return {
    notifiedKeys: orderedKeys,
    sentCount,
    suppressedCount,
  };
}

/**
 * Detects discharged VIP patients and sends WhatsApp alerts (or records
 * dedup keys cleanly when paused so resuming never replays stale historical alerts).
 */
export async function notifyPowerBiVipDischarges(
  params: NotifyVipDischargesParams
): Promise<NotifyVipDischargesResult> {
  return processVipAlertBatch({
    items: params.discharges || [],
    isVipFn: params.isVipFn,
    notifiedKeys: params.notifiedKeys,
    paused: params.paused,
    dryRun: params.dryRun,
    targetGroups: params.targetGroups,
    sendFn: params.sendFn,
    claimKeyFn: params.claimKeyFn,
    releaseKeyFn: params.releaseKeyFn,
    label: 'discharge',
    getKey: (p) => {
      const discDate = extractIsoDatePart(p.dischargeDate) || extractIsoDatePart(params.cairoToday);
      return buildVipEventDedupKey(p, discDate);
    },
    shouldSkipItem: (p) => {
      if (
        !params.includeManualDischarges &&
        p.dischargeType === 'manual' &&
        p.source !== 'hmis_pending_discharge'
      ) {
        return true;
      }
      const baseKey = buildVipDischargeKey(p);
      const discDate = extractIsoDatePart(p.dischargeDate) || extractIsoDatePart(params.cairoToday);
      if (
        baseKey &&
        hasRecentUninterruptedDischarge({
          baseKey,
          discDate,
          admissionDate: p.admissionDate,
          notifiedKeys: params.notifiedKeys,
          notifiedAtMap: params.notifiedAtMap,
          admissionNotifiedAtMap: params.admissionNotifiedAtMap,
          nowMs: params.nowMs,
          cooldownMs: params.recentDischargeCooldownMs,
        })
      ) {
        return true;
      }
      return false;
    },
    formatMessage: (p) =>
      formatVipDischargeMessage({
        patientName: String(p.name || '').trim(),
        roomNumber: String(p.room || '').trim() || '—',
        contractor: p.contractor,
        cairoTime: params.cairoTime,
      }),
  });
}

/**
 * Detects newly admitted VIP patients (admitted today) and sends WhatsApp alerts.
 */
export async function notifyPowerBiVipAdmissions(
  params: NotifyVipAdmissionsParams
): Promise<NotifyVipEventsResult> {
  const dischargedSet = new Set<string>(
    Array.isArray(params.alreadyDischargedKeys) ? params.alreadyDischargedKeys : [],
  );
  const todayIso = extractIsoDatePart(params.cairoToday);

  return processVipAlertBatch({
    items: params.admissions || [],
    isVipFn: params.isVipFn,
    notifiedKeys: params.notifiedKeys,
    paused: params.paused,
    dryRun: params.dryRun,
    targetGroups: params.targetGroups,
    sendFn: params.sendFn,
    claimKeyFn: params.claimKeyFn,
    releaseKeyFn: params.releaseKeyFn,
    label: 'admission',
    getKey: (p) => {
      const admDate = extractIsoDatePart(p.admissionDate || p.date) || todayIso;
      return buildVipEventDedupKey(p, admDate);
    },
    shouldSkipItem: (p) => {
      const room = String(p.room || p.bed || '').trim();
      if (room && isProcedureOrTemporaryRoom(room)) return true;
      const baseKey = buildVipDischargeKey(p);
      const todayDiscKey = todayIso && baseKey ? `${baseKey}@${todayIso}` : '';
      // Only block an admission if this patient was discharged TODAY (not on a previous stay!)
      if (todayDiscKey && dischargedSet.has(todayDiscKey)) return true;
      if (baseKey && dischargedSet.has(baseKey)) return true;
      const rawDate = String(p.admissionDate || p.date || '').trim();
      if (
        params.cairoToday &&
        rawDate &&
        !isAdmissionDateMatchingCairoDay(rawDate, params.cairoToday, params.cairoTime)
      ) {
        return true;
      }
      return false;
    },
    formatMessage: (p) =>
      formatVipAdmissionMessage({
        patientName: String(p.name || '').trim(),
        roomNumber: String(p.room || '').trim() || '—',
        physician: p.physician,
        contractor: p.contractor,
        cairoTime: params.cairoTime,
      }),
  });
}

/**
 * Detects newly admitted VIP ER episodes from HMIS and sends ER-specific WhatsApp alerts.
 * Uses episode-scoped keys (`er_ep:<episodeGuid>`) and never blocks inpatient alerts.
 */
export async function notifyHmisVipErAdmissions(
  params: NotifyVipErAdmissionsParams
): Promise<NotifyVipEventsResult> {
  const todayIso = extractIsoDatePart(params.cairoToday);

  return processVipAlertBatch({
    items: params.admissions || [],
    isVipFn: params.isVipFn,
    notifiedKeys: params.notifiedKeys,
    paused: params.paused,
    dryRun: params.dryRun,
    targetGroups: params.targetGroups,
    sendFn: params.sendFn,
    claimKeyFn: params.claimKeyFn,
    releaseKeyFn: params.releaseKeyFn,
    skipExcludedRoomCheck: true,
    label: 'er_admission',
    getKey: (p) => {
      const admDate = extractIsoDatePart(p.admissionDate || p.date) || todayIso;
      return buildVipErEventDedupKey(p, admDate);
    },
    formatMessage: (p) =>
      formatVipErAdmissionMessage({
        patientName: String(p.name || '').trim(),
        physician: p.physician,
        contractor: p.contractor,
        cairoTime: params.cairoTime,
      }),
  });
}

/**
 * Detects discharged VIP ER episodes (`FinancialDischarge` or bed vacated) from HMIS
 * and sends ER-specific WhatsApp alerts deduplicated by `EpisodeGUID`.
 */
export async function notifyHmisVipErDischarges(
  params: NotifyVipErDischargesParams
): Promise<NotifyVipEventsResult> {
  const todayIso = extractIsoDatePart(params.cairoToday);

  return processVipAlertBatch({
    items: params.discharges || [],
    isVipFn: params.isVipFn,
    notifiedKeys: params.notifiedKeys,
    paused: params.paused,
    dryRun: params.dryRun,
    targetGroups: params.targetGroups,
    sendFn: params.sendFn,
    claimKeyFn: params.claimKeyFn,
    releaseKeyFn: params.releaseKeyFn,
    skipExcludedRoomCheck: true,
    label: 'er_discharge',
    getKey: (p) => {
      const discDate = extractIsoDatePart(p.dischargeDate || p.date) || todayIso;
      return buildVipErEventDedupKey(p, discDate);
    },
    formatMessage: (p) =>
      formatVipErDischargeMessage({
        patientName: String(p.name || '').trim(),
        contractor: p.contractor,
        cairoTime: params.cairoTime,
      }),
  });
}
