import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  GreenApiService,
  getRecipientChatIds,
  resolveRecipientChatIds,
  getConfiguredRecipientChannels,
  isValidWhatsAppChatId,
} from './services/greenApiService.js';

describe('GreenApiService dual-instance strict mode & recipient routing', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps sender instance strictly isolated from listener credentials (no fallback)', async () => {
    const env = {
      GREEN_API_INSTANCE_ID: 'listener-111',
      GREEN_API_TOKEN: 'listener-token',
      GREEN_API_DEPUTY_CHAT_ID: '201000000000@c.us',
    };

    const listener = new GreenApiService({
      instanceIdEnvKey: 'GREEN_API_INSTANCE_ID',
      tokenEnvKey: 'GREEN_API_TOKEN',
      role: 'listener',
      env,
    });
    const sender = new GreenApiService({
      instanceIdEnvKey: 'GREEN_API_SENDER_INSTANCE_ID',
      tokenEnvKey: 'GREEN_API_SENDER_TOKEN',
      role: 'sender',
      env,
    });

    expect(listener.hasCredentials()).toBe(true);
    expect(listener.isConfigured()).toBe(true);
    expect(sender.hasCredentials()).toBe(false);
    expect(sender.isConfigured()).toBe(false);
    expect(await sender.getStateInstance()).toBe('notConfigured');
    await expect(sender.sendTextMessage('201000000000@c.us', 'hi')).rejects.toThrow(
      /GREEN_API_SENDER_INSTANCE_ID/
    );
  });

  it('resolves and deduplicates Elite Buzz, Deputy, and Doctor Call channels without using GREEN_API_GROUP_IDS', () => {
    const env = {
      GREEN_API_GROUP_IDS: 'legacy-mazingers@g.us',
      GREEN_API_ELITE_BUZZ_GROUP_ID: 'elite-1@g.us, shared@g.us',
      GREEN_API_DEPUTY_CHAT_ID: '201111111111@c.us',
      GREEN_API_DOCTOR_CALL_CHAT_ID: 'doctor-1@g.us, shared@g.us',
    };

    expect(getRecipientChatIds('elite_buzz', env)).toEqual(['elite-1@g.us', 'shared@g.us']);
    expect(getRecipientChatIds('deputy', env)).toEqual(['201111111111@c.us']);
    expect(getRecipientChatIds('doctor_call', env)).toEqual(['doctor-1@g.us', 'shared@g.us']);

    const combined = resolveRecipientChatIds(['deputy', 'elite_buzz', 'doctor_call'], env);
    expect(combined).toEqual(['201111111111@c.us', 'elite-1@g.us', 'shared@g.us', 'doctor-1@g.us']);
    expect(combined).not.toContain('legacy-mazingers@g.us');

    const status = getConfiguredRecipientChannels(env);
    expect(status.elite_buzz.configured).toBe(true);
    expect(status.deputy.count).toBe(1);
    expect(status.doctor_call.count).toBe(2);
  });

  it('routes mixed batch entries to per-entry channels using a single getStateInstance call', async () => {
    const env = {
      GREEN_API_SENDER_INSTANCE_ID: 'sender-222',
      GREEN_API_SENDER_TOKEN: 'sender-token',
      GREEN_API_DEPUTY_CHAT_ID: 'deputy@c.us',
      GREEN_API_ELITE_BUZZ_GROUP_ID: 'elite@g.us',
      GREEN_API_DOCTOR_CALL_CHAT_ID: 'doctor@g.us',
    };

    const sender = new GreenApiService({
      instanceIdEnvKey: 'GREEN_API_SENDER_INSTANCE_ID',
      tokenEnvKey: 'GREEN_API_SENDER_TOKEN',
      role: 'sender',
      env,
    });

    const sentCalls: Array<{ chatId: string; kind: 'text' | 'file'; name?: string }> = [];
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      expect(u).toContain('waInstancesender-222');
      if (u.includes('/getStateInstance/')) {
        return new Response(JSON.stringify({ stateInstance: 'authorized' }), { status: 200 });
      }
      if (u.includes('/sendMessage/')) {
        const body = JSON.parse(String(init?.body || '{}'));
        sentCalls.push({ chatId: body.chatId, kind: 'text' });
        return new Response(JSON.stringify({ idMessage: 'msg-text' }), { status: 200 });
      }
      if (u.includes('/sendFileByUpload/')) {
        const form = init?.body as FormData;
        sentCalls.push({ chatId: String(form.get('chatId')), kind: 'file' });
        return new Response(JSON.stringify({ idMessage: 'msg-file' }), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${u}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await sender.broadcastRoutedMixedBatch(
      [
        {
          kind: 'image',
          itemKey: 'combined_sheets',
          fileBuffer: Buffer.from('occ'),
          fileName: '01_Occupancy.jpg',
          targetChannels: ['deputy', 'doctor_call'],
        },
        {
          kind: 'image',
          itemKey: 'simple_or_list',
          fileBuffer: Buffer.from('or'),
          fileName: 'OR.jpg',
          targetChannels: ['deputy', 'elite_buzz', 'doctor_call'],
        },
        {
          kind: 'text',
          itemKey: 'vip_cases_text',
          message: 'VIP List',
          targetChannels: ['deputy'],
        },
      ],
      0
    );

    const stateCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes('/getStateInstance/'));
    expect(stateCalls).toHaveLength(1);
    expect(res.sentImages).toBe(5); // Occupancy(2) + OR(3)
    expect(res.sentTexts).toBe(1);  // VIP(1)
    expect(res.deliveredChannels.sort()).toEqual(['deputy', 'doctor_call', 'elite_buzz']);
    expect(res.perChannelSent).toEqual({ deputy: 3, doctor_call: 2, elite_buzz: 1 });
    expect(sentCalls.filter((c) => c.chatId === 'deputy@c.us')).toHaveLength(3);
    expect(sentCalls.filter((c) => c.chatId === 'elite@g.us')).toHaveLength(1);
    expect(sentCalls.filter((c) => c.chatId === 'doctor@g.us')).toHaveLength(2);
  });

  it('caches authorized getStateInstance for 60s and retries HTTP 429 before succeeding', async () => {
    const env = {
      GREEN_API_SENDER_INSTANCE_ID: 'sender-429',
      GREEN_API_SENDER_TOKEN: 'sender-token',
      GREEN_API_DEPUTY_CHAT_ID: 'deputy@c.us',
    };

    const sender = new GreenApiService({
      instanceIdEnvKey: 'GREEN_API_SENDER_INSTANCE_ID',
      tokenEnvKey: 'GREEN_API_SENDER_TOKEN',
      role: 'sender',
      env,
      stateCacheTtlMs: 60_000,
      retryBaseDelayMs: 0,
    });

    let stateAttempts = 0;
    let sendAttempts = 0;
    const fetchMock = vi.fn(async (url: string | URL) => {
      const u = String(url);
      if (u.includes('/getStateInstance/')) {
        stateAttempts++;
        if (stateAttempts === 1) {
          return new Response('rate limited', { status: 429 });
        }
        return new Response(JSON.stringify({ stateInstance: 'authorized' }), { status: 200 });
      }
      if (u.includes('/sendMessage/')) {
        sendAttempts++;
        if (sendAttempts === 1) {
          return new Response('rate limited', { status: 429 });
        }
        return new Response(JSON.stringify({ idMessage: `msg-${sendAttempts}` }), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${u}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const r1 = await sender.broadcastTextMessage('Alert 1', ['deputy@c.us']);
    const r2 = await sender.broadcastTextMessage('Alert 2', ['deputy@c.us']);

    expect(r1[0].success).toBe(true);
    expect(r2[0].success).toBe(true);
    // 1st broadcast: 429 + retry OK (2 state calls). 2nd broadcast: served from 60s cache (0 new state calls).
    expect(stateAttempts).toBe(2);
    // 1st message: 429 + retry OK (2 calls). 2nd message: OK (1 call).
    expect(sendAttempts).toBe(3);
  });

  it('validates WhatsApp chat IDs and routes exclusively to explicitChatIds when forced', async () => {
    expect(isValidWhatsAppChatId('120363123456789012@g.us')).toBe(true);
    expect(isValidWhatsAppChatId('201001234567@c.us')).toBe(true);
    expect(isValidWhatsAppChatId('120363-1612345678@g.us')).toBe(true);
    expect(isValidWhatsAppChatId('not-a-chat-id')).toBe(false);
    expect(isValidWhatsAppChatId('')).toBe(false);

    const env = {
      GREEN_API_SENDER_INSTANCE_ID: 'sender-333',
      GREEN_API_SENDER_TOKEN: 'sender-token',
      GREEN_API_ELITE_BUZZ_GROUP_ID: '120363000000000001@g.us',
      GREEN_API_DOCTOR_CALL_CHAT_ID: '120363000000000002@g.us',
    };
    const sender = new GreenApiService({
      instanceIdEnvKey: 'GREEN_API_SENDER_INSTANCE_ID',
      tokenEnvKey: 'GREEN_API_SENDER_TOKEN',
      role: 'sender',
      env,
    });

    const deliveredTo: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        const u = String(url);
        if (u.includes('/getStateInstance/')) {
          return new Response(JSON.stringify({ stateInstance: 'authorized' }), { status: 200 });
        }
        if (u.includes('/sendMessage/')) {
          const body = JSON.parse(String(init?.body || '{}'));
          deliveredTo.push(body.chatId);
          return new Response(JSON.stringify({ idMessage: 'msg-forced' }), { status: 200 });
        }
        throw new Error(`Unexpected URL: ${u}`);
      })
    );

    const res = await sender.broadcastRoutedMixedBatch(
      [
        {
          kind: 'text',
          itemKey: 'early_discharge_cases',
          message: 'No Early Discharge Cases',
          targetChannels: ['elite_buzz', 'doctor_call'],
        },
      ],
      0,
      ['deputy'],
      ['120363999999999999@g.us']
    );

    expect(deliveredTo).toEqual(['120363999999999999@g.us']);
    expect(res.groups).toEqual(['120363999999999999@g.us']);
    expect(res.sentTexts).toBe(1);
    expect(res.errors).toEqual([]);
  });
});
