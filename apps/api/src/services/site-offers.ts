/**
 * Публичные офферы поставщиков для каталога сайта.
 *
 * - цены поставщиков агрегируются через supplierRegistryFor (только ready);
 * - наружу отдаётся бренд/артикул/название и розница ×1.14 (наценка 14%), без
 *   supplierId/purchase/warehouse;
 * - аналоги запрашиваются вместе с оригиналом (exactOnly: false), затем
 *   дедуплицируются и ограничиваются, чтобы не отдавать простыню складов;
 * - ответ кэшируется в site_catalog_cache (kind='offers') на 10 минут под
 *   версионированным ключом с наценкой — записи, посчитанные по старой
 *   наценке, после деплоя не читаются;
 * - фото — из фотобиблиотеки (первое библиотечное изображение), ошибки фото
 *   не ломают офферы.
 */

import { ValidationError } from '@autopartsdemo/core';
import type { Database } from '@autopartsdemo/db';
import { siteCatalogCache } from '@autopartsdemo/db';
import type { Offer, SupplierRegistry } from '@autopartsdemo/integrations';
import { and, eq, gt } from 'drizzle-orm';

import { supplierRegistryFor } from '../lib/supplier-runtime.js';
import { selectLibraryPhotos } from './avito/photos.js';
import { lookupPhotoMetadataBulk } from './photo-library/client.js';
import type { PhotoLibraryTransport } from './photo-library/transport.js';

/**
 * Наценка розницы публичного сайта, % к закупке.
 * Отдельный контур: не путать с `markup_bp` ценовых профилей CRM.
 */
export const SITE_MARKUP_PERCENT = 14;
/** Наценка розницы публичного сайта в базисных пунктах: 14% = 1 400 bp. */
export const SITE_RETAIL_MARKUP_BP = SITE_MARKUP_PERCENT * 100;
/** Версия ключа кэша offers; v1 (без префикса) хранил розницу с наценкой 27%. */
export const SITE_OFFERS_CACHE_VERSION = 'v2';
/**
 * Префикс ключа кэша offers: версия + наценка. Смена версии или наценки
 * автоматически инвалидирует старые записи site_catalog_cache без миграций.
 */
export const SITE_OFFERS_CACHE_PREFIX = `offers:${SITE_OFFERS_CACHE_VERSION}:m${SITE_MARKUP_PERCENT}:`;
export const SITE_OFFERS_CACHE_TTL_MS = 10 * 60 * 1000;
export const SITE_OFFERS_LIMIT = 60;
export const SITE_SUPPLIER_TIMEOUT_MS = 4_000;
const SITE_RETAIL_NUMERATOR = 100 + SITE_MARKUP_PERCENT;

export interface SiteOffer {
  readonly brand: string;
  readonly article: string;
  readonly name: string;
  readonly retailPriceKopecks: number;
  readonly quantity: number;
  readonly deliveryDays: number;
  readonly isOriginal: boolean;
}

export interface SiteOffersResult {
  readonly availability: 'in_stock' | 'order' | 'unknown';
  readonly offers: readonly SiteOffer[];
  readonly photo: { readonly sha256: string; readonly mime: string } | null;
  readonly yandexUrl: string;
  readonly fetchedAt: string;
}

export interface LoadSiteOffersInput {
  readonly db: Database;
  readonly companyId: string;
  readonly brand?: string;
  readonly article: string;
  readonly suppliers?: SupplierRegistry;
  readonly photoLibraryTransport?: PhotoLibraryTransport;
}

export function normalizePart(value: string, field: string): string {
  const text = typeof value === 'string' ? value.normalize('NFC').trim() : '';
  if (text.length === 0 || text.length > 240 || /[\u0000-\u001f\u007f]/u.test(text)) {
    throw new ValidationError(`${field}: непустая строка до 240 символов без control-символов`);
  }

  return text;
}

/**
 * Ключ кэша offers: версия + наценка + нормализованные бренд/артикул.
 * Не совпадает со старым ключом v1 (`BRAND|ARTICLE`, наценка 27%), поэтому
 * устаревшие записи site_catalog_cache (kind='offers') не читаются.
 */
export function siteOffersCacheKey(brand: string, article: string): string {
  return `${SITE_OFFERS_CACHE_PREFIX}${brand.normalize('NFC').trim().toUpperCase()}|${article.normalize('NFC').trim().toUpperCase()}`;
}

/** Безопасный текст из ответа поставщика: без control-символов, с обрезкой. */
export function publicText(value: unknown, maximum: number, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const text = value.normalize('NFC').replace(/[\u0000-\u001f\u007f]/gu, ' ').trim();
  return text.length > 0 ? text.slice(0, maximum) : fallback;
}

export function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseCachedResult(payload: unknown): SiteOffersResult | null {
  if (!isRecord(payload)) return null;
  const availability = payload['availability'];
  if (availability !== 'in_stock' && availability !== 'order' && availability !== 'unknown') return null;
  if (!Array.isArray(payload['offers'])) return null;
  const offers: SiteOffer[] = [];
  for (const item of payload['offers']) {
    if (!isRecord(item)) return null;
    const brand = item['brand'];
    const article = item['article'];
    const name = item['name'];
    const retail = item['retailPriceKopecks'];
    const quantity = item['quantity'];
    const deliveryDays = item['deliveryDays'];
    const isOriginal = item['isOriginal'];
    if (
      typeof brand !== 'string' ||
      brand.trim().length === 0 ||
      typeof article !== 'string' ||
      article.trim().length === 0 ||
      typeof name !== 'string' ||
      name.trim().length === 0 ||
      typeof retail !== 'number' ||
      !Number.isSafeInteger(retail) ||
      retail <= 0 ||
      typeof quantity !== 'number' ||
      !Number.isSafeInteger(quantity) ||
      quantity < 0 ||
      typeof deliveryDays !== 'number' ||
      !Number.isSafeInteger(deliveryDays) ||
      deliveryDays < 0 ||
      typeof isOriginal !== 'boolean'
    ) {
      return null;
    }
    offers.push({ brand, article, name, retailPriceKopecks: retail, quantity, deliveryDays, isOriginal });
  }
  const photo = payload['photo'];
  let parsedPhoto: SiteOffersResult['photo'] = null;
  if (photo !== null) {
    if (!isRecord(photo) || typeof photo['sha256'] !== 'string' || typeof photo['mime'] !== 'string') return null;
    if (!/^[0-9a-f]{64}$/u.test(photo['sha256'])) return null;
    parsedPhoto = { sha256: photo['sha256'], mime: photo['mime'] };
  }
  if (typeof payload['yandexUrl'] !== 'string' || typeof payload['fetchedAt'] !== 'string') return null;

  return {
    availability,
    offers,
    photo: parsedPhoto,
    yandexUrl: payload['yandexUrl'],
    fetchedAt: payload['fetchedAt'],
  };
}

/**
 * Розница сайта: закупка ×1.14 (наценка 14%), округление до целых копеек
 * half-up. Целочисленный расчёт на BigInt без плавающей арифметики.
 * Для неположительной/нецелой/небезопасной закупки и при переполнении
 * безопасного целого возвращает 0 — такие офферы отбрасываются в loadSiteOffers.
 */
export function siteRetailKopecks(purchasePriceKopecks: number): number {
  if (!Number.isSafeInteger(purchasePriceKopecks) || purchasePriceKopecks <= 0) return 0;
  const retail = Number(
    (BigInt(purchasePriceKopecks) * BigInt(SITE_RETAIL_NUMERATOR) + 50n) / 100n,
  );
  return Number.isSafeInteger(retail) ? retail : 0;
}

export async function safePhoto(
  db: Database,
  companyId: string,
  brand: string,
  article: string,
  transport: PhotoLibraryTransport | undefined,
): Promise<SiteOffersResult['photo']> {
  if (transport === undefined) return null;
  try {
    const bulk = await lookupPhotoMetadataBulk(db, companyId, transport, {
      items: [{ brand, article }],
    });
    const selection = selectLibraryPhotos({ brand, article }, bulk.items[0]);
    if (selection.status !== 'found' || selection.images.length === 0) return null;

    return { sha256: selection.images[0]!.sha256, mime: selection.images[0]!.mime };
  } catch {
    return null;
  }
}

/** Офферы сайта: supplierRegistryFor → наценка 14% → availability → photo → TTL-кэш. */
export async function loadSiteOffers(input: LoadSiteOffersInput): Promise<SiteOffersResult> {
  const brand = input.brand === undefined ? null : normalizePart(input.brand, 'Бренд');
  const article = normalizePart(input.article, 'Артикул');
  const cacheKey = siteOffersCacheKey(brand ?? '', article);
  const now = new Date();

  const cachedRows = await input.db
    .select()
    .from(siteCatalogCache)
    .where(
      and(
        eq(siteCatalogCache.companyId, input.companyId),
        eq(siteCatalogCache.kind, 'offers'),
        eq(siteCatalogCache.cacheKey, cacheKey),
        gt(siteCatalogCache.expiresAt, now),
      ),
    )
    .limit(1);
  const cached = cachedRows[0] === undefined ? null : parseCachedResult(cachedRows[0].payload);
  if (cached !== null) return cached;

  const collected: SiteOffer[] = [];
  try {
    const registry = await supplierRegistryFor(
      {
        db: input.db,
        ...(input.suppliers === undefined ? {} : { suppliers: input.suppliers }),
      },
      input.companyId,
    );
    const ready = registry.list().filter((adapter) => adapter.status() === 'ready');
    const results = await Promise.all(
      ready.map((adapter) =>
        withTimeout(
          adapter.searchByArticle({
            ...(brand === null ? {} : { brand }),
            article,
            // exactOnly:false — поставщики возвращают оригинал и аналоги/кроссы.
            exactOnly: false,
          }),
          SITE_SUPPLIER_TIMEOUT_MS,
        ),
      ),
    );
    for (const result of results) {
      if (result === null || result.status !== 'ready') continue;
      for (const offer of result.offers as readonly Offer[]) {
        if (!Number.isSafeInteger(offer.purchasePriceKopecks) || offer.purchasePriceKopecks <= 0) continue;
        const retail = siteRetailKopecks(offer.purchasePriceKopecks);
        if (!Number.isSafeInteger(retail) || retail <= 0) continue;
        const offerBrand = publicText(offer.brand, 120, brand ?? 'Без бренда');
        const offerArticle = publicText(offer.article, 240, article);
        const offerName = publicText(offer.name, 500, `${offerBrand} ${offerArticle}`);
        collected.push({
          brand: offerBrand,
          article: offerArticle,
          name: offerName,
          retailPriceKopecks: retail,
          quantity: typeof offer.quantity === 'number' && offer.quantity >= 0 ? offer.quantity : 0,
          deliveryDays:
            typeof offer.deliveryDays === 'number' && offer.deliveryDays >= 0 ? offer.deliveryDays : 0,
          isOriginal: offer.isOriginal === true,
        });
      }
    }
  } catch {
    // Ошибка реестра/секретов не должна превращаться в 500: отдаём unknown/пусто.
  }

  // Один бренд+артикул+цена+срок = одна строка; склады/поставщики не раскрываем.
  const deduped = new Map<string, SiteOffer>();
  for (const offer of collected) {
    const key = `${offer.brand.toUpperCase()}|${offer.article.toUpperCase()}|${offer.retailPriceKopecks}|${offer.deliveryDays}`;
    const existing = deduped.get(key);
    if (existing === undefined || offer.quantity > existing.quantity) deduped.set(key, offer);
  }
  const offers = [...deduped.values()]
    .sort(
      (a, b) =>
        a.retailPriceKopecks - b.retailPriceKopecks ||
        a.deliveryDays - b.deliveryDays,
    )
    .slice(0, SITE_OFFERS_LIMIT);

  const availability: SiteOffersResult['availability'] = offers.some((offer) => offer.quantity > 0)
    ? 'in_stock'
    : offers.some((offer) => offer.deliveryDays > 0)
      ? 'order'
      : 'unknown';
  const photo = await safePhoto(input.db, input.companyId, brand ?? '', article, input.photoLibraryTransport);
  const result: SiteOffersResult = {
    availability,
    offers,
    photo,
    yandexUrl: `https://yandex.ru/images/search?text=${encodeURIComponent(`${brand ?? ''} ${article}`.trim())}`,
    fetchedAt: now.toISOString(),
  };

  const fetchedAt = new Date();
  const expiresAt = new Date(fetchedAt.getTime() + SITE_OFFERS_CACHE_TTL_MS);
  await input.db
    .insert(siteCatalogCache)
    .values({
      companyId: input.companyId,
      kind: 'offers',
      cacheKey,
      payload: result as unknown as Record<string, unknown>,
      creditsSpent: 0,
      fetchedAt,
      expiresAt,
    })
    .onConflictDoUpdate({
      target: [siteCatalogCache.companyId, siteCatalogCache.kind, siteCatalogCache.cacheKey],
      set: {
        payload: result as unknown as Record<string, unknown>,
        creditsSpent: 0,
        fetchedAt,
        expiresAt,
      },
    });

  return result;
}
