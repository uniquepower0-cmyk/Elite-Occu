import type { PatientRow } from '../logic/occupancy';

export interface CashPatientBillingSummary {
  total: number;
  remaining: number;
  paid: number;
  discount?: number | null;
  isInsuredCash?: boolean;
  source: 'debt_row' | 'occupancy_row';
}

const INSURED_CASH_CONTRACT_HINTS = [
  'cash',
  'كاش',
  'نقدي',
  'نقدى',
  'elite m a',
  'elite m b',
  'elite m c',
  'consultant physicians discount',
  'private cases contract',
  'vip card',
];

/**
 * Returns true when a patient has FinancialStatus=Insured with a Cash / Cash-Insured contract
 * (e.g., "نقابة اطباء Cash", "Next Care نكست كير cash", "cash شركة سوميد", "Elite M A +").
 */
export function isInsuredCashContract(financialStatus: unknown, contractor: unknown): boolean {
  const fLow = String(financialStatus || '').trim().toLowerCase();
  const mLow = String(contractor || '').trim().toLowerCase();
  if (!mLow || mLow === 'cash' || mLow === 'كاش' || mLow === 'نقدي' || mLow === 'نقدى') {
    return false;
  }
  const isInsuredFin =
    fLow.includes('insured') ||
    fLow.includes('تأمين') ||
    fLow.includes('تامين') ||
    fLow.includes('تعاقد');
  if (!isInsuredFin) return false;
  return INSURED_CASH_CONTRACT_HINTS.some((hint) => mLow.includes(hint));
}

/**
 * Parses a numeric/currency string (e.g., "45,200.50", "EGP 12,000", -250) into a finite number.
 * Returns null if the value is blank or does not contain digits.
 */
export function parseCurrencyNumber(val: unknown): number | null {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : null;
  }
  if (val === null || val === undefined) return null;
  const raw = String(val).trim();
  if (!raw || raw === '-' || raw === '—' || raw.toLowerCase() === 'n/a') return null;
  const cleaned = raw.replace(/[^0-9.-]+/g, '');
  if (!cleaned || cleaned === '-' || cleaned === '.' || cleaned === '-.') return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

function normalizeMrnDigits(val: unknown): string {
  return String(val || '').replace(/\D+/g, '').replace(/^0+/, '');
}

function normalizeRoomKey(val: unknown): string {
  return String(val || '').replace(/\broom\b/gi, '').trim().toLowerCase();
}

function defaultNameMatch(a: string, b: string): boolean {
  const na = String(a || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const nb = String(b || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!na || !nb) return false;
  return na === nb || na.includes(nb) || nb.includes(na);
}

function extractDebtNumbers(
  item: any,
): {
  total: number;
  remaining: number;
  paid: number;
  discount: number | null;
  isInsuredCash: boolean;
} | null {
  if (!item || typeof item !== 'object') return null;
  const total =
    parseCurrencyNumber(item.valZ) ??
    parseCurrencyNumber(item.totalInvoice) ??
    parseCurrencyNumber(item.colZ);
  const remaining =
    parseCurrencyNumber(item.valAB) ??
    parseCurrencyNumber(item.remainingAmount) ??
    parseCurrencyNumber(item.colAB);
  if (total === null && remaining === null) return null;
  const tVal = total ?? 0;
  const rVal = remaining ?? 0;
  const explicitPaid =
    parseCurrencyNumber(item.paidAmount) ??
    parseCurrencyNumber(item.payments);
  const paid = explicitPaid !== null ? explicitPaid : Math.max(0, tVal - rVal);
  const rawDiscount =
    parseCurrencyNumber(item.discount) ??
    parseCurrencyNumber(item.totalDiscount);
  const isInsuredCash =
    typeof item.isInsuredCash === 'boolean'
      ? item.isInsuredCash
      : isInsuredCashContract(
          item.financialStatus ?? item.colF,
          item.contractor ?? item.colM,
        );
  return {
    total: tVal,
    remaining: rVal,
    paid,
    discount: rawDiscount !== null && rawDiscount > 0 ? rawDiscount : null,
    isInsuredCash,
  };
}

function findMatchingDebtRow(
  rows: any[],
  targetMrn: string,
  targetRoom: string,
  targetName: string,
  isNameMatchFn: (a: string, b: string) => boolean,
): any | null {
  if (!Array.isArray(rows) || rows.length === 0) return null;
  let matched: any = null;

  if (targetMrn) {
    matched = rows.find((d) => normalizeMrnDigits(d?.mrn) === targetMrn) || null;
  }

  if (!matched && targetRoom && targetName) {
    matched =
      rows.find(
        (d) =>
          normalizeRoomKey(d?.room || d?.colB) === targetRoom &&
          isNameMatchFn(targetName, String(d?.colD || d?.name || '')),
      ) || null;
  }

  if (!matched && targetName) {
    matched =
      rows.find((d) => isNameMatchFn(targetName, String(d?.colD || d?.name || ''))) || null;
  }

  return matched;
}

/**
 * Resolves Total, Remaining, Paid, and (for Insured Cash contracts) Discount billing amounts.
 * 1. Searches `debtRows` and `insuredDebtRows` (by normalized MRN -> room + name -> name fallback)
 * 2. Falls back to `rawOccupancyRows` (handles 40-col Power BI & 30-col manual uploads,
 *    including settled/zero-balance patients filtered out of debt lists).
 */
export function findCashPatientBilling(
  patient: PatientRow | null,
  debtRows: any[] = [],
  rawOccupancyRows: any[][] = [],
  isNameMatchFn: (a: string, b: string) => boolean = defaultNameMatch,
  insuredDebtRows: any[] = [],
): CashPatientBillingSummary | null {
  if (!patient) return null;

  const targetMrn = normalizeMrnDigits(patient.id);
  const targetRoom = normalizeRoomKey(patient.room);
  const targetName = String(patient.name || '').trim();

  // 1. Search debtRows, then insuredDebtRows
  for (const list of [debtRows, insuredDebtRows]) {
    const matched = findMatchingDebtRow(list, targetMrn, targetRoom, targetName, isNameMatchFn);
    const nums = extractDebtNumbers(matched);
    if (nums) {
      return {
        total: nums.total,
        remaining: nums.remaining,
        paid: nums.paid,
        ...(nums.discount !== null ? { discount: nums.discount } : {}),
        ...(nums.isInsuredCash ? { isInsuredCash: true } : {}),
        source: 'debt_row',
      };
    }
  }

  // 2. Fallback to raw occupancy rows (for zero-balance or freshly admitted patients)
  if (Array.isArray(rawOccupancyRows) && rawOccupancyRows.length > 0) {
    let headerIdx = -1;
    let totalIdx = -1;
    let paidIdx = -1;
    let remainingIdx = -1;
    let finStatusIdx = -1;
    let contractorIdx = -1;
    let roomIdx = 1;
    let mrnIdx = 2;
    let nameIdx = 3;

    for (let i = 0; i < Math.min(rawOccupancyRows.length, 10); i++) {
      const row = rawOccupancyRows[i];
      if (!Array.isArray(row)) continue;
      const lower = row.map((c) => String(c || '').trim().toLowerCase());
      const hasPatientHeader = lower.some(
        (c) => c === 'patient' || c === 'patient name' || c === 'englishfullname' || c.includes('اسم المريض'),
      );
      const hasRoomHeader = lower.some(
        (c) => c === 'bed' || c === 'room' || c === 'bed#' || c === 'bedname_en' || c.includes('الغرفة'),
      );
      if (hasPatientHeader || hasRoomHeader) {
        headerIdx = i;
        const findCol = (needles: string[]) =>
          lower.findIndex((c) => needles.some((n) => c === n || c.includes(n)));
        const rI = findCol(['bed#', 'bedname_en', 'bed', 'room', 'الغرفة']);
        const mI = findCol(['mrn', 'patientbarcode', 'patient id', 'رقم الملف', 'رقم المريض']);
        const nI = findCol(['patient name', 'englishfullname', 'patient', 'اسم المريض']);
        const fI = findCol(['financial status', 'financialstatus', 'financial class', 'الفئة المالية']);
        const cI = findCol(['contractor name', 'contractorname', 'contractor', 'جهة التعاقد']);
        const tI = findCol(['invoice total', 'total invoice', 'sum of ftotal', 'ftotal', 'total bill', 'total amount', 'إجمالي الفاتورة', 'إجمالي الحساب']);
        const pI = findCol(['payments', 'sum of payments', 'paid amount', 'المدفوع']);
        const remI = findCol(['remaining amount', 'sum of difference', 'remaining', 'difference', 'balance', 'المتبقي', 'الباقي']);
        if (rI >= 0) roomIdx = rI;
        if (mI >= 0) mrnIdx = mI;
        if (nI >= 0) nameIdx = nI;
        if (fI >= 0) finStatusIdx = fI;
        if (cI >= 0) contractorIdx = cI;
        if (tI >= 0) totalIdx = tI;
        if (pI >= 0) paidIdx = pI;
        if (remI >= 0) remainingIdx = remI;
        break;
      }
    }

    const dataStart = headerIdx >= 0 ? headerIdx + 1 : 0;
    for (let i = dataStart; i < rawOccupancyRows.length; i++) {
      const row = rawOccupancyRows[i];
      if (!Array.isArray(row) || row.length < 6) continue;
      const is30Col = row.length < 35 && row.length >= 15;
      const rIdx = headerIdx >= 0 ? roomIdx : 1;
      const mIdx = headerIdx >= 0 ? mrnIdx : is30Col ? -1 : 2;
      const nIdx = headerIdx >= 0 ? nameIdx : is30Col ? 2 : 3;
      const fIdx = finStatusIdx >= 0 ? finStatusIdx : is30Col ? -1 : 5;
      const cIdx = contractorIdx >= 0 ? contractorIdx : is30Col ? 6 : 12;
      const tIdx = totalIdx >= 0 ? totalIdx : is30Col ? 16 : 25;
      const pIdx = paidIdx >= 0 ? paidIdx : is30Col ? 17 : 21;
      const remIdx = remainingIdx >= 0 ? remainingIdx : is30Col ? 18 : 27;

      const rowMrn = mIdx >= 0 ? normalizeMrnDigits(row[mIdx]) : '';
      const rowRoom = normalizeRoomKey(row[rIdx]);
      const rowName = String(row[nIdx] || '').trim();

      const mrnHit = Boolean(targetMrn && rowMrn && rowMrn === targetMrn);
      const roomNameHit = Boolean(targetRoom && rowRoom === targetRoom && targetName && isNameMatchFn(targetName, rowName));
      const nameHit = Boolean(!targetMrn && targetName && rowName && isNameMatchFn(targetName, rowName));

      if (mrnHit || roomNameHit || nameHit) {
        const total = parseCurrencyNumber(row[tIdx]);
        const remaining = parseCurrencyNumber(row[remIdx]);
        if (total !== null || remaining !== null) {
          const tVal = total ?? 0;
          const rVal = remaining ?? 0;
          const explicitPaid = pIdx >= 0 ? parseCurrencyNumber(row[pIdx]) : null;
          const isInsuredCash = isInsuredCashContract(
            fIdx >= 0 ? row[fIdx] : '',
            cIdx >= 0 ? row[cIdx] : patient.payment,
          );
          return {
            total: tVal,
            remaining: rVal,
            paid: explicitPaid !== null ? explicitPaid : Math.max(0, tVal - rVal),
            ...(isInsuredCash ? { isInsuredCash: true } : {}),
            source: 'occupancy_row',
          };
        }
      }
    }
  }

  return null;
}

/**
 * Formats an EGP currency number cleanly for UI badges & detail drawers.
 */
export function formatEgpAmount(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const hasDecimals = Math.abs(safe - Math.round(safe)) > 0.005;
  return `${safe.toLocaleString('en-US', {
    minimumFractionDigits: hasDecimals ? 2 : 0,
    maximumFractionDigits: hasDecimals ? 2 : 0,
  })} EGP`;
}

export interface PatientSummaryFormatOptions {
  zone?: string;
  los?: string | number | null;
  billing?: CashPatientBillingSummary | null;
}

/**
 * Formats the clipboard text for "Copy Patient Summary" on the Patients Registry.
 * Includes LOS (without Elite ALOS), Total Invoice, Paid, Remaining, and
 * (for Insured Cash contracts only) Discount in EGP when > 0.
 */
export function formatPatientSummary(
  patient: PatientRow,
  options: PatientSummaryFormatOptions = {},
): string {
  const { zone, los, billing } = options;
  const doctorRaw = String(patient.doctor || '').trim();
  const physicianLine = doctorRaw
    ? /^dr\.?\s+/i.test(doctorRaw)
      ? `Physician: ${doctorRaw}`
      : `Physician: Dr. ${doctorRaw}`
    : '';

  const losNum = parseCurrencyNumber(los);
  let losLine = '';
  if (losNum !== null && losNum >= 0) {
    const formattedLos =
      Math.abs(losNum - Math.round(losNum)) > 0.005
        ? Number(losNum.toFixed(1)).toString()
        : String(Math.round(losNum));
    const unit = losNum === 1 ? 'day' : 'days';
    losLine = `LOS: ${formattedLos} ${unit}`;
  }

  const billingLines: string[] = [];
  if (billing) {
    billingLines.push(`Total Invoice: ${formatEgpAmount(billing.total)}`);
    if (
      billing.isInsuredCash &&
      typeof billing.discount === 'number' &&
      Number.isFinite(billing.discount) &&
      billing.discount > 0
    ) {
      billingLines.push(`Discount: ${formatEgpAmount(billing.discount)}`);
    }
    billingLines.push(`Paid: ${formatEgpAmount(billing.paid)}`);
    billingLines.push(`Remaining: ${formatEgpAmount(billing.remaining)}`);
  }

  return [
    `Patient: ${patient.name || 'N/A'}`,
    zone ? `Room: ${patient.room} (${zone})` : `Room: ${patient.room}`,
    patient.id ? `MRN: ${patient.id}` : '',
    physicianLine,
    patient.payment ? `Payment: ${patient.payment}` : '',
    patient.date ? `Admitted: ${patient.date}` : '',
    losLine,
    ...billingLines,
  ]
    .filter(Boolean)
    .join('\n');
}
