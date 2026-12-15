import dotenv from 'dotenv';
import {
  HOSPITAL_DATA_SECTIONS,
  REPORT_ID_LIST,
  formatAvailableReportsCatalog,
  type HospitalDataSection,
} from './telegramDataBridge.js';
import {
  extractEntities,
  validateAndRepairToolArgs,
  type ExtractedEntities,
  type LastTurnContext,
} from './telegramNlu.js';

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
  lookupPatient?: (query: string) => Promise<Record<string, any>>;
  getSystemHealth?: (options: {
    includeGateway?: boolean;
    includeLogins?: boolean;
    freshGateway?: boolean;
  }) => Promise<Record<string, any>>;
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
  lastContext?: LastTurnContext;
  updatedAt: number;
}

const MAX_HISTORY_MESSAGES = 6;
const HISTORY_TTL_MS = 15 * 60 * 1000; // 15 minutes in-memory (0 Supabase usage)
const MAX_TOOL_ROUNDS = 3;
const API_TIMEOUT_MS = 20_000;

export function stripThinkTags(text: string): string {
  if (!text) return '';
  return text
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<\/?think>/gi, '')
    .trim();
}

export function sanitizeReplyText(text: string): string {
  let cleaned = stripThinkTags(text);
  // Strip stray fenced JSON blocks if the model echoed raw tool output
  if (/^```json\s*[\s\S]*?```$/i.test(cleaned)) {
    cleaned = cleaned.replace(/^```json\s*|\s*```$/gi, '').trim();
  }
  return cleaned;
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

export const AGENT_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'get_hospital_data',
      description:
        'Use when: user asks counts, lists, schedules, specialties, vacant rooms, VIP list, debts, transfers, SBAR plans, ALOS, MTD analytics, or history/changelog. Don\'t use when: user asks about ONE specific patient/room (use lookup_patient) or wants an Excel file (use download_report). Examples: {section:"occupancy", search_query:"Cardiology"}, {section:"or_schedule", date:"2026-11-28"}, {section:"vacant_rooms", search_query:"VIP"}.',
      parameters: {
        type: 'object',
        properties: {
          section: {
            type: 'string',
            enum: HOSPITAL_DATA_SECTIONS,
            description: 'Dataset ID. Use "summary" for overall counts + specialty breakdown.',
          },
          date: {
            type: 'string',
            description: 'Optional YYYY-MM-DD (or YYYY-MM for cumulative_occupancy/cumulative_or). Omit for live/today.',
          },
          search_query: {
            type: 'string',
            description: 'Optional specific filter (specialty, doctor, contractor, room, patient). Leave empty for full list.',
          },
        },
        required: ['section'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'lookup_patient',
      description:
        'Use when: user asks about a SPECIFIC patient name, room number (e.g. "ICU VIP 6", "306"), or MRN (diagnosis, SBAR medical plan, VIP status, debts, LOS, OR, approvals). Don\'t use when: asking hospital-wide counts or department lists.',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Patient name (Arabic/English), room code (e.g. "ICU 4", "306"), or MRN.',
          },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_system_health',
      description:
        'Use when: user asks about gateway ping, Primary/Mirror status or latency, WhatsApp Green API connection, Power BI sync freshness, Supabase DB status, or recent login audit logs. Don\'t use when: asking clinical/patient data.',
      parameters: {
        type: 'object',
        properties: {
          include_gateway: {
            type: 'boolean',
            description: 'Include Cloudflare Gateway Primary/Mirror ping (default true).',
          },
          fresh_gateway: {
            type: 'boolean',
            description: 'Set true only if user explicitly asks for a fresh/live uncached ping.',
          },
          include_logins: {
            type: 'boolean',
            description: 'Set true if user asks about recent logins or audit logs.',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'download_report',
      description:
        'Use when: user explicitly asks to download, fetch, or send an Excel (.xlsx) sheet/report. Don\'t use when: user only asks a numeric question. Examples: {report_id:"vacant_by_category"}, {report_id:"or_combined", date:"2026-11-28"}.',
      parameters: {
        type: 'object',
        properties: {
          report_id: {
            type: 'string',
            enum: REPORT_ID_LIST,
            description: 'Exact report ID from the catalog.',
          },
          date: {
            type: 'string',
            description: 'Optional YYYY-MM-DD for historical report generation.',
          },
        },
        required: ['report_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'send_whatsapp_report',
      description:
        'Use when: user asks to send/broadcast the Refined Combined Sheet to the Elite Buzz Group WhatsApp group. Don\'t use when: user wants the file sent to them in Telegram (use download_report).',
      parameters: {
        type: 'object',
        properties: {
          mode: {
            type: 'string',
            enum: ['combined_excel', 'refined_images'],
            description: '"combined_excel" for .xlsx workbook; "refined_images" for rendered JPEG images.',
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
      description: 'Use when: user asks what Excel sheets/reports are available to download.',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
];

function getCairoDateStringNow(now: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Cairo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'long',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(now);
    const get = (t: string) => parts.find((p) => p.type === t)?.value || '';
    return `${get('weekday')}, ${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')} (Africa/Cairo)`;
  } catch {
    return now.toISOString();
  }
}

export function buildSystemPrompt(
  hints?: ExtractedEntities,
  lastContext?: LastTurnContext,
  now: Date = new Date()
): string {
  const lines = [
    'Role: Elite Hospital Occupancy Assistant on Telegram with live read/report access to all app tabs.',
    `Now: ${getCairoDateStringNow(now)}. All dates use Africa/Cairo timezone.`,
    'Glossary: LOS=Length of Stay (days), ALOS=Average/Target LOS, OR=Operating Room, OPD=Outpatient Clinics, SBAR=Medical Plan (Situation/Background/Assessment/Recommendation), VIP=VIP Patients, DC=Day Case, ICU/SICU/CCU/NICU/PICU=Closed Critical Units, MRN=Medical Record Number, Elite Buzz Group=Hospital WhatsApp Group, Cath Lab=Cardiac Catheterization, Endo=Endoscopy.',
    'Tool & accuracy rules:',
    '- Always call a tool for live data, files, or health checks. NEVER invent numbers, patient names, rooms, plans, or latencies.',
    '- Admitted cases count: ALWAYS report `admittedInpatientsCount` (true hospital inpatients, excluding HomeCare, Dialysis, OR, Well Baby, Cath Lab, Endoscopy, Day Case). Never report raw unfiltered rows as admitted inpatients.',
    '- Specific patient/room/MRN -> lookup_patient. System/gateway/WhatsApp/sync/DB/logins -> get_system_health. Lists/counts/specialties/MTD/history -> get_hospital_data. Excel file -> download_report.',
    '- Leave search_query EMPTY unless filtering by a specific specialty, doctor, contractor, room, floor, or name. NEVER put dates or generic words ("today", "yesterday", "cases", "admitted") in search_query.',
    '- Ambiguity: pick the most likely interpretation, answer it, and briefly state your assumption; ask 1 short clarifying question ONLY if completely unresolvable.',
    'Voice & formatting rules:',
    '- Reply concisely with clean bullet points. No raw JSON, no <think> tags, no markdown tables, no robotic filler ("Certainly!", "I would be delighted...").',
    '- Arabic or Franco-Arabic input -> warm, crisp Egyptian medical Arabic (e.g. "حالياً في 49 حالة محجوزة..." / "مفيش حالات..."), keeping standard medical acronyms (ICU, VIP, ALOS, SBAR, OR, MRN) and Western digits (49, 306, 2026-12-04).',
    '- English input -> crisp, direct clinical-executive English with exact units (days, EGP, ms, cases, %).',
    '- If a filter returns 0 rows, state clearly whether the section is empty or only the filter matched 0 (cite unfilteredTotal if > 0).',
    '- For download_report, confirm the attached filename briefly. For send_whatsapp_report: reply "Sent to Elite Buzz Group" (combined_excel) or "Combined Images sent to Elite Buzz Group" (refined_images).',
    'Few-shot style examples:',
    'Q: "كام حالة محجوزة دلوقتي؟" -> "• إجمالي الحالات المحجوزة حالياً: 49 حالة\\n• أبرز التخصصات: ICU (12)، جراحة عامة (11)، أطفال (8)\\n• حالات VIP: 5 حالات"',
    'Q: "How many cardiology cases?" -> "• Admitted Cardiology cases: 2 (out of 49 total inpatients)\\n• CCU 1 — Patient Name (Dr. X, LOS: 3 days)"',
    'Q: "فيه غرف فاضية في التالت؟" -> "• الغرف الفاضية في الدور التالت (4 غرف):\\n  - VIP: 309\\n  - Standard: 301, 302, 305"',
  ];

  if (hints) {
    const hintParts: string[] = [`lang=${hints.language}`];
    if (hints.isoDate) hintParts.push(`date=${hints.isoDate}${hints.dateExpression ? ` (${hints.dateExpression})` : ''}`);
    else if (hints.month) hintParts.push(`month=${hints.month}`);
    if (hints.rooms.length > 0) hintParts.push(`rooms=[${hints.rooms.join(', ')}]`);
    if (hints.mrns.length > 0) hintParts.push(`mrns=[${hints.mrns.join(', ')}]`);
    if (hints.specialties.length > 0) hintParts.push(`specialties=[${hints.specialties.join(', ')}]`);
    if (hints.suggestedSection) hintParts.push(`suggested_section=${hints.suggestedSection}`);
    if (hints.suggestedReportId) hintParts.push(`suggested_report=${hints.suggestedReportId}`);
    if (hints.isFollowUp) hintParts.push('follow_up=true');
    lines.push(`[Pre-parsed NLU Hints]: ${hintParts.join(' | ')}`);
  }

  if (
    lastContext &&
    (lastContext.lastTool ||
      lastContext.lastSection ||
      lastContext.lastRoom ||
      lastContext.lastSpecialty ||
      lastContext.lastReportId ||
      (lastContext.lastPatientsList && lastContext.lastPatientsList.length > 0))
  ) {
    const ctxParts: string[] = [];
    if (lastContext.lastTool) ctxParts.push(`tool=${lastContext.lastTool}`);
    if (lastContext.lastSection) ctxParts.push(`section=${lastContext.lastSection}`);
    if (lastContext.lastDate) ctxParts.push(`date=${lastContext.lastDate}`);
    if (lastContext.lastSpecialty) ctxParts.push(`specialty=${lastContext.lastSpecialty}`);
    if (lastContext.lastQuery) ctxParts.push(`query=${lastContext.lastQuery}`);
    if (lastContext.lastRoom) ctxParts.push(`room=${lastContext.lastRoom}`);
    if (lastContext.lastReportId) ctxParts.push(`report=${lastContext.lastReportId}`);
    if (lastContext.lastLanguage) ctxParts.push(`prev_lang=${lastContext.lastLanguage}`);
    if (lastContext.lastPatientsList && lastContext.lastPatientsList.length > 0) {
      const top = lastContext.lastPatientsList
        .slice(0, 5)
        .map((p, idx) => `${idx + 1}:${p.name}${p.room ? `(${p.room})` : ''}`)
        .join(', ');
      ctxParts.push(`patients=[${top}]`);
    }
    lines.push(`[Previous Turn Context]: ${ctxParts.join(' | ')}`);
  }

  return lines.join('\n');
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

  private getHistoryEntry(chatId: number | string): ChatHistoryEntry | null {
    const key = String(chatId);
    const entry = this.chatHistories.get(key);
    if (!entry) return null;
    if (Date.now() - entry.updatedAt > HISTORY_TTL_MS) {
      this.chatHistories.delete(key);
      return null;
    }
    return entry;
  }

  private pushHistory(
    chatId: number | string,
    userText: string,
    assistantText: string,
    lastContext?: LastTurnContext
  ): void {
    const key = String(chatId);
    const existing = this.getHistoryEntry(chatId);
    const prevMessages = existing?.messages || [];
    const next = [
      ...prevMessages,
      { role: 'user' as const, content: userText.slice(0, 1000) },
      { role: 'assistant' as const, content: assistantText.slice(0, 1500) },
    ].slice(-MAX_HISTORY_MESSAGES);
    this.chatHistories.set(key, {
      messages: next,
      lastContext: lastContext || existing?.lastContext,
      updatedAt: Date.now(),
    });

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

    const startedAt = Date.now();
    const historyEntry = this.getHistoryEntry(chatId);
    const history = historyEntry?.messages || [];
    const lastContext: LastTurnContext = { ...(historyEntry?.lastContext || {}) };
    const hints = extractEntities(userText);

    const messages: ChatMessage[] = [
      { role: 'system', content: buildSystemPrompt(hints, lastContext) },
      ...history.map((m) => ({ role: m.role, content: m.content })),
      { role: 'user', content: userText },
    ];

    const documents: Array<{ buffer: Buffer; fileName: string; caption?: string }> = [];
    const toolsExecuted: string[] = [];
    const preferredModel = this.getConfiguredModel();
    let modelUsed = preferredModel;

    const updatedContext: LastTurnContext = {
      ...lastContext,
      lastLanguage: hints.language,
      ...(hints.rooms[0] ? { lastRoom: hints.rooms[0] } : {}),
      ...(hints.specialties[0] ? { lastSpecialty: hints.specialties[0] } : {}),
      ...(hints.isoDate ? { lastDate: hints.isoDate } : {}),
    };

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const completion = await this.callWithModelFallback(messages, modelUsed, fetchImpl);
      modelUsed = completion.modelUsed;

      const assistantMsg = completion.data.choices[0].message as ChatMessage;
      const toolCalls = Array.isArray(assistantMsg.tool_calls) ? assistantMsg.tool_calls : [];

      if (toolCalls.length === 0) {
        const finalReply = sanitizeReplyText(assistantMsg.content || '');
        const safeReply =
          finalReply ||
          (documents.length > 0
            ? `Sent ${documents.map((d) => d.fileName).join(', ')}.`
            : 'Done.');
        this.pushHistory(chatId, userText, safeReply, updatedContext);
        console.log(
          JSON.stringify({
            event: 'nemotron_chat_complete',
            modelUsed,
            fallbackUsed: modelUsed !== preferredModel,
            toolCalls: toolsExecuted,
            docCount: documents.length,
            lang: hints.language,
            durationMs: Date.now() - startedAt,
          })
        );
        return { replyText: safeReply, documents, modelUsed };
      }

      messages.push({
        role: 'assistant',
        content: assistantMsg.content ?? null,
        tool_calls: toolCalls,
      });

      for (const tc of toolCalls) {
        const fnName = tc.function?.name;
        let rawArgs: Record<string, any> = {};
        try {
          rawArgs = tc.function?.arguments ? JSON.parse(tc.function.arguments) : {};
        } catch {
          rawArgs = {};
        }

        const validated = validateAndRepairToolArgs(fnName, rawArgs, updatedContext);
        const args = validated.args;
        toolsExecuted.push(fnName);
        updatedContext.lastTool = fnName;

        let toolOutput: any;
        try {
          if (!validated.valid) {
            toolOutput = { error: validated.error || 'Invalid tool arguments.' };
          } else if (fnName === 'get_hospital_data') {
            updatedContext.lastSection = args.section as HospitalDataSection;
            if (args.date) updatedContext.lastDate = String(args.date);
            if (args.search_query) updatedContext.lastQuery = String(args.search_query);
            toolOutput = await executors.getHospitalData(
              args.section as HospitalDataSection,
              args.date,
              args.search_query
            );
            if (Array.isArray(toolOutput?.items) && toolOutput.items.length > 0) {
              const pts = toolOutput.items
                .slice(0, 8)
                .map((it: any) => ({
                  name: String(it?.name || it?.patientName || '').trim(),
                  room: String(it?.room || it?.orRoom || '').trim() || undefined,
                  mrn: String(it?.mrn || '').trim() || undefined,
                }))
                .filter((p: any) => p.name);
              if (pts.length > 0) updatedContext.lastPatientsList = pts;
            }
          } else if (fnName === 'lookup_patient') {
            updatedContext.lastQuery = String(args.query);
            updatedContext.lastPatient = String(args.query);
            toolOutput = executors.lookupPatient
              ? await executors.lookupPatient(String(args.query))
              : await executors.getHospitalData('occupancy', null, String(args.query));
          } else if (fnName === 'get_system_health') {
            toolOutput = executors.getSystemHealth
              ? await executors.getSystemHealth({
                  includeGateway: args.include_gateway !== false,
                  includeLogins: Boolean(args.include_logins),
                  freshGateway: Boolean(args.fresh_gateway),
                })
              : await executors.getGatewayPingStatus(Boolean(args.fresh_gateway));
          } else if (fnName === 'download_report') {
            updatedContext.lastReportId = String(args.report_id);
            if (args.date) updatedContext.lastDate = String(args.date);
            const doc = await executors.downloadReport(String(args.report_id), args.date);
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
      sanitizeReplyText(finalCompletion.data?.choices?.[0]?.message?.content || '') ||
      (documents.length > 0
        ? `Sent ${documents.map((d) => d.fileName).join(', ')}.`
        : 'Done.');
    this.pushHistory(chatId, userText, finalReply, updatedContext);
    console.log(
      JSON.stringify({
        event: 'nemotron_chat_complete',
        modelUsed,
        fallbackUsed: modelUsed !== preferredModel,
        toolCalls: toolsExecuted,
        docCount: documents.length,
        lang: hints.language,
        durationMs: Date.now() - startedAt,
      })
    );
    return { replyText: finalReply, documents, modelUsed };
  }
}

export const nemotronAgentService = new NemotronAgentService();
