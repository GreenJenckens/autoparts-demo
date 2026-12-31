/**
 * Фото-фолбэк для Авито: (1) локальный кеш, (2) сайты поставщиков,
 * (3) Google/Yandex Images. FAPI-фото не используются.
 *
 * Сетевые запросы выполняются только пакетным заполнением (CLI/worker job),
 * не в HTTP-запросе генерации: генерация читает только локальный кеш.
 */
import { ValidationError } from '@autopartsdemo/core';
import type { Database } from '@autopartsdemo/db';
import {
  priceImportVersions,
  priceImportedOffers,
  avitoPhotoCache,
  supplierPriceSources,
} from '@autopartsdemo/db';
import {
  createSupplierPhotoProviders,
  searchAvitoPhotos,
  type PhotoAttempt,
  type PhotoHttpTransport,
  type PhotoMime,
  type PhotoSupplierProvider,
} from '@autopartsdemo/integrations';
import { and, desc, eq, sql } from 'drizzle-orm';

import { fetchPhotoImage, importPhotoToLibrary, lookupPhotoMetadataBulk } from '../photo-library/client.js';
import type { PhotoLibraryTransport } from '../photo-library/transport.js';
import { selectLibraryPhotos, normalizePhotoIdentity } from '../avito/photos.js';
import { readAvitoPhoto, writeAvitoPhoto } from './storage.js';

export const AVITO_PHOTO_NOT_FOUND_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Идентификатор пакетного режима (CLI; при желании — worker job). */
export const AVITO_PHOTOS_FILL_JOB_KIND = 'avito.photos.fill';

export interface AvitoPhotoKey {
  readonly brandNorm: string;
  readonly articleNorm: string;
}

export function avitoPhotoKey(brand: string, article: string): AvitoPhotoKey {
  const brandText = typeof brand === 'string' ? brand.normalize('NFC').trim() : '';
  const articleText = typeof article === 'string' ? article.normalize('NFC').trim() : '';

  if (brandText.length === 0 || brandText.length > 160 || /[\u0000-\u001f\u007f]/u.test(brandText)) {
    throw new ValidationError('Бренд: непустая строка до 160 символов');
  }
  if (
    articleText.length === 0 ||
    articleText.length > 240 ||
    /[\u0000-\u001f\u007f]/u.test(articleText)
  ) {
    throw new ValidationError('Артикул: непустая строка до 240 символов');
  }

  return {
    brandNorm: normalizePhotoIdentity(brandText),
    articleNorm: normalizePhotoIdentity(articleText),
  };
}

/** Домен источника для кеша/доверия; для library — служебный домен. */
export function sourceDomainOf(url: string | null): string {
  try {
    const host = new URL(url ?? '').hostname.toLowerCase();
    return host.length > 0 ? host.slice(0, 253) : 'unknown';
  } catch {
    return 'unknown';
  }
}

/** trust: manufacturer|supplier|external (политика доменов расширяется в task-131). */
export function trustForSource(source: string): 'manufacturer' | 'supplier' | 'external' {
  if (source.startsWith('supplier:')) return 'supplier';
  return 'external';
}

function mimeFromUrl(url: string | null): PhotoMime {
  const lower = (url ?? '').toLowerCase().split('?')[0] ?? '';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}

export interface CachedAvitoPhoto {
  readonly row: typeof avitoPhotoCache.$inferSelect;
  readonly bytes: Buffer;
}

async function loadCacheRow(
  db: Database,
  companyId: string,
  key: AvitoPhotoKey,
): Promise<typeof avitoPhotoCache.$inferSelect | null> {
  const rows = await db
    .select()
    .from(avitoPhotoCache)
    .where(
      and(
        eq(avitoPhotoCache.companyId, companyId),
        eq(avitoPhotoCache.brandNorm, key.brandNorm),
        eq(avitoPhotoCache.articleNorm, key.articleNorm),
      ),
    )
    .limit(1);

  return rows[0] ?? null;
}

function isFreshNegative(row: typeof avitoPhotoCache.$inferSelect, now: Date): boolean {
  return row.status === 'not_found' && now.getTime() - row.fetchedAt.getTime() < AVITO_PHOTO_NOT_FOUND_TTL_MS;
}

/** Локальный кеш без сети: найденное фото + байты, иначе null. */
export async function loadCachedAvitoPhoto(
  db: Database,
  companyId: string,
  key: AvitoPhotoKey,
): Promise<CachedAvitoPhoto | null> {
  const row = await loadCacheRow(db, companyId, key);
  if (row === null || row.status !== 'found' || row.storageKey === null) return null;

  const bytes = readAvitoPhoto(row.storageKey);
  if (bytes === null) {
    await db.delete(avitoPhotoCache).where(eq(avitoPhotoCache.id, row.id));
    return null;
  }

  return { row, bytes };
}

export interface CachedPhotoForGeneration {
  readonly sha256: string;
  readonly mime: PhotoMime;
  readonly size: number;
  readonly source: string;
  readonly sourceUrl: string | null;
}

/**
 * Быстрый путь для генерации: только локальный кеш (никаких сетевых вызовов),
 * чтобы не превращать HTTP-запрос сборки XML в обход Google/Yandex.
 */
export async function resolveCachedAvitoPhotoForPair(
  db: Database,
  companyId: string,
  brand: string,
  article: string,
): Promise<CachedPhotoForGeneration | null> {
  const cached = await loadCachedAvitoPhoto(db, companyId, avitoPhotoKey(brand, article));
  if (cached === null) return null;

  return {
    sha256: cached.row.sha256 ?? '',
    mime: (cached.row.storageKey?.endsWith('.png')
      ? 'image/png'
      : cached.row.storageKey?.endsWith('.webp')
        ? 'image/webp'
        : 'image/jpeg') as PhotoMime,
    size: cached.row.bytes ?? cached.bytes.length,
    source: cached.row.source ?? 'library',
    sourceUrl: cached.row.sourceUrl,
  };
}

/** Байты локального фото для публичного endpoint по company+sha. */
export async function getCachedAvitoPhotoBySha(
  db: Database,
  companyId: string,
  sha256: string,
): Promise<{ readonly bytes: Buffer; readonly mime: PhotoMime } | null> {
  const rows = await db
    .select()
    .from(avitoPhotoCache)
    .where(
      and(
        eq(avitoPhotoCache.companyId, companyId),
        eq(avitoPhotoCache.sha256, sha256),
        eq(avitoPhotoCache.status, 'found'),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (row === undefined || row.storageKey === null) return null;

  const bytes = readAvitoPhoto(row.storageKey);
  if (bytes === null) {
    await db.delete(avitoPhotoCache).where(eq(avitoPhotoCache.id, row.id));
    return null;
  }

  const mime: PhotoMime = row.storageKey.endsWith('.png')
    ? 'image/png'
    : row.storageKey.endsWith('.webp')
      ? 'image/webp'
      : 'image/jpeg';

  return { bytes, mime };
}

async function saveFound(
  db: Database,
  params: {
    readonly companyId: string;
    readonly key: AvitoPhotoKey;
    readonly body: Buffer;
    readonly mime: PhotoMime;
    readonly source: string;
    readonly sourceUrl: string | null;
    readonly sourceDomain?: string;
    readonly trust?: 'manufacturer' | 'supplier' | 'external';
    readonly reason?: string;
    /** sha после успешной загрузки в фотобиблиотеку: локальный файл не нужен. */
    readonly uploadedSha?: string;
    readonly now: Date;
  },
): Promise<{ readonly sha256: string; readonly source: string; readonly sourceUrl: string | null }> {
  const stored =
    params.uploadedSha === undefined
      ? writeAvitoPhoto(params.companyId, params.body, params.mime)
      : { sha256: params.uploadedSha, storageKey: null as string | null, bytes: null as number | null };
  const sourceDomain = params.sourceDomain ?? sourceDomainOf(params.sourceUrl);
  const trust = params.trust ?? trustForSource(params.source);

  await db
    .insert(avitoPhotoCache)
    .values({
      companyId: params.companyId,
      brandNorm: params.key.brandNorm,
      articleNorm: params.key.articleNorm,
      status: 'found',
      sha256: stored.sha256,
      storageKey: stored.storageKey,
      bytes: stored.bytes,
      source: params.source,
      sourceUrl: params.sourceUrl,
      sourceDomain,
      trust,
      ...(params.reason === undefined ? {} : { reason: params.reason }),
      fetchedAt: params.now,
      updatedAt: params.now,
    })
    .onConflictDoUpdate({
      target: [avitoPhotoCache.companyId, avitoPhotoCache.brandNorm, avitoPhotoCache.articleNorm],
      set: {
        status: 'found',
        sha256: stored.sha256,
        storageKey: stored.storageKey,
        bytes: stored.bytes,
        source: params.source,
        sourceUrl: params.sourceUrl,
        sourceDomain,
        trust,
        reason: params.reason ?? null,
        fetchedAt: params.now,
        updatedAt: params.now,
      },
    });

  return { sha256: stored.sha256, source: params.source, sourceUrl: params.sourceUrl };
}

async function saveNotFound(
  db: Database,
  params: {
    readonly companyId: string;
    readonly key: AvitoPhotoKey;
    readonly reason?: string;
    readonly now: Date;
  },
): Promise<void> {
  await db
    .insert(avitoPhotoCache)
    .values({
      companyId: params.companyId,
      brandNorm: params.key.brandNorm,
      articleNorm: params.key.articleNorm,
      status: 'not_found',
      ...(params.reason === undefined ? {} : { reason: params.reason }),
      fetchedAt: params.now,
      updatedAt: params.now,
    })
    .onConflictDoUpdate({
      target: [avitoPhotoCache.companyId, avitoPhotoCache.brandNorm, avitoPhotoCache.articleNorm],
      set: {
        status: 'not_found',
        sha256: null,
        storageKey: null,
        bytes: null,
        source: null,
        sourceUrl: null,
        sourceDomain: null,
        trust: null,
        reason: params.reason ?? null,
        fetchedAt: params.now,
        updatedAt: params.now,
      },
    });
}

export interface ResolveAvitoPhotoInput {
  readonly companyId: string;
  readonly brand: string;
  readonly article: string;
  readonly transport: PhotoHttpTransport;
  readonly providers?: readonly PhotoSupplierProvider[];
  readonly useSearchEngines?: boolean;
  readonly libraryTransport?: PhotoLibraryTransport;
  readonly now?: Date;
}

export type ResolveAvitoPhotoResult =
  | {
      readonly status: 'found';
      readonly sha256: string;
      readonly mime: PhotoMime;
      readonly bytes: number;
      readonly source: string;
      readonly sourceUrl: string | null;
      readonly sourceDomain: string | null;
      readonly trust: string | null;
      readonly cached: boolean;
      readonly uploaded: boolean;
      readonly captcha: boolean;
    }
  | {
      readonly status: 'not_found';
      readonly reason: 'cached' | 'no_source';
      readonly captcha: boolean;
      readonly attempts: readonly PhotoAttempt[];
    };

async function tryLibrary(
  db: Database,
  companyId: string,
  brand: string,
  article: string,
  transport: PhotoLibraryTransport,
): Promise<{ readonly body: Buffer; readonly mime: PhotoMime; readonly sha256: string } | null> {
  try {
    const bulk = await lookupPhotoMetadataBulk(db, companyId, transport, {
      items: [{ brand, article }],
    });
    const selection = selectLibraryPhotos({ brand, article }, bulk.items[0]);
    if (selection.status !== 'found' || selection.images.length === 0) return null;
    const image = selection.images[0]!;
    const fetched = await fetchPhotoImage(db, companyId, transport, image.sha256);
    return { body: fetched.body, mime: fetched.mime as PhotoMime, sha256: image.sha256 };
  } catch {
    return null;
  }
}

/**
 * Полный резолв фото пары: кеш → библиотека (если транспорт) → сайты поставщиков
 * → Google → Yandex. Отрицательный результат кешируется (TTL 7 дней).
 */
export async function resolveAvitoPhoto(
  db: Database,
  input: ResolveAvitoPhotoInput,
): Promise<ResolveAvitoPhotoResult> {
  const now = input.now ?? new Date();
  const key = avitoPhotoKey(input.brand, input.article);
  const existing = await loadCacheRow(db, input.companyId, key);

  if (existing !== null) {
    if (existing.status === 'found' && existing.storageKey === null && existing.sha256 !== null) {
      return {
        status: 'found',
        sha256: existing.sha256,
        mime: mimeFromUrl(existing.sourceUrl),
        bytes: existing.bytes ?? 0,
        source: existing.source ?? 'external',
        sourceUrl: existing.sourceUrl,
        sourceDomain: existing.sourceDomain,
        trust: existing.trust,
        cached: true,
        uploaded: true,
        captcha: false,
      };
    }
    if (existing.status === 'found' && existing.storageKey !== null) {
      const bytes = readAvitoPhoto(existing.storageKey);
      if (bytes === null) {
        await db.delete(avitoPhotoCache).where(eq(avitoPhotoCache.id, existing.id));
      } else {
        return {
          status: 'found',
          sha256: existing.sha256 ?? '',
          mime: (existing.storageKey.endsWith('.png')
            ? 'image/png'
            : existing.storageKey.endsWith('.webp')
              ? 'image/webp'
              : 'image/jpeg') as PhotoMime,
          bytes: existing.bytes ?? bytes.length,
          source: existing.source ?? 'library',
          sourceUrl: existing.sourceUrl,
          sourceDomain: existing.sourceDomain,
          trust: existing.trust,
          cached: true,
          uploaded: false,
          captcha: false,
        };
      }
    } else if (isFreshNegative(existing, now)) {
      return { status: 'not_found', reason: 'cached', captcha: false, attempts: [] };
    }
  }

  if (input.libraryTransport !== undefined) {
    const library = await tryLibrary(
      db,
      input.companyId,
      input.brand,
      input.article,
      input.libraryTransport,
    );
    if (library !== null) {
      const saved = await saveFound(db, {
        companyId: input.companyId,
        key,
        body: library.body,
        mime: library.mime,
        source: 'library',
        sourceUrl: `library:${library.sha256}`,
        sourceDomain: 'library',
        trust: 'external',
        uploadedSha: library.sha256,
        now,
      });
      return {
        status: 'found',
        sha256: saved.sha256,
        mime: library.mime,
        bytes: library.body.length,
        source: 'library',
        sourceUrl: `library:${library.sha256}`,
        sourceDomain: 'library',
        trust: 'external',
        cached: false,
        uploaded: true,
        captcha: false,
      };
    }
  }

  const providers = input.providers ?? createSupplierPhotoProviders();
  const search = await searchAvitoPhotos({
    brand: input.brand,
    article: input.article,
    transport: input.transport,
    providers,
    ...(input.useSearchEngines === undefined ? {} : { useSearchEngines: input.useSearchEngines }),
  });

  if (search.status === 'found') {
    const candidate = search.candidate;
    let uploadedSha: string | undefined;
    if (input.libraryTransport !== undefined) {
      try {
        const imported = await importPhotoToLibrary(db, input.companyId, input.libraryTransport, {
          brand: input.brand,
          article: input.article,
          sourceUrl: candidate.sourceUrl,
          sourceId: candidate.source,
          bytes: candidate.body,
        });
        uploadedSha = imported.sha256;
      } catch {
        uploadedSha = undefined;
      }
    }
    const sourceDomain = sourceDomainOf(candidate.sourceUrl);
    const trust = trustForSource(candidate.source);
    const saved = await saveFound(db, {
      companyId: input.companyId,
      key,
      body: candidate.body,
      mime: candidate.mime,
      source: candidate.source,
      sourceUrl: candidate.sourceUrl,
      sourceDomain,
      trust,
      ...(uploadedSha === undefined ? {} : { uploadedSha }),
      now,
    });
    return {
      status: 'found',
      sha256: saved.sha256,
      mime: candidate.mime,
      bytes: candidate.body.length,
      source: saved.source,
      sourceUrl: saved.sourceUrl,
      sourceDomain,
      trust,
      cached: false,
      uploaded: uploadedSha !== undefined,
      captcha: false,
    };
  }

  await saveNotFound(db, { companyId: input.companyId, key, reason: 'no_source', now });
  return { status: 'not_found', reason: 'no_source', captcha: search.captcha, attempts: search.attempts };
}

export interface FillAvitoPhotosInput {
  readonly companyId: string;
  readonly limit?: number;
  readonly pairs?: readonly { readonly brand: string; readonly article: string }[];
  readonly transport: PhotoHttpTransport;
  readonly providers?: readonly PhotoSupplierProvider[];
  readonly libraryTransport?: PhotoLibraryTransport;
  readonly useSearchEngines?: boolean;
  readonly rateLimitPerSecond?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: Date;
}

export interface FillAvitoPhotosResult {
  readonly attempted: number;
  readonly found: number;
  readonly notFound: number;
  readonly cachedSkipped: number;
  readonly errors: number;
  readonly captcha: number;
  readonly foundBySource: Readonly<Record<string, number>>;
  readonly limitReached: boolean;
}

/** Максимум пар, которые вообще просматриваются за один вызов fill (не 20k!). */
export const MAX_FILL_PAIRS = 200_000;
/** Предел сетевых попыток за один прогон fill (защита от долгого/дорогого прогона). */
export const MAX_FILL_ATTEMPTS_PER_RUN = 20_000;

export async function listPricePairs(
  db: Database,
  companyId: string,
  limit: number = MAX_FILL_PAIRS,
): Promise<{ readonly brand: string; readonly article: string }[]> {
  const rows = await db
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
    .groupBy(priceImportedOffers.brand, priceImportedOffers.article)
    .orderBy(desc(sql`max(${priceImportedOffers.priceKopecks})`))
    .limit(limit);

  return rows;
}

/** Пакетное заполнение кеша: лимит за прогон, rate-limit, идемпотентно/resumable. */
export async function fillAvitoPhotos(
  db: Database,
  input: FillAvitoPhotosInput,
): Promise<FillAvitoPhotosResult> {
  const limit = Math.max(1, Math.min(input.limit ?? 2_000, MAX_FILL_ATTEMPTS_PER_RUN));
  const pairs = input.pairs ?? (await listPricePairs(db, input.companyId));
  const sleep = input.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const delayMs = Math.ceil(1_000 / Math.max(1, Math.min(input.rateLimitPerSecond ?? 5, 20)));
  const now = input.now ?? new Date();
  // Общий rate-limit на все сетевые вызовы заполнения (страницы + картинки).
  let lastNetworkAt = 0;
  const limitedTransport: PhotoHttpTransport = {
    async fetch(request) {
      const wait = Math.max(0, delayMs - (Date.now() - lastNetworkAt));
      if (wait > 0) await sleep(wait);
      lastNetworkAt = Date.now();
      return input.transport.fetch(request);
    },
  };
  let attempted = 0;
  let found = 0;
  let notFound = 0;
  let cachedSkipped = 0;
  let errors = 0;
  let captcha = 0;
  const foundBySource: Record<string, number> = {};

  for (const pair of pairs) {
    if (attempted >= limit) {
      return { attempted, found, notFound, cachedSkipped, errors, captcha, foundBySource, limitReached: true };
    }
    let key;
    try {
      key = avitoPhotoKey(pair.brand, pair.article);
    } catch {
      continue;
    }
    const existing = await loadCacheRow(db, input.companyId, key);
    if (existing?.status === 'found' && (existing.storageKey === null || readAvitoPhoto(existing.storageKey) !== null)) {
      cachedSkipped += 1;
      continue;
    }
    if (existing !== null && isFreshNegative(existing, now)) {
      cachedSkipped += 1;
      continue;
    }

    attempted += 1;

    try {
      const result = await resolveAvitoPhoto(db, {
        companyId: input.companyId,
        brand: pair.brand,
        article: pair.article,
        transport: limitedTransport,
        ...(input.providers === undefined ? {} : { providers: input.providers }),
        ...(input.libraryTransport === undefined ? {} : { libraryTransport: input.libraryTransport }),
        ...(input.useSearchEngines === undefined ? {} : { useSearchEngines: input.useSearchEngines }),
        now,
      });
      if (result.status === 'found') {
        found += 1;
        foundBySource[result.source] = (foundBySource[result.source] ?? 0) + 1;
      } else {
        notFound += 1;
        if (result.captcha) captcha += 1;
      }
    } catch (error) {
      errors += 1;
      void error;
    }
  }

  return { attempted, found, notFound, cachedSkipped, errors, captcha, foundBySource, limitReached: false };
}

export type { PhotoHttpTransport, PhotoLibraryTransport };
