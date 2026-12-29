/**
 * MHXY CBG Squad Analyzer — OpenAI-Compatible Streaming HTTP Client
 *
 * Uses `undici.fetch` with optional per-slot `undici.ProxyAgent`, SSE parsing
 * for `delta.content`, DeepSeek `delta.reasoning_content`, and fragmented
 * `delta.tool_calls`, clean AbortController cancellation, and secret redaction.
 */

import crypto from 'node:crypto';
import {
  ProxyAgent,
  fetch as undiciFetch,
  type Dispatcher,
  type RequestInit as UndiciRequestInit,
} from 'undici';
import type {
  LlmModelSlotConfig,
  LlmSlotKey,
  LlmTestResult,
} from '../../../src/shared/types';
import type {
  OpenAiMessage,
  OpenAiToolCall,
  OpenAiToolDefinition,
  StreamCompletionCallbacks,
  StreamCompletionResult,
} from './types';

// ============================================================================
// Errors & Secret Sanitization
// ============================================================================

export class LlmAbortedError extends Error {
  constructor(message = 'Stream aborted by user') {
    super(message);
    this.name = 'LlmAbortedError';
  }
}

export class LlmTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`LLM request timed out after ${timeoutMs}ms`);
    this.name = 'LlmTimeoutError';
  }
}

export class OpenAiHttpError extends Error {
  readonly status: number;
  readonly errorCode?: string;
  readonly errorType?: string;
  readonly detail: string;

  constructor(params: {
    status: number;
    detail: string;
    errorCode?: string;
    errorType?: string;
  }) {
    super(`HTTP ${params.status}: ${params.detail}`);
    this.name = 'OpenAiHttpError';
    this.status = params.status;
    this.detail = params.detail;
    this.errorCode = params.errorCode;
    this.errorType = params.errorType;
  }
}

export function extractUrlPassword(urlStr?: string): string | undefined {
  const trimmed = urlStr?.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.password) {
      return decodeURIComponent(parsed.password);
    }
  } catch {
    const match = trimmed.match(/^[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:([^/\s@]+)@/i);
    if (match?.[1]) {
      try {
        return decodeURIComponent(match[1]);
      } catch {
        return match[1];
      }
    }
  }
  return undefined;
}

export function collectSlotSecrets(slot?: Partial<LlmModelSlotConfig>): string[] {
  if (!slot) return [];
  const list: string[] = [];
  if (slot.apiKey?.trim()) list.push(slot.apiKey.trim());
  const proxyPw = extractUrlPassword(slot.proxyUrl);
  if (proxyPw) list.push(proxyPw);
  const basePw = extractUrlPassword(slot.baseUrl);
  if (basePw) list.push(basePw);
  return list;
}

export function sanitizeSecret(
  text: string,
  secret?: string | ReadonlyArray<string | undefined>,
): string {
  let out = text;
  const secrets = Array.isArray(secret) ? secret : [secret];
  for (const s of secrets) {
    const trimmedSecret = s?.trim();
    if (trimmedSecret && trimmedSecret.length >= 4) {
      out = out.split(trimmedSecret).join('[REDACTED]');
      const encoded = encodeURIComponent(trimmedSecret);
      if (encoded !== trimmedSecret && encoded.length >= 4) {
        out = out.split(encoded).join('[REDACTED]');
      }
    }
  }
  out = out.replace(/Bearer\s+[A-Za-z0-9._\-+/=]+/gi, 'Bearer [REDACTED]');
  out = out.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, 'sk-[REDACTED]');
  out = out.replace(
    /([a-z][a-z0-9+.-]*:\/\/[^/\s:@]+):([^/\s@]+)@/gi,
    '$1:[REDACTED]@',
  );
  return out;
}

function sanitizeHttpError(
  err: OpenAiHttpError,
  secrets: ReadonlyArray<string | undefined>,
): OpenAiHttpError {
  return new OpenAiHttpError({
    status: err.status,
    detail: sanitizeSecret(err.detail, secrets),
    errorCode: err.errorCode ? sanitizeSecret(err.errorCode, secrets) : undefined,
    errorType: err.errorType ? sanitizeSecret(err.errorType, secrets) : undefined,
  });
}

export function normalizeChatCompletionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new Error('模型 Base URL 不能为空');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`无效的模型 Base URL: ${sanitizeSecret(trimmed)}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`不支持的协议: ${parsed.protocol}`);
  }
  if (trimmed.endsWith('/chat/completions')) {
    return trimmed;
  }
  return `${trimmed}/chat/completions`;
}

export function isLocalhostUrl(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    return (
      u.hostname === 'localhost' ||
      u.hostname === '127.0.0.1' ||
      u.hostname === '::1' ||
      u.hostname === '[::1]'
    );
  } catch {
    return false;
  }
}

export function isToolsUnsupportedError(err: unknown): boolean {
  if (!(err instanceof OpenAiHttpError)) return false;
  if (err.status !== 400 && err.status !== 422) return false;
  const text = `${err.detail} ${err.errorCode ?? ''} ${err.errorType ?? ''}`;
  const mentionsTools = /(tool_choice|tools|function[\s_-]?call|functions)/i.test(text);
  const indicatesUnsupported =
    /(not support|unsupported|does not support|invalid|cannot|disallow|unrecognized|not allowed|unknown parameter)/i.test(
      text,
    );
  return mentionsTools && indicatesUnsupported;
}

export function isTemperatureUnsupportedError(err: unknown): boolean {
  if (!(err instanceof OpenAiHttpError)) return false;
  if (err.status !== 400 && err.status !== 422) return false;
  const text = `${err.detail} ${err.errorCode ?? ''} ${err.errorType ?? ''}`;
  const mentionsTemp = /temperature/i.test(text);
  const indicatesUnsupported =
    /(not support|unsupported|does not support|invalid|cannot|disallow|only default|must be|unrecognized)/i.test(
      text,
    );
  return mentionsTemp && indicatesUnsupported;
}

// ============================================================================
// Internal Wire Response Parsing
// ============================================================================

interface RawToolCallDelta {
  index?: number;
  id?: string;
  type?: string;
  function?: {
    name?: string;
    arguments?: string;
  };
}

interface RawChoiceDelta {
  content?: string | null;
  reasoning_content?: string | null;
  reasoning?: string | null;
  tool_calls?: RawToolCallDelta[];
}

interface RawSsePayload {
  model?: string;
  choices?: Array<{
    index?: number;
    delta?: RawChoiceDelta;
    message?: {
      content?: string | null;
      reasoning_content?: string | null;
      reasoning?: string | null;
      tool_calls?: RawToolCallDelta[];
    };
    finish_reason?: string | null;
  }>;
  error?: {
    message?: string;
    type?: string;
    code?: string;
  };
}

interface AccumulatedToolCall {
  index: number;
  id: string;
  type: 'function';
  name: string;
  arguments: string;
}

function mergeToolCallDeltas(
  map: Map<number, AccumulatedToolCall>,
  deltas: RawToolCallDelta[],
): void {
  for (let i = 0; i < deltas.length; i += 1) {
    const tc = deltas[i];
    const idx = typeof tc.index === 'number' && Number.isFinite(tc.index) ? tc.index : i;
    let entry = map.get(idx);
    if (!entry) {
      entry = {
        index: idx,
        id: tc.id?.trim() || '',
        type: 'function',
        name: '',
        arguments: '',
      };
      map.set(idx, entry);
    }
    if (tc.id && tc.id.trim().length > 0 && !entry.id) {
      entry.id = tc.id.trim();
    }
    const fn = tc.function;
    if (fn) {
      if (typeof fn.name === 'string' && fn.name.length > 0) {
        if (!entry.name) {
          entry.name = fn.name;
        } else if (entry.name !== fn.name) {
          // Handle rare providers that stream tool name in fragments
          entry.name += fn.name;
        }
      }
      if (typeof fn.arguments === 'string' && fn.arguments.length > 0) {
        entry.arguments += fn.arguments;
      }
    }
  }
}

function finalizeToolCalls(map: Map<number, AccumulatedToolCall>): OpenAiToolCall[] {
  return Array.from(map.values())
    .sort((a, b) => a.index - b.index)
    .filter((tc) => tc.name.trim().length > 0)
    .map((tc) => ({
      id: tc.id || `call_${tc.index}_${crypto.randomUUID().slice(0, 8)}`,
      type: 'function',
      function: {
        name: tc.name.trim(),
        arguments: tc.arguments,
      },
    }));
}

async function parseErrorResponse(
  status: number,
  bodyText: string,
  secrets?: string | ReadonlyArray<string | undefined>,
): Promise<OpenAiHttpError> {
  const safeBody = sanitizeSecret(bodyText, secrets).trim();
  let detail = safeBody.slice(0, 500) || `Request failed with status ${status}`;
  let errorCode: string | undefined;
  let errorType: string | undefined;

  if (safeBody.startsWith('{')) {
    try {
      const parsed = JSON.parse(safeBody) as {
        error?: { message?: string; code?: string | number; type?: string };
        message?: string;
      };
      if (parsed.error) {
        if (typeof parsed.error.message === 'string' && parsed.error.message.trim()) {
          detail = sanitizeSecret(parsed.error.message.trim(), secrets);
        }
        if (parsed.error.code !== undefined) {
          errorCode = sanitizeSecret(String(parsed.error.code), secrets);
        }
        if (typeof parsed.error.type === 'string') {
          errorType = sanitizeSecret(parsed.error.type, secrets);
        }
      } else if (typeof parsed.message === 'string' && parsed.message.trim()) {
        detail = sanitizeSecret(parsed.message.trim(), secrets);
      }
    } catch {
      // Keep plain-text detail
    }
  }

  return new OpenAiHttpError({ status, detail, errorCode, errorType });
}

// ============================================================================
// OpenAI-Compatible Client with ProxyAgent Pooling
// ============================================================================

export interface StreamCompletionParams {
  slot: LlmModelSlotConfig;
  messages: OpenAiMessage[];
  tools?: OpenAiToolDefinition[];
  omitTemperature?: boolean;
  signal?: AbortSignal;
  callbacks?: StreamCompletionCallbacks;
}

export interface NonStreamCompletionParams {
  slot: LlmModelSlotConfig;
  messages: OpenAiMessage[];
  maxTokens?: number;
  temperature?: number;
  omitTemperature?: boolean;
  signal?: AbortSignal;
}

export class OpenAiCompatibleClient {
  private readonly proxyAgents = new Map<string, ProxyAgent>();

  private getDispatcher(proxyUrl?: string): Dispatcher | undefined {
    const trimmed = proxyUrl?.trim();
    if (!trimmed) return undefined;

    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error(`无效的代理地址 (proxyUrl): ${sanitizeSecret(trimmed)}`);
    }
    if (
      parsed.protocol !== 'http:' &&
      parsed.protocol !== 'https:' &&
      parsed.protocol !== 'socks5:' &&
      parsed.protocol !== 'socks:'
    ) {
      throw new Error(
        `代理地址仅支持 HTTP/HTTPS/SOCKS5 协议: ${parsed.protocol} (${sanitizeSecret(trimmed)})`,
      );
    }

    let agent = this.proxyAgents.get(trimmed);
    if (!agent) {
      agent = new ProxyAgent(trimmed);
      this.proxyAgents.set(trimmed, agent);
    }
    return agent;
  }

  private buildHeaders(apiKey?: string): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream, application/json',
    };
    const key = apiKey?.trim();
    if (key) {
      headers.Authorization = `Bearer ${key}`;
    }
    return headers;
  }

  private createLinkedSignal(
    timeoutMs: number,
    parentSignal?: AbortSignal,
  ): {
    controller: AbortController;
    cleanup: () => void;
    wasTimedOut: () => boolean;
    wasCallerAborted: () => boolean;
  } {
    const controller = new AbortController();
    let timedOut = false;
    let callerAborted = false;

    const onParentAbort = () => {
      callerAborted = true;
      controller.abort(new LlmAbortedError());
    };

    if (parentSignal) {
      if (parentSignal.aborted) {
        callerAborted = true;
        controller.abort(new LlmAbortedError());
      } else {
        parentSignal.addEventListener('abort', onParentAbort, { once: true });
      }
    }

    const effectiveTimeout = Math.max(1000, timeoutMs);
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new LlmTimeoutError(effectiveTimeout));
    }, effectiveTimeout);

    return {
      controller,
      cleanup: () => {
        clearTimeout(timer);
        if (parentSignal) {
          parentSignal.removeEventListener('abort', onParentAbort);
        }
      },
      wasTimedOut: () => timedOut,
      wasCallerAborted: () => callerAborted,
    };
  }

  async streamChatCompletion(
    params: StreamCompletionParams,
  ): Promise<StreamCompletionResult> {
    const { slot, messages, tools, omitTemperature, signal, callbacks } = params;
    const url = normalizeChatCompletionsUrl(slot.baseUrl);
    if (!slot.model?.trim()) {
      throw new Error('模型名称 (model) 不能为空');
    }

    const payload: Record<string, unknown> = {
      model: slot.model.trim(),
      messages,
      stream: true,
    };
    if (!omitTemperature && typeof slot.temperature === 'number' && Number.isFinite(slot.temperature)) {
      payload.temperature = slot.temperature;
    }
    if (typeof slot.maxTokens === 'number' && Number.isFinite(slot.maxTokens) && slot.maxTokens > 0) {
      payload.max_tokens = Math.floor(slot.maxTokens);
    }
    if (tools && tools.length > 0) {
      payload.tools = tools;
      payload.tool_choice = 'auto';
    }

    const secrets = collectSlotSecrets(slot);
    const dispatcher = this.getDispatcher(slot.proxyUrl);
    const timeoutMs = slot.timeoutMs ?? 120_000;
    const linked = this.createLinkedSignal(timeoutMs, signal);

    try {
      const fetchInit: UndiciRequestInit = {
        method: 'POST',
        headers: this.buildHeaders(slot.apiKey),
        body: JSON.stringify(payload),
        signal: linked.controller.signal,
        ...(dispatcher ? { dispatcher } : {}),
      };

      const response = await undiciFetch(url, fetchInit);

      if (!response.ok) {
        const errText = await response.text().catch(() => '');
        throw await parseErrorResponse(response.status, errText, secrets);
      }

      const contentType = (response.headers.get('content-type') ?? '').toLowerCase();

      // Fallback: some OpenAI-compatible relays ignore `stream: true` and return JSON
      if (contentType.includes('application/json') && !contentType.includes('text/event-stream')) {
        const rawJson = (await response.json()) as RawSsePayload;
        return this.parseNonStreamingPayload(rawJson, callbacks, secrets);
      }

      if (!response.body) {
        throw new Error('模型响应体为空');
      }

      return await this.consumeSseStream(
        response.body,
        callbacks,
        linked.controller.signal,
        secrets,
      );
    } catch (err) {
      if (linked.wasCallerAborted() || signal?.aborted || err instanceof LlmAbortedError) {
        throw new LlmAbortedError();
      }
      if (linked.wasTimedOut() || err instanceof LlmTimeoutError) {
        throw new LlmTimeoutError(timeoutMs);
      }
      if (err instanceof OpenAiHttpError) {
        throw sanitizeHttpError(err, secrets);
      }
      const message = sanitizeSecret(
        err instanceof Error ? err.message : String(err),
        secrets,
      );
      throw new Error(message);
    } finally {
      linked.cleanup();
    }
  }

  async completeChat(params: NonStreamCompletionParams): Promise<StreamCompletionResult> {
    const { slot, messages, maxTokens, temperature, omitTemperature, signal } = params;
    const url = normalizeChatCompletionsUrl(slot.baseUrl);
    if (!slot.model?.trim()) {
      throw new Error('模型名称 (model) 不能为空');
    }

    const payload: Record<string, unknown> = {
      model: slot.model.trim(),
      messages,
      stream: false,
    };
    const effectiveTemp = temperature ?? slot.temperature;
    if (!omitTemperature && typeof effectiveTemp === 'number' && Number.isFinite(effectiveTemp)) {
      payload.temperature = effectiveTemp;
    }
    const effectiveMaxTokens = maxTokens ?? slot.maxTokens;
    if (
      typeof effectiveMaxTokens === 'number' &&
      Number.isFinite(effectiveMaxTokens) &&
      effectiveMaxTokens > 0
    ) {
      payload.max_tokens = Math.floor(effectiveMaxTokens);
    }

    const secrets = collectSlotSecrets(slot);
    const dispatcher = this.getDispatcher(slot.proxyUrl);
    const timeoutMs = slot.timeoutMs ?? 45_000;
    const linked = this.createLinkedSignal(timeoutMs, signal);

    try {
      const fetchInit: UndiciRequestInit = {
        method: 'POST',
        headers: {
          ...this.buildHeaders(slot.apiKey),
          Accept: 'application/json',
        },
        body: JSON.stringify(payload),
        signal: linked.controller.signal,
        ...(dispatcher ? { dispatcher } : {}),
      };

      const response = await undiciFetch(url, fetchInit);
      if (!response.ok) {
        const errText = await response.text().catch(() => '');
        throw await parseErrorResponse(response.status, errText, secrets);
      }

      const rawText = await response.text();
      let parsed: RawSsePayload;
      try {
        parsed = JSON.parse(rawText) as RawSsePayload;
      } catch {
        throw new Error(`模型返回了无法解析的非 JSON 响应: ${rawText.slice(0, 200)}`);
      }
      return this.parseNonStreamingPayload(parsed, undefined, secrets);
    } catch (err) {
      if (linked.wasCallerAborted() || signal?.aborted || err instanceof LlmAbortedError) {
        throw new LlmAbortedError();
      }
      if (linked.wasTimedOut() || err instanceof LlmTimeoutError) {
        throw new LlmTimeoutError(timeoutMs);
      }
      if (err instanceof OpenAiHttpError) {
        throw sanitizeHttpError(err, secrets);
      }
      throw new Error(
        sanitizeSecret(err instanceof Error ? err.message : String(err), secrets),
      );
    } finally {
      linked.cleanup();
    }
  }

  async testConnection(
    slotKey: LlmSlotKey,
    slotConfig: LlmModelSlotConfig,
  ): Promise<LlmTestResult> {
    const startedAt = Date.now();
    try {
      if (!slotConfig.baseUrl?.trim()) {
        return {
          ok: false,
          slot: slotKey,
          latencyMs: Date.now() - startedAt,
          error: '未配置 Base URL',
        };
      }
      if (!slotConfig.model?.trim()) {
        return {
          ok: false,
          slot: slotKey,
          latencyMs: Date.now() - startedAt,
          error: '未配置模型名称 (model)',
        };
      }
      if (!slotConfig.apiKey?.trim() && !isLocalhostUrl(slotConfig.baseUrl)) {
        return {
          ok: false,
          slot: slotKey,
          latencyMs: Date.now() - startedAt,
          error: '未配置 API Key',
        };
      }

      const result = await this.completeChat({
        slot: {
          ...slotConfig,
          timeoutMs: Math.min(slotConfig.timeoutMs ?? 20_000, 30_000),
        },
        messages: [{ role: 'user', content: 'ping' }],
        maxTokens: 16,
        omitTemperature: true,
      });

      return {
        ok: true,
        slot: slotKey,
        latencyMs: Math.max(0, Date.now() - startedAt),
        modelEcho: result.model || slotConfig.model.trim(),
      };
    } catch (err) {
      const safeError = sanitizeSecret(
        err instanceof Error ? err.message : String(err),
        collectSlotSecrets(slotConfig),
      );
      return {
        ok: false,
        slot: slotKey,
        latencyMs: Math.max(0, Date.now() - startedAt),
        error: safeError,
      };
    }
  }

  private parseNonStreamingPayload(
    payload: RawSsePayload,
    callbacks?: StreamCompletionCallbacks,
    secrets: ReadonlyArray<string | undefined> = [],
  ): StreamCompletionResult {
    if (payload.error?.message) {
      throw new OpenAiHttpError({
        status: 500,
        detail: sanitizeSecret(payload.error.message, secrets),
        errorCode: payload.error.code
          ? sanitizeSecret(String(payload.error.code), secrets)
          : undefined,
        errorType: payload.error.type
          ? sanitizeSecret(payload.error.type, secrets)
          : undefined,
      });
    }

    const choice = payload.choices?.[0];
    const msg = choice?.message ?? choice?.delta;
    const content = typeof msg?.content === 'string' ? msg.content : '';
    const reasoningContent =
      typeof msg?.reasoning_content === 'string'
        ? msg.reasoning_content
        : typeof msg?.reasoning === 'string'
          ? msg.reasoning
          : '';

    if (reasoningContent) {
      callbacks?.onReasoningDelta?.(reasoningContent);
    }
    if (content) {
      callbacks?.onContentDelta?.(content);
    }

    const toolMap = new Map<number, AccumulatedToolCall>();
    if (Array.isArray(msg?.tool_calls)) {
      mergeToolCallDeltas(toolMap, msg.tool_calls);
    }

    return {
      content,
      reasoningContent,
      toolCalls: finalizeToolCalls(toolMap),
      finishReason: choice?.finish_reason ?? null,
      model: payload.model,
    };
  }

  private async consumeSseStream(
    body: {
      getReader(): {
        read(): Promise<{ value?: Uint8Array; done: boolean }>;
        cancel(): Promise<unknown>;
        releaseLock(): void;
      };
    },
    callbacks?: StreamCompletionCallbacks,
    signal?: AbortSignal,
    secrets: ReadonlyArray<string | undefined> = [],
  ): Promise<StreamCompletionResult> {
    const reader = body.getReader();
    const decoder = new TextDecoder('utf-8');

    let lineBuffer = '';
    let dataLines: string[] = [];
    let content = '';
    let reasoningContent = '';
    let finishReason: string | null = null;
    let model: string | undefined;
    let receivedDone = false;
    const toolMap = new Map<number, AccumulatedToolCall>();

    const processDataEvent = (rawData: string): boolean => {
      const trimmed = rawData.trim();
      if (!trimmed) return false;
      if (trimmed === '[DONE]') {
        receivedDone = true;
        return true;
      }

      let parsed: RawSsePayload;
      try {
        parsed = JSON.parse(trimmed) as RawSsePayload;
      } catch {
        // Ignore non-JSON keepalive payloads
        return false;
      }

      if (parsed.error?.message) {
        throw new OpenAiHttpError({
          status: 500,
          detail: sanitizeSecret(parsed.error.message, secrets),
          errorCode: parsed.error.code
            ? sanitizeSecret(String(parsed.error.code), secrets)
            : undefined,
          errorType: parsed.error.type
            ? sanitizeSecret(parsed.error.type, secrets)
            : undefined,
        });
      }

      if (parsed.model) {
        model = parsed.model;
      }

      const choices = parsed.choices;
      if (!Array.isArray(choices) || choices.length === 0) {
        return false;
      }

      const choice = choices[0];
      if (choice.finish_reason) {
        finishReason = choice.finish_reason;
      }

      const delta = choice.delta ?? choice.message;
      if (!delta) return false;

      const reasoningChunk =
        typeof delta.reasoning_content === 'string'
          ? delta.reasoning_content
          : typeof delta.reasoning === 'string'
            ? delta.reasoning
            : '';
      if (reasoningChunk.length > 0) {
        reasoningContent += reasoningChunk;
        callbacks?.onReasoningDelta?.(reasoningChunk);
      }

      if (typeof delta.content === 'string' && delta.content.length > 0) {
        content += delta.content;
        callbacks?.onContentDelta?.(delta.content);
      }

      if (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0) {
        mergeToolCallDeltas(toolMap, delta.tool_calls);
      }

      return false;
    };

    const flushEvent = (): boolean => {
      if (dataLines.length === 0) return false;
      const joined = dataLines.join('\n');
      dataLines = [];
      return processDataEvent(joined);
    };

    try {
      while (!receivedDone) {
        if (signal?.aborted) {
          throw new LlmAbortedError();
        }
        const { value, done } = await reader.read();
        if (done) break;

        lineBuffer += decoder.decode(value, { stream: true });
        const lines = lineBuffer.split('\n');
        lineBuffer = lines.pop() ?? '';

        for (const rawLine of lines) {
          const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
          if (line === '') {
            if (flushEvent()) break;
            continue;
          }
          if (line.startsWith(':')) {
            // SSE comment / heartbeat
            continue;
          }
          if (line.startsWith('data:')) {
            const dataPayload = line.slice(5).trimStart();
            if (dataPayload === '[DONE]') {
              flushEvent();
              receivedDone = true;
              break;
            }
            // Handle both standard SSE (blank-line delimited) and compact streams
            // where each `data:` line is a standalone JSON object.
            if (dataLines.length > 0) {
              const previous = dataLines.join('\n').trim();
              if (previous.startsWith('{') && previous.endsWith('}')) {
                flushEvent();
              }
            }
            dataLines.push(dataPayload);
          }
        }
      }

      // Flush decoder and any trailing buffered SSE lines at EOF
      const trailing = decoder.decode();
      if (trailing) {
        lineBuffer += trailing;
      }
      if (lineBuffer.trim()) {
        const line = lineBuffer.endsWith('\r') ? lineBuffer.slice(0, -1) : lineBuffer;
        if (line.startsWith('data:')) {
          const dataPayload = line.slice(5).trimStart();
          if (dataPayload !== '[DONE]') {
            dataLines.push(dataPayload);
          }
        }
      }
      flushEvent();

      return {
        content,
        reasoningContent,
        toolCalls: finalizeToolCalls(toolMap),
        finishReason,
        model,
      };
    } finally {
      if (!receivedDone) {
        reader.cancel().catch(() => {});
      }
      try {
        reader.releaseLock();
      } catch {
        // Ignore if stream is already cancelling
      }
    }
  }

  async dispose(): Promise<void> {
    const agents = Array.from(this.proxyAgents.values());
    this.proxyAgents.clear();
    await Promise.all(
      agents.map((agent) =>
        agent.close().catch(() => {
          // Ignore close errors on shutdown
        }),
      ),
    );
  }
}
