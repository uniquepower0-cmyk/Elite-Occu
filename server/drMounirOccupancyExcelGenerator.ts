import ExcelJS from 'exceljs';
import { isOperatingRoom, isCompanionBed } from './nameUtils.js';
import { KEYWORDS_TO_EXCLUDE } from './occupancyLogic.js';
import { cleanContractorForDisplay } from './contractorOfficers.js';

export const DR_MOUNIR_TITLE = 'الاشغال';
export const DR_MOUNIR_ICU_PHYSICIAN = 'Mohamed Abdelaleem-Hany sameer';

// Theme colors computed from /Users/mohanad/Downloads/Elite/الاشغال.xlsx
// Accent 6 (#70AD47) + tint 0.6 => #C5E0B4
export const DR_MOUNIR_TITLE_FILL_ARGB = 'FFC5E0B4';
// Accent 2 (#ED7D31) + tint 0.6 => #F8CBAD
export const DR_MOUNIR_ACCENT_FILL_ARGB = 'FFF8CBAD';

export const DR_MOUNIR_HEADERS = [
  'Column1',
  'BedName_EN',
  'PatientName',
  'TreatingPhysicianName',
  'ContractorName',
  'AdmissionDate',
] as const;

export const DR_MOUNIR_COL_WIDTHS = [4.57, 16.14, 36.14, 41.71, 30.14, 16.86] as const;

export type DrMounirGroupKey =
  | 'ICU_VIP'
  | 'ICU'
  | 'PICU'
  | 'NICU'
  | 'SICU'
  | 'CCU'
  | 'FLOOR_1'
  | 'FLOOR_3_A'
  | 'FLOOR_3_B'
  | 'FLOOR_4'
  | `FLOOR_${number}`
  | 'OTHER';

export interface DrMounirGroupInfo {
  rank: number;
  groupKey: DrMounirGroupKey;
  roomNum: number;
}

/**
 * Classifies a room into Dr. Mounir's exact reference grouping and sort order:
 * ICU VIP -> ICU -> PICU -> NICU -> SICU -> CCU -> 101-108 -> 301-319 -> 320-329 -> 401-422 -> Other
 */
export function classifyDrMounirGroup(room: string): DrMounirGroupInfo {
  const upper = String(room || '').toUpperCase().trim();
  const roomNum = parseInt(upper.match(/\d+/)?.[0] || '0', 10) || 0;

  if (upper.includes('VIP') || upper.includes('VIP ISOLATION')) {
    return { rank: 1, groupKey: 'ICU_VIP', roomNum };
  }
  if (upper.includes('PICU')) {
    return { rank: 3, groupKey: 'PICU', roomNum };
  }
  if (upper.includes('NICU')) {
    return { rank: 4, groupKey: 'NICU', roomNum };
  }
  if (upper.includes('SICU')) {
    return { rank: 5, groupKey: 'SICU', roomNum };
  }
  if (upper.includes('CCU')) {
    return { rank: 6, groupKey: 'CCU', roomNum };
  }
  if (upper.includes('ICU')) {
    return { rank: 2, groupKey: 'ICU', roomNum };
  }
  if (roomNum >= 101 && roomNum <= 108) {
    return { rank: 10, groupKey: 'FLOOR_1', roomNum };
  }
  if (roomNum >= 301 && roomNum <= 319) {
    return { rank: 11, groupKey: 'FLOOR_3_A', roomNum };
  }
  if (roomNum >= 320 && roomNum <= 329) {
    return { rank: 12, groupKey: 'FLOOR_3_B', roomNum };
  }
  if (roomNum >= 401 && roomNum <= 422) {
    return { rank: 13, groupKey: 'FLOOR_4', roomNum };
  }
  if (roomNum > 0) {
    const floor = Math.floor(roomNum / 100);
    return { rank: 20 + floor, groupKey: `FLOOR_${floor}` as DrMounirGroupKey, roomNum };
  }
  return { rank: 99, groupKey: 'OTHER', roomNum };
}

/**
 * Strips bed numbers on critical-care units to match the reference sheet verbatim,
 * while preserving ward room names with their numbers.
 */
export function formatDrMounirBedName(rawRoom: string, groupKey: DrMounirGroupKey): string {
  switch (groupKey) {
    case 'ICU_VIP':
      return 'ICU VIP ';
    case 'ICU':
      return 'ICU Room ';
    case 'PICU':
      return 'PICU Room ';
    case 'NICU':
      return 'NICU Room ';
    case 'SICU':
      return 'SICU Room ';
    case 'CCU':
      return 'CCU Room ';
    default:
      return String(rawRoom || '').trim();
  }
}

/**
 * Overrides TreatingPhysicianName for ICU VIP and ICU Room rows to match the reference sheet.
 */
export function formatDrMounirPhysician(rawPhysician: string, groupKey: DrMounirGroupKey): string {
  if (groupKey === 'ICU_VIP' || groupKey === 'ICU') {
    return DR_MOUNIR_ICU_PHYSICIAN;
  }
  return String(rawPhysician || '').trim();
}

/**
 * Parses occupancy admission dates into a real UTC Date so Excel stores a true date
 * and renders it with the `mm-dd-yy` number format.
 */
export function parseAdmissionDateValue(rawDate: any): Date | string {
  if (rawDate === null || rawDate === undefined) return '';
  if (rawDate instanceof Date) {
    return isNaN(rawDate.getTime())
      ? ''
      : new Date(Date.UTC(rawDate.getUTCFullYear(), rawDate.getUTCMonth(), rawDate.getUTCDate()));
  }

  let str = String(rawDate).trim();
  if (!str) return '';

  // Convert Arabic-Indic digits to Western digits
  str = str.replace(/[٠-٩]/g, (d) => '0123456789'['٠١٢٣٤٥٦٧٨٩'.indexOf(d)]);

  // Excel serial number
  if (/^\d+(\.\d+)?$/.test(str)) {
    const num = parseFloat(str);
    if (num > 40000 && num < 60000) {
      const dt = new Date((num - 25569) * 86400 * 1000);
      if (!isNaN(dt.getTime())) {
        return new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate()));
      }
    }
  }

  // ISO format: YYYY-MM-DD[T| ]HH:mm:ss...
  const isoMatch = str.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);
  if (isoMatch) {
    const y = parseInt(isoMatch[1], 10);
    const m = parseInt(isoMatch[2], 10);
    const d = parseInt(isoMatch[3], 10);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return new Date(Date.UTC(y, m - 1, d));
    }
  }

  // DD-MM-YYYY [H:mm[:ss]] (output format of cleanAdmissionDateStr)
  const dmyMatch = str.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})(?:\s+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);
  if (dmyMatch) {
    const p1 = parseInt(dmyMatch[1], 10);
    const p2 = parseInt(dmyMatch[2], 10);
    let y = parseInt(dmyMatch[3], 10);
    if (y < 100) y += 2000;

    // If first part > 12, it is definitely DD-MM-YYYY; if second > 12, it is MM-DD-YYYY.
    // Default ambiguous hyphenated values (DD-MM-YYYY from cleanAdmissionDateStr) to DMY,
    // and slash-separated values like HMIS "9/23/26" are caught above when p2 > 12.
    let day = p1;
    let month = p2;
    if (p2 > 12 && p1 <= 12) {
      month = p1;
      day = p2;
    } else if (str.includes('/') && p1 <= 12 && p2 <= 12 && String(dmyMatch[3]).length === 2) {
      // Short-year slash format from HMIS exports is M/D/YY
      month = p1;
      day = p2;
    }

    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return new Date(Date.UTC(y, month - 1, day));
    }
  }

  // Fallback JS Date.parse
  const parsed = new Date(str);
  if (!isNaN(parsed.getTime())) {
    return new Date(Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate()));
  }

  return str;
}

interface DrMounirPatientRow {
  room: string;
  name: string;
  physician: string;
  contractor: string;
  date: any;
  group: DrMounirGroupInfo;
}

const HOMECARE_KEYWORDS = [
  'homecare',
  'home care',
  'home_care',
  'رعاية منزلية',
  'رعايه منزليه',
];

function isHomeCareCase(room: string, contractor: string): boolean {
  const combined = `${room} ${contractor}`.toLowerCase();
  return HOMECARE_KEYWORDS.some((kw) => combined.includes(kw));
}

/**
 * Filters, sorts, and prepares patient rows from getOccupancyRows() output.
 */
export function prepareDrMounirRows(occupancyRows: any[][]): DrMounirPatientRow[] {
  const rows = (occupancyRows || [])
    .slice(3)
    .map((row) => ({
      room: String(row?.[0] || '').trim(),
      name: String(row?.[1] || '').trim(),
      physician: String(row?.[2] || '').trim(),
      contractor: String(row?.[3] || '').trim(),
      date: row?.[4] ?? '',
    }))
    .filter((p) => {
      if (!p.room || !p.name) return false;
      const roomLower = p.room.toLowerCase();
      const nameLower = p.name.toLowerCase();
      const isHeader =
        roomLower === 'bed' ||
        roomLower === 'room' ||
        roomLower === 'bedname_en' ||
        p.room === 'الغرفة' ||
        nameLower === 'patient' ||
        nameLower === 'patientname' ||
        p.name === 'المريض';
      if (isHeader) return false;
      if (isOperatingRoom(p.room)) return false;
      if (isCompanionBed(p.room)) return false;
      if (isHomeCareCase(p.room, p.contractor)) return false;
      const rowAsString = `${p.room} ${p.name} ${p.physician} ${p.contractor} ${String(p.date || '')}`.toLowerCase();
      return !KEYWORDS_TO_EXCLUDE.some((kw) => rowAsString.includes(kw));
    })
    .map((p) => ({
      ...p,
      group: classifyDrMounirGroup(p.room),
    }));

  rows.sort((a, b) => {
    if (a.group.rank !== b.group.rank) return a.group.rank - b.group.rank;
    if (a.group.roomNum !== b.group.roomNum) return a.group.roomNum - b.group.roomNum;
    return a.room.toUpperCase().localeCompare(b.room.toUpperCase());
  });

  return rows;
}

/**
 * Builds an ExcelJS Workbook matching /Users/mohanad/Downloads/Elite/الاشغال.xlsx in layout,
 * styling, grouping, data transformations, Excel Table structure, and date formatting.
 */
export async function buildDrMounirOccupancyWorkbook(occupancyRows: any[][]): Promise<ExcelJS.Workbook> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Sheet1', {
    views: [{ rightToLeft: false, showGridLines: true, zoomScale: 100 }],
    properties: { defaultRowHeight: 15 },
    pageSetup: {
      paperSize: 9,
      orientation: 'portrait',
      fitToPage: false,
      fitToWidth: 1,
      fitToHeight: 1,
      scale: 100,
      margins: {
        left: 0.7,
        right: 0.7,
        top: 0.75,
        bottom: 0.75,
        header: 0.3,
        footer: 0.3,
      },
    },
  });

  // Row 1: Merged Title Bar (A1:F1)
  sheet.mergeCells('A1:F1');
  const titleCell = sheet.getCell('A1');
  titleCell.value = DR_MOUNIR_TITLE;
  titleCell.font = { name: 'Calibri', size: 18, bold: true };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: DR_MOUNIR_TITLE_FILL_ARGB } };
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
  sheet.getRow(1).height = 23.25;

  // Build table rows (patient rows + peach separator rows between groups + trailing separator row)
  const patients = prepareDrMounirRows(occupancyRows);
  const tableRows: any[][] = [];
  const separatorRowIndices: number[] = [];

  let currentGroupKey: string | null = null;
  let serial = 1;

  patients.forEach((p) => {
    if (currentGroupKey !== null && p.group.groupKey !== currentGroupKey) {
      separatorRowIndices.push(3 + tableRows.length); // 1-indexed Excel row number
      tableRows.push(['', '', '', '', '', '']);
    }

    const bedName = formatDrMounirBedName(p.room, p.group.groupKey);
    const physicianName = formatDrMounirPhysician(p.physician, p.group.groupKey);
    const contractorName = cleanContractorForDisplay(p.contractor);
    const admissionDate = parseAdmissionDateValue(p.date);

    tableRows.push([serial++, bedName, p.name, physicianName, contractorName, admissionDate]);
    currentGroupKey = p.group.groupKey;
  });

  // Always include trailing peach separator row after last patient row
  if (patients.length > 0) {
    separatorRowIndices.push(3 + tableRows.length);
    tableRows.push(['', '', '', '', '', '']);
  }

  // Row 2..N: Excel Table (Table1) with TableStyleMedium2 + autofilter
  sheet.addTable({
    name: 'Table1',
    ref: 'A2',
    headerRow: true,
    totalsRow: false,
    style: {
      theme: 'TableStyleMedium2',
      showFirstColumn: false,
      showLastColumn: false,
      showRowStripes: true,
      showColumnStripes: false,
    },
    columns: DR_MOUNIR_HEADERS.map((name) => ({ name, filterButton: true })),
    rows: tableRows.length > 0 ? tableRows : [['', '', '', '', '', '']],
  });

  // Style Row 2 headers: Calibri 11pt Regular, centered, solid #F8CBAD across all A2:F2
  const headerRow = sheet.getRow(2);
  for (let c = 1; c <= 6; c++) {
    const cell = headerRow.getCell(c);
    cell.font = { name: 'Calibri', size: 11, bold: false };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: DR_MOUNIR_ACCENT_FILL_ARGB } };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    if (c === 6) {
      cell.numFmt = 'mm-dd-yy';
    }
  }

  // Style Data Rows and Separator Rows
  const separatorSet = new Set(separatorRowIndices);
  const lastRowNum = 2 + (tableRows.length > 0 ? tableRows.length : 1);

  for (let r = 3; r <= lastRowNum; r++) {
    const row = sheet.getRow(r);
    row.height = 15.75;
    const isSeparator = separatorSet.has(r);

    for (let c = 1; c <= 6; c++) {
      const cell = row.getCell(c);
      cell.font = { name: 'Calibri', size: 12, bold: true, color: { argb: 'FF000000' } };
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
      if (isSeparator) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: DR_MOUNIR_ACCENT_FILL_ARGB } };
      }
      if (c === 6) {
        cell.numFmt = 'mm-dd-yy';
      }
    }
  }

  // Apply exact reference column widths
  DR_MOUNIR_COL_WIDTHS.forEach((width, idx) => {
    sheet.getColumn(idx + 1).width = width;
  });

  return workbook;
}
