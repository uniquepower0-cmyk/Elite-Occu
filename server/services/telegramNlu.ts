import {
  HOSPITAL_DATA_SECTIONS,
  REPORT_ID_LIST,
  type HospitalDataSection,
} from './telegramDataBridge.js';

export type UserLanguage = 'en' | 'ar' | 'mixed';
export type FastPathIntent = 'refined' | 'duty' | 'whatsapp' | 'image' | 'help';

export interface LastTurnContext {
  lastTool?: string;
  lastSection?: HospitalDataSection;
  lastDate?: string;
  lastQuery?: string;
  lastReportId?: string;
  lastRoom?: string;
  lastPatient?: string;
  lastSpecialty?: string;
  lastDoctor?: string;
  lastContractor?: string;
  lastPatientsList?: Array<{ name: string; room?: string; mrn?: string }>;
  lastLanguage?: UserLanguage;
}

const ARABIC_INDIC_DIGITS: Record<string, string> = {
  '٠': '0',
  '١': '1',
  '٢': '2',
  '٣': '3',
  '٤': '4',
  '٥': '5',
  '٦': '6',
  '٧': '7',
  '٨': '8',
  '٩': '9',
};

/**
 * Normalizes Arabic text for accurate matching across Egyptian spelling variants:
 * - Converts Arabic-Indic numerals (٠-٩) to Western digits (0-9)
 * - Strips diacritics (tashkeel) and tatweel
 * - Normalizes Alef variants (أ/إ/آ -> ا), Taa Marbuta (ة -> ه), Alef Maksura (ى -> ي)
 */
export function normalizeArabicText(text: string): string {
  return String(text || '')
    .replace(/[٠-٩]/g, (d) => ARABIC_INDIC_DIGITS[d] || d)
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface ExtractedEntities {
  language: UserLanguage;
  isoDate?: string;
  month?: string;
  dateExpression?: string;
  rooms: string[];
  mrns: string[];
  specialties: string[];
  suggestedSection?: HospitalDataSection;
  suggestedReportId?: string;
  isFollowUp: boolean;
}

const ARABIC_CHAR_RE = /[\u0600-\u06FF]/;
const LATIN_CHAR_RE = /[a-zA-Z]/;

// Common Franco-Arabic tokens used in Egyptian hospital chat
const FRANCO_ARABIC_RE =
  /\b(eb3at|eb3atly|ab3at|kam|fady|fadya|fadia|shagher|bokra|bokrah|embare7|embareh|elnharda|enharda|3amaleyat|3amaliat|ghaseel|ghasil|dyoon|deyoon|ta2meen|ta2min|el2alb|3enaya|re3aya|re3ayah|el3enaya|marid|mardaa|marda|oda|ghorfa|tab|w\s+bokra|ezay|ezzay|mazingers|mazinger)\b/i;

export function detectUserLanguage(text: string): UserLanguage {
  const raw = (text || '').trim();
  if (!raw) return 'en';
  const hasArabic = ARABIC_CHAR_RE.test(raw);
  const hasLatin = LATIN_CHAR_RE.test(raw);
  if (hasArabic && hasLatin) return 'mixed';
  if (hasArabic) return 'ar';
  if (FRANCO_ARABIC_RE.test(raw)) return 'mixed';
  return 'en';
}

export function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp: number[] = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j];
      dp[j] =
        a[i - 1] === b[j - 1]
          ? prev
          : 1 + Math.min(prev, dp[j], dp[j - 1]);
      prev = temp;
    }
  }
  return dp[n];
}

// Signals that the user is asking a data/date/filter question rather than a 0-LLM shortcut
const NON_FASTPATH_QUALIFIER_RE =
  /\b(yesterday|tomorrow|last\s+\w+|next\s+\w+|20\d{2}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|how\s+many|count|list|who|what|why|when|where|which|search|find|check|status|ping|latency|room|icu|sicu|ccu|nicu|picu|vip|cardio|ortho|peds|neuro|opd|cath|endo|alos|los|sbar|debt|transfer|approval|login|history|mtd|cumulative)\b|امس|أمس|امبارح|بكرة|غدا|كم|كام|مين|ايه|إيه|فين|غرفة|رعاية|عناية/i;

const FASTPATH_PHRASE_PATTERNS: Array<{ intent: FastPathIntent; pattern: RegExp }> = [
  {
    intent: 'help',
    pattern: /^(start|help|commands|menu|\?|مساعدة|الاوامر|الأوامر|مساعده)$/i,
  },
  {
    intent: 'image',
    pattern:
      /^(images?|imgs?|pics?|photos?|send\s+(the\s+)?(combined\s+)?images?(\s+to\s+(whatsapp|mazingers?))?|whatsapp\s+images?|combined\s+images?|(ابعت|ارسل|أرسل|بعت)\s*(ال)?صور(\s*(واتساب|واتس|ل?مازينجرز))?|eb3at\s+(el\s*)?(sowar|images?))$/i,
  },
  {
    intent: 'whatsapp',
    pattern:
      /^(whatsapp|whats\s*app|watsapp|whatsap|wa|whatsapp\s+it|send\s+(it\s+)?to\s+(whatsapp|mazingers?)|send\s+(the\s+)?(refined\s+)?(combined\s+)?(excel|sheet)\s+to\s+(whatsapp|mazingers?)|push\s+to\s+(whatsapp|mazingers?)|(ابعت|ارسل|أرسل|بعت)\s*(لل)?(واتساب|واتس|مازينجرز)|eb3at\s+(whatsapp|mazingers?))$/i,
  },
  {
    intent: 'refined',
    pattern:
      /^(refined|refined\s+(combined\s+)?(sheet|excel|report|file)|send\s+(me\s+)?(the\s+)?refined(\s+(combined\s+)?(sheet|excel|report))?|get\s+(the\s+)?refined(\s+(combined\s+)?(sheet|excel|report))?|give\s+me\s+(the\s+)?refined(\s+(combined\s+)?(sheet|excel|report))?|(ابعت|ارسل|أرسل|هات)\s*(شيت\s*)?(ال)?ريفايند|(ابعت|هات)\s*المجمع\s*المعدل|eb3at\s+(el\s*)?refined)$/i,
  },
  {
    intent: 'duty',
    pattern:
      /^(duty|duty\s+(manager\s+)?(combined\s+)?(sheet|excel|report|file)|combined\s+duty(\s+manager)?(\s+(sheet|excel|report))?|send\s+(me\s+)?(the\s+)?duty(\s+(manager\s+)?(sheet|excel|report))?|get\s+(the\s+)?duty(\s+(manager\s+)?(sheet|excel|report))?|(ابعت|ارسل|أرسل|هات)\s*(شيت\s*)?(ال)?ديوتي|eb3at\s+(el\s*)?duty)$/i,
  },
];

const SINGLE_WORD_TYPO_TARGETS: Array<{ word: string; intent: FastPathIntent; maxDist: number }> = [
  { word: 'refined', intent: 'refined', maxDist: 2 },
  { word: 'duty', intent: 'duty', maxDist: 1 },
  { word: 'whatsapp', intent: 'whatsapp', maxDist: 2 },
  { word: 'image', intent: 'image', maxDist: 1 },
  { word: 'images', intent: 'image', maxDist: 1 },
  { word: 'help', intent: 'help', maxDist: 1 },
  { word: 'start', intent: 'help', maxDist: 1 },
];

/**
 * Matches clear fast-path commands (exact, slash-prefixed, natural short aliases, and single-word typos)
 * while refusing to hijack natural-language questions that contain dates, filters, or qualifiers.
 */
export function matchFastPathIntent(rawText: string): FastPathIntent | null {
  const trimmed = (rawText || '').trim();
  if (!trimmed) return null;

  // Strip leading slash and optional @bot_username on the first token
  const cleaned = trimmed
    .replace(/^\/+/, '')
    .replace(/^([a-zA-Z0-9_]+)@[a-zA-Z0-9_]+/, '$1')
    .replace(/[!?.,،؟]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return null;

  // Never hijack multi-word queries that include dates, rooms, specialties, or question words
  const wordCount = cleaned.split(' ').length;
  if (wordCount > 1 && NON_FASTPATH_QUALIFIER_RE.test(cleaned)) {
    return null;
  }

  for (const { intent, pattern } of FASTPATH_PHRASE_PATTERNS) {
    if (pattern.test(cleaned)) {
      return intent;
    }
  }

  // Single-word typo tolerance (e.g. "refind", "duti", "watsap", "imge")
  if (wordCount === 1 && /^[a-zA-Z]{3,12}$/.test(cleaned)) {
    const low = cleaned.toLowerCase();
    for (const target of SINGLE_WORD_TYPO_TARGETS) {
      if (levenshtein(low, target.word) <= target.maxDist) {
        return target.intent;
      }
    }
  }

  return null;
}

// --- CAIRO DATE PARSING ---

function getCairoTodayParts(now: Date = new Date()): {
  year: number;
  month: number;
  day: number;
  weekday: number; // 0=Sun .. 6=Sat
} {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || '';
  const weekdayMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    weekday: weekdayMap[get('weekday')] ?? 0,
  };
}

function addDaysToIso(year: number, month: number, day: number, deltaDays: number): string {
  const d = new Date(Date.UTC(year, month - 1, day + deltaDays));
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${dd}`;
}

const WEEKDAY_NAMES: Record<string, number> = {
  sunday: 0,
  sun: 0,
  الأحد: 0,
  الاحد: 0,
  monday: 1,
  mon: 1,
  الإثنين: 1,
  الاثنين: 1,
  tuesday: 2,
  tue: 2,
  tues: 2,
  الثلاثاء: 2,
  wednesday: 3,
  wed: 3,
  الأربعاء: 3,
  الاربعاء: 3,
  thursday: 4,
  thu: 4,
  thurs: 4,
  الخميس: 4,
  friday: 5,
  fri: 5,
  الجمعة: 5,
  الجمعه: 5,
  saturday: 6,
  sat: 6,
  السبت: 6,
};

export function resolveRelativeDate(
  text: string,
  now: Date = new Date()
): { isoDate?: string; month?: string; expression?: string } {
  const raw = normalizeArabicText(text || '');
  if (!raw) return {};
  const low = raw.toLowerCase();
  const cairo = getCairoTodayParts(now);

  // 1. Explicit ISO YYYY-MM-DD
  const isoMatch = raw.match(/\b(20\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\b/);
  if (isoMatch) {
    return { isoDate: isoMatch[0], month: isoMatch[0].slice(0, 7), expression: isoMatch[0] };
  }

  // 2. Explicit DD/MM/YYYY or DD-MM-YYYY
  const dmyMatch = raw.match(/\b(0?[1-9]|[12]\d|3[01])[/-](0?[1-9]|1[0-2])[/-](20\d{2})\b/);
  if (dmyMatch) {
    const dd = dmyMatch[1].padStart(2, '0');
    const mm = dmyMatch[2].padStart(2, '0');
    const yyyy = dmyMatch[3];
    return { isoDate: `${yyyy}-${mm}-${dd}`, month: `${yyyy}-${mm}`, expression: dmyMatch[0] };
  }

  // 3. Explicit YYYY-MM
  const ymMatch = raw.match(/\b(20\d{2})-(0[1-9]|1[0-2])\b/);
  if (ymMatch) {
    return { month: ymMatch[0], expression: ymMatch[0] };
  }

  // 4. Day after tomorrow / Day before yesterday (English + Egyptian Arabic)
  if (/\b(day\s+after\s+tomorrow|in\s+2\s+days?)\b|بعد\s+بكره|بعد\s+غد/i.test(raw)) {
    const isoDate = addDaysToIso(cairo.year, cairo.month, cairo.day, 2);
    return { isoDate, month: isoDate.slice(0, 7), expression: 'day_after_tomorrow' };
  }
  if (/\b(day\s+before\s+yesterday|2\s+days?\s+ago)\b|اول\s+امبارح|اول\s+امس/i.test(raw)) {
    const isoDate = addDaysToIso(cairo.year, cairo.month, cairo.day, -2);
    return { isoDate, month: isoDate.slice(0, 7), expression: 'day_before_yesterday' };
  }

  // 5. N days ago / in N days (English + Egyptian Arabic "من 3 ايام" / "بعد 3 ايام")
  const daysAgoMatch = low.match(/\b(\d{1,2})\s+days?\s+ago\b|من\s+(\d{1,2})\s+(?:ايام|يوم)/i);
  if (daysAgoMatch) {
    const n = Number(daysAgoMatch[1] || daysAgoMatch[2]);
    if (n > 0 && n <= 30) {
      const isoDate = addDaysToIso(cairo.year, cairo.month, cairo.day, -n);
      return { isoDate, month: isoDate.slice(0, 7), expression: `${n}_days_ago` };
    }
  }
  const inDaysMatch = low.match(/\bin\s+(\d{1,2})\s+days?\b|بعد\s+(\d{1,2})\s+(?:ايام|يوم)/i);
  if (inDaysMatch) {
    const n = Number(inDaysMatch[1] || inDaysMatch[2]);
    if (n > 0 && n <= 30) {
      const isoDate = addDaysToIso(cairo.year, cairo.month, cairo.day, n);
      return { isoDate, month: isoDate.slice(0, 7), expression: `in_${n}_days` };
    }
  }

  // 6. Yesterday / Tomorrow / Today (English + Egyptian Arabic + Franco-Arabic)
  if (/\b(yesterday|yday|embare7|embareh)\b|امس|امبارح|البارحه/i.test(raw)) {
    const isoDate = addDaysToIso(cairo.year, cairo.month, cairo.day, -1);
    return { isoDate, month: isoDate.slice(0, 7), expression: 'yesterday' };
  }
  if (/\b(tomorrow|tmrw|tmr|bokra|bokrah)\b|بكره|غدا/i.test(raw)) {
    const isoDate = addDaysToIso(cairo.year, cairo.month, cairo.day, 1);
    return { isoDate, month: isoDate.slice(0, 7), expression: 'tomorrow' };
  }
  if (/\b(today|elnharda|enharda)\b|اليوم|النهارده/i.test(raw)) {
    const isoDate = addDaysToIso(cairo.year, cairo.month, cairo.day, 0);
    return { isoDate, month: isoDate.slice(0, 7), expression: 'today' };
  }

  // 7. Last / Next weekday (English + Egyptian Arabic "الحد اللي فات", "الخميس الجاي")
  const weekdayMatch = low.match(
    /\b(last|next)\s+(sunday|sun|monday|mon|tuesday|tues|tue|wednesday|wed|thursday|thurs|thu|friday|fri|saturday|sat)\b/i
  );
  if (weekdayMatch) {
    const dir = weekdayMatch[1].toLowerCase();
    const targetDay = WEEKDAY_NAMES[weekdayMatch[2].toLowerCase()];
    if (targetDay !== undefined) {
      const delta =
        dir === 'last'
          ? -((cairo.weekday - targetDay + 7) % 7 || 7)
          : (targetDay - cairo.weekday + 7) % 7 || 7;
      const isoDate = addDaysToIso(cairo.year, cairo.month, cairo.day, delta);
      return { isoDate, month: isoDate.slice(0, 7), expression: `${dir}_${weekdayMatch[2].toLowerCase()}` };
    }
  }

  const arWeekdayMap: Record<string, number> = {
    الحد: 0,
    الاحد: 0,
    الاثنين: 1,
    التنين: 1,
    الثلاثاء: 2,
    التلات: 2,
    الاربعاء: 3,
    الاربع: 3,
    الخميس: 4,
    الجمعه: 5,
    السبت: 6,
  };
  const arWeekdayMatch = raw.match(
    /(الحد|الاحد|الاثنين|التنين|الثلاثاء|التلات|الاربعاء|الاربع|الخميس|الجمعه|السبت)\s+(اللي\s+فات|الماضي|الجاي|القادم)/i
  );
  if (arWeekdayMatch) {
    const targetDay = arWeekdayMap[arWeekdayMatch[1]];
    const isLast = /فات|الماضي/.test(arWeekdayMatch[2]);
    if (targetDay !== undefined) {
      const delta = isLast
        ? -((cairo.weekday - targetDay + 7) % 7 || 7)
        : (targetDay - cairo.weekday + 7) % 7 || 7;
      const isoDate = addDaysToIso(cairo.year, cairo.month, cairo.day, delta);
      return { isoDate, month: isoDate.slice(0, 7), expression: isLast ? 'last_weekday_ar' : 'next_weekday_ar' };
    }
  }

  // 8. This month / Last month
  if (/\b(last\s+month|previous\s+month)\b|الشهر\s+(اللي\s+فات|الماضي)/i.test(raw)) {
    const d = new Date(Date.UTC(cairo.year, cairo.month - 2, 1));
    const ym = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    return { month: ym, expression: 'last_month' };
  }
  if (/\b(this\s+month|mtd|month\s+to\s+date)\b|الشهر\s+(ده|الحالي)/i.test(raw)) {
    const ym = `${cairo.year}-${String(cairo.month).padStart(2, '0')}`;
    return { month: ym, expression: 'this_month' };
  }

  return {};
}

// --- SPECIALTY, SECTION & REPORT SYNONYM MAPS ---

export const SPECIALTY_SYNONYMS: Array<{ canonical: string; patterns: RegExp }> = [
  { canonical: 'Cardiology', patterns: /\b(cardio|cardiology|kardio|el2alb|heart)\b|القلب|قلب/i },
  {
    canonical: 'Cardiothoracic Surgery',
    patterns: /\b(cardiothoracic|ct\s*surgery|open\s*heart)\b|جراحة\s*القلب|قلب\s*وصدر/i,
  },
  { canonical: 'ICU', patterns: /\b(icu|intensive\s*care|3enaya|el3enaya|re3aya)\b|العناية|عناية|الرعاية/i },
  { canonical: 'Orthopedic Surgery', patterns: /\b(ortho|orthopedic|orthopaedics?)\b|العظام|عظام/i },
  { canonical: 'Pediatrics', patterns: /\b(peds|pediatrics?|paediatrics?)\b|الأطفال|الاطفال|أطفال|اطفال/i },
  { canonical: 'General Surgery', patterns: /\b(gen\s*surg|general\s*surgery|surgery)\b|جراحة\s*عامة|الجراحة/i },
  { canonical: 'Neurosurgery', patterns: /\b(neurosurg|neurosurgery)\b|جراحة\s*مخ|مخ\s*وأعصاب/i },
  { canonical: 'Neurology', patterns: /\b(neuro|neurology)\b|المخ\s*والأعصاب|أعصاب/i },
  { canonical: 'Internal Medicine', patterns: /\b(internal\s*med|internal\s*medicine|batna)\b|باطنة|الباطنة/i },
  { canonical: 'Oncology', patterns: /\b(onco|oncology|cancer)\b|أورام|اورام/i },
  { canonical: 'Urology', patterns: /\b(uro|urology)\b|مسالك|المسالك/i },
  { canonical: 'Dermatology', patterns: /\b(derm|dermatology)\b|جلدية|الجلدية/i },
  { canonical: 'Plastic surgery', patterns: /\b(plastic)\b|تجميل|التجميل/i },
  { canonical: 'OB/GYN', patterns: /\b(obgyn|ob\/gyn|obstetrics|gynecology)\b|نسا|نساء\s*وتوليد/i },
];

export const SECTION_SYNONYMS: Record<string, HospitalDataSection> = {
  summary: 'summary',
  overview: 'summary',
  kpi: 'summary',
  kpis: 'summary',
  stats: 'summary',
  dashboard: 'summary',
  occupancy: 'occupancy',
  inpatients: 'occupancy',
  inpatient: 'occupancy',
  patients: 'occupancy',
  beds: 'occupancy',
  census: 'occupancy',
  vacant: 'vacant_rooms',
  empty: 'vacant_rooms',
  empty_rooms: 'vacant_rooms',
  free_rooms: 'vacant_rooms',
  available_rooms: 'vacant_rooms',
  vacant_rooms: 'vacant_rooms',
  admissions: 'admissions',
  admission: 'admissions',
  entries: 'admissions',
  entry: 'admissions',
  admitted: 'admissions',
  discharges: 'discharges',
  discharge: 'discharges',
  exits: 'discharges',
  exit: 'discharges',
  dialysis: 'dialysis',
  hemodialysis: 'dialysis',
  debts: 'cash_debts',
  debt: 'cash_debts',
  cash_debts: 'cash_debts',
  cash_debt: 'cash_debts',
  insured_debts: 'insured_debts',
  insurance_debts: 'insured_debts',
  transfers: 'transfers',
  transfer: 'transfers',
  vip: 'vip',
  vips: 'vip',
  vip_cases: 'vip',
  companion: 'companion_status',
  companions: 'companion_status',
  companion_status: 'companion_status',
  early_discharge: 'early_discharge',
  early_discharges: 'early_discharge',
  pending_discharge: 'pending_discharge',
  pending_discharges: 'pending_discharge',
  sbar: 'medical_plans',
  medical_plan: 'medical_plans',
  medical_plans: 'medical_plans',
  clinical_updates: 'medical_plans',
  alos: 'exceeding_alos',
  exceeding_alos: 'exceeding_alos',
  over_alos: 'exceeding_alos',
  los: 'los_ranking',
  los_ranking: 'los_ranking',
  longest_stay: 'los_ranking',
  or: 'or_schedule',
  or_list: 'or_schedule',
  or_cases: 'or_schedule',
  surgeries: 'or_schedule',
  surgery: 'or_schedule',
  operations: 'or_schedule',
  or_schedule: 'or_schedule',
  over_list: 'or_over_list',
  or_over_list: 'or_over_list',
  opd: 'opd',
  clinics: 'opd',
  opd_schedule: 'opd',
  opd_live: 'opd_live',
  opd_waiting: 'opd_live',
  waiting: 'opd_live',
  procedures: 'procedures',
  cathlab: 'procedures',
  cath_lab: 'procedures',
  endoscopy: 'procedures',
  endo: 'procedures',
  approvals: 'approvals',
  insurance_approvals: 'approvals',
  cumulative_occupancy: 'cumulative_occupancy',
  mtd_occupancy: 'cumulative_occupancy',
  monthly_occupancy: 'cumulative_occupancy',
  cumulative_or: 'cumulative_or',
  mtd_or: 'cumulative_or',
  monthly_or: 'cumulative_or',
  history_dates: 'history_dates',
  history: 'history_dates',
  changelog: 'changelog',
  changes: 'changelog',
  audit: 'changelog',
  sync: 'sync_status',
  sync_status: 'sync_status',
};

export const REPORT_SYNONYMS: Record<string, string> = {
  dr_mounir_occupancy: 'dr_mounir_occupancy',
  dr_mounir: 'dr_mounir_occupancy',
  mounir_occupancy: 'dr_mounir_occupancy',
  mounir_sheet: 'dr_mounir_occupancy',
  mounir: 'dr_mounir_occupancy',
  refined: 'refined_combined',
  refined_combined: 'refined_combined',
  combined_refined: 'refined_combined',
  duty: 'duty_combined',
  duty_manager: 'duty_combined',
  duty_combined: 'duty_combined',
  medical_director: 'medical_director_combined',
  md_combined: 'medical_director_combined',
  vacant: 'vacant_by_category',
  vacant_rooms: 'vacant_by_category',
  empty_rooms: 'vacant_by_category',
  vacant_ascending: 'vacant_rooms_ascending',
  empty_ascending: 'vacant_rooms_ascending',
  occupancy: 'occupancy_refined',
  charts: 'occupancy_charts_dashboard',
  dashboard: 'occupancy_charts_dashboard',
  floor_accommodation: 'inpatient_by_floor_accommodation',
  closed_units: 'closed_units_summary',
  admissions: 'entries',
  discharges: 'exits',
  cash_debts: 'debts',
  alos: 'exceeding_alos',
  los: 'los_sheet',
  specialty: 'specialty_occupancy',
  companion: 'companion_refined',
  or: 'or_combined',
  or_timeline: 'or_timeline_refined',
  or_list: 'or_list_refined',
  or_simple: 'or_list_simple_refined',
  or_reconciliation: 'or_reconciliation_refined',
  or_over_list: 'or_over_list_refined',
  endoscopy: 'endoscopy_refined',
  endo: 'endoscopy_refined',
  cathlab: 'cathlab_refined',
  cath_lab: 'cathlab_refined',
  opd: 'opd_refined',
};

const SECTION_PHRASE_HINTS: Array<{ section: HospitalDataSection; pattern: RegExp }> = [
  { section: 'medical_plans', pattern: /\b(sbar|medical\s*plans?|clinical\s*updates?)\b|تطورات\s*الحال/i },
  { section: 'exceeding_alos', pattern: /\b(exceeding\s*alos|over\s*alos|above\s*alos)\b|تجاوز.*الاقام/i },
  { section: 'los_ranking', pattern: /\b(longest\s*stay|highest\s*los|los\s*ranking)\b|اطول\s*اقام|أطول\s*إقامة/i },
  { section: 'vacant_rooms', pattern: /\b(vacant|empty\s*rooms?|free\s*rooms?|available\s*rooms?|fady|fadya|shagher)\b|غرف\s*(فاضية|شاغرة)|فاضي/i },
  { section: 'insured_debts', pattern: /\b(insured\s*debts?|insurance\s*debts?|ta2meen\s*debts?)\b|مديونيات\s*التأمين|ديون\s*تأمينية/i },
  { section: 'cash_debts', pattern: /\b(cash\s*debts?|debts?|dyoon|deyoon)\b|مديونيات|ديون/i },
  { section: 'vip', pattern: /\b(vips?|vip\s*cases?)\b/i },
  { section: 'dialysis', pattern: /\b(dialysis|hemodialysis|ghaseel|ghasil)\b|غسيل\s*كلوي|الغسيل/i },
  { section: 'or_over_list', pattern: /\b(over\s*list|or\s*over)\b/i },
  { section: 'cumulative_or', pattern: /\b(mtd\s*or|monthly\s*or|cumulative\s*or)\b/i },
  { section: 'cumulative_occupancy', pattern: /\b(mtd|cumulative\s*occupancy|monthly\s*occupancy|average\s*occupancy)\b|تراكمي|شهري/i },
  { section: 'or_schedule', pattern: /\b(or\s*list|or\s*cases?|or\s*schedule|surger(y|ies)|operations?|3amaleyat|3amaliat)\b|عمليات|العمليات/i },
  { section: 'procedures', pattern: /\b(cath\s*lab|cathlab|endoscopy|endo|procedures?)\b|قسطرة|مناظير|منظار/i },
  { section: 'opd_live', pattern: /\b(opd\s*live|waiting\s*list|opd\s*waiting|queue)\b|الانتظار|عيادات\s*لايف/i },
  { section: 'opd', pattern: /\b(opd|outpatient|clinics?)\b|العيادات|عيادات/i },
  { section: 'approvals', pattern: /\b(approvals?|insurance\s*approvals?)\b|موافقات|الموافقات/i },
  { section: 'transfers', pattern: /\b(transfers?|room\s*changes?)\b|تحويلات|التحويلات/i },
  { section: 'companion_status', pattern: /\b(companions?)\b|مرافق|مرافقين/i },
  { section: 'early_discharge', pattern: /\b(early\s*discharge)\b|خروج\s*مبكر/i },
  { section: 'pending_discharge', pattern: /\b(pending\s*discharge)\b|خروج\s*معلق|تحت\s*الخروج/i },
  { section: 'admissions', pattern: /\b(admissions?|entries|admitted\s+today)\b|حالات\s*الدخول|الدخول/i },
  { section: 'discharges', pattern: /\b(discharges?|exits?)\b|حالات\s*الخروج|الخروج/i },
  { section: 'changelog', pattern: /\b(change\s*log|what\s+changed)\b|سجل\s*التغييرات/i },
  { section: 'history_dates', pattern: /\b(history\s*dates?|available\s*dates?)\b|التواريخ\s*المتاحة/i },
];

export const SECTION_TO_DEFAULT_REPORT: Partial<Record<HospitalDataSection, string>> = {
  summary: 'refined_combined',
  occupancy: 'occupancy_refined',
  vacant_rooms: 'vacant_by_category',
  admissions: 'entries',
  discharges: 'exits',
  dialysis: 'dialysis',
  cash_debts: 'debts',
  debts: 'debts',
  insured_debts: 'insured_debts',
  transfers: 'transfers',
  companion_status: 'companion_refined',
  early_discharge: 'early_discharge',
  exceeding_alos: 'exceeding_alos',
  los_ranking: 'los_sheet',
  or_schedule: 'or_combined',
  or_over_list: 'or_over_list_refined',
  opd: 'opd_refined',
  procedures: 'cathlab_refined',
};

const FOLLOW_UP_RE =
  /^(and\s+|what\s+about\s+|how\s+about\s+|now\s+|also\s+|same\s+for\s+|send\s+it|download\s+it|excel\s+for\s+it|that\s+room|their\s+|his\s+|her\s+|first\s+one|second\s+one|طب\s+|و\s*بكر|وبكر|وامبارح|وابعته|ابعته|ابعتلي\s+(الكلام\s+ده|ده)\s+اكسيل|اول\s+واحد|التاني|عليه\s+كام|خطه\s+علاجه)/i;

export function extractRooms(text: string): string[] {
  const norm = normalizeArabicText(text);
  const found = new Set<string>();
  const unitRe = /\b((?:ICU\s*VIP|ICU|SICU|CCU|NICU|PICU|HomeCare)\s*\d{1,2})\b/gi;
  let m: RegExpExecArray | null;
  while ((m = unitRe.exec(norm)) !== null) {
    found.add(m[1].replace(/\s+/g, ' ').trim().toUpperCase());
  }
  const bedRe = /\b(40[1-5]\s*[AB])\b/gi;
  while ((m = bedRe.exec(norm)) !== null) {
    found.add(m[1].replace(/\s+/g, ' ').trim().toUpperCase());
  }
  const explicitRoomRe = /(?:room|bed|غرفه|اوضه|oda)\s*#?\s*(\d{3}(?:\s*[AB])?)/gi;
  while ((m = explicitRoomRe.exec(norm)) !== null) {
    found.add(m[1].replace(/\s+/g, ' ').trim().toUpperCase());
  }
  return Array.from(found);
}

export function extractMrns(text: string): string[] {
  const norm = normalizeArabicText(text);
  const matches = norm.match(/\b\d{5,8}\b/g) || [];
  return Array.from(new Set(matches));
}

export function extractSpecialties(text: string): string[] {
  const norm = normalizeArabicText(text);
  const found: string[] = [];
  for (const { canonical, patterns } of SPECIALTY_SYNONYMS) {
    if (patterns.test(norm)) {
      found.push(canonical);
    }
  }
  // Egyptian unit nicknames
  if (/حضانات|حضانه/i.test(norm) && !found.includes('NICU')) found.push('NICU');
  if (/(?:ال)?رعايه\s*(?:ال)?قلب|(?:ال)?عنايه\s*(?:ال)?قلب/i.test(norm) && !found.includes('CCU'))
    found.push('CCU');
  if (/(?:ال)?رعايه\s*(?:ال)?جراحيه|(?:ال)?عنايه\s*(?:ال)?جراحيه/i.test(norm) && !found.includes('SICU'))
    found.push('SICU');
  return found;
}

const ARABIC_REPORT_HINTS: Array<{ pattern: RegExp; reportId: string }> = [
  { pattern: /(?:دكتور|د\.?)?\s*منير/i, reportId: 'dr_mounir_occupancy' },
  { pattern: /المدير\s*الطبي/i, reportId: 'medical_director_combined' },
  { pattern: /الفاضي|الشاغر|الغرف\s*الفاضيه/i, reportId: 'vacant_by_category' },
  { pattern: /القسطره|قسطره/i, reportId: 'cathlab_refined' },
  { pattern: /المناظير|منظار/i, reportId: 'endoscopy_refined' },
  { pattern: /المرافقين|المرافق/i, reportId: 'companion_refined' },
  { pattern: /العمليات|عمليات/i, reportId: 'or_combined' },
  { pattern: /العيادات|عيادات/i, reportId: 'opd_refined' },
  { pattern: /التحويلات|تحويلات/i, reportId: 'transfers' },
  { pattern: /الغسيل|غسيل/i, reportId: 'dialysis' },
  { pattern: /التامين|ديون\s*تامينيه/i, reportId: 'insured_debts' },
  { pattern: /المديونيات|الديون/i, reportId: 'debts' },
  { pattern: /الدخول/i, reportId: 'entries' },
  { pattern: /الخروج\s*المبكر/i, reportId: 'early_discharge' },
  { pattern: /الخروج/i, reportId: 'exits' },
  { pattern: /التخصصات|حسب\s*التخصص/i, reportId: 'specialty_occupancy' },
  { pattern: /الداشبورد|الرسوم/i, reportId: 'occupancy_charts_dashboard' },
  { pattern: /الديوتي|مدير\s*النوبتجيه/i, reportId: 'duty_combined' },
  { pattern: /الريفايند|المجمع\s*المعدل/i, reportId: 'refined_combined' },
];

export function suggestReportIdFromText(text: string): string | undefined {
  const norm = normalizeArabicText(text);
  const low = norm.toLowerCase();
  if (!/\b(sheet|excel|xlsx|report|download|file|send\s+me)\b|شيت|اكسيل|تقرير|ملف|ابعتلي|هاتلي/i.test(norm)) {
    return undefined;
  }
  for (const { pattern, reportId } of ARABIC_REPORT_HINTS) {
    if (pattern.test(norm)) return reportId;
  }
  for (const [alias, id] of Object.entries(REPORT_SYNONYMS)) {
    const regex = new RegExp(`\\b${alias.replace(/_/g, '[\\s_]+')}\\b`, 'i');
    if (regex.test(low)) {
      return id;
    }
  }
  return undefined;
}

export function extractEntities(text: string, now: Date = new Date()): ExtractedEntities {
  const language = detectUserLanguage(text);
  const dateInfo = resolveRelativeDate(text, now);
  const rooms = extractRooms(text);
  const mrns = extractMrns(text);
  const specialties = extractSpecialties(text);

  let suggestedSection: HospitalDataSection | undefined;
  for (const { section, pattern } of SECTION_PHRASE_HINTS) {
    if (pattern.test(text)) {
      suggestedSection = section;
      break;
    }
  }

  const suggestedReportId = suggestReportIdFromText(text);
  const isFollowUp = FOLLOW_UP_RE.test((text || '').trim());

  return {
    language,
    ...dateInfo,
    rooms,
    mrns,
    specialties,
    suggestedSection,
    suggestedReportId,
    isFollowUp,
  };
}

// --- TOOL ARGUMENT VALIDATION & AUTO-REPAIR ---

export function resolveSectionId(rawSection: unknown): HospitalDataSection | null {
  const cleaned = String(rawSection || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (!cleaned) return null;
  if ((HOSPITAL_DATA_SECTIONS as string[]).includes(cleaned)) {
    return cleaned as HospitalDataSection;
  }
  if (SECTION_SYNONYMS[cleaned]) {
    return SECTION_SYNONYMS[cleaned];
  }
  // Fuzzy match against valid sections (distance <= 2)
  let best: HospitalDataSection | null = null;
  let bestDist = 3;
  for (const sec of HOSPITAL_DATA_SECTIONS) {
    const d = levenshtein(cleaned, sec);
    if (d < bestDist) {
      bestDist = d;
      best = sec;
    }
  }
  return best;
}

export function resolveReportId(rawReportId: unknown): string | null {
  const cleaned = String(rawReportId || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (!cleaned) return null;
  if (REPORT_ID_LIST.includes(cleaned)) return cleaned;
  if (REPORT_SYNONYMS[cleaned]) return REPORT_SYNONYMS[cleaned];
  // Fuzzy match against valid report IDs (distance <= 2)
  let best: string | null = null;
  let bestDist = 3;
  for (const id of REPORT_ID_LIST) {
    const d = levenshtein(cleaned, id);
    if (d < bestDist) {
      bestDist = d;
      best = id;
    }
  }
  return best;
}

export function validateAndRepairToolArgs(
  toolName: string,
  rawArgs: Record<string, any>,
  lastContext?: LastTurnContext,
  now: Date = new Date()
): { valid: boolean; args: Record<string, any>; repairNote?: string; error?: string } {
  const args = { ...(rawArgs || {}) };

  if (toolName === 'get_hospital_data') {
    const resolvedSection =
      resolveSectionId(args.section) || lastContext?.lastSection || 'summary';
    const note =
      args.section && resolvedSection !== args.section
        ? `Auto-repaired section "${args.section}" -> "${resolvedSection}"`
        : undefined;
    args.section = resolvedSection;

    if (typeof args.date === 'string' && args.date.trim()) {
      const parsed = resolveRelativeDate(args.date, now);
      if (resolvedSection === 'cumulative_occupancy' || resolvedSection === 'cumulative_or') {
        args.date = parsed.month || parsed.isoDate?.slice(0, 7) || args.date.trim();
      } else if (parsed.isoDate) {
        args.date = parsed.isoDate;
      }
    }

    if (typeof args.search_query === 'string' && args.search_query.trim()) {
      // Canonicalize specialty shorthand (e.g. "cardio" -> "Cardiology")
      const specs = extractSpecialties(args.search_query);
      if (specs.length === 1 && args.search_query.trim().split(/\s+/).length <= 2) {
        args.search_query = specs[0];
      }
    }

    return { valid: true, args, repairNote: note };
  }

  if (toolName === 'download_report') {
    const resolvedId =
      resolveReportId(args.report_id) ||
      lastContext?.lastReportId ||
      (lastContext?.lastSection ? SECTION_TO_DEFAULT_REPORT[lastContext.lastSection] : undefined);
    if (!resolvedId) {
      return {
        valid: false,
        args,
        error: `Unknown report_id "${args.report_id}". Call list_available_reports to pick a valid ID.`,
      };
    }
    const note =
      args.report_id && resolvedId !== args.report_id
        ? `Auto-repaired report_id "${args.report_id}" -> "${resolvedId}"`
        : undefined;
    args.report_id = resolvedId;

    if (typeof args.date === 'string' && args.date.trim()) {
      const parsed = resolveRelativeDate(args.date, now);
      if (parsed.isoDate) args.date = parsed.isoDate;
    }
    return { valid: true, args, repairNote: note };
  }

  if (toolName === 'lookup_patient') {
    let q = normalizeArabicText(String(args.query || ''));
    const list = lastContext?.lastPatientsList || [];
    if (/^(first(\s+one)?|1st|اول\s+واحد|الاول)$/i.test(q) && list[0]) {
      q = list[0].name || list[0].room || '';
    } else if (/^(second(\s+one)?|2nd|تاني\s+واحد|التاني)$/i.test(q) && list[1]) {
      q = list[1].name || list[1].room || '';
    } else if (/^(third(\s+one)?|3rd|تالت\s+واحد|التالت)$/i.test(q) && list[2]) {
      q = list[2].name || list[2].room || '';
    } else if (
      !q ||
      /^(him|her|them|that\s+room|that\s+patient|this\s+patient|this\s+room|المريض|الغرفه|المريض\s+ده|الاوضه\s+دي)$/i.test(q)
    ) {
      q = lastContext?.lastRoom || lastContext?.lastPatient || lastContext?.lastQuery || '';
    }
    if (!q) {
      return {
        valid: false,
        args,
        error: 'Missing patient name, room number, or MRN to look up.',
      };
    }
    args.query = q;
    return { valid: true, args };
  }

  if (toolName === 'send_whatsapp_report') {
    const rawMode = String(args.mode || '').toLowerCase();
    args.mode = /image|img|photo|pic|صور/.test(rawMode) ? 'refined_images' : 'combined_excel';
    return { valid: true, args };
  }

  return { valid: true, args };
}

export function formatFriendlyError(err: unknown, language: UserLanguage = 'en'): string {
  const msg = err instanceof Error ? err.message : String(err || '');
  const isArabic = language === 'ar' || language === 'mixed';

  if (/abort|timeout|timed out/i.test(msg)) {
    return isArabic
      ? 'الطلب طول شوية عن المعتاد، جرب تبعته تاني بعد ثواني.'
      : 'That request timed out. Please try again in a few seconds.';
  }
  if (/GEMINI_API_KEY|NVIDIA_API_KEY|not configured/i.test(msg)) {
    return isArabic
      ? 'المحادثة الذكية مش متفعلة حالياً. تقدر تستخدم الأوامر السريعة: Refined أو Duty أو whatsapp أو image.'
      : 'AI chat is not configured yet. You can still use quick commands: Refined, Duty, whatsapp, or image.';
  }
  if (/WhatsApp instance is not connected|Green API/i.test(msg)) {
    return isArabic
      ? 'الواتساب مش متوصل حالياً على Green API. محتاج تعيد مسح الـ QR من لوحة Green API.'
      : 'WhatsApp is currently disconnected on Green API. Please re-authorize via the Green API dashboard.';
  }
  if (/No occupancy data available/i.test(msg)) {
    return isArabic
      ? 'مفيش بيانات إشغال مسجلة للتاريخ ده.'
      : 'No hospital occupancy data is available for the requested date.';
  }
  return isArabic
    ? 'حصل خطأ مؤقت وأنا بجهز الرد، جرب تاني لو سمحت.'
    : 'A temporary error occurred while processing your request. Please try again.';
}
