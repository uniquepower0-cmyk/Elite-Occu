import type ExcelJS from 'exceljs';
import { formatDamaExcelHeaderTitle, type DamaCaseRecord } from './damaTracker.js';

export interface DamaExcelOptions {
  applyRefinedHeaderFn: (
    workbook: ExcelJS.Workbook,
    sheet: ExcelJS.Worksheet,
    title: string,
    numCols: number,
  ) => Promise<void>;
}

/**
 * Generates the Refined DAMA Cases Excel sheet following Mohanad's Refined Occupancy template,
 * with SVG header text: `DAMA Cases as of <Weekday>, <DD/MM/YYYY>`.
 */
export async function addRefinedDamaSheet(
  workbook: ExcelJS.Workbook,
  items: DamaCaseRecord[],
  cairoDateStr: string,
  options: DamaExcelOptions,
): Promise<ExcelJS.Worksheet> {
  const sheet = workbook.addWorksheet('DAMA Cases', {
    views: [{ rightToLeft: false }],
  });

  const numCols = 6;
  sheet.mergeCells('A1:F1');
  const titleCell = sheet.getCell('A1');
  titleCell.value = '';
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
  sheet.getRow(1).height = 90;

  const headerTitle = formatDamaExcelHeaderTitle(cairoDateStr);
  await options.applyRefinedHeaderFn(workbook, sheet, headerTitle, numCols);

  const headerLabels = [
    '# / الرقم',
    'Date & Time / التاريخ والوقت',
    'Patient Name / اسم المريض',
    'MRN / الرقم الطبي',
    'Location / المكان',
    'DAMA Type / نوع الخروج',
  ];

  const headerRow = sheet.addRow(headerLabels);
  headerRow.height = 25;
  headerRow.eachCell((cell) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF37474F' } };
    cell.font = { bold: true, size: 11, name: 'Calibri', color: { argb: 'FFFFFFFF' } };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFB2B2B2' } },
      bottom: { style: 'thin', color: { argb: 'FFB2B2B2' } },
      left: { style: 'thin', color: { argb: 'FFB2B2B2' } },
      right: { style: 'thin', color: { argb: 'FFB2B2B2' } },
    };
  });

  const sorted = [...(items || [])].sort((a, b) => (b.timestampSec || 0) - (a.timestampSec || 0));

  sorted.forEach((item, idx) => {
    const rowBg = idx % 2 === 0 ? 'FFFFFFFF' : 'FFF5F7F8';
    const rowValues = [
      idx + 1,
      item.dateTimeDisplay || item.cairoDate || '—',
      item.patientName || '—',
      item.mrn || '—',
      item.location || '—',
      item.damaType || 'Personal',
    ];
    const row = sheet.addRow(rowValues);
    row.height = 24;
    row.eachCell((cell, colNumber) => {
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFD2D7D9' } },
        bottom: { style: 'thin', color: { argb: 'FFD2D7D9' } },
        left: { style: 'thin', color: { argb: 'FFD2D7D9' } },
        right: { style: 'thin', color: { argb: 'FFD2D7D9' } },
      };

      if (colNumber === 6) {
        const isFinancial = item.damaType === 'Financial';
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: isFinancial ? 'FFFEF3C7' : 'FFF1F5F9' },
        };
        cell.font = {
          name: 'Calibri',
          size: 11,
          bold: true,
          color: { argb: isFinancial ? 'FF92400E' : 'FF334155' },
        };
      } else {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rowBg } };
        cell.font = {
          name: 'Calibri',
          size: 11,
          bold: colNumber === 3 || colNumber === 4,
          color: { argb: 'FF000000' },
        };
      }
    });
  });

  sheet.getColumn(1).width = 10;
  sheet.getColumn(2).width = 24;
  sheet.getColumn(3).width = 34;
  sheet.getColumn(4).width = 16;
  sheet.getColumn(5).width = 34;
  sheet.getColumn(6).width = 20;

  return sheet;
}
