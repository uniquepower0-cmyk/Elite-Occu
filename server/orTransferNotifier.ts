import { cleanContractorForDisplay } from './contractorOfficers.js';
import {
  cleanRoomStr,
  isCompanionBed,
  isOperatingRoom,
} from './nameUtils.js';
import {
  greenApiSenderService,
  getRecipientChatIds,
  resolveRecipientChatIds,
} from './services/greenApiService.js';
import {
  buildVipDischargeKey,
  formatCairoDischargeTime,
  normalizeContractorForVipAlert,
  resolveDeploymentNodeLabel,
} from './vipDischargeNotifier.js';

export const OR_TRANSFER_MONITOR_PATH = 'state/or_transfer_monitor';
export const ROLLING_OR_TRANSFER_DEDUP_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours (dedups retries/midnight, allows next-day OR trips)
export const OR_TRANSFER_BURST_DEDUP_TTL_MS = 10 * 60 * 1000; // 10 minutes (short cross-source wording mismatch guard)
export const DEFAULT_SAME_ROOM_OR_MIN_DWELL_MS = 10 * 60 * 1000; // 10 minutes

export type OrTransferRoomType = 'ICU' | 'Ordinary Room';
export type OrTransferDirection = 'or_to_room' | 'room_to_or' | 'room_to_icu';
export type ProcedureUnit = 'OR' | 'CATH_LAB' | 'ENDOSCOPY';
export type IcuEscalationUnit = 'VIP ICU' | 'GICU' | 'VIP CCU' | 'CCU' | 'NICU' | 'PICU';

export interface OrTransferCandidate {
  name?: string | null;
  mrn?: string | null;
  fromRoom?: string | null;
  toRoom?: string | null;
  roomType?: string | null;
  direction?: OrTransferDirection | null;
  procedureUnit?: ProcedureUnit | null;
  physician?: string | null;
  contractor?: string | null;
}

export type OrTransferLogSource = 'bridge' | 'vercel' | 'cloudflare';

export interface OrTransferLogEntry {
  id: string;
  name: string;
  mrn: string;
  fromRoom: string;
  toRoom: string;
  roomType: OrTransferRoomType;
  physician: string;
  contractor: string;
  transferTime: string;
  source: OrTransferLogSource;
  status: 'sent' | 'paused' | 'dry_run';
}

export interface OrSightingEntry {
  name: string;
  mrn: string;
  orRoom: string;
  procedureUnit?: ProcedureUnit;
  seenAt: number;
  firstSeenAt?: number;
  confirmCount?: number;
  fromInpatientRoom?: string;
  missingPolls?: number;
  simultaneousInpatient?: boolean;
  physician?: string;
  contractor?: string;
}

export interface NotifyOrTransfersParams {
  transfers: OrTransferCandidate[];
  notifiedKeys: string[];
  enabled?: boolean;
  paused?: boolean;
  dryRun?: boolean;
  targetGroups?: string[];
  vipTargetGroups?: string[];
  roomToIcuTargetGroups?: string[];
  vipRoomToIcuTargetGroups?: string[];
  isVipFn?: (name: string) => boolean;
  cairoTime?: string;
  sendFn?: (message: string, groupIds: string[]) => Promise<void>;
  claimKeyFn?: (keys: string[]) => Promise<boolean>;
  releaseKeyFn?: (keys: string[]) => Promise<void>;
}

export interface NotifyOrTransfersResult {
  notifiedKeys: string[];
  sentCount: number;
  suppressedCount: number;
  processedTransfers: Array<OrTransferCandidate & { roomType: OrTransferRoomType; status: 'sent' | 'paused' | 'dry_run' }>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Returns true if a bed belongs to Cath Lab.
 */
export function isCathLabBed(bed?: string | null): boolean {
  const low = String(bed || '').trim().toLowerCase();
  if (!low) return false;
  return (
    low.includes('cath lab') ||
    low.includes('cathlab') ||
    low.includes('قسطرة') ||
    low.includes('قسطره')
  );
}

/**
 * Returns true if a bed belongs to Endoscopy.
 */
export function isEndoscopyBed(bed?: string | null): boolean {
  const low = String(bed || '').trim().toLowerCase();
  if (!low) return false;
  return (
    low.includes('endoscopy') ||
    low.includes('منظار') ||
    low.includes('مناظير')
  );
}

/**
 * Returns true if a bed belongs to Operating Room or Recovery / PACU (excluding Cath Lab & Endoscopy).
 */
export function isOrOrRecoveryBed(bed?: string | null): boolean {
  const raw = String(bed || '').trim();
  if (!raw) return false;
  if (isCathLabBed(raw) || isEndoscopyBed(raw)) return false;
  if (isOperatingRoom(raw)) return true;
  const low = raw.toLowerCase();
  return (
    low.includes('operation room') ||
    low.includes('recovery') ||
    low.includes('pacu') ||
    low.includes('إفاقة') ||
    low.includes('افاقة') ||
    low.includes('افاقه') ||
    low.includes('إفاقه')
  );
}

/**
 * Classifies a procedure bed as 'CATH_LAB', 'ENDOSCOPY', 'OR', or null.
 * Checks Cath Lab & Endoscopy before OR so "Cath Lab Operation Theatre" and
 * "Endoscopy Operation Theatre" are never misclassified as OR.
 */
export function classifyProcedureUnit(bed?: string | null): ProcedureUnit | null {
  if (!bed) return null;
  if (isCathLabBed(bed)) return 'CATH_LAB';
  if (isEndoscopyBed(bed)) return 'ENDOSCOPY';
  if (isOrOrRecoveryBed(bed)) return 'OR';
  return null;
}

export function isTrackedProcedureUnitBed(bed?: string | null): boolean {
  return classifyProcedureUnit(bed) !== null;
}

export function resolveProcedureUnit(candidate: {
  procedureUnit?: ProcedureUnit | string | null;
  fromRoom?: string | null;
}): ProcedureUnit {
  const explicit = String(candidate.procedureUnit || '').trim().toUpperCase();
  if (explicit === 'CATH_LAB' || explicit === 'ENDOSCOPY' || explicit === 'OR') {
    return explicit;
  }
  return classifyProcedureUnit(candidate.fromRoom) || 'OR';
}

/**
 * Returns true if a bed belongs to Surgical ICU (SICU).
 */
export function isSicuBed(bed?: string | null): boolean {
  const low = String(bed || '').trim().toLowerCase();
  return Boolean(low && /\bsicu\b/.test(low));
}

/**
 * Classifies a destination bed for Room/SICU -> ICU escalation alerts.
 * Allowed destinations: VIP ICU, GICU, VIP CCU, CCU, NICU, PICU.
 * Explicitly returns null for SICU, companion beds, procedure units, and ordinary ward rooms.
 */
export function classifyIcuEscalationUnit(bed?: string | null): IcuEscalationUnit | null {
  const raw = String(bed || '').trim();
  if (!raw || isCompanionBed(raw) || isTrackedProcedureUnitBed(raw)) return null;
  if (isSicuBed(raw)) return null;
  const low = raw.toLowerCase();
  const hasVip = /\bvip\b/.test(low);
  if (/\bnicu\b/.test(low) || low.includes('حضانة') || low.includes('حضانه')) return 'NICU';
  if (/\bpicu\b/.test(low)) return 'PICU';
  if (/\bccu\b/.test(low)) return hasVip ? 'VIP CCU' : 'CCU';
  if (/\bgicu\b/.test(low) || /\bicu\b/.test(low) || low.includes('عناية') || low.includes('عنايه')) {
    return hasVip ? 'VIP ICU' : 'GICU';
  }
  return null;
}

/**
 * Validates whether a `fromRoom` is an eligible source for Room/SICU -> ICU escalation:
 * - Ordinary inpatient ward room -> any eligible ICU/CCU/NICU/PICU unit.
 * - SICU -> VIP ICU, GICU, VIP CCU, or Regular CCU only.
 * - Excludes ER, direct admissions, OR/Recovery/Cath Lab/Endoscopy, companions, dialysis 323,
 *   day case, home care, well baby, and non-SICU critical-care -> critical-care moves.
 */
export function isEligibleRoomToIcuSource(
  fromRoom?: string | null,
  toUnit?: IcuEscalationUnit | null,
): boolean {
  const raw = String(fromRoom || '').trim();
  if (!raw || !toUnit) return false;
  if (isCompanionBed(raw) || isTrackedProcedureUnitBed(raw)) return false;
  const low = raw.toLowerCase();
  if (
    /\ber\b/.test(low) ||
    low.startsWith('er ') ||
    low.startsWith('er-') ||
    low.includes('emergency') ||
    low.includes('طوارئ') ||
    low.includes('dialysis') ||
    low.includes('diyalsis') ||
    low.includes('323') ||
    low.includes('daycase') ||
    low.includes('day case') ||
    low.includes('homecare') ||
    low.includes('home care') ||
    low.includes('wellbaby') ||
    low.includes('well baby') ||
    low.includes('well-baby')
  ) {
    return false;
  }
  if (isSicuBed(raw)) {
    return toUnit === 'VIP ICU' || toUnit === 'GICU' || toUnit === 'VIP CCU' || toUnit === 'CCU';
  }
  // Reject non-SICU critical-care -> critical-care lateral moves
  if (classifyIcuEscalationUnit(raw) !== null) return false;
  return true;
}

/**
 * Classifies an inpatient destination room as either ICU (ICU, VIP ICU, SICU, CCU, VIP CCU, PICU, NICU)
 * or Ordinary Room, matching src/logic/occupancy.ts.
 */
export function classifyOrDestinationRoom(room?: string | null): OrTransferRoomType {
  const r = String(room || '').trim().toUpperCase();
  if (!r) return 'Ordinary Room';
  if (
    r.includes('ICU') ||
    r.includes('CCU') ||
    r.includes('NICU') ||
    r.includes('PICU') ||
    r.includes('SICU') ||
    r.includes('عناية') ||
    r.includes('عنايه') ||
    r.includes('حضانة') ||
    r.includes('حضانه')
  ) {
    return 'ICU';
  }
  return 'Ordinary Room';
}

export function normalizeRoomForKey(room?: string | null): string {
  return String(room || '')
    .trim()
    .toLowerCase()
    .replace(/[-/_#]+/g, ' ')
    .replace(/([a-z\u0600-\u06FF])(\d)/gi, '$1 $2')
    .replace(/(\d)([a-z\u0600-\u06FF])/gi, '$1 $2')
    .replace(/(^|\s)(?:room|bed|no\.?|غرفة|غرفه|سرير)(?=\s|$)/gi, '$1')
    .replace(/\b0+(\d+)\b/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeNameForOrKey(name?: string | null): string {
  return String(name || '')
    .trim()
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function cleanMrnDigits(mrn?: string | null): string {
  const raw = String(mrn || '').trim();
  if (!raw || /^unknown-/i.test(raw)) return '';
  const digits = raw.replace(/\D+/g, '').replace(/^0+/, '');
  if (!digits || digits === '65765') return '';
  return digits;
}

/**
 * Builds dual 24h deduplication keys for cross-source (Bridge <-> Vercel) protection:
 * - For `or_to_room` (default): `mrn:<digits>->room:<normRoom>` and `name:<normName>->room:<normRoom>`
 * - For `room_to_or`: `to_or:mrn:<digits>->or:<normRoom>` and `to_or:name:<normName>->or:<normRoom>`
 */
export function buildOrTransferDedupKeys(candidate: {
  mrn?: string | null;
  name?: string | null;
  fromRoom?: string | null;
  toRoom?: string | null;
  direction?: OrTransferDirection | null;
  procedureUnit?: ProcedureUnit | null;
}): string[] {
  const normRoom = normalizeRoomForKey(candidate.toRoom);
  if (!normRoom) return [];

  const isRoomToOr = candidate.direction === 'room_to_or';
  const isRoomToIcu = candidate.direction === 'room_to_icu';
  const unit = isRoomToIcu
    ? 'OR'
    : isRoomToOr
      ? resolveProcedureUnit({ procedureUnit: candidate.procedureUnit, fromRoom: candidate.toRoom })
      : resolveProcedureUnit(candidate);
  const unitPrefix = unit === 'CATH_LAB' ? 'cath_lab:' : unit === 'ENDOSCOPY' ? 'endoscopy:' : '';
  const prefix = isRoomToOr
    ? (unit === 'CATH_LAB' ? 'to_cath_lab:' : unit === 'ENDOSCOPY' ? 'to_endoscopy:' : 'to_or:')
    : isRoomToIcu
      ? 'room_to_icu:'
      : unitPrefix;
  const targetLabel = isRoomToOr ? 'or' : isRoomToIcu ? 'icu' : 'room';

  const keys: string[] = [];
  const dirTag: OrTransferDirection = isRoomToOr
    ? 'room_to_or'
    : isRoomToIcu
      ? 'room_to_icu'
      : 'or_to_room';
  const burstPrefix = isRoomToIcu ? 'room_to_icu:' : unitPrefix;
  const mrnDigits = cleanMrnDigits(candidate.mrn);
  if (mrnDigits) {
    keys.push(`${prefix}mrn:${mrnDigits}->${targetLabel}:${normRoom}`);
    keys.push(`burst:${burstPrefix}mrn:${mrnDigits}->${dirTag}`);
  }
  const normName = normalizeNameForOrKey(candidate.name);
  if (normName) {
    keys.push(`${prefix}name:${normName}->${targetLabel}:${normRoom}`);
    keys.push(`burst:${burstPrefix}name:${normName}->${dirTag}`);
  }
  if (keys.length === 0) {
    const fallback = buildVipDischargeKey({ mrn: candidate.mrn, name: candidate.name });
    if (fallback) keys.push(`${prefix}${fallback}->${targetLabel}:${normRoom}`);
  }
  return Array.from(new Set(keys));
}

/**
 * Primary canonical dedup key (backwards-compatible helper).
 */
export function buildOrTransferDedupKey(candidate: {
  mrn?: string | null;
  name?: string | null;
  fromRoom?: string | null;
  toRoom?: string | null;
  direction?: OrTransferDirection | null;
  procedureUnit?: ProcedureUnit | null;
}): string {
  return buildOrTransferDedupKeys(candidate)[0] || '';
}

/**
 * Resolves target WhatsApp groups for standard OR -> Room/ICU transfers (all cases including VIPs).
 * Uses GREEN_API_OR_TRANSFER_GROUP_IDS if explicitly set, otherwise defaults to Doctor Call (GREEN_API_DOCTOR_CALL_CHAT_ID).
 */
export function getOrTransferTargetGroups(
  env: Record<string, string | undefined> = process.env,
): string[] {
  const override = (env.GREEN_API_OR_TRANSFER_GROUP_IDS || '').trim();
  if (override) {
    return override.split(',').map((g) => g.trim()).filter(Boolean);
  }
  return getRecipientChatIds('doctor_call', env);
}

/**
 * Resolves target WhatsApp groups for VIP Room <-> OR transfer alerts.
 * Uses GREEN_API_VIP_OR_TRANSFER_GROUP_IDS if explicitly set, otherwise defaults to Deputy + Elite Buzz Group.
 */
export function getVipOrTransferTargetGroups(
  env: Record<string, string | undefined> = process.env,
): string[] {
  const override = (env.GREEN_API_VIP_OR_TRANSFER_GROUP_IDS || '').trim();
  if (override) {
    return override.split(',').map((g) => g.trim()).filter(Boolean);
  }
  return resolveRecipientChatIds(['deputy', 'elite_buzz'], env);
}

/**
 * Resolves target WhatsApp groups for non-VIP Room/SICU -> ICU escalation alerts
 * (Elite Buzz + Doctor Call).
 */
export function getRoomToIcuTargetGroups(
  env: Record<string, string | undefined> = process.env,
): string[] {
  const override = (env.GREEN_API_ROOM_TO_ICU_GROUP_IDS || '').trim();
  if (override) {
    return override.split(',').map((g) => g.trim()).filter(Boolean);
  }
  return resolveRecipientChatIds(['elite_buzz', 'doctor_call'], env);
}

/**
 * Resolves target WhatsApp groups for VIP Room/SICU -> ICU escalation alerts
 * (ALL 3: Elite Buzz + Doctor Call + Deputy receive the VIP message).
 */
export function getVipRoomToIcuTargetGroups(
  env: Record<string, string | undefined> = process.env,
): string[] {
  const override = (env.GREEN_API_VIP_ROOM_TO_ICU_GROUP_IDS || '').trim();
  if (override) {
    return override.split(',').map((g) => g.trim()).filter(Boolean);
  }
  return resolveRecipientChatIds(['elite_buzz', 'doctor_call', 'deputy'], env);
}

/**
 * Independent toggle for OR-to-Room transfer alerts (default enabled; set 0/false/no to disable).
 * Unaffected by vipDischargeAutomationPaused.
 */
export function isOrTransferWhatsappEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = String(env.OR_TRANSFER_WHATSAPP_ENABLED ?? '1').trim().toLowerCase();
  return !['0', 'false', 'no', 'off'].includes(raw);
}

export function isOrTransferWhatsappDryRun(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = String(env.OR_TRANSFER_WHATSAPP_DRY_RUN ?? '0').trim().toLowerCase();
  return ['1', 'true', 'yes', 'on'].includes(raw);
}

/**
 * Primary <-> Mirror gateway coordination for background OR transfer detection.
 * Mirrors skip background detection while Primary is healthy unless OR_TRANSFER_ALLOW_MIRROR=true|1.
 */
export function shouldNodeRunBackgroundOrTransferAutomation(
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (!isOrTransferWhatsappEnabled(env)) return false;
  const nodeLabel = resolveDeploymentNodeLabel(env);
  if (nodeLabel === 'mirror') {
    const allowMirror = String(
      env.OR_TRANSFER_ALLOW_MIRROR || env.VIP_AUTOMATION_ALLOW_MIRROR || '',
    )
      .trim()
      .toLowerCase();
    return allowMirror === 'true' || allowMirror === '1';
  }
  return true;
}

function normalizePhysicianForAlert(physician?: string | null): string {
  const raw = String(physician || '').trim();
  if (!raw || raw === '-' || raw === 'null' || raw === 'undefined') return '—';
  return /^dr\.?\s/i.test(raw) ? raw : `Dr. ${raw}`;
}

function normalizeMrnForAlert(mrn?: string | null): string {
  const raw = String(mrn || '').trim();
  if (!raw || /^unknown-/i.test(raw)) return '—';
  return raw;
}

/**
 * Formats the reformulated OR / Cath Lab / Endoscopy to Room Transfer Notification WhatsApp message.
 */
export function formatOrTransferMessage(params: {
  patientName: string;
  mrn?: string | null;
  fromRoom?: string | null;
  toRoom: string;
  roomType?: OrTransferRoomType;
  procedureUnit?: ProcedureUnit | null;
  physician?: string | null;
  contractor?: string | null;
  cairoTime?: string;
}): string {
  const name = String(params.patientName || '').trim() || 'Unknown';
  const mrn = normalizeMrnForAlert(params.mrn);
  const unit = resolveProcedureUnit({ procedureUnit: params.procedureUnit, fromRoom: params.fromRoom });
  const defaultFrom = unit === 'CATH_LAB' ? 'Cath Lab' : unit === 'ENDOSCOPY' ? 'Endoscopy' : 'OR';
  const fromRoom = String(params.fromRoom || '').trim() || defaultFrom;
  const toRoom = String(params.toRoom || '').trim() || '—';
  const roomType = params.roomType || classifyOrDestinationRoom(toRoom);
  const typeBadge = roomType === 'ICU' ? 'ICU 🚨' : 'Ordinary Room 🛏️';
  const physician = normalizePhysicianForAlert(params.physician);
  const contractor = cleanContractorForDisplay(normalizeContractorForVipAlert(params.contractor)) || 'Cash / Self-Pay';
  const timeStr = params.cairoTime || formatCairoDischargeTime();
  const header =
    unit === 'CATH_LAB'
      ? '🫀 *Cath Lab to Room Transfer Notification*'
      : unit === 'ENDOSCOPY'
        ? '🩺 *Endoscopy to Room Transfer Notification*'
        : '🏥 *OR to Room Transfer Notification*';

  return [
    header,
    '━━━━━━━━━━━━━━━━━━━━',
    `• *Patient:* ${name}`,
    `• *MRN:* ${mrn}`,
    `• *From:* ${fromRoom}`,
    `• *To:* ${toRoom} (${typeBadge})`,
    `• *Physician:* ${physician}`,
    `• *Contractor:* ${contractor}`,
    `• *Time:* ${timeStr}`,
    '━━━━━━━━━━━━━━━━━━━━',
    '_Elite Hospital Occupancy Manager_',
  ].join('\n');
}

/**
 * Formats the VIP Patient Moved to OR / Cath Lab / Endoscopy WhatsApp notification (sent to Deputy + Elite Buzz Group).
 */
export function formatVipToOrMessage(params: {
  patientName: string;
  mrn?: string | null;
  fromRoom?: string | null;
  toRoom: string;
  procedureUnit?: ProcedureUnit | null;
  physician?: string | null;
  contractor?: string | null;
  cairoTime?: string;
}): string {
  const name = String(params.patientName || '').trim() || 'Unknown';
  const mrn = normalizeMrnForAlert(params.mrn);
  const unit = resolveProcedureUnit({ procedureUnit: params.procedureUnit, fromRoom: params.toRoom });
  const defaultTo = unit === 'CATH_LAB' ? 'Cath Lab' : unit === 'ENDOSCOPY' ? 'Endoscopy' : 'OR';
  const fromRoom = String(params.fromRoom || '').trim() || '—';
  const toRoom = String(params.toRoom || '').trim() || defaultTo;
  const physician = normalizePhysicianForAlert(params.physician);
  const contractor = cleanContractorForDisplay(normalizeContractorForVipAlert(params.contractor)) || 'Cash / Self-Pay';
  const timeStr = params.cairoTime || formatCairoDischargeTime();
  const header =
    unit === 'CATH_LAB'
      ? '👑 *VIP Patient Moved to Cath Lab*'
      : unit === 'ENDOSCOPY'
        ? '👑 *VIP Patient Moved to Endoscopy*'
        : '👑 *VIP Patient Moved to OR*';
  const statusLine =
    unit === 'CATH_LAB'
      ? '• *Status:* Moved to Cath Lab 🫀'
      : unit === 'ENDOSCOPY'
        ? '• *Status:* Moved to Endoscopy 🩺'
        : '• *Status:* Moved to OR 🏥';

  return [
    header,
    '━━━━━━━━━━━━━━━━━━━━',
    `• *Name:* ${name}`,
    `• *MRN:* ${mrn}`,
    `• *From:* ${fromRoom}`,
    `• *To:* ${toRoom}`,
    `• *Physician:* ${physician}`,
    `• *Contractor:* ${contractor}`,
    statusLine,
    `• *Time:* ${timeStr}`,
    '━━━━━━━━━━━━━━━━━━━━',
    '_Elite Hospital Occupancy Manager_',
  ].join('\n');
}

/**
 * Formats the VIP Patient Returned from OR / Cath Lab / Endoscopy WhatsApp notification (sent to Deputy + Elite Buzz Group).
 */
export function formatVipOrToRoomMessage(params: {
  patientName: string;
  mrn?: string | null;
  fromRoom?: string | null;
  toRoom: string;
  roomType?: OrTransferRoomType;
  procedureUnit?: ProcedureUnit | null;
  physician?: string | null;
  contractor?: string | null;
  cairoTime?: string;
}): string {
  const name = String(params.patientName || '').trim() || 'Unknown';
  const mrn = normalizeMrnForAlert(params.mrn);
  const unit = resolveProcedureUnit({ procedureUnit: params.procedureUnit, fromRoom: params.fromRoom });
  const defaultFrom = unit === 'CATH_LAB' ? 'Cath Lab' : unit === 'ENDOSCOPY' ? 'Endoscopy' : 'OR';
  const fromRoom = String(params.fromRoom || '').trim() || defaultFrom;
  const toRoom = String(params.toRoom || '').trim() || '—';
  const roomType = params.roomType || classifyOrDestinationRoom(toRoom);
  const typeBadge = roomType === 'ICU' ? 'ICU 🚨' : 'Ordinary Room 🛏️';
  const statusLine = roomType === 'ICU' ? 'Transferred to ICU 🚨' : 'Transferred to Room ✅';
  const physician = normalizePhysicianForAlert(params.physician);
  const contractor = cleanContractorForDisplay(normalizeContractorForVipAlert(params.contractor)) || 'Cash / Self-Pay';
  const timeStr = params.cairoTime || formatCairoDischargeTime();
  const header =
    unit === 'CATH_LAB'
      ? '👑 *VIP Patient Returned from Cath Lab*'
      : unit === 'ENDOSCOPY'
        ? '👑 *VIP Patient Returned from Endoscopy*'
        : '👑 *VIP Patient Returned from OR*';

  return [
    header,
    '━━━━━━━━━━━━━━━━━━━━',
    `• *Name:* ${name}`,
    `• *MRN:* ${mrn}`,
    `• *From:* ${fromRoom}`,
    `• *To:* ${toRoom} (${typeBadge})`,
    `• *Physician:* ${physician}`,
    `• *Contractor:* ${contractor}`,
    `• *Status:* ${statusLine}`,
    `• *Time:* ${timeStr}`,
    '━━━━━━━━━━━━━━━━━━━━',
    '_Elite Hospital Occupancy Manager_',
  ].join('\n');
}

/**
 * Formats the non-VIP Room / SICU -> ICU / CCU / NICU / PICU escalation WhatsApp message
 * (sent to Elite Buzz + Doctor Call).
 */
export function formatRoomToIcuMessage(params: {
  patientName: string;
  mrn?: string | null;
  fromRoom: string;
  toRoom: string;
  icuUnit?: IcuEscalationUnit | null;
  physician?: string | null;
  contractor?: string | null;
  cairoTime?: string;
}): string {
  const name = String(params.patientName || '').trim() || 'Unknown';
  const mrn = normalizeMrnForAlert(params.mrn);
  const fromRoom = String(params.fromRoom || '').trim() || '—';
  const toRoom = String(params.toRoom || '').trim() || '—';
  const unit = params.icuUnit || classifyIcuEscalationUnit(toRoom) || 'GICU';
  const header = isSicuBed(fromRoom)
    ? '🚨 *SICU to ICU Transfer Notification*'
    : '🚨 *Room to ICU Transfer Notification*';
  const physician = normalizePhysicianForAlert(params.physician);
  const contractor = cleanContractorForDisplay(normalizeContractorForVipAlert(params.contractor)) || 'Cash / Self-Pay';
  const timeStr = params.cairoTime || formatCairoDischargeTime();

  return [
    header,
    '━━━━━━━━━━━━━━━━━━━━',
    `• *Patient:* ${name}`,
    `• *MRN:* ${mrn}`,
    `• *From:* ${fromRoom}`,
    `• *To:* ${toRoom} (${unit} 🚨)`,
    `• *Physician:* ${physician}`,
    `• *Contractor:* ${contractor}`,
    `• *Time:* ${timeStr}`,
    '━━━━━━━━━━━━━━━━━━━━',
    '_Elite Hospital Occupancy Manager_',
  ].join('\n');
}

/**
 * Formats the VIP Room / SICU -> ICU / CCU / NICU / PICU escalation WhatsApp message
 * (sent to ALL 3 groups: Elite Buzz + Doctor Call + Deputy).
 */
export function formatVipRoomToIcuMessage(params: {
  patientName: string;
  mrn?: string | null;
  fromRoom: string;
  toRoom: string;
  icuUnit?: IcuEscalationUnit | null;
  physician?: string | null;
  contractor?: string | null;
  cairoTime?: string;
}): string {
  const name = String(params.patientName || '').trim() || 'Unknown';
  const mrn = normalizeMrnForAlert(params.mrn);
  const fromRoom = String(params.fromRoom || '').trim() || '—';
  const toRoom = String(params.toRoom || '').trim() || '—';
  const unit = params.icuUnit || classifyIcuEscalationUnit(toRoom) || 'GICU';
  const physician = normalizePhysicianForAlert(params.physician);
  const contractor = cleanContractorForDisplay(normalizeContractorForVipAlert(params.contractor)) || 'Cash / Self-Pay';
  const timeStr = params.cairoTime || formatCairoDischargeTime();

  return [
    '🚨👑 *VIP Patient Transferred to ICU*',
    '━━━━━━━━━━━━━━━━━━━━',
    `• *Name:* ${name}`,
    `• *MRN:* ${mrn}`,
    `• *From:* ${fromRoom}`,
    `• *To:* ${toRoom} (${unit} 🚨)`,
    `• *Physician:* ${physician}`,
    `• *Contractor:* ${contractor}`,
    `• *Status:* Escalated to ${unit} 🚨`,
    `• *Time:* ${timeStr}`,
    '━━━━━━━━━━━━━━━━━━━━',
    '_Elite Hospital Occupancy Manager_',
  ].join('\n');
}

export function pruneOrSightings(
  rawSightings: unknown,
  nowMs: number = Date.now(),
  ttlMs: number = ROLLING_OR_TRANSFER_DEDUP_TTL_MS,
): Record<string, OrSightingEntry> {
  const cutoff = nowMs - Math.max(0, ttlMs);
  const pruned: Record<string, OrSightingEntry> = {};
  if (rawSightings && typeof rawSightings === 'object' && !Array.isArray(rawSightings)) {
    for (const [k, v] of Object.entries(rawSightings as Record<string, any>)) {
      if (!v || typeof v !== 'object') continue;
      const seenAt = Number(v.seenAt || 0);
      const name = String(v.name || '').trim();
      if (Number.isFinite(seenAt) && seenAt >= cutoff && name) {
        pruned[k] = {
          name,
          mrn: String(v.mrn || '').trim(),
          orRoom: String(v.orRoom || 'OR').trim(),
          procedureUnit:
            v.procedureUnit === 'CATH_LAB' || v.procedureUnit === 'ENDOSCOPY' || v.procedureUnit === 'OR'
              ? v.procedureUnit
              : undefined,
          seenAt,
          firstSeenAt: Number.isFinite(Number(v.firstSeenAt)) && Number(v.firstSeenAt) > 0 ? Number(v.firstSeenAt) : seenAt,
          confirmCount: Number.isFinite(Number(v.confirmCount)) && Number(v.confirmCount) > 0 ? Number(v.confirmCount) : 1,
          fromInpatientRoom: String(v.fromInpatientRoom || '').trim() || undefined,
          missingPolls: Number.isFinite(Number(v.missingPolls)) && Number(v.missingPolls) >= 0 ? Number(v.missingPolls) : 0,
          simultaneousInpatient: Boolean(v.simultaneousInpatient),
          physician: String(v.physician || '').trim(),
          contractor: String(v.contractor || '').trim(),
        };
      }
    }
  }
  return pruned;
}

interface ParsedRawRow {
  name: string;
  mrn: string;
  cleanMrn: string;
  bed: string;
  physician: string;
  contractor: string;
}

function parseRawRowForOrDetection(row: any): ParsedRawRow | null {
  if (!row) return null;
  let bed = '';
  let name = '';
  let mrn = '';
  let physician = '';
  let contractor = '';

  if (Array.isArray(row)) {
    if (row.length < 3) return null;
    bed = cleanRoomStr(row[1]);
    const cell2 = String(row[2] ?? '').trim();
    const cell3 = String(row[3] ?? '').trim();
    const hasArabicIn2 = /[\u0600-\u06FF]/.test(cell2);
    if (row.length < 35 || hasArabicIn2 || (/^\d+$/.test(cell3) && !/^\d+$/.test(cell2))) {
      name = cell2;
      mrn = /^\d+$/.test(cell3) ? cell3 : '';
      physician = String(row[14] ?? '').trim();
      contractor = String(row[6] ?? '').trim();
    } else {
      mrn = cell2;
      name = cell3;
      physician = String(row[22] ?? '').trim();
      contractor = String(row[12] ?? '').trim();
    }
  } else if (typeof row === 'object') {
    bed = cleanRoomStr(row.bed ?? row.room ?? row['Bed#'] ?? row['Unnamed: 1'] ?? '');
    if (row.name || row.Patient || row['Patient Name']) {
      name = String(row.name ?? row.Patient ?? row['Patient Name'] ?? '').trim();
      mrn = String(row.mrn ?? row.MRN ?? row['Unnamed: 2'] ?? '').trim();
      physician = String(row.physician ?? row.TreatingPhysicianName ?? row['Unnamed: 22'] ?? row['Unnamed: 14'] ?? '').trim();
      contractor = String(row.contractor ?? row.ContractorName ?? row['Unnamed: 12'] ?? row['Unnamed: 6'] ?? '').trim();
    } else {
      const cell2 = String(row['Unnamed: 2'] ?? '').trim();
      const cell3 = String(row['Unnamed: 3'] ?? '').trim();
      const hasArabicIn2 = /[\u0600-\u06FF]/.test(cell2);
      if (hasArabicIn2 || (/^\d+$/.test(cell3) && !/^\d+$/.test(cell2))) {
        name = cell2;
        mrn = /^\d+$/.test(cell3) ? cell3 : '';
      } else {
        mrn = cell2;
        name = cell3;
      }
      physician = String(row['Unnamed: 22'] ?? row['Unnamed: 14'] ?? '').trim();
      contractor = String(row['Unnamed: 12'] ?? row['Unnamed: 6'] ?? '').trim();
    }
  }

  if (!bed || !name || /^\d+$/.test(name)) return null;
  const bedLow = bed.toLowerCase();
  const nameLow = name.toLowerCase();
  if (
    ['bed', 'bed#', 'room', 'الغرفة', 'غرفة', 'unnamed: 1'].includes(bedLow) ||
    ['patient', 'patient name', 'المريض', 'name'].includes(nameLow)
  ) {
    return null;
  }

  const cleanMrn = cleanMrnDigits(mrn);
  return { name, mrn: cleanMrn || mrn, cleanMrn, bed, physician, contractor };
}

export interface OrTransferDetectionOptions {
  /** Require this many consecutive polls absent from OR before emitting `or_to_room` (default 1 for 30-min sync, 2 for 3-min watcher). */
  minMissingPolls?: number;
  /** Minimum dwell time (ms) in OR before emitting a return to the EXACT same pre-OR room (default 0 when fromInpatientRoom unknown, 10 min when bounce-back guard is active). */
  minSameRoomDwellMs?: number;
  /** Require 2 polls if patient simultaneously holds both an inpatient bed and an OR bed (default true). */
  requireConfirmForSimultaneous?: boolean;
}

/**
 * Pure TypeScript port of the BI bridge's `detect_or_to_room_transfers`.
 * Scans ALL raw rows (before inpatient deduplication) so simultaneous OR + reserved room
 * rows and OR -> Recovery -> Room/ICU journeys match bridge detection 100%.
 */
export function detectOrToRoomTransfersFromRows(
  rows: any[],
  prevSightings: unknown,
  nowMs: number = Date.now(),
  ttlMs: number = ROLLING_OR_TRANSFER_DEDUP_TTL_MS,
  prevRows?: any[],
  options?: OrTransferDetectionOptions,
): {
  transfers: OrTransferCandidate[];
  updatedSightings: Record<string, OrSightingEntry>;
} {
  const minMissingPolls = Math.max(1, options?.minMissingPolls ?? 1);
  const minSameRoomDwellMs = Math.max(0, options?.minSameRoomDwellMs ?? DEFAULT_SAME_ROOM_OR_MIN_DWELL_MS);
  const sightings = pruneOrSightings(prevSightings, nowMs, ttlMs);

  // Track previous inpatient rooms so we know each patient's pre-OR room for bounce-back protection
  const prevInpatientRoomByKey = new Map<string, string>();
  for (const rawPrev of prevRows || []) {
    const rec = parseRawRowForOrDetection(rawPrev);
    if (!rec) continue;
    const normName = normalizeNameForOrKey(rec.name);
    const pKey = rec.cleanMrn ? `mrn:${rec.cleanMrn}` : `name:${normName}`;
    if (!pKey || pKey === 'name:') continue;
    if (!isTrackedProcedureUnitBed(rec.bed) && !isCompanionBed(rec.bed)) {
      prevInpatientRoomByKey.set(pKey, rec.bed);
    }
  }

  // Seed OR / Recovery / Cath Lab / Endoscopy sightings from previous snapshot first so any transition
  // that occurred between syncs is still caught cleanly.
  for (const rawPrev of prevRows || []) {
    const rec = parseRawRowForOrDetection(rawPrev);
    if (!rec || !isTrackedProcedureUnitBed(rec.bed)) continue;
    const normName = normalizeNameForOrKey(rec.name);
    const pKey = rec.cleanMrn ? `mrn:${rec.cleanMrn}` : `name:${normName}`;
    if (!pKey || pKey === 'name:') continue;
    if (!sightings[pKey]) {
      const unit = classifyProcedureUnit(rec.bed) || 'OR';
      sightings[pKey] = {
        name: rec.name,
        mrn: rec.cleanMrn || rec.mrn,
        orRoom: rec.bed,
        procedureUnit: unit !== 'OR' ? unit : undefined,
        seenAt: nowMs,
        firstSeenAt: nowMs,
        confirmCount: 1,
        fromInpatientRoom: prevInpatientRoomByKey.get(pKey),
        missingPolls: 0,
        simultaneousInpatient: prevInpatientRoomByKey.has(pKey),
        physician: rec.physician,
        contractor: rec.contractor,
      };
    }
  }
  const currentOrKeys = new Set<string>();
  const currentOrNormNames = new Set<string>();
  const currentInpatientByKey = new Map<string, ParsedRawRow>();

  // First pass: collect current inpatient beds so we know if a procedure row is simultaneous
  for (const rawRow of rows || []) {
    const rec = parseRawRowForOrDetection(rawRow);
    if (!rec) continue;
    if (isTrackedProcedureUnitBed(rec.bed) || isCompanionBed(rec.bed)) continue;
    const normName = normalizeNameForOrKey(rec.name);
    const pKey = rec.cleanMrn ? `mrn:${rec.cleanMrn}` : `name:${normName}`;
    if (!pKey || pKey === 'name:') continue;
    currentInpatientByKey.set(pKey, rec);
  }

  for (const rawRow of rows || []) {
    const rec = parseRawRowForOrDetection(rawRow);
    if (!rec) continue;
    const normName = normalizeNameForOrKey(rec.name);
    const pKey = rec.cleanMrn ? `mrn:${rec.cleanMrn}` : `name:${normName}`;
    if (!pKey || pKey === 'name:') continue;

    if (isTrackedProcedureUnitBed(rec.bed)) {
      currentOrKeys.add(pKey);
      if (normName) currentOrNormNames.add(normName);
      const existing = sightings[pKey];
      const existingUnit = existing ? resolveProcedureUnit({ procedureUnit: existing.procedureUnit, fromRoom: existing.orRoom }) : null;
      const currUnit = classifyProcedureUnit(rec.bed) || 'OR';
      // Preserve original Cath Lab / Endoscopy / OR room name if patient progressed to Recovery/PACU
      const isRecoveryNow = currUnit === 'OR' && !isOperatingRoom(rec.bed);
      const preservePrimaryRoom =
        Boolean(existing) &&
        (existingUnit === 'CATH_LAB' || existingUnit === 'ENDOSCOPY' || isOperatingRoom(existing!.orRoom)) &&
        (isRecoveryNow || currUnit === existingUnit);
      const preservedOrRoom = preservePrimaryRoom ? existing!.orRoom : rec.bed;
      const resolvedUnit: ProcedureUnit = preservePrimaryRoom && existingUnit ? existingUnit : currUnit;
      const fromRoom =
        existing?.fromInpatientRoom ||
        prevInpatientRoomByKey.get(pKey) ||
        currentInpatientByKey.get(pKey)?.bed;
      sightings[pKey] = {
        name: rec.name,
        mrn: rec.cleanMrn || rec.mrn,
        orRoom: preservedOrRoom || rec.bed,
        procedureUnit: resolvedUnit !== 'OR' ? resolvedUnit : undefined,
        seenAt: nowMs,
        firstSeenAt: existing?.firstSeenAt ?? nowMs,
        confirmCount: (existing?.confirmCount ?? 0) + 1,
        fromInpatientRoom: fromRoom,
        missingPolls: 0,
        simultaneousInpatient: existing ? (existing.simultaneousInpatient && currentInpatientByKey.has(pKey)) : currentInpatientByKey.has(pKey),
        physician: rec.physician,
        contractor: rec.contractor,
      };
      continue;
    }
  }

  const transfers: OrTransferCandidate[] = [];
  const keysToRemove: string[] = [];

  for (const [sKey, sInfo] of Object.entries(sightings)) {
    const sNormName = normalizeNameForOrKey(sInfo.name);
    const sCleanMrn = cleanMrnDigits(sInfo.mrn);
    const stillInOr = currentOrKeys.has(sKey) || (sNormName && currentOrNormNames.has(sNormName));
    if (stillInOr) continue;

    let matched = currentInpatientByKey.get(sKey);
    if (!matched && sNormName) {
      for (const rec of currentInpatientByKey.values()) {
        if (sCleanMrn && rec.cleanMrn && sCleanMrn !== rec.cleanMrn) continue;
        if (normalizeNameForOrKey(rec.name) === sNormName) {
          matched = rec;
          break;
        }
      }
    }

    if (matched) {
      const nextMissing = (sInfo.missingPolls ?? 0) + 1;
      if (nextMissing < minMissingPolls) {
        sightings[sKey] = { ...sInfo, missingPolls: nextMissing };
        continue;
      }

      // Same-room bounce-back guard: if the patient never truly stayed in OR (only a brief
      // simultaneous/single-poll OR sighting < minSameRoomDwellMs) and is back in their exact
      // original room, suppress the noisy bounce-back instead of firing a false return alert.
      const prevOrigRoom = normalizeRoomForKey(sInfo.fromInpatientRoom);
      const destNormRoom = normalizeRoomForKey(matched.bed);
      const dwellMs = Math.max(0, nowMs - (sInfo.firstSeenAt ?? sInfo.seenAt));
      const isBriefSameRoomBounce =
        Boolean(prevOrigRoom && destNormRoom && prevOrigRoom === destNormRoom) &&
        minSameRoomDwellMs > 0 &&
        dwellMs < minSameRoomDwellMs &&
        (sInfo.confirmCount ?? 1) < 2;

      if (isBriefSameRoomBounce) {
        keysToRemove.push(sKey);
        continue;
      }

      const unit = resolveProcedureUnit({ procedureUnit: sInfo.procedureUnit, fromRoom: sInfo.orRoom });
      const candidate: OrTransferCandidate = {
        name: matched.name || sInfo.name,
        mrn: matched.cleanMrn || matched.mrn || sCleanMrn,
        fromRoom: sInfo.orRoom || (unit === 'CATH_LAB' ? 'Cath Lab' : unit === 'ENDOSCOPY' ? 'Endoscopy' : 'OR'),
        toRoom: matched.bed,
        roomType: classifyOrDestinationRoom(matched.bed),
        physician: matched.physician || sInfo.physician || '',
        contractor: matched.contractor || sInfo.contractor || '',
      };
      if (unit !== 'OR') {
        candidate.procedureUnit = unit;
      }
      transfers.push(candidate);
      keysToRemove.push(sKey);
    }
  }

  for (const k of keysToRemove) {
    delete sightings[k];
  }

  return { transfers, updatedSightings: sightings };
}

/**
 * Detects patients moving FROM an inpatient room/ICU INTO an Operating Room / Recovery bed.
 * Emits `direction: 'room_to_or'` candidates (only VIP-marked patients trigger WhatsApp alerts).
 */
export function detectRoomToOrTransfersFromRows(
  rows: any[],
  prevSightings: unknown,
  nowMs: number = Date.now(),
  ttlMs: number = ROLLING_OR_TRANSFER_DEDUP_TTL_MS,
  prevRows?: any[],
  options?: OrTransferDetectionOptions,
): OrTransferCandidate[] {
  const requireConfirmForSimultaneous = options?.requireConfirmForSimultaneous ?? true;
  const existingSightings = pruneOrSightings(prevSightings, nowMs, ttlMs);
  const prevOrKeys = new Set<string>(Object.keys(existingSightings));
  const prevOrNormNames = new Set<string>(
    Object.values(existingSightings).map((s) => normalizeNameForOrKey(s.name)).filter(Boolean),
  );
  const prevInpatientByKey = new Map<string, ParsedRawRow>();

  for (const rawPrev of prevRows || []) {
    const rec = parseRawRowForOrDetection(rawPrev);
    if (!rec) continue;
    const normName = normalizeNameForOrKey(rec.name);
    const pKey = rec.cleanMrn ? `mrn:${rec.cleanMrn}` : `name:${normName}`;
    if (!pKey || pKey === 'name:') continue;

    if (isTrackedProcedureUnitBed(rec.bed)) {
      prevOrKeys.add(pKey);
      if (normName) prevOrNormNames.add(normName);
      continue;
    }
    if (isCompanionBed(rec.bed)) continue;
    prevInpatientByKey.set(pKey, rec);
  }

  const currentInpatientKeys = new Set<string>();
  const currentInpatientNormNames = new Set<string>();
  for (const rawRow of rows || []) {
    const rec = parseRawRowForOrDetection(rawRow);
    if (!rec || isTrackedProcedureUnitBed(rec.bed) || isCompanionBed(rec.bed)) continue;
    const normName = normalizeNameForOrKey(rec.name);
    const pKey = rec.cleanMrn ? `mrn:${rec.cleanMrn}` : `name:${normName}`;
    if (pKey && pKey !== 'name:') currentInpatientKeys.add(pKey);
    if (normName) currentInpatientNormNames.add(normName);
  }

  const transfers: OrTransferCandidate[] = [];
  const seenKeys = new Set<string>();

  for (const rawRow of rows || []) {
    const rec = parseRawRowForOrDetection(rawRow);
    if (!rec || !isTrackedProcedureUnitBed(rec.bed)) continue;
    const normName = normalizeNameForOrKey(rec.name);
    const pKey = rec.cleanMrn ? `mrn:${rec.cleanMrn}` : `name:${normName}`;
    if (!pKey || pKey === 'name:' || seenKeys.has(pKey)) continue;

    const existingSighting = existingSightings[pKey];
    const hasSimultaneousInpatient =
      currentInpatientKeys.has(pKey) || Boolean(normName && currentInpatientNormNames.has(normName));

    // If patient was already seen in OR/Endoscopy/Cath Lab on a prior poll:
    // - Normally skip (already emitted on first sighting)
    // - Exception: if their first sighting was deferred because they still held an inpatient bed simultaneously
    //   (`confirmCount >= 1 && simultaneousInpatient`), confirm and emit now (downstream dedup locks prevent repeats).
    const wasDeferredSimultaneous = Boolean(
      existingSighting &&
      existingSighting.simultaneousInpatient &&
      (existingSighting.confirmCount ?? 1) >= 1,
    );

    if (!wasDeferredSimultaneous && (prevOrKeys.has(pKey) || (normName && prevOrNormNames.has(normName)))) {
      continue;
    }

    // Defer 1 poll when patient still has an active inpatient bed in the same snapshot
    // (prevents false alerts from temporary HMIS OR pre-assignments).
    if (requireConfirmForSimultaneous && hasSimultaneousInpatient && !wasDeferredSimultaneous) {
      continue;
    }

    let prevRec = prevInpatientByKey.get(pKey);
    if (!prevRec && normName) {
      for (const candidatePrev of prevInpatientByKey.values()) {
        if (rec.cleanMrn && candidatePrev.cleanMrn && rec.cleanMrn !== candidatePrev.cleanMrn) continue;
        if (normalizeNameForOrKey(candidatePrev.name) === normName) {
          prevRec = candidatePrev;
          break;
        }
      }
    }

    const fromRoom = prevRec?.bed || existingSighting?.fromInpatientRoom || '';
    if (fromRoom && !isTrackedProcedureUnitBed(fromRoom) && !isCompanionBed(fromRoom)) {
      seenKeys.add(pKey);
      transfers.push({
        name: rec.name || prevRec?.name || existingSighting?.name || '',
        mrn: rec.cleanMrn || rec.mrn || prevRec?.cleanMrn || prevRec?.mrn || existingSighting?.mrn || '',
        fromRoom,
        toRoom: rec.bed,
        direction: 'room_to_or',
        procedureUnit: classifyProcedureUnit(rec.bed) || 'OR',
        physician: rec.physician || prevRec?.physician || existingSighting?.physician || '',
        contractor: rec.contractor || prevRec?.contractor || existingSighting?.contractor || '',
      });
    }
  }

  return transfers;
}

export function normalizeOrTransferSource(raw?: unknown): OrTransferLogSource {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'cloudflare') return 'cloudflare';
  if (s === 'vercel') return 'vercel';
  return 'bridge';
}

/**
 * Pure read-merge helper for OR-to-Room transfer logs.
 * Merges newly processed transfers onto the latest persisted log array without
 * clobbering existing entries or duplicating by dual (MRN + normalized name) keys.
 */
export function mergeOrToRoomTransferLogs(
  existingLogs: OrTransferLogEntry[] | unknown,
  entries: Array<{
    name?: string | null;
    mrn?: string | null;
    fromRoom?: string | null;
    toRoom?: string | null;
    roomType: OrTransferRoomType;
    physician?: string | null;
    contractor?: string | null;
    status: 'sent' | 'paused' | 'dry_run';
  }>,
  source: OrTransferLogSource,
  cairoTime: string,
  maxItems: number = 200,
): OrTransferLogEntry[] {
  const next: OrTransferLogEntry[] = Array.isArray(existingLogs) ? [...existingLogs] : [];
  if (!entries || entries.length === 0) return next.slice(0, maxItems);

  for (const e of entries) {
    const name = String(e.name || '').trim();
    const toRoom = String(e.toRoom || '').trim();
    if (!name || !toRoom) continue;
    const keys = buildOrTransferDedupKeys({ name, mrn: e.mrn, fromRoom: e.fromRoom, toRoom });
    const alreadyLogged = next.some((existing) => {
      const exKeys = buildOrTransferDedupKeys({
        name: existing.name,
        mrn: existing.mrn,
        fromRoom: existing.fromRoom,
        toRoom: existing.toRoom,
      });
      return exKeys.some((ek) => keys.includes(ek));
    });
    if (alreadyLogged) continue;

    next.unshift({
      id: `or-tr-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name,
      mrn: String(e.mrn || '').trim(),
      fromRoom: String(e.fromRoom || 'OR').trim(),
      toRoom,
      roomType: e.roomType,
      physician: String(e.physician || '').trim(),
      contractor: String(e.contractor || '').trim(),
      transferTime: cairoTime,
      source,
      status: e.status,
    });
  }

  return next.slice(0, maxItems);
}

/**
 * Builds an ETag segment reflecting OR-to-Room transfer log and pause state so
 * GET /api/occupancy/data never returns 304 Not Modified after monitor updates.
 */
export function buildOrTransferEtagPart(
  paused: boolean,
  transfers: Array<{ id?: string; transferTime?: string }> | unknown,
): string {
  const list = Array.isArray(transfers) ? transfers : [];
  const latestId = list[0]?.id || list[0]?.transferTime || 'none';
  return `${paused ? 1 : 0}:${list.length}:${latestId}`;
}

/**
 * Processes a batch of OR -> Ordinary Room / ICU transfer candidates with atomic
 * dual-key rolling-24h deduplication, UI pause toggle, and independent enable/dry-run controls.
 */
export async function notifyOrToRoomTransfers(
  params: NotifyOrTransfersParams,
): Promise<NotifyOrTransfersResult> {
  const notifiedSet = new Set<string>(Array.isArray(params.notifiedKeys) ? params.notifiedKeys : []);
  const orderedKeys: string[] = Array.isArray(params.notifiedKeys) ? [...params.notifiedKeys] : [];
  const addKeys = (keys: string[]) => {
    for (const k of keys) {
      if (k && !notifiedSet.has(k)) {
        notifiedSet.add(k);
        orderedKeys.push(k);
      }
    }
  };

  const enabled = params.enabled ?? isOrTransferWhatsappEnabled();
  const paused = Boolean(params.paused);
  const isDryRun = params.dryRun ?? isOrTransferWhatsappDryRun();
  const targetGroups = params.targetGroups ?? getOrTransferTargetGroups();
  const vipTargetGroups = params.vipTargetGroups ?? getVipOrTransferTargetGroups();
  const roomToIcuTargetGroups = params.roomToIcuTargetGroups ?? getRoomToIcuTargetGroups();
  const vipRoomToIcuTargetGroups = params.vipRoomToIcuTargetGroups ?? getVipRoomToIcuTargetGroups();

  let sentCount = 0;
  let suppressedCount = 0;
  const processedTransfers: NotifyOrTransfersResult['processedTransfers'] = [];

  const dispatchMessage = async (message: string, groups: string[]): Promise<boolean> => {
    if (groups.length === 0) return false;
    if (params.sendFn) {
      await params.sendFn(message, groups);
      return true;
    }
    const results = await greenApiSenderService.broadcastTextMessage(message, groups);
    const anySuccess = results.some((r) => r.success);
    if (!anySuccess) {
      console.error('[OR Transfer WhatsApp] All group sends failed:', results);
    }
    return anySuccess;
  };

  for (const t of params.transfers || []) {
    if (!t) continue;
    const name = String(t.name || '').trim();
    const toRoom = String(t.toRoom || '').trim();
    if (!name || !toRoom) continue;

    const direction: OrTransferDirection =
      t.direction === 'room_to_or'
        ? 'room_to_or'
        : t.direction === 'room_to_icu'
          ? 'room_to_icu'
          : 'or_to_room';
    const isVip = Boolean(params.isVipFn && params.isVipFn(name));

    if (direction === 'room_to_icu') {
      const fromRoom = String(t.fromRoom || '').trim();
      const icuUnit = classifyIcuEscalationUnit(toRoom);
      if (!icuUnit) continue;
      if (!isEligibleRoomToIcuSource(fromRoom, icuUnit)) continue;

      const keys = buildOrTransferDedupKeys({ ...t, direction: 'room_to_icu' });
      if (keys.length === 0 || keys.some((k) => notifiedSet.has(k))) continue;

      if (!enabled || paused) {
        const reason = paused ? 'UI pause toggle' : 'OR_TRANSFER_WHATSAPP_ENABLED';
        console.log(`[Room->ICU WhatsApp] Paused/disabled (${reason}); suppressing alert for ${name} (${fromRoom} -> ${toRoom})`);
        addKeys(keys);
        suppressedCount++;
        processedTransfers.push({ ...t, roomType: 'ICU', status: 'paused' });
        continue;
      }

      const message = isVip
        ? formatVipRoomToIcuMessage({
            patientName: name,
            mrn: t.mrn,
            fromRoom,
            toRoom,
            icuUnit,
            physician: t.physician,
            contractor: t.contractor,
            cairoTime: params.cairoTime,
          })
        : formatRoomToIcuMessage({
            patientName: name,
            mrn: t.mrn,
            fromRoom,
            toRoom,
            icuUnit,
            physician: t.physician,
            contractor: t.contractor,
            cairoTime: params.cairoTime,
          });

      const recipients = isVip ? vipRoomToIcuTargetGroups : roomToIcuTargetGroups;

      if (isDryRun) {
        console.log(`[Room->ICU WhatsApp][DRY-RUN] Would send:\n${message}`);
        addKeys(keys);
        sentCount++;
        processedTransfers.push({ ...t, roomType: 'ICU', status: 'dry_run' });
        continue;
      }

      if (recipients.length === 0) {
        console.warn(`[Room->ICU WhatsApp] No target group IDs configured; skipping send for ${name}.`);
        continue;
      }

      let claimed = false;
      if (params.claimKeyFn) {
        try {
          claimed = await params.claimKeyFn(keys);
        } catch (claimErr: any) {
          console.warn(`[Room->ICU WhatsApp] Claim check warning for ${name}:`, claimErr?.message || claimErr);
          continue;
        }
        if (!claimed) {
          addKeys(keys);
          continue;
        }
      }

      try {
        const ok = await dispatchMessage(message, recipients);
        if (!ok) {
          if (claimed && params.releaseKeyFn) {
            try { await params.releaseKeyFn(keys); } catch (_) {}
          }
          continue;
        }
        addKeys(keys);
        sentCount++;
        processedTransfers.push({ ...t, roomType: 'ICU', status: 'sent' });
        await sleep(300);
      } catch (err: any) {
        console.error(`[Room->ICU WhatsApp] Non-fatal error sending alert for ${name}:`, err?.message || err);
        if (claimed && params.releaseKeyFn) {
          try { await params.releaseKeyFn(keys); } catch (_) {}
        }
      }
      continue;
    }

    if (direction === 'room_to_or') {
      // Room -> OR / Endoscopy / Cath Lab alerts are VIP-only (sent to Deputy + Elite Buzz Group)
      if (!isVip) continue;
      if (!isTrackedProcedureUnitBed(toRoom)) continue;
      const fromRoom = String(t.fromRoom || '').trim();
      if (!fromRoom || isCompanionBed(fromRoom) || isTrackedProcedureUnitBed(fromRoom)) continue;
      const procedureUnit = resolveProcedureUnit({ procedureUnit: t.procedureUnit, fromRoom: toRoom });

      const keys = buildOrTransferDedupKeys({ ...t, direction: 'room_to_or', procedureUnit });
      if (keys.length === 0 || keys.some((k) => notifiedSet.has(k))) continue;

      if (!enabled || paused) {
        const reason = paused ? 'UI pause toggle' : 'OR_TRANSFER_WHATSAPP_ENABLED';
        console.log(`[VIP OR Transfer WhatsApp] Paused/disabled (${reason}); suppressing VIP Room->${procedureUnit} alert for ${name} -> ${toRoom}`);
        addKeys(keys);
        suppressedCount++;
        continue;
      }

      const vipMessage = formatVipToOrMessage({
        patientName: name,
        mrn: t.mrn,
        fromRoom,
        toRoom,
        procedureUnit,
        physician: t.physician,
        contractor: t.contractor,
        cairoTime: params.cairoTime,
      });

      if (isDryRun) {
        console.log(`[VIP OR Transfer WhatsApp][DRY-RUN] Would send:\n${vipMessage}`);
        addKeys(keys);
        sentCount++;
        continue;
      }

      if (vipTargetGroups.length === 0) {
        console.warn(`[VIP OR Transfer WhatsApp] No VIP target group IDs configured; skipping Room->OR send for ${name}.`);
        continue;
      }

      let claimed = false;
      if (params.claimKeyFn) {
        try {
          claimed = await params.claimKeyFn(keys);
        } catch (claimErr: any) {
          console.warn(`[VIP OR Transfer WhatsApp] Claim check warning for ${name}:`, claimErr?.message || claimErr);
          continue;
        }
        if (!claimed) {
          addKeys(keys);
          continue;
        }
      }

      try {
        const ok = await dispatchMessage(vipMessage, vipTargetGroups);
        if (!ok) {
          if (claimed && params.releaseKeyFn) {
            try { await params.releaseKeyFn(keys); } catch (_) {}
          }
          continue;
        }
        addKeys(keys);
        sentCount++;
        await sleep(300);
      } catch (err: any) {
        console.error(`[VIP OR Transfer WhatsApp] Non-fatal error sending VIP Room->OR alert for ${name}:`, err?.message || err);
        if (claimed && params.releaseKeyFn) {
          try { await params.releaseKeyFn(keys); } catch (_) {}
        }
      }
      continue;
    }

    // Standard direction: or_to_room (covers OR, Cath Lab, and Endoscopy -> Room/ICU)
    if (isCompanionBed(toRoom)) continue;
    if (isTrackedProcedureUnitBed(toRoom)) continue;

    const unit = resolveProcedureUnit(t);
    const keys = buildOrTransferDedupKeys({ ...t, direction: 'or_to_room', procedureUnit: unit });
    if (keys.length === 0 || keys.some((k) => notifiedSet.has(k))) continue;

    const roomType: OrTransferRoomType =
      t.roomType === 'ICU' || t.roomType === 'Ordinary Room'
        ? t.roomType
        : classifyOrDestinationRoom(toRoom);

    if (!enabled || paused) {
      const reason = paused ? 'UI pause toggle' : 'OR_TRANSFER_WHATSAPP_ENABLED';
      console.log(`[OR Transfer WhatsApp] Paused/disabled (${reason}); suppressing alert for ${name} -> ${toRoom}`);
      addKeys(keys);
      suppressedCount++;
      processedTransfers.push({ ...t, roomType, status: 'paused' });
      continue;
    }

    const message = formatOrTransferMessage({
      patientName: name,
      mrn: t.mrn,
      fromRoom: t.fromRoom,
      toRoom,
      roomType,
      procedureUnit: unit,
      physician: t.physician,
      contractor: t.contractor,
      cairoTime: params.cairoTime,
    });

    const vipMessage = isVip
      ? formatVipOrToRoomMessage({
          patientName: name,
          mrn: t.mrn,
          fromRoom: t.fromRoom,
          toRoom,
          roomType,
          procedureUnit: unit,
          physician: t.physician,
          contractor: t.contractor,
          cairoTime: params.cairoTime,
        })
      : null;

    if (isDryRun) {
      console.log(`[OR Transfer WhatsApp][DRY-RUN] Would send:\n${message}`);
      if (vipMessage) {
        console.log(`[VIP OR Transfer WhatsApp][DRY-RUN] Would send:\n${vipMessage}`);
      }
      addKeys(keys);
      sentCount++;
      processedTransfers.push({ ...t, roomType, status: 'dry_run' });
      continue;
    }

    const hasStandardTargets = targetGroups.length > 0;
    const hasVipTargets = Boolean(vipMessage && vipTargetGroups.length > 0);
    if (!hasStandardTargets && !hasVipTargets) {
      console.warn(`[OR Transfer WhatsApp] No target group IDs configured; skipping send for ${name}.`);
      continue;
    }

    let claimed = false;
    if (params.claimKeyFn) {
      try {
        claimed = await params.claimKeyFn(keys);
      } catch (claimErr: any) {
        console.warn(`[OR Transfer WhatsApp] Claim check warning for ${name}:`, claimErr?.message || claimErr);
        continue;
      }
      if (!claimed) {
        addKeys(keys);
        continue;
      }
    }

    try {
      let anySent = false;
      if (hasStandardTargets) {
        const stdOk = await dispatchMessage(message, targetGroups);
        if (stdOk) anySent = true;
      }
      if (hasVipTargets && vipMessage) {
        if (hasStandardTargets) await sleep(250);
        const vipOk = await dispatchMessage(vipMessage, vipTargetGroups);
        if (vipOk) anySent = true;
      }
      if (!anySent) {
        if (claimed && params.releaseKeyFn) {
          try { await params.releaseKeyFn(keys); } catch (_) {}
        }
        continue;
      }
      addKeys(keys);
      sentCount++;
      processedTransfers.push({ ...t, roomType, status: 'sent' });
      await sleep(300);
    } catch (err: any) {
      console.error(`[OR Transfer WhatsApp] Non-fatal error sending alert for ${name}:`, err?.message || err);
      if (claimed && params.releaseKeyFn) {
        try { await params.releaseKeyFn(keys); } catch (_) {}
      }
    }
  }

  return {
    notifiedKeys: orderedKeys,
    sentCount,
    suppressedCount,
    processedTransfers,
  };
}
