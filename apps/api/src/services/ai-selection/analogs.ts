/**
 * Backend-обогащение ИИ-подбора: аналоги ОРИГИНАЛЬНОГО OEM-номера из FAPI
 * (как в проценке — loadFapiForSearch с inferred=true по умолчанию).
 *
 * Модель отдаёт только оригинальные номера; после проверки офферов для каждого
 * OEM-кандидата (даже если у поставщиков нет точного оригинала) мы получаем
 * аналоги FAPI и складываем их в `analogGroups`. Группы — публичные DTO без
 * закупочных цен/кредитов/сырых ошибок провайдера.
 */
import type { AnalogsItemDto, FapiSearchOutcome } from '../quotes.js';
import {
  AI_ANALOGS_BLOCKED_WARNING,
  AI_ANALOGS_ERROR_WARNING,
  AI_MAX_ANALOGS_PER_ORIGINAL,
} from './config.js';
import { cleanAiText, type AiConfidence, type ParsedAiItem } from './output.js';

export type AiAnalogsStatus = 'ready' | 'blocked_external' | 'error';

export interface AiAnalogRating {
  readonly positive: number;
  readonly negative: number;
  readonly manufacturerConfirmed: boolean;
  readonly level: 'manufacturer' | 'suitable' | 'consultation';
}

export interface AiAnalog {
  readonly brand: string;
  readonly article: string;
  readonly articleOriginal?: string;
  readonly name: string;
  readonly rating: AiAnalogRating | null;
  readonly isOriginal?: false;
}

export interface AiAnalogGroup {
  /** 'analog-1', 'analog-2', … по порядку OEM-кандидатов. */
  readonly id: string;
  /** Ссылка на items[].id, если оригинал подтверждён exact-офферами; иначе null. */
  readonly itemId: string | null;
  readonly brand: string;
  readonly article: string;
  /** Название оригинала из sourceItems FAPI или из лучшего оффера; иначе null. */
  readonly name: string | null;
  readonly reason: string;
  readonly confidence: AiConfidence;
  readonly analogsStatus: AiAnalogsStatus;
  /** Только аналоги, без самого оригинала; отсортированы и обрезаны до лимита. */
  readonly analogs: readonly AiAnalog[];
  /** Всего аналогов до обрезки (после фильтра/дедупликации). */
  readonly analogsTotal: number;
  readonly analogsTruncated: boolean;
  readonly warning?: string;
}

/** Токен для сопоставления/дедупликации аналогов (как normalizedToken в toolkit.ts). */
function normalizedAnalogToken(value: string): string {
  return value.normalize('NFC').toUpperCase().replace(/[^\p{L}\p{N}]/gu, '');
}

const LEVEL_RANK: Readonly<Record<AiAnalogRating['level'], number>> = {
  manufacturer: 0,
  suitable: 1,
  consultation: 2,
};

function safeCount(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function toRating(value: unknown): AiAnalogRating | null {
  if (typeof value !== 'object' || value === null) return null;
  const rating = value as Record<string, unknown>;
  const rawLevel = rating['level'];
  const level: AiAnalogRating['level'] =
    rawLevel === 'manufacturer' || rawLevel === 'suitable' || rawLevel === 'consultation'
      ? rawLevel
      : 'consultation';
  return {
    positive: safeCount(rating['positive']),
    negative: safeCount(rating['negative']),
    manufacturerConfirmed: rating['manufacturerConfirmed'] === true,
    level,
  };
}

function toAnalog(part: AnalogsItemDto): AiAnalog | null {
  if (typeof part !== 'object' || part === null) return null;
  const brand = cleanAiText(part.brand, 120);
  const article = cleanAiText(part.article, 120) ?? cleanAiText(part.articleOriginal, 120);
  if (brand === null || article === null) return null;
  const articleOriginal = cleanAiText(part.articleOriginal, 120);
  return {
    brand,
    article,
    ...(articleOriginal === null || articleOriginal === undefined ? {} : { articleOriginal }),
    name: cleanAiText(part.name, 200) ?? '',
    rating: toRating(part.rating),
    isOriginal: false,
  };
}

function analogSortKey(analog: AiAnalog): { rank: number; positive: number; negative: number } {
  const rating = analog.rating;
  return {
    rank: rating === null ? LEVEL_RANK.consultation : LEVEL_RANK[rating.level],
    positive: rating?.positive ?? 0,
    negative: rating?.negative ?? 0,
  };
}

function findOriginalName(
  candidate: Pick<ParsedAiItem, 'brand' | 'article'>,
  itemName: string | null,
  outcome: FapiSearchOutcome,
): string | null {
  const fallback = cleanAiText(itemName, 200);
  if (outcome.status !== 'ready') return fallback;

  const sourceItems: readonly AnalogsItemDto[] = Array.isArray(outcome.sourceItems) ? outcome.sourceItems : [];
  const brandToken = normalizedAnalogToken(candidate.brand);
  const articleToken = normalizedAnalogToken(candidate.article);
  const sameOriginal = sourceItems.find((source) => {
    const sourceArticle = source.article || source.articleOriginal;
    return (
      normalizedAnalogToken(typeof source.brand === 'string' ? source.brand : '') === brandToken &&
      normalizedAnalogToken(typeof sourceArticle === 'string' ? sourceArticle : '') === articleToken
    );
  });
  const firstSource = sourceItems[0];
  for (const source of [sameOriginal, firstSource]) {
    if (source === undefined) continue;
    const name = cleanAiText(source.name, 200);
    if (name !== null) return name;
  }
  // Если у sourceItems нет пригодного имени — первый непустой name среди них (без привязки к бренду).
  for (const source of sourceItems) {
    const name = cleanAiText(source.name, 200);
    if (name !== null) return name;
  }
  return fallback;
}

export interface BuildAnalogGroupInput {
  readonly candidate: Pick<ParsedAiItem, 'brand' | 'article' | 'reason' | 'confidence'>;
  /** 0-based индекс OEM-кандидата (id = analog-{index+1}). */
  readonly index: number;
  readonly item: Pick<{ readonly id: string; readonly name: string }, 'id' | 'name'> | null;
  readonly outcome: FapiSearchOutcome;
}

/**
 * Строит одну группу `analogGroups` из FAPI-outcome.
 * - blocked_external/error → analogs:[], analogsTotal:0, безопасный warning;
 * - ready → только аналоги (без sourceItems-оригиналов и самого OEM), дедуп, сортировка
 *   manufacturer → suitable → consultation, positive desc, negative asc, brand/article;
 *   обрезка до AI_MAX_ANALOGS_PER_ORIGINAL, analogsTotal до обрезки.
 */
export function buildAnalogGroup(input: BuildAnalogGroupInput): AiAnalogGroup {
  const { candidate, index, item, outcome } = input;
  const status: AiAnalogsStatus =
    outcome.status === 'ready' || outcome.status === 'blocked_external' ? outcome.status : 'error';
  const name = findOriginalName(candidate, item?.name ?? null, outcome);

  let analogs: AiAnalog[] = [];
  let analogsTotal = 0;
  let analogsTruncated = false;
  let warning: string | undefined;

  if (status === 'blocked_external') {
    warning = AI_ANALOGS_BLOCKED_WARNING;
  } else if (status === 'error') {
    warning = AI_ANALOGS_ERROR_WARNING;
  } else {
    const sourceItems: readonly AnalogsItemDto[] = Array.isArray(outcome.sourceItems) ? outcome.sourceItems : [];
    const sourceKeys = new Set(
      sourceItems.map((source) => {
        const sourceArticle = source.article || source.articleOriginal;
        return `${normalizedAnalogToken(typeof source.brand === 'string' ? source.brand : '')}|${normalizedAnalogToken(
          typeof sourceArticle === 'string' ? sourceArticle : '',
        )}`;
      }),
    );
    const originalKey = `${normalizedAnalogToken(candidate.brand)}|${normalizedAnalogToken(candidate.article)}`;
    const byKey = new Map<string, AiAnalog>();
    const rawItems: readonly AnalogsItemDto[] = Array.isArray(outcome.items) ? outcome.items : [];

    for (const part of rawItems) {
      if (typeof part !== 'object' || part === null || part.isOriginal === true) continue;
      const analog = toAnalog(part);
      if (analog === null) continue;
      const key = `${normalizedAnalogToken(analog.brand)}|${normalizedAnalogToken(analog.article)}`;
      if (sourceKeys.has(key) || key === originalKey) continue;
      if (!byKey.has(key)) byKey.set(key, analog);
    }

    const sorted = [...byKey.values()].sort((left, right) => {
      const leftKey = analogSortKey(left);
      const rightKey = analogSortKey(right);
      if (leftKey.rank !== rightKey.rank) return leftKey.rank - rightKey.rank;
      if (leftKey.positive !== rightKey.positive) return rightKey.positive - leftKey.positive;
      if (leftKey.negative !== rightKey.negative) return leftKey.negative - rightKey.negative;
      return (
        left.brand.localeCompare(right.brand, 'ru') || left.article.localeCompare(right.article, 'ru')
      );
    });

    analogsTotal = sorted.length;
    analogsTruncated = analogsTotal > AI_MAX_ANALOGS_PER_ORIGINAL;
    analogs = sorted.slice(0, AI_MAX_ANALOGS_PER_ORIGINAL);
  }

  return {
    id: `analog-${index + 1}`,
    itemId: item?.id ?? null,
    brand: candidate.brand,
    article: candidate.article,
    name,
    reason: candidate.reason,
    confidence: candidate.confidence,
    analogsStatus: status,
    analogs,
    analogsTotal,
    analogsTruncated,
    ...(warning === undefined ? {} : { warning }),
  };
}
