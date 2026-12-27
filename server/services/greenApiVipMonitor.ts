import { normalizeArabicText } from './telegramNlu.js';

export const DEFAULT_VIP_GROUP_ID = '120363024373522952@g.us';

export interface AutoAddedVipEntry {
  name: string;
  mrn?: string;
  room?: string;
  addedAt: string;
  sourceMessageId?: string;
  sourceSnippet?: string;
  matchSource?: 'webhook_already_admitted' | 'pending_reconciled';
}

export interface PendingVipMessage {
  id: string;
  text: string;
  timestamp: string;
}

export interface AutoVipState {
  dayKey: string; // Africa/Cairo YYYY-MM-DD for 11:59 PM rollover of autoAddedToday
  autoAddedToday: AutoAddedVipEntry[];
  dismissedNames: string[]; // Normalized names manually uncategorized — never auto-added again
  processedMessageIds: string[]; // Rolling dedupe ring (last 300 message IDs)
  pendingMessages?: PendingVipMessage[]; // Rolling 48h buffer (max 30) for pre-admission / pre-sync VIP messages
  lastMessageTimestamp: string | null;
  lastMessageId: string | null;
  // Non-PII diagnostics for live verification
  lastWebhookType?: string | null;
  lastMessageType?: string | null;
  lastExtractedTextLength?: number;
  lastActivePatientsCount?: number;
  lastOutcome?: string | null;
}

export const PENDING_VIP_WINDOW_MS = 48 * 60 * 60 * 1000; // 48 hours
export const MAX_PENDING_VIP_MESSAGES = 30;

export function createEmptyAutoVipState(dayKey: string): AutoVipState {
  return {
    dayKey,
    autoAddedToday: [],
    dismissedNames: [],
    processedMessageIds: [],
    pendingMessages: [],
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

  const primaryCandidates = [
    md?.textMessageData?.textMessage,
    md?.extendedTextMessageData?.text,
    md?.editedMessageData?.textMessage,
    md?.editedMessageData?.text,
    md?.imageMessageData?.caption,
    md?.videoMessageData?.caption,
    md?.documentMessageData?.caption,
    md?.fileMessageData?.caption,
    md?.buttonsResponseMessage?.selectedDisplayText,
    md?.templateButtonReplyMessage?.selectedDisplayText,
  ];
  const quotedCandidates = [
    md?.quotedMessage?.textMessage,
    md?.quotedMessage?.extendedTextMessageData?.text,
    md?.quotedMessage?.caption,
    md?.quotedMessage?.imageMessageData?.caption,
    md?.quotedMessage?.documentMessageData?.caption,
  ];

  const parts: string[] = [];
  for (const c of primaryCandidates) {
    if (typeof c === 'string' && c.trim().length > 0) {
      parts.push(c.trim());
      break;
    }
  }
  for (const q of quotedCandidates) {
    if (typeof q === 'string' && q.trim().length > 0) {
      const trimmed = q.trim();
      if (!parts.includes(trimmed)) {
        parts.push(trimmed);
      }
      break;
    }
  }
  return parts.join('\n');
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
 * Strips doctor/recommendation metadata lines (e.g. "Physician: Dr. ...", "توصية د. ...")
 * so physician names never falsely match admitted patients.
 */
function stripDoctorLines(messageText: string): string {
  return String(messageText || '')
    .split(/\r?\n/)
    .filter((line) => {
      const t = normalizeArabicText(line).trim().toLowerCase();
      if (/^(physician|doctor|surgeon|dr\.?)(\s+name)?\s*[:/-]/i.test(t)) return false;
      if (/^(توصيه|مع\s+دكتور|دكتور|د\s*[./\\-])/.test(t)) return false;
      return true;
    })
    .join('\n');
}

function isArabicWord(w: string): boolean {
  return /[\u0600-\u06FF]/.test(w);
}

function tokensMatchSingle(msgWord: string, patientWord: string): boolean {
  if (msgWord === patientWord) return true;
  if (patientWord.startsWith('ال') && patientWord.length >= 4 && msgWord === patientWord.slice(2)) {
    return true;
  }
  if (!patientWord.startsWith('ال') && msgWord === `ال${patientWord}`) {
    return true;
  }
  // Only use Egyptian phonetic transliteration for cross-script matching (English <-> Arabic),
  // NEVER Arabic-to-Arabic (so "محمد" never collides with "محمود" and "سيد" never collides with "سعيد").
  if (isArabicWord(msgWord) !== isArabicWord(patientWord)) {
    const kMsg = toEgyptianPhoneticKey(msgWord);
    const kPat = toEgyptianPhoneticKey(patientWord);
    if (kMsg.length >= 2 && kMsg === kPat) {
      return true;
    }
  }
  return false;
}

const MESSAGE_PREFIX_WORDS = new Set([
  'حاله',
  'الحاله',
  'مريض',
  'المريض',
  'مريضه',
  'المريضه',
  'وصول',
  'دخول',
  'توصيه',
  'يا',
  'جماعه',
  'برجاء',
  'الرجاء',
  'تسهيل',
  'الاهتمام',
  'ابلاغ',
  'غرفه',
  'اوضه',
  'في',
  'من',
  'عن',
  'مع',
  'الي',
  'علي',
  'patient',
  'name',
  'vip',
  'case',
  'cases',
  'admission',
  'new',
  'please',
  'check',
  'prioritize',
  'room',
  'bed',
  'for',
  'the',
  'and',
  'with',
  'test',
  'ابن',
  'بنت',
  'نجل',
  'والده',
  'والد',
  'زوجه',
  'زوج',
]);

const NON_NAME_TRAILING_WORDS = new Set([
  ...MESSAGE_PREFIX_WORDS,
  'عنايه',
  'العنايه',
  'رعايه',
  'الرعايه',
  'خاصه',
  'عامه',
  'مركزه',
  'حضانه',
  'طوارئ',
  'بالطوارئ',
  'عمليات',
  'مهمه',
  'جدا',
  'مهم',
  'قسطره',
  'منظار',
  'غسيل',
  'داخلي',
  'icu',
  'ccu',
  'sicu',
  'nicu',
  'picu',
  'er',
  'or',
  'is',
  'in',
  'at',
  'on',
  'to',
  'from',
  'today',
  'tomorrow',
  'urgent',
]);

/**
 * Scores how strongly a WhatsApp message mentions a specific patient (0 = no match).
 * Matches LINE-BY-LINE to prevent cross-line false positives, requires strict adjacent
 * first + second name (`pWords[0]` at `i` and `pWords[1]` at `i+1`), and checks that if a
 * 3rd name token immediately follows (`mWords[i+2]`), it does NOT contradict `pWords[2..]`!
 */
export function scoreMessagePatientMatch(
  messageText: string,
  patientName: string,
  patientRoom?: string
): number {
  const pWords = tokenizeNormalizedName(patientName);
  if (pWords.length < 2) return 0;

  const cleanedMessage = stripDoctorLines(messageText);
  const lines = cleanedMessage
    .split(/\r?\n/)
    .map((l) => stripWhatsAppSenderPrefix(l))
    .filter(Boolean);

  let bestScore = 0;

  for (const line of lines) {
    const mWords = tokenizeNormalizedName(line);
    if (mWords.length === 0) continue;

    for (let i = 0; i < mWords.length; i++) {
      if (!tokensMatchSingle(mWords[i], pWords[0])) continue;

      // Guard 1: reject if a different person's first name immediately precedes mWords[i]
      if (i > 0) {
        const prev = mWords[i - 1];
        if (!/^\d+$/.test(prev) && !MESSAGE_PREFIX_WORDS.has(prev)) {
          continue;
        }
      }

      // Guard 2: require pWords[1] IMMEDIATELY at i+1 (adjacent first + father's name)
      if (i + 1 >= mWords.length || !tokensMatchSingle(mWords[i + 1], pWords[1])) {
        continue;
      }

      let matched = 2;
      let contradicted = false;

      // Guard 3: if a 3rd word follows at i+2 and is a name token (not a label/unit/number),
      // it MUST match pWords[2] or pWords[3] (prevents "عمر علي منصور" matching "عمر علي سعد"!)
      if (i + 2 < mWords.length && pWords.length >= 3) {
        const thirdMsgWord = mWords[i + 2];
        const isMetaWord =
          /^\d+$/.test(thirdMsgWord) || NON_NAME_TRAILING_WORDS.has(thirdMsgWord);
        if (!isMetaWord) {
          const matchesThird =
            tokensMatchSingle(thirdMsgWord, pWords[2]) ||
            (pWords.length >= 4 && tokensMatchSingle(thirdMsgWord, pWords[3]));
          if (matchesThird) {
            matched++;
            if (
              i + 3 < mWords.length &&
              pWords.length >= 4 &&
              tokensMatchSingle(mWords[i + 3], pWords[3])
            ) {
              matched++;
            }
          } else {
            contradicted = true;
          }
        }
      }

      if (contradicted) continue;

      let score = matched + 0.5;
      if (patientRoom) {
        const roomDigits = normalizeArabicText(patientRoom).match(/\b\d{3}\b/)?.[0];
        if (roomDigits && normalizeArabicText(cleanedMessage).includes(roomDigits)) {
          score += 1;
        }
      }
      if (score > bestScore) bestScore = score;
    }
  }

  // Fallback: 3-digit room number + patient's FIRST name token on the SAME line
  // (never glue a room number from line 1 with a different patient's first name on line 10!)
  if (bestScore === 0 && patientRoom) {
    const roomDigits = normalizeArabicText(patientRoom).match(/\b\d{3}\b/)?.[0];
    if (roomDigits) {
      for (const line of lines) {
        if (!normalizeArabicText(line).includes(roomDigits)) continue;
        const lineWords = tokenizeNormalizedName(line);
        if (lineWords.some((mw) => tokensMatchSingle(mw, pWords[0]))) {
          bestScore = 2.2;
          break;
        }
      }
    }
  }

  return bestScore;
}

/**
 * Checks whether a patient's name appears inside a WhatsApp message.
 */
export function doesMessageMentionPatient(
  messageText: string,
  patientName: string,
  patientRoom?: string
): boolean {
  return scoreMessagePatientMatch(messageText, patientName, patientRoom) >= 2;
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

const VIP_LINE_PREFIX_WORDS = new Set([
  'حاله',
  'الحاله',
  'مريض',
  'المريض',
  'مريضه',
  'المريضه',
  'وصول',
  'دخول',
  'توصيه',
  'patient',
  'name',
  'vip',
  'case',
  'admission',
  'new',
  'ابن',
  'بنت',
  'نجل',
  'والده',
  'والد',
  'زوجه',
  'زوج',
]);

/**
 * Checks whether a patient is ALREADY listed in vipCasesText using strict identity matching:
 * requires at least 3 distinct sequential tokens (or all tokens if 2-word name) starting at the patient's first name,
 * and rejects lines where a DIFFERENT person's first name immediately precedes `pWords[0]`
 * (so "اشرف عبدالله محمد عبدالله" never blocks "عبدالله محمد السعيد عبدالله").
 */
export function isNameAlreadyInVipText(vipCasesText: string, patientName: string): boolean {
  const pWords = tokenizeNormalizedName(patientName);
  const uniquePWords = Array.from(new Set(pWords));
  if (uniquePWords.length < 2) return false;
  const requiredTokens = uniquePWords.length >= 3 ? 3 : 2;

  const lines = String(vipCasesText || '')
    .split(/\r?\n/)
    .map((l) => stripWhatsAppSenderPrefix(l))
    .filter(Boolean);

  for (const line of lines) {
    const lWords = tokenizeNormalizedName(line);
    if (lWords.length < 2) continue;

    for (let i = 0; i < lWords.length; i++) {
      if (!tokensMatchSingle(lWords[i], pWords[0])) continue;

      // Guard: if a different non-label word immediately precedes lWords[i] (e.g. "اشرف" before "عبدالله"),
      // then lWords[i] is someone else's father's name, NOT this patient's first name!
      if (i > 0) {
        const prev = lWords[i - 1];
        if (!/^\d+$/.test(prev) && !VIP_LINE_PREFIX_WORDS.has(prev)) {
          continue;
        }
      }

      let matched = 1;
      let lastPos = i;
      const usedTokens = new Set<string>([pWords[0]]);
      for (let j = 1; j < pWords.length; j++) {
        const target = pWords[j];
        if (usedTokens.has(target)) continue;
        let foundAt = -1;
        for (let k = lastPos + 1; k < Math.min(lWords.length, lastPos + 4); k++) {
          if (tokensMatchSingle(lWords[k], target)) {
            foundAt = k;
            break;
          }
        }
        if (foundAt !== -1) {
          matched++;
          lastPos = foundAt;
          usedTokens.add(target);
        }
      }

      if (matched >= requiredTokens) {
        return true;
      }
      // Also allow exact 2-word line ("احمد محمد" alone on a line) matching pWords[0] + pWords[1]
      if (lWords.length === 2 && i === 0 && matched === 2 && tokensMatchSingle(lWords[1], pWords[1])) {
        return true;
      }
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
  activePatients: Array<{ name: string; room?: string; mrn?: string }>;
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

  const bufferPending = () => {
    const existing = prunePendingMessages(nextState.pendingMessages);
    const trimmed = text.slice(0, 250);
    if (!existing.some((m) => m.text === trimmed)) {
      existing.push({
        id: messageId || `msg-${Date.now()}`,
        text: trimmed,
        timestamp: messageTimestampIso,
      });
    }
    nextState.pendingMessages = existing.slice(-MAX_PENDING_VIP_MESSAGES);
  };

  if (activePatients.length === 0) {
    bufferPending();
    nextState.lastOutcome = 'no_active_patients_buffered';
    return {
      ignored: false,
      reason: 'no_active_patients_buffered',
      added: [],
      nextVipCasesText: currentVipCasesText,
      nextState,
      stateChanged: true,
      vipTextChanged: false,
    };
  }

  const dismissedSet = new Set(
    nextState.dismissedNames.map((n) => normalizeArabicText(n).toLowerCase())
  );
  const { added, skippedAlreadyInVip, skippedDismissed } = matchMessageAgainstPatients({
    text,
    messageId,
    messageTimestampIso,
    activePatients,
    currentVipCasesText,
    dismissedSet,
    matchSource: 'webhook_already_admitted',
  });

  for (const entry of added) {
    nextState.autoAddedToday.unshift(entry);
  }

  if (added.length === 0 && skippedAlreadyInVip === 0 && skippedDismissed === 0) {
    // Buffer for 48h so pre-admission / pre-HIS-sync VIP messages auto-match on the next HIS sync
    bufferPending();
    nextState.lastOutcome = 'buffered_pending_sync';
  } else {
    nextState.pendingMessages = prunePendingMessages(nextState.pendingMessages);
    nextState.lastOutcome =
      added.length > 0
        ? `matched_${added.length}`
        : skippedAlreadyInVip > 0
        ? 'already_in_vip_text'
        : 'dismissed_before';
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
    reason: nextState.lastOutcome,
    added,
    nextVipCasesText,
    nextState,
    stateChanged: true,
    vipTextChanged: nextVipCasesText !== currentVipCasesText,
  };
}

function prunePendingMessages(
  messages: PendingVipMessage[] | undefined,
  nowMs: number = Date.now()
): PendingVipMessage[] {
  const list = Array.isArray(messages) ? messages : [];
  return list
    .filter((m) => {
      if (!m || !m.text) return false;
      const ts = Date.parse(m.timestamp);
      return Number.isFinite(ts) ? nowMs - ts <= PENDING_VIP_WINDOW_MS : true;
    })
    .slice(-MAX_PENDING_VIP_MESSAGES);
}

function matchMessageAgainstPatients(params: {
  text: string;
  messageId: string;
  messageTimestampIso: string;
  activePatients: Array<{ name: string; room?: string; mrn?: string }>;
  currentVipCasesText: string;
  dismissedSet: Set<string>;
  matchSource?: 'webhook_already_admitted' | 'pending_reconciled';
}): {
  added: AutoAddedVipEntry[];
  skippedAlreadyInVip: number;
  skippedDismissed: number;
} {
  const {
    text,
    messageId,
    messageTimestampIso,
    activePatients,
    currentVipCasesText,
    dismissedSet,
    matchSource,
  } = params;

  const added: AutoAddedVipEntry[] = [];
  let skippedAlreadyInVip = 0;
  let skippedDismissed = 0;

  const scoredMatches: Array<{
    pt: { name: string; room?: string; mrn?: string };
    name: string;
    score: number;
  }> = [];
  for (const pt of activePatients) {
    const pName = String(pt?.name || '').trim();
    if (!pName) continue;
    const score = scoreMessagePatientMatch(text, pName, pt.room);
    if (score >= 2) {
      scoredMatches.push({ pt, name: pName, score });
    }
  }
  scoredMatches.sort((a, b) => b.score - a.score);

  for (const { pt, name: pName } of scoredMatches) {
    const normKey = normalizeArabicText(pName).toLowerCase();
    if (dismissedSet.has(normKey)) {
      skippedDismissed++;
      continue;
    }
    if (isNameAlreadyInVipText(currentVipCasesText, pName)) {
      skippedAlreadyInVip++;
      continue;
    }
    if (
      added.some((a) => {
        const aFirst = tokenizeNormalizedName(a.name)[0];
        const pFirst = tokenizeNormalizedName(pName)[0];
        return (aFirst && pFirst && aFirst === pFirst) || doesMessageMentionPatient(a.name, pName);
      })
    ) {
      continue;
    }

    added.push({
      name: pName,
      mrn: pt.mrn ? String(pt.mrn).trim() : undefined,
      room: pt.room ? String(pt.room).trim() : undefined,
      addedAt: messageTimestampIso,
      sourceMessageId: messageId || undefined,
      sourceSnippet: text.slice(0, 120),
      matchSource,
    });
  }

  return { added, skippedAlreadyInVip, skippedDismissed };
}

export interface ReconcilePendingVipResult {
  added: AutoAddedVipEntry[];
  nextVipCasesText: string;
  nextState: AutoVipState;
  stateChanged: boolean;
  vipTextChanged: boolean;
}

/**
 * Re-checks buffered pre-admission / pre-sync VIP group messages (last 48 hours)
 * against newly synced hospital patients (occupancy + LOS + entries + OR list + today's discharges).
 */
export function reconcilePendingVipMessages(params: {
  currentVipCasesText: string;
  currentState: AutoVipState;
  activePatients: Array<{ name: string; room?: string; mrn?: string }>;
  currentCairoDateStr: string;
  nowMs?: number;
}): ReconcilePendingVipResult {
  const nowMs = params.nowMs ?? Date.now();
  const { state: rolledState, rolledOver } = rolloverAutoVipStateIfNeeded(
    params.currentState,
    params.currentCairoDateStr
  );

  const originalPending = Array.isArray(rolledState.pendingMessages)
    ? rolledState.pendingMessages
    : [];
  const prunedPending = prunePendingMessages(originalPending, nowMs);
  const prunedChanged = prunedPending.length !== originalPending.length;

  if (prunedPending.length === 0 || params.activePatients.length === 0) {
    return {
      added: [],
      nextVipCasesText: params.currentVipCasesText,
      nextState: {
        ...rolledState,
        pendingMessages: prunedPending,
      },
      stateChanged: rolledOver || prunedChanged,
      vipTextChanged: false,
    };
  }

  const dismissedSet = new Set(
    rolledState.dismissedNames.map((n) => normalizeArabicText(n).toLowerCase())
  );
  let nextVipCasesText = params.currentVipCasesText;
  const allAdded: AutoAddedVipEntry[] = [];
  const nextAutoAddedToday = [...rolledState.autoAddedToday];
  const remainingPending: PendingVipMessage[] = [];

  for (const msg of prunedPending) {
    const { added, skippedAlreadyInVip, skippedDismissed } = matchMessageAgainstPatients({
      text: msg.text,
      messageId: msg.id,
      messageTimestampIso: msg.timestamp,
      activePatients: params.activePatients,
      currentVipCasesText: nextVipCasesText,
      dismissedSet,
      matchSource: 'pending_reconciled',
    });

    if (added.length > 0) {
      allAdded.push(...added);
      for (const entry of added) {
        nextAutoAddedToday.unshift(entry);
      }
      nextVipCasesText = prependVipNamesToText(
        nextVipCasesText,
        added.map((a) => a.name)
      );
      // Resolved — drop from pending buffer
    } else if (skippedAlreadyInVip > 0 || skippedDismissed > 0) {
      // Already handled — drop from pending buffer
    } else {
      // Still waiting for patient to appear in HIS sync
      remainingPending.push(msg);
    }
  }

  const pendingChanged =
    prunedChanged || remainingPending.length !== prunedPending.length;
  const vipTextChanged = nextVipCasesText !== params.currentVipCasesText;

  return {
    added: allAdded,
    nextVipCasesText,
    nextState: {
      ...rolledState,
      autoAddedToday: nextAutoAddedToday,
      pendingMessages: remainingPending,
      ...(allAdded.length > 0 ? { lastOutcome: `reconciled_${allAdded.length}` } : {}),
    },
    stateChanged: rolledOver || pendingChanged || allAdded.length > 0,
    vipTextChanged,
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
