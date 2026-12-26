import type { TelegramInlineKeyboardMarkup } from './telegramCommandCenter.js';
import type { HmisCrawlerSession } from './hmisCrawlerService.js';

export interface PatientInvoiceSummary {
  invoiceGuid: string;
  episodeGuid: string;
  patientGuid: string;
  invoiceNo?: string;
  mrn: string;
  patientName: string;
  bed?: string;
  structure?: string;
  status?: string;
  visitTypeGuid?: string;
  medicalEntityGuid?: string;
  contractor?: string;
  totalAmount?: number;
  patientShare?: number;
  remaining?: number;
  date?: string;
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
  session: HmisCrawlerSession
): { text: string; replyMarkup: TelegramInlineKeyboardMarkup } {
  const sid = session.sessionId;
  const pi = getPiData(session);
  const invoices: PatientInvoiceSummary[] = Array.isArray(pi.invoices) ? pi.invoices : [];
  const listMode = String(pi.listMode || (pi.search ? 'search' : 'pending'));
  const modeLabel = pi.search
    ? `Search: "${pi.search}"`
    : listMode === 'open'
    ? 'Open Invoices'
    : 'Pending Invoices';
  const lines = [
    `💳 HMIS Patient Invoices — ${modeLabel} (${invoices.length})`,
    invoices.length > 0
      ? 'Tap an invoice to view details or run actions:'
      : 'No invoices found. Switch between Open/Pending or tap Search.',
  ];
  const rows: Array<Array<{ text: string; callback_data: string }>> = [];
  invoices.slice(0, 12).forEach((inv, idx) => {
    const bedPart = inv.bed ? `🛏 ${inv.bed.slice(0, 10)}` : (inv.invoiceNo ? `#${inv.invoiceNo}` : inv.mrn || 'Inv');
    const nm = (inv.patientName || inv.mrn || 'Patient').slice(0, 22);
    rows.push([{ text: `${bedPart} — ${nm}`, callback_data: `cc:pi_i:${sid}:${idx}` }]);
  });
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
  const lines = [
    `💳 Patient Invoice — ${inv.patientName || 'Patient'}`,
    `• MRN: ${inv.mrn || 'N/A'}${inv.invoiceNo ? ` | Inv#: ${inv.invoiceNo}` : ''}`,
    ...(inv.bed ? [`• Bed: ${inv.bed}${inv.structure ? ` (${inv.structure})` : ''}`] : []),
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
  const bedPart = inv.bed ? ` | 🛏 ${inv.bed}` : '';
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
