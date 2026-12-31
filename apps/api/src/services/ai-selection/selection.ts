/**
 * Чистая (без БД/Fastify) часть ИИ-подбора: сопоставление кандидатов модели
 * с реальными офферами поставщиков через инжектируемый загрузчик (в production —
 * loadSiteOffers). Цены, наличие, название и фото берутся только из офферов;
 * из ответа ИИ остаются brand/article/reason/confidence.
 *
 * Режим «только оригиналы»: в items попадают лишь кандидаты с kind='oem', у которых
 * loadSiteOffers вернул офферы с ТОЧНЫМ совпадением нормализованных brand+article
 * (флагу isOriginal оффера не доверяем). Аналоги поставщиков в карточку оригинала
 * не попадают; аналоги OEM-номера подбирает backend через FAPI (analogGroups).
 */
import { AppError } from '@autopartsdemo/core';

import type { SiteOffer, SiteOffersResult } from '../site-offers.js';
import type { FapiSearchOutcome } from '../quotes.js';
import {
  AI_MAX_ARTICLE_LENGTH,
  AI_MAX_BRAND_LENGTH,
  AI_MAX_CANDIDATES,
  AI_MAX_REASON_LENGTH,
  AI_NO_CANDIDATES_WARNING,
  AI_NO_OFFERS_WARNING,
  AI_NON_OEM_FILTERED_WARNING,
  AI_PARTIAL_OFFERS_WARNING,
} from './config.js';
import type { AiConfidence, AiPartKind, ParsedAiItem } from './output.js';

export interface SiteOffersLoaderInput {
  readonly brand: string;
  readonly article: string;
}

/** Загрузчик офферов кандидата: production → loadSiteOffers, тесты → фейк без БД. */
export type SiteOffersLoader = (input: SiteOffersLoaderInput) => Promise<SiteOffersResult>;

/**
 * Загрузчик аналогов FAPI для оригинального номера (как в проценке: loadFapiForSearch
 * с inferred=true по умолчанию). Production — createAiAnalogsLoader; тесты — фейк.
 */
export type AiAnalogsLoader = (input: {
  readonly brand: string;
  readonly article: string;
  readonly requestId: string;
}) => Promise<FapiSearchOutcome>;

export type AiSelectionCandidate = ParsedAiItem;

export interface AiSelectionItem {
  readonly id: string;
  readonly brand: string;
  readonly article: string;
  readonly name: string;
  readonly kind: AiPartKind;
  readonly reason: string;
  readonly confidence: AiConfidence;
  readonly availability: SiteOffersResult['availability'];
  readonly offers: readonly SiteOffer[];
  readonly bestOffer: SiteOffer;
  readonly photo: { readonly sha256: string; readonly mime: string } | null;
  readonly yandexUrl: string;
}

export interface SelectPartsInput {
  readonly candidates: readonly AiSelectionCandidate[];
  readonly loadOffers: SiteOffersLoader;
  /** Для тестов; по контракту всегда ≤ AI_MAX_CANDIDATES (5). */
  readonly maxItems?: number;
}

export interface SelectPartsResult {
  readonly items: AiSelectionItem[];
  readonly warnings: string[];
}

/** Только публичные поля оффера — supplierId/закупка/склад никогда не пробрасываются. */
function publicOffer(offer: SiteOffer): SiteOffer {
  return {
    brand: offer.brand,
    article: offer.article,
    name: offer.name,
    retailPriceKopecks: offer.retailPriceKopecks,
    quantity: offer.quantity,
    deliveryDays: offer.deliveryDays,
    isOriginal: offer.isOriginal,
  };
}

/** Лучший оффер: минимальная розница; при равенстве — минимальный срок доставки. */
export function bestOfferOf(offers: readonly SiteOffer[]): SiteOffer | null {
  let best: SiteOffer | null = null;
  for (const offer of offers) {
    if (
      best === null ||
      offer.retailPriceKopecks < best.retailPriceKopecks ||
      (offer.retailPriceKopecks === best.retailPriceKopecks && offer.deliveryDays < best.deliveryDays)
    ) {
      best = offer;
    }
  }
  return best;
}

function normalizeCandidates(candidates: readonly AiSelectionCandidate[], limit: number): AiSelectionCandidate[] {
  const unique: AiSelectionCandidate[] = [];
  const seen = new Set<string>();

  for (const candidate of candidates) {
    if (unique.length >= limit) break;
    const brand = typeof candidate.brand === 'string' ? normalizeIdentityPart(candidate.brand) : '';
    const article = typeof candidate.article === 'string' ? normalizeIdentityPart(candidate.article) : '';
    if (brand.length === 0 || brand.length > AI_MAX_BRAND_LENGTH) continue;
    if (article.length === 0 || article.length > AI_MAX_ARTICLE_LENGTH) continue;
    if (/[\u0000-\u001f\u007f|]/u.test(brand) || /[\u0000-\u001f\u007f|]/u.test(article)) continue;

    const key = `${brand}|${article}`;
    if (seen.has(key)) continue;
    seen.add(key);

    unique.push({
      brand,
      article,
      kind: 'oem',
      reason: typeof candidate.reason === 'string' ? candidate.reason.slice(0, AI_MAX_REASON_LENGTH) : '',
      confidence: candidate.confidence,
    });
  }

  return unique;
}

/** Нормализация brand/article для точного сопоставления оффера с оригинальным кандидатом. */
export function normalizeIdentityPart(value: string): string {
  return value.normalize('NFC').replace(/\s+/gu, ' ').trim().toUpperCase();
}

/**
 * Для каждого OEM-кандидата зовёт loadOffers; в items попадают только кандидаты, у которых
 * есть офферы с точным совпадением нормализованных brand+article (оригинал).
 * Не-OEM кандидаты (kind !== 'oem') отбрасываются с AI_NON_OEM_FILTERED_WARNING.
 * - ошибка загрузчика у части кандидатов → пропуск + warning AI_PARTIAL_OFFERS_WARNING;
 * - ошибка у всех кандидатов → 503 AI_SUPPLIER_CHECK_FAILED (не маскируем сбой под «нет в наличии»);
 * - у всех проверенных кандидатов offers=[] → 200 items:[] + AI_NO_OFFERS_WARNING;
 * - кандидатов от ИИ нет → 200 items:[] + AI_NO_CANDIDATES_WARNING.
 */
export async function selectParts(input: SelectPartsInput): Promise<SelectPartsResult> {
  const limit = Math.max(1, Math.min(input.maxItems ?? AI_MAX_CANDIDATES, AI_MAX_CANDIDATES));
  const hadNonOem = input.candidates.some((candidate) => candidate.kind !== 'oem');
  const oemCandidates = input.candidates.filter((candidate) => candidate.kind === 'oem');
  const candidates = normalizeCandidates(oemCandidates, limit);
  if (candidates.length === 0) {
    const warnings = hadNonOem ? [AI_NON_OEM_FILTERED_WARNING, AI_NO_CANDIDATES_WARNING] : [AI_NO_CANDIDATES_WARNING];
    return { items: [], warnings };
  }

  const outcomes = await Promise.all(
    candidates.map(async (candidate) => {
      try {
        const result = await input.loadOffers({ brand: candidate.brand, article: candidate.article });
        // Только точное совпадение «оригинального» оффера с кандидатом; isOriginal не доверяем.
        const offers = result.offers
          .filter(
            (offer) =>
              normalizeIdentityPart(offer.brand) === candidate.brand &&
              normalizeIdentityPart(offer.article) === candidate.article,
          )
          .map(publicOffer);
        return { candidate, ok: true as const, result, offers };
      } catch {
        return { candidate, ok: false as const };
      }
    }),
  );

  const failed = outcomes.filter((outcome) => !outcome.ok).length;
  if (failed === outcomes.length) {
    throw new AppError(
      'AI_SUPPLIER_CHECK_FAILED',
      'Не удалось проверить наличие запчастей у поставщиков. Попробуйте позже.',
      503,
    );
  }

  const warnings: string[] = [];
  if (hadNonOem) warnings.push(AI_NON_OEM_FILTERED_WARNING);
  if (failed > 0) warnings.push(AI_PARTIAL_OFFERS_WARNING);

  const items: AiSelectionItem[] = [];
  for (const outcome of outcomes) {
    if (!outcome.ok) continue;
    const { candidate, result, offers } = outcome;
    if (offers.length === 0) continue;

    const best = bestOfferOf(offers);
    if (best === null) continue;

    items.push({
      id: `ai-${items.length + 1}`,
      brand: candidate.brand,
      article: candidate.article,
      name: best.name,
      kind: 'oem',
      reason: candidate.reason,
      confidence: candidate.confidence,
      availability: result.availability,
      offers,
      bestOffer: publicOffer(best),
      photo: result.photo === null ? null : { sha256: result.photo.sha256, mime: result.photo.mime },
      yandexUrl: result.yandexUrl,
    });
  }

  // Предупреждение о пустых офферах нужно и при частичном сбое проверки:
  // все успешно проверенные кандидаты остались без предложений.
  if (items.length === 0) warnings.push(AI_NO_OFFERS_WARNING);

  return { items, warnings };
}
