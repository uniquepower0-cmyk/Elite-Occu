import ExcelJS from 'exceljs';
import sharp from 'sharp';
import { createExcelHeaderBuffer, assembleSheetImage } from './sheetImageGenerator.js';

function escapeXml(val: string): string {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    .replace(/\\/g, '');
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

function argbToHex(argb?: string): string | null {
  if (!argb || typeof argb !== 'string') return null;
  const clean = argb.replace(/^#/, '').trim();
  if (clean.length === 8) {
    const alpha = parseInt(clean.slice(0, 2), 16);
    if (alpha === 0) return null;
    return `#${clean.slice(2).toUpperCase()}`;
  }
  if (clean.length === 6) {
    return `#${clean.toUpperCase()}`;
  }
  return null;
}

function isDarkHex(hex: string): boolean {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return false;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
  return luminance < 135;
}

function extractCellFillHex(cell: ExcelJS.Cell): string | null {
  const fill: any = cell.fill;
  if (!fill || fill.type !== 'pattern' || fill.pattern === 'none') return null;
  const fg = fill.fgColor?.argb;
  const hex = argbToHex(fg);
  if (!hex || hex === '#000000') return null;
  return hex;
}

function extractCellFontHex(cell: ExcelJS.Cell): string | null {
  const font: any = cell.font;
  if (!font?.color?.argb) return null;
  return argbToHex(font.color.argb);
}

/**
 * Ensures any JPEG buffer stays safely within Telegram's `sendPhoto` dimension limits
 * (width + height <= 9800 and aspect ratio <= 19:1), scaling proportionally only when needed.
 */
export async function fitTelegramPhotoDimensions(imageBuffer: Buffer): Promise<Buffer> {
  try {
    const meta = await sharp(imageBuffer).metadata();
    const w = meta.width || 0;
    const h = meta.height || 0;
    if (w <= 0 || h <= 0) return imageBuffer;

    const maxSum = 9800;
    const maxAspect = 19;
    let targetW = w;
    let targetH = h;

    // Telegram rejects photos with height/width > 20; clamp by widening canvas subtly or scaling
    if (targetW + targetH > maxSum) {
      const ratio = maxSum / (targetW + targetH);
      targetW = Math.max(320, Math.floor(targetW * ratio));
      targetH = Math.max(200, Math.floor(targetH * ratio));
    }

    const needsResize = targetW !== w || targetH !== h;
    const exceedsAspect = targetH / targetW > maxAspect;

    if (!needsResize && !exceedsAspect) {
      return imageBuffer;
    }

    let pipeline = sharp(imageBuffer);
    if (needsResize) {
      pipeline = pipeline.resize(targetW, targetH, { fit: 'inside', withoutEnlargement: true });
    }
    if (exceedsAspect) {
      // Pad left/right white margin slightly so aspect ratio stays <= 19:1 without cropping any row
      const minWidthForAspect = Math.ceil(targetH / maxAspect);
      const padTotal = Math.max(0, minWidthForAspect - targetW);
      const padLeft = Math.floor(padTotal / 2);
      const padRight = padTotal - padLeft;
      if (padTotal > 0) {
        pipeline = pipeline.extend({
          top: 0,
          bottom: 0,
          left: padLeft,
          right: padRight,
          background: { r: 255, g: 255, b: 255, alpha: 1 },
        });
      }
    }

    return await pipeline.jpeg({ quality: 92 }).toBuffer();
  } catch {
    return imageBuffer;
  }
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

interface ExtractedRow {
  cells: Array<{
    text: string;
    fillHex: string | null;
    fontHex: string | null;
    bold: boolean;
  }>;
  nonEmptyCount: number;
  firstNonEmptyText: string;
  isLikelyBannerOrSeparator: boolean;
}

/**
 * Renders ANY worksheet inside an Excel (.xlsx) workbook into 1 single crisp JPEG image
 * matching the exact WhatsApp cron sheet aesthetic (`header_bg` frosted banner, `#37474F`
 * slate headers, preserved ExcelJS cell/row colors, bold Calibri/Cairo typography, JPEG q=92).
 */
export async function renderExcelWorksheetToSinglePng(
  excelBuffer: Buffer,
  options: { sheetIndex?: number; title?: string; dateLabel?: string } = {}
): Promise<RenderedSheetImage | null> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(excelBuffer as any);
  const idx = options.sheetIndex ?? 0;
  const ws = wb.worksheets[idx] || wb.worksheets[0];
  if (!ws) return null;

  const sheetName = ws.name || `Sheet ${idx + 1}`;

  const rawRows: ExtractedRow[] = [];
  let maxCol = 0;

  ws.eachRow({ includeEmpty: false }, (row) => {
    const colCount = Math.min(row.cellCount || 0, 14);
    const cells: ExtractedRow['cells'] = [];
    let nonEmptyCount = 0;
    let firstNonEmptyText = '';

    for (let c = 1; c <= colCount; c++) {
      const cell = row.getCell(c);
      const txt = extractCellText(cell.value);
      const fillHex = extractCellFillHex(cell);
      const fontHex = extractCellFontHex(cell);
      const bold = Boolean((cell.font as any)?.bold);
      cells.push({ text: txt, fillHex, fontHex, bold });
      if (txt) {
        nonEmptyCount++;
        if (!firstNonEmptyText) firstNonEmptyText = txt;
        if (c > maxCol) maxCol = c;
      }
    }

    if (nonEmptyCount > 0) {
      rawRows.push({
        cells,
        nonEmptyCount,
        firstNonEmptyText,
        isLikelyBannerOrSeparator: nonEmptyCount === 1,
      });
    }
  });

  if (rawRows.length === 0 || maxCol === 0) {
    return null;
  }

  // Detect the real column header row (first row with >= 2 filled cells within first 6 rows)
  // and skip decorative Excel title/banner rows above it so the `header_bg` banner never double-stacks.
  let headerRowIdx = 0;
  for (let i = 0; i < Math.min(6, rawRows.length); i++) {
    if (rawRows[i].nonEmptyCount >= Math.min(2, maxCol)) {
      headerRowIdx = i;
      break;
    }
  }
  const effectiveRows = rawRows.slice(headerRowIdx);
  if (effectiveRows.length === 0) return null;

  // Cap extreme height to stay safely within sharp/Telegram limits while keeping 1 single image
  const MAX_RENDER_ROWS = 140;
  const truncatedExtra = Math.max(0, effectiveRows.length - MAX_RENDER_ROWS);
  const rows = effectiveRows.slice(0, MAX_RENDER_ROWS).map((r) => {
    const padded = r.cells.slice(0, maxCol);
    while (padded.length < maxCol) {
      padded.push({ text: '', fillHex: null, fontHex: null, bold: false });
    }
    return { ...r, cells: padded };
  });

  // Compute proportional column widths matching sheetImageGenerator.ts (1240px standard, up to 1560px for wide tables)
  const colCharMax: number[] = new Array(maxCol).fill(6);
  for (const r of rows) {
    if (r.isLikelyBannerOrSeparator && maxCol >= 3) continue;
    for (let c = 0; c < maxCol; c++) {
      const len = Math.min(34, r.cells[c].text.length);
      if (len > colCharMax[c]) colCharMax[c] = len;
    }
  }
  const rawColWidths = colCharMax.map((chars) => Math.max(70, Math.min(280, chars * 8.4 + 24)));
  const rawTotalWidth = rawColWidths.reduce((s, w) => s + w, 0);
  const width = maxCol >= 10 ? Math.min(1560, Math.max(1240, Math.round(rawTotalWidth))) : 1240;
  const scaleX = width / rawTotalWidth;
  const colWidths = rawColWidths.map((w) => w * scaleX);

  const headerHeight = 180;
  const tableHeaderHeight = 36;
  const rowHeight = rows.length > 75 ? 28 : 32;
  const separatorHeight = 28;
  const footerHeight = truncatedExtra > 0 ? 38 : 28;

  // Calculate exact table height
  let totalTableHeight = tableHeaderHeight;
  for (let i = 1; i < rows.length; i++) {
    const isSep = rows[i].isLikelyBannerOrSeparator && maxCol >= 3;
    totalTableHeight += isSep ? separatorHeight : rowHeight;
  }
  totalTableHeight += footerHeight;

  let tableSvgContent = `<rect width="${width}" height="${totalTableHeight}" fill="#FFFFFF"/>`;

  // Render Row 0 as the signature `#37474F` slate table header
  const hdrRow = rows[0];
  let colX = 0;
  hdrRow.cells.forEach((cell, cIdx) => {
    const w = colWidths[cIdx];
    const hdrId = `cp_genhdr_${cIdx}`;
    const maxChars = Math.max(Math.floor(w / 6.8), 5);
    const displayVal = cell.text.length > maxChars ? `${cell.text.slice(0, maxChars - 1)}…` : cell.text;
    tableSvgContent += `
      <clipPath id="${hdrId}"><rect x="${colX + 2}" y="0" width="${Math.max(4, w - 4)}" height="${tableHeaderHeight}"/></clipPath>
      <rect x="${colX}" y="0" width="${w}" height="${tableHeaderHeight}" fill="#37474F" stroke="#B2B2B2" stroke-width="0.8"/>
      <text clip-path="url(#${hdrId})" x="${colX + w / 2}" y="${tableHeaderHeight / 2 + 5}" font-family="'Calibri', 'Cairo', Arial, sans-serif" font-size="11.5" font-weight="bold" fill="#FFFFFF" text-anchor="middle">${escapeXml(displayVal)}</text>
    `;
    colX += w;
  });

  // Render data rows & full-width group separator bars
  let currentY = tableHeaderHeight;
  for (let rIdx = 1; rIdx < rows.length; rIdx++) {
    const r = rows[rIdx];
    const isSep = r.isLikelyBannerOrSeparator && maxCol >= 3;

    if (isSep) {
      const firstFill = r.cells.find((c) => c.fillHex)?.fillHex;
      const barFill = firstFill && firstFill !== '#FFFFFF' ? firstFill : '#455A64';
      const barTextFill = isDarkHex(barFill) ? '#FFFFFF' : '#0F172A';
      tableSvgContent += `
        <rect x="0" y="${currentY}" width="${width}" height="${separatorHeight}" fill="${barFill}" stroke="#B2B2B2" stroke-width="0.8"/>
        <text x="${width / 2}" y="${currentY + separatorHeight / 2 + 5}" font-family="'Calibri', 'Cairo', Arial, sans-serif" font-size="12" font-weight="bold" fill="${barTextFill}" text-anchor="middle">—  ${escapeXml(r.firstNonEmptyText.slice(0, 95))}  —</text>
      `;
      currentY += separatorHeight;
      continue;
    }

    const defaultBg = rIdx % 2 === 1 ? '#FFFFFF' : '#F5F7F8';
    let cellX = 0;
    for (let cIdx = 0; cIdx < maxCol; cIdx++) {
      const cell = r.cells[cIdx];
      const w = colWidths[cIdx];
      const bgFill = cell.fillHex && cell.fillHex !== '#FFFFFF' ? cell.fillHex : defaultBg;
      const isVipText = cell.text.toUpperCase() === 'VIP';
      let textColor = isVipText
        ? '#D32F2F'
        : cell.fontHex && cell.fontHex !== '#000000'
          ? cell.fontHex
          : isDarkHex(bgFill)
            ? '#FFFFFF'
            : '#000000';
      // Ensure contrast if Excel font color accidentally matches dark fill
      if (textColor === bgFill) {
        textColor = isDarkHex(bgFill) ? '#FFFFFF' : '#000000';
      }
      const isBold = isVipText || cell.bold || (cIdx >= 1 && cIdx <= 3 && maxCol <= 9);
      const cellId = `cp_g_${rIdx}_${cIdx}`;
      const maxChars = Math.max(Math.floor(w / 6.8), 5);
      const displayVal = cell.text.length > maxChars ? `${cell.text.slice(0, maxChars - 1)}…` : cell.text;

      tableSvgContent += `
        <clipPath id="${cellId}"><rect x="${cellX + 2}" y="${currentY}" width="${Math.max(4, w - 4)}" height="${rowHeight}"/></clipPath>
        <rect x="${cellX}" y="${currentY}" width="${w}" height="${rowHeight}" fill="${bgFill}" stroke="#D2D7D9" stroke-width="0.8"/>
        <text clip-path="url(#${cellId})" x="${cellX + w / 2}" y="${currentY + rowHeight / 2 + 4}" font-family="'Calibri', 'Cairo', Arial, sans-serif" font-size="11" font-weight="${isBold ? 'bold' : 'normal'}" fill="${textColor}" text-anchor="middle">${escapeXml(displayVal)}</text>
      `;
      cellX += w;
    }
    currentY += rowHeight;
  }

  if (truncatedExtra > 0) {
    tableSvgContent += `<text x="${width / 2}" y="${currentY + 22}" font-family="'Calibri', 'Cairo', Arial, sans-serif" font-size="12" font-weight="bold" fill="#455A64" text-anchor="middle">+ ${truncatedExtra} additional rows — tap Excel (.xlsx) for complete table</text>`;
  }

  const bannerTitle = (options.title && options.title !== sheetName ? sheetName : options.title || sheetName).slice(0, 42);
  const tableSvg = `<svg width="${width}" height="${totalTableHeight}" xmlns="http://www.w3.org/2000/svg">${tableSvgContent}</svg>`;
  const headerBuf = await createExcelHeaderBuffer(bannerTitle, width, headerHeight);
  const rawJpeg = await assembleSheetImage(headerBuf, tableSvg, width, headerHeight, totalTableHeight);
  const finalJpeg = await fitTelegramPhotoDimensions(rawJpeg);

  const safeSlug =
    sheetName
      .replace(/[^\w\u0600-\u06FF-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || `sheet_${idx + 1}`;

  const dataRowCount = Math.max(0, effectiveRows.length - 1);
  const titleText = options.title && options.title !== sheetName ? `${options.title} — ${sheetName}` : sheetName;
  const dateSuffix = options.dateLabel ? ` (${options.dateLabel})` : '';

  return {
    buffer: finalJpeg,
    fileName: `${safeSlug}.jpg`,
    sheetName,
    caption: `${titleText}${dateSuffix}\nRows: ${dataRowCount}`,
    rowCount: dataRowCount,
  };
}

/**
 * Renders every non-empty worksheet inside a multi-tab Excel workbook into 1 JPEG per tab.
 */
export async function renderAllWorkbookWorksheetsToPngs(
  excelBuffer: Buffer,
  title?: string,
  dateLabel?: string
): Promise<RenderedSheetImage[]> {
  const sheets = await listWorkbookSheetNames(excelBuffer);
  const results: RenderedSheetImage[] = [];
  for (const s of sheets.slice(0, 10)) {
    const img = await renderExcelWorksheetToSinglePng(excelBuffer, {
      sheetIndex: s.index,
      title,
      dateLabel,
    });
    if (img) results.push(img);
  }
  return results;
}
