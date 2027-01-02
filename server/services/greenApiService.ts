import dotenv from 'dotenv';

dotenv.config({ quiet: true });

export type WhatsAppRecipientChannel = 'elite_buzz' | 'deputy' | 'doctor_call';

export const ALL_WHATSAPP_RECIPIENT_CHANNELS: WhatsAppRecipientChannel[] = [
  'deputy',
  'elite_buzz',
  'doctor_call',
];

export const WHATSAPP_CHANNEL_LABELS: Record<WhatsAppRecipientChannel, string> = {
  elite_buzz: 'Elite Buzz Group',
  deputy: 'Deputy',
  doctor_call: 'Doctor Call',
};

export const WHATSAPP_CHANNEL_ENV_KEYS: Record<WhatsAppRecipientChannel, string> = {
  elite_buzz: 'GREEN_API_ELITE_BUZZ_GROUP_ID',
  deputy: 'GREEN_API_DEPUTY_CHAT_ID',
  doctor_call: 'GREEN_API_DOCTOR_CALL_CHAT_ID',
};

export const WHATSAPP_CHAT_ID_REGEX = /^\d{6,20}(?:-\d+)?@(?:g|c)\.us$/i;

export function isValidWhatsAppChatId(raw?: string | null): boolean {
  const cleaned = String(raw || '').trim();
  return Boolean(cleaned) && WHATSAPP_CHAT_ID_REGEX.test(cleaned);
}

export function parseChatIdList(raw?: string | null): string[] {
  const cleaned = String(raw || '').trim();
  if (!cleaned) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of cleaned.split(',')) {
    const id = part.trim();
    if (!id) continue;
    const key = id.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(id);
  }
  return result;
}

export function getRecipientChatIds(
  channel: WhatsAppRecipientChannel,
  env: Record<string, string | undefined> = process.env
): string[] {
  const envKey = WHATSAPP_CHANNEL_ENV_KEYS[channel];
  return parseChatIdList(env[envKey]);
}

export function resolveRecipientChatIds(
  channels: WhatsAppRecipientChannel[],
  env: Record<string, string | undefined> = process.env
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const ch of channels) {
    for (const id of getRecipientChatIds(ch, env)) {
      const key = id.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(id);
    }
  }
  return result;
}

export interface RecipientChannelStatus {
  channel: WhatsAppRecipientChannel;
  label: string;
  envKey: string;
  configured: boolean;
  count: number;
}

export function getConfiguredRecipientChannels(
  env: Record<string, string | undefined> = process.env
): Record<WhatsAppRecipientChannel, RecipientChannelStatus> {
  const build = (channel: WhatsAppRecipientChannel): RecipientChannelStatus => {
    const ids = getRecipientChatIds(channel, env);
    return {
      channel,
      label: WHATSAPP_CHANNEL_LABELS[channel],
      envKey: WHATSAPP_CHANNEL_ENV_KEYS[channel],
      configured: ids.length > 0,
      count: ids.length,
    };
  };
  return {
    elite_buzz: build('elite_buzz'),
    deputy: build('deputy'),
    doctor_call: build('doctor_call'),
  };
}

export interface SendImageOptions {
  chatId: string;
  fileBuffer: Buffer;
  fileName: string;
  caption?: string;
  mimeType?: string;
}

export interface SendBatchItem {
  fileBuffer: Buffer;
  fileName: string;
  caption?: string;
  mimeType?: string;
}

export interface SendBatchResult {
  chatId: string;
  success: boolean;
  sentCount: number;
  total: number;
  messageIds: string[];
  errors: string[];
}

export type MixedBatchEntry =
  | {
      kind: 'image';
      itemKey: string;
      fileBuffer: Buffer;
      fileName: string;
      caption?: string;
      mimeType?: string;
      targetChannels?: WhatsAppRecipientChannel[];
    }
  | {
      kind: 'text';
      itemKey: string;
      message: string;
      targetChannels?: WhatsAppRecipientChannel[];
    };

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(response: Response, maxMs = 10_000): number | null {
  const header = response.headers?.get?.('retry-after');
  if (!header) return null;
  const trimmed = header.trim();
  const asSeconds = Number(trimmed);
  if (Number.isFinite(asSeconds) && asSeconds >= 0) {
    return Math.min(maxMs, Math.max(250, Math.round(asSeconds * 1000)));
  }
  const asDate = Date.parse(trimmed);
  if (Number.isFinite(asDate)) {
    const delta = asDate - Date.now();
    if (delta > 0) return Math.min(maxMs, Math.max(250, delta));
  }
  return null;
}

export interface GreenApiChatHistoryMessage {
  type?: string;
  idMessage?: string;
  timestamp?: number;
  typeMessage?: string;
  chatId?: string;
  textMessage?: string;
  extendedTextMessage?: { text?: string };
  senderId?: string;
  senderName?: string;
  senderContactName?: string;
  isDeleted?: boolean;
  isEdited?: boolean;
  [key: string]: any;
}

export interface GreenApiServiceOptions {
  instanceIdEnvKey?: string;
  tokenEnvKey?: string;
  role?: 'listener' | 'sender';
  defaultChannels?: WhatsAppRecipientChannel[];
  env?: Record<string, string | undefined>;
  stateCacheTtlMs?: number;
  retryBaseDelayMs?: number;
}

const DEFAULT_STATE_CACHE_TTL_MS = 60_000;
const DEFAULT_RETRY_BASE_DELAY_MS = 1_500;

export class GreenApiService {
  private instanceIdEnvKey: string;
  private tokenEnvKey: string;
  private role: 'listener' | 'sender';
  private defaultChannels: WhatsAppRecipientChannel[];
  private customEnv?: Record<string, string | undefined>;
  private stateCacheTtlMs: number;
  private retryBaseDelayMs: number;
  private authorizedStateCache: { instanceId: string; expiresAt: number } | null = null;

  constructor(options: GreenApiServiceOptions = {}) {
    this.instanceIdEnvKey = options.instanceIdEnvKey || 'GREEN_API_INSTANCE_ID';
    this.tokenEnvKey = options.tokenEnvKey || 'GREEN_API_TOKEN';
    this.role = options.role || 'listener';
    this.defaultChannels = options.defaultChannels || ALL_WHATSAPP_RECIPIENT_CHANNELS;
    this.customEnv = options.env;
    this.stateCacheTtlMs = options.stateCacheTtlMs ?? DEFAULT_STATE_CACHE_TTL_MS;
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS;
  }

  public clearStateCache(): void {
    this.authorizedStateCache = null;
  }

  private computeRetryDelayMs(attempt: number, retryAfterMs?: number | null): number {
    if (retryAfterMs !== null && retryAfterMs !== undefined && Number.isFinite(retryAfterMs)) {
      return retryAfterMs;
    }
    if (this.retryBaseDelayMs <= 0) return 0;
    return Math.min(10_000, this.retryBaseDelayMs * Math.pow(2, Math.max(0, attempt - 1)));
  }

  private getEnv(): Record<string, string | undefined> {
    return this.customEnv || process.env;
  }

  private getInstanceId(): string {
    return String(this.getEnv()[this.instanceIdEnvKey] || '').trim();
  }

  private getApiToken(): string {
    return String(this.getEnv()[this.tokenEnvKey] || '').trim();
  }

  private missingCredsError(): string {
    return `Green API (${this.role}) is not configured: Missing ${this.instanceIdEnvKey} or ${this.tokenEnvKey} in server environment.`;
  }

  public hasCredentials(): boolean {
    return Boolean(this.getInstanceId() && this.getApiToken());
  }

  public isConfigured(customGroupIds?: string[]): boolean {
    if (!this.hasCredentials()) return false;
    if (this.role === 'listener') return true;
    const groups = customGroupIds && customGroupIds.length > 0 ? customGroupIds : this.getTargetGroups();
    return groups.length > 0;
  }

  public getTargetGroups(channels?: WhatsAppRecipientChannel[]): string[] {
    return resolveRecipientChatIds(channels || this.defaultChannels, this.getEnv());
  }

  public getRecipientStatus(): Record<WhatsAppRecipientChannel, RecipientChannelStatus> {
    return getConfiguredRecipientChannels(this.getEnv());
  }

  /**
   * Checks whether the Green API WhatsApp instance is currently authorized and connected.
   * Caches a healthy 'authorized' result for 60s (per instance) and retries on HTTP 429 / transient errors.
   */
  public async getStateInstance(options?: { force?: boolean; retries?: number }): Promise<string> {
    const instanceId = this.getInstanceId();
    const apiToken = this.getApiToken();
    if (!instanceId || !apiToken) {
      return 'notConfigured';
    }

    const force = Boolean(options?.force);
    const now = Date.now();
    if (
      !force &&
      this.stateCacheTtlMs > 0 &&
      this.authorizedStateCache &&
      this.authorizedStateCache.instanceId === instanceId &&
      now < this.authorizedStateCache.expiresAt
    ) {
      return 'authorized';
    }

    const retries = options?.retries ?? 2;
    const url = `https://api.green-api.com/waInstance${instanceId}/getStateInstance/${apiToken}`;

    for (let attempt = 1; attempt <= retries + 1; attempt++) {
      let retryAfterMs: number | null = null;
      let retryable = true;
      try {
        const response = await fetch(url, { method: 'GET' });
        if (!response.ok) {
          const errorText = await response.text().catch(() => '');
          retryAfterMs = response.status === 429 ? parseRetryAfterMs(response) : null;
          retryable = response.status === 429 || response.status >= 500;
          throw new Error(`Green API state check HTTP ${response.status}: ${errorText}`);
        }
        const data = (await response.json()) as { stateInstance?: string };
        const state = String(data?.stateInstance || 'unknown');
        if (state === 'authorized' && this.stateCacheTtlMs > 0) {
          this.authorizedStateCache = {
            instanceId,
            expiresAt: Date.now() + this.stateCacheTtlMs,
          };
        } else {
          this.authorizedStateCache = null;
        }
        return state;
      } catch (err: any) {
        if (retryable && attempt <= retries) {
          const delayMs = this.computeRetryDelayMs(attempt, retryAfterMs);
          console.warn(
            `[GreenApiService:${this.role}] getStateInstance attempt ${attempt} failed: ${err?.message || err}. Retrying in ${delayMs}ms...`
          );
          if (delayMs > 0) await sleep(delayMs);
        } else {
          throw err;
        }
      }
    }

    throw new Error('Green API state check failed after retries.');
  }

  /**
   * Fetches recent message history for a specific WhatsApp chat/group via Green API getChatHistory.
   */
  public async getChatHistory(chatId: string, count = 100): Promise<GreenApiChatHistoryMessage[]> {
    const instanceId = this.getInstanceId();
    const apiToken = this.getApiToken();
    if (!instanceId || !apiToken) {
      throw new Error(this.missingCredsError());
    }
    const cleanChatId = String(chatId || '').trim();
    if (!cleanChatId) return [];

    const url = `https://api.green-api.com/waInstance${instanceId}/getChatHistory/${apiToken}`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chatId: cleanChatId, count: Math.max(1, Math.min(500, count)) }),
      signal: AbortSignal.timeout(15000),
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      throw new Error(`Green API getChatHistory HTTP ${response.status}: ${errorText}`);
    }

    const data = await response.json();
    return Array.isArray(data) ? (data as GreenApiChatHistoryMessage[]) : [];
  }

  /**
   * Upload and send a single file/image to a WhatsApp chat/group.
   */
  public async sendFileByUpload(options: SendImageOptions, retries = 2): Promise<{ idMessage: string }> {
    const instanceId = this.getInstanceId();
    const apiToken = this.getApiToken();
    if (!instanceId || !apiToken) {
      throw new Error(this.missingCredsError());
    }

    const url = `https://api.green-api.com/waInstance${instanceId}/sendFileByUpload/${apiToken}`;

    const mimeType = options.mimeType || (
      options.fileName.endsWith('.xlsx') ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' :
      options.fileName.endsWith('.png') ? 'image/png' :
      options.fileName.endsWith('.pdf') ? 'application/pdf' :
      'image/jpeg'
    );

    const formData = new FormData();
    formData.append('chatId', options.chatId);
    formData.append(
      'file',
      new Blob([new Uint8Array(options.fileBuffer)], { type: mimeType }),
      options.fileName
    );
    if (options.caption) {
      formData.append('caption', options.caption);
    }

    for (let attempt = 1; attempt <= retries + 1; attempt++) {
      let retryAfterMs: number | null = null;
      try {
        const response = await fetch(url, {
          method: 'POST',
          body: formData,
        });

        if (!response.ok) {
          const errorText = await response.text();
          if (response.status === 401 || response.status === 403) {
            this.authorizedStateCache = null;
          }
          retryAfterMs = response.status === 429 ? parseRetryAfterMs(response) : null;
          throw new Error(`Green API HTTP ${response.status}: ${errorText}`);
        }

        const data = (await response.json()) as { idMessage?: string };
        if (!data || !data.idMessage) {
          throw new Error(`Green API did not return idMessage for ${options.fileName}: ${JSON.stringify(data)}`);
        }
        return { idMessage: data.idMessage };
      } catch (err: any) {
        if (attempt <= retries) {
          const delayMs = this.computeRetryDelayMs(attempt, retryAfterMs);
          console.warn(`[GreenApiService:${this.role}] Upload attempt ${attempt} failed for ${options.fileName}: ${err.message}. Retrying in ${delayMs}ms...`);
          if (delayMs > 0) await sleep(delayMs);
        } else {
          throw err;
        }
      }
    }

    throw new Error(`Failed to upload ${options.fileName} after ${retries + 1} attempts.`);
  }

  /**
   * Send a sequential batch of images to a WhatsApp chat with strict pacing to preserve order.
   */
  public async sendBatchToChat(chatId: string, items: SendBatchItem[], delayBetweenMs = 600): Promise<SendBatchResult> {
    const result: SendBatchResult = {
      chatId,
      success: true,
      sentCount: 0,
      total: items.length,
      messageIds: [],
      errors: [],
    };

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      try {
        const uploadRes = await this.sendFileByUpload({
          chatId,
          fileBuffer: item.fileBuffer,
          fileName: item.fileName,
          caption: item.caption,
          mimeType: item.mimeType,
        });
        result.sentCount++;
        result.messageIds.push(uploadRes.idMessage);
      } catch (err: any) {
        result.success = false;
        result.errors.push(`Failed to send ${item.fileName}: ${err.message}`);
        console.error(`[GreenApiService:${this.role}] Error sending ${item.fileName} to ${chatId}:`, err);
      }

      if (i < items.length - 1) {
        await sleep(delayBetweenMs);
      }
    }

    return result;
  }

  /**
   * Broadcast a batch of images to customGroupIds or configured default recipient groups.
   */
  public async broadcastBatch(items: SendBatchItem[], customGroupIds?: string[]): Promise<SendBatchResult[]> {
    const groups = (customGroupIds && customGroupIds.length > 0)
      ? customGroupIds
      : this.getTargetGroups();
    if (groups.length === 0) {
      throw new Error('No target WhatsApp recipient IDs configured.');
    }

    const state = await this.getStateInstance();
    if (state !== 'authorized') {
      throw new Error(
        `WhatsApp ${this.role} instance is not connected (Green API state: "${state}"). Please scan the QR code in your Green API dashboard to re-authorize WhatsApp.`
      );
    }

    const results: SendBatchResult[] = [];
    for (const groupId of groups) {
      const groupResult = await this.sendBatchToChat(groupId, items);
      results.push(groupResult);
    }

    return results;
  }

  /**
   * Send a plain/markdown WhatsApp text message to a single chat/group via Green API.
   */
  public async sendTextMessage(chatId: string, message: string, retries = 2): Promise<{ idMessage: string }> {
    const instanceId = this.getInstanceId();
    const apiToken = this.getApiToken();
    if (!instanceId || !apiToken) {
      throw new Error(this.missingCredsError());
    }

    const url = `https://api.green-api.com/waInstance${instanceId}/sendMessage/${apiToken}`;

    for (let attempt = 1; attempt <= retries + 1; attempt++) {
      let retryAfterMs: number | null = null;
      try {
        const response = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chatId, message }),
          signal: AbortSignal.timeout(10000),
        });

        if (!response.ok) {
          const errorText = await response.text().catch(() => '');
          if (response.status === 401 || response.status === 403) {
            this.authorizedStateCache = null;
          }
          retryAfterMs = response.status === 429 ? parseRetryAfterMs(response) : null;
          throw new Error(`Green API HTTP ${response.status}: ${errorText}`);
        }

        const data = (await response.json()) as { idMessage?: string };
        if (!data || !data.idMessage) {
          throw new Error(`Green API did not return idMessage: ${JSON.stringify(data)}`);
        }
        return { idMessage: data.idMessage };
      } catch (err: any) {
        if (attempt <= retries) {
          const delayMs = this.computeRetryDelayMs(attempt, retryAfterMs);
          console.warn(`[GreenApiService:${this.role}] sendTextMessage attempt ${attempt} failed for ${chatId}: ${err.message}. Retrying in ${delayMs}ms...`);
          if (delayMs > 0) await sleep(delayMs);
        } else {
          throw err;
        }
      }
    }

    throw new Error(`Failed to send text message to ${chatId} after ${retries + 1} attempts.`);
  }

  /**
   * Broadcast a WhatsApp text message to customGroupIds or default recipient groups.
   */
  public async broadcastTextMessage(
    message: string,
    customGroupIds?: string[]
  ): Promise<{ chatId: string; success: boolean; idMessage?: string; error?: string }[]> {
    const groups = (customGroupIds && customGroupIds.length > 0)
      ? customGroupIds
      : this.getTargetGroups();
    if (groups.length === 0) {
      throw new Error('No target WhatsApp recipient IDs configured.');
    }

    const state = await this.getStateInstance();
    if (state !== 'authorized') {
      throw new Error(
        `WhatsApp ${this.role} instance is not connected (Green API state: "${state}").`
      );
    }

    const results: { chatId: string; success: boolean; idMessage?: string; error?: string }[] = [];
    for (let i = 0; i < groups.length; i++) {
      const groupId = groups[i];
      try {
        const res = await this.sendTextMessage(groupId, message);
        results.push({ chatId: groupId, success: true, idMessage: res.idMessage });
      } catch (err: any) {
        results.push({ chatId: groupId, success: false, error: err?.message || String(err) });
      }
      if (i < groups.length - 1) {
        await sleep(300);
      }
    }

    return results;
  }

  /**
   * Broadcast a sequential list of mixed items (images and/or text messages) to
   * customGroupIds or configured recipient groups using a SINGLE getStateInstance() check.
   */
  public async broadcastMixedBatch(
    entries: MixedBatchEntry[],
    delayBetweenMs = 450,
    customGroupIds?: string[]
  ): Promise<{
    groups: string[];
    sentImages: number;
    sentTexts: number;
    perKeySent: Record<string, number>;
    errors: string[];
  }> {
    const groups = (customGroupIds && customGroupIds.length > 0)
      ? customGroupIds
      : this.getTargetGroups();
    if (groups.length === 0) {
      throw new Error('No target WhatsApp recipient IDs configured.');
    }

    const state = await this.getStateInstance();
    if (state !== 'authorized') {
      throw new Error(
        `WhatsApp ${this.role} instance is not connected (Green API state: "${state}"). Please scan the QR code in your Green API dashboard to re-authorize WhatsApp.`
      );
    }

    let sentImages = 0;
    let sentTexts = 0;
    const perKeySent: Record<string, number> = {};
    const errors: string[] = [];

    for (const groupId of groups) {
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        try {
          if (entry.kind === 'image') {
            await this.sendFileByUpload({
              chatId: groupId,
              fileBuffer: entry.fileBuffer,
              fileName: entry.fileName,
              caption: entry.caption,
              mimeType: entry.mimeType,
            });
            sentImages++;
          } else {
            await this.sendTextMessage(groupId, entry.message);
            sentTexts++;
          }
          perKeySent[entry.itemKey] = (perKeySent[entry.itemKey] || 0) + 1;
        } catch (err: any) {
          const label = entry.kind === 'image' ? entry.fileName : `${entry.itemKey} (text)`;
          errors.push(`${label}: ${err?.message || String(err)}`);
        }

        if (i < entries.length - 1) {
          await sleep(delayBetweenMs);
        }
      }
    }

    return { groups, sentImages, sentTexts, perKeySent, errors };
  }

  /**
   * Dispatches pre-generated mixed entries to their per-entry targetChannels using a SINGLE
   * getStateInstance() check. Groups deliveries by chatId so each recipient receives all of
   * their items sequentially in order without regenerating any images.
   */
  public async broadcastRoutedMixedBatch(
    entries: MixedBatchEntry[],
    delayBetweenMs = 450,
    fallbackChannels?: WhatsAppRecipientChannel[],
    explicitChatIds?: string[]
  ): Promise<{
    groups: string[];
    deliveredChannels: WhatsAppRecipientChannel[];
    sentImages: number;
    sentTexts: number;
    perKeySent: Record<string, number>;
    perChannelSent: Partial<Record<WhatsAppRecipientChannel, number>>;
    errors: string[];
  }> {
    const env = this.getEnv();
    const byChatId = new Map<string, Array<{ entry: MixedBatchEntry; channels: WhatsAppRecipientChannel[] }>>();
    const missingChannelWarnings = new Set<string>();
    const normalizedExplicitChatIds = Array.isArray(explicitChatIds)
      ? Array.from(new Set(explicitChatIds.map((id) => String(id || '').trim()).filter((id) => isValidWhatsAppChatId(id))))
      : [];

    for (const entry of entries) {
      if (normalizedExplicitChatIds.length > 0) {
        for (const chatId of normalizedExplicitChatIds) {
          const list = byChatId.get(chatId) || [];
          list.push({ entry, channels: [] });
          byChatId.set(chatId, list);
        }
        continue;
      }

      const channels =
        entry.targetChannels && entry.targetChannels.length > 0
          ? entry.targetChannels
          : (fallbackChannels && fallbackChannels.length > 0 ? fallbackChannels : this.defaultChannels);

      const chatToChannels = new Map<string, WhatsAppRecipientChannel[]>();
      for (const ch of channels) {
        const ids = getRecipientChatIds(ch, env);
        if (ids.length === 0) {
          missingChannelWarnings.add(
            `${WHATSAPP_CHANNEL_LABELS[ch]} (${WHATSAPP_CHANNEL_ENV_KEYS[ch]}) is not configured`
          );
          continue;
        }
        for (const id of ids) {
          const existing = chatToChannels.get(id) || [];
          if (!existing.includes(ch)) existing.push(ch);
          chatToChannels.set(id, existing);
        }
      }

      for (const [chatId, chs] of chatToChannels.entries()) {
        const list = byChatId.get(chatId) || [];
        list.push({ entry, channels: chs });
        byChatId.set(chatId, list);
      }
    }

    const groups = Array.from(byChatId.keys());
    const errors = Array.from(missingChannelWarnings);
    if (groups.length === 0) {
      throw new Error(
        errors.length > 0
          ? `No target WhatsApp recipient IDs configured (${errors.join('; ')}).`
          : 'No target WhatsApp recipient IDs configured.'
      );
    }

    const state = await this.getStateInstance();
    if (state !== 'authorized') {
      throw new Error(
        `WhatsApp ${this.role} instance is not connected (Green API state: "${state}"). Please scan the QR code in your Green API dashboard to re-authorize WhatsApp.`
      );
    }

    let sentImages = 0;
    let sentTexts = 0;
    const perKeySent: Record<string, number> = {};
    const perChannelSent: Partial<Record<WhatsAppRecipientChannel, number>> = {};
    const deliveredChannelSet = new Set<WhatsAppRecipientChannel>();

    for (const [chatId, chatQueue] of byChatId.entries()) {
      for (let i = 0; i < chatQueue.length; i++) {
        const { entry, channels } = chatQueue[i];
        try {
          if (entry.kind === 'image') {
            await this.sendFileByUpload({
              chatId,
              fileBuffer: entry.fileBuffer,
              fileName: entry.fileName,
              caption: entry.caption,
              mimeType: entry.mimeType,
            });
            sentImages++;
          } else {
            await this.sendTextMessage(chatId, entry.message);
            sentTexts++;
          }
          perKeySent[entry.itemKey] = (perKeySent[entry.itemKey] || 0) + 1;
          for (const ch of channels) {
            perChannelSent[ch] = (perChannelSent[ch] || 0) + 1;
            deliveredChannelSet.add(ch);
          }
        } catch (err: any) {
          const label = entry.kind === 'image' ? entry.fileName : `${entry.itemKey} (text)`;
          errors.push(`${label} (${chatId}): ${err?.message || String(err)}`);
        }

        if (i < chatQueue.length - 1) {
          await sleep(delayBetweenMs);
        }
      }
    }

    return {
      groups,
      deliveredChannels: Array.from(deliveredChannelSet),
      sentImages,
      sentTexts,
      perKeySent,
      perChannelSent,
      errors,
    };
  }
}

/**
 * Inbound listener/reader Green API instance (GREEN_API_INSTANCE_ID + GREEN_API_TOKEN).
 * Used strictly for incoming VIP/DAMA webhooks and DAMA getChatHistory sync.
 */
export const greenApiService = new GreenApiService({
  instanceIdEnvKey: 'GREEN_API_INSTANCE_ID',
  tokenEnvKey: 'GREEN_API_TOKEN',
  role: 'listener',
});

/**
 * Dedicated outbound sender Green API instance (GREEN_API_SENDER_INSTANCE_ID + GREEN_API_SENDER_TOKEN).
 * Strictly isolated — never falls back to the listener instance.
 */
export const greenApiSenderService = new GreenApiService({
  instanceIdEnvKey: 'GREEN_API_SENDER_INSTANCE_ID',
  tokenEnvKey: 'GREEN_API_SENDER_TOKEN',
  role: 'sender',
  defaultChannels: ALL_WHATSAPP_RECIPIENT_CHANNELS,
});
