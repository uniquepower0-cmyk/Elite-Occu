import { describe, it, expect } from 'vitest';
import ExcelJS from 'exceljs';
import {
  buildDrMounirOccupancyWorkbook,
  classifyDrMounirGroup,
  formatDrMounirBedName,
  formatDrMounirPhysician,
  parseAdmissionDateValue,
  DR_MOUNIR_TITLE,
  DR_MOUNIR_ICU_PHYSICIAN,
  DR_MOUNIR_TITLE_FILL_ARGB,
  DR_MOUNIR_ACCENT_FILL_ARGB,
  DR_MOUNIR_HEADERS,
  DR_MOUNIR_COL_WIDTHS,
} from './drMounirOccupancyExcelGenerator.js';

function makeOccupancyRows(records: Array<[string, string, string, string, string]>) {
  return [
    ['No filters applied'],
    [''],
    ['Bed#', 'Patient', 'TreatingPhysicianName', 'ContractorName', 'AdmissionDate'],
    ...records,
  ];
}

describe('drMounirOccupancyExcelGenerator', () => {
  it('classifies rooms into the exact reference group order', () => {
    const rooms = [
      'Room 402 A',
      'Room 320',
      'Room 302',
      'Room 101 - 1',
      'CCU Room 2',
      'SICU Room 1',
      'NICU Room 1',
      'PICU Room 1',
      'ICU Room 6',
      'ICU VIP 1',
    ];
    const sorted = [...rooms].sort((a, b) => {
      const ga = classifyDrMounirGroup(a);
      const gb = classifyDrMounirGroup(b);
      if (ga.rank !== gb.rank) return ga.rank - gb.rank;
      return ga.roomNum - gb.roomNum;
    });
    expect(sorted).toEqual([
      'ICU VIP 1',
      'ICU Room 6',
      'PICU Room 1',
      'NICU Room 1',
      'SICU Room 1',
      'CCU Room 2',
      'Room 101 - 1',
      'Room 302',
      'Room 320',
      'Room 402 A',
    ]);
  });

  it('masks critical-care bed numbers and overrides ICU VIP / ICU physician only', () => {
    expect(formatDrMounirBedName('ICU VIP 2', 'ICU_VIP')).toBe('ICU VIP ');
    expect(formatDrMounirBedName('ICU Room 9', 'ICU')).toBe('ICU Room ');
    expect(formatDrMounirBedName('PICU Room 3', 'PICU')).toBe('PICU Room ');
    expect(formatDrMounirBedName('NICU Room 1', 'NICU')).toBe('NICU Room ');
    expect(formatDrMounirBedName('SICU Room 4', 'SICU')).toBe('SICU Room ');
    expect(formatDrMounirBedName('CCU Room 2', 'CCU')).toBe('CCU Room ');
    expect(formatDrMounirBedName('Room 302', 'FLOOR_3_A')).toBe('Room 302');
    expect(formatDrMounirBedName('Room 402 A', 'FLOOR_4')).toBe('Room 402 A');

    expect(formatDrMounirPhysician('Hany sameer', 'ICU_VIP')).toBe(DR_MOUNIR_ICU_PHYSICIAN);
    expect(formatDrMounirPhysician('Dr. Other', 'ICU')).toBe(DR_MOUNIR_ICU_PHYSICIAN);
    expect(formatDrMounirPhysician('Ahmed Naeem', 'PICU')).toBe('Ahmed Naeem');
    expect(formatDrMounirPhysician('Mohamed Elfeki', 'CCU')).toBe('Mohamed Elfeki');
    expect(formatDrMounirPhysician('Tamer Abdelbaky', 'FLOOR_4')).toBe('Tamer Abdelbaky');
  });

  it('parses ISO, DD-MM-YYYY, and M/D/YY dates into real UTC Date objects', () => {
    const d1 = parseAdmissionDateValue('2026-12-15T00:49:37.760Z');
    expect(d1).toBeInstanceOf(Date);
    expect((d1 as Date).toISOString()).toBe('2026-12-15T00:00:00.000Z');

    const d2 = parseAdmissionDateValue('19-12-2026 15:12');
    expect(d2).toBeInstanceOf(Date);
    expect((d2 as Date).toISOString()).toBe('2026-12-19T00:00:00.000Z');

    const d3 = parseAdmissionDateValue('9/23/26 8:24');
    expect(d3).toBeInstanceOf(Date);
    expect((d3 as Date).toISOString()).toBe('2026-09-23T00:00:00.000Z');

    const d4 = parseAdmissionDateValue('05-12-2026 02:40');
    expect(d4).toBeInstanceOf(Date);
    expect((d4 as Date).toISOString()).toBe('2026-12-05T00:00:00.000Z');
  });

  it('builds a workbook matching /Users/mohanad/Downloads/Elite/الاشغال.xlsx after round-trip serialization', async () => {
    const input = makeOccupancyRows([
      ['Room 402 A', 'Patient 402', 'Tamer Abdelbaky', 'Cash', '22-12-2026 14:55'],
      ['Room 320', 'Patient 320', 'Doaa Elsalamawy', 'جابكو', '19-12-2026 23:19'],
      ['Room 302', 'Patient 302', 'Tamer Abdelbaky', 'Cash', '23-12-2026 07:31'],
      ['Room 101 - 1', 'Patient 101', 'Haytham Badawy', 'Cash', '23-12-2026 08:10'],
      ['CCU Room 1', 'Patient CCU', 'Mohamed Elfeki', 'الرياض', '16-12-2026 14:34'],
      ['SICU Room 2', 'Patient SICU', 'Ahmed Sabry', 'Cash', '22-12-2026 15:09'],
      ['PICU Room 1', 'Patient PICU', 'Ahmed Naeem', 'الرياض', '21-11-2026 23:45'],
      ['ICU Room 3', 'Patient ICU', 'Hany sameer', 'بترول ابوقير', '21-12-2026 03:31'],
      ['ICU VIP 1', 'Patient VIP', 'Dr. Random', 'Cash', '15-12-2026 00:49'],
      // Excluded entries:
      ['OR 1', 'Excluded OR', 'Dr. OR', 'Cash', '22-12-2026 10:00'],
      ['Room 302 Companion', 'Excluded Companion', 'Dr. C', 'Cash', '22-12-2026 10:00'],
      ['HomeCare 14', 'Excluded HomeCare Room', 'Other Ex. Physician', 'Cash', '22-12-2026 10:00'],
      ['Room 305', 'Excluded HomeCare Contractor', 'Dr. HC', 'Home Care - Cash', '22-12-2026 10:00'],
      ['رعاية منزلية 2', 'Excluded Arabic HomeCare', 'Dr. HC2', 'Cash', '22-12-2026 10:00'],
      ['Bed', 'Patient', 'Physician', 'Contractor', 'Date'],
    ]);

    const wb = await buildDrMounirOccupancyWorkbook(input);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());

    const loaded = new ExcelJS.Workbook();
    await loaded.xlsx.load(buf);

    expect(loaded.worksheets.map((w) => w.name)).toEqual(['Sheet1']);
    const ws = loaded.worksheets[0];

    // Check merges & Row 1 title styling
    expect(ws.model.merges).toContain('A1:F1');
    const titleCell = ws.getCell('A1');
    expect(titleCell.value).toBe(DR_MOUNIR_TITLE);
    expect(titleCell.font?.name).toBe('Calibri');
    expect(titleCell.font?.size).toBe(18);
    expect(titleCell.font?.bold).toBe(true);
    expect((titleCell.fill as ExcelJS.FillPattern)?.fgColor?.argb).toBe(DR_MOUNIR_TITLE_FILL_ARGB);
    expect(ws.getRow(1).height).toBeCloseTo(23.25, 2);

    // Check Row 2 headers & peach fill across A2:F2 (ContractorName before AdmissionDate on the right, no Contractor Officers column)
    expect(DR_MOUNIR_HEADERS).toEqual([
      'Column1',
      'BedName_EN',
      'PatientName',
      'TreatingPhysicianName',
      'ContractorName',
      'AdmissionDate',
    ]);
    DR_MOUNIR_HEADERS.forEach((header, idx) => {
      const cell = ws.getRow(2).getCell(idx + 1);
      expect(cell.value).toBe(header);
      expect(cell.font?.name).toBe('Calibri');
      expect(cell.font?.size).toBe(11);
      expect(Boolean(cell.font?.bold)).toBe(false);
      expect((cell.fill as ExcelJS.FillPattern)?.fgColor?.argb).toBe(DR_MOUNIR_ACCENT_FILL_ARGB);
    });

    // Check column widths
    DR_MOUNIR_COL_WIDTHS.forEach((w, idx) => {
      expect(ws.getColumn(idx + 1).width).toBeCloseTo(w, 2);
    });

    // 9 valid patients, each in its own group => 9 patient rows + 8 inter-group separators + 1 trailing separator = 18 rows
    // Plus row 1 (title) and row 2 (header) => total 20 rows
    expect(ws.rowCount).toBe(20);

    // Verify patient order, numbering (1..9), masking, physician override, and dates
    const expectedPatients = [
      { row: 3, num: 1, bed: 'ICU VIP ', name: 'Patient VIP', phys: DR_MOUNIR_ICU_PHYSICIAN },
      { row: 5, num: 2, bed: 'ICU Room ', name: 'Patient ICU', phys: DR_MOUNIR_ICU_PHYSICIAN },
      { row: 7, num: 3, bed: 'PICU Room ', name: 'Patient PICU', phys: 'Ahmed Naeem' },
      { row: 9, num: 4, bed: 'SICU Room ', name: 'Patient SICU', phys: 'Ahmed Sabry' },
      { row: 11, num: 5, bed: 'CCU Room ', name: 'Patient CCU', phys: 'Mohamed Elfeki' },
      { row: 13, num: 6, bed: 'Room 101 - 1', name: 'Patient 101', phys: 'Haytham Badawy' },
      { row: 15, num: 7, bed: 'Room 302', name: 'Patient 302', phys: 'Tamer Abdelbaky' },
      { row: 17, num: 8, bed: 'Room 320', name: 'Patient 320', phys: 'Doaa Elsalamawy' },
      { row: 19, num: 9, bed: 'Room 402 A', name: 'Patient 402', phys: 'Tamer Abdelbaky' },
    ];

    for (const exp of expectedPatients) {
      const r = ws.getRow(exp.row);
      expect(r.height).toBeCloseTo(15.75, 2);
      expect(r.getCell(1).value).toBe(exp.num);
      expect(r.getCell(2).value).toBe(exp.bed);
      expect(r.getCell(3).value).toBe(exp.name);
      expect(r.getCell(4).value).toBe(exp.phys);
      expect(r.getCell(1).font?.name).toBe('Calibri');
      expect(r.getCell(1).font?.size).toBe(12);
      expect(r.getCell(1).font?.bold).toBe(true);
      expect(r.getCell(6).value).toBeInstanceOf(Date);
      expect(r.getCell(6).numFmt).toBe('mm-dd-yy');
      expect(r.getCell(7).value).toBeNull();
    }

    // Verify inter-group and trailing separator rows (rows 4, 6, 8, 10, 12, 14, 16, 18, 20)
    for (let sepRow = 4; sepRow <= 20; sepRow += 2) {
      const r = ws.getRow(sepRow);
      expect(r.getCell(1).value).toBe('');
      expect((r.getCell(1).fill as ExcelJS.FillPattern)?.fgColor?.argb).toBe(DR_MOUNIR_ACCENT_FILL_ARGB);
      expect((r.getCell(6).fill as ExcelJS.FillPattern)?.fgColor?.argb).toBe(DR_MOUNIR_ACCENT_FILL_ARGB);
    }

    // Verify Excel Table (Table1) metadata
    const tables = (ws.model as any).tables || [];
    expect(tables.length).toBe(1);
    expect(tables[0].name).toBe('Table1');
  });

  it('keeps inpatients with "or" in contractor/name (e.g. Sporting Club, Jordan) and Well Baby, while excluding Day Case, Dialysis, HomeCare, and OR', async () => {
    const input = makeOccupancyRows([
      ['ICU VIP 6', 'محمد درويش محمد خليل', 'Mohamed Abdelaleem', '( Sporting Club 112 ) خصم نادي سبورتنج كاش', '13-12-2026 2:12'],
      ['ICU 14', 'محمود صلاح الدين موسي موسي', 'Hany sameer', '( Sporting Club 112 ) خصم نادي سبورتنج كاش', '01-01-2027 20:50'],
      ['329', 'عتيقه محمد عزيز العلوص', 'Amr Abdelmonium', 'Jordan Royal Medical', '02-01-2027 10:13'],
      ['330', 'Zone C Patient', 'Dr. Z', 'Cash', '02-01-2027 10:15'],
      ['401', 'Floor 4 Patient', 'Dr. F4', 'Cash', '02-01-2027 10:20'],
      ['WELL BABY 2', 'ابن ميار منصور', 'Adham Badib', 'Cash', '02-01-2027 11:23'],
      ['WELL BABY 7', 'A ابن امانى صلاح', 'Adham Badib', 'Cash', '01-01-2027 22:05'],
      // Must be excluded:
      ['Day Case 1', 'Day Case Patient', 'Dr. DC', 'Cash', '02-01-2027 09:00'],
      ['DIALYSIS 1', 'Dialysis Patient', 'kamel El-batat', 'Cash', '02-01-2027 15:28'],
      ['HOMECARE 1', 'HomeCare Patient', 'Amr Sabry', 'Home Care - Cash', '02-01-2027 12:00'],
      ['OR - 5', 'OR Patient', 'Dr. Surgeon', 'Cash', '02-01-2027 12:00'],
    ]);

    const wb = await buildDrMounirOccupancyWorkbook(input);
    const ws = wb.worksheets[0];
    const patientNames: string[] = [];
    for (let r = 3; r <= ws.rowCount; r++) {
      const name = String(ws.getRow(r).getCell(3).value || '').trim();
      if (name) patientNames.push(name);
    }

    expect(patientNames).toEqual([
      'محمد درويش محمد خليل',
      'محمود صلاح الدين موسي موسي',
      'عتيقه محمد عزيز العلوص',
      'Zone C Patient',
      'Floor 4 Patient',
      'ابن ميار منصور',
      'A ابن امانى صلاح',
    ]);
  });
});
