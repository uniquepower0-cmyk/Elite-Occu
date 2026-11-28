import type { PatientRow } from '../logic/occupancy';

export interface CashPatientBillingSummary {
  total: number;
  remaining: number;
  paid: number;
  source: 'debt_row' | 'occupancy_row';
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

function extractDebtNumbers(item: any): { total: number; remaining: number } | null {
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
  return {
    total: total ?? 0,
    remaining: remaining ?? 0,
  };
}

/**
 * Resolves Total, Remaining, and Paid billing amounts for a cash patient.
 * 1. Searches `debtRows` (by normalized MRN -> room + name -> name fallback)
 * 2. Falls back to `rawOccupancyRows` (handles 40-col Power BI & 30-col manual uploads,
 *    including settled/zero-balance cash patients filtered out of `debtRows`).
 */
export function findCashPatientBilling(
  patient: PatientRow | null,
  debtRows: any[] = [],
  rawOccupancyRows: any[][] = [],
  isNameMatchFn: (a: string, b: string) => boolean = defaultNameMatch,
): CashPatientBillingSummary | null {
  if (!patient) return null;

  const targetMrn = normalizeMrnDigits(patient.id);
  const targetRoom = normalizeRoomKey(patient.room);
  const targetName = String(patient.name || '').trim();

  // 1. Search debtRows
  if (Array.isArray(debtRows) && debtRows.length > 0) {
    let matched: any = null;

    if (targetMrn) {
      matched = debtRows.find((d) => normalizeMrnDigits(d?.mrn) === targetMrn) || null;
    }

    if (!matched && targetRoom && targetName) {
      matched =
        debtRows.find(
          (d) =>
            normalizeRoomKey(d?.room || d?.colB) === targetRoom &&
            isNameMatchFn(targetName, String(d?.colD || d?.name || '')),
        ) || null;
    }

    if (!matched && targetName) {
      matched =
        debtRows.find((d) => isNameMatchFn(targetName, String(d?.colD || d?.name || ''))) || null;
    }

    const nums = extractDebtNumbers(matched);
    if (nums) {
      return {
        total: nums.total,
        remaining: nums.remaining,
        paid: Math.max(0, nums.total - nums.remaining),
        source: 'debt_row',
      };
    }
  }

  // 2. Fallback to raw occupancy rows (for zero-balance or freshly admitted cash patients)
  if (Array.isArray(rawOccupancyRows) && rawOccupancyRows.length > 0) {
    let headerIdx = -1;
    let totalIdx = -1;
    let remainingIdx = -1;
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
        const tI = findCol(['invoice total', 'total invoice', 'sum of ftotal', 'ftotal', 'total bill', 'total amount', 'إجمالي الفاتورة', 'إجمالي الحساب']);
        const remI = findCol(['remaining amount', 'sum of difference', 'remaining', 'difference', 'balance', 'المتبقي', 'الباقي']);
        if (rI >= 0) roomIdx = rI;
        if (mI >= 0) mrnIdx = mI;
        if (nI >= 0) nameIdx = nI;
        if (tI >= 0) totalIdx = tI;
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
      const tIdx = totalIdx >= 0 ? totalIdx : is30Col ? 16 : 25;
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
          return {
            total: tVal,
            remaining: rVal,
            paid: Math.max(0, tVal - rVal),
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
