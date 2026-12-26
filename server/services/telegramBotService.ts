import dotenv from 'dotenv';
import {
  matchFastPathIntent,
  detectUserLanguage,
  formatFriendlyError,
} from './telegramNlu.js';
import {
  buildConfirmWhatsAppKeyboard,
  buildMainReplyKeyboard,
  extractDirectPatient360Query,
  isOwnerRestrictionActive,
  isTelegramOwner,
  matchZeroTokenMenuAction,
  type TelegramReplyMarkup,
  type ZeroTokenMenuAction,
} from './telegramCommandCenter.js';

dotenv.config({ quiet: true });

export interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    from?: {
      id: number;
      first_name?: string;
      username?: string;
    };
    chat: {
      id: number;
      type?: string;
    };
    text?: string;
    caption?: string;
    voice?: {
      file_id: string;
      mime_type?: string;
      duration?: number;
    };
    audio?: {
      file_id: string;
      mime_type?: string;
      duration?: number;
    };
    photo?: Array<{
      file_id: string;
      width?: number;
      height?: number;
    }>;
  };
  callback_query?: {
    id: string;
    from: {
      id: number;
      first_name?: string;
      username?: string;
    };
    message?: {
      message_id: number;
      chat: {
        id: number;
        type?: string;
      };
      document?: {
        file_id: string;
        file_name?: string;
        mime_type?: string;
        file_size?: number;
      };
    };
    data?: string;
  };
}

export interface TelegramCallbackContext {
  messageId?: number;
  document?: {
    file_id: string;
    file_name?: string;
    mime_type?: string;
    file_size?: number;
  };
}

export interface TelegramRichReply {
  replyText?: string;
  replyMarkup?: TelegramReplyMarkup;
  editMessageId?: number;
  photo?: {
    buffer: Buffer;
    fileName: string;
    caption?: string;
  };
  photos?: Array<{
    buffer: Buffer;
    fileName: string;
    caption?: string;
  }>;
  documents?: Array<{
    buffer: Buffer;
    fileName: string;
    caption?: string;
    mimeType?: string;
    replyMarkup?: TelegramReplyMarkup;
  }>;
  callbackToast?: string;
}

export interface TelegramDocumentResult {
  buffer: Buffer;
  fileName: string;
  dateLabel?: string;
  caption?: string;
}

export interface TelegramWhatsAppResult {
  success: boolean;
  sentCount?: number;
  totalSheets?: number;
  fileName?: string;
  error?: string;
}

export interface TelegramNaturalLanguageResult {
  replyText: string;
  documents?: Array<{
    buffer: Buffer;
    fileName: string;
    caption?: string;
    mimeType?: string;
    replyMarkup?: TelegramReplyMarkup;
  }>;
}

export type TelegramDedupeClaimer = (
  key: string,
  ttlSeconds: number
) => Promise<boolean>;

export interface TelegramBotHandlers {
  onRefined: () => Promise<TelegramDocumentResult>;
  onDuty: () => Promise<TelegramDocumentResult>;
  onWhatsapp: () => Promise<TelegramWhatsAppResult>;
  onImage: () => Promise<TelegramWhatsAppResult>;
  claimDedupeKey?: TelegramDedupeClaimer;
  onNaturalLanguage?: (
    chatId: number | string,
    text: string
  ) => Promise<TelegramNaturalLanguageResult | null>;
  onMenuAction?: (
    chatId: number | string,
    action: ZeroTokenMenuAction,
    isOwner: boolean
  ) => Promise<TelegramRichReply | null>;
  onPatient360?: (
    chatId: number | string,
    query: string,
    isOwner: boolean
  ) => Promise<TelegramRichReply | null>;
  onCallbackQuery?: (
    chatId: number | string,
    data: string,
    isOwner: boolean,
    context?: TelegramCallbackContext
  ) => Promise<TelegramRichReply | null>;
  onHmisCommand?: (
    chatId: number | string,
    query: string,
    isOwner: boolean
  ) => Promise<TelegramRichReply | null>;
  onHmisPendingReply?: (
    chatId: number | string,
    text: string,
    isOwner: boolean
  ) => Promise<TelegramRichReply | null>;
  onMultimodal?: (
    chatId: number | string,
    params: {
      kind: 'voice' | 'photo';
      mimeType: string;
      base64Data: string;
      caption?: string;
    }
  ) => Promise<TelegramNaturalLanguageResult | null>;
}

export interface SendDocumentOptions {
  chatId: number | string;
  fileBuffer: Buffer;
  fileName: string;
  caption?: string;
  replyToMessageId?: number;
  mimeType?: string;
  replyMarkup?: TelegramReplyMarkup;
}

export interface SendPhotoOptions {
  chatId: number | string;
  photoBuffer: Buffer;
  fileName?: string;
  caption?: string;
  replyToMessageId?: number;
  replyMarkup?: TelegramReplyMarkup;
}

const EXCEL_MIME_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export function normalizeTelegramCommand(rawText: string): string {
  const trimmed = (rawText || '').trim();
  if (!trimmed) return '';
  // Take first token if there are extra args, strip leading slashes and @bot_username suffix
  const firstToken = trimmed.split(/\s+/)[0] || '';
  const withoutSlash = firstToken.replace(/^\/+/, '');
  const withoutMention = withoutSlash.split('@')[0] || '';
  return withoutMention.trim().toLowerCase();
}

export class TelegramBotService {
  private pollingActive = false;
  private pollingOffset = 0;
  private seenDedupeKeys = new Map<string, number>();
  private externalDedupeClaimer: TelegramDedupeClaimer | null = null;
  private static readonly SEEN_DEDUPE_MAX = 1000;

  public setDedupeClaimer(claimer: TelegramDedupeClaimer | null): void {
    this.externalDedupeClaimer = claimer;
  }

  private claimLocalKey(key: string, ttlSeconds: number): boolean {
    const now = Date.now();
    const prevExpiry = this.seenDedupeKeys.get(key);
    if (prevExpiry !== undefined && prevExpiry > now) {
      return false;
    }
    this.seenDedupeKeys.set(key, now + Math.max(1, ttlSeconds) * 1000);
    if (this.seenDedupeKeys.size > TelegramBotService.SEEN_DEDUPE_MAX) {
      const oldestKey = this.seenDedupeKeys.keys().next().value;
      if (oldestKey !== undefined) this.seenDedupeKeys.delete(oldestKey);
    }
    return true;
  }

  private async claimDedupeKey(
    key: string,
    ttlSeconds: number,
    overrideClaimer?: TelegramDedupeClaimer | null
  ): Promise<boolean> {
    if (!this.claimLocalKey(key, ttlSeconds)) {
      return false;
    }
    const claimer = overrideClaimer ?? this.externalDedupeClaimer;
    if (!claimer) {
      return true;
    }
    try {
      const claimed = await claimer(key, ttlSeconds);
      return Boolean(claimed);
    } catch (err: any) {
      console.warn(
        `[TelegramBotService] Shared dedupe claim failed for ${key}; falling back to local cache:`,
        err?.message || err
      );
      return true;
    }
  }

  private getToken(): string {
    return (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  }

  public getWebhookSecret(): string {
    return (process.env.TELEGRAM_WEBHOOK_SECRET || '').trim();
  }

  public isConfigured(): boolean {
    return Boolean(this.getToken());
  }

  private getApiUrl(method: string): string {
    const token = this.getToken();
    if (!token) {
      throw new Error(
        'Telegram Bot is not configured: Missing TELEGRAM_BOT_TOKEN in environment variables.'
      );
    }
    return `https://api.telegram.org/bot${token}/${method}`;
  }

  private async callJsonApi<T = any>(
    method: string,
    payload?: Record<string, any>
  ): Promise<T> {
    const url = this.getApiUrl(method);
    const response = await fetch(url, {
      method: payload ? 'POST' : 'GET',
      headers: payload ? { 'Content-Type': 'application/json' } : undefined,
      body: payload ? JSON.stringify(payload) : undefined,
    });

    const data = (await response.json().catch(() => ({}))) as {
      ok?: boolean;
      result?: T;
      description?: string;
      error_code?: number;
    };

    if (!response.ok || !data.ok) {
      throw new Error(
        `Telegram API ${method} failed (HTTP ${response.status}): ${
          data.description || response.statusText || 'Unknown error'
        }`
      );
    }

    return data.result as T;
  }

  public async getMe(): Promise<{
    id: number;
    is_bot: boolean;
    first_name: string;
    username?: string;
  }> {
    return this.callJsonApi('getMe');
  }

  public async getWebhookInfo(): Promise<{
    url: string;
    has_custom_certificate?: boolean;
    pending_update_count?: number;
    last_error_date?: number;
    last_error_message?: string;
  }> {
    return this.callJsonApi('getWebhookInfo');
  }

  public async setWebhook(
    webhookUrl: string,
    secretToken?: string
  ): Promise<boolean> {
    const payload: Record<string, any> = {
      url: webhookUrl,
      allowed_updates: ['message', 'callback_query'],
    };
    const secret = (secretToken ?? this.getWebhookSecret()).trim();
    if (secret) {
      payload.secret_token = secret;
    }
    return this.callJsonApi<boolean>('setWebhook', payload);
  }

  public async setMyCommands(): Promise<boolean> {
    return this.callJsonApi<boolean>('setMyCommands', {
      commands: [
        { command: 'summary', description: 'Hospital KPI Dashboard Card & Summary' },
        { command: 'vips', description: 'Active Admitted VIP Cases' },
        { command: 'vacant', description: 'Vacant Rooms by Category & Floor' },
        { command: 'handover', description: 'Duty Manager Shift Handover Brief' },
        { command: 'hmis', description: 'Crawl Patient HMIS Docs (Rad, Lab, Invoices, Reports)' },
        { command: 'reports', description: 'One-Tap Excel Reports Menu' },
        { command: 'admin', description: 'Owner Admin & Sync Bridge Controls' },
        { command: 'myid', description: 'Show your Telegram Chat ID' },
        { command: 'refined', description: 'Get Refined Combined Sheet (.xlsx)' },
        { command: 'duty', description: 'Get Combined Duty Manager Sheet (.xlsx)' },
        { command: 'whatsapp', description: 'Send Refined Combined Sheet (.xlsx) to WhatsApp' },
        { command: 'image', description: 'Send Refined Combined Sheet Images to WhatsApp' },
      ],
    });
  }

  public async sendChatAction(
    chatId: number | string,
    action: 'typing' | 'upload_document' | 'upload_photo'
  ): Promise<void> {
    try {
      await this.callJsonApi('sendChatAction', {
        chat_id: chatId,
        action,
      });
    } catch (err: any) {
      // Non-fatal UX indicator failure
      console.warn('[TelegramBotService] sendChatAction warning:', err?.message || err);
    }
  }

  public async answerCallbackQuery(
    callbackQueryId: string,
    text?: string
  ): Promise<void> {
    try {
      await this.callJsonApi('answerCallbackQuery', {
        callback_query_id: callbackQueryId,
        ...(text ? { text: text.slice(0, 180) } : {}),
      });
    } catch (err: any) {
      console.warn('[TelegramBotService] answerCallbackQuery warning:', err?.message || err);
    }
  }

  public async sendMessage(
    chatId: number | string,
    text: string,
    replyToMessageId?: number,
    replyMarkup?: TelegramReplyMarkup
  ): Promise<any> {
    const payload: Record<string, any> = {
      chat_id: chatId,
      text,
    };
    if (replyToMessageId !== undefined) {
      payload.reply_parameters = { message_id: replyToMessageId };
    }
    if (replyMarkup) {
      payload.reply_markup = replyMarkup;
    }
    return this.callJsonApi('sendMessage', payload);
  }

  public async editMessageText(
    chatId: number | string,
    messageId: number,
    text: string,
    replyMarkup?: TelegramReplyMarkup
  ): Promise<any> {
    const payload: Record<string, any> = {
      chat_id: chatId,
      message_id: messageId,
      text: (text || '').slice(0, 4096),
    };
    if (replyMarkup) {
      payload.reply_markup = replyMarkup;
    }
    try {
      return await this.callJsonApi('editMessageText', payload);
    } catch (err: any) {
      const msg = String(err?.message || '').toLowerCase();
      if (msg.includes('message is not modified')) {
        return { message_id: messageId };
      }
      throw err;
    }
  }

  public async sendPhoto(options: SendPhotoOptions): Promise<any> {
    const url = this.getApiUrl('sendPhoto');
    const formData = new FormData();
    formData.append('chat_id', String(options.chatId));
    const fileName = options.fileName || 'kpi_dashboard.png';
    const isJpeg =
      /\.jpe?g$/i.test(fileName) ||
      (options.photoBuffer.length >= 2 && options.photoBuffer[0] === 0xff && options.photoBuffer[1] === 0xd8);
    formData.append(
      'photo',
      new Blob([new Uint8Array(options.photoBuffer)], { type: isJpeg ? 'image/jpeg' : 'image/png' }),
      fileName
    );
    if (options.caption) {
      formData.append('caption', options.caption.slice(0, 1000));
    }
    if (options.replyToMessageId !== undefined) {
      formData.append(
        'reply_parameters',
        JSON.stringify({ message_id: options.replyToMessageId })
      );
    }
    if (options.replyMarkup) {
      formData.append('reply_markup', JSON.stringify(options.replyMarkup));
    }

    const response = await fetch(url, { method: 'POST', body: formData });
    const data = (await response.json().catch(() => ({}))) as {
      ok?: boolean;
      result?: any;
      description?: string;
    };
    if (!response.ok || !data.ok) {
      throw new Error(
        `Telegram API sendPhoto failed (HTTP ${response.status}): ${
          data.description || response.statusText || 'Unknown error'
        }`
      );
    }
    return data.result;
  }

  public async downloadTelegramFile(
    fileId: string
  ): Promise<{ buffer: Buffer; filePath: string }> {
    const fileInfo = await this.callJsonApi<{ file_path?: string }>('getFile', {
      file_id: fileId,
    });
    const filePath = String(fileInfo?.file_path || '').trim();
    if (!filePath) {
      throw new Error('Telegram getFile did not return a file_path.');
    }
    const token = this.getToken();
    const downloadUrl = `https://api.telegram.org/file/bot${token}/${filePath}`;
    const res = await fetch(downloadUrl);
    if (!res.ok) {
      throw new Error(`Telegram file download failed (HTTP ${res.status})`);
    }
    const arrayBuf = await res.arrayBuffer();
    return { buffer: Buffer.from(arrayBuf), filePath };
  }

  private async deliverRichReply(
    chatId: number | string,
    reply: TelegramRichReply,
    replyToMessageId?: number
  ): Promise<void> {
    if (reply.photo) {
      await this.sendChatAction(chatId, 'upload_photo');
      await this.sendPhoto({
        chatId,
        photoBuffer: reply.photo.buffer,
        fileName: reply.photo.fileName,
        caption: reply.photo.caption || (reply.replyText && reply.replyText.length <= 950 ? reply.replyText : undefined),
        replyToMessageId,
        replyMarkup: !reply.replyText || reply.replyText.length <= 950 ? reply.replyMarkup : undefined,
      });
      if (reply.replyText && reply.replyText.length > 950) {
        await this.sendChunkedText(chatId, reply.replyText, undefined, reply.replyMarkup);
      }
    } else if (Array.isArray(reply.photos) && reply.photos.length > 0) {
      await this.sendChatAction(chatId, 'upload_photo');
      for (let i = 0; i < reply.photos.length; i++) {
        const p = reply.photos[i];
        const isLast = i === reply.photos.length - 1;
        await this.sendPhoto({
          chatId,
          photoBuffer: p.buffer,
          fileName: p.fileName,
          caption: p.caption,
          replyToMessageId: i === 0 ? replyToMessageId : undefined,
          replyMarkup: isLast && !reply.replyText ? reply.replyMarkup : undefined,
        });
      }
      if (reply.replyText) {
        await this.sendChunkedText(chatId, reply.replyText, undefined, reply.replyMarkup);
      }
    } else if (reply.replyText) {
      if (reply.editMessageId !== undefined && reply.replyText.length <= 4000) {
        try {
          await this.editMessageText(
            chatId,
            reply.editMessageId,
            reply.replyText,
            reply.replyMarkup
          );
        } catch {
          await this.sendChunkedText(chatId, reply.replyText, replyToMessageId, reply.replyMarkup);
        }
      } else {
        await this.sendChunkedText(chatId, reply.replyText, replyToMessageId, reply.replyMarkup);
      }
    }

    const docs = reply.documents || [];
    if (docs.length > 0) {
      await this.sendChatAction(chatId, 'upload_document');
      for (const doc of docs) {
        await this.sendDocument({
          chatId,
          fileBuffer: doc.buffer,
          fileName: doc.fileName,
          caption: doc.caption,
          mimeType: doc.mimeType,
          replyMarkup: doc.replyMarkup,
          replyToMessageId,
        });
      }
    }
  }

  private async sendChunkedText(
    chatId: number | string,
    replyText: string,
    replyToMessageId?: number,
    replyMarkup?: TelegramReplyMarkup
  ): Promise<void> {
    const clean = (replyText || '').trim();
    if (!clean) return;
    const maxLen = 4000;
    if (clean.length <= maxLen) {
      await this.sendMessage(chatId, clean, replyToMessageId, replyMarkup);
      return;
    }
    let remaining = clean;
    let first = true;
    while (remaining.length > 0) {
      let cut = remaining.length <= maxLen ? remaining.length : remaining.lastIndexOf('\n', maxLen);
      if (cut < Math.floor(maxLen * 0.5)) {
        cut = remaining.lastIndexOf(' ', maxLen);
      }
      if (cut <= 0 || remaining.length <= maxLen) {
        cut = Math.min(maxLen, remaining.length);
      }
      const chunk = remaining.slice(0, cut).trim();
      remaining = remaining.slice(cut).trim();
      const isLast = remaining.length === 0;
      if (chunk) {
        await this.sendMessage(
          chatId,
          chunk,
          first ? replyToMessageId : undefined,
          isLast ? replyMarkup : undefined
        );
        first = false;
      }
    }
  }

  public async sendDocument(options: SendDocumentOptions): Promise<any> {
    const url = this.getApiUrl('sendDocument');
    const mimeType = options.mimeType || EXCEL_MIME_TYPE;

    const formData = new FormData();
    formData.append('chat_id', String(options.chatId));
    formData.append(
      'document',
      new Blob([new Uint8Array(options.fileBuffer)], { type: mimeType }),
      options.fileName
    );
    if (options.caption) {
      formData.append('caption', options.caption);
    }
    if (options.replyToMessageId !== undefined) {
      formData.append(
        'reply_parameters',
        JSON.stringify({ message_id: options.replyToMessageId })
      );
    }
    if (options.replyMarkup) {
      formData.append('reply_markup', JSON.stringify(options.replyMarkup));
    }

    const response = await fetch(url, {
      method: 'POST',
      body: formData,
    });

    const data = (await response.json().catch(() => ({}))) as {
      ok?: boolean;
      result?: any;
      description?: string;
    };

    if (!response.ok || !data.ok) {
      throw new Error(
        `Telegram API sendDocument failed (HTTP ${response.status}): ${
          data.description || response.statusText || 'Unknown error'
        }`
      );
    }

    return data.result;
  }

  public async handleUpdate(
    update: TelegramUpdate,
    handlers: TelegramBotHandlers
  ): Promise<{ handled: boolean; command?: string }> {
    const startedAt = Date.now();

    // 0. Shared atomic deduplication across Primary, Mirror, and concurrent Vercel instances
    if (typeof update?.update_id === 'number' && Number.isFinite(update.update_id)) {
      const claimedUpdate = await this.claimDedupeKey(
        `tg_upd:${update.update_id}`,
        600,
        handlers.claimDedupeKey
      );
      if (!claimedUpdate) {
        console.log(
          JSON.stringify({
            event: 'telegram_update_deduped',
            updateId: update.update_id,
            reason: 'duplicate_update_id',
          })
        );
        return { handled: true, command: 'duplicate' };
      }
    }

    // 1. Handle inline keyboard button taps (`callback_query`)
    if (update?.callback_query) {
      const cq = update.callback_query;
      const chatId = cq.message?.chat?.id ?? cq.from?.id;
      const data = String(cq.data || '').trim();
      if (!chatId || !data) {
        void this.answerCallbackQuery(cq.id);
        return { handled: false };
      }

      // Guard against accidental double-taps (new update_id for same button press)
      const cbMsgId = cq.message?.message_id ?? 0;
      const isHeavyCallback =
        data.startsWith('cc:wa_go:') ||
        data === 'cc:hmis_pdf' ||
        data.startsWith('cc:hmis_go:') ||
        data.startsWith('cc:hmis_fa:') ||
        data.startsWith('cc:nd_c:') ||
        data.startsWith('cc:dc_c:') ||
        data.startsWith('cc:pp_doc:') ||
        data.startsWith('cc:pi_go:');
      const cbTtlSeconds = isHeavyCallback ? 60 : 8;
      const cbClaimed = await this.claimDedupeKey(
        `tg_cb:${chatId}:${cbMsgId}:${data.slice(0, 80)}`,
        cbTtlSeconds,
        handlers.claimDedupeKey
      );
      if (!cbClaimed) {
        void this.answerCallbackQuery(cq.id, 'Already processing...');
        console.log(
          JSON.stringify({
            event: 'telegram_update_deduped',
            updateId: update.update_id,
            route: `callback:${data.slice(0, 32)}`,
            reason: 'duplicate_callback_tap',
          })
        );
        return { handled: true, command: 'duplicate_callback' };
      }

      const ownerRestricted = isOwnerRestrictionActive();
      const isOwner = !ownerRestricted || isTelegramOwner(chatId);
      // Acknowledge async inline buttons immediately so Telegram clears the spinner and prevents double-taps
      const isImmediateAckCallback =
        isHeavyCallback ||
        data.startsWith('cc:simg:') ||
        data.startsWith('cc:report:') ||
        data.startsWith('cc:sboth:') ||
        data.startsWith('cc:stab:') ||
        data.startsWith('cc:sitem:') ||
        data === 'cc:summary' ||
        data === 'cc:vips' ||
        data === 'cc:handover' ||
        data.startsWith('cc:vacant:') ||
        data.startsWith('cc:unit:') ||
        data.startsWith('cc:p360:') ||
        data.startsWith('cc:nd_') ||
        data.startsWith('cc:dc_') ||
        data.startsWith('cc:pp_') ||
        data.startsWith('cc:pi_') ||
        data.startsWith('cc:hmis_') ||
        data.startsWith('cc:sync:');
      if (isImmediateAckCallback) {
        void this.answerCallbackQuery(cq.id, 'Working...');
      }
      try {
        if (handlers.onCallbackQuery) {
          const cbContext: TelegramCallbackContext | undefined =
            cq.message?.message_id !== undefined || cq.message?.document
              ? {
                  messageId: cq.message?.message_id,
                  document: cq.message?.document,
                }
              : undefined;
          const reply = await handlers.onCallbackQuery(chatId, data, isOwner, cbContext);
          if (!isImmediateAckCallback) {
            void this.answerCallbackQuery(cq.id, reply?.callbackToast);
          }
          if (reply) {
            await this.deliverRichReply(chatId, reply);
          }
          console.log(JSON.stringify({ event: 'telegram_update_handled', route: `callback:${data.slice(0, 32)}`, durationMs: Date.now() - startedAt }));
          return { handled: true, command: `callback:${data.split(':')[1] || 'action'}` };
        }
        await this.answerCallbackQuery(cq.id);
        return { handled: false };
      } catch (err: any) {
        await this.answerCallbackQuery(cq.id, 'Action failed');
        await this.sendMessage(chatId, formatFriendlyError(err, 'en')).catch(() => {});
        return { handled: true, command: 'callback_error' };
      }
    }

    const message = update?.message;
    if (!message || !message.chat?.id) {
      return { handled: false };
    }

    const chatId = message.chat.id;
    const messageId = message.message_id;

    // Message-level dedupe (guards against re-delivered message updates across nodes)
    if (typeof messageId === 'number' && Number.isFinite(messageId)) {
      const msgClaimed = await this.claimDedupeKey(
        `tg_msg:${chatId}:${messageId}`,
        600,
        handlers.claimDedupeKey
      );
      if (!msgClaimed) {
        console.log(
          JSON.stringify({
            event: 'telegram_update_deduped',
            updateId: update.update_id,
            chatId,
            messageId,
            reason: 'duplicate_message_id',
          })
        );
        return { handled: true, command: 'duplicate_message' };
      }
    }
    const ownerRestricted = isOwnerRestrictionActive();
    const isOwner = !ownerRestricted || isTelegramOwner(chatId);

    // 2. Handle Voice Notes & Photos (Multimodal via Gemini 3.8 Flash)
    const voiceOrAudio = message.voice || message.audio;
    const photos = Array.isArray(message.photo) && message.photo.length > 0 ? message.photo : null;
    if ((voiceOrAudio || photos) && handlers.onMultimodal) {
      try {
        await this.sendChatAction(chatId, 'typing');
        const kind: 'voice' | 'photo' = voiceOrAudio ? 'voice' : 'photo';
        const fileId = voiceOrAudio
          ? voiceOrAudio.file_id
          : photos![photos!.length - 1].file_id;
        const mimeType = voiceOrAudio
          ? voiceOrAudio.mime_type || 'audio/ogg'
          : 'image/jpeg';
        const downloaded = await this.downloadTelegramFile(fileId);
        const mmResult = await handlers.onMultimodal(chatId, {
          kind,
          mimeType,
          base64Data: downloaded.buffer.toString('base64'),
          caption: message.caption,
        });
        if (mmResult) {
          await this.deliverRichReply(
            chatId,
            { replyText: mmResult.replyText, documents: mmResult.documents },
            messageId
          );
          console.log(JSON.stringify({ event: 'telegram_update_handled', route: `multimodal:${kind}`, durationMs: Date.now() - startedAt }));
          return { handled: true, command: `multimodal_${kind}` };
        }
      } catch (err: any) {
        await this.sendMessage(chatId, formatFriendlyError(err, 'ar'), messageId).catch(() => {});
        return { handled: true, command: 'multimodal_error' };
      }
    }

    if (typeof message.text !== 'string') {
      return { handled: false };
    }

    const rawText = message.text.trim();
    if (!rawText) {
      return { handled: false };
    }

    const fastIntent = matchFastPathIntent(rawText);
    const userLang = detectUserLanguage(rawText);

    // Burst dedupe for repeated identical text/menu requests (e.g. double-tapped reply keyboard button)
    const normalizedBurst = rawText.toLowerCase().replace(/\s+/g, ' ').slice(0, 80);
    const burstTtlSeconds =
      fastIntent === 'whatsapp' || fastIntent === 'image' || fastIntent === 'refined' || fastIntent === 'duty'
        ? 30
        : 8;
    const burstClaimed = await this.claimDedupeKey(
      `tg_req:${chatId}:${normalizedBurst}`,
      burstTtlSeconds,
      handlers.claimDedupeKey
    );
    if (!burstClaimed) {
      console.log(
        JSON.stringify({
          event: 'telegram_update_deduped',
          updateId: update.update_id,
          chatId,
          messageId,
          reason: 'duplicate_text_burst',
        })
      );
      return { handled: true, command: 'duplicate_burst' };
    }

    try {
      // 3. Zero-token /hmis Patient Crawler command
      const hmisMatch = /^\/hmis(?:@[A-Za-z0-9_]+)?(?:\s+([\s\S]+))?$/i.exec(rawText);
      if (hmisMatch && handlers.onHmisCommand) {
        void this.sendChatAction(chatId, 'typing');
        const hmisQuery = (hmisMatch[1] || '').trim();
        const hmisReply = await handlers.onHmisCommand(chatId, hmisQuery, isOwner);
        if (hmisReply) {
          await this.deliverRichReply(chatId, hmisReply, messageId);
          console.log(JSON.stringify({ event: 'telegram_update_handled', route: 'hmis:command', durationMs: Date.now() - startedAt }));
          return { handled: true, command: 'hmis' };
        }
      }

      // 3b. Zero-token Command Center Menu Buttons & /myid (evaluated BEFORE pending HMIS session read)
      const menuAction = matchZeroTokenMenuAction(rawText);
      if (menuAction === 'myid') {
        const roleLabel = ownerRestricted
          ? isOwner
            ? 'Owner (Full Admin + Alerts)'
            : 'Read-Only Staff'
          : 'Unrestricted (set TELEGRAM_OWNER_CHAT_IDS to enable two-tier access)';
        await this.sendMessage(
          chatId,
          `Your Telegram Chat ID: ${chatId}\nAccess Level: ${roleLabel}`,
          messageId,
          buildMainReplyKeyboard(isOwner)
        );
        return { handled: true, command: 'myid' };
      }

      if (menuAction && handlers.onMenuAction) {
        if (menuAction === 'admin' && !isOwner) {
          await this.sendMessage(
            chatId,
            'Admin controls are restricted to the hospital owner account. Use /myid to check your chat ID.',
            messageId
          );
          return { handled: true, command: 'admin_denied' };
        }
        void this.sendChatAction(chatId, 'typing');
        const reply = await handlers.onMenuAction(chatId, menuAction, isOwner);
        if (reply) {
          await this.deliverRichReply(chatId, reply, messageId);
          console.log(JSON.stringify({ event: 'telegram_update_handled', route: `menu:${menuAction}`, durationMs: Date.now() - startedAt }));
          return { handled: true, command: menuAction };
        }
      }

      // 3c. Pending /hmis or Nurse Discharge prompt reply
      if (!rawText.startsWith('/') && handlers.onHmisPendingReply) {
        const pendingReply = await handlers.onHmisPendingReply(chatId, rawText, isOwner);
        if (pendingReply) {
          await this.deliverRichReply(chatId, pendingReply, messageId);
          console.log(JSON.stringify({ event: 'telegram_update_handled', route: 'hmis:pending_reply', durationMs: Date.now() - startedAt }));
          return { handled: true, command: 'hmis_reply' };
        }
      }

      // 4. Zero-token Direct Patient 360° Lookup (room number or MRN)
      const directQuery = !fastIntent ? extractDirectPatient360Query(rawText) : null;
      if (directQuery && handlers.onPatient360) {
        await this.sendChatAction(chatId, 'typing');
        const p360Reply = await handlers.onPatient360(chatId, directQuery, isOwner);
        if (p360Reply) {
          await this.deliverRichReply(chatId, p360Reply, messageId);
          console.log(JSON.stringify({ event: 'telegram_update_handled', route: 'patient_360:direct', durationMs: Date.now() - startedAt }));
          return { handled: true, command: 'patient_360' };
        }
      }

      if (fastIntent === 'refined') {
        await this.sendChatAction(chatId, 'upload_document');
        const doc = await handlers.onRefined();
        await this.sendDocument({
          chatId,
          fileBuffer: doc.buffer,
          fileName: doc.fileName,
          caption: doc.caption,
          replyToMessageId: messageId,
        });
        console.log(JSON.stringify({ event: 'telegram_update_handled', route: 'fast_path:refined', durationMs: Date.now() - startedAt }));
        return { handled: true, command: 'refined' };
      }

      if (fastIntent === 'duty') {
        await this.sendChatAction(chatId, 'upload_document');
        const doc = await handlers.onDuty();
        await this.sendDocument({
          chatId,
          fileBuffer: doc.buffer,
          fileName: doc.fileName,
          caption: doc.caption,
          replyToMessageId: messageId,
        });
        console.log(JSON.stringify({ event: 'telegram_update_handled', route: 'fast_path:duty', durationMs: Date.now() - startedAt }));
        return { handled: true, command: 'duty' };
      }

      if (fastIntent === 'whatsapp') {
        if (ownerRestricted) {
          if (!isOwner) {
            await this.sendMessage(
              chatId,
              'WhatsApp broadcasts are restricted to the hospital owner account.',
              messageId
            );
            return { handled: true, command: 'whatsapp_denied' };
          }
          await this.sendMessage(
            chatId,
            'Confirm sending Refined Combined Excel (.xlsx) to Elite Buzz Group?',
            messageId,
            buildConfirmWhatsAppKeyboard('combined_excel')
          );
          return { handled: true, command: 'whatsapp_confirm' };
        }
        await this.sendChatAction(chatId, 'typing');
        const result = await handlers.onWhatsapp();
        if (result.success) {
          await this.sendMessage(chatId, 'Sent to Elite Buzz Group', messageId);
        } else {
          await this.sendMessage(
            chatId,
            `Failed to send to WhatsApp: ${result.error || 'Unknown error'}`,
            messageId
          );
        }
        console.log(JSON.stringify({ event: 'telegram_update_handled', route: 'fast_path:whatsapp', ok: result.success, durationMs: Date.now() - startedAt }));
        return { handled: true, command: 'whatsapp' };
      }

      if (fastIntent === 'image') {
        if (ownerRestricted) {
          if (!isOwner) {
            await this.sendMessage(
              chatId,
              'WhatsApp broadcasts are restricted to the hospital owner account.',
              messageId
            );
            return { handled: true, command: 'image_denied' };
          }
          await this.sendMessage(
            chatId,
            'Confirm sending Refined Combined Sheet Images to Elite Buzz Group?',
            messageId,
            buildConfirmWhatsAppKeyboard('refined_images')
          );
          return { handled: true, command: 'image_confirm' };
        }
        await this.sendChatAction(chatId, 'typing');
        const result = await handlers.onImage();
        if (result.success) {
          await this.sendMessage(
            chatId,
            'Combined Images sent to Elite Buzz Group',
            messageId
          );
        } else {
          await this.sendMessage(
            chatId,
            `Failed to send Combined Images to WhatsApp: ${
              result.error || 'Unknown error'
            }`,
            messageId
          );
        }
        console.log(JSON.stringify({ event: 'telegram_update_handled', route: 'fast_path:image', ok: result.success, durationMs: Date.now() - startedAt }));
        return { handled: true, command: 'image' };
      }

      if (fastIntent === 'help') {
        const helpMsg =
          userLang === 'ar'
            ? [
                'بوت إشغال المستشفى جاهز. استخدم الأزرار تحت أو ابعت أي سؤال (نص أو فويس أو صورة):',
                '• Summary / VIPs / Vacant / OR & Units / Reports — بيانات فورية بدون استهلاك AI',
                '• اكتب أي رقم غرفة (402) أو MRN لعرض بطاقة المريض الكاملة (Patient 360)',
                '• /handover — ملخص تسليم الشفت (Shift Handover)',
                '• /myid — معرفة رقم الشات الخاص بك',
                '• Refined / Duty — تحميل شيتات الإكسيل مباشرة',
              ].join('\n')
            : [
                'Hospital Occupancy Command Center is ready. Tap a button below or send text, a voice note, or a screenshot:',
                '• Summary / VIPs / Vacant / OR & Units / Reports — instant 0-token views',
                '• Type any room (e.g. 402, ICU VIP 1) or MRN for an instant Patient 360° card',
                '• /handover — Duty Manager Shift Handover brief',
                '• /myid — Get your Telegram Chat ID',
                '• Refined / Duty — Download Excel sheets directly',
              ].join('\n');
        await this.sendMessage(chatId, helpMsg, messageId, buildMainReplyKeyboard(isOwner));
        console.log(JSON.stringify({ event: 'telegram_update_handled', route: 'fast_path:help', durationMs: Date.now() - startedAt }));
        return { handled: true, command: normalizeTelegramCommand(rawText) || 'help' };
      }

      if (handlers.onNaturalLanguage) {
        await this.sendChatAction(chatId, 'typing');
        const nlResult = await handlers.onNaturalLanguage(chatId, message.text);
        if (nlResult) {
          const docs = nlResult.documents || [];
          if (docs.length > 0) {
            await this.sendChatAction(chatId, 'upload_document');
            for (const doc of docs) {
              await this.sendDocument({
                chatId,
                fileBuffer: doc.buffer,
                fileName: doc.fileName,
                caption: doc.caption,
                replyToMessageId: messageId,
              });
            }
          }

          const replyText = (nlResult.replyText || '').trim();
          if (replyText) {
            const maxLen = 4000;
            if (replyText.length <= maxLen) {
              await this.sendMessage(chatId, replyText, messageId);
            } else {
              let remaining = replyText;
              let first = true;
              while (remaining.length > 0) {
                let cut = remaining.length <= maxLen ? remaining.length : remaining.lastIndexOf('\n', maxLen);
                if (cut < Math.floor(maxLen * 0.5)) {
                  cut = remaining.lastIndexOf(' ', maxLen);
                }
                if (cut <= 0 || remaining.length <= maxLen) {
                  cut = Math.min(maxLen, remaining.length);
                }
                const chunk = remaining.slice(0, cut).trim();
                if (chunk) {
                  await this.sendMessage(chatId, chunk, first ? messageId : undefined);
                  first = false;
                }
                remaining = remaining.slice(cut).trim();
              }
            }
          }
          console.log(JSON.stringify({ event: 'telegram_update_handled', route: 'nemotron_nl', docCount: docs.length, durationMs: Date.now() - startedAt }));
          return { handled: true, command: 'natural_language' };
        }
      }

      return { handled: false, command: normalizeTelegramCommand(rawText) };
    } catch (err: any) {
      console.error(
        JSON.stringify({
          event: 'telegram_update_error',
          route: fastIntent || 'natural_language',
          error: err?.message || String(err),
          durationMs: Date.now() - startedAt,
        })
      );
      try {
        await this.sendMessage(
          chatId,
          formatFriendlyError(err, userLang),
          messageId
        );
      } catch (replyErr: any) {
        console.error(
          '[TelegramBotService] Failed to send error reply:',
          replyErr?.message || replyErr
        );
      }
      return { handled: true, command: fastIntent || 'natural_language' };
    }
  }

  /**
   * Starts background long-polling ONLY when running locally (non-Vercel)
   * and when no production webhook URL is currently registered on the bot.
   */
  public async startPollingIfLocal(handlers: TelegramBotHandlers): Promise<void> {
    if (process.env.VERCEL || !this.isConfigured() || this.pollingActive) {
      return;
    }

    try {
      const info = await this.getWebhookInfo();
      if (info.url) {
        console.log(
          `[TelegramBot] Webhook already active (${info.url}). Skipping local long-polling.`
        );
        return;
      }

      this.pollingActive = true;
      console.log('[TelegramBot] No webhook active. Starting local long-polling...');

      const pollLoop = async () => {
        while (this.pollingActive) {
          try {
            const updates = await this.callJsonApi<TelegramUpdate[]>('getUpdates', {
              offset: this.pollingOffset,
              timeout: 25,
              allowed_updates: ['message', 'callback_query'],
            });

            if (Array.isArray(updates) && updates.length > 0) {
              for (const upd of updates) {
                if (typeof upd.update_id === 'number') {
                  this.pollingOffset = Math.max(this.pollingOffset, upd.update_id + 1);
                }
                await this.handleUpdate(upd, handlers);
              }
            }
          } catch (err: any) {
            console.warn(
              '[TelegramBot] Polling error (retrying in 5s):',
              err?.message || err
            );
            await new Promise((resolve) => setTimeout(resolve, 5000));
          }
        }
      };

      void pollLoop();
    } catch (err: any) {
      console.warn(
        '[TelegramBot] Failed to initialize local polling:',
        err?.message || err
      );
    }
  }

  public stopPolling(): void {
    this.pollingActive = false;
  }
}

export const telegramBotService = new TelegramBotService();
