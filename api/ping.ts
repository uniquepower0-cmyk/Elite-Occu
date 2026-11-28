import type { IncomingMessage, ServerResponse } from 'http';

const DEFAULT_ALLOWED_ORIGINS = [
  'https://elite-occu-gateway.pages.dev',
  'https://elite-occu.vercel.app',
  'https://elite-occu-mirror.vercel.app',
];

function normalizeOrigin(origin: string): string {
  return origin.trim().replace(/\/+$/, '');
}

export function resolvePingNodeLabel(
  env: Record<string, string | undefined> = process.env,
): string {
  const explicit = String(env.NODE_LABEL || env.VERCEL_NODE_LABEL || '').trim().toLowerCase();
  if (explicit) return explicit;
  const hostHint = String(env.VERCEL_PROJECT_PRODUCTION_URL || env.VERCEL_URL || '').trim().toLowerCase();
  if (hostHint.includes('elite-occu-mirror')) return 'mirror';
  return 'primary';
}

export function resolvePingCorsOrigin(
  requestOrigin: string | undefined,
  env: Record<string, string | undefined> = process.env,
): string {
  const rawGateway = String(env.GATEWAY_ORIGIN || '').trim();
  if (rawGateway === '*') return '*';

  const configured = rawGateway
    ? rawGateway
        .split(',')
        .map(normalizeOrigin)
        .filter(Boolean)
    : [];

  const allowSet = new Set<string>([...DEFAULT_ALLOWED_ORIGINS, ...configured]);
  const incoming = requestOrigin ? normalizeOrigin(requestOrigin) : '';

  if (incoming && allowSet.has(incoming)) {
    return incoming;
  }
  return configured[0] || DEFAULT_ALLOWED_ORIGINS[0];
}

export default function handler(req: IncomingMessage, res: ServerResponse) {
  const reqOrigin = typeof req.headers?.origin === 'string' ? req.headers.origin : undefined;
  const allowOrigin = resolvePingCorsOrigin(reqOrigin);

  res.setHeader('Access-Control-Allow-Origin', allowOrigin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.statusCode = 200;

  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  res.end(
    JSON.stringify({
      ok: true,
      node: resolvePingNodeLabel(),
      ts: Date.now(),
    })
  );
}
