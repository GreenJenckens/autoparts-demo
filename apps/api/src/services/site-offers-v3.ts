/** Public catalog v3 and fresh, explicit terms for new checkouts.
 * Keep legacy v2 quote/cache behavior for already open production clients.
 * No purchase or payment calls; supplier adapters are unchanged. */
import { siteCatalogCache } from '@autopartsdemo/db';
import type { Offer } from '@autopartsdemo/integrations';
import { and, eq, gt, inArray } from 'drizzle-orm';
import { supplierRegistryFor } from '../lib/supplier-runtime.js';
import { normalizePart, publicText, withTimeout, safePhoto, parseCachedResult, siteRetailKopecks,
  SITE_SUPPLIER_TIMEOUT_MS, SITE_OFFERS_LIMIT, SITE_OFFERS_CACHE_TTL_MS, SITE_MARKUP_PERCENT,
  type SiteOffer, type LoadSiteOffersInput as LegacyInput, type SiteOffersResult as LegacyResult } from './site-offers.js';
export const SITE_OFFERS_CACHE_PREFIX = `offers:v3:m${SITE_MARKUP_PERCENT}:`;
export function siteOffersCacheKey(brand: string, article: string): string {
  return `${SITE_OFFERS_CACHE_PREFIX}${brand.normalize('NFC').trim().toUpperCase()}|${article.normalize('NFC').trim().toUpperCase()}`;
}
interface LoadSiteOffersInput extends LegacyInput {
  readonly forCheckout?: true;
  readonly expectedTerms?: ReadonlyArray<{ readonly price: number; readonly days: number; readonly quantity: number }>;
}
interface SiteOffersResult extends LegacyResult { readonly partial?: true }

/** Офферы сайта: supplierRegistryFor → наценка 14% → availability → photo → TTL-кэш. */
export async function loadSiteOffers(input: LoadSiteOffersInput): Promise<SiteOffersResult> {
  const brand = input.brand === undefined ? null : normalizePart(input.brand, 'Бренд');
  const article = normalizePart(input.article, 'Артикул');
  const cacheKey = siteOffersCacheKey(brand ?? '', article);
  const now = new Date();

  const cachedRows = input.forCheckout ? [] : await input.db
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
  if (cached !== null) {
    return { ...cached, ...((cachedRows[0]!.payload as { partial?: unknown }).partial === true ? { partial: true as const } : {}) };
  }

  let upstreamPartial = false;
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
            // Crosses are useful in search. Checkout validates only the exact purchased brand/article.
            exactOnly: input.forCheckout === true,
          }),
          SITE_SUPPLIER_TIMEOUT_MS,
        ),
      ),
    );
    for (const result of results) {
      if (result === null || result.status !== 'ready') { upstreamPartial = true; continue; }
      upstreamPartial ||= result.partial;
      for (const offer of result.offers as readonly Offer[]) {
        if (!Number.isSafeInteger(offer.purchasePriceKopecks) || offer.purchasePriceKopecks <= 0) continue;
        // Never turn missing/invalid supplier data into a same-day promise.
        if (!Number.isSafeInteger(offer.deliveryDays) || offer.deliveryDays < 0 ||
            !Number.isSafeInteger(offer.quantity) || offer.quantity < 0) continue;
        const retail = siteRetailKopecks(offer.purchasePriceKopecks);
        if (!Number.isSafeInteger(retail) || retail <= 0) continue;
        const offerBrand = publicText(offer.brand, 120, brand ?? 'Без бренда');
        const offerArticle = publicText(offer.article, 240, article);
        if (input.forCheckout && (typeof offer.brand !== 'string' || typeof offer.article !== 'string' ||
            offer.brand.normalize('NFC').trim().toUpperCase() !== brand?.toUpperCase() ||
            offer.article.normalize('NFC').trim().toUpperCase() !== article.toUpperCase())) continue;
        const offerName = publicText(offer.name, 500, `${offerBrand} ${offerArticle}`);
        collected.push({
          brand: offerBrand,
          article: offerArticle,
          name: offerName,
          retailPriceKopecks: retail,
          quantity: offer.quantity,
          deliveryDays: offer.deliveryDays,
          isOriginal: offer.isOriginal === true,
        });
      }
    }
  } catch {
    upstreamPartial = true;
    // Ошибка реестра/секретов не должна превращаться в 500: отдаём unknown/пусто.
  }

  // Один бренд+артикул+цена+срок = одна строка; склады/поставщики не раскрываем.
  const deduped = new Map<string, SiteOffer>();
  for (const offer of collected) {
    const key = `${offer.brand.toUpperCase()}|${offer.article.toUpperCase()}|${offer.retailPriceKopecks}|${offer.deliveryDays}`;
    const existing = deduped.get(key);
    if (existing === undefined || offer.quantity > existing.quantity) deduped.set(key, offer);
  }
  const ranked = [...deduped.values()].sort((a, b) =>
    Number(b.quantity > 0) - Number(a.quantity > 0) ||
    a.deliveryDays - b.deliveryDays || a.retailPriceKopecks - b.retailPriceKopecks ||
    a.brand.localeCompare(b.brand, 'ru') || a.article.localeCompare(b.article, 'ru'));
  // A new fast offer can move yesterday's cart row outside the 60 displayed rows.
  // The already selected terms are still valid if today's exact search confirms them.
  const offers = input.forCheckout ? ranked : ranked.slice(0, SITE_OFFERS_LIMIT);

  const availability: SiteOffersResult['availability'] = offers.some((offer) => offer.quantity > 0)
    ? 'in_stock'
    : offers.some((offer) => offer.deliveryDays > 0)
      ? 'order'
      : 'unknown';
  const photo = input.forCheckout ? null : await safePhoto(input.db, input.companyId, brand ?? '', article, input.photoLibraryTransport);
  const result: SiteOffersResult = {
    availability,
    ...(upstreamPartial || ranked.length > offers.length ? { partial: true } : {}),
    offers,
    photo,
    yandexUrl: `https://yandex.ru/images/search?text=${encodeURIComponent(`${brand ?? ''} ${article}`.trim())}`,
    fetchedAt: now.toISOString(),
  };

  // Exact checkout results must never replace the public search cache (no crosses).
  if (input.forCheckout) {
    // A rejected purchase must not send the buyer back to the stale SKU cache on refresh.
    // Invalidate only this company's matching branded/brandless browse entries.
    if (input.expectedTerms?.some(t => !offers.some(o => o.retailPriceKopecks === t.price &&
        o.deliveryDays === t.days && o.quantity >= t.quantity))) {
      await input.db.delete(siteCatalogCache).where(and(eq(siteCatalogCache.companyId, input.companyId),
        eq(siteCatalogCache.kind, 'offers'), inArray(siteCatalogCache.cacheKey, [cacheKey, siteOffersCacheKey('', article)])));
    }
    return result;
  }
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
