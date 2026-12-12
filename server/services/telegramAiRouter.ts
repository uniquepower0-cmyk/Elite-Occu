import dotenv from 'dotenv';
import {
  AGENT_TOOLS,
  buildSystemPrompt,
  nemotronAgentService,
  sanitizeReplyText,
  type NemotronChatResult,
  type NemotronToolExecutors,
} from './nemotronAgentService.js';
import {
  extractEntities,
  validateAndRepairToolArgs,
  type LastTurnContext,
} from './telegramNlu.js';
import {
  formatAvailableReportsCatalog,
  type HospitalDataSection,
} from './telegramDataBridge.js';

dotenv.config({ quiet: true });

export const DEFAULT_GEMINI_MODEL = 'gemini-3.8-flash';
export const GEMINI_FALLBACK_MODELS: string[] = [
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash-lite',
];

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const MAX_TOOL_ROUNDS = 3;
const GEMINI_TIMEOUT_MS = 18_000;
const MAX_HISTORY_MESSAGES = 6;
const HISTORY_TTL_MS = 15 * 60 * 1000;

interface RouterChatHistory {
  messages: Array<{ role: 'user' | 'model'; text: string }>;
  lastContext?: LastTurnContext;
  updatedAt: number;
}

export interface TelegramAiChatResult extends NemotronChatResult {
  provider: 'gemini' | 'nemotron';
  geminiError?: string;
}

function buildGeminiFunctionDeclarations() {
  return AGENT_TOOLS.map((t) => ({
    name: t.function.name,
    description: t.function.description,
    parameters: t.function.parameters,
  }));
}

export class TelegramAiRouter {
  private chatHistories = new Map<string, RouterChatHistory>();

  private getGeminiApiKey(): string {
    return (process.env.GEMINI_API_KEY || '').trim();
  }

  public getConfiguredGeminiModel(): string {
    return (process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL).trim();
  }

  public isGeminiConfigured(): boolean {
    return Boolean(this.getGeminiApiKey());
  }

  public isAnyConfigured(): boolean {
    return this.isGeminiConfigured() || nemotronAgentService.isConfigured();
  }

  public clearHistory(chatId?: number | string): void {
    if (chatId === undefined) {
      this.chatHistories.clear();
    } else {
      this.chatHistories.delete(String(chatId));
    }
    nemotronAgentService.clearHistory(chatId);
  }

  private getHistoryEntry(chatId: number | string): RouterChatHistory | null {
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
    const prev = existing?.messages || [];
    const next = [
      ...prev,
      { role: 'user' as const, text: userText.slice(0, 1000) },
      { role: 'model' as const, text: assistantText.slice(0, 1500) },
    ].slice(-MAX_HISTORY_MESSAGES);
    this.chatHistories.set(key, {
      messages: next,
      lastContext: lastContext || existing?.lastContext,
      updatedAt: Date.now(),
    });
    if (this.chatHistories.size > 100) {
      const oldest = this.chatHistories.keys().next().value;
      if (oldest) this.chatHistories.delete(oldest);
    }
  }

  public async checkGeminiModelAvailability(fetchImpl: typeof fetch = fetch): Promise<{
    configured: boolean;
    requestedModel: string;
    available: boolean;
    recommendedFallback?: string;
    matchingGeminiModels: string[];
    error?: string;
  }> {
    const requestedModel = this.getConfiguredGeminiModel();
    const apiKey = this.getGeminiApiKey();
    if (!apiKey) {
      return {
        configured: false,
        requestedModel,
        available: false,
        matchingGeminiModels: [],
        error: 'GEMINI_API_KEY is not set.',
      };
    }

    try {
      const res = await fetchImpl(
        `${GEMINI_API_BASE}/models?key=${encodeURIComponent(apiKey)}`,
        { method: 'GET', headers: { Accept: 'application/json' } }
      );
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        return {
          configured: true,
          requestedModel,
          available: false,
          matchingGeminiModels: [],
          error: `Gemini models check HTTP ${res.status}: ${errText.slice(0, 200)}`,
        };
      }
      const data = (await res.json()) as {
        models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
      };
      const ids = (data?.models || [])
        .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
        .map((m) => String(m.name || '').replace(/^models\//, ''))
        .filter((id) => id.toLowerCase().includes('gemini'));
      const available = ids.includes(requestedModel);
      const recommendedFallback = available
        ? undefined
        : GEMINI_FALLBACK_MODELS.find((m) => ids.includes(m)) || ids[0];

      return {
        configured: true,
        requestedModel,
        available,
        recommendedFallback,
        matchingGeminiModels: ids.slice(0, 25),
      };
    } catch (err: any) {
      return {
        configured: true,
        requestedModel,
        available: false,
        matchingGeminiModels: [],
        error: err?.message || 'Failed to check Gemini models',
      };
    }
  }

  private async callGeminiGenerate(
    model: string,
    systemPrompt: string,
    contents: any[],
    fetchImpl: typeof fetch
  ): Promise<{ ok: boolean; status: number; data: any; errorText: string }> {
    const apiKey = this.getGeminiApiKey();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);
    try {
      const url = `${GEMINI_API_BASE}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents,
          tools: [{ functionDeclarations: buildGeminiFunctionDeclarations() }],
          generationConfig: {
            temperature: 0.2,
            maxOutputTokens: 1024,
          },
        }),
        signal: controller.signal,
      });

      const rawText = await res.text();
      let data: any = {};
      try {
        data = JSON.parse(rawText);
      } catch {
        data = {};
      }
      return {
        ok: res.ok,
        status: res.status,
        data,
        errorText: res.ok ? '' : data?.error?.message || rawText.slice(0, 250),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private async callGeminiWithCascade(
    preferredModel: string,
    systemPrompt: string,
    contents: any[],
    fetchImpl: typeof fetch
  ): Promise<{ data: any; modelUsed: string }> {
    const candidates = Array.from(new Set([preferredModel, ...GEMINI_FALLBACK_MODELS]));
    let lastErr = 'Gemini API request failed';

    for (const model of candidates) {
      const res = await this.callGeminiGenerate(model, systemPrompt, contents, fetchImpl);
      if (res.ok && res.data?.candidates?.[0]?.content?.parts) {
        return { data: res.data, modelUsed: model };
      }
      lastErr = `Gemini ${model} HTTP ${res.status}: ${res.errorText}`;
      // On 404/429/400/503 try next Gemini model in cascade
      console.warn(`[TelegramAiRouter] ${lastErr} — trying next Gemini model...`);
    }

    throw new Error(lastErr);
  }

  private async runGeminiChat(
    chatId: number | string,
    userText: string,
    executors: NemotronToolExecutors,
    fetchImpl: typeof fetch,
    media?: { mimeType: string; base64Data: string }
  ): Promise<TelegramAiChatResult> {
    const startedAt = Date.now();
    const historyEntry = this.getHistoryEntry(chatId);
    const history = historyEntry?.messages || [];
    const lastContext: LastTurnContext = { ...(historyEntry?.lastContext || {}) };
    const hints = extractEntities(userText);
    const systemPrompt = buildSystemPrompt(hints, lastContext);

    const userParts: any[] = [];
    if (media) {
      userParts.push({
        inlineData: {
          mimeType: media.mimeType,
          data: media.base64Data,
        },
      });
    }
    userParts.push({ text: userText });

    const contents: any[] = [
      ...history.map((m) => ({ role: m.role, parts: [{ text: m.text }] })),
      { role: 'user', parts: userParts },
    ];

    const documents: Array<{ buffer: Buffer; fileName: string; caption?: string }> = [];
    const toolsExecuted: string[] = [];
    let modelUsed = this.getConfiguredGeminiModel();

    const updatedContext: LastTurnContext = {
      ...lastContext,
      lastLanguage: hints.language,
      ...(hints.rooms[0] ? { lastRoom: hints.rooms[0] } : {}),
      ...(hints.specialties[0] ? { lastSpecialty: hints.specialties[0] } : {}),
      ...(hints.isoDate ? { lastDate: hints.isoDate } : {}),
    };

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const completion = await this.callGeminiWithCascade(modelUsed, systemPrompt, contents, fetchImpl);
      modelUsed = completion.modelUsed;

      const candidateParts: any[] = completion.data.candidates[0].content.parts || [];
      const fnCalls = candidateParts.filter((p) => p?.functionCall?.name);

      if (fnCalls.length === 0) {
        const textOut = candidateParts
          .map((p) => (typeof p?.text === 'string' ? p.text : ''))
          .join('\n')
          .trim();
        const safeReply =
          sanitizeReplyText(textOut) ||
          (documents.length > 0
            ? `Sent ${documents.map((d) => d.fileName).join(', ')}.`
            : 'Done.');
        this.pushHistory(chatId, userText, safeReply, updatedContext);
        console.log(
          JSON.stringify({
            event: 'telegram_ai_complete',
            provider: 'gemini',
            modelUsed,
            toolCalls: toolsExecuted,
            docCount: documents.length,
            lang: hints.language,
            durationMs: Date.now() - startedAt,
          })
        );
        return { provider: 'gemini', replyText: safeReply, documents, modelUsed };
      }

      contents.push({ role: 'model', parts: candidateParts });

      const responseParts: any[] = [];
      for (const part of fnCalls) {
        const fnName = String(part.functionCall.name);
        const rawArgs = (part.functionCall.args || {}) as Record<string, any>;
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
            documents.push({ buffer: doc.buffer, fileName: doc.fileName, caption: doc.label });
            toolOutput = { success: true, attachedFileName: doc.fileName, label: doc.label };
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

        // Gemini functionResponse requires an object payload
        const safePayload =
          toolOutput && typeof toolOutput === 'object' && !Array.isArray(toolOutput)
            ? toolOutput
            : { result: toolOutput };
        const serialized = JSON.stringify(safePayload);
        responseParts.push({
          functionResponse: {
            name: fnName,
            response:
              serialized.length <= 12_000
                ? safePayload
                : { truncated: true, preview: serialized.slice(0, 11_800) },
          },
        });
      }

      contents.push({ role: 'user', parts: responseParts });
    }

    const finalRes = await this.callGeminiWithCascade(modelUsed, systemPrompt, contents, fetchImpl);
    modelUsed = finalRes.modelUsed;
    const finalParts: any[] = finalRes.data.candidates[0].content.parts || [];
    const finalText = finalParts
      .map((p) => (typeof p?.text === 'string' ? p.text : ''))
      .join('\n')
      .trim();
    const safeReply =
      sanitizeReplyText(finalText) ||
      (documents.length > 0 ? `Sent ${documents.map((d) => d.fileName).join(', ')}.` : 'Done.');
    this.pushHistory(chatId, userText, safeReply, updatedContext);
    return { provider: 'gemini', replyText: safeReply, documents, modelUsed };
  }

  /**
   * 1st resort: Gemini API (`gemini-3.8-flash` cascade).
   * 2nd resort: NVIDIA Nemotron automatically on any Gemini error or missing GEMINI_API_KEY.
   */
  public async chat(
    chatId: number | string,
    userText: string,
    executors: NemotronToolExecutors,
    fetchImpl: typeof fetch = fetch
  ): Promise<TelegramAiChatResult> {
    let geminiError: string | undefined;

    if (this.isGeminiConfigured()) {
      try {
        return await this.runGeminiChat(chatId, userText, executors, fetchImpl);
      } catch (err: any) {
        geminiError = err?.message || String(err);
        console.warn(
          JSON.stringify({
            event: 'telegram_ai_gemini_fallback',
            reason: geminiError,
            fallbackProvider: 'nemotron',
          })
        );
      }
    }

    if (nemotronAgentService.isConfigured()) {
      const nemRes = await nemotronAgentService.chat(chatId, userText, executors, fetchImpl);
      return {
        ...nemRes,
        provider: 'nemotron',
        ...(geminiError ? { geminiError } : {}),
      };
    }

    throw new Error(
      geminiError ||
        'AI chat is not configured: set GEMINI_API_KEY or NVIDIA_API_KEY in server environment variables.'
    );
  }

  /**
   * Native multimodal handler for Telegram voice notes (audio/ogg) and photos/screenshots (image/jpeg)
   * using Gemini 3.8 Flash with full hospital tool calling (0 Whisper API needed).
   */
  public async chatMultimodal(
    chatId: number | string,
    params: {
      kind: 'voice' | 'photo';
      mimeType: string;
      base64Data: string;
      caption?: string;
    },
    executors: NemotronToolExecutors,
    fetchImpl: typeof fetch = fetch
  ): Promise<TelegramAiChatResult> {
    if (!this.isGeminiConfigured()) {
      return {
        provider: 'gemini',
        replyText:
          'Voice notes and photos require GEMINI_API_KEY. Please type your question in text (الرسايل الصوتية والصور محتاجة تفعيل GEMINI_API_KEY، تقدر تبعت سؤالك كتابة).',
        documents: [],
        modelUsed: 'none',
      };
    }

    const prompt =
      params.kind === 'voice'
        ? params.caption?.trim() ||
          'Listen carefully to this voice message (Egyptian Arabic or English) and answer the user using the hospital tools. Reply in the same language the user spoke.'
        : params.caption?.trim() ||
          'Read this hospital screenshot/photo carefully. If it mentions any patient name, room, or MRN, look them up using lookup_patient and summarize the live hospital record cleanly.';

    try {
      return await this.runGeminiChat(chatId, prompt, executors, fetchImpl, {
        mimeType: params.mimeType,
        base64Data: params.base64Data,
      });
    } catch (err: any) {
      const errMsg = err?.message || String(err);
      console.warn(
        JSON.stringify({
          event: 'telegram_ai_multimodal_error',
          kind: params.kind,
          error: errMsg,
        })
      );
      return {
        provider: 'gemini',
        geminiError: errMsg,
        replyText:
          'Gemini quota/timeout reached for voice/photo right now. Please type your question as text and I will answer immediately (حد الاستخدام المجاني لـ Gemini خلص حالياً للرسايل الصوتية والصور، ابعت سؤالك كتابة وهرد عليك فوراً).',
        documents: [],
        modelUsed: this.getConfiguredGeminiModel(),
      };
    }
  }
}

export const telegramAiRouter = new TelegramAiRouter();
