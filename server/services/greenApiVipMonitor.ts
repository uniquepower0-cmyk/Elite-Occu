import { normalizeArabicText } from './telegramNlu.js';

export const DEFAULT_VIP_GROUP_ID = '120363024373522952@g.us';

export interface AutoAddedVipEntry {
  name: string;
  room?: string;
  addedAt: string;
  sourceMessageId?: string;
  sourceSnippet?: string;
}

export interface AutoVipState {
  dayKey: string; // Africa/Cairo YYYY-MM-DD for 11:59 PM rollover of autoAddedToday
  autoAddedToday: AutoAddedVipEntry[];
  dismissedNames: string[]; // Normalized names manually uncategorized — never auto-added again
  processedMessageIds: string[]; // Rolling dedupe ring (last 300 message IDs)
  lastMessageTimestamp: string | null;
  lastMessageId: string | null;
}

export function createEmptyAutoVipState(dayKey: string): AutoVipState {
  return {
    dayKey,
    autoAddedToday: [],
    dismissedNames: [],
    processedMessageIds: [],
    lastMessageTimestamp: null,
    lastMessageId: null,
  };
}

export function getConfiguredVipGroupId(
  env: Record<string, string | undefined> = process.env
): string {
  return (env.GREEN_API_VIP_GROUP_ID || DEFAULT_VIP_GROUP_ID).trim();
}

export function extractGreenApiMessageText(payload: any): string {
  const md = payload?.messageData;
  if (!md) return '';
  if (typeof md?.textMessageData?.textMessage === 'string') {
    return md.textMessageData.textMessage;
  }
  if (typeof md?.extendedTextMessageData?.text === 'string') {
    return md.extendedTextMessageData.text;
  }
  if (typeof md?.quotedMessage?.textMessage === 'string') {
    return md.quotedMessage.textMessage;
  }
  if (typeof md?.imageMessageData?.caption === 'string') {
    return md.imageMessageData.caption;
  }
  if (typeof md?.documentMessageData?.caption === 'string') {
    return md.documentMessageData.caption;
  }
  return '';
}

const TITLE_WORDS = new Set([
  'د',
  'دكتور',
  'ا',
  'أ',
  'استاذ',
  'الاستاذ',
  'مهندس',
  'م',
  'لواء',
  'عميد',
  'عقيد',
  'مستشار',
  'سيده',
  'السيده',
  'السيد',
  'مدام',
  'حاج',
  'الحاج',
  'حاجة',
  'الحاجه',
  'مريض',
  'المريض',
  'مريضه',
  'المريضه',
  'حاله',
  'الحاله',
  'dr',
  'mr',
  'mrs',
  'ms',
  'prof',
  'eng',
  'vip',
]);

export function tokenizeNormalizedName(name: string): string[] {
  return normalizeArabicText(name)
    .toLowerCase()
    .replace(/[^\u0600-\u06FFa-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !TITLE_WORDS.has(w));
}

/**
 * Checks whether a patient's name appears inside a WhatsApp message using
 * Arabic-normalized sequential word matching (at least first + second name match).
 */
export function doesMessageMentionPatient(messageText: string, patientName: string): boolean {
  const pWords = tokenizeNormalizedName(patientName);
  if (pWords.length < 2) return false;
  const mWords = tokenizeNormalizedName(messageText);
  if (mWords.length < 2) return false;

  // Find first name token in message, then verify at least 2 sequential tokens (or 3 if 3+ words) match within a tight window
  for (let i = 0; i < mWords.length; i++) {
    if (mWords[i] !== pWords[0]) continue;
    let matched = 1;
    let lastPos = i;
    for (let j = 1; j < pWords.length; j++) {
      const target = pWords[j];
      let foundAt = -1;
      for (let k = lastPos + 1; k < Math.min(mWords.length, lastPos + 4); k++) {
        if (mWords[k] === target) {
          foundAt = k;
          break;
        }
      }
      if (foundAt !== -1) {
        matched++;
        lastPos = foundAt;
      }
    }
    const required = Math.min(2, pWords.length);
    if (matched >= required) {
      return true;
    }
  }
  return false;
}

export function isNameAlreadyInVipText(vipCasesText: string, patientName: string): boolean {
  const lines = String(vipCasesText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (const line of lines) {
    if (doesMessageMentionPatient(line, patientName) || doesMessageMentionPatient(patientName, line)) {
      return true;
    }
  }
  return false;
}

/**
 * Prepends new auto-detected VIP names at the TOP of vipCasesText (before manual cases),
 * avoiding duplicates.
 */
export function prependVipNamesToText(existingVipText: string, newNames: string[]): string {
  const uniqueNew: string[] = [];
  for (const raw of newNames) {
    const clean = raw.trim();
    if (!clean) continue;
    if (isNameAlreadyInVipText(existingVipText, clean)) continue;
    if (uniqueNew.some((u) => doesMessageMentionPatient(u, clean))) continue;
    uniqueNew.push(clean);
  }
  if (uniqueNew.length === 0) return existingVipText;
  const trimmedExisting = (existingVipText || '').trim();
  return trimmedExisting ? `${uniqueNew.join('\n')}\n${trimmedExisting}` : uniqueNew.join('\n');
}

/**
 * Removes a patient name from vipCasesText (line-level match) when manually uncategorized.
 */
export function removeVipNameFromText(existingVipText: string, nameToRemove: string): string {
  const lines = String(existingVipText || '').split(/\r?\n/);
  const kept = lines.filter((line) => {
    const trimmed = line.trim();
    if (!trimmed) return false;
    return !(
      doesMessageMentionPatient(trimmed, nameToRemove) ||
      doesMessageMentionPatient(nameToRemove, trimmed)
    );
  });
  return kept.join('\n');
}

/**
 * Rolls over the daily display list (`autoAddedToday`) when Cairo date advances (11:59 PM rollover),
 * while preserving `dismissedNames`, `processedMessageIds`, and `lastMessageTimestamp`.
 */
export function rolloverAutoVipStateIfNeeded(
  state: AutoVipState,
  currentCairoDateStr: string
): { state: AutoVipState; rolledOver: boolean } {
  if (!state.dayKey || state.dayKey !== currentCairoDateStr) {
    return {
      state: {
        ...state,
        dayKey: currentCairoDateStr,
        autoAddedToday: [],
      },
      rolledOver: true,
    };
  }
  return { state, rolledOver: false };
}

export interface ProcessVipWebhookResult {
  ignored: boolean;
  reason?: string;
  added: AutoAddedVipEntry[];
  nextVipCasesText: string;
  nextState: AutoVipState;
  stateChanged: boolean;
  vipTextChanged: boolean;
}

export function processGreenApiVipWebhook(params: {
  payload: any;
  vipGroupId: string;
  currentVipCasesText: string;
  currentState: AutoVipState;
  activePatients: Array<{ name: string; room?: string }>;
  currentCairoDateStr: string;
  headerTimestampIso?: string;
}): ProcessVipWebhookResult {
  const {
    payload,
    vipGroupId,
    currentVipCasesText,
    activePatients,
    currentCairoDateStr,
    headerTimestampIso,
  } = params;

  const { state: rolledState, rolledOver } = rolloverAutoVipStateIfNeeded(
    params.currentState,
    currentCairoDateStr
  );

  const chatId = String(payload?.senderData?.chatId || '').trim();
  const typeWebhook = String(payload?.typeWebhook || '').trim();
  if (
    !vipGroupId ||
    chatId !== vipGroupId ||
    (typeWebhook &&
      typeWebhook !== 'incomingMessageReceived' &&
      typeWebhook !== 'outgoingMessageReceived')
  ) {
    return {
      ignored: true,
      reason: 'non_vip_group_or_event',
      added: [],
      nextVipCasesText: currentVipCasesText,
      nextState: rolledState,
      stateChanged: rolledOver,
      vipTextChanged: false,
    };
  }

  const messageId = payload?.idMessage ? String(payload.idMessage).trim() : '';
  const tsRaw = payload?.timestamp;
  const messageTimestampIso =
    headerTimestampIso ||
    (typeof tsRaw === 'number' && Number.isFinite(tsRaw) && tsRaw > 0
      ? new Date(tsRaw > 1e12 ? tsRaw : tsRaw * 1000).toISOString()
      : new Date().toISOString());

  const nextState: AutoVipState = {
    ...rolledState,
    autoAddedToday: [...rolledState.autoAddedToday],
    dismissedNames: [...rolledState.dismissedNames],
    processedMessageIds: [...rolledState.processedMessageIds],
    lastMessageTimestamp: messageTimestampIso,
    lastMessageId: messageId || rolledState.lastMessageId,
  };

  if (messageId && nextState.processedMessageIds.includes(messageId)) {
    return {
      ignored: true,
      reason: 'duplicate_message_id',
      added: [],
      nextVipCasesText: currentVipCasesText,
      nextState,
      stateChanged: rolledOver,
      vipTextChanged: false,
    };
  }

  if (messageId) {
    nextState.processedMessageIds.push(messageId);
    if (nextState.processedMessageIds.length > 300) {
      nextState.processedMessageIds = nextState.processedMessageIds.slice(-300);
    }
  }

  const text = extractGreenApiMessageText(payload).trim();
  if (!text) {
    return {
      ignored: false,
      reason: 'empty_message_text',
      added: [],
      nextVipCasesText: currentVipCasesText,
      nextState,
      stateChanged: true,
      vipTextChanged: false,
    };
  }

  const added: AutoAddedVipEntry[] = [];
  const dismissedSet = new Set(nextState.dismissedNames.map((n) => normalizeArabicText(n).toLowerCase()));

  for (const pt of activePatients) {
    const pName = String(pt?.name || '').trim();
    if (!pName) continue;
    if (!doesMessageMentionPatient(text, pName)) continue;

    const normKey = normalizeArabicText(pName).toLowerCase();
    if (dismissedSet.has(normKey)) continue;
    if (isNameAlreadyInVipText(currentVipCasesText, pName)) continue;
    if (added.some((a) => doesMessageMentionPatient(a.name, pName))) continue;

    const entry: AutoAddedVipEntry = {
      name: pName,
      room: pt.room ? String(pt.room).trim() : undefined,
      addedAt: messageTimestampIso,
      sourceMessageId: messageId || undefined,
      sourceSnippet: text.slice(0, 120),
    };
    added.push(entry);
    nextState.autoAddedToday.unshift(entry);
  }

  const nextVipCasesText =
    added.length > 0
      ? prependVipNamesToText(
          currentVipCasesText,
          added.map((a) => a.name)
        )
      : currentVipCasesText;

  return {
    ignored: false,
    added,
    nextVipCasesText,
    nextState,
    stateChanged: true,
    vipTextChanged: nextVipCasesText !== currentVipCasesText,
  };
}

export function uncategorizeAutoVip(params: {
  name: string;
  currentVipCasesText: string;
  currentState: AutoVipState;
}): { nextVipCasesText: string; nextState: AutoVipState } {
  const cleanName = String(params.name || '').trim();
  const normKey = normalizeArabicText(cleanName).toLowerCase();

  const nextVipCasesText = removeVipNameFromText(params.currentVipCasesText, cleanName);
  const nextDismissed = Array.from(
    new Set([...(params.currentState.dismissedNames || []), normKey].filter(Boolean))
  );
  const nextToday = (params.currentState.autoAddedToday || []).filter(
    (entry) =>
      !(
        doesMessageMentionPatient(entry.name, cleanName) ||
        doesMessageMentionPatient(cleanName, entry.name)
      )
  );

  return {
    nextVipCasesText,
    nextState: {
      ...params.currentState,
      autoAddedToday: nextToday,
      dismissedNames: nextDismissed,
    },
  };
}
