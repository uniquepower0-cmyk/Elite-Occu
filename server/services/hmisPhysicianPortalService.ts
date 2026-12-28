import type { TelegramInlineKeyboardMarkup } from './telegramCommandCenter.js';
import { buildPaginationRow, paginateList, type HmisCrawlerSession } from './hmisCrawlerService.js';

export interface PhysicianPortalPatient {
  patientGuid: string;
  episodeGuid: string;
  conditionGuid?: string;
  mrn: string;
  name: string;
  bed?: string;
  structure?: string;
  isEr?: boolean;
  admissionDate?: string;
  admissionStatus?: string;
  roomCategoryGuid?: string;
}

function isPhysicianErPatient(p: PhysicianPortalPatient): boolean {
  return Boolean(p.isEr) || /\ber\b|emergency|observation|triage|طوارئ/i.test(`${p.structure || ''} ${p.bed || ''} ${p.admissionStatus || ''}`);
}

export interface PhysicianLookupOption {
  id: string;
  name: string;
}

export interface PhysicianOrderButton {
  kind: 'lab' | 'rad';
  orderGuid: string;
  seqId?: string;
  label: string;
  date?: string;
  hasReport?: boolean;
}

export type PhysicianSectionKey =
  | 'overview'
  | 'vitals'
  | 'financial'
  | 'latest_note'
  | 'allergies_dx'
  | 'meds'
  | 'notes'
  | 'orders'
  | 'attachments';

export const PHYSICIAN_SECTION_LABELS: Record<PhysicianSectionKey, string> = {
  overview: '📋 Clinical Overview',
  vitals: '💓 Vital Signs',
  financial: '💰 Financial Overview',
  latest_note: '📝 Latest Progress Note',
  allergies_dx: '⚠️ Allergies & Dx',
  meds: '💊 Active Meds',
  notes: '📝 Progress Notes',
  orders: '🧪 Orders (Lab/Rad/Surg)',
  attachments: '📎 Attachments',
};

function getPpData(session: HmisCrawlerSession): Record<string, any> {
  return (session.portalData && typeof session.portalData === 'object' ? session.portalData : {}) as Record<string, any>;
}

const PRIORITY_DISCHARGE_REASON_IDS = [
  'normaldischarge',
  'transfertoanotherfacility',
  'dama financial',
  'dama personal',
  'death',
  'home care',
  'refer to opd',
  'wrongadmission',
];

export function sortDischargeReasonsWithPriority(
  reasons: PhysicianLookupOption[]
): PhysicianLookupOption[] {
  const rank = (r: PhysicianLookupOption): number => {
    const idLow = String(r.id || '').trim().toLowerCase();
    const nmLow = String(r.name || '').trim().toLowerCase();
    const idxId = PRIORITY_DISCHARGE_REASON_IDS.indexOf(idLow);
    if (idxId >= 0) return idxId;
    if (nmLow.includes('normal discharge')) return 0;
    const idxNm = PRIORITY_DISCHARGE_REASON_IDS.indexOf(nmLow);
    if (idxNm >= 0) return idxNm;
    return 999;
  };
  return [...reasons].sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra - rb;
    return a.name.localeCompare(b.name);
  });
}

export function buildPhysicianPatientListView(
  session: HmisCrawlerSession,
  requestedPage = 0
): { text: string; replyMarkup: TelegramInlineKeyboardMarkup } {
  const sid = session.sessionId;
  const pp = getPpData(session);
  const patients: PhysicianPortalPatient[] = Array.isArray(pp.patients) ? pp.patients : [];
  const searchNote = pp.search ? `\n• Filter: "${pp.search}"` : '';
  const { slice, page, totalPages } = paginateList(patients, requestedPage, 12);
  const pageNote = totalPages > 1 ? ` · Page ${page + 1}/${totalPages}` : '';
  const lines = [
    `🩺 HMIS Physician Portal (${patients.length} patient${patients.length === 1 ? '' : 's'}${pageNote})${searchNote}`,
    patients.length > 0
      ? 'Tap a patient to open their Physician Portal clinical hub:'
      : 'No patients matched. Tap Search to look up any patient by Name or MRN.',
  ];
  const rows: Array<Array<{ text: string; callback_data: string }>> = [];
  slice.forEach(({ item: p, origIdx }) => {
    const isEr = isPhysicianErPatient(p);
    const prefix = p.bed ? `${isEr ? 'ER ' : ''}🛏 ${p.bed.slice(0, 10)} — ` : (isEr ? 'ER — ' : '');
    const label = `${prefix}${(p.name || p.mrn || 'Patient').slice(0, 24)}`;
    rows.push([{ text: label, callback_data: `cc:pp_p:${sid}:${origIdx}` }]);
  });
  const navRow = buildPaginationRow(`cc:pp_pg:${sid}`, page, totalPages);
  if (navRow) rows.push(navRow);
  rows.push([
    { text: '🔎 Search Name/MRN', callback_data: `cc:pp_s:${sid}` },
    { text: '🔄 Active Inpatients', callback_data: `cc:pp_r:${sid}` },
  ]);
  rows.push([{ text: '❌ Close', callback_data: `cc:pp_x:${sid}` }]);
  return { text: lines.join('\n'), replyMarkup: { inline_keyboard: rows } };
}

export function getPhysicianAllowedDischargeButton(
  admissionStatus?: string
): 'insert' | 'cancel' | 'cancel_financial' {
  const st = String(admissionStatus || '').trim().toLowerCase();
  if (st === 'financialdischarge') return 'cancel_financial';
  if (st === 'medicaldischarge') return 'cancel';
  return 'insert';
}

export function buildPhysicianPatientHubView(
  session: HmisCrawlerSession
): { text: string; replyMarkup: TelegramInlineKeyboardMarkup } {
  const sid = session.sessionId;
  const pp = getPpData(session);
  const p: PhysicianPortalPatient | undefined = pp.selectedPatient;
  if (!p) {
    return buildPhysicianPatientListView(session);
  }
  const dischargeBtnKind = getPhysicianAllowedDischargeButton(p.admissionStatus);
  const dischargeRow: Array<{ text: string; callback_data: string }> =
    dischargeBtnKind === 'cancel_financial'
      ? [{ text: '↩️ Cancel Financial Discharge', callback_data: `cc:pp_df:${sid}` }]
      : dischargeBtnKind === 'cancel'
      ? [{ text: '↩️ Cancel Medical Discharge', callback_data: `cc:pp_dc:${sid}` }]
      : [{ text: '🏥 Medical Discharge', callback_data: `cc:pp_do:${sid}` }];

  const isEr = isPhysicianErPatient(p);
  const bedLabel = p.bed ? `${isEr ? 'ER ' : ''}${p.bed}` : (isEr ? 'ER' : '');
  const lines = [
    `🩺 Physician Portal — ${p.name || 'Patient'}`,
    `• MRN: ${p.mrn || 'N/A'}${bedLabel ? ` | ${p.bed ? 'Bed: ' : 'Location: '}${bedLabel}` : ''}`,
    ...(p.structure ? [`• Unit: ${p.structure}`] : []),
    ...(p.admissionStatus ? [`• Status: ${p.admissionStatus}`] : []),
    ...(p.admissionDate ? [`• Admitted: ${p.admissionDate.replace('T', ' ').split('.')[0]}`] : []),
    '',
    'Select a clinical view or action:',
  ];
  const rows: Array<Array<{ text: string; callback_data: string }>> = [
    [
      { text: '📋 Overview', callback_data: `cc:pp_sec:${sid}:overview` },
      { text: '💓 Vitals', callback_data: `cc:pp_sec:${sid}:vitals` },
    ],
    [
      { text: '💰 Financial Overview', callback_data: `cc:pp_sec:${sid}:financial` },
      { text: '📝 Latest Note', callback_data: `cc:pp_sec:${sid}:latest_note` },
    ],
    [
      { text: '⚠️ Allergies & Dx', callback_data: `cc:pp_sec:${sid}:allergies_dx` },
      { text: '💊 Active Meds', callback_data: `cc:pp_sec:${sid}:meds` },
    ],
    [
      { text: '📝 Progress Notes', callback_data: `cc:pp_sec:${sid}:notes` },
      { text: '🧪 Orders', callback_data: `cc:pp_sec:${sid}:orders` },
    ],
    [
      { text: '📎 Attachments', callback_data: `cc:pp_sec:${sid}:attachments` },
    ],
    [
      { text: '✍️ Add Progress Note', callback_data: `cc:pp_note:${sid}` },
      { text: '📨 Consultation', callback_data: `cc:pp_cons:${sid}` },
    ],
    dischargeRow,
    [
      { text: '⬅️ Patients', callback_data: `cc:pp_b:${sid}` },
      { text: '❌ Close', callback_data: `cc:pp_x:${sid}` },
    ],
  ];
  return { text: lines.join('\n'), replyMarkup: { inline_keyboard: rows } };
}

export function buildPhysicianSectionView(
  sessionId: string,
  patient: PhysicianPortalPatient,
  sectionKey: PhysicianSectionKey,
  bodyText: string,
  orderButtons?: PhysicianOrderButton[]
): { text: string; replyMarkup: TelegramInlineKeyboardMarkup } {
  const title = PHYSICIAN_SECTION_LABELS[sectionKey] || sectionKey;
  const isEr = isPhysicianErPatient(patient);
  const locPart = patient.bed ? ` | ${isEr ? 'ER ' : ''}${patient.bed}` : (isEr ? ' | ER' : '');
  const header = `🩺 ${title}\n• ${patient.name || 'Patient'} | MRN: ${patient.mrn || 'N/A'}${locPart}\n`;
  const trimmedBody = (bodyText || 'No records found.').slice(0, 3400);
  const rows: Array<Array<{ text: string; callback_data: string }>> = [];
  if (sectionKey === 'orders' && Array.isArray(orderButtons) && orderButtons.length > 0) {
    orderButtons.slice(0, 30).forEach((btn, idx) => {
      const icon = btn.kind === 'rad' ? '🩻' : '🧪';
      const dtShort = btn.date ? ` · ${String(btn.date).slice(5, 10)}` : '';
      const cleanLbl = String(btn.label || (btn.kind === 'rad' ? 'Radiology' : 'Lab')).trim();
      const maxLen = Math.max(12, 46 - dtShort.length);
      const shortLbl = cleanLbl.length > maxLen ? `${cleanLbl.slice(0, maxLen - 1)}…` : cleanLbl;
      rows.push([{ text: `${icon} ${shortLbl}${dtShort}`, callback_data: `cc:pp_oh:${sessionId}:${idx}` }]);
    });
  }
  rows.push([
    { text: '🔄 Refresh', callback_data: `cc:pp_sec:${sessionId}:${sectionKey}` },
    { text: '⬅️ Patient Hub', callback_data: `cc:pp_hub:${sessionId}` },
  ]);
  rows.push([{ text: '❌ Close', callback_data: `cc:pp_x:${sessionId}` }]);
  return {
    text: `${header}\n${trimmedBody}`,
    replyMarkup: { inline_keyboard: rows },
  };
}

export function buildPhysicianDischargeReasonView(
  session: HmisCrawlerSession,
  requestedPage = 0
): { text: string; replyMarkup: TelegramInlineKeyboardMarkup } {
  const sid = session.sessionId;
  const pp = getPpData(session);
  const p: PhysicianPortalPatient | undefined = pp.selectedPatient;
  const rawReasons: PhysicianLookupOption[] = Array.isArray(pp.dischargeReasons) ? pp.dischargeReasons : [];
  if (!p) return buildPhysicianPatientListView(session);
  const filterQ = String(pp.reasonFilter || '').trim().toLowerCase();
  const indexed = rawReasons
    .map((item, origIdx) => ({ item, origIdx }))
    .filter(({ item }) => !filterQ || item.name.toLowerCase().includes(filterQ) || item.id.toLowerCase().includes(filterQ));
  const { slice, page, totalPages } = paginateList(indexed, requestedPage, 12);
  const rows: Array<Array<{ text: string; callback_data: string }>> = [];
  for (let i = 0; i < slice.length; i += 2) {
    const a = slice[i].item;
    const pair = [{ text: a.item.name.slice(0, 24), callback_data: `cc:pp_dor:${sid}:${a.origIdx}` }];
    if (i + 1 < slice.length) {
      const b = slice[i + 1].item;
      pair.push({ text: b.item.name.slice(0, 24), callback_data: `cc:pp_dor:${sid}:${b.origIdx}` });
    }
    rows.push(pair);
  }
  const navRow = buildPaginationRow(`cc:pp_dop:${sid}`, page, totalPages);
  if (navRow) rows.push(navRow);
  rows.push(
    filterQ
      ? [
          { text: '🔎 Filter Reason', callback_data: `cc:pp_dos:${sid}` },
          { text: '🧹 Clear Filter', callback_data: `cc:pp_doclr:${sid}` },
        ]
      : [{ text: '🔎 Filter Reason', callback_data: `cc:pp_dos:${sid}` }]
  );
  rows.push([
    { text: '⬅️ Patient Hub', callback_data: `cc:pp_hub:${sid}` },
    { text: '❌ Cancel', callback_data: `cc:pp_x:${sid}` },
  ]);
  const filterNote = filterQ ? `\n• Filter: "${pp.reasonFilter}" (${indexed.length}/${rawReasons.length})` : ` (${rawReasons.length} causes)`;
  const pageNote = totalPages > 1 ? ` · Page ${page + 1}/${totalPages}` : '';
  return {
    text: `🏥 Medical Discharge Order — ${p.name} (${p.mrn})${filterNote}${pageNote}\nSelect Discharge Reason:`,
    replyMarkup: { inline_keyboard: rows },
  };
}

export function buildPhysicianDischargeConfirmView(
  session: HmisCrawlerSession
): { text: string; replyMarkup: TelegramInlineKeyboardMarkup } {
  const sid = session.sessionId;
  const pp = getPpData(session);
  const p: PhysicianPortalPatient | undefined = pp.selectedPatient;
  if (!p) return buildPhysicianPatientListView(session);
  const mode =
    pp.dischargeMode === 'cancel_financial'
      ? 'cancel_financial'
      : pp.dischargeMode === 'cancel'
      ? 'cancel'
      : 'insert';
  const reasonName = pp.selectedDischargeReason?.name || 'Routine';
  const text =
    mode === 'cancel_financial'
      ? [
          `⚠️ Confirm Cancel Financial Discharge`,
          `• Patient: ${p.name} | MRN: ${p.mrn}${p.bed ? ` | Bed: ${p.bed}` : ''}`,
          '',
          'This cancels the Financial Discharge order in HMIS.',
        ].join('\n')
      : mode === 'cancel'
      ? [
          `⚠️ Confirm Cancel Medical Discharge Order`,
          `• Patient: ${p.name} | MRN: ${p.mrn}${p.bed ? ` | Bed: ${p.bed}` : ''}`,
          '',
          'This cancels the pending Physician Medical Discharge order in HMIS.',
        ].join('\n')
      : [
          `⚠️ Confirm Insert Medical Discharge Order`,
          `• Patient: ${p.name} | MRN: ${p.mrn}${p.bed ? ` | Bed: ${p.bed}` : ''}`,
          `• Discharge Reason: ${reasonName}`,
          '',
          'This submits a live Medical Discharge Order in HMIS Physician Portal.',
        ].join('\n');
  return {
    text,
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '✅ Confirm', callback_data: `cc:pp_doc:${sid}:${mode}` },
          { text: '⬅️ Back', callback_data: `cc:pp_hub:${sid}` },
        ],
        [{ text: '❌ Cancel', callback_data: `cc:pp_x:${sid}` }],
      ],
    },
  };
}

export function buildPhysicianNoteConfirmView(
  session: HmisCrawlerSession
): { text: string; replyMarkup: TelegramInlineKeyboardMarkup } {
  const sid = session.sessionId;
  const pp = getPpData(session);
  const p: PhysicianPortalPatient | undefined = pp.selectedPatient;
  if (!p) return buildPhysicianPatientListView(session);
  const text = [
    `⚠️ Confirm Save Progress Note`,
    `• Patient: ${p.name} | MRN: ${p.mrn}${p.bed ? ` | Bed: ${p.bed}` : ''}`,
    `• Note:\n${String(pp.pendingNote || '').slice(0, 800)}`,
  ].join('\n');
  return {
    text,
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '✅ Save Note to HMIS', callback_data: `cc:pp_nc:${sid}` },
          { text: '✏️ Edit Note', callback_data: `cc:pp_note:${sid}` },
        ],
        [{ text: '❌ Cancel', callback_data: `cc:pp_hub:${sid}` }],
      ],
    },
  };
}

export function buildPhysicianConsultSpecialtyView(
  session: HmisCrawlerSession,
  requestedPage = 0
): { text: string; replyMarkup: TelegramInlineKeyboardMarkup } {
  const sid = session.sessionId;
  const pp = getPpData(session);
  const p: PhysicianPortalPatient | undefined = pp.selectedPatient;
  const rawSpecs: PhysicianLookupOption[] = Array.isArray(pp.specialties) ? pp.specialties : [];
  if (!p) return buildPhysicianPatientListView(session);
  const filterQ = String(pp.specFilter || '').trim().toLowerCase();
  const indexed = rawSpecs
    .map((item, origIdx) => ({ item, origIdx }))
    .filter(({ item }) => !filterQ || item.name.toLowerCase().includes(filterQ));
  const { slice, page, totalPages } = paginateList(indexed, requestedPage, 12);
  const rows: Array<Array<{ text: string; callback_data: string }>> = [];
  for (let i = 0; i < slice.length; i += 2) {
    const a = slice[i].item;
    const pair = [{ text: a.item.name.slice(0, 24), callback_data: `cc:pp_cs:${sid}:${a.origIdx}` }];
    if (i + 1 < slice.length) {
      const b = slice[i + 1].item;
      pair.push({ text: b.item.name.slice(0, 24), callback_data: `cc:pp_cs:${sid}:${b.origIdx}` });
    }
    rows.push(pair);
  }
  const navRow = buildPaginationRow(`cc:pp_csp:${sid}`, page, totalPages);
  if (navRow) rows.push(navRow);
  rows.push(
    filterQ
      ? [
          { text: '🔎 Filter Specialty', callback_data: `cc:pp_css:${sid}` },
          { text: '🧹 Clear Filter', callback_data: `cc:pp_csclr:${sid}` },
        ]
      : [{ text: '🔎 Filter Specialty', callback_data: `cc:pp_css:${sid}` }]
  );
  rows.push([
    { text: '⬅️ Patient Hub', callback_data: `cc:pp_hub:${sid}` },
    { text: '❌ Cancel', callback_data: `cc:pp_x:${sid}` },
  ]);
  const filterNote = filterQ ? `\n• Filter: "${pp.specFilter}" (${indexed.length}/${rawSpecs.length})` : ` (${rawSpecs.length})`;
  const pageNote = totalPages > 1 ? ` · Page ${page + 1}/${totalPages}` : '';
  return {
    text: `📨 Consultation Request — ${p.name} (${p.mrn})${filterNote}${pageNote}\nSelect Target Specialty:`,
    replyMarkup: { inline_keyboard: rows },
  };
}

export function buildPhysicianConsultConfirmView(
  session: HmisCrawlerSession
): { text: string; replyMarkup: TelegramInlineKeyboardMarkup } {
  const sid = session.sessionId;
  const pp = getPpData(session);
  const p: PhysicianPortalPatient | undefined = pp.selectedPatient;
  if (!p) return buildPhysicianPatientListView(session);
  const specName = pp.selectedSpecialty?.name || 'Specialty';
  const reason = String(pp.pendingConsultText || '').slice(0, 600);
  const text = [
    `⚠️ Confirm Consultation Request`,
    `• Patient: ${p.name} | MRN: ${p.mrn}${p.bed ? ` | Bed: ${p.bed}` : ''}`,
    `• Target Specialty: ${specName}`,
    `• Consultation For:\n${reason}`,
  ].join('\n');
  return {
    text,
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '✅ Send Consultation', callback_data: `cc:pp_cc:${sid}` },
          { text: '⬅️ Back', callback_data: `cc:pp_hub:${sid}` },
        ],
        [{ text: '❌ Cancel', callback_data: `cc:pp_x:${sid}` }],
      ],
    },
  };
}
