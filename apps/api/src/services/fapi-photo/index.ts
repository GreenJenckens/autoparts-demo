/**
 * Платное фото FAPI (imageList, 50 кредитов) для «Проценки».
 *
 * Кеш: fapi_photo_cache (company+brand_norm+article_norm) + JPEG в
 * var/fapi-photos. Cache-hit не тратит кредит. Платный запрос выполняется
 * только при POST с confirmCredits=true; автоматических ретраев нет.
 * mfi (manufacturer DBI) берётся из уже полученного analogList: fapi_cache
 * payload или raw совпавшего quote_offer. Новый платный analogList не вызываем.
 */
import type { Database } from '@autopartsdemo/db';
import {
  fapiCache,
  fapiPhotoCache,
  quoteOffers,
  quoteSearches,
} from '@autopartsdemo/db';
import { and, desc, eq } from 'drizzle-orm';

import { AppError, ValidationError } from '@autopartsdemo/core';
import {
  FAPI_IMAGE_CREDIT_COST,
  type FapiClient,
  type FapiImageResult,
} from '@autopartsdemo/integrations';

import { isUniqueViolation } from '../../lib/db.js';
import { writeAudit } from '../audit.js';
import {
  readFapiPhoto,
  writeFapiPhoto,
} from './storage.js';

export interface FapiPhotoKey {
  readonly brandNorm: string;
  readonly articleNorm: string;
}

export interface FapiPhotoDto {
  readonly status: 'ok';
  readonly url: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly cached: boolean;
  readonly creditsSpent: number;
}

export interface FapiPhotoCached {
  readonly row: typeof fapiPhotoCache.$inferSelect;
  readonly bytes: Buffer;
}

const inflight = new Map<string, Promise<FapiPhotoDto>>();

function photoUrl(brand: string, article: string): string {
  return `/api/v1/catalog/fapi/photos/${encodeURIComponent(brand)}/${encodeURIComponent(article)}`;
}

function normalizePart(value: string): string {
  return value.normalize('NFC').toUpperCase().replace(/[^\p{L}\p{N}]/gu, '');
}

export function fapiPhotoKey(brand: string, article: string): FapiPhotoKey {
  const brandText = typeof brand === 'string' ? brand.normalize('NFC').trim() : '';
  const articleText = typeof article === 'string' ? article.normalize('NFC').trim() : '';
  if (brandText.length === 0 || brandText.length > 200 || /[\u0000-\u001f\u007f]/u.test(brandText)) {
    throw new ValidationError('Бренд: непустая строка до 200 символов');
  }
  if (
    articleText.length === 0 ||
    articleText.length > 200 ||
    /[\u0000-\u001f\u007f]/u.test(articleText)
  ) {
    throw new ValidationError('Артикул: непустая строка до 200 символов');
  }
  const brandNorm = normalizePart(brandText);
  const articleNorm = normalizePart(articleText);
  if (brandNorm.length === 0 || articleNorm.length === 0) {
    throw new ValidationError('Бренд и артикул должны содержать буквы или цифры');
  }

  return { brandNorm, articleNorm };
}

async function loadCachedPhoto(
  db: Database,
  companyId: string,
  key: FapiPhotoKey,
): Promise<FapiPhotoCached | null> {
  const rows = await db
    .select()
    .from(fapiPhotoCache)
    .where(
      and(
        eq(fapiPhotoCache.companyId, companyId),
        eq(fapiPhotoCache.brandNorm, key.brandNorm),
        eq(fapiPhotoCache.articleNorm, key.articleNorm),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (row === undefined) return null;
  const bytes = readFapiPhoto(row.storageKey);
  if (bytes === null) {
    // Файл потерян (диск/sweep): строку не считаем валидным кешем.
    await db.delete(fapiPhotoCache).where(eq(fapiPhotoCache.id, row.id));
    return null;
  }

  return { row, bytes };
}

function partMatches(
  part: { readonly brand?: unknown; readonly articleNormalized?: unknown; readonly manufacturerDbi?: unknown },
  brandInput: string,
  articleInput: string,
): string | null {
  if (typeof part.manufacturerDbi !== 'string' || part.manufacturerDbi.length === 0) return null;
  const branchBrand = typeof part.brand === 'string' ? normalizePart(part.brand) : '';
  const branchArticle =
    typeof part.articleNormalized === 'string' ? normalizePart(part.articleNormalized) : '';
  const requestedBrand = normalizePart(brandInput);
  const requestedArticle = normalizePart(articleInput);
  if (branchArticle !== requestedArticle) return null;
  if (branchBrand.length === 0 || branchBrand === requestedBrand) return part.manufacturerDbi;

  return null;
}

/**
 * mfi из уже оплаченного analogList: fapi_cache payload (свежие ответы) или
 * raw совпавшего quote_offer. Платных вызовов не делает.
 */
export async function findManufacturerDbi(
  db: Database,
  params: { readonly companyId: string; readonly brand: string; readonly article: string },
): Promise<string | null> {
  const cacheRows = await db
    .select({ payload: fapiCache.payload })
    .from(fapiCache)
    .where(eq(fapiCache.companyId, params.companyId))
    .orderBy(desc(fapiCache.fetchedAt))
    .limit(30);

  for (const row of cacheRows) {
    const payload = row.payload;
    for (const key of ['analogs', 'sourceProducts'] as const) {
      const parts = payload[key];
      if (!Array.isArray(parts)) continue;
      for (const part of parts) {
        if (typeof part !== 'object' || part === null) continue;
        const manufacturerDbi = partMatches(
          part as {
            brand?: unknown;
            articleNormalized?: unknown;
            manufacturerDbi?: unknown;
          },
          params.brand,
          params.article,
        );
        if (manufacturerDbi !== null) return manufacturerDbi;
      }
    }
  }

  const offerRows = await db
    .select({ brand: quoteOffers.brand, article: quoteOffers.article, raw: quoteOffers.raw })
    .from(quoteOffers)
    .innerJoin(quoteSearches, eq(quoteSearches.id, quoteOffers.searchId))
    .where(eq(quoteSearches.companyId, params.companyId))
    .orderBy(desc(quoteOffers.createdAt))
    .limit(200);
  for (const row of offerRows) {
    const raw = row.raw;
    if (raw === null) continue;
    if (
      normalizePart(row.brand) === normalizePart(params.brand) &&
      normalizePart(row.article) === normalizePart(params.article) &&
      typeof raw['manufacturerDbi'] === 'string' &&
      raw['manufacturerDbi'].length > 0
    ) {
      return raw['manufacturerDbi'];
    }
  }

  return null;
}

async function auditPhoto(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly brand: string;
    readonly article: string;
    readonly action: 'fapi.photo_requested' | 'fapi.photo_served';
    readonly cached: boolean;
    readonly creditsSpent?: number;
    readonly sha256?: string;
    readonly bytes?: number;
    readonly result?: string;
  },
): Promise<void> {
  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action: params.action,
    entity: 'fapi_photo',
    entityId: null,
    metadata: {
      brand: params.brand,
      article: params.article,
      cached: params.cached,
      ...(params.creditsSpent === undefined ? {} : { creditsSpent: params.creditsSpent }),
      ...(params.sha256 === undefined ? {} : { sha256: params.sha256 }),
      ...(params.bytes === undefined ? {} : { bytes: params.bytes }),
      ...(params.result === undefined ? {} : { result: params.result }),
    },
  });
}

/** GET-кеш: если фото нет — null (route отдаёт 404 not_fetched). */
export async function getCachedFapiPhoto(
  db: Database,
  params: { readonly companyId: string; readonly userId: string; readonly brand: string; readonly article: string },
): Promise<{ readonly bytes: Buffer; readonly row: typeof fapiPhotoCache.$inferSelect } | null> {
  const key = fapiPhotoKey(params.brand, params.article);
  const cached = await loadCachedPhoto(db, params.companyId, key);
  if (cached === null) return null;

  await auditPhoto(db, {
    companyId: params.companyId,
    userId: params.userId,
    brand: params.brand,
    article: params.article,
    action: 'fapi.photo_served',
    cached: true,
    sha256: cached.row.sha256,
    bytes: cached.row.bytes,
  });

  return { bytes: cached.bytes, row: cached.row };
}

async function performRequest(
  db: Database,
  fapi: FapiClient,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly brand: string;
    readonly article: string;
  },
  key: FapiPhotoKey,
): Promise<FapiPhotoDto> {
  const manufacturerDbi = await findManufacturerDbi(db, params);
  if (manufacturerDbi === null) {
    throw new AppError(
      'FAPI_MANUFACTURER_UNKNOWN',
      'Не найден DBI производителя FAPI: сначала выполните поиск аналогов; платный analogList для фото не запрашивается',
      409,
    );
  }

  const creditsBefore = fapi.stats().creditsSpent;
  let result: FapiImageResult;
  try {
    result = await fapi.fetchImage({
      manufacturerDbi,
      article: params.article,
      width: 800,
    });
  } catch {
    result = {
      status: 'error',
      reason: 'FAPI imageList завершился ошибкой',
      creditsSpent: creditsBefore,
      billableOutcomeUnknown: true,
    };
  }
  const creditsAfter = fapi.stats().creditsSpent;
  const creditsSpent =
    result.status === 'ok' ? FAPI_IMAGE_CREDIT_COST : Math.max(0, creditsAfter - creditsBefore);

  if (result.status !== 'ok') {
    await auditPhoto(db, {
      companyId: params.companyId,
      userId: params.userId,
      brand: params.brand,
      article: params.article,
      action: 'fapi.photo_requested',
      cached: false,
      creditsSpent,
      result: result.status,
    });

    if (result.status === 'payment_required') {
      throw new AppError('FAPI_CREDITS_REQUIRED', 'FAPI требует кредиты для запроса фото', 402);
    }
    if (result.status === 'not_found') {
      throw new AppError('FAPI_PHOTO_NOT_FOUND', 'У FAPI нет фото для этой детали', 404);
    }
    throw new AppError(
      'FAPI_PHOTO_UNAVAILABLE',
      result.status === 'blocked_external'
        ? 'FAPI недоступен для запроса фото (ключ/лицензия/сеть)'
        : `FAPI не отдал фото: ${result.reason}`,
      503,
    );
  }

  const stored = writeFapiPhoto(params.companyId, result.bytes);

  try {
    await db.insert(fapiPhotoCache).values({
      companyId: params.companyId,
      brandNorm: key.brandNorm,
      articleNorm: key.articleNorm,
      manufacturerDbi,
      sha256: stored.sha256,
      storageKey: stored.storageKey,
      bytes: stored.bytes,
      fetchedAt: new Date(),
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    // Конкурент/ретрай уже сохранил кэш: фото уже оплачено этим запросом.
    const cached = await loadCachedPhoto(db, params.companyId, key);
    if (cached === null) throw error;
    await auditPhoto(db, {
      companyId: params.companyId,
      userId: params.userId,
      brand: params.brand,
      article: params.article,
      action: 'fapi.photo_requested',
      cached: true,
      creditsSpent,
      sha256: cached.row.sha256,
      bytes: cached.row.bytes,
      result: 'deduplicated',
    });

    return {
      status: 'ok',
      url: photoUrl(params.brand, params.article),
      sha256: cached.row.sha256,
      bytes: cached.row.bytes,
      cached: true,
      creditsSpent,
    };
  }

  await auditPhoto(db, {
    companyId: params.companyId,
    userId: params.userId,
    brand: params.brand,
    article: params.article,
    action: 'fapi.photo_requested',
    cached: false,
    creditsSpent,
    sha256: stored.sha256,
    bytes: stored.bytes,
    result: 'ok',
  });

  return {
    status: 'ok',
    url: photoUrl(params.brand, params.article),
    sha256: stored.sha256,
    bytes: stored.bytes,
    cached: false,
    creditsSpent,
  };
}

/** POST: cache hit бесплатен; иначе один платный запрос после confirmCredits. */
export async function requestFapiPhoto(
  db: Database,
  fapi: FapiClient,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly brand: string;
    readonly article: string;
    readonly confirmCredits: boolean;
  },
): Promise<FapiPhotoDto> {
  if (params.confirmCredits !== true) {
    throw new ValidationError('Подтвердите списание 50 кредитов FAPI (confirmCredits=true)');
  }
  const key = fapiPhotoKey(params.brand, params.article);
  const cached = await loadCachedPhoto(db, params.companyId, key);
  if (cached !== null) {
    await auditPhoto(db, {
      companyId: params.companyId,
      userId: params.userId,
      brand: params.brand,
      article: params.article,
      action: 'fapi.photo_served',
      cached: true,
      sha256: cached.row.sha256,
      bytes: cached.row.bytes,
    });

    return {
      status: 'ok',
      url: photoUrl(params.brand, params.article),
      sha256: cached.row.sha256,
      bytes: cached.row.bytes,
      cached: true,
      creditsSpent: 0,
    };
  }

  const lockKey = `${params.companyId}:${key.brandNorm}:${key.articleNorm}`;
  if (inflight.has(lockKey)) {
    throw new AppError('FAPI_PHOTO_IN_PROGRESS', 'Фото FAPI уже запрашивается', 409);
  }
  const promise = performRequest(db, fapi, params, key);
  inflight.set(lockKey, promise);
  try {
    return await promise;
  } finally {
    inflight.delete(lockKey);
  }
}
