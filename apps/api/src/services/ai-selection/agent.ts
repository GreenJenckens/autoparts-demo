/**
 * Агентный цикл ИИ-подбора: reasoning + native function calling DeepSeek.
 *
 * Один подбор = до `maxSteps` обращений к модели (последний шаг — вынужденно финальный:
 * tools omitted, response_format json_object), внутри — до `maxToolCalls` реально
 * исполняемых вызовов инструментов из `toolkit.ts`, общий дедлайн `totalTimeoutMs`.
 *
 * - На промежуточных шагах модель получает native tools и сама решает, что вызвать;
 * - полное assistant-сообщение (content, reasoning, reasoning_content, tool_calls)
 *   добавляется в историю как есть, затем — сообщения role=tool с результатом JSON;
 * - ошибки/невалидные аргументы/лимит вызовов не роняют цикл: модель получает
 *   синтетический результат с ok:false и продолжает;
 * - если модель не вызвала инструментов и вернула валидный JSON — это финальный ответ
 *   (принимается досрочно);
 * - reasoning в логи/ответ не попадает: наружу отдаётся только агрегированный `research`.
 *
 * Здесь нет БД/Fastify/сети: fetch и toolkit инжектируются.
 */
import { AppError } from '@autopartsdemo/core';

import {
  AI_MAX_RESEARCH_SOURCES,
  AI_RESEARCH_TITLE_MAX_LENGTH,
  AI_RESEARCH_URL_MAX_LENGTH,
  type ResolvedAiSelectionConfig,
} from './config.js';
import {
  requestDeepSeekAgentStep,
  type DeepSeekAgentUsage,
  type DeepSeekFetch,
  type DeepSeekToolDefinition,
  type DeepSeekUsage,
} from './deepseek.js';
import {
  aiInvalidResponseError,
  aiResponseTruncatedError,
  aiTimeoutError,
} from './errors.js';
import { parseAiSelectionOutput, type ParsedAiSelection } from './output.js';
import type { DeepSeekMessage } from './prompt.js';
import type { AiToolkit, AiToolTraceEntry } from './toolkit.js';

/** Публичный источник из web_search/web_fetch (валидированные http(s) URL и title). */
export interface AiResearchSource {
  readonly title: string;
  readonly url: string;
}

/** Безопасная сводка «как шёл подбор» для DTO ответа (без reasoning, промпта и аргументов). */
export interface AiResearchTrace {
  readonly reasoningEnabled: true;
  /** Число фактических обращений к модели (включая финальное). */
  readonly steps: number;
  /** Число реально исполненных tool calls (не считая синтетических limit/arguments-error). */
  readonly toolCalls: number;
  /** Уникальные имена реально вызванных инструментов в порядке первого вызова. */
  readonly toolsUsed: readonly string[];
  /** До 8 http(s)-источников из web_search/web_fetch. */
  readonly sources: readonly AiResearchSource[];
  /** Сумма reasoning-токенов по всем обращениям к модели. */
  readonly reasoningTokens: number;
  /** Сумма creditsSpent FAPI-инструмента (0 при кэше/ошибке до списания). */
  readonly fapiCredits: number;
}

export interface AiAgentPredecodedVin {
  /** Трейс уже выполненного сервером предварительного decode_vin (для учёта research). */
  readonly trace: AiToolTraceEntry;
}

export interface RunAiSelectionAgentInput {
  readonly config: ResolvedAiSelectionConfig;
  /** Начальная история: system + user (для VIN уже с <vin_decoder_result>). */
  readonly messages: readonly DeepSeekMessage[];
  readonly toolkit?: AiToolkit;
  readonly userId: string;
  readonly fetchImpl: DeepSeekFetch;
  readonly now: () => Date;
  /** Абсолютный дедлайн всего подбора, epoch ms. */
  readonly deadlineMs: number;
  /** Предварительный decode_vin уже вызван сервером (VIN-режим + toolkit). */
  readonly predecodedVin?: AiAgentPredecodedVin;
}

export interface AiSelectionAgentResult {
  readonly parsed: ParsedAiSelection;
  /** Суммарный usage по всем шагам; null — провайдер не прислал ни одного счётчика. */
  readonly usage: DeepSeekUsage | null;
  readonly research: AiResearchTrace;
}

const TOOL_CALL_LIMIT_RESULT = {
  ok: false,
  code: 'TOOL_CALL_LIMIT',
  message: 'Лимит вызовов инструментов исчерпан, сформируй итоговый ответ по имеющимся данным.',
} as const;

const INVALID_TOOL_ARGUMENTS_RESULT = {
  ok: false,
  code: 'INVALID_TOOL_ARGUMENTS',
  message: 'Некорректные аргументы инструмента: ожидался JSON-объект. Сформируй итоговый ответ по имеющимся данным.',
} as const;

const TOOL_EXECUTION_FAILED_RESULT = {
  ok: false,
  code: 'TOOL_EXECUTION_FAILED',
  message: 'Инструмент завершился с ошибкой. Сформируй итоговый ответ по имеющимся данным.',
} as const;

/**
 * Инструменты, которые агент передаёт модели. Модель ищет ТОЛЬКО оригинальные OEM-номера;
 * `fapi_get_crosses` остаётся в toolkit для внутреннего использования/тестов, но модели не
 * предлагается — аналоги FAPI подбирает backend после финала.
 */
const MODEL_TOOL_NAMES: ReadonlySet<string> = new Set([
  'decode_vin',
  'web_search',
  'web_fetch',
  'check_offers',
]);

const TOOL_NOT_AVAILABLE_RESULT = {
  ok: false,
  code: 'TOOL_NOT_AVAILABLE',
  message:
    'Инструмент недоступен модели. Аналоги оригиналов сервер подбирает сам через FAPI; используй только decode_vin, web_search, web_fetch и check_offers.',
} as const;

/** Сколько дополнительных repair-попыток даём после невалидного принудительно финального ответа. */
const MAX_FINAL_REPAIR_ATTEMPTS = 1;

/** Напоминание перед принудительно финальным шагом (tools уже не передаются). */
const AI_FINAL_STEP_REMINDER =
  'Лимит шагов/инструментов исчерпан. Не вызывай инструменты. Верни ТОЛЬКО один полный JSON-объект по схеме: vehicle{...}, items[...], warnings[...]. Не возвращай отдельный объект товара/аргументы инструмента; если данных мало — items:[].';

/** Сообщение repair-попытки: assistant с неудачным content уже лежит в истории. */
const AI_FINAL_REPAIR_PROMPT =
  'Предыдущий ответ не соответствует требуемой схеме. Верни только полный JSON-объект по схеме из системного сообщения: vehicle{...}, items[...], warnings[...]. Не вызывай инструменты и не возвращай отдельный объект товара/аргументы инструмента; если данных мало — items:[].';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Абсолютный дедлайн подбора: явный (Date/epoch ms) либо now + totalTimeoutMs. */
export function resolveAiSelectionDeadline(
  now: () => Date,
  explicit: Date | number | undefined,
  totalTimeoutMs: number,
): number {
  if (explicit instanceof Date) {
    const time = explicit.getTime();
    if (Number.isFinite(time)) return time;
  }
  if (typeof explicit === 'number' && Number.isFinite(explicit)) return explicit;
  return now().getTime() + totalTimeoutMs;
}

/**
 * Исполнение инструмента с ограничением по общему дедлайну: зависший toolkit.execute
 * не должен держать HTTP-запрос дольше totalTimeoutMs. По истечении — AI_TIMEOUT 504.
 */
export async function executeToolWithDeadline<T>(
  run: () => Promise<T>,
  deadlineMs: number,
  now: () => Date,
): Promise<T> {
  const remaining = deadlineMs - now().getTime();
  if (!Number.isFinite(remaining) || remaining <= 0) throw aiTimeoutError();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(aiTimeoutError()), Math.max(1, Math.floor(remaining)));
  });
  try {
    return await Promise.race([run(), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function parseToolArguments(raw: string): Record<string, unknown> | null {
  if (typeof raw !== 'string') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  return parsed as Record<string, unknown>;
}

/**
 * Разбор финального JSON. null возвращается только при AI_INVALID_RESPONSE (невалидный JSON/схема) —
 * это повод для одной repair-попытки; прочие ошибки пробрасываются как есть.
 */
function tryParseFinalOutput(content: string): ParsedAiSelection | null {
  try {
    return parseAiSelectionOutput(content);
  } catch (error) {
    if (error instanceof AppError && error.code === 'AI_INVALID_RESPONSE') return null;
    throw error;
  }
}

/** JSON-строка результата инструмента; circular/BigInt не должны ронять цикл. */
function serializeToolResult(value: unknown): string {
  try {
    const json = JSON.stringify(value);
    return typeof json === 'string' ? json : 'null';
  } catch {
    return JSON.stringify(TOOL_EXECUTION_FAILED_RESULT);
  }
}

function normalizeSourceUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > AI_RESEARCH_URL_MAX_LENGTH) return null;
  if (/[\u0000-\u0020\u007f]/u.test(trimmed)) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username.length > 0 || url.password.length > 0) return null;
  return trimmed;
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return 'Источник';
  }
}

function cleanSourceTitle(value: unknown, url: string): string {
  let title = typeof value === 'string' ? value : '';
  title = title
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  if (title.length === 0) title = hostnameOf(url);
  return title.slice(0, AI_RESEARCH_TITLE_MAX_LENGTH);
}

interface AgentAccounting {
  executedCalls: number;
  steps: number;
  readonly toolsUsed: Set<string>;
  readonly sources: AiResearchSource[];
  readonly sourceUrls: Set<string>;
  fapiCredits: number;
  promptTokens: number | null;
  completionTokens: number | null;
  reasoningTokens: number;
  sawUsage: boolean;
}

function createAccounting(predecodedVin?: AiAgentPredecodedVin): AgentAccounting {
  const accounting: AgentAccounting = {
    executedCalls: 0,
    steps: 0,
    toolsUsed: new Set<string>(),
    sources: [],
    sourceUrls: new Set<string>(),
    fapiCredits: 0,
    promptTokens: null,
    completionTokens: null,
    reasoningTokens: 0,
    sawUsage: false,
  };
  if (predecodedVin !== undefined) {
    // Сервер сам вызвал decode_vin до первого обращения к модели: это исполненный tool call.
    accounting.executedCalls = 1;
    accounting.toolsUsed.add('decode_vin');
  }
  return accounting;
}

function addSource(accounting: AgentAccounting, titleValue: unknown, urlValue: unknown): void {
  if (accounting.sources.length >= AI_MAX_RESEARCH_SOURCES) return;
  const url = normalizeSourceUrl(urlValue);
  if (url === null) return;
  if (accounting.sourceUrls.has(url)) return;
  accounting.sourceUrls.add(url);
  accounting.sources.push({ title: cleanSourceTitle(titleValue, url), url });
}

/** web_search: обходим result (results/items/вложенные структуры) в поисках {url,title}. */
function collectWebSearchSources(accounting: AgentAccounting, result: unknown, trace: AiToolTraceEntry): void {
  const visited = new Set<object>();
  let inspected = 0;

  const visit = (value: unknown, depth: number): void => {
    if (accounting.sources.length >= AI_MAX_RESEARCH_SOURCES) return;
    if (inspected >= 200 || depth > 5) return;
    if (value === null || typeof value !== 'object') return;
    if (visited.has(value)) return;
    visited.add(value);
    inspected += 1;

    if (Array.isArray(value)) {
      for (const entry of value) visit(entry, depth + 1);
      return;
    }

    const record = value as Record<string, unknown>;
    let urlValue: unknown;
    try {
      urlValue = record['url'] ?? record['link'] ?? record['href'];
    } catch {
      return;
    }
    if (typeof urlValue === 'string') {
      let titleValue: unknown;
      try {
        titleValue = record['title'] ?? record['name'] ?? trace.title;
      } catch {
        titleValue = trace.title;
      }
      addSource(accounting, titleValue, urlValue);
    }

    let keys: string[];
    try {
      keys = Object.keys(record);
    } catch {
      return;
    }
    for (const key of keys) {
      let child: unknown;
      try {
        child = record[key];
      } catch {
        continue;
      }
      visit(child, depth + 1);
    }
  };

  visit(result, 0);
}

/** web_fetch: сам прочитанный документ (финальный URL + title). */
function collectWebFetchSource(accounting: AgentAccounting, result: unknown, trace: AiToolTraceEntry): void {
  if (!isRecord(result)) {
    addSource(accounting, trace.title, trace.url);
    return;
  }
  let finalUrl: unknown;
  let url: unknown;
  let title: unknown;
  try {
    finalUrl = result['finalUrl'];
    url = result['url'];
    title = result['title'];
  } catch {
    // недоверенный объект: fallback на trace
  }
  const chosenUrl = normalizeSourceUrl(finalUrl) ?? normalizeSourceUrl(url) ?? normalizeSourceUrl(trace.url);
  if (chosenUrl === null) return;
  const chosenTitle = typeof title === 'string' && title.trim().length > 0 ? title : trace.title;
  addSource(accounting, chosenTitle, chosenUrl);
}

function numericCredits(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/** Учёт trace/result исполненного инструмента: toolsUsed, sources, fapiCredits. */
function recordToolOutcome(
  accounting: AgentAccounting,
  toolName: string,
  trace: AiToolTraceEntry,
  result: unknown,
): void {
  accounting.toolsUsed.add(toolName);

  if (toolName === 'fapi_get_crosses') {
    const fromTrace = numericCredits(trace.creditsSpent);
    const fromResult = isRecord(result) ? numericCredits(result['creditsSpent']) : null;
    const credits = fromTrace ?? fromResult;
    if (credits !== null) accounting.fapiCredits += credits;
  }

  if (trace.ok !== true) return;
  if (toolName === 'web_search') {
    collectWebSearchSources(accounting, result, trace);
  } else if (toolName === 'web_fetch') {
    collectWebFetchSource(accounting, result, trace);
  }
}

function accumulateUsage(accounting: AgentAccounting, usage: DeepSeekAgentUsage): void {
  if (usage.promptTokens !== null) {
    accounting.promptTokens = (accounting.promptTokens ?? 0) + usage.promptTokens;
    accounting.sawUsage = true;
  }
  if (usage.completionTokens !== null) {
    accounting.completionTokens = (accounting.completionTokens ?? 0) + usage.completionTokens;
    accounting.sawUsage = true;
  }
  if (usage.reasoningTokens > 0) {
    accounting.reasoningTokens += usage.reasoningTokens;
    accounting.sawUsage = true;
  }
}

function finalizeUsage(accounting: AgentAccounting): DeepSeekUsage | null {
  if (!accounting.sawUsage) return null;
  return {
    promptTokens: accounting.promptTokens,
    completionTokens: accounting.completionTokens,
    reasoningTokens: accounting.reasoningTokens,
  };
}

function buildResearch(accounting: AgentAccounting): AiResearchTrace {
  return {
    reasoningEnabled: true,
    steps: accounting.steps,
    toolCalls: accounting.executedCalls,
    toolsUsed: [...accounting.toolsUsed],
    sources: accounting.sources.map((source) => ({ title: source.title, url: source.url })),
    reasoningTokens: accounting.reasoningTokens,
    fapiCredits: accounting.fapiCredits,
  };
}

/**
 * Запускает агентный цикл и возвращает разобранный итоговый JSON, суммарный usage и research.
 * Может бросить только безопасные AppError (AI_TIMEOUT/AI_RESPONSE_TRUNCATED/AI_INVALID_RESPONSE/
 * ошибки провайдера из deepseek.ts); внутренние детали инструментов/провайдера не всплывают.
 */
export async function runAiSelectionAgent(input: RunAiSelectionAgentInput): Promise<AiSelectionAgentResult> {
  const { config, toolkit, now, deadlineMs } = input;
  const maxSteps = Math.max(1, Math.floor(config.maxSteps));
  const maxToolCalls = Math.max(0, Math.floor(config.maxToolCalls));

  const messages: DeepSeekMessage[] = [...input.messages];
  const accounting = createAccounting(input.predecodedVin);

  // Копируем только согласованные поля definition — без случайных лишних данных toolkit.
  // Модели передаём только 4 инструмента для поиска оригинала: fapi_get_crosses скрыт
  // (аналоги FAPI получает backend после финального ответа).
  const toolDefinitions: readonly DeepSeekToolDefinition[] | undefined = toolkit?.definitions
    .filter((definition) => MODEL_TOOL_NAMES.has(definition.function.name))
    .map((definition) => ({
      type: 'function' as const,
      function: {
        name: definition.function.name,
        description: definition.function.description,
        parameters: definition.function.parameters,
      },
    }));
  const hasTools = toolDefinitions !== undefined && toolDefinitions.length > 0;

  let parsed: ParsedAiSelection | null = null;
  let finalReminderAdded = false;

  for (let step = 0; step < maxSteps; step += 1) {
    const finalForced = step === maxSteps - 1;
    const remainingMs = deadlineMs - now().getTime();
    if (!Number.isFinite(remainingMs) || remainingMs <= 0) throw aiTimeoutError();
    const timeoutMs = Math.max(1, Math.floor(Math.min(config.timeoutMs, remainingMs)));

    if (finalForced && !finalReminderAdded) {
      finalReminderAdded = true;
      // Явное напоминание о формате перед шагом без tools; не дублируем, если оно уже последнее.
      const last = messages[messages.length - 1];
      if (!(last !== undefined && last.role === 'user' && last.content === AI_FINAL_STEP_REMINDER)) {
        messages.push({ role: 'user', content: AI_FINAL_STEP_REMINDER });
      }
    }

    const completion = await requestDeepSeekAgentStep({
      config,
      messages,
      userId: input.userId,
      fetchImpl: input.fetchImpl,
      timeoutMs,
      ...(finalForced || !hasTools ? {} : { tools: toolDefinitions, toolChoice: 'auto' as const }),
      ...(finalForced ? { jsonResponse: true } : {}),
    });

    accounting.steps += 1;
    accumulateUsage(accounting, completion.usage);
    // Полное assistant-сообщение (content, reasoning, reasoning_content, tool_calls) — в историю.
    messages.push(completion.assistantMessage);

    if (completion.finishReason === 'length') throw aiResponseTruncatedError();

    if (finalForced) {
      // Финальный шаг: tools не передавались; берём content и валидируем как итоговый JSON.
      if (completion.content === null || completion.content.trim().length === 0) {
        throw aiInvalidResponseError();
      }
      const firstAttempt = tryParseFinalOutput(completion.content);
      if (firstAttempt !== null) {
        parsed = firstAttempt;
        break;
      }

      // Невалидный JSON/схема на принудительно финальном шаге: одна ограниченная repair-попытка
      // в рамках общего дедлайна. Assistant с неудачным content уже добавлен в историю выше;
      // добавляем явное user-сообщение и снова просим модель без tools + json_object.
      let repaired: ParsedAiSelection | null = null;
      for (let attempt = 0; attempt < MAX_FINAL_REPAIR_ATTEMPTS; attempt += 1) {
        const repairRemainingMs = deadlineMs - now().getTime();
        if (!Number.isFinite(repairRemainingMs) || repairRemainingMs <= 0) throw aiTimeoutError();
        const repairTimeoutMs = Math.max(1, Math.floor(Math.min(config.timeoutMs, repairRemainingMs)));

        messages.push({ role: 'user', content: AI_FINAL_REPAIR_PROMPT });
        const repairCompletion = await requestDeepSeekAgentStep({
          config,
          messages,
          userId: input.userId,
          fetchImpl: input.fetchImpl,
          timeoutMs: repairTimeoutMs,
          // tools отсутствуют; финальный формат — json_object + thinking enabled.
          jsonResponse: true,
        });
        accounting.steps += 1;
        accumulateUsage(accounting, repairCompletion.usage);
        messages.push(repairCompletion.assistantMessage);

        if (repairCompletion.finishReason === 'length') throw aiResponseTruncatedError();
        if (repairCompletion.content === null || repairCompletion.content.trim().length === 0) break;
        const repairParsed = tryParseFinalOutput(repairCompletion.content);
        if (repairParsed === null) break;
        repaired = repairParsed;
        break;
      }
      if (repaired === null) throw aiInvalidResponseError();
      parsed = repaired;
      break;
    }

    if (completion.toolCalls.length === 0) {
      // Модель решила не вызывать инструменты и сразу вернула итог — принимаем досрочно.
      if (completion.content === null || completion.content.trim().length === 0) {
        throw aiInvalidResponseError();
      }
      parsed = parseAiSelectionOutput(completion.content);
      break;
    }

    if (toolkit === undefined) {
      // Инструменты не были подключены, но модель вернула tool_calls — исполнять нечем.
      throw aiInvalidResponseError();
    }

    for (const call of completion.toolCalls) {
      if (call.name === 'fapi_get_crosses') {
        // Скрытый инструмент: не исполняем, кредиты не тратим, бюджет tool calls не расходуем.
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          name: call.name,
          content: JSON.stringify(TOOL_NOT_AVAILABLE_RESULT),
        });
        continue;
      }

      if (accounting.executedCalls >= maxToolCalls) {
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          name: call.name,
          content: JSON.stringify(TOOL_CALL_LIMIT_RESULT),
        });
        continue;
      }

      const args = parseToolArguments(call.arguments);
      if (args === null) {
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          name: call.name,
          content: JSON.stringify(INVALID_TOOL_ARGUMENTS_RESULT),
        });
        continue;
      }

      const callIndex = accounting.executedCalls;
      accounting.executedCalls += 1;
      accounting.toolsUsed.add(call.name);

      let trace: AiToolTraceEntry;
      let result: unknown;
      let executionOk = true;
      try {
        const execution = await executeToolWithDeadline(
          () => toolkit.execute(call.name, args, callIndex),
          deadlineMs,
          now,
        );
        trace = execution.trace;
        result = execution.result;
      } catch (error) {
        // Наш общий дедлайн (AppError) — фатален для всего запроса; прочие исключения toolkit
        // превращаем в синтетический ok:false, чтобы модель могла завершить подбор.
        if (error instanceof AppError) throw error;
        executionOk = false;
        trace = { name: call.name, ok: false, summary: 'Инструмент завершился с ошибкой' };
        result = TOOL_EXECUTION_FAILED_RESULT;
      }
      recordToolOutcome(accounting, call.name, trace, result);
      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        name: call.name,
        content: executionOk ? serializeToolResult(result) : JSON.stringify(TOOL_EXECUTION_FAILED_RESULT),
      });
    }
  }

  if (parsed === null) {
    // Цикл не может завершиться без разобранного финала: последний шаг всегда finalForced.
    throw aiInvalidResponseError();
  }

  return {
    parsed,
    usage: finalizeUsage(accounting),
    research: buildResearch(accounting),
  };
}
