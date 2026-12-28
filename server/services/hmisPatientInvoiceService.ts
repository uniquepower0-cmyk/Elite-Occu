import type { TelegramInlineKeyboardMarkup } from './telegramCommandCenter.js';
import { buildPaginationRow, paginateList, type HmisCrawlerSession } from './hmisCrawlerService.js';

export interface PatientInvoiceSummary {
  invoiceGuid: string;
  episodeGuid: string;
  patientGuid: string;
  invoiceNo?: string;
  mrn: string;
  patientName: string;
  bed?: string;
  structure?: string;
  isAdmitted?: boolean;
  isEr?: boolean;
  status?: string;
  visitTypeGuid?: string;
  medicalEntityGuid?: string;
  contractor?: string;
  totalAmount?: number;
  patientShare?: number;
  remaining?: number;
  date?: string;
}

function isInvoiceEr(inv: PatientInvoiceSummary): boolean {
  return Boolean(inv.isEr) || /\ber\b|emergency|observation|triage|طوارئ/i.test(`${inv.structure || ''} ${inv.bed || ''} ${inv.visitTypeGuid || ''}`);
}

function isInvoiceAdmitted(inv: PatientInvoiceSummary): boolean {
  return inv.isAdmitted !== undefined ? Boolean(inv.isAdmitted) : Boolean(inv.bed);
}

export function buildInvoiceModePickerView(
  sessionId: string
): { text: string; replyMarkup: TelegramInlineKeyboardMarkup } {
  return {
    text: [
      '💳 HMIS Patient Invoices',
      'Choose which invoice list to open or search directly:',
    ].join('\n'),
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '📂 Open Invoices', callback_data: `cc:pi_mode:${sessionId}:open` },
          { text: '⏳ Pending Invoices', callback_data: `cc:pi_mode:${sessionId}:pending` },
        ],
        [
          { text: '🔎 Search Name / MRN / Inv#', callback_data: `cc:pi_s:${sessionId}` },
        ],
        [{ text: '❌ Close', callback_data: `cc:pi_x:${sessionId}` }],
      ],
    },
  };
}

export type InvoiceSectionKey =
  | 'summary'
  | 'payments'
  | 'discounts'
  | 'non_reviewed'
  | 'log'
  | 'print_html';

export type InvoiceWriteAction =
  | 'approve'
  | 'close'
  | 'reopen'
  | 'accountant'
  | 'full_recalc'
  | 'partial_recalc';

export type InvoiceBatchAction = 'full_recalc' | 'partial_recalc' | 'close';

export const INVOICE_BATCH_ACTIONS: ReadonlyArray<InvoiceBatchAction> = [
  'full_recalc',
  'partial_recalc',
  'close',
];

export const INVOICE_SECTION_LABELS: Record<InvoiceSectionKey, string> = {
  summary: '💰 Summary & Balance',
  payments: '💳 Payment History',
  discounts: '🏷 Discounts & Packages',
  non_reviewed: '🔎 Non-Reviewed / Approvals',
  log: '📜 Invoice Log',
  print_html: '🖨 Print HTML Invoice',
};

export const INVOICE_ACTION_LABELS: Record<InvoiceWriteAction, string> = {
  approve: '✅ Approve Invoice',
  close: '🔒 Close Invoice',
  reopen: '🔓 Reopen Invoice',
  accountant: '🧾 Accountant Apply Action',
  full_recalc: '🔄 Full Recalculate',
  partial_recalc: '⚡ Partial Recalculate',
};

function getPiData(session: HmisCrawlerSession): Record<string, any> {
  return (session.portalData && typeof session.portalData === 'object' ? session.portalData : {}) as Record<string, any>;
}

export function buildInvoiceListView(
  session: HmisCrawlerSession,
  requestedPage?: number
): { text: string; replyMarkup: TelegramInlineKeyboardMarkup } {
  const sid = session.sessionId;
  const pi = getPiData(session);
  const invoices: PatientInvoiceSummary[] = Array.isArray(pi.invoices) ? pi.invoices : [];
  const listMode = String(pi.listMode || (pi.search ? 'search' : 'pending'));
  const multiMode = Boolean(pi.piMultiMode);
  const selectedSet = new Set<number>(
    Array.isArray(pi.piSelectedIndices)
      ? pi.piSelectedIndices.filter((n: unknown) => typeof n === 'number' && n >= 0 && n < invoices.length)
      : []
  );
  const modeLabel = pi.search
    ? `Search: "${pi.search}"`
    : listMode === 'open'
    ? 'Open Invoices'
    : 'Pending Invoices';
  const admCount = invoices.filter((x) => isInvoiceAdmitted(x)).length;
  const outCount = invoices.length - admCount;
  const pageReq = requestedPage !== undefined ? requestedPage : Number(pi.piPage) || 0;
  const { slice, page, totalPages } = paginateList(invoices, pageReq, 12);
  const pageNote = totalPages > 1 ? ` · Page ${page + 1}/${totalPages}` : '';
  const countsLine = invoices.length > 0 ? `• Admitted: ${admCount} · Out: ${outCount}` : '';
  const hintLine =
    invoices.length === 0
      ? 'No invoices found. Switch between Open/Pending or tap Search.'
      : multiMode
      ? `• Multi-Select ON — ${selectedSet.size} selected. Tap invoices to toggle, then pick an action:`
      : 'Tap an invoice to view details or run actions:';
  const lines = [
    `💳 HMIS Patient Invoices — ${modeLabel} (${invoices.length}${pageNote})`,
    ...(countsLine ? [countsLine] : []),
    hintLine,
  ];
  const rows: Array<Array<{ text: string; callback_data: string }>> = [];
  slice.forEach(({ item: inv, origIdx }) => {
    const isEr = isInvoiceEr(inv);
    const isAdm = isInvoiceAdmitted(inv);
    let prefix: string;
    if (isAdm) {
      prefix = inv.bed
        ? `${isEr ? 'ER ' : ''}🛏 ${inv.bed.slice(0, 10)}`
        : (isEr ? 'ER' : (inv.invoiceNo ? `#${inv.invoiceNo}` : inv.mrn || 'Inv'));
    } else {
      prefix = isEr
        ? `ER Out${inv.invoiceNo ? ` #${inv.invoiceNo}` : ''}`
        : `Out${inv.invoiceNo ? ` #${inv.invoiceNo}` : ''}`;
    }
    const nm = (inv.patientName || inv.mrn || 'Patient').slice(0, multiMode ? 20 : 22);
    if (multiMode) {
      const box = selectedSet.has(origIdx) ? '☑️' : '⬜';
      rows.push([{ text: `${box} ${prefix} — ${nm}`, callback_data: `cc:pi_tg:${sid}:${origIdx}` }]);
    } else {
      rows.push([{ text: `${prefix} — ${nm}`, callback_data: `cc:pi_i:${sid}:${origIdx}` }]);
    }
  });
  const navRow = buildPaginationRow(`cc:pi_pg:${sid}`, page, totalPages);
  if (navRow) rows.push(navRow);

  if (multiMode && invoices.length > 0) {
    const selControls: Array<{ text: string; callback_data: string }> = [];
    if (listMode === 'open') {
      selControls.push({ text: `✅ Select All (${invoices.length})`, callback_data: `cc:pi_sa:${sid}` });
    }
    selControls.push({ text: '✅ Select Page', callback_data: `cc:pi_sp:${sid}:${page}` });
    if (selectedSet.size > 0) {
      selControls.push({ text: `🧹 Clear (${selectedSet.size})`, callback_data: `cc:pi_cl:${sid}` });
    }
    rows.push(selControls);

    if (selectedSet.size > 0) {
      const n = selectedSet.size;
      rows.push([
        { text: `🔄 Full Recalc (${n})`, callback_data: `cc:pi_ba:${sid}:full_recalc` },
        { text: `⚡ Partial Recalc (${n})`, callback_data: `cc:pi_ba:${sid}:partial_recalc` },
      ]);
      rows.push([
        { text: `🔒 Close Invoices (${n})`, callback_data: `cc:pi_ba:${sid}:close` },
      ]);
    }
  }

  if (invoices.length > 0) {
    rows.push([
      {
        text: multiMode ? `☑️ Multi-Select: ON (${selectedSet.size})` : '☑️ Multi-Select',
        callback_data: `cc:pi_mm:${sid}`,
      },
    ]);
  }
  rows.push([
    { text: listMode === 'open' ? '📂 Open ✓' : '📂 Open Invoices', callback_data: `cc:pi_mode:${sid}:open` },
    { text: listMode === 'pending' ? '⏳ Pending ✓' : '⏳ Pending Invoices', callback_data: `cc:pi_mode:${sid}:pending` },
  ]);
  rows.push([
    { text: '🔎 Search Name/MRN/Inv#', callback_data: `cc:pi_s:${sid}` },
    { text: '❌ Close', callback_data: `cc:pi_x:${sid}` },
  ]);
  return { text: lines.join('\n'), replyMarkup: { inline_keyboard: rows } };
}

export function buildInvoiceHubView(
  session: HmisCrawlerSession
): { text: string; replyMarkup: TelegramInlineKeyboardMarkup } {
  const sid = session.sessionId;
  const pi = getPiData(session);
  const inv: PatientInvoiceSummary | undefined = pi.selectedInvoice;
  if (!inv) {
    return buildInvoiceListView(session);
  }
  const isEr = isInvoiceEr(inv);
  const isAdm = isInvoiceAdmitted(inv);
  const locationLine = inv.bed
    ? `• ${isEr ? 'Location: ER — ' : 'Bed: '}${inv.bed}${inv.structure ? ` (${inv.structure})` : ''}`
    : isEr
    ? '• Location: ER'
    : !isAdm
    ? '• Admission: Out (Not Admitted)'
    : '';
  const lines = [
    `💳 Patient Invoice — ${inv.patientName || 'Patient'}`,
    `• MRN: ${inv.mrn || 'N/A'}${inv.invoiceNo ? ` | Inv#: ${inv.invoiceNo}` : ''}`,
    ...(locationLine ? [locationLine] : []),
    ...(inv.status ? [`• Status: ${inv.status}`] : []),
    ...(inv.contractor ? [`• Contractor: ${inv.contractor}`] : []),
    ...(inv.totalAmount ? [`• Net Total: ${Number(inv.totalAmount).toLocaleString()} EGP`] : []),
    ...(inv.remaining ? [`• Remaining: ${Number(inv.remaining).toLocaleString()} EGP`] : []),
    '',
    'Select a financial view or action:',
  ];
  const rows: Array<Array<{ text: string; callback_data: string }>> = [
    [
      { text: '💰 Summary & Balance', callback_data: `cc:pi_sec:${sid}:summary` },
      { text: '💳 Payments', callback_data: `cc:pi_sec:${sid}:payments` },
    ],
    [
      { text: '🏷 Discounts & Pkg', callback_data: `cc:pi_sec:${sid}:discounts` },
      { text: '🔎 Non-Reviewed', callback_data: `cc:pi_sec:${sid}:non_reviewed` },
    ],
    [
      { text: '📜 Invoice Log', callback_data: `cc:pi_sec:${sid}:log` },
      { text: '🖨 Print HTML', callback_data: `cc:pi_sec:${sid}:print_html` },
    ],
    [
      { text: '✅ Approve', callback_data: `cc:pi_act:${sid}:approve` },
      { text: '🔒 Close', callback_data: `cc:pi_act:${sid}:close` },
      { text: '🔓 Reopen', callback_data: `cc:pi_act:${sid}:reopen` },
    ],
    [
      { text: '🧾 Accountant Action', callback_data: `cc:pi_act:${sid}:accountant` },
      { text: '📝 Add Note', callback_data: `cc:pi_note:${sid}` },
    ],
    [
      { text: '🔄 Full Recalc', callback_data: `cc:pi_act:${sid}:full_recalc` },
      { text: '⚡ Partial Recalc', callback_data: `cc:pi_act:${sid}:partial_recalc` },
    ],
    [
      { text: '⬅️ Invoices', callback_data: `cc:pi_b:${sid}` },
      { text: '❌ Close', callback_data: `cc:pi_x:${sid}` },
    ],
  ];
  return { text: lines.join('\n'), replyMarkup: { inline_keyboard: rows } };
}

export function buildInvoiceSectionView(
  sessionId: string,
  inv: PatientInvoiceSummary,
  sectionKey: InvoiceSectionKey,
  bodyText: string
): { text: string; replyMarkup: TelegramInlineKeyboardMarkup } {
  const title = INVOICE_SECTION_LABELS[sectionKey] || sectionKey;
  const isEr = isInvoiceEr(inv);
  const isAdm = isInvoiceAdmitted(inv);
  const bedPart = inv.bed
    ? ` | ${isEr ? 'ER ' : ''}🛏 ${inv.bed}`
    : isEr
    ? ' | ER'
    : !isAdm
    ? ' | Out'
    : '';
  const header = `💳 ${title}\n• ${inv.patientName || 'Patient'} | MRN: ${inv.mrn || 'N/A'}${bedPart}${inv.invoiceNo ? ` | #${inv.invoiceNo}` : ''}\n`;
  const trimmed = (bodyText || 'No records found.').slice(0, 3400);
  return {
    text: `${header}\n${trimmed}`,
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '🔄 Refresh', callback_data: `cc:pi_sec:${sessionId}:${sectionKey}` },
          { text: '⬅️ Invoice Hub', callback_data: `cc:pi_hub:${sessionId}` },
        ],
        [{ text: '❌ Close', callback_data: `cc:pi_x:${sessionId}` }],
      ],
    },
  };
}

export function buildInvoiceActionConfirmView(
  session: HmisCrawlerSession
): { text: string; replyMarkup: TelegramInlineKeyboardMarkup } {
  const sid = session.sessionId;
  const pi = getPiData(session);
  const inv: PatientInvoiceSummary | undefined = pi.selectedInvoice;
  const act = pi.pendingAction as InvoiceWriteAction | undefined;
  if (!inv || !act || !(act in INVOICE_ACTION_LABELS)) {
    return buildInvoiceListView(session);
  }
  const label = INVOICE_ACTION_LABELS[act];
  const text = [
    `⚠️ Confirm ${label}`,
    `• Patient: ${inv.patientName || 'Patient'} | MRN: ${inv.mrn || 'N/A'}`,
    ...(inv.invoiceNo ? [`• Invoice #: ${inv.invoiceNo}`] : []),
    ...(inv.status ? [`• Current Status: ${inv.status}`] : []),
    '',
    'This executes immediately on live HMIS Billing.',
  ].join('\n');
  return {
    text,
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '✅ Confirm', callback_data: `cc:pi_go:${sid}:${act}` },
          { text: '⬅️ Back', callback_data: `cc:pi_hub:${sid}` },
        ],
        [{ text: '❌ Cancel', callback_data: `cc:pi_x:${sid}` }],
      ],
    },
  };
}

export function buildInvoiceBatchConfirmView(
  session: HmisCrawlerSession
): { text: string; replyMarkup: TelegramInlineKeyboardMarkup } {
  const sid = session.sessionId;
  const pi = getPiData(session);
  const invoices: PatientInvoiceSummary[] = Array.isArray(pi.invoices) ? pi.invoices : [];
  const indices: number[] = Array.isArray(pi.piSelectedIndices)
    ? pi.piSelectedIndices.filter((n: unknown) => typeof n === 'number' && n >= 0 && n < invoices.length)
    : [];
  const act = pi.pendingBatchAction as InvoiceBatchAction | undefined;
  if (!indices.length || !act || !INVOICE_BATCH_ACTIONS.includes(act)) {
    return buildInvoiceListView(session);
  }
  const label = INVOICE_ACTION_LABELS[act];
  const lines = [
    `⚠️ Confirm Batch ${label} (${indices.length} invoice${indices.length === 1 ? '' : 's'})`,
    '',
  ];
  indices.slice(0, 15).forEach((idx, i) => {
    const inv = invoices[idx];
    const loc = inv.bed || (isInvoiceEr(inv) ? 'ER' : 'Out');
    const invPart = inv.invoiceNo ? ` #${inv.invoiceNo}` : '';
    lines.push(`${i + 1}. ${loc}${invPart} — ${inv.patientName || 'Patient'} (${inv.mrn || 'N/A'})`);
  });
  if (indices.length > 15) {
    lines.push(`…and ${indices.length - 15} more invoice${indices.length - 15 === 1 ? '' : 's'}`);
  }
  lines.push('', `This executes live in HMIS Billing for all ${indices.length} selected invoice${indices.length === 1 ? '' : 's'}.`);
  return {
    text: lines.join('\n'),
    replyMarkup: {
      inline_keyboard: [
        [
          { text: `✅ Confirm (${indices.length})`, callback_data: `cc:pi_bgo:${sid}:${act}` },
          { text: '⬅️ Back', callback_data: `cc:pi_b:${sid}` },
        ],
        [{ text: '❌ Cancel', callback_data: `cc:pi_x:${sid}` }],
      ],
    },
  };
}

export function buildInvoiceNoteConfirmView(
  session: HmisCrawlerSession
): { text: string; replyMarkup: TelegramInlineKeyboardMarkup } {
  const sid = session.sessionId;
  const pi = getPiData(session);
  const inv: PatientInvoiceSummary | undefined = pi.selectedInvoice;
  if (!inv) return buildInvoiceListView(session);
  const text = [
    `⚠️ Confirm Save Invoice Note`,
    `• Patient: ${inv.patientName || 'Patient'} | MRN: ${inv.mrn || 'N/A'}`,
    ...(inv.invoiceNo ? [`• Invoice #: ${inv.invoiceNo}`] : []),
    `• Note:\n${String(pi.pendingNote || '').slice(0, 800)}`,
  ].join('\n');
  return {
    text,
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '✅ Save Note', callback_data: `cc:pi_nc:${sid}` },
          { text: '✏️ Edit Note', callback_data: `cc:pi_note:${sid}` },
        ],
        [{ text: '❌ Cancel', callback_data: `cc:pi_hub:${sid}` }],
      ],
    },
  };
}
