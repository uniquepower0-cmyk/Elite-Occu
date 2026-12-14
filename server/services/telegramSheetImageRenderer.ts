import ExcelJS from 'exceljs';

function escapeXml(val: string): string {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function extractCellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number') {
    return Number.isInteger(value) ? String(value) : Number(value.toFixed(2)).toString();
  }
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (value instanceof Date) {
    return value.toISOString().slice(0, 10);
  }
  if (typeof value === 'object') {
    if ('result' in value && value.result !== undefined) {
      return extractCellText(value.result as ExcelJS.CellValue);
    }
    if ('richText' in value && Array.isArray((value as any).richText)) {
      return (value as any).richText.map((rt: any) => String(rt?.text || '')).join('').trim();
    }
    if ('text' in value && typeof (value as any).text === 'string') {
      return (value as any).text.trim();
    }
  }
  return String(value).trim();
}

export interface WorkbookSheetInfo {
  index: number;
  name: string;
  rowCount: number;
}

/**
 * Lists all non-empty worksheets/tabs inside an Excel (.xlsx) buffer.
 */
export async function listWorkbookSheetNames(excelBuffer: Buffer): Promise<WorkbookSheetInfo[]> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(excelBuffer as any);
  const out: WorkbookSheetInfo[] = [];
  wb.worksheets.forEach((ws, idx) => {
    const nonEmptyRows = ws.actualRowCount || ws.rowCount || 0;
    if (nonEmptyRows > 0) {
      out.push({ index: idx, name: ws.name || `Sheet ${idx + 1}`, rowCount: nonEmptyRows });
    }
  });
  return out;
}

export interface RenderedSheetImage {
  buffer: Buffer;
  fileName: string;
  sheetName: string;
  caption: string;
  rowCount: number;
}

/**
 * Renders ANY worksheet inside an Excel (.xlsx) workbook into 1 single crisp PNG image
 * using `exceljs` + `sharp` (SVG -> PNG, zero new npm dependencies).
 */
export async function renderExcelWorksheetToSinglePng(
  excelBuffer: Buffer,
  options: { sheetIndex?: number; title?: string } = {}
): Promise<RenderedSheetImage | null> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(excelBuffer as any);
  const idx = options.sheetIndex ?? 0;
  const ws = wb.worksheets[idx] || wb.worksheets[0];
  if (!ws) return null;

  const sheetName = ws.name || `Sheet ${idx + 1}`;

  // Extract non-empty rows and determine active column span
  const rawRows: string[][] = [];
  let maxCol = 0;

  ws.eachRow({ includeEmpty: false }, (row) => {
    const vals: string[] = [];
    const colCount = Math.min(row.cellCount || 0, 14);
    let hasContent = false;
    for (let c = 1; c <= colCount; c++) {
      const txt = extractCellText(row.getCell(c).value);
      vals.push(txt);
      if (txt) {
        hasContent = true;
        if (c > maxCol) maxCol = c;
      }
    }
    if (hasContent) {
      rawRows.push(vals);
    }
  });

  if (rawRows.length === 0 || maxCol === 0) {
    return null;
  }

  // Cap extreme height to stay safely within sharp/Telegram limits while keeping 1 single image
  const MAX_RENDER_ROWS = 130;
  const truncatedExtra = Math.max(0, rawRows.length - MAX_RENDER_ROWS);
  const rows = rawRows.slice(0, MAX_RENDER_ROWS).map((r) => {
    const padded = r.slice(0, maxCol);
    while (padded.length < maxCol) padded.push('');
    return padded;
  });

  // Compute proportional column widths based on text length
  const colCharMax: number[] = new Array(maxCol).fill(6);
  for (const r of rows) {
    for (let c = 0; c < maxCol; c++) {
      const len = Math.min(34, r[c].length);
      if (len > colCharMax[c]) colCharMax[c] = len;
    }
  }
  const colWidths = colCharMax.map((chars) => Math.max(82, Math.min(270, chars * 9.2 + 22)));
  const paddingX = 24;
  const tableWidth = colWidths.reduce((s, w) => s + w, 0);
  const svgWidth = Math.max(760, Math.min(2200, Math.round(tableWidth + paddingX * 2)));
  const scaleX = (svgWidth - paddingX * 2) / tableWidth;
  const scaledWidths = colWidths.map((w) => w * scaleX);

  const headerBannerH = 68;
  const rowH = rows.length > 60 ? 28 : 34;
  const footerH = truncatedExtra > 0 ? 36 : 20;
  const svgHeight = headerBannerH + rows.length * rowH + footerH + 16;

  // Detect the main table header row (first row with >= 2 filled columns, usually row 0..3)
  let headerRowIdx = 0;
  for (let i = 0; i < Math.min(4, rows.length); i++) {
    const nonEmpty = rows[i].filter(Boolean).length;
    if (nonEmpty >= Math.min(2, maxCol)) {
      headerRowIdx = i;
      break;
    }
  }

  const titleText = options.title ? `${options.title} — ${sheetName}` : sheetName;
  const rowSvgs: string[] = [];

  rows.forEach((r, rIdx) => {
    const y = headerBannerH + rIdx * rowH;
    const isHeader = rIdx === headerRowIdx;
    const bgFill = isHeader ? '#0F3D33' : rIdx % 2 === 0 ? '#FFFFFF' : '#F4F8F6';
    const textFill = isHeader ? '#F8FAFC' : '#0F172A';
    const fontWeight = isHeader ? 'bold' : 'normal';
    const fontSize = isHeader ? 13 : rows.length > 60 ? 11.5 : 12.5;

    let cellsSvg = `<rect x="${paddingX}" y="${y}" width="${svgWidth - paddingX * 2}" height="${rowH}" fill="${bgFill}" stroke="#D8E3DE" stroke-width="0.7"/>`;
    let x = paddingX;
    for (let c = 0; c < maxCol; c++) {
      const w = scaledWidths[c];
      const maxChars = Math.max(6, Math.floor((w - 14) / 7.2));
      const rawCell = r[c] || '';
      const display = rawCell.length > maxChars ? `${rawCell.slice(0, maxChars - 1)}…` : rawCell;
      const isRtl = /[\u0600-\u06FF]/.test(display);
      const textX = isRtl ? x + w - 8 : x + 8;
      const anchor = isRtl ? 'end' : 'start';
      if (display) {
        cellsSvg += `<text x="${textX.toFixed(1)}" y="${(y + rowH * 0.65).toFixed(1)}" font-family="Arial, Tahoma, sans-serif" font-size="${fontSize}" font-weight="${fontWeight}" fill="${textFill}" text-anchor="${anchor}">${escapeXml(display)}</text>`;
      }
      if (c > 0) {
        cellsSvg += `<line x1="${x.toFixed(1)}" y1="${y}" x2="${x.toFixed(1)}" y2="${y + rowH}" stroke="#E2E8F0" stroke-width="0.6"/>`;
      }
      x += w;
    }
    rowSvgs.push(cellsSvg);
  });

  const footerSvg =
    truncatedExtra > 0
      ? `<text x="${paddingX}" y="${headerBannerH + rows.length * rowH + 24}" font-family="Arial, sans-serif" font-size="12" fill="#475569">+ ${truncatedExtra} additional rows — tap Excel (.xlsx) for complete table</text>`
      : '';

  const svg = `
    <svg width="${svgWidth}" height="${svgHeight}" viewBox="0 0 ${svgWidth} ${svgHeight}" xmlns="http://www.w3.org/2000/svg">
      <rect width="${svgWidth}" height="${svgHeight}" fill="#EEF3F1"/>
      <rect x="${paddingX}" y="12" width="${svgWidth - paddingX * 2}" height="46" rx="10" fill="#0B2E26"/>
      <text x="${paddingX + 18}" y="41" font-family="Arial, Tahoma, sans-serif" font-size="18" font-weight="bold" fill="#F8FAFC">${escapeXml(titleText.slice(0, 90))}</text>
      <text x="${svgWidth - paddingX - 16}" y="40" font-family="Arial, sans-serif" font-size="12" fill="#94A3B8" text-anchor="end">${rawRows.length} rows</text>
      ${rowSvgs.join('\n')}
      ${footerSvg}
    </svg>
  `;

  const sharpMod = await import('sharp');
  const sharp = (sharpMod as any).default || sharpMod;
  const pngBuffer: Buffer = await sharp(Buffer.from(svg)).png({ compressionLevel: 7 }).toBuffer();

  const safeSlug = sheetName
    .replace(/[^\w\u0600-\u06FF-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40) || `sheet_${idx + 1}`;

  return {
    buffer: pngBuffer,
    fileName: `${safeSlug}.png`,
    sheetName,
    caption: `${titleText} (${rawRows.length} rows)`,
    rowCount: rawRows.length,
  };
}

/**
 * Renders every non-empty worksheet inside a multi-tab Excel workbook into 1 PNG per tab.
 */
export async function renderAllWorkbookWorksheetsToPngs(
  excelBuffer: Buffer,
  title?: string
): Promise<RenderedSheetImage[]> {
  const sheets = await listWorkbookSheetNames(excelBuffer);
  const results: RenderedSheetImage[] = [];
  for (const s of sheets.slice(0, 10)) {
    const img = await renderExcelWorksheetToSinglePng(excelBuffer, {
      sheetIndex: s.index,
      title,
    });
    if (img) results.push(img);
  }
  return results;
}
