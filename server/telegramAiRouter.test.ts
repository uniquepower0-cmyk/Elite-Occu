import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  TelegramAiRouter,
  DEFAULT_GEMINI_MODEL,
} from './services/telegramAiRouter';
import type { NemotronToolExecutors } from './services/nemotronAgentService';

function createMockExecutors(): NemotronToolExecutors {
  return {
    getHospitalData: vi.fn(async (section) => ({
      section,
      admittedInpatientsCount: 49,
      totalOccupied: 49,
    })),
    lookupPatient: vi.fn(async (query) => ({ query, matches: [] })),
    getSystemHealth: vi.fn(async () => ({ status: 'ok' })),
    downloadReport: vi.fn(async (reportId) => ({
      buffer: Buffer.from('excel-bytes'),
      fileName: `${reportId}.xlsx`,
      label: `Report ${reportId}`,
    })),
    sendWhatsAppReport: vi.fn(async (mode) => ({ success: true, mode })),
    getGatewayPingStatus: vi.fn(async () => ({ ok: true })),
  };
}

describe('TelegramAiRouter (Gemini 1st resort -> Nemotron fallback)', () => {
  const origGeminiKey = process.env.GEMINI_API_KEY;
  const origGeminiModel = process.env.GEMINI_MODEL;
  const origNvidiaKey = process.env.NVIDIA_API_KEY;

  beforeEach(() => {
    process.env.GEMINI_API_KEY = 'test-gemini-key';
    delete process.env.GEMINI_MODEL;
    process.env.NVIDIA_API_KEY = 'test-nvidia-key';
  });

  afterEach(() => {
    if (origGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = origGeminiKey;
    if (origGeminiModel === undefined) delete process.env.GEMINI_MODEL;
    else process.env.GEMINI_MODEL = origGeminiModel;
    if (origNvidiaKey === undefined) delete process.env.NVIDIA_API_KEY;
    else process.env.NVIDIA_API_KEY = origNvidiaKey;
    vi.restoreAllMocks();
  });

  it('uses Gemini 3.8 Flash as 1st resort and executes function calls cleanly', async () => {
    const router = new TelegramAiRouter();
    const executors = createMockExecutors();

    const fakeFetch = vi
      .fn()
      // Round 1: Gemini returns a functionCall for get_hospital_data
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [
                    {
                      functionCall: {
                        name: 'get_hospital_data',
                        args: { section: 'summary' },
                      },
                    },
                  ],
                },
              },
            ],
          }),
      })
      // Round 2: Gemini returns final natural Egyptian Arabic answer
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [{ text: 'حالياً فيه 49 حالة محجوزة في المستشفى.' }],
                },
              },
            ],
          }),
      });

    const result = await router.chat(101, 'كام حالة محجوزة دلوقتي؟', executors, fakeFetch as any);

    expect(result.provider).toBe('gemini');
    expect(result.modelUsed).toBe(DEFAULT_GEMINI_MODEL);
    expect(result.replyText).toContain('49');
    expect(executors.getHospitalData).toHaveBeenCalledWith('summary', undefined, undefined);
    expect(String(fakeFetch.mock.calls[0][0])).toContain(
      `models/${DEFAULT_GEMINI_MODEL}:generateContent`
    );
  });

  it('cascades Gemini models on 429/404 (3.8-flash -> 3.6-flash)', async () => {
    const router = new TelegramAiRouter();
    const executors = createMockExecutors();

    const fakeFetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        text: async () => JSON.stringify({ error: { message: 'Quota exceeded' } }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [{ text: 'Answered via Gemini 3.6 Flash.' }],
                },
              },
            ],
          }),
      });

    const result = await router.chat(102, 'Hospital summary?', executors, fakeFetch as any);

    expect(result.provider).toBe('gemini');
    expect(result.modelUsed).toBe('gemini-3.6-flash');
    expect(result.replyText).toContain('3.6 Flash');
    expect(fakeFetch).toHaveBeenCalledTimes(2);
  });

  it('automatically falls back to Nemotron when all Gemini models fail', async () => {
    const router = new TelegramAiRouter();
    const executors = createMockExecutors();

    const fakeFetch = vi
      .fn()
      // 3 Gemini cascade attempts fail with 429
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        text: async () => JSON.stringify({ error: { message: 'RPD limit reached' } }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        text: async () => JSON.stringify({ error: { message: 'RPD limit reached' } }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        text: async () => JSON.stringify({ error: { message: 'RPD limit reached' } }),
      })
      // 4th call: Nemotron succeeds
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: 'There are 49 admitted inpatients right now (via Nemotron).',
                },
              },
            ],
          }),
      });

    const result = await router.chat(103, 'How many admitted cases?', executors, fakeFetch as any);

    expect(result.provider).toBe('nemotron');
    expect(result.geminiError).toContain('429');
    expect(result.replyText).toContain('49');
    expect(String(fakeFetch.mock.calls[3][0])).toContain('integrate.api.nvidia.com');
  });

  it('uses Nemotron directly when GEMINI_API_KEY is not set', async () => {
    delete process.env.GEMINI_API_KEY;
    const router = new TelegramAiRouter();
    const executors = createMockExecutors();

    const fakeFetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          choices: [
            { message: { role: 'assistant', content: 'Nemotron direct reply.' } },
          ],
        }),
    });

    const result = await router.chat(104, 'Hello', executors, fakeFetch as any);

    expect(result.provider).toBe('nemotron');
    expect(result.geminiError).toBeUndefined();
    expect(fakeFetch).toHaveBeenCalledTimes(1);
  });

  it('checkGeminiModelAvailability reports active model and recommended fallback', async () => {
    const router = new TelegramAiRouter();
    const fakeFetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        models: [
          { name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/gemini-3.6-flash', supportedGenerationMethods: ['generateContent'] },
        ],
      }),
    });

    const check = await router.checkGeminiModelAvailability(fakeFetch as any);
    expect(check.configured).toBe(true);
    expect(check.requestedModel).toBe('gemini-3.8-flash');
    expect(check.available).toBe(true);
    expect(check.matchingGeminiModels).toContain('gemini-3.8-flash');
  });
});
