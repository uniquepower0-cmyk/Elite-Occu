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
  // Non-PII diagnostics for live verification
  lastWebhookType?: string | null;
  lastMessageType?: string | null;
  lastExtractedTextLength?: number;
  lastActivePatientsCount?: number;
  lastOutcome?: string | null;
}

export function createEmptyAutoVipState(dayKey: string): AutoVipState {
  return {
    dayKey,
    autoAddedToday: [],
    dismissedNames: [],
    processedMessageIds: [],
    lastMessageTimestamp: null,
    lastMessageId: null,
    lastWebhookType: null,
    lastMessageType: null,
    lastExtractedTextLength: 0,
    lastActivePatientsCount: 0,
    lastOutcome: null,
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
  const candidates = [
    md?.textMessageData?.textMessage,
    md?.extendedTextMessageData?.text,
    md?.editedMessageData?.textMessage,
    md?.editedMessageData?.text,
    md?.quotedMessage?.textMessage,
    md?.quotedMessage?.extendedTextMessageData?.text,
    md?.imageMessageData?.caption,
    md?.videoMessageData?.caption,
    md?.documentMessageData?.caption,
    md?.fileMessageData?.caption,
    md?.buttonsResponseMessage?.selectedDisplayText,
    md?.templateButtonReplyMessage?.selectedDisplayText,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim().length > 0) {
      return c;
    }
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
    // Normalize common Egyptian Arabic & English compound spacing ("عبد الحليم" -> "عبدالحليم", "abdel halim" -> "abdelhalim")
    .replace(/(^|\s)عبد\s+ال/g, '$1عبدال')
    .replace(/(^|\s)ابو\s+ال/g, '$1ابوال')
    .replace(/\b(abd\s*el|abdel|abd\s*al|abdal)\s+([a-z]{3,})/g, 'abdel$2')
    .replace(/\b(abo|abu|abou)\s+(el|al)\s*([a-z]{2,})/g, 'abuel$3')
    .replace(/[^\u0600-\u06FFa-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !TITLE_WORDS.has(w));
}

const ARABIC_TO_LATIN_MAP: Record<string, string> = {
  ا: 'a',
  ع: 'a',
  ء: '',
  ئ: 'y',
  ؤ: 'w',
  ب: 'b',
  ت: 't',
  ط: 't',
  ث: 's',
  س: 's',
  ص: 's',
  ج: 'g',
  ح: 'h',
  ه: 'h',
  خ: 'kh',
  د: 'd',
  ض: 'd',
  ذ: 'z',
  ز: 'z',
  ظ: 'z',
  ر: 'r',
  ش: 'sh',
  غ: 'gh',
  ف: 'f',
  ق: 'k',
  ك: 'k',
  ل: 'l',
  م: 'm',
  ن: 'n',
  و: 'w',
  ي: 'y',
};

/**
 * Converts either an Arabic or English name token into a shared Egyptian phonetic consonant skeleton
 * so English messages ("Ahmed Salem", "Fakhry", "Amr Ibrahim") match Arabic hospital records.
 */
export function toEgyptianPhoneticKey(rawToken: string): string {
  let token = normalizeArabicText(rawToken).toLowerCase().trim();
  if (!token) return '';

  // Strip Arabic definite article prefix ("ال") when not part of a short root
  if (token.startsWith('ال') && token.length >= 4) {
    token = token.slice(2);
  }
  // Special case: "عمرو" silent trailing waw -> "amr"
  if (token === 'عمرو') {
    token = 'عمر';
  }

  let latin = '';
  if (/[\u0600-\u06FF]/.test(token)) {
    for (const ch of token) {
      latin += ARABIC_TO_LATIN_MAP[ch] ?? '';
    }
  } else {
    latin = token.replace(/[^a-z0-9]/g, '');
    // Strip English "el"/"al" definite prefix on long words ("elwafa" -> "wafa")
    if ((latin.startsWith('el') || latin.startsWith('al')) && latin.length >= 5) {
      latin = latin.slice(2);
    }
  }

  if (!latin) return '';

  // Normalize digraphs & Egyptian pronunciation equivalents before stripping vowels
  let norm = latin
    .replace(/ph/g, 'f')
    .replace(/sh|ch/g, 'S')
    .replace(/kh/g, 'X')
    .replace(/gh/g, 'G')
    .replace(/th/g, 's')
    .replace(/ck|q|c/g, 'k')
    .replace(/j/g, 'g')
    .replace(/v/g, 'f')
    .replace(/p/g, 'b')
    .replace(/h$/g, '') // trailing silent h ("Sarah"/"Sara", "ساره")
    .replace(/([a-zA-Z])\1+/g, '$1'); // collapse adjacent double letters BEFORE vowel stripping

  // Preserve leading vowel marker ("a") so "Ahmed" (ahmd) != "Hamad" (hmd)
  const startsWithVowel = /^[aeiou]/.test(norm);
  // Keep leading 'y'/'w' as consonants ("Youssef" -> ysf, "Wael" -> wl), strip internal vowels/glides
  const firstChar = norm[0];
  const rest = norm
    .slice(1)
    .replace(/[aeiouyw]/g, '');

  const skeleton = (startsWithVowel ? 'a' : firstChar) + rest;
  return skeleton;
}

/**
 * Checks whether a patient's name appears inside a WhatsApp message using:
 * 1. Exact Arabic/Latin normalized token matching (including "ال" prefix & compound names),
 * 2. Shared Arabic <-> English Egyptian phonetic skeleton matching ("Ahmed Salem" <-> "احمد سالم"),
 * 3. Room number (3+ digits) + at least 1 strong patient name token fallback.
 */
export function doesMessageMentionPatient(
  messageText: string,
  patientName: string,
  patientRoom?: string
): boolean {
  const pWords = tokenizeNormalizedName(patientName);
  const uniquePWords = Array.from(new Set(pWords));
  if (uniquePWords.length < 2) return false;
  const mWords = tokenizeNormalizedName(messageText);
  if (mWords.length === 0) return false;

  const mSet = new Set(mWords);
  const mPhoneticSet = new Set(
    mWords.map((w) => toEgyptianPhoneticKey(w)).filter((k) => k.length >= 2)
  );

  let totalTokenMatches = 0;
  for (const pw of uniquePWords) {
    const exactHit =
      mSet.has(pw) ||
      (pw.startsWith('ال') && pw.length >= 4 && mSet.has(pw.slice(2))) ||
      (!pw.startsWith('ال') && mSet.has(`ال${pw}`));
    if (exactHit) {
      totalTokenMatches++;
      continue;
    }
    const pKey = toEgyptianPhoneticKey(pw);
    if (pKey.length >= 2 && mPhoneticSet.has(pKey)) {
      totalTokenMatches++;
    }
  }

  if (totalTokenMatches >= 2) {
    return true;
  }

  // Fallback: if room number (e.g. "317", "401") + at least 1 name token match
  if (patientRoom && totalTokenMatches >= 1) {
    const roomDigits = normalizeArabicText(patientRoom).match(/\b\d{3}\b/)?.[0];
    if (roomDigits && normalizeArabicText(messageText).includes(roomDigits)) {
      return true;
    }
  }

  return false;
}

/**
 * Strips copied WhatsApp chat header prefixes like `[3:32 PM, 10/4/2026] Said Ibrahim Reception Elite: `
 * so sender names in pasted WhatsApp logs are never confused with patient names.
 */
function stripWhatsAppSenderPrefix(line: string): string {
  return String(line || '')
    .replace(/^\[[^\]]+\]\s*[^:\n]{1,70}:\s*/, '')
    .trim();
}

export function isNameAlreadyInVipText(vipCasesText: string, patientName: string): boolean {
  const lines = String(vipCasesText || '')
    .split(/\r?\n/)
    .map((l) => stripWhatsAppSenderPrefix(l))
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

  const messageType = payload?.messageData?.typeMessage
    ? String(payload.messageData.typeMessage)
    : null;

  const nextState: AutoVipState = {
    ...rolledState,
    autoAddedToday: [...rolledState.autoAddedToday],
    dismissedNames: [...rolledState.dismissedNames],
    processedMessageIds: [...rolledState.processedMessageIds],
    lastMessageTimestamp: messageTimestampIso,
    lastMessageId: messageId || rolledState.lastMessageId,
    lastWebhookType: typeWebhook || null,
    lastMessageType: messageType,
    lastActivePatientsCount: activePatients.length,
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
  nextState.lastExtractedTextLength = text.length;
  if (!text) {
    nextState.lastOutcome = 'empty_message_text';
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

  if (activePatients.length === 0) {
    nextState.lastOutcome = 'no_active_patients';
    return {
      ignored: false,
      reason: 'no_active_patients',
      added: [],
      nextVipCasesText: currentVipCasesText,
      nextState,
      stateChanged: true,
      vipTextChanged: false,
    };
  }

  const added: AutoAddedVipEntry[] = [];
  const dismissedSet = new Set(nextState.dismissedNames.map((n) => normalizeArabicText(n).toLowerCase()));
  let skippedAlreadyInVip = 0;
  let skippedDismissed = 0;

  for (const pt of activePatients) {
    const pName = String(pt?.name || '').trim();
    if (!pName) continue;
    if (!doesMessageMentionPatient(text, pName, pt.room)) continue;

    const normKey = normalizeArabicText(pName).toLowerCase();
    if (dismissedSet.has(normKey)) {
      skippedDismissed++;
      continue;
    }
    if (isNameAlreadyInVipText(currentVipCasesText, pName)) {
      skippedAlreadyInVip++;
      continue;
    }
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

  nextState.lastOutcome =
    added.length > 0
      ? `matched_${added.length}`
      : skippedAlreadyInVip > 0
      ? 'already_in_vip_text'
      : skippedDismissed > 0
      ? 'dismissed_before'
      : 'no_patient_match';

  const nextVipCasesText =
    added.length > 0
      ? prependVipNamesToText(
          currentVipCasesText,
          added.map((a) => a.name)
        )
      : currentVipCasesText;

  return {
    ignored: false,
    reason: nextState.lastOutcome,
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
