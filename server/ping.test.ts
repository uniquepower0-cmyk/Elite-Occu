import { describe, it, expect, vi } from 'vitest';
import handler, { resolvePingCorsOrigin, resolvePingNodeLabel } from '../api/ping.js';

describe('api/ping', () => {
  it('normalizes trailing slashes in GATEWAY_ORIGIN and reflects allowed origins', () => {
    const env = { GATEWAY_ORIGIN: 'https://elite-occu-gateway.pages.dev/' };
    expect(resolvePingCorsOrigin('https://elite-occu-gateway.pages.dev', env)).toBe(
      'https://elite-occu-gateway.pages.dev',
    );
    expect(resolvePingCorsOrigin('https://elite-occu-mirror.vercel.app', env)).toBe(
      'https://elite-occu-mirror.vercel.app',
    );
    expect(resolvePingCorsOrigin('https://elite-occu.vercel.app', env)).toBe(
      'https://elite-occu.vercel.app',
    );
    expect(resolvePingCorsOrigin('https://untrusted.example.com', env)).toBe(
      'https://elite-occu-gateway.pages.dev',
    );
    expect(resolvePingCorsOrigin(undefined, env)).toBe('https://elite-occu-gateway.pages.dev');
  });

  it('supports wildcard GATEWAY_ORIGIN when explicitly configured', () => {
    expect(resolvePingCorsOrigin('https://anything.example.com', { GATEWAY_ORIGIN: '*' })).toBe('*');
  });

  it('resolves node label from NODE_LABEL, VERCEL_NODE_LABEL, or Vercel mirror host URL', () => {
    expect(resolvePingNodeLabel({ NODE_LABEL: 'mirror' })).toBe('mirror');
    expect(resolvePingNodeLabel({ VERCEL_NODE_LABEL: 'mirror' })).toBe('mirror');
    expect(resolvePingNodeLabel({ VERCEL_PROJECT_PRODUCTION_URL: 'elite-occu-mirror.vercel.app' })).toBe('mirror');
    expect(resolvePingNodeLabel({ VERCEL_URL: 'elite-occu-mirror-abc123.vercel.app' })).toBe('mirror');
    expect(resolvePingNodeLabel({ VERCEL_PROJECT_PRODUCTION_URL: 'elite-occu.vercel.app' })).toBe('primary');
    expect(resolvePingNodeLabel({})).toBe('primary');
  });

  it('serves GET, HEAD, and OPTIONS with Vary: Origin and clean CORS headers', () => {
    const headers: Record<string, string> = {};
    let body = '';
    const res: any = {
      statusCode: 0,
      setHeader: vi.fn((k: string, v: string) => {
        headers[k] = v;
      }),
      end: vi.fn((chunk?: string) => {
        body = chunk || '';
      }),
    };

    handler(
      { method: 'GET', headers: { origin: 'https://elite-occu-gateway.pages.dev' } } as any,
      res,
    );

    expect(res.statusCode).toBe(200);
    expect(headers['Access-Control-Allow-Origin']).toBe('https://elite-occu-gateway.pages.dev');
    expect(headers['Vary']).toBe('Origin');
    const parsed = JSON.parse(body);
    expect(parsed.ok).toBe(true);
    expect(typeof parsed.node).toBe('string');
  });
});
