/**
 * Прогресс фото-фолбэка Авито для вкладки фотобиблиотеки.
 * Только чтение: считает по активным версиям прайсов и avito_photo_cache,
 * не отдаёт storage_key/source_url и не делает сетевых запросов.
 */
import type { Database } from '@autopartsdemo/db';
import {
  avitoExportProfiles,
  avitoGenerations,
  avitoPhotoCache,
  priceImportVersions,
  priceImportedOffers,
  supplierPriceSources,
} from '@autopartsdemo/db';
import { and, desc, eq, sql } from 'drizzle-orm';

import { normalizePhotoIdentity } from '../avito/photos.js';

export interface AvitoPhotoRecentDto {
  readonly brand: string;
  readonly article: string;
  readonly source: string | null;
  readonly sha256: string;
  readonly thumbUrl: string;
  readonly fetchedAt: string;
}

export interface AvitoPhotoFeedDto {
  readonly adsCount: number;
  readonly photosCount: number;
  readonly photoMissing: number;
  readonly generatedAt: string | null;
}

export interface AvitoPhotoProgressDto {
  readonly totalPairs: number;
  readonly found: number;
  readonly notFound: number;
  readonly missing: number;
  readonly coveragePercent: number;
  readonly bySource: {
    readonly library: number;
    readonly supplier: number;
    readonly google: number;
    readonly yandex: number;
  };
  readonly lastFetchedAt: string | null;
  readonly lastActivityAt: string | null;
  readonly recent: readonly AvitoPhotoRecentDto[];
  readonly feed: AvitoPhotoFeedDto | null;
}

type CacheRow = {
  readonly brandNorm: string;
  readonly articleNorm: string;
  readonly status: string;
  readonly source: string | null;
  readonly sha256: string | null;
  readonly fetchedAt: Date;
};

type FeedReport = {
  readonly generated?: unknown;
  readonly photos?: { readonly withPhotos?: unknown; readonly photoMissing?: unknown };
};

function pairKey(brand: string, article: string): string {
  return `${normalizePhotoIdentity(brand)}\u0000${normalizePhotoIdentity(article)}`;
}

function sourceGroup(source: string | null): keyof AvitoPhotoProgressDto['bySource'] | null {
  if (source === 'library') return 'library';
  if (source === 'google') return 'google';
  if (source === 'yandex') return 'yandex';
  if (source !== null && source.startsWith('supplier:')) return 'supplier';

  return null;
}

function numberOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

/** Один проход по активным парам + кешу; без N+1 и без source_url/storage_key. */
export async function getAvitoPhotoProgress(
  db: Database,
  companyId: string,
): Promise<AvitoPhotoProgressDto> {
  const pairRows = await db
    .select({ brand: priceImportedOffers.brand, article: priceImportedOffers.article })
    .from(priceImportedOffers)
    .innerJoin(priceImportVersions, eq(priceImportVersions.id, priceImportedOffers.versionId))
    .innerJoin(supplierPriceSources, eq(supplierPriceSources.id, priceImportVersions.sourceId))
    .where(
      and(
        eq(priceImportedOffers.companyId, companyId),
        eq(priceImportVersions.status, 'active'),
        eq(supplierPriceSources.enabled, true),
      ),
    )
    .groupBy(priceImportedOffers.brand, priceImportedOffers.article);

  const cacheRows = (await db
    .select({
      brandNorm: avitoPhotoCache.brandNorm,
      articleNorm: avitoPhotoCache.articleNorm,
      status: avitoPhotoCache.status,
      source: avitoPhotoCache.source,
      sha256: avitoPhotoCache.sha256,
      fetchedAt: avitoPhotoCache.fetchedAt,
    })
    .from(avitoPhotoCache)
    .where(eq(avitoPhotoCache.companyId, companyId))) as readonly CacheRow[];

  const cacheByPair = new Map<string, CacheRow>();
  for (const row of cacheRows) {
    cacheByPair.set(`${row.brandNorm}\u0000${row.articleNorm}`, row);
  }

  let found = 0;
  let notFound = 0;
  // lastFetchedAt/lastActivityAt — max по всему кешу компании, не только по active-парам.
  let lastFetchedAt: Date | null = null;
  for (const row of cacheRows) {
    if (lastFetchedAt === null || row.fetchedAt.getTime() > lastFetchedAt.getTime()) {
      lastFetchedAt = row.fetchedAt;
    }
  }
  const bySource = { library: 0, supplier: 0, google: 0, yandex: 0 };

  for (const pair of pairRows) {
    const row = cacheByPair.get(pairKey(pair.brand, pair.article));
    if (row === undefined) continue;
    if (row.status === 'found') {
      found += 1;
      const group = sourceGroup(row.source);
      if (group !== null) bySource[group] += 1;
    } else if (row.status === 'not_found') {
      notFound += 1;
    }
  }

  const totalPairs = pairRows.length;
  const missing = Math.max(0, totalPairs - found - notFound);
  const coveragePercent =
    totalPairs === 0 ? 0 : Math.min(100, Math.round((found / totalPairs) * 100));

  const recentRows = await db
    .select({
      brandNorm: avitoPhotoCache.brandNorm,
      articleNorm: avitoPhotoCache.articleNorm,
      source: avitoPhotoCache.source,
      sha256: avitoPhotoCache.sha256,
      fetchedAt: avitoPhotoCache.fetchedAt,
    })
    .from(avitoPhotoCache)
    .where(
      and(eq(avitoPhotoCache.companyId, companyId), eq(avitoPhotoCache.status, 'found')),
    )
    .orderBy(desc(avitoPhotoCache.fetchedAt))
    .limit(24);

  const rawPairByKey = new Map<string, { readonly brand: string; readonly article: string }>();
  for (const pair of pairRows) {
    rawPairByKey.set(pairKey(pair.brand, pair.article), pair);
  }
  const recent: AvitoPhotoRecentDto[] = [];
  for (const row of recentRows) {
    if (row.sha256 === null) continue;
    const raw = rawPairByKey.get(`${row.brandNorm}\u0000${row.articleNorm}`);
    recent.push({
      brand: raw?.brand ?? row.brandNorm,
      article: raw?.article ?? row.articleNorm,
      source: row.source,
      sha256: row.sha256,
      thumbUrl: `/api/v1/photo-library/avito-photos/${row.sha256}`,
      fetchedAt: row.fetchedAt.toISOString(),
    });
  }

  const feedRows = await db
    .select({
      report: avitoGenerations.report,
      completedAt: avitoGenerations.completedAt,
      createdAt: avitoGenerations.createdAt,
    })
    .from(avitoGenerations)
    .innerJoin(avitoExportProfiles, eq(avitoExportProfiles.id, avitoGenerations.profileId))
    .where(
      and(
        eq(avitoGenerations.companyId, companyId),
        eq(avitoGenerations.status, 'active'),
        eq(avitoGenerations.format, 'ads'),
        eq(avitoExportProfiles.format, 'ads'),
      ),
    )
    .orderBy(desc(sql`coalesce(${avitoGenerations.completedAt}, ${avitoGenerations.createdAt})`))
    .limit(1);
  const feedRow = feedRows[0];
  let feed: AvitoPhotoFeedDto | null = null;
  if (feedRow !== undefined) {
    const report = (feedRow.report ?? {}) as FeedReport;
    feed = {
      adsCount: numberOrZero(report.generated),
      photosCount: numberOrZero(report.photos?.withPhotos),
      photoMissing: numberOrZero(report.photos?.photoMissing),
      generatedAt: (feedRow.completedAt ?? feedRow.createdAt).toISOString(),
    };
  }

  return {
    totalPairs,
    found,
    notFound,
    missing,
    coveragePercent,
    bySource,
    lastFetchedAt: lastFetchedAt?.toISOString() ?? null,
    lastActivityAt: lastFetchedAt?.toISOString() ?? null,
    recent,
    feed,
  };
}
