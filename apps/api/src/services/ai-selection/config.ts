/**
 * Конфигурация и публичные лимиты ИИ-подбора запчастей (DeepSeek).
 *
 * Ключ DeepSeek читается только из серверного env. Если ключ пуст, фича выключена
 * флагом AI_PARTS_ENABLED или base URL не является https-адресом без userinfo —
 * подбор честно недоступен (`available=false`), сетевых вызовов не происходит.
 */
import type { Env } from '@autopartsdemo/config';

export const AI_MODEL_LABEL = 'DeepSeek Flash 4.1';

/** Единственный текст ошибки «сервис не настроен» — одинаков для status/POST. */
export const AI_UNAVAILABLE_MESSAGE = 'ИИ-подбор временно недоступен: сервис DeepSeek не настроен.';

/** Жёсткий лимит decoded-фото из ТЗ: 8 МиБ. */
export const AI_PHOTO_MAX_BYTES = 8 * 1024 * 1024; // 8 388 608
/** Максимальная длина base64-строки для 8 МиБ (ceil(8388608/3)*4 = 11 184 812). */
export const AI_PHOTO_MAX_BASE64_LENGTH = Math.ceil(AI_PHOTO_MAX_BYTES / 3) * 4;

export const AI_PHOTO_MEDIA_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type AiPhotoMediaType = (typeof AI_PHOTO_MEDIA_TYPES)[number];

export const AI_INPUT_MODES = ['vin', 'photo'] as const;
export type AiInputType = (typeof AI_INPUT_MODES)[number];

export const AI_QUERY_MIN_LENGTH = 2;
export const AI_QUERY_MAX_LENGTH = 300;

/** Максимум вариантов от ИИ и максимум позиций в ответе. */
export const AI_MAX_CANDIDATES = 5;
/** Разумный предел входного изображения, чтобы sharp не съел память. */
export const AI_PHOTO_MAX_INPUT_PIXELS = 50_000_000;
/** Итоговый JPEG: не больше 1800px по длинной стороне. */
export const AI_PHOTO_MAX_DIMENSION = 1_800;
export const AI_PHOTO_JPEG_QUALITY = 82;

export const AI_MAX_BRAND_LENGTH = 120;
export const AI_MAX_ARTICLE_LENGTH = 120;
export const AI_MAX_REASON_LENGTH = 300;
export const AI_MAX_TEXT_LENGTH = 300;
export const AI_MAX_WARNINGS = 10;
export const AI_MAX_NOTES = 5;
/** Максимум источников (web_search/web_fetch) в публичном DTO `research.sources`. */
export const AI_MAX_RESEARCH_SOURCES = 8;
export const AI_RESEARCH_TITLE_MAX_LENGTH = 200;
export const AI_RESEARCH_URL_MAX_LENGTH = 2048;
/** Максимум аналогов FAPI в одной группе `analogGroups[].analogs` (analogsTotal — до обрезки). */
export const AI_MAX_ANALOGS_PER_ORIGINAL = 20;
/**
 * Резерв общего дедлайна на backend-обогащение (проверка офферов + последовательные
 * запросы аналогов FAPI), когда передан `analogsLoader`. Агент получает дедлайн минус резерв.
 */
export const AI_ANALOGS_RESERVE_MS = 20_000;
/** Верхний предел размера JSON-конверта ответа DeepSeek (защита от переполнения памяти). */
export const AI_MAX_PROVIDER_RESPONSE_BYTES = 512 * 1024;
export const AI_VEHICLE_MAKE_MAX_LENGTH = 80;
export const AI_VEHICLE_MODEL_MAX_LENGTH = 120;
export const AI_VEHICLE_ENGINE_MAX_LENGTH = 200;
export const AI_VEHICLE_BODY_TYPE_MAX_LENGTH = 80;

export const AI_NO_OFFERS_WARNING =
  'Поставщики не подтвердили наличие предложенных ИИ вариантов. Уточните запрос или попробуйте позже.';
export const AI_PARTIAL_OFFERS_WARNING = 'Часть вариантов не удалось проверить у поставщиков.';
export const AI_NO_CANDIDATES_WARNING =
  'ИИ не предложил конкретных вариантов по этому запросу. Уточните запрос или попробуйте позже.';
export const AI_NON_OEM_FILTERED_WARNING =
  'ИИ предложил неоригинальные позиции — они исключены; показаны только оригинальные номера.';
export const AI_ANALOGS_BLOCKED_WARNING = 'FAPI не настроен: аналоги не получены.';
export const AI_ANALOGS_ERROR_WARNING = 'Не удалось получить аналоги FAPI. Попробуйте позже.';

export interface ResolvedAiSelectionConfig {
  readonly available: boolean;
  readonly model: string;
  /** Таймаут одного обращения к DeepSeek, мс. */
  readonly timeoutMs: number;
  /** Общий дедлайн всего агентного подбора (все шаги + инструменты), мс. */
  readonly totalTimeoutMs: number;
  readonly maxTokens: number;
  /** Максимум обращений к модели, включая финальный вынужденный шаг. */
  readonly maxSteps: number;
  /** Максимум реально исполняемых вызовов инструментов. */
  readonly maxToolCalls: number;
  /** Нормализованный https-base URL без хвостового слэша; null — невалиден/не https. */
  readonly baseUrl: string | null;
  /** Секрет; используется только в заголовке Authorization, никогда не логируется. */
  readonly apiKey: string | null;
}

/**
 * Проверяет base URL DeepSeek: только https, без userinfo, query и hash.
 * Возвращает нормализованный адрес без хвостовых слэшей либо null.
 */
export function normalizeDeepSeekBaseUrl(value: string): string | null {
  const raw = value.trim();
  if (raw.length === 0 || raw.length > 2048) return null;
  if (/[\u0000-\u0020\u007f]/u.test(raw)) return null;

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }

  if (url.protocol !== 'https:') return null;
  if (url.username.length > 0 || url.password.length > 0) return null;
  if (url.search.length > 0 || url.hash.length > 0) return null;

  const pathname = url.pathname.replace(/\/+$/u, '');
  return `${url.origin}${pathname}`;
}

/**
 * Единственное место, где решается доступность ИИ-подбора.
 * Никаких сетевых вызовов; ключ наружу (status/логи) не отдаётся.
 */
export function resolveAiSelectionConfig(env: Env): ResolvedAiSelectionConfig {
  const rawKey = typeof env.DEEPSEEK_API_KEY === 'string' ? env.DEEPSEEK_API_KEY.trim() : '';
  const apiKey = rawKey.length > 0 ? rawKey : null;
  const baseUrl = normalizeDeepSeekBaseUrl(env.DEEPSEEK_BASE_URL);

  return {
    available: env.AI_PARTS_ENABLED === true && apiKey !== null && baseUrl !== null,
    model: env.DEEPSEEK_MODEL,
    timeoutMs: env.AI_PARTS_TIMEOUT_MS,
    totalTimeoutMs: env.AI_PARTS_TOTAL_TIMEOUT_MS,
    maxTokens: env.AI_PARTS_MAX_TOKENS,
    maxSteps: env.AI_PARTS_MAX_STEPS,
    maxToolCalls: env.AI_PARTS_MAX_TOOL_CALLS,
    baseUrl,
    apiKey,
  };
}
