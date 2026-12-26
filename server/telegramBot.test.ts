import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  TelegramBotService,
  normalizeTelegramCommand,
  type TelegramBotHandlers,
  type TelegramUpdate,
} from './services/telegramBotService';

let _nextTestUpdateId = 1;
function createUpdate(text: string, chatId = 123456, messageId = 10): TelegramUpdate {
  return {
    update_id: _nextTestUpdateId++,
    message: {
      message_id: messageId,
      from: { id: chatId, first_name: 'Tester' },
      chat: { id: chatId, type: 'private' },
      text,
    },
  };
}

describe('normalizeTelegramCommand', () => {
  it('normalizes plain text, casing, slashes, and bot mentions', () => {
    expect(normalizeTelegramCommand('Refined')).toBe('refined');
    expect(normalizeTelegramCommand('  /refined  ')).toBe('refined');
    expect(normalizeTelegramCommand('/Refined@EliteHospitalBot')).toBe('refined');
    expect(normalizeTelegramCommand('Duty')).toBe('duty');
    expect(normalizeTelegramCommand('whatsapp')).toBe('whatsapp');
    expect(normalizeTelegramCommand('WhatsApp')).toBe('whatsapp');
    expect(normalizeTelegramCommand('image')).toBe('image');
    expect(normalizeTelegramCommand('/IMAGE')).toBe('image');
    expect(normalizeTelegramCommand('')).toBe('');
  });
});

describe('TelegramBotService.handleUpdate', () => {
  const originalToken = process.env.TELEGRAM_BOT_TOKEN;
  let bot: TelegramBotService;
  let handlers: TelegramBotHandlers;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    process.env.TELEGRAM_BOT_TOKEN = '123456:TEST_TOKEN';
    bot = new TelegramBotService();

    fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({ ok: true, result: { message_id: 99 } }),
    });
    vi.stubGlobal('fetch', fetchMock);

    handlers = {
      onRefined: vi.fn().mockResolvedValue({
        buffer: Buffer.from('refined-xlsx-bytes'),
        fileName: 'Combined_Hospital_Refined_Report_2026-11-19.xlsx',
        dateLabel: '2026-11-19',
        caption: 'Refined Combined Sheet (2026-11-19)',
      }),
      onDuty: vi.fn().mockResolvedValue({
        buffer: Buffer.from('duty-xlsx-bytes'),
        fileName: 'Combined_Hospital_Report_2026-11-19.xlsx',
        dateLabel: '2026-11-19',
        caption: 'Combined Duty Manager Sheet (2026-11-19)',
      }),
      onWhatsapp: vi.fn().mockResolvedValue({
        success: true,
        sentCount: 1,
        fileName: 'Combined_Hospital_Refined_Report_2026-11-19.xlsx',
      }),
      onImage: vi.fn().mockResolvedValue({
        success: true,
        sentCount: 5,
        totalSheets: 5,
      }),
    };
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (originalToken === undefined) {
      delete process.env.TELEGRAM_BOT_TOKEN;
    } else {
      process.env.TELEGRAM_BOT_TOKEN = originalToken;
    }
  });

  it('handles "Refined" by fetching Refined Combined Sheet and replying with sendDocument', async () => {
    const result = await bot.handleUpdate(createUpdate('Refined', 55501, 42), handlers);
    expect(result).toEqual({ handled: true, command: 'refined' });
    expect(handlers.onRefined).toHaveBeenCalledTimes(1);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toContain('/sendChatAction');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      chat_id: 55501,
      action: 'upload_document',
    });

    expect(fetchMock.mock.calls[1][0]).toContain('/sendDocument');
    const formData = fetchMock.mock.calls[1][1].body as FormData;
    expect(formData.get('chat_id')).toBe('55501');
    const doc = formData.get('document') as File;
    expect(doc.name).toBe('Combined_Hospital_Refined_Report_2026-11-19.xlsx');
  });

  it('handles "Duty" by fetching Combined Duty Manager Sheet and replying with sendDocument', async () => {
    const result = await bot.handleUpdate(createUpdate('Duty', 55502, 43), handlers);
    expect(result).toEqual({ handled: true, command: 'duty' });
    expect(handlers.onDuty).toHaveBeenCalledTimes(1);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toContain('/sendDocument');
    const formData = fetchMock.mock.calls[1][1].body as FormData;
    expect(formData.get('chat_id')).toBe('55502');
    const doc = formData.get('document') as File;
    expect(doc.name).toBe('Combined_Hospital_Report_2026-11-19.xlsx');
  });

  it('handles "whatsapp" by triggering WhatsApp Excel automation and replying "Sent to Elite Buzz Group"', async () => {
    const result = await bot.handleUpdate(createUpdate('whatsapp', 77701, 50), handlers);
    expect(result).toEqual({ handled: true, command: 'whatsapp' });
    expect(handlers.onWhatsapp).toHaveBeenCalledTimes(1);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toContain('/sendMessage');
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({
      chat_id: 77701,
      text: 'Sent to Elite Buzz Group',
      reply_parameters: { message_id: 50 },
    });
  });

  it('handles "image" by triggering WhatsApp Images automation and replying "Combined Images sent to Elite Buzz Group"', async () => {
    const result = await bot.handleUpdate(createUpdate('image', 88801, 51), handlers);
    expect(result).toEqual({ handled: true, command: 'image' });
    expect(handlers.onImage).toHaveBeenCalledTimes(1);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toContain('/sendMessage');
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({
      chat_id: 88801,
      text: 'Combined Images sent to Elite Buzz Group',
      reply_parameters: { message_id: 51 },
    });
  });

  it('reports an error instead of success when WhatsApp broadcast fails', async () => {
    handlers.onWhatsapp = vi.fn().mockResolvedValue({
      success: false,
      error: 'WhatsApp instance is not connected',
    });

    await bot.handleUpdate(createUpdate('whatsapp', 99901, 60), handlers);
    const body = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(body.text).toContain('Failed to send to WhatsApp');
    expect(body.text).toContain('WhatsApp instance is not connected');
  });

  it('routes natural-language messages to onNaturalLanguage while fast-path commands bypass it', async () => {
    const onNaturalLanguage = vi.fn().mockResolvedValue({
      replyText: 'Primary is online (140ms) and Mirror is online (205ms).',
      documents: [
        {
          buffer: Buffer.from('xlsx-data'),
          fileName: 'OR_Combined_Report.xlsx',
          caption: 'OR Combined Report',
        },
      ],
    });
    handlers.onNaturalLanguage = onNaturalLanguage;

    // 1. Fast-path "Refined" must NOT call onNaturalLanguage
    await bot.handleUpdate(createUpdate('Refined', 55501, 70), handlers);
    expect(onNaturalLanguage).not.toHaveBeenCalled();

    // 2. Natural-language question MUST call onNaturalLanguage and deliver doc + text
    fetchMock.mockClear();
    const nlRes = await bot.handleUpdate(
      createUpdate('Check gateway ping and send me the OR combined sheet', 55501, 71),
      handlers
    );
    expect(nlRes).toEqual({ handled: true, command: 'natural_language' });
    expect(onNaturalLanguage).toHaveBeenCalledWith(
      55501,
      'Check gateway ping and send me the OR combined sheet'
    );
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls.some((u) => u.includes('/sendDocument'))).toBe(true);
    expect(urls.some((u) => u.includes('/sendMessage'))).toBe(true);
  });

  it('prevents duplicate replies across separate instances sharing claimDedupeKey (Primary + Mirror)', async () => {
    const sharedClaims = new Set<string>();
    const claimDedupeKey = vi.fn(async (key: string) => {
      if (sharedClaims.has(key)) return false;
      sharedClaims.add(key);
      return true;
    });

    const primaryBot = new TelegramBotService();
    const mirrorBot = new TelegramBotService();
    primaryBot.setDedupeClaimer(claimDedupeKey);
    mirrorBot.setDedupeClaimer(claimDedupeKey);

    const onCallbackQuery = vi.fn().mockResolvedValue({
      replyText: 'Hospital KPI Snapshot',
      callbackToast: 'Updated',
    });
    handlers.onCallbackQuery = onCallbackQuery;

    const update: TelegramUpdate = {
      update_id: 900001,
      callback_query: {
        id: 'cq_1',
        from: { id: 55501, first_name: 'Owner' },
        message: { message_id: 101, chat: { id: 55501, type: 'private' } },
        data: 'cc:summary',
      },
    };

    const [r1, r2] = await Promise.all([
      primaryBot.handleUpdate(update, handlers),
      mirrorBot.handleUpdate(update, handlers),
    ]);

    expect([r1.command, r2.command].sort()).toEqual(['callback:summary', 'duplicate']);
    expect(onCallbackQuery).toHaveBeenCalledTimes(1);
    const sendCalls = fetchMock.mock.calls.filter((c) => String(c[0]).includes('/sendMessage'));
    expect(sendCalls).toHaveLength(1);
  });

  it('suppresses rapid double-tap on inline buttons with different update_ids and answers callback immediately', async () => {
    const callOrder: string[] = [];
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).includes('/answerCallbackQuery')) callOrder.push('answerCallbackQuery');
      if (String(url).includes('/sendMessage')) callOrder.push('sendMessage');
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        json: async () => ({ ok: true, result: { message_id: 102 } }),
      };
    });

    const onCallbackQuery = vi.fn(async () => {
      callOrder.push('onCallbackQuery');
      return { replyText: 'Combined Images sent to Elite Buzz Group.', callbackToast: 'Sent!' };
    });
    handlers.onCallbackQuery = onCallbackQuery;

    const tap1: TelegramUpdate = {
      update_id: 900010,
      callback_query: {
        id: 'cq_tap_1',
        from: { id: 55501, first_name: 'Owner' },
        message: { message_id: 202, chat: { id: 55501, type: 'private' } },
        data: 'cc:wa_go:refined_images',
      },
    };
    const tap2: TelegramUpdate = {
      update_id: 900011,
      callback_query: {
        id: 'cq_tap_2',
        from: { id: 55501, first_name: 'Owner' },
        message: { message_id: 202, chat: { id: 55501, type: 'private' } },
        data: 'cc:wa_go:refined_images',
      },
    };

    const first = await bot.handleUpdate(tap1, handlers);
    const second = await bot.handleUpdate(tap2, handlers);

    expect(first).toEqual({ handled: true, command: 'callback:wa_go' });
    expect(second).toEqual({ handled: true, command: 'duplicate_callback' });
    expect(onCallbackQuery).toHaveBeenCalledTimes(1);
    // Immediate ack must fire before sendMessage
    expect(callOrder[0]).toBe('answerCallbackQuery');
  });

  it('suppresses rapid duplicate text/reply-keyboard bursts with different update_ids', async () => {
    const first = await bot.handleUpdate(createUpdate('Refined', 55599, 801), handlers);
    const second = await bot.handleUpdate(createUpdate('Refined', 55599, 802), handlers);

    expect(first).toEqual({ handled: true, command: 'refined' });
    expect(second).toEqual({ handled: true, command: 'duplicate_burst' });
    expect(handlers.onRefined).toHaveBeenCalledTimes(1);
  });
});
