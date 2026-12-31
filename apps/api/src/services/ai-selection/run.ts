/**
 * Оркестратор ИИ-подбора: сообщения → агентный цикл DeepSeek (reasoning + 5 инструментов) →
 * разбор итогового JSON → проверка офферов у поставщиков → DTO ответа публичного API.
 *
 * DB/Fastify здесь нет: fetch, toolkit и загрузчик офферов инжектируются (тесты — фейки,
 * production — глобальный fetch, createAiToolkit и loadSiteOffers). Полный VIN, reasoning,
 * промпт и usage наружу из DTO не попадают; от агента наружу отдаётся только `research`.
 */
import type { Env } from '@autopartsdemo/config';
import { AppError, ValidationError } from '@autopartsdemo/core';

import { sha256Hex } from '../../lib/crypto.js';
import type { FapiSearchOutcome } from '../quotes.js';
import {
  executeToolWithDeadline,
  resolveAiSelectionDeadline,
  runAiSelectionAgent,
  type AiResearchSource,
  type AiResearchTrace,
} from './agent.js';
import { buildAnalogGroup, type AiAnalogGroup } from './analogs.js';
import {
  AI_ANALOGS_RESERVE_MS,
  AI_MODEL_LABEL,
  AI_NON_OEM_FILTERED_WARNING,
  resolveAiSelectionConfig,
  type AiInputType,
} from './config.js';
import { defaultDeepSeekFetch, type DeepSeekFetch, type DeepSeekUsage } from './deepseek.js';
import { aiNotConfiguredError } from './errors.js';
import type { AiConfidence, ParsedAiSelection } from './output.js';
import { buildSelectionMessages } from './prompt.js';
import {
  selectParts,
  type AiAnalogsLoader,
  type AiSelectionItem,
  type SiteOffersLoader,
} from './selection.js';
import type { AiToolkit, AiToolTraceEntry } from './toolkit.js';
import { maskVin, normalizeVin } from './vin.js';

export type { AiResearchSource, AiResearchTrace } from './agent.js';
export type {
  AiAnalog,
  AiAnalogGroup,
  AiAnalogRating,
  AiAnalogsStatus,
} from './analogs.js';

export interface AiSelectionVehicleDto {
  readonly vinMasked: string | null;
  readonly make: string | null;
  readonly model: string | null;
  readonly year: number | null;
  readonly engine: string | null;
  readonly bodyType: string | null;
  readonly confidence: AiConfidence;
  readonly notes: readonly string[];
}

/** Итоговый DTO успешного POST /api/site/v1/ai-selection. */
export interface AiSelectionResponse {
  readonly requestId: string;
  readonly model: string;
  readonly modelLabel: string;
  readonly inputType: AiInputType;
  readonly vehicle: AiSelectionVehicleDto;
  readonly query: string;
  readonly items: readonly AiSelectionItem[];
  /**
   * Аналоги FAPI для каждого валидного оригинального OEM-кандидата (включая тех,
   * у кого нет точных офферов поставщиков). Новый backend всегда возвращает массив.
   */
  readonly analogGroups: readonly AiAnalogGroup[];
  readonly warnings: readonly string[];
  readonly fetchedAt: string;
  /**
   * Безопасная сводка агентного подбора (reasoning включён, шаги/инструменты/источники/
   * reasoning-токены/кредиты FAPI). Reasoning-текст, промпт и аргументы сюда не входят.
   */
  readonly research: AiResearchTrace;
}

export type RunAiSelectionInput =
  | { readonly inputType: 'vin'; readonly vin: string; readonly query: string }
  | { readonly inputType: 'photo'; readonly photoJpegBase64: string; readonly query: string };

export interface RunAiSelectionDeps {
  readonly env: Env;
  readonly customerId: string;
  readonly loadOffers: SiteOffersLoader;
  readonly requestId: string;
  /** Транспорт DeepSeek; production — defaultDeepSeekFetch, тесты — фейк без сети. */
  readonly fetchImpl?: DeepSeekFetch;
  /** Toolkit из 5 инструментов; production routes всегда передают его. */
  readonly toolkit?: AiToolkit;
  /**
   * Загрузчик аналогов FAPI для оригинальных OEM-номеров (production — createAiAnalogsLoader,
   * тесты — фейк). Если не передан, analogGroups возвращается пустым без вызовов FAPI.
   */
  readonly analogsLoader?: AiAnalogsLoader;
  readonly now?: () => Date;
  /** Явный абсолютный дедлайн подбора (Date/epoch ms) для тестов; по умолчанию now + AI_PARTS_TOTAL_TIMEOUT_MS. */
  readonly deadline?: Date | number;
}

export interface RunAiSelectionResult {
  /** DTO для клиента (без usage и без полного VIN). */
  readonly response: AiSelectionResponse;
  /** Токены только для внутренних метрик/логов; в ответ клиенту не входит. */
  readonly usage: DeepSeekUsage | null;
}

function dedupeWarnings(warnings: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const warning of warnings) {
    if (seen.has(warning)) continue;
    seen.add(warning);
    result.push(warning);
  }
  return result;
}

/** Один вызов загрузчика аналогов с ограничением остатка общего дедлайна. */
async function loadAnalogsWithTimeout(
  loader: AiAnalogsLoader,
  input: { readonly brand: string; readonly article: string; readonly requestId: string },
  timeoutMs: number,
): Promise<FapiSearchOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('AI_ANALOGS_TIMEOUT')), Math.max(1, Math.floor(timeoutMs)));
  });
  try {
    return await Promise.race([loader(input), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

const VIN_LIKE_PATTERN = /(?<![A-Za-z0-9])[A-HJ-NPR-Z0-9]{17}(?![A-Za-z0-9])/gu;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

/**
 * Модель — недоверенный источник и может повторить полный VIN в свободном тексте
 * (notes, warnings, reason, поля vehicle). Маскируем известный VIN (в т.ч. с пробелами
 * и в нижнем регистре) и любые оставшиеся VIN-подобные токены.
 */
export function redactVinsInAiText(text: string, knownVin: string | null, maskedKnown: string | null): string {
  let result = text;
  if (knownVin !== null && maskedKnown !== null) {
    const flexible = [...knownVin].map(escapeRegExp).join('\\s*');
    result = result.replace(new RegExp(flexible, 'giu'), maskedKnown);
  }
  return result.replace(VIN_LIKE_PATTERN, (token) => maskVin(token) ?? '••••');
}

function redactParsedVins(
  parsed: ParsedAiSelection,
  knownVin: string | null,
  maskedKnown: string | null,
): ParsedAiSelection {
  const clean = (value: string | null): string | null =>
    value === null ? null : redactVinsInAiText(value, knownVin, maskedKnown);

  return {
    vehicle: {
      ...parsed.vehicle,
      make: clean(parsed.vehicle.make),
      model: clean(parsed.vehicle.model),
      engine: clean(parsed.vehicle.engine),
      bodyType: clean(parsed.vehicle.bodyType),
      notes: parsed.vehicle.notes.map((note) => redactVinsInAiText(note, knownVin, maskedKnown)),
    },
    items: parsed.items.map((item) => ({
      ...item,
      reason: redactVinsInAiText(item.reason, knownVin, maskedKnown),
    })),
    warnings: parsed.warnings.map((warning) => redactVinsInAiText(warning, knownVin, maskedKnown)),
  };
}

export async function runAiSelection(
  deps: RunAiSelectionDeps,
  input: RunAiSelectionInput,
): Promise<RunAiSelectionResult> {
  const config = resolveAiSelectionConfig(deps.env);
  if (!config.available) throw aiNotConfiguredError();

  const now = deps.now ?? (() => new Date());
  const totalDeadlineMs = resolveAiSelectionDeadline(now, deps.deadline, config.totalTimeoutMs);
  const analogsLoader = deps.analogsLoader;
  // Резервируем часть общего дедлайна под backend-проверку офферов и аналоги FAPI,
  // чтобы агент не израсходовал всё время до обогащения. Обычно это полные 20 с; на очень
  // маленьких бюджетах (тесты/явный deadline) резерв сжимается, оставляя агенту минимум 1 с.
  // Без analogsLoader — прежний дедлайн.
  const totalBudgetMs = totalDeadlineMs - now().getTime();
  const reserveMs = Math.min(AI_ANALOGS_RESERVE_MS, Math.max(0, totalBudgetMs - 1_000));
  const agentDeadlineMs = analogsLoader === undefined ? totalDeadlineMs : totalDeadlineMs - reserveMs;
  const toolkit = deps.toolkit;
  const userId = sha256Hex(`site-ai:${deps.customerId}`).slice(0, 32);

  let normalizedVin: string | null = null;
  let messages: ReturnType<typeof buildSelectionMessages>;
  let predecodedVin: { readonly trace: AiToolTraceEntry } | undefined;

  if (input.inputType === 'vin') {
    normalizedVin = normalizeVin(input.vin);
    if (normalizedVin === null) {
      throw new ValidationError('Укажите корректный VIN: 17 латинских символов без I, O и Q');
    }

    // Сервер сам гарантирует декодирование VIN до первого обращения к модели:
    // результат уходит в user-сообщение как <vin_decoder_result> и учитывается в research.
    let vinDecoderResult: unknown;
    if (toolkit !== undefined) {
      try {
        const execution = await executeToolWithDeadline(
          () => toolkit.execute('decode_vin', { vin: normalizedVin }, 0),
          agentDeadlineMs,
          now,
        );
        predecodedVin = { trace: execution.trace };
        vinDecoderResult = execution.result ?? null;
      } catch (error) {
        // Общий дедлайн (AppError AI_TIMEOUT) — фатален; ошибку инструмента превращаем
        // в безопасный результат без деталей исключения, чтобы подбор мог продолжиться.
        if (error instanceof AppError) throw error;
        predecodedVin = { trace: { name: 'decode_vin', ok: false, summary: 'Ошибка декодирования VIN' } };
        vinDecoderResult = {
          ok: false,
          code: 'VIN_DECODER_FAILED',
          message: 'Не удалось декодировать VIN. Предупреди покупателя и продолжай по доступным данным.',
        };
      }
    }

    messages = buildSelectionMessages({
      inputType: 'vin',
      vin: normalizedVin,
      query: input.query,
      ...(toolkit === undefined ? {} : { vinDecoderResult }),
    });
  } else {
    if (typeof input.photoJpegBase64 !== 'string' || input.photoJpegBase64.length === 0) {
      throw new AppError('AI_PHOTO_INVALID', 'Фото не передано. Прикрепите снимок СТС.', 400);
    }
    messages = buildSelectionMessages({
      inputType: 'photo',
      imageJpegBase64: input.photoJpegBase64,
      query: input.query,
    });
  }

  const agentResult = await runAiSelectionAgent({
    config,
    messages,
    ...(toolkit === undefined ? {} : { toolkit }),
    userId,
    fetchImpl: deps.fetchImpl ?? defaultDeepSeekFetch,
    now,
    deadlineMs: agentDeadlineMs,
    ...(predecodedVin === undefined ? {} : { predecodedVin }),
  });

  const parsedRaw = agentResult.parsed;
  // Какой VIN считать известным: проверенный вход для VIN-режима либо VIN, распознанный ИИ на фото.
  const knownVin = input.inputType === 'vin' ? normalizedVin : parsedRaw.vehicle.vin;
  const maskedKnown = knownVin === null ? null : maskVin(knownVin);
  const parsed = redactParsedVins(parsedRaw, knownVin, maskedKnown);

  // Только оригинальные OEM-номера: не-oem позиции модели отбрасываем с безопасным warning.
  const oemCandidates = parsed.items.filter((item) => item.kind === 'oem');
  const nonOemDropped = oemCandidates.length < parsed.items.length;
  const selection = await selectParts({ candidates: oemCandidates, loadOffers: deps.loadOffers });

  // Backend-обогащение: аналоги FAPI для КАЖДОГО валидного OEM-кандидата (даже без exact-офферов),
  // последовательно, с requestId `${requestId}:analogs:${i}` и в рамках остатка общего дедлайна.
  const analogGroups: AiAnalogGroup[] = [];
  let analogCredits = 0;
  let analogCallsAttempted = 0;
  if (analogsLoader !== undefined && oemCandidates.length > 0) {
    for (let index = 0; index < oemCandidates.length; index += 1) {
      const candidate = oemCandidates[index]!;
      const item = selection.items.find(
        (entry) => entry.brand === candidate.brand && entry.article === candidate.article,
      );
      const remainingMs = totalDeadlineMs - now().getTime();
      let outcome: FapiSearchOutcome | null = null;
      if (Number.isFinite(remainingMs) && remainingMs > 0) {
        analogCallsAttempted += 1;
        try {
          outcome = await loadAnalogsWithTimeout(
            analogsLoader,
            {
              brand: candidate.brand,
              article: candidate.article,
              requestId: `${deps.requestId}:analogs:${index}`,
            },
            remainingMs,
          );
        } catch {
          // Таймаут/исключение FAPI-загрузчика не роняет подбор: группа получит status=error.
          outcome = null;
        }
      }
      if (outcome !== null) {
        const credits = outcome.creditsDelta;
        if (typeof credits === 'number' && Number.isFinite(credits) && credits > 0) {
          analogCredits += credits;
        }
      }
      const effectiveOutcome: FapiSearchOutcome =
        outcome ?? { status: 'error', items: [], article: candidate.article };
      analogGroups.push(
        buildAnalogGroup({
          candidate,
          index,
          item: item === undefined ? null : { id: item.id, name: item.name },
          outcome: effectiveOutcome,
        }),
      );
    }
  }

  // Источники research — тоже недоверенный текст из веба. Заголовок маскируем от VIN-подобных
  // токенов; источник, в URL которого встречается VIN (известный или VIN-подобный), отбрасываем,
  // чтобы не отдавать клиенту ссылку с VIN и не ломать валидность http(s) URL маской.
  const researchSources: AiResearchSource[] = [];
  for (const source of agentResult.research.sources) {
    if (redactVinsInAiText(source.url, knownVin, maskedKnown) !== source.url) continue;
    researchSources.push({
      title: redactVinsInAiText(source.title, knownVin, maskedKnown),
      url: source.url,
    });
  }
  const toolsUsed = [...agentResult.research.toolsUsed];
  if (analogCallsAttempted > 0 && !toolsUsed.includes('fapi_get_crosses')) {
    toolsUsed.push('fapi_get_crosses');
  }
  const research: AiResearchTrace = {
    ...agentResult.research,
    sources: researchSources,
    toolsUsed,
    fapiCredits: agentResult.research.fapiCredits + analogCredits,
  };

  // VIN для маски: для VIN-входа — проверенный вход, для фото — только валидный VIN из ответа.
  const vinMasked = input.inputType === 'vin' ? maskedKnown : maskVin(parsed.vehicle.vin);
  const fetchedAt = now().toISOString();

  return {
    response: {
      requestId: deps.requestId,
      model: config.model,
      modelLabel: AI_MODEL_LABEL,
      inputType: input.inputType,
      vehicle: {
        vinMasked,
        make: parsed.vehicle.make,
        model: parsed.vehicle.model,
        year: parsed.vehicle.year,
        engine: parsed.vehicle.engine,
        bodyType: parsed.vehicle.bodyType,
        confidence: parsed.vehicle.confidence,
        notes: parsed.vehicle.notes,
      },
      query: input.query,
      items: selection.items,
      analogGroups,
      warnings: dedupeWarnings([
        ...parsed.warnings,
        ...(nonOemDropped ? [AI_NON_OEM_FILTERED_WARNING] : []),
        ...selection.warnings,
      ]),
      fetchedAt,
      research,
    },
    usage: agentResult.usage,
  };
}
