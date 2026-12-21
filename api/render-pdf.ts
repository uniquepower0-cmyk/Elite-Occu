import type { IncomingMessage, ServerResponse } from 'http';
import crypto from 'crypto';
import chromium from '@sparticuz/chromium';
import puppeteer from 'puppeteer-core';

const MAX_CLOCK_SKEW_SEC = 300;
const MAX_HTML_BYTES = 12 * 1024 * 1024; // 12 MB safety ceiling

function verifyHmacRequest(params: {
  rawBody: string;
  timestampHeader: string | string[] | undefined;
  signatureHeader: string | string[] | undefined;
  secret: string;
}): { ok: boolean; error?: string } {
  const secret = (params.secret || '').trim();
  if (!secret) {
    return { ok: false, error: 'Server signing secret is not configured.' };
  }
  const tsRaw = Array.isArray(params.timestampHeader)
    ? params.timestampHeader[0]
    : params.timestampHeader;
  const sigRaw = Array.isArray(params.signatureHeader)
    ? params.signatureHeader[0]
    : params.signatureHeader;
  if (!tsRaw || !sigRaw) {
    return { ok: false, error: 'Missing HMAC timestamp or signature header.' };
  }
  const tsSec = Number.parseInt(String(tsRaw).trim(), 10);
  if (!Number.isFinite(tsSec)) {
    return { ok: false, error: 'Invalid HMAC timestamp header.' };
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - tsSec) > MAX_CLOCK_SKEW_SEC) {
    return { ok: false, error: 'HMAC signature timestamp expired.' };
  }
  const expectedHex = crypto
    .createHmac('sha256', secret)
    .update(`${tsSec}.${params.rawBody}`)
    .digest('hex');
  const provided = Buffer.from(String(sigRaw).trim().toLowerCase(), 'utf8');
  const expected = Buffer.from(expectedHex.toLowerCase(), 'utf8');
  if (provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) {
    return { ok: false, error: 'Invalid HMAC signature.' };
  }
  return { ok: true };
}

function sanitizePdfFileName(name: string | undefined): string {
  const cleaned = String(name || 'document.pdf')
    .replace(/[\\/:*?"<>|\r\n\t]+/g, '_')
    .replace(/\.html?$/i, '')
    .trim();
  const base = cleaned || 'document';
  return base.toLowerCase().endsWith('.pdf') ? base : `${base}.pdf`;
}

function sendJson(res: ServerResponse, statusCode: number, body: Record<string, any>): void {
  const payload = JSON.stringify(body);
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', Buffer.byteLength(payload, 'utf8'));
  res.end(payload);
}

async function readRawBody(req: IncomingMessage & { body?: any }): Promise<string> {
  if (typeof req.body === 'string') {
    return req.body;
  }
  if (Buffer.isBuffer(req.body)) {
    return req.body.toString('utf8');
  }
  if (req.body && typeof req.body === 'object') {
    return JSON.stringify(req.body);
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

export default async function handler(
  req: IncomingMessage & { body?: any },
  res: ServerResponse
) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return sendJson(res, 405, { error: 'Method Not Allowed' });
  }

  let browser: Awaited<ReturnType<typeof puppeteer.launch>> | null = null;
  try {
    const rawBody = await readRawBody(req);
    if (!rawBody) {
      return sendJson(res, 400, { error: 'Empty request body.' });
    }
    if (Buffer.byteLength(rawBody, 'utf8') > MAX_HTML_BYTES) {
      return sendJson(res, 413, { error: 'HTML payload exceeds maximum allowed size.' });
    }

    const secret = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY || '').trim();
    const auth = verifyHmacRequest({
      rawBody,
      timestampHeader: req.headers['x-vip-alert-timestamp'],
      signatureHeader: req.headers['x-vip-alert-signature'],
      secret,
    });
    if (!auth.ok) {
      return sendJson(res, 401, { error: auth.error || 'Unauthorized' });
    }

    let parsed: { html?: string; fileName?: string };
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      return sendJson(res, 400, { error: 'Invalid JSON payload.' });
    }

    const htmlContent = String(parsed?.html || '');
    if (!htmlContent.trim()) {
      return sendJson(res, 400, { error: 'Missing "html" field.' });
    }

    const pdfFileName = sanitizePdfFileName(parsed?.fileName);
    const executablePath = await chromium.executablePath();

    browser = await puppeteer.launch({
      args: chromium.args,
      defaultViewport: { width: 1280, height: 800 },
      executablePath,
      headless: true,
    });

    const page = await browser.newPage();
    await page.setContent(htmlContent, { waitUntil: 'domcontentloaded', timeout: 20000 });
    const pdfUint8 = await page.pdf({
      format: 'A4',
      printBackground: true,
      preferCSSPageSize: true,
      margin: {
        top: '10mm',
        right: '12mm',
        bottom: '12mm',
        left: '12mm',
      },
    });

    const pdfBuffer = Buffer.from(pdfUint8);
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${pdfFileName}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Length', pdfBuffer.length);
    res.end(pdfBuffer);
  } catch (err: any) {
    console.error('[api/render-pdf] PDF render failed:', err?.message || err);
    return sendJson(res, 500, {
      error: 'Failed to render PDF',
      detail: err?.message || String(err),
    });
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
  }
}
