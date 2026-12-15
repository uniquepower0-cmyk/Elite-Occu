import { isNameMatchFast } from './cpuOptimizationHelpers.js';
import { addIsoDays } from './procedureRollover.js';

export type DamaType = 'Financial' | 'Personal';

export interface DamaCaseRecord {
  idMessage: string;
  cairoDate: string; // YYYY-MM-DD in Africa/Cairo
  dateTimeDisplay: string; // e.g. 07/12/2026 07:42 PM
  timestampSec: number;
  patientName: string;
  mrn: string;
  rawBarcode: string;
  location: string;
  damaType: DamaType;
  physician: string;
  requestedBy: string;
  phone: string;
}

export interface DamaStateNode {
  damaDate: string;
  items: DamaCaseRecord[];
  notifiedMessageIds: string[];
  paused?: boolean;
  updatedAt: string;
}

export interface GreenApiEnvelope {
  chatId: string;
  idMessage: string;
  timestampSec: number;
  textMessage: string;
  isDeleted: boolean;
  typeWebhook?: string;
}

export const DEFAULT_DAMA_SOURCE_GROUP_ID = '120363274775960804@g.us';

export function getConfiguredDamaSourceGroupId(
  env: Record<string, string | undefined> = process.env,
): string {
  return String(env.GREEN_API_DAMA_SOURCE_GROUP_ID || DEFAULT_DAMA_SOURCE_GROUP_ID).trim();
}

/**
 * Resolves target WhatsApp group IDs for DAMA alerts.
 * Uses GREEN_API_DAMA_TARGET_GROUP_IDS -> GREEN_API_ELITE_BUZZ_GROUP_ID and strictly excludes
 * the DAMA source group ID to prevent echo loops.
 */
export function getDamaTargetGroups(
  env: Record<string, string | undefined> = process.env,
): string[] {
  const sourceId = getConfiguredDamaSourceGroupId(env).toLowerCase();
  const override = String(env.GREEN_API_DAMA_TARGET_GROUP_IDS || '').trim();
  const raw = override || String(env.GREEN_API_ELITE_BUZZ_GROUP_ID || '').trim();
  if (!raw) return [];
  return raw
    .split(',')
    .map((g) => g.trim())
    .filter((g) => Boolean(g) && g.toLowerCase() !== sourceId);
}

/**
 * Extracts a normalized message envelope from EITHER:
 * - Green API `incomingMessageReceived` webhook payload (`senderData.chatId`, `messageData.textMessageData.textMessage`)
 * - Green API `getChatHistory` message object (`chatId`, `textMessage`)
 */
export function extractGreenApiMessageEnvelope(payload: any): GreenApiEnvelope | null {
  if (!payload || typeof payload !== 'object') return null;

  // 1. Webhook shape
  if (payload.senderData || payload.messageData || payload.typeWebhook) {
    const typeWebhook = String(payload.typeWebhook || '').trim();
    if (typeWebhook && typeWebhook !== 'incomingMessageReceived' && typeWebhook !== 'outgoingMessageReceived') {
      return null;
    }
    const chatId = String(payload.senderData?.chatId || payload.chatId || '').trim();
    const idMessage = String(payload.idMessage || '').trim();
    const timestampSec = Number(payload.timestamp || 0) || Math.floor(Date.now() / 1000);
    const msgData = payload.messageData || {};
    const textMessage = String(
      msgData.textMessageData?.textMessage ||
        msgData.extendedTextMessageData?.text ||
        msgData.quotedMessage?.textMessage ||
        payload.textMessage ||
        '',
    ).trim();
    const isDeleted = Boolean(payload.isDeleted || payload.deletedMessageId);
    if (!chatId) return null;
    return { chatId, idMessage, timestampSec, textMessage, isDeleted, typeWebhook };
  }

  // 2. getChatHistory shape
  const chatId = String(payload.chatId || '').trim();
  if (!chatId) return null;
  const idMessage = String(payload.idMessage || '').trim();
  const timestampSec = Number(payload.timestamp || 0) || Math.floor(Date.now() / 1000);
  const textMessage = String(
    payload.textMessage || payload.extendedTextMessage?.text || '',
  ).trim();
  const isDeleted = Boolean(payload.isDeleted || payload.deletedMessageId);
  return { chatId, idMessage, timestampSec, textMessage, isDeleted };
}

function normalizeMrnDigits(raw: unknown): string {
  const digits = String(raw || '').replace(/\D+/g, '').replace(/^0+/, '');
  if (!digits || digits === '65765') return '';
  return digits;
}

function extractField(text: string, labels: string[]): string {
  for (const label of labels) {
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`^\\s*${escaped}\\s*[:\\-–—]\\s*(.+)$`, 'im');
    const m = text.match(re);
    if (m && m[1]) {
      return m[1].trim();
    }
  }
  return '';
}

function formatCairoDateTimeFromEpoch(timestampSec: number): { cairoDate: string; display: string } {
  const dt = new Date((timestampSec > 1e12 ? timestampSec : timestampSec * 1000));
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).formatToParts(dt);
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  const cairoDate = `${map.year}-${map.month}-${map.day}`;
  const period = String(map.dayPeriod || '').toUpperCase();
  const display = `${map.day}/${map.month}/${map.year} ${map.hour}:${map.minute} ${period}`.trim();
  return { cairoDate, display };
}

/**
 * Parses `Date: 12/7/2026, 7:42:03 PM` (US MM/DD/YYYY from HMIS) or falls back to epoch timestamp in Cairo TZ.
 */
export function parseDamaDateTime(
  rawDateStr: string,
  fallbackTimestampSec: number,
): { cairoDate: string; display: string } {
  const s = String(rawDateStr || '').trim();
  // Match M/D/YYYY, H:MM(:SS)? AM/PM
  const m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:[,\s]+(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?)?/i);
  if (m) {
    const month = Number(m[1]);
    const day = Number(m[2]);
    const year = Number(m[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31 && year >= 2020) {
      const mm = String(month).padStart(2, '0');
      const dd = String(day).padStart(2, '0');
      const cairoDate = `${year}-${mm}-${dd}`;
      if (m[4] && m[5]) {
        let hour = Number(m[4]);
        const min = m[5].padStart(2, '0');
        let period = (m[6] || '').toUpperCase();
        if (!period) {
          period = hour >= 12 ? 'PM' : 'AM';
          if (hour === 0) hour = 12;
          else if (hour > 12) hour -= 12;
        }
        const hh = String(hour).padStart(2, '0');
        return { cairoDate, display: `${dd}/${mm}/${year} ${hh}:${min} ${period}` };
      }
      return { cairoDate, display: `${dd}/${mm}/${year}` };
    }
  }
  return formatCairoDateTimeFromEpoch(fallbackTimestampSec);
}

function classifyDamaType(groupRaw: string, fullText: string): DamaType {
  const combined = `${groupRaw} ${fullText}`.toLowerCase();
  if (combined.includes('financial') || combined.includes('مالي') || combined.includes('مالية')) {
    return 'Financial';
  }
  if (combined.includes('personal') || combined.includes('شخصي') || combined.includes('شخصية')) {
    return 'Personal';
  }
  return 'Personal';
}

function formatLocationLabel(locationRaw: string, subLocationRaw: string, bedRaw: string): string {
  const cleanLoc = locationRaw
    .replace(/\s*-\s*Elite\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  const sub = subLocationRaw.replace(/\s+/g, ' ').trim();
  const bed = bedRaw.replace(/\s+/g, ' ').trim();

  const parts: string[] = [];
  if (sub) parts.push(sub);
  if (bed && !parts.some((p) => p.toLowerCase() === bed.toLowerCase())) {
    parts.push(bed);
  }
  if (parts.length > 0 && cleanLoc) {
    return `${parts.join(' - ')} (${cleanLoc})`;
  }
  if (parts.length > 0) return parts.join(' - ');
  return cleanLoc || '—';
}

function cleanPhysicianLabel(raw: string): string {
  const s = String(raw || '')
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .replace(/\s*\[[^\]]*\]\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return s;
}

/**
 * Parses a Green API DAMA message (webhook or getChatHistory format) into a structured DamaCaseRecord.
 * Returns null if the message is not from the DAMA source group, is deleted, or is not a Category: Dama request.
 */
export function parseDamaWhatsAppMessage(
  rawPayload: any,
  expectedSourceGroupId: string = getConfiguredDamaSourceGroupId(),
): DamaCaseRecord | null {
  const env = extractGreenApiMessageEnvelope(rawPayload);
  if (!env || env.isDeleted || !env.textMessage) return null;

  if (expectedSourceGroupId && env.chatId.toLowerCase() !== expectedSourceGroupId.trim().toLowerCase()) {
    return null;
  }

  const text = env.textMessage;
  const category = extractField(text, ['Category']);
  if (!category || !/\bdama\b/i.test(category)) {
    return null;
  }

  const patientName = extractField(text, ['Patient Name', 'Patient']);
  const rawBarcode = extractField(text, ['Patient Barcode', 'MRN', 'Barcode']);
  const mrn = normalizeMrnDigits(rawBarcode);
  if (!patientName && !mrn) return null;

  const groupRaw = extractField(text, ['Group']);
  const dateRaw = extractField(text, ['Date']);
  const locationRaw = extractField(text, ['Location']);
  const subLocationRaw = extractField(text, ['Sub.Location', 'Sub Location', 'SubLocation']);
  const bedRaw = extractField(text, ['Bed', 'Room']);
  const physicianRaw = extractField(text, ['Physician', 'Admitting Phys', 'Doctor']);
  const requestedBy = extractField(text, ['By', 'Requested By']);
  const phone = extractField(text, ['Phone', 'Mobile']);

  const { cairoDate, display } = parseDamaDateTime(dateRaw, env.timestampSec);
  const damaType = classifyDamaType(groupRaw, text);
  const location = formatLocationLabel(locationRaw, subLocationRaw, bedRaw);
  const physician = cleanPhysicianLabel(physicianRaw);

  const stableId =
    env.idMessage ||
    `dama:${cairoDate}:${mrn || patientName.toLowerCase().replace(/\s+/g, '_')}:${env.timestampSec}`;

  return {
    idMessage: stableId,
    cairoDate,
    dateTimeDisplay: display,
    timestampSec: env.timestampSec,
    patientName: patientName || `MRN ${mrn}`,
    mrn,
    rawBarcode,
    location,
    damaType,
    physician,
    requestedBy,
    phone,
  };
}

/**
 * Formats Template A (Executive Structured Card matching VIP alerts) for WhatsApp broadcast.
 */
export function formatDamaWhatsAppAlert(record: DamaCaseRecord): string {
  const typeBadge = record.damaType === 'Financial' ? 'Financial 💰' : 'Personal 👤';
  const physicianLine = record.physician
    ? `• *Physician:* ${/^dr\.?\s/i.test(record.physician) ? record.physician : `Dr. ${record.physician}`}`
    : null;

  return [
    `⚠️ *DAMA Case Alert — ${record.damaType}*`,
    '━━━━━━━━━━━━━━━━━━━━',
    `• *Patient:* ${record.patientName}`,
    `• *MRN:* ${record.mrn || '—'}`,
    `• *Location:* ${record.location || '—'}`,
    `• *DAMA Type:* ${typeBadge}`,
    `• *Date & Time:* ${record.dateTimeDisplay}`,
    ...(physicianLine ? [physicianLine] : []),
    '━━━━━━━━━━━━━━━━━━━━',
    '_Elite Hospital Occupancy Manager_',
  ].join('\n');
}

/**
 * Formats the Refined DAMA Excel SVG header title:
 * e.g. `DAMA Cases as of Monday, 07/12/2026`
 */
export function formatDamaExcelHeaderTitle(cairoDateStr: string): string {
  const m = String(cairoDateStr || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return `DAMA Cases as of ${cairoDateStr || 'Today'}`;
  const [, y, mo, d] = m;
  const dt = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)));
  const weekday = new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    timeZone: 'UTC',
  }).format(dt);
  return `DAMA Cases as of ${weekday}, ${d}/${mo}/${y}`;
}

/**
 * Evaluates whether `state/dama_cases` should purge for the 11:59 PM Cairo daily cycle.
 */
export function evaluateDamaDailyPurge(
  currentDamaDate: string | undefined | null,
  cairoNow: { dateStr: string; hours: number; minutes: number },
): { shouldPurge: boolean; targetDate: string } {
  const targetDate =
    cairoNow.hours === 23 && cairoNow.minutes >= 59
      ? addIsoDays(cairoNow.dateStr, 1)
      : cairoNow.dateStr;
  const existing = String(currentDamaDate || '').trim();
  if (!existing) {
    return { shouldPurge: false, targetDate };
  }
  return {
    shouldPurge: existing < targetDate,
    targetDate,
  };
}

/**
 * Matches a discharged patient against today's detected DAMA cases.
 * Strict MRN-first matching: conflicting real MRNs NEVER collide by name.
 */
export function matchDamaForPatient(
  patient: { mrn?: unknown; id?: unknown; name?: unknown } | null | undefined,
  damaCases: DamaCaseRecord[],
): DamaCaseRecord | null {
  if (!patient || !Array.isArray(damaCases) || damaCases.length === 0) return null;

  const pMrn = normalizeMrnDigits(patient.mrn ?? patient.id);
  const pName = String(patient.name || '').trim();

  if (pMrn) {
    const byMrn = damaCases.find((d) => d.mrn && d.mrn === pMrn);
    if (byMrn) return byMrn;
  }

  if (!pName) return null;
  for (const d of damaCases) {
    // Hard-block conflicting real MRNs
    if (pMrn && d.mrn && pMrn !== d.mrn) continue;
    if (d.patientName && isNameMatchFast(pName, d.patientName)) {
      return d;
    }
  }
  return null;
}

/**
 * Formats the DAMA cell label for discharged Excel sheets & sub-sheets.
 */
export function formatDamaCellLabel(damaType?: DamaType | string | null): string {
  if (damaType === 'Financial') return 'DAMA - Financial';
  if (damaType === 'Personal') return 'DAMA - Personal';
  return '—';
}
