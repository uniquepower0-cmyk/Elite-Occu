import dotenv from 'dotenv';
import {
  HOSPITAL_DATA_SECTIONS,
  REPORT_ID_LIST,
  formatAvailableReportsCatalog,
  type HospitalDataSection,
} from './telegramDataBridge.js';

dotenv.config({ quiet: true });

export const DEFAULT_NEMOTRON_BASE_URL = 'https://integrate.api.nvidia.com/v1';
export const DEFAULT_NEMOTRON_MODEL = 'nvidia/nemotron-3.5-super-vl-120b-a12b';

export const NEMOTRON_FALLBACK_MODELS: string[] = [
  'nvidia/nemotron-3.5-super-vl-120b-a12b',
  'nvidia/nemotron-3.5-lightning-30b-a3b',
  'nvidia/nemotron-3-ultra-550b-a55b',
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
  'nvidia/nemotron-3.5-bolt-e4b',
];

export interface NemotronToolExecutors {
  getHospitalData: (
    section: HospitalDataSection,
    date?: string | null,
    searchQuery?: string | null
  ) => Promise<Record<string, any>>;
  downloadReport: (
    reportId: string,
    date?: string | null
  ) => Promise<{ buffer: Buffer; fileName: string; label: string }>;
  getGatewayPingStatus: (fresh?: boolean) => Promise<Record<string, any>>;
  sendWhatsAppReport: (
    mode: 'combined_excel' | 'refined_images'
  ) => Promise<{ success: boolean; sentCount?: number; fileName?: string; error?: string }>;
}

export interface NemotronChatResult {
  replyText: string;
  documents: Array<{ buffer: Buffer; fileName: string; caption?: string }>;
  modelUsed: string;
}

interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: {
      name: string;
      arguments: string;
    };
  }>;
  tool_call_id?: string;
}

interface ChatHistoryEntry {
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  updatedAt: number;
}

const MAX_HISTORY_MESSAGES = 6;
const HISTORY_TTL_MS = 15 * 60 * 1000; // 15 minutes in-memory (0 Supabase usage)
const MAX_TOOL_ROUNDS = 3;
const API_TIMEOUT_MS = 20_000;

export function stripThinkTags(text: string): string {
  if (!text) return '';
  return text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

export function splitTelegramMessage(text: string, maxLen = 4000): string[] {
  const cleaned = (text || '').trim();
  if (!cleaned) return [];
  if (cleaned.length <= maxLen) return [cleaned];

  const chunks: string[] = [];
  let remaining = cleaned;
  while (remaining.length > maxLen) {
    let cut = remaining.lastIndexOf('\n', maxLen);
    if (cut < Math.floor(maxLen * 0.5)) {
      cut = remaining.lastIndexOf(' ', maxLen);
    }
    if (cut <= 0) {
      cut = maxLen;
    }
    chunks.push(remaining.slice(0, cut).trim());
    remaining = remaining.slice(cut).trim();
  }
  if (remaining) {
    chunks.push(remaining);
  }
  return chunks;
}

const AGENT_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'get_hospital_data',
      description:
        'Fetch live or historical hospital operational data from the web app (occupancy, admissions, discharges, dialysis, debts, transfers, VIPs, OR schedule, OPD, live OPD waiting, endoscopy/cathlab procedures, insurance approvals, or sync status). Use search_query to filter by patient name, room, MRN, doctor, or contractor.',
      parameters: {
        type: 'object',
        properties: {
          section: {
            type: 'string',
            enum: HOSPITAL_DATA_SECTIONS,
            description: 'Which hospital dataset to query. Use "summary" for overall counts.',
          },
          date: {
            type: 'string',
            description: 'Optional YYYY-MM-DD date for historical data. Omit for live/today.',
          },
          search_query: {
            type: 'string',
            description: 'Optional filter text (patient name, room number, MRN, doctor, contractor, or specialty).',
          },
        },
        required: ['section'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'download_report',
      description:
        'Generate and send any downloadable Excel (.xlsx) sheet from the hospital web app directly to the user in Telegram.',
      parameters: {
        type: 'object',
        properties: {
          report_id: {
            type: 'string',
            enum: REPORT_ID_LIST,
            description: 'Exact ID of the Excel report to generate and send.',
          },
          date: {
            type: 'string',
            description: 'Optional YYYY-MM-DD date for historical report generation.',
          },
        },
        required: ['report_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_gateway_ping_status',
      description:
        'Check the live health, active target, HTTP status, and latency (ms) of the Primary (elite-occu.vercel.app) and Mirror (elite-occu-mirror.vercel.app) websites from the Cloudflare Gateway.',
      parameters: {
        type: 'object',
        properties: {
          fresh: {
            type: 'boolean',
            description: 'Set true only if the user explicitly asks for a fresh/uncached live ping.',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'send_whatsapp_report',
      description:
        'Send the Refined Combined Sheet to the Mazingers WhatsApp group using the existing WhatsApp automation.',
      parameters: {
        type: 'object',
        properties: {
          mode: {
            type: 'string',
            enum: ['combined_excel', 'refined_images'],
            description: '"combined_excel" sends the .xlsx workbook; "refined_images" sends the rendered JPEG images.',
          },
        },
        required: ['mode'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_available_reports',
      description: 'Return the complete categorized list of downloadable Excel sheets available in the web app.',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
];

function getCairoDateStringNow(): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Cairo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date());
    const get = (t: string) => parts.find((p) => p.type === t)?.value || '';
    return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')} (Africa/Cairo)`;
  } catch {
    return new Date().toISOString();
  }
}

function buildSystemPrompt(): string {
  return [
    'You are the Elite Hospital Occupancy Assistant inside Telegram.',
    `Current Cairo date/time: ${getCairoDateStringNow()}.`,
    'You help Dr. Mohanad and hospital staff query live/historical hospital data, download Excel sheets, check Primary/Mirror gateway health, and send WhatsApp reports.',
    'Rules:',
    '- Always call the appropriate tool to fetch live data or files; NEVER invent patient counts, room numbers, names, or ping latencies.',
    '- When calling get_hospital_data: leave search_query EMPTY unless filtering for a specific patient name, room number, MRN, doctor, contractor, or medical specialty (e.g. "Cardiology", "ICU"). NEVER put words like "today", "yesterday", "all", "cases", "admitted", or "OR" in search_query.',
    '- Reply concisely in clear plain text (no complex Markdown tables). Match the user language (Arabic or English).',
    '- When you call download_report, the Excel file is automatically attached and sent to the user in Telegram; confirm briefly which sheet was sent.',
    '- When send_whatsapp_report succeeds with mode="combined_excel", reply "Sent to Mazingers". With mode="refined_images", reply "Combined Images sent to Mazingers".',
  ].join('\n');
}

export class NemotronAgentService {
  private chatHistories = new Map<string, ChatHistoryEntry>();

  private getApiKey(): string {
    return (process.env.NVIDIA_API_KEY || '').trim();
  }

  public getBaseUrl(): string {
    return (process.env.NVIDIA_API_BASE_URL || DEFAULT_NEMOTRON_BASE_URL)
      .trim()
      .replace(/\/+$/, '');
  }

  public getConfiguredModel(): string {
    return (process.env.NEMOTRON_MODEL || DEFAULT_NEMOTRON_MODEL).trim();
  }

  public isConfigured(): boolean {
    return Boolean(this.getApiKey());
  }

  public clearHistory(chatId?: number | string): void {
    if (chatId === undefined) {
      this.chatHistories.clear();
    } else {
      this.chatHistories.delete(String(chatId));
    }
  }

  private getHistory(chatId: number | string): Array<{ role: 'user' | 'assistant'; content: string }> {
    const key = String(chatId);
    const entry = this.chatHistories.get(key);
    if (!entry) return [];
    if (Date.now() - entry.updatedAt > HISTORY_TTL_MS) {
      this.chatHistories.delete(key);
      return [];
    }
    return entry.messages;
  }

  private pushHistory(chatId: number | string, userText: string, assistantText: string): void {
    const key = String(chatId);
    const existing = this.getHistory(chatId);
    const next = [
      ...existing,
      { role: 'user' as const, content: userText.slice(0, 1000) },
      { role: 'assistant' as const, content: assistantText.slice(0, 1500) },
    ].slice(-MAX_HISTORY_MESSAGES);
    this.chatHistories.set(key, { messages: next, updatedAt: Date.now() });

    // Bound total memory across chats
    if (this.chatHistories.size > 100) {
      const oldestKey = this.chatHistories.keys().next().value;
      if (oldestKey) this.chatHistories.delete(oldestKey);
    }
  }

  /**
   * Checks NVIDIA NIM `/v1/models` with the configured API key to verify whether
   * the configured Nemotron model is available on this API key.
   */
  public async checkModelAvailability(fetchImpl: typeof fetch = fetch): Promise<{
    configured: boolean;
    requestedModel: string;
    available: boolean;
    recommendedFallback?: string;
    matchingNemotronModels: string[];
    error?: string;
  }> {
    const requestedModel = this.getConfiguredModel();
    const apiKey = this.getApiKey();
    if (!apiKey) {
      return {
        configured: false,
        requestedModel,
        available: false,
        matchingNemotronModels: [],
        error: 'NVIDIA_API_KEY is not set.',
      };
    }

    try {
      const res = await fetchImpl(`${this.getBaseUrl()}/models`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
        },
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        return {
          configured: true,
          requestedModel,
          available: false,
          matchingNemotronModels: [],
          error: `NVIDIA models check HTTP ${res.status}: ${errText.slice(0, 200)}`,
        };
      }
      const data = (await res.json()) as { data?: Array<{ id?: string }> };
      const ids = (data?.data || []).map((m) => String(m?.id || '')).filter(Boolean);
      const nemotronIds = ids.filter((id) => id.toLowerCase().includes('nemotron'));
      const chatNemotronIds = nemotronIds.filter(
        (id) => !/embed|safety|guard|rerank|parse/i.test(id)
      );
      const available = ids.includes(requestedModel);
      const recommendedFallback = available
        ? undefined
        : NEMOTRON_FALLBACK_MODELS.find((m) => ids.includes(m)) || chatNemotronIds[0];

      return {
        configured: true,
        requestedModel,
        available,
        recommendedFallback,
        matchingNemotronModels: nemotronIds.slice(0, 25),
      };
    } catch (err: any) {
      return {
        configured: true,
        requestedModel,
        available: false,
        matchingNemotronModels: [],
        error: err?.message || 'Failed to check NVIDIA models',
      };
    }
  }

  private async callChatCompletion(
    messages: ChatMessage[],
    model: string,
    fetchImpl: typeof fetch
  ): Promise<{ ok: boolean; status: number; data: any; errorText: string }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
    try {
      const response = await fetchImpl(`${this.getBaseUrl()}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.getApiKey()}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          messages,
          tools: AGENT_TOOLS,
          tool_choice: 'auto',
          temperature: 0.2,
          max_tokens: 1024,
        }),
        signal: controller.signal,
      });

      const rawText = await response.text();
      let data: any = {};
      try {
        data = JSON.parse(rawText);
      } catch {
        data = {};
      }
      return {
        ok: response.ok,
        status: response.status,
        data,
        errorText: response.ok ? '' : data?.error?.message || data?.detail || rawText.slice(0, 250),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private async callWithModelFallback(
    messages: ChatMessage[],
    preferredModel: string,
    fetchImpl: typeof fetch
  ): Promise<{ data: any; modelUsed: string }> {
    const candidates = Array.from(new Set([preferredModel, ...NEMOTRON_FALLBACK_MODELS]));
    let lastErr = 'NVIDIA Nemotron request failed';

    for (const model of candidates) {
      const res = await this.callChatCompletion(messages, model, fetchImpl);
      if (res.ok && res.data?.choices?.[0]?.message) {
        return { data: res.data, modelUsed: model };
      }

      lastErr = `Model ${model} HTTP ${res.status}: ${res.errorText}`;
      // Only fall back to another model if the model is unavailable/unsupported on this key
      const isModelMissing =
        res.status === 404 ||
        (res.status === 400 && /model|not found|unsupported/i.test(res.errorText));
      if (!isModelMissing) {
        throw new Error(lastErr);
      }
      console.warn(`[NemotronAgent] ${lastErr} — trying next fallback model...`);
    }

    throw new Error(lastErr);
  }

  public async chat(
    chatId: number | string,
    userText: string,
    executors: NemotronToolExecutors,
    fetchImpl: typeof fetch = fetch
  ): Promise<NemotronChatResult> {
    if (!this.isConfigured()) {
      throw new Error(
        'Natural-language chat is not enabled yet: NVIDIA_API_KEY is missing in server environment variables.'
      );
    }

    const history = this.getHistory(chatId);
    const messages: ChatMessage[] = [
      { role: 'system', content: buildSystemPrompt() },
      ...history.map((m) => ({ role: m.role, content: m.content })),
      { role: 'user', content: userText },
    ];

    const documents: Array<{ buffer: Buffer; fileName: string; caption?: string }> = [];
    let modelUsed = this.getConfiguredModel();

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const completion = await this.callWithModelFallback(messages, modelUsed, fetchImpl);
      modelUsed = completion.modelUsed;

      const assistantMsg = completion.data.choices[0].message as ChatMessage;
      const toolCalls = Array.isArray(assistantMsg.tool_calls) ? assistantMsg.tool_calls : [];

      if (toolCalls.length === 0) {
        const finalReply = stripThinkTags(assistantMsg.content || '');
        const safeReply =
          finalReply ||
          (documents.length > 0
            ? `Sent ${documents.map((d) => d.fileName).join(', ')}.`
            : 'Done.');
        this.pushHistory(chatId, userText, safeReply);
        return { replyText: safeReply, documents, modelUsed };
      }

      messages.push({
        role: 'assistant',
        content: assistantMsg.content ?? null,
        tool_calls: toolCalls,
      });

      for (const tc of toolCalls) {
        const fnName = tc.function?.name;
        let args: Record<string, any> = {};
        try {
          args = tc.function?.arguments ? JSON.parse(tc.function.arguments) : {};
        } catch {
          args = {};
        }

        let toolOutput: any;
        try {
          if (fnName === 'get_hospital_data') {
            toolOutput = await executors.getHospitalData(
              args.section as HospitalDataSection,
              args.date,
              args.search_query
            );
          } else if (fnName === 'download_report') {
            const doc = await executors.downloadReport(String(args.report_id || ''), args.date);
            documents.push({
              buffer: doc.buffer,
              fileName: doc.fileName,
              caption: doc.label,
            });
            toolOutput = {
              success: true,
              attachedFileName: doc.fileName,
              label: doc.label,
            };
          } else if (fnName === 'get_gateway_ping_status') {
            toolOutput = await executors.getGatewayPingStatus(Boolean(args.fresh));
          } else if (fnName === 'send_whatsapp_report') {
            const mode = args.mode === 'refined_images' ? 'refined_images' : 'combined_excel';
            toolOutput = await executors.sendWhatsAppReport(mode);
          } else if (fnName === 'list_available_reports') {
            toolOutput = { reports: formatAvailableReportsCatalog() };
          } else {
            toolOutput = { error: `Unknown tool: ${fnName}` };
          }
        } catch (toolErr: any) {
          toolOutput = { error: toolErr?.message || String(toolErr) };
        }

        messages.push({
          role: 'tool',
          tool_call_id: tc.id,
          content: JSON.stringify(toolOutput).slice(0, 12_000),
        });
      }
    }

    // Final synthesis turn if max tool rounds were reached
    const finalCompletion = await this.callWithModelFallback(messages, modelUsed, fetchImpl);
    modelUsed = finalCompletion.modelUsed;
    const finalReply =
      stripThinkTags(finalCompletion.data?.choices?.[0]?.message?.content || '') ||
      (documents.length > 0
        ? `Sent ${documents.map((d) => d.fileName).join(', ')}.`
        : 'Done.');
    this.pushHistory(chatId, userText, finalReply);
    return { replyText: finalReply, documents, modelUsed };
  }
}

export const nemotronAgentService = new NemotronAgentService();
