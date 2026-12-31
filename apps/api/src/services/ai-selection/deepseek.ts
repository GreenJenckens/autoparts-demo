/**
 * Клиент DeepSeek / OpenAI-совместимого шлюза (OpenCode Go): `POST {base}/chat/completions`.
 *
 * - один платный POST без автоматических ретраев (агентный цикл делает несколько шагов,
 *   но каждый шаг — ровно один POST);
 * - таймаут на весь запрос (fetch + чтение тела) через AbortSignal.timeout + общий таймер;
 * - redirect: 'manual' — ключ Authorization не уйдёт на сторонний редирект;
 * - User-Agent и x-opencode-session (псевдоним покупателя) — требования шлюза OpenCode Go;
 * - ключ, промпт, reasoning, ответ, VIN и base64 никогда не попадают в ошибки/логи;
 * - ошибки провайдера превращаются в безопасные AppError с русским текстом.
 *
 * Два входа:
 * - `requestDeepSeekAgentStep` — шаг агентного цикла: thinking enabled, native tools
 *   (на промежуточных шагах) либо tools omitted + response_format json_object (финальный шаг),
 *   разбор reasoning/tool_calls/finish_reason/usage;
 * - `requestDeepSeekSelection` — прежний одноразовый JSON-запрос (thinking disabled),
 *   сохранён для обратной совместимости и старых тестов; оркестратор `run.ts` его не использует.
 */
import { AppError } from '@autopartsdemo/core';

import { AI_MAX_PROVIDER_RESPONSE_BYTES, type ResolvedAiSelectionConfig } from './config.js';
import {
  aiInvalidResponseError,
  aiNotConfiguredError,
  aiResponseTruncatedError,
  aiTimeoutError,
} from './errors.js';
import type {
  DeepSeekAssistantMessage,
  DeepSeekAssistantToolCall,
  DeepSeekMessage,
} from './prompt.js';

export interface DeepSeekRequestInit {
  readonly method: 'POST';
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly signal: AbortSignal;
  readonly redirect: 'manual';
}

/** Инжектируемый транспорт: в тестах — фейк без сети; production — глобальный fetch. */
export type DeepSeekFetch = (url: string, init: DeepSeekRequestInit) => Promise<Response>;

export const defaultDeepSeekFetch: DeepSeekFetch = (url, init) => fetch(url, init);

/** Собственный User-Agent: шлюз OpenCode Go отклоняет запросы без клиентских заголовков. */
export const AI_PROVIDER_USER_AGENT = 'AutoPartsDemo-AI-Parts/1.0';

export interface DeepSeekUsage {
  readonly promptTokens: number | null;
  readonly completionTokens: number | null;
  /** Суммарные reasoning-токены; в старом одноразовом клиенте может отсутствовать. */
  readonly reasoningTokens?: number;
}

/** Usage шага агента: reasoningTokens всегда число (0, если провайдер не сообщил). */
export type DeepSeekAgentUsage = DeepSeekUsage & { readonly reasoningTokens: number };

export interface DeepSeekCompletion {
  /** Строка content из choices[0].message.content (JSON-текст ответа модели). */
  readonly content: string;
  readonly usage: DeepSeekUsage | null;
}

/** Native function definition в формате OpenAI chat/completions. */
export interface DeepSeekToolDefinition {
  readonly type: 'function';
  readonly function: {
    readonly name: string;
    readonly description: string;
    readonly parameters: Record<string, unknown>;
  };
}

/** Нормализованный tool call ответа модели (плоская форма для агентного цикла). */
export interface DeepSeekAgentToolCall {
  readonly id: string;
  readonly name: string;
  /** JSON-строка аргументов ровно как пришла от модели. */
  readonly arguments: string;
}

/** Разобранный шаг агента: готовое assistant-сообщение для истории + удобные поля. */
export interface DeepSeekAgentCompletion {
  /** Полное assistant-сообщение для добавления в историю (reasoning/reasoning_content/tool_calls). */
  readonly assistantMessage: DeepSeekAssistantMessage;
  readonly content: string | null;
  readonly toolCalls: readonly DeepSeekAgentToolCall[];
  readonly finishReason: string | null;
  readonly usage: DeepSeekAgentUsage;
}

class DeepSeekTimeoutError extends Error {
  constructor() {
    super('DeepSeek request timed out');
    this.name = 'DeepSeekTimeoutError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTimeoutLike(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === 'TimeoutError' || error.name === 'AbortError' || error.name === 'DeepSeekTimeoutError')
  );
}

function networkError(): AppError {
  return new AppError(
    'AI_PROVIDER_NETWORK',
    'ИИ-подбор временно недоступен: не удалось связаться с сервисом DeepSeek. Попробуйте позже.',
    502,
  );
}

/** HTTP-статус провайдера → безопасный код/сообщение (тело ответа никогда не читаем и не логируем). */
function providerStatusError(status: number): AppError {
  if (status === 401 || status === 403) {
    return new AppError(
      'AI_PROVIDER_AUTH',
      'ИИ-подбор временно недоступен: сервис DeepSeek отклонил авторизацию.',
      503,
    );
  }
  if (status === 402) {
    return new AppError(
      'AI_PROVIDER_BALANCE',
      'ИИ-подбор временно недоступен: на счёте сервиса DeepSeek недостаточно средств.',
      503,
    );
  }
  if (status === 429) {
    return new AppError(
      'AI_PROVIDER_RATE_LIMITED',
      'Сервис DeepSeek временно ограничил частоту запросов. Попробуйте через минуту.',
      429,
    );
  }
  if (status >= 500) {
    return new AppError(
      'AI_PROVIDER_UNAVAILABLE',
      'ИИ-подбор временно недоступен: сервис DeepSeek вернул ошибку. Попробуйте позже.',
      502,
    );
  }
  return new AppError(
    'AI_PROVIDER_REJECTED',
    'ИИ-подбор временно недоступен: сервис DeepSeek отклонил запрос. Попробуйте позже.',
    502,
  );
}

function safeTokenCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function extractUsage(value: unknown): DeepSeekUsage | null {
  if (!isRecord(value)) return null;
  const promptTokens = safeTokenCount(value['prompt_tokens']);
  const completionTokens = safeTokenCount(value['completion_tokens']);
  if (promptTokens === null && completionTokens === null) return null;
  return { promptTokens, completionTokens };
}

/**
 * reasoning-токены: `usage.completion_tokens_details.reasoning_tokens`.
 * Шлюз может дублировать их в `usage.opencode.tokens.reasoning` — берём второе значение,
 * только если первое не сообщено (не суммируем, чтобы не удвоить).
 */
function extractReasoningTokens(usage: Record<string, unknown>): number {
  const details = usage['completion_tokens_details'];
  if (isRecord(details)) {
    const direct = safeTokenCount(details['reasoning_tokens']);
    if (direct !== null) return direct;
  }
  const opencode = usage['opencode'];
  if (isRecord(opencode)) {
    const tokens = opencode['tokens'];
    if (isRecord(tokens)) {
      const legacy = safeTokenCount(tokens['reasoning']);
      if (legacy !== null) return legacy;
    }
  }
  return 0;
}

function extractAgentUsage(value: unknown): DeepSeekAgentUsage {
  if (!isRecord(value)) {
    return { promptTokens: null, completionTokens: null, reasoningTokens: 0 };
  }
  return {
    promptTokens: safeTokenCount(value['prompt_tokens']),
    completionTokens: safeTokenCount(value['completion_tokens']),
    reasoningTokens: extractReasoningTokens(value),
  };
}

function parseCompletionEnvelope(rawText: string): DeepSeekCompletion {
  let data: unknown;
  try {
    data = JSON.parse(rawText);
  } catch {
    throw aiInvalidResponseError();
  }

  if (!isRecord(data)) throw aiInvalidResponseError();
  const choices = data['choices'];
  if (!Array.isArray(choices) || choices.length === 0) throw aiInvalidResponseError();

  const first: unknown = choices[0];
  if (!isRecord(first)) throw aiInvalidResponseError();
  const message = first['message'];
  if (!isRecord(message)) throw aiInvalidResponseError();

  const content = message['content'];
  // content-массив (новый формат), пустая строка или иной тип — невалидный ответ.
  if (typeof content !== 'string' || content.trim().length === 0) throw aiInvalidResponseError();

  return { content, usage: extractUsage(data['usage']) };
}

const MAX_TOOL_CALL_ID_LENGTH = 256;
const MAX_TOOL_NAME_LENGTH = 120;

/**
 * Разбор конверта агентного шага.
 * Валидны: content string | null | отсутствует; tool_calls — массив корректных function-call'ов;
 * reasoning / reasoning_content — строки (или отсутствуют/null). finish_reason='length' → 502
 * AI_RESPONSE_TRUNCATED (обрыв по max_tokens — не успех даже при частичном content).
 */
function parseAgentCompletionEnvelope(rawText: string): DeepSeekAgentCompletion {
  let data: unknown;
  try {
    data = JSON.parse(rawText);
  } catch {
    throw aiInvalidResponseError();
  }

  if (!isRecord(data)) throw aiInvalidResponseError();
  const choices = data['choices'];
  if (!Array.isArray(choices) || choices.length === 0) throw aiInvalidResponseError();

  const first: unknown = choices[0];
  if (!isRecord(first)) throw aiInvalidResponseError();
  const message = first['message'];
  if (!isRecord(message)) throw aiInvalidResponseError();
  if (message['role'] !== undefined && message['role'] !== 'assistant') throw aiInvalidResponseError();

  const rawContent = message['content'];
  let content: string | null;
  if (rawContent === null || rawContent === undefined) content = null;
  else if (typeof rawContent === 'string') content = rawContent;
  else throw aiInvalidResponseError();

  const reasoning = typeof message['reasoning'] === 'string' ? message['reasoning'] : undefined;
  const reasoningContent =
    typeof message['reasoning_content'] === 'string' ? message['reasoning_content'] : undefined;

  const rawToolCalls = message['tool_calls'];
  const historyToolCalls: DeepSeekAssistantToolCall[] = [];
  const toolCalls: DeepSeekAgentToolCall[] = [];
  if (rawToolCalls !== undefined && rawToolCalls !== null) {
    if (!Array.isArray(rawToolCalls)) throw aiInvalidResponseError();
    for (const rawCall of rawToolCalls) {
      if (!isRecord(rawCall)) throw aiInvalidResponseError();
      const id = rawCall['id'];
      const fn = rawCall['function'];
      if (typeof id !== 'string' || id.trim().length === 0 || id.length > MAX_TOOL_CALL_ID_LENGTH) {
        throw aiInvalidResponseError();
      }
      if (!isRecord(fn)) throw aiInvalidResponseError();
      const name = fn['name'];
      const args = fn['arguments'];
      if (typeof name !== 'string' || name.trim().length === 0 || name.length > MAX_TOOL_NAME_LENGTH) {
        throw aiInvalidResponseError();
      }
      if (typeof args !== 'string') throw aiInvalidResponseError();
      const rawIndex = rawCall['index'];
      const index =
        typeof rawIndex === 'number' && Number.isSafeInteger(rawIndex) && rawIndex >= 0 ? rawIndex : undefined;
      historyToolCalls.push({
        id,
        type: 'function',
        function: { name, arguments: args },
        ...(index === undefined ? {} : { index }),
      });
      toolCalls.push({ id, name, arguments: args });
    }
  }

  const rawFinishReason = first['finish_reason'];
  const finishReason = typeof rawFinishReason === 'string' ? rawFinishReason : null;
  // Обрыв по лимиту токенов — всегда ошибка, даже если tool_calls/content частично пришли.
  if (finishReason === 'length') throw aiResponseTruncatedError();

  const assistantMessage: DeepSeekAssistantMessage = {
    role: 'assistant',
    content,
    ...(reasoning === undefined ? {} : { reasoning }),
    ...(reasoningContent === undefined ? {} : { reasoning_content: reasoningContent }),
    ...(historyToolCalls.length > 0 ? { tool_calls: historyToolCalls } : {}),
  };

  return {
    assistantMessage,
    content,
    toolCalls,
    finishReason,
    usage: extractAgentUsage(data['usage']),
  };
}

/**
 * Общий HTTP-вызов `POST {base}/chat/completions`: проверка доступности, таймаут на
 * fetch + чтение тела, redirect manual, лимит размера ответа, безопасные ошибки.
 * Возвращает сырой текст ответа (разбор — в конкретном клиенте).
 */
async function postChatCompletion(input: {
  readonly config: ResolvedAiSelectionConfig;
  readonly payload: Record<string, unknown>;
  readonly userId: string;
  readonly fetchImpl: DeepSeekFetch;
  readonly timeoutMs: number;
}): Promise<string> {
  const { config } = input;
  if (!config.available || config.apiKey === null || config.baseUrl === null) {
    throw aiNotConfiguredError();
  }
  if (!Number.isFinite(input.timeoutMs) || input.timeoutMs <= 0) {
    throw aiTimeoutError();
  }
  const timeoutMs = Math.max(1, Math.floor(input.timeoutMs));
  const url = `${config.baseUrl}/chat/completions`;

  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new DeepSeekTimeoutError()), timeoutMs);
  });

  let rawText: string;
  try {
    const response = await Promise.race([
      input.fetchImpl(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'User-Agent': AI_PROVIDER_USER_AGENT,
          // Тот же псевдоним (sha256 без PII), что и в теле `user`; стабилен для покупателя.
          'x-opencode-session': input.userId,
        },
        body: JSON.stringify(input.payload),
        signal: timeoutSignal,
        redirect: 'manual',
      }),
      timeoutPromise,
    ]);

    if (response.status !== 200) {
      // Тело ошибки может содержать чувствительные детали — не читаем и не логируем.
      try {
        await response.body?.cancel();
      } catch {
        // игнорируем: соединение всё равно закрывается
      }
      throw providerStatusError(response.status);
    }

    // Ответ провайдера — недоверенные данные: ограничиваем размер до чтения в память.
    const declaredLength =
      typeof response.headers?.get === 'function' ? response.headers.get('content-length') : null;
    if (declaredLength !== null) {
      const parsedLength = Number(declaredLength);
      if (Number.isFinite(parsedLength) && parsedLength > AI_MAX_PROVIDER_RESPONSE_BYTES) {
        try {
          await response.body?.cancel();
        } catch {
          // тело всё равно не нужно
        }
        throw aiInvalidResponseError();
      }
    }

    rawText = await Promise.race([response.text(), timeoutPromise]);
    if (Buffer.byteLength(rawText, 'utf8') > AI_MAX_PROVIDER_RESPONSE_BYTES) {
      throw aiInvalidResponseError();
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (error instanceof DeepSeekTimeoutError || isTimeoutLike(error) || timeoutSignal.aborted) {
      throw aiTimeoutError();
    }
    throw networkError();
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }

  return rawText;
}

export interface DeepSeekSelectionRequest {
  readonly config: ResolvedAiSelectionConfig;
  readonly messages: readonly DeepSeekMessage[];
  /** Псевдоним покупателя sha256('site-ai:'+customer.id).slice(0,32) — без PII. */
  readonly userId: string;
  readonly fetchImpl: DeepSeekFetch;
  /** Переопределение таймаута только для тестов/юнит-вызовов; по умолчанию config.timeoutMs. */
  readonly timeoutMs?: number;
}

/**
 * Прежний одноразовый POST в DeepSeek с JSON Output, thinking disabled и temperature 0.1.
 * Сохранён для обратной совместимости; агентный подбор использует requestDeepSeekAgentStep.
 */
export async function requestDeepSeekSelection(input: DeepSeekSelectionRequest): Promise<DeepSeekCompletion> {
  const { config } = input;
  if (!config.available || config.apiKey === null || config.baseUrl === null) {
    throw aiNotConfiguredError();
  }

  const payload = {
    model: config.model,
    messages: input.messages,
    response_format: { type: 'json_object' as const },
    thinking: { type: 'disabled' as const },
    temperature: 0.1,
    max_tokens: config.maxTokens,
    user: input.userId,
  };

  const rawText = await postChatCompletion({
    config,
    payload,
    userId: input.userId,
    fetchImpl: input.fetchImpl,
    timeoutMs: input.timeoutMs ?? config.timeoutMs,
  });
  return parseCompletionEnvelope(rawText);
}

export interface DeepSeekAgentStepRequest {
  readonly config: ResolvedAiSelectionConfig;
  readonly messages: readonly DeepSeekMessage[];
  /** Псевдоним покупателя/сотрудника (sha256, 32 hex) — без PII. */
  readonly userId: string;
  readonly fetchImpl: DeepSeekFetch;
  /**
   * Таймаут ЭТОГО обращения, мс. Оркестратор передаёт min(config.timeoutMs, остаток общего
   * дедлайна). Если не задан — config.timeoutMs.
   */
  readonly timeoutMs?: number;
  /**
   * Native tools промежуточного шага. Если массив пуст/не задан — tools и tool_choice
   * в тело не попадают (финальный вынужденный шаг или подбор без toolkit).
   */
  readonly tools?: readonly DeepSeekToolDefinition[];
  /** По умолчанию 'auto' (только если tools непусты). */
  readonly toolChoice?: 'auto' | 'none' | 'required';
  /** true → response_format:{type:'json_object'} (финальный шаг). */
  readonly jsonResponse?: boolean;
}

/**
 * Один шаг агентного цикла DeepSeek: thinking enabled, temperature 0.1, native tools.
 * - промежуточный шаг: tools + tool_choice:'auto' (без response_format);
 * - финальный шаг: tools omitted + response_format:{type:'json_object'}.
 * Возвращает assistantMessage для истории, content, плоские tool_calls, finishReason и usage.
 */
export async function requestDeepSeekAgentStep(
  input: DeepSeekAgentStepRequest,
): Promise<DeepSeekAgentCompletion> {
  const { config } = input;
  if (!config.available || config.apiKey === null || config.baseUrl === null) {
    throw aiNotConfiguredError();
  }

  const hasTools = Array.isArray(input.tools) && input.tools.length > 0;
  const payload: Record<string, unknown> = {
    model: config.model,
    messages: input.messages,
    ...(hasTools ? { tools: input.tools, tool_choice: input.toolChoice ?? 'auto' } : {}),
    ...(input.jsonResponse === true ? { response_format: { type: 'json_object' } } : {}),
    thinking: { type: 'enabled' },
    temperature: 0.1,
    max_tokens: config.maxTokens,
    user: input.userId,
  };

  const rawText = await postChatCompletion({
    config,
    payload,
    userId: input.userId,
    fetchImpl: input.fetchImpl,
    timeoutMs: input.timeoutMs ?? config.timeoutMs,
  });
  return parseAgentCompletionEnvelope(rawText);
}
