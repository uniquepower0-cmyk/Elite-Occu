import { normalizeArabicText } from './telegramNlu.js';

export interface TelegramReplyKeyboardMarkup {
  keyboard: Array<Array<{ text: string }>>;
  resize_keyboard?: boolean;
  is_persistent?: boolean;
}

export interface TelegramInlineKeyboardMarkup {
  inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
}

export type TelegramReplyMarkup =
  | TelegramReplyKeyboardMarkup
  | TelegramInlineKeyboardMarkup;

// --- 1. TWO-TIER ACCESS CONTROL ---

export function getTelegramOwnerChatIds(
  env: Record<string, string | undefined> = process.env
): string[] {
  const raw = String(env.TELEGRAM_OWNER_CHAT_IDS || '').trim();
  if (!raw) return [];
  return raw
    .split(/[,\s;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function isTelegramOwner(
  chatId: number | string,
  env: Record<string, string | undefined> = process.env
): boolean {
  const owners = getTelegramOwnerChatIds(env);
  if (owners.length === 0) return false;
  return owners.includes(String(chatId).trim());
}

export function isOwnerRestrictionActive(
  env: Record<string, string | undefined> = process.env
): boolean {
  return getTelegramOwnerChatIds(env).length > 0;
}

// --- 2. KEYBOARD & MENU BUILDERS (0 LLM TOKENS) ---

export const MENU_BUTTON_LABELS = {
  SUMMARY: 'Summary',
  VIPS: 'VIPs',
  VACANT: 'Vacant',
  OR_UNITS: 'OR & Units',
  REPORTS: 'Sheets & Reports',
  ADMIN: 'Admin',
} as const;

export function buildMainReplyKeyboard(isOwner: boolean): TelegramReplyKeyboardMarkup {
  const row1 = [{ text: MENU_BUTTON_LABELS.SUMMARY }, { text: MENU_BUTTON_LABELS.VIPS }, { text: MENU_BUTTON_LABELS.VACANT }];
  const row2 = isOwner
    ? [{ text: MENU_BUTTON_LABELS.OR_UNITS }, { text: MENU_BUTTON_LABELS.REPORTS }, { text: MENU_BUTTON_LABELS.ADMIN }]
    : [{ text: MENU_BUTTON_LABELS.OR_UNITS }, { text: MENU_BUTTON_LABELS.REPORTS }];
  return {
    keyboard: [row1, row2],
    resize_keyboard: true,
    is_persistent: true,
  };
}

export function buildSummaryInlineKeyboard(): TelegramInlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [
        { text: 'Shift Handover', callback_data: 'cc:handover' },
        { text: 'Refresh', callback_data: 'cc:summary' },
      ],
      [
        { text: 'Vacant Rooms', callback_data: 'cc:vacant:all' },
        { text: 'Refined Excel', callback_data: 'cc:report:refined_combined' },
      ],
    ],
  };
}

export function buildVacantInlineKeyboard(): TelegramInlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [
        { text: 'All Vacant', callback_data: 'cc:vacant:all' },
        { text: 'Floor 3', callback_data: 'cc:vacant:3' },
        { text: 'Floor 4', callback_data: 'cc:vacant:4' },
      ],
      [{ text: 'Download Vacant Excel', callback_data: 'cc:report:vacant_by_category' }],
    ],
  };
}

export function buildUnitsInlineKeyboard(): TelegramInlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [
        { text: 'OR Schedule', callback_data: 'cc:unit:or_schedule' },
        { text: 'OPD Clinics', callback_data: 'cc:unit:opd' },
      ],
      [
        { text: 'Cath Lab', callback_data: 'cc:unit:cath_lab' },
        { text: 'Endoscopy', callback_data: 'cc:unit:endoscopy' },
        { text: 'Dialysis', callback_data: 'cc:unit:dialysis' },
      ],
    ],
  };
}

export type SheetCategoryKey = 'combined' | 'occupancy' | 'flow' | 'or_proc' | 'opd';

export interface SheetCatalogItem {
  id: string;
  label: string;
  category: SheetCategoryKey;
  isMultiTab?: boolean;
}

export const SHEET_CATEGORIES: Array<{ key: SheetCategoryKey; title: string }> = [
  { key: 'combined', title: 'Combined Packs (Multi-Sheet)' },
  { key: 'occupancy', title: 'Occupancy, Vacant & LOS' },
  { key: 'flow', title: 'Admissions, Discharges & Debts' },
  { key: 'or_proc', title: 'OR, Cath Lab & Endoscopy' },
  { key: 'opd', title: 'OPD Clinics' },
];

export const SHEET_BROWSER_ITEMS: SheetCatalogItem[] = [
  // Combined Multi-Sheet Packs
  { id: 'refined_combined', label: 'Refined Combined', category: 'combined', isMultiTab: true },
  { id: 'duty_combined', label: 'Duty Manager Combined', category: 'combined', isMultiTab: true },
  { id: 'medical_director_combined', label: 'Medical Director Combined', category: 'combined', isMultiTab: true },
  { id: 'unified', label: 'Unified Master', category: 'combined', isMultiTab: true },
  // Occupancy, Vacant & LOS
  { id: 'occupancy_refined', label: 'Occupancy Refined', category: 'occupancy' },
  { id: 'occupancy_standard', label: 'Occupancy Standard', category: 'occupancy' },
  { id: 'dr_mounir_occupancy', label: 'Dr. Mounir Occupancy', category: 'occupancy' },
  { id: 'occupancy_charts_dashboard', label: 'Charts Dashboard', category: 'occupancy', isMultiTab: true },
  { id: 'inpatient_by_floor_accommodation', label: 'Floor & Accommodation', category: 'occupancy' },
  { id: 'vacant_by_category', label: 'Vacant by Category', category: 'occupancy' },
  { id: 'vacant_rooms_ascending', label: 'Vacant Ascending', category: 'occupancy' },
  { id: 'closed_units_summary', label: 'Closed Units Summary', category: 'occupancy' },
  { id: 'inpatient_summary', label: 'Inpatient Summary', category: 'occupancy' },
  { id: 'los_sheet', label: 'LOS Sheet', category: 'occupancy' },
  { id: 'specialty_occupancy', label: 'Specialty Occupancy', category: 'occupancy' },
  // Flow, Debts & Clinical
  { id: 'entries', label: 'Today Admissions', category: 'flow' },
  { id: 'exits', label: 'Today Discharges', category: 'flow' },
  { id: 'dialysis', label: 'Dialysis Sessions', category: 'flow' },
  { id: 'debts', label: 'Cash Debts', category: 'flow' },
  { id: 'insured_debts', label: 'Insured Debts', category: 'flow' },
  { id: 'insured_non_cash', label: 'Insured Non-Cash', category: 'flow' },
  { id: 'transfers', label: 'Patient Transfers', category: 'flow' },
  { id: 'early_discharge', label: 'Early Discharge', category: 'flow' },
  { id: 'exceeding_alos', label: 'Exceeding ALOS', category: 'flow' },
  { id: 'companion_refined', label: 'Companion Refined', category: 'flow' },
  { id: 'companion_standard', label: 'Companion Standard', category: 'flow' },
  // OR & Procedures
  { id: 'or_combined', label: 'OR Combined Pack', category: 'or_proc', isMultiTab: true },
  { id: 'or_list_refined', label: 'OR List Refined', category: 'or_proc' },
  { id: 'or_list_simple_refined', label: 'OR Simple List', category: 'or_proc' },
  { id: 'or_timeline_refined', label: 'OR Timeline', category: 'or_proc' },
  { id: 'or_reconciliation_refined', label: 'OR Reconciliation', category: 'or_proc' },
  { id: 'or_over_list_refined', label: 'OR Over List', category: 'or_proc' },
  { id: 'or_admissions', label: 'OR Admissions', category: 'or_proc' },
  { id: 'cathlab_refined', label: 'Cath Lab', category: 'or_proc' },
  { id: 'endoscopy_refined', label: 'Endoscopy', category: 'or_proc' },
  // OPD Clinics
  { id: 'opd_refined', label: 'OPD Schedule', category: 'opd' },
  { id: 'opd_timeline', label: 'OPD Timeline', category: 'opd' },
  { id: 'opd_housing', label: 'OPD Housing', category: 'opd' },
];

export function findSheetCatalogItem(reportId: string): SheetCatalogItem | undefined {
  return SHEET_BROWSER_ITEMS.find((s) => s.id === reportId);
}

export function buildReportsInlineKeyboard(): TelegramInlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [{ text: 'Duty Manager Shift Handover', callback_data: 'cc:handover' }],
      [{ text: 'Dr. Mounir Occupancy', callback_data: 'cc:sitem:dr_mounir_occupancy' }],
      [{ text: 'Combined Packs (Multi-Sheet)', callback_data: 'cc:scat:combined' }],
      [
        { text: 'Occupancy & Vacant', callback_data: 'cc:scat:occupancy' },
        { text: 'Flow & Debts', callback_data: 'cc:scat:flow' },
      ],
      [
        { text: 'OR & Procedures', callback_data: 'cc:scat:or_proc' },
        { text: 'OPD Clinics', callback_data: 'cc:scat:opd' },
      ],
    ],
  };
}

export function buildSheetCategoryItemsKeyboard(
  categoryKey: SheetCategoryKey
): TelegramInlineKeyboardMarkup {
  const items = SHEET_BROWSER_ITEMS.filter((s) => s.category === categoryKey);
  const rows: Array<Array<{ text: string; callback_data: string }>> = [];
  for (let i = 0; i < items.length; i += 2) {
    const pair = items.slice(i, i + 2).map((item) => ({
      text: item.label,
      callback_data: `cc:sitem:${item.id}`,
    }));
    rows.push(pair);
  }
  rows.push([{ text: '« Back to Categories', callback_data: 'cc:sback' }]);
  return { inline_keyboard: rows };
}

export function buildSheetFormatPickerKeyboard(
  reportId: string,
  categoryKey: SheetCategoryKey,
  subSheets: Array<{ index: number; name: string }> = []
): TelegramInlineKeyboardMarkup {
  const isMulti = subSheets.length > 1;
  const rows: Array<Array<{ text: string; callback_data: string }>> = [
    [
      { text: isMulti ? 'All Images' : 'Image (PNG)', callback_data: `cc:simg:${reportId}` },
      { text: 'Excel (.xlsx)', callback_data: `cc:report:${reportId}` },
      { text: 'Both', callback_data: `cc:sboth:${reportId}` },
    ],
  ];

  // For multi-tab workbooks, expose 1-tap individual sub-sheet image buttons underneath!
  if (isMulti) {
    const limited = subSheets.slice(0, 12);
    for (let i = 0; i < limited.length; i += 2) {
      rows.push(
        limited.slice(i, i + 2).map((tab) => ({
          text: `Sub: ${tab.name.slice(0, 22)}`,
          callback_data: `cc:stab:${reportId}:${tab.index}`,
        }))
      );
    }
  }

  rows.push([{ text: '« Back', callback_data: `cc:scat:${categoryKey}` }]);
  return { inline_keyboard: rows };
}

export function buildAdminInlineKeyboard(): TelegramInlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [
        { text: 'Run Sync Now', callback_data: 'cc:sync:run-now' },
        { text: 'Sync Status', callback_data: 'cc:sync:status' },
      ],
      [
        { text: 'Pause Sync', callback_data: 'cc:sync:pause' },
        { text: 'Resume Sync', callback_data: 'cc:sync:resume' },
        { text: 'Restart Sync', callback_data: 'cc:sync:restart' },
      ],
      [
        { text: 'WhatsApp Excel (Confirm)', callback_data: 'cc:wa_ask:combined_excel' },
        { text: 'WhatsApp Images (Confirm)', callback_data: 'cc:wa_ask:refined_images' },
      ],
      [
        { text: '🏥 Nurse Discharge (HMIS)', callback_data: 'cc:nd_open' },
        { text: '📞 Doctor Call (HMIS)', callback_data: 'cc:dc_open' },
      ],
      [
        { text: '🩺 Physician Portal', callback_data: 'cc:pp_open' },
        { text: '💳 Patient Invoices', callback_data: 'cc:pi_open' },
      ],
    ],
  };
}

export function buildConfirmWhatsAppKeyboard(
  mode: 'combined_excel' | 'refined_images'
): TelegramInlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [
        { text: 'Confirm Send to Elite Buzz Group', callback_data: `cc:wa_go:${mode}` },
        { text: 'Cancel', callback_data: 'cc:cancel' },
      ],
    ],
  };
}

export function buildAutoVipAlertKeyboard(patientName: string): TelegramInlineKeyboardMarkup {
  // Telegram callback_data limit is 64 UTF-8 bytes; use a compact base64/trimmed key
  const safeName = encodeCallbackPatientKey(patientName);
  return {
    inline_keyboard: [
      [
        { text: 'Patient 360', callback_data: `cc:p360:${safeName}` },
        { text: 'Uncategorize as VIP', callback_data: `cc:uncat:${safeName}` },
      ],
    ],
  };
}

export function buildPatient360InlineKeyboard(
  queryKey: string,
  isVip: boolean,
  isOwner: boolean,
  hmisQuery?: string
): TelegramInlineKeyboardMarkup {
  const safeKey = encodeCallbackPatientKey(queryKey);
  const row: Array<{ text: string; callback_data: string }> = [
    { text: 'Refresh', callback_data: `cc:p360:${safeKey}` },
  ];
  if (isVip && isOwner) {
    row.push({ text: 'Uncategorize VIP', callback_data: `cc:uncat:${safeKey}` });
  }
  const rows: Array<Array<{ text: string; callback_data: string }>> = [row];
  const rawHmis = String(hmisQuery || queryKey || '').trim();
  if (rawHmis && rawHmis.toUpperCase() !== 'N/A') {
    const safeHmisKey = encodeCallbackPatientKey(rawHmis);
    if (safeHmisKey) {
      rows.push([{ text: '🏥 Fetch HMIS Docs', callback_data: `cc:hmis_q:${safeHmisKey}` }]);
    }
  }
  return { inline_keyboard: rows };
}

export function encodeCallbackPatientKey(raw: string): string {
  // Keep UTF-8 byte length <= 48 bytes so prefix + key stays under Telegram's 64-byte callback_data cap
  const clean = String(raw || '').trim().replace(/\s+/g, ' ');
  let out = '';
  for (const ch of clean) {
    if (Buffer.byteLength(out + ch, 'utf8') > 46) break;
    out += ch;
  }
  return out.trim();
}

// --- 3. ZERO-TOKEN MENU & DIRECT LOOKUP ROUTING ---

export type ZeroTokenMenuAction =
  | 'summary'
  | 'vips'
  | 'vacant'
  | 'or_units'
  | 'reports'
  | 'admin'
  | 'handover'
  | 'myid';

export function matchZeroTokenMenuAction(rawText: string): ZeroTokenMenuAction | null {
  const trimmed = (rawText || '').trim();
  if (!trimmed) return null;
  const cleaned = trimmed
    .replace(/^\/+/, '')
    .replace(/^([a-zA-Z0-9_]+)@[a-zA-Z0-9_]+/, '$1')
    .replace(/[!?.,،؟]+$/g, '')
    .trim();
  const low = cleaned.toLowerCase();
  const norm = normalizeArabicText(cleaned).toLowerCase();

  if (low === 'myid' || low === 'id' || low === 'chatid') return 'myid';
  if (low === 'menu' || low === 'summary' || low === 'kpi' || low === 'kpis' || norm === 'الملخص') {
    return 'summary';
  }
  if (low === 'vips' || low === 'vip' || norm === 'حالات vip' || norm === 'الفي اي بي') {
    return 'vips';
  }
  if (low === 'vacant' || low === 'vacant rooms' || norm === 'الغرف الفاضيه' || norm === 'فاضي') {
    return 'vacant';
  }
  if (low === 'or & units' || low === 'or' || low === 'units' || norm === 'العمليات والوحدات') {
    return 'or_units';
  }
  if (
    low === 'reports' ||
    low === 'sheets' ||
    low === 'sheets & reports' ||
    low === 'sheets and reports' ||
    norm === 'التقارير' ||
    norm === 'الشيتات'
  ) {
    return 'reports';
  }
  if (low === 'admin' || low === 'sync' || norm === 'الادمن') {
    return 'admin';
  }
  if (low === 'handover' || low === 'shift handover' || norm === 'تسليم الشفت' || norm === 'الهاند اوفر') {
    return 'handover';
  }
  return null;
}

/**
 * Detects direct room-number or MRN lookups (e.g. "402", "402 A", "ICU VIP 1", "SICU 3", "215584")
 * so Patient 360° runs in <100ms with 0 LLM tokens.
 */
export function extractDirectPatient360Query(rawText: string): string | null {
  const trimmed = (rawText || '').trim();
  if (!trimmed || trimmed.length > 28) return null;
  const norm = normalizeArabicText(trimmed).replace(/\s+/g, ' ').trim();

  // Pure 5-8 digit MRN
  if (/^\d{5,8}$/.test(norm)) return norm;

  // Pure room/bed identifier: "402", "402 A", "402-A", "room 402", "غرفه 402"
  const roomOnly = norm.match(/^(?:room|bed|غرفه|اوضه)?\s*#?\s*(\d{3}(?:\s*[-/]?\s*[AB12])?)$/i);
  if (roomOnly) return roomOnly[1].toUpperCase();

  // Named unit bed: "ICU VIP 1", "ICU Bed 7", "SICU 3", "CCU 2", "NICU 4", "PICU 1", "VIP Isolation 2"
  const unitBed = norm.match(
    /^((?:icu\s*vip|vip\s*icu|vip\s*isolation|icu\s*bed|icu|sicu|ccu|nicu|picu|er)\s*#?\s*\d{1,2}[AB]?)$/i
  );
  if (unitBed) return unitBed[1].replace(/\s+/g, ' ').trim();

  return null;
}

// --- 4. ZERO-TOKEN CLINICAL ENGLISH FORMATTERS (PRESERVING ARABIC PATIENT NAMES) ---

export function formatPatient360Card(
  lookupData: Record<string, any>,
  query: string
): { text: string; isVip: boolean; primaryName: string; mrn?: string } {
  const inpatientDetails = Array.isArray(lookupData?.inpatientDetails) ? lookupData.inpatientDetails : [];
  const occ = inpatientDetails.length > 0
    ? inpatientDetails
    : Array.isArray(lookupData?.occupancy)
      ? lookupData.occupancy
      : [];
  const los = Array.isArray(lookupData?.los) ? lookupData.los : inpatientDetails;
  const plans = Array.isArray(lookupData?.medicalPlans) ? lookupData.medicalPlans : [];
  const cashDebts = Array.isArray(lookupData?.cashDebts) ? lookupData.cashDebts : [];
  const insuredDebts = Array.isArray(lookupData?.insuredDebts) ? lookupData.insuredDebts : [];
  const orCases = Array.isArray(lookupData?.orCases)
    ? lookupData.orCases
    : Array.isArray(lookupData?.orSchedule)
      ? lookupData.orSchedule
      : [];
  const companions = Array.isArray(lookupData?.companions) ? lookupData.companions : [];
  const vipMatches = Array.isArray(lookupData?.vipMatches) ? lookupData.vipMatches : [];
  const isVip = Boolean(lookupData?.isVipMatch || lookupData?.isVip || vipMatches.length > 0);

  const primary = occ[0] || los[0] || orCases[0] || cashDebts[0] || insuredDebts[0];
  if (!primary) {
    return {
      text: `Patient 360 — No active record found for "${query}".`,
      isVip: false,
      primaryName: query,
    };
  }

  const name = String(primary.name || primary.patientName || query).trim();
  const room = String(primary.room || primary.admittedRoom || primary.orRoom || 'N/A').trim();
  const mrn = String(primary.mrn || los[0]?.mrn || 'N/A').trim();
  const physician = String(primary.physician || primary.doctor || primary.surgeonName || los[0]?.physician || 'N/A').trim();
  const specialty = String(primary.specialty || los[0]?.specialty || 'N/A').trim();
  const contractor = String(primary.contractor || los[0]?.contractor || 'N/A').trim();
  const admissionDate = String(primary.admissionDate || primary.date || los[0]?.admissionDate || '').trim();
  const losVal = los[0]?.los ?? primary.los;
  const alosVal = los[0]?.alos ?? primary.alos;

  const lines: string[] = [
    `Patient 360${isVip ? ' [VIP]' : ''}`,
    `• Name: ${name}`,
    `• Room: ${room} | MRN: ${mrn}`,
    `• Physician: ${physician}`,
    `• Specialty: ${specialty} | Payer: ${contractor}`,
  ];

  if (admissionDate || losVal !== undefined) {
    const losNum = Number(losVal);
    const alosNum = Number(alosVal);
    const exceeds = Number.isFinite(losNum) && Number.isFinite(alosNum) && alosNum > 0 && losNum > alosNum;
    const losPart =
      losVal !== undefined
        ? `LOS: ${losVal}d${alosVal !== undefined ? ` / ALOS: ${alosVal}d` : ''}${exceeds ? ' (EXCEEDING ALOS)' : ''}`
        : '';
    lines.push(`• Admitted: ${admissionDate || 'N/A'}${losPart ? ` | ${losPart}` : ''}`);
  }

  if (plans.length > 0) {
    const p = plans[0];
    const planSummary = String(p.plan || p.medicalPlan || p.recommendation || p.diagnosis || '').trim();
    if (planSummary) {
      lines.push(`• SBAR / Plan: ${planSummary.slice(0, 280)}`);
    }
  } else if (primary.diagnosis) {
    lines.push(`• Diagnosis: ${String(primary.diagnosis).slice(0, 180)}`);
  }

  if (orCases.length > 0) {
    const o = orCases[0];
    lines.push(
      `• OR Today: ${o.operation || 'Scheduled'} (${o.orRoom || 'OR'} ${o.startTime || ''} · ${o.status || 'Scheduled'})`
    );
  }

  if (cashDebts.length > 0) {
    const d = cashDebts[0];
    lines.push(`• Cash Debt: ${d.remaining ?? d.balance ?? d.amount ?? 'Active'}`);
  }
  if (insuredDebts.length > 0) {
    const d = insuredDebts[0];
    lines.push(`• Insured Debt: ${d.remaining ?? d.balance ?? d.amount ?? 'Active'}`);
  }
  if (companions.length > 0) {
    lines.push(`• Companion: ${companions[0].status || companions[0].room || 'Active'}`);
  }

  return {
    text: lines.join('\n'),
    isVip,
    primaryName: name,
    mrn: mrn && mrn !== 'N/A' ? mrn : undefined,
  };
}

export function formatShiftHandoverBrief(params: {
  summary: Record<string, any>;
  vips: Record<string, any>;
  vacant: Record<string, any>;
  orSchedule: Record<string, any>;
  exceedingAlos: Record<string, any>;
  cashDebts: Record<string, any>;
  cairoTimeLabel: string;
}): string {
  const counts = params.summary?.counts || {};
  const admitted = counts.admittedInpatientsCount ?? 0;
  const admissions = counts.todayAdmissions ?? 0;
  const discharges = counts.todayDischarges ?? 0;
  const transfers = counts.transfers ?? 0;
  const dialysis = counts.dialysisSessions ?? 0;
  const totalVacant = params.vacant?.totalVacant ?? params.vacant?.total ?? 0;
  const orTotal = params.orSchedule?.totalCases ?? (params.orSchedule?.items || []).length;
  const exceedingCount = params.exceedingAlos?.total ?? (params.exceedingAlos?.items || []).length;
  const debtCases = counts.cashDebtCases ?? (params.cashDebts?.items || []).length;
  const totalDebt = counts.totalPositiveCashDebt;

  const vipItems: any[] = Array.isArray(params.vips?.items) ? params.vips.items : [];
  const bySpec: Record<string, number> = params.summary?.bySpecialty || {};
  const topSpecs = Object.entries(bySpec)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([k, v]) => `${k}: ${v}`)
    .join(' · ');

  const lines: string[] = [
    `Duty Manager Shift Handover — ${params.cairoTimeLabel}`,
    '',
    `Census & Flow`,
    `• Admitted Inpatients: ${admitted}`,
    `• Vacant Rooms: ${totalVacant}`,
    `• Today: +${admissions} Admissions | -${discharges} Discharges | ${transfers} Transfers`,
    `• OR Cases: ${orTotal} | Dialysis: ${dialysis}`,
    `• Exceeding ALOS: ${exceedingCount} | Cash Debts: ${debtCases}${totalDebt ? ` (${Number(totalDebt).toLocaleString()} EGP)` : ''}`,
  ];

  if (topSpecs) {
    lines.push(`• Top Specialties: ${topSpecs}`);
  }

  lines.push('');
  lines.push(`Active VIP Cases (${vipItems.length})`);
  if (vipItems.length === 0) {
    lines.push('• None currently admitted');
  } else {
    for (const v of vipItems.slice(0, 12)) {
      lines.push(`• ${v.name} — ${v.room || 'N/A'}`);
    }
    if (vipItems.length > 12) {
      lines.push(`• ...and ${vipItems.length - 12} more`);
    }
  }

  const exceedingItems: any[] = Array.isArray(params.exceedingAlos?.items)
    ? params.exceedingAlos.items
    : [];
  if (exceedingItems.length > 0) {
    lines.push('');
    lines.push(`Top Exceeding ALOS`);
    for (const ex of exceedingItems.slice(0, 5)) {
      lines.push(`• ${ex.name} (${ex.room || 'N/A'}) — LOS ${ex.los}d / ALOS ${ex.alos}d`);
    }
  }

  return lines.join('\n');
}

export function formatVacantRoomsBrief(
  vacantData: Record<string, any>,
  floorLabel?: string
): string {
  const byCat: Record<string, string[]> = vacantData?.byCategory || {};
  const total = vacantData?.total ?? vacantData?.totalVacant ?? 0;
  const header = floorLabel
    ? `Vacant Rooms — ${floorLabel} (${total})`
    : `Vacant Rooms (${total})`;
  const lines = [header];
  const entries = Object.entries(byCat).filter(([, rooms]) => Array.isArray(rooms) && rooms.length > 0);
  if (entries.length === 0) {
    lines.push('• No vacant rooms matching this filter.');
  } else {
    for (const [cat, rooms] of entries) {
      lines.push(`• ${cat} (${rooms.length}): ${rooms.join(', ')}`);
    }
  }
  return lines.join('\n');
}

export function formatVipsBrief(vipData: Record<string, any>): {
  text: string;
  keyboard: TelegramInlineKeyboardMarkup;
} {
  const items: any[] = Array.isArray(vipData?.items) ? vipData.items : [];
  const lines = [`Active Admitted VIP Cases (${items.length})`];
  const inlineRows: Array<Array<{ text: string; callback_data: string }>> = [];

  if (items.length === 0) {
    lines.push('• No admitted VIP cases found.');
  } else {
    items.slice(0, 15).forEach((v, idx) => {
      const name = String(v.name || '').trim();
      const room = String(v.room || 'N/A').trim();
      lines.push(`${idx + 1}. ${name} — ${room}`);
      if (idx < 8 && name) {
        const shortLabel = `${room !== 'N/A' ? `${room} · ` : ''}${name.split(/\s+/).slice(0, 2).join(' ')}`;
        const key = encodeCallbackPatientKey(room !== 'N/A' && /\d/.test(room) ? room : name);
        inlineRows.push([{ text: shortLabel, callback_data: `cc:p360:${key}` }]);
      }
    });
    if (items.length > 15) {
      lines.push(`...and ${items.length - 15} more.`);
    }
  }

  inlineRows.push([{ text: 'Refresh VIPs', callback_data: 'cc:vips' }]);
  return { text: lines.join('\n'), keyboard: { inline_keyboard: inlineRows } };
}

export function formatUnitsSectionBrief(
  section: 'or_schedule' | 'opd' | 'cath_lab' | 'endoscopy' | 'dialysis',
  data: Record<string, any>
): string {
  const items: any[] = Array.isArray(data?.items) ? data.items : [];
  if (section === 'or_schedule') {
    const total = data?.totalCases ?? items.length;
    const lines = [`OR Schedule (${total} cases)`];
    if (items.length === 0) {
      lines.push('• No OR cases scheduled.');
    } else {
      for (const o of items.slice(0, 12)) {
        lines.push(
          `• ${o.patientName || o.name || 'Patient'} — ${o.operation || 'Procedure'} (${o.orRoom || 'OR'} ${o.startTime || ''} · ${o.status || 'Scheduled'})`
        );
      }
      if (items.length > 12) lines.push(`• ...and ${items.length - 12} more`);
    }
    return lines.join('\n');
  }

  if (section === 'opd') {
    const total = data?.total ?? items.length;
    const lines = [`OPD Clinics (${total} sessions)`];
    if (items.length === 0) {
      lines.push('• No active OPD clinics loaded.');
    } else {
      for (const c of items.slice(0, 12)) {
        lines.push(
          `• ${c.clinicName || c.specialty || 'Clinic'} — ${c.doctorName || c.physician || 'N/A'} (${c.status || c.shift || 'Active'})`
        );
      }
      if (items.length > 12) lines.push(`• ...and ${items.length - 12} more`);
    }
    return lines.join('\n');
  }

  const titles: Record<string, string> = {
    cath_lab: 'Cath Lab Cases',
    endoscopy: 'Endoscopy Cases',
    dialysis: 'Dialysis Sessions',
  };
  const lines = [`${titles[section] || section} (${data?.total ?? items.length})`];
  if (items.length === 0) {
    lines.push('• None recorded today.');
  } else {
    for (const it of items.slice(0, 12)) {
      lines.push(
        `• ${it.name || it.patientName || 'Patient'} — ${it.room || it.procedure || 'Active'}${it.physician || it.doctor ? ` (${it.physician || it.doctor})` : ''}`
      );
    }
    if (items.length > 12) lines.push(`• ...and ${items.length - 12} more`);
  }
  return lines.join('\n');
}

// --- 5. SERVER-SIDE PNG KPI DASHBOARD CARD (SHARP SVG -> PNG, 0 NEW PACKAGES) ---

function escapeSvg(val: unknown): string {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export async function renderKpiDashboardPng(params: {
  title: string;
  cairoTimeLabel: string;
  admitted: number;
  vacant: number;
  vips: number;
  orCases: number;
  admissions: number;
  discharges: number;
  transfers: number;
  dialysis: number;
  topSpecialties?: Array<[string, number]>;
}): Promise<Buffer | null> {
  try {
    const sharpMod = await import('sharp');
    const sharp = (sharpMod as any).default || sharpMod;

    const specs = (params.topSpecialties || []).slice(0, 4);
    const specRowsSvg = specs
      .map(([name, count], idx) => {
        const y = 325 + idx * 34;
        const barW = Math.min(280, Math.max(24, count * 14));
        return `
          <text x="48" y="${y}" font-family="Arial, Helvetica, sans-serif" font-size="16" fill="#CBD5E1">${escapeSvg(name.slice(0, 26))}</text>
          <rect x="330" y="${y - 14}" width="${barW}" height="16" rx="8" fill="#10B981" />
          <text x="${342 + barW}" y="${y}" font-family="Arial, Helvetica, sans-serif" font-size="16" font-weight="bold" fill="#F8FAFC">${count}</text>
        `;
      })
      .join('');

    const svg = `
      <svg width="800" height="480" viewBox="0 0 800 480" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="#0B1F1B"/>
            <stop offset="100%" stop-color="#132E28"/>
          </linearGradient>
        </defs>
        <rect width="800" height="480" rx="20" fill="url(#bg)"/>
        <rect x="24" y="24" width="752" height="432" rx="16" fill="none" stroke="#1E4A40" stroke-width="1.5"/>

        <text x="48" y="68" font-family="Arial, Helvetica, sans-serif" font-size="24" font-weight="bold" fill="#F8FAFC">${escapeSvg(params.title)}</text>
        <text x="48" y="94" font-family="Arial, Helvetica, sans-serif" font-size="14" fill="#94A3B8">${escapeSvg(params.cairoTimeLabel)} (Africa/Cairo)</text>

        <!-- Row 1 KPI Cards -->
        <rect x="48" y="116" width="166" height="92" rx="12" fill="#16362F" stroke="#1E4A40"/>
        <text x="64" y="146" font-family="Arial, Helvetica, sans-serif" font-size="13" fill="#94A3B8">ADMITTED</text>
        <text x="64" y="190" font-family="Arial, Helvetica, sans-serif" font-size="38" font-weight="bold" fill="#34D399">${params.admitted}</text>

        <rect x="228" y="116" width="166" height="92" rx="12" fill="#16362F" stroke="#1E4A40"/>
        <text x="244" y="146" font-family="Arial, Helvetica, sans-serif" font-size="13" fill="#94A3B8">VACANT ROOMS</text>
        <text x="244" y="190" font-family="Arial, Helvetica, sans-serif" font-size="38" font-weight="bold" fill="#38BDF8">${params.vacant}</text>

        <rect x="408" y="116" width="166" height="92" rx="12" fill="#16362F" stroke="#1E4A40"/>
        <text x="424" y="146" font-family="Arial, Helvetica, sans-serif" font-size="13" fill="#94A3B8">ACTIVE VIPS</text>
        <text x="424" y="190" font-family="Arial, Helvetica, sans-serif" font-size="38" font-weight="bold" fill="#FBBF24">${params.vips}</text>

        <rect x="588" y="116" width="164" height="92" rx="12" fill="#16362F" stroke="#1E4A40"/>
        <text x="604" y="146" font-family="Arial, Helvetica, sans-serif" font-size="13" fill="#94A3B8">OR CASES</text>
        <text x="604" y="190" font-family="Arial, Helvetica, sans-serif" font-size="38" font-weight="bold" fill="#A78BFA">${params.orCases}</text>

        <!-- Row 2 Flow Strip -->
        <rect x="48" y="224" width="704" height="52" rx="10" fill="#102924" stroke="#1E4A40"/>
        <text x="72" y="256" font-family="Arial, Helvetica, sans-serif" font-size="15" fill="#E2E8F0">Admissions: +${params.admissions}    |    Discharges: -${params.discharges}    |    Transfers: ${params.transfers}    |    Dialysis: ${params.dialysis}</text>

        <text x="48" y="300" font-family="Arial, Helvetica, sans-serif" font-size="14" font-weight="bold" fill="#94A3B8">TOP SPECIALTIES</text>
        ${specRowsSvg}
      </svg>
    `;

    return await sharp(Buffer.from(svg)).png().toBuffer();
  } catch (err) {
    console.warn('[TelegramCommandCenter] PNG KPI card render skipped:', (err as any)?.message || err);
    return null;
  }
}

// --- 6. PROACTIVE HEALTH ALERT QUIET HOURS (12 AM - 7 AM CAIRO) & 1H COOLDOWN ---

export const HEALTH_ALERT_COOLDOWN_MS = 60 * 60 * 1000; // 1 hour

const healthAlertState = new Map<string, { active: boolean; lastSentAt: number }>();

export function isInCairoQuietHours(now: Date = new Date()): boolean {
  try {
    const hourStr = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Cairo',
      hour: '2-digit',
      hour12: false,
    }).format(now);
    const hour = Number(hourStr);
    // Quiet hours: 00:00 through 06:59 Africa/Cairo (12 AM - 7 AM)
    return Number.isFinite(hour) && hour >= 0 && hour < 7;
  } catch {
    return false;
  }
}

export function shouldSendHealthAlert(
  alertKey: string,
  now: Date = new Date()
): boolean {
  if (isInCairoQuietHours(now)) return false;
  const nowMs = now.getTime();
  const prev = healthAlertState.get(alertKey);
  if (prev && prev.active && nowMs - prev.lastSentAt < HEALTH_ALERT_COOLDOWN_MS) {
    return false;
  }
  healthAlertState.set(alertKey, { active: true, lastSentAt: nowMs });
  return true;
}

export function checkHealthAlertRecovery(alertKey: string): boolean {
  const prev = healthAlertState.get(alertKey);
  if (prev && prev.active) {
    healthAlertState.set(alertKey, { active: false, lastSentAt: prev.lastSentAt });
    return true;
  }
  return false;
}

export function resetHealthAlertState(): void {
  healthAlertState.clear();
}
