/** Публичный каталог сайта (этап 1b): FAPI-каталог, офферы, фото. */
import { AppError } from '@autopartsdemo/core';
import type { Database } from '@autopartsdemo/db';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';

import { requireDb } from '../lib/db.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireSiteCustomer, siteCompanyId } from '../plugins/site-auth.js';
import { fetchPhotoImage } from '../services/photo-library/client.js';
import { createFetchPhotoTransport } from '../services/photo-library/transport.js';
import {
  getSiteManufacturers,
  getSiteModels,
  getSiteModifications,
  getSiteParts,
  getSiteTree,
} from '../services/site-catalog.js';
import { loadSiteOffers } from '../services/site-offers-v3.js';
import type { AppDeps } from '../types.js';

const positiveId = z.coerce.number().int().positive('id должен быть целым > 0');
const catalogQuerySchema = z
  .object({ mfi: positiveId.optional(), mi: positiveId.optional() })
  .strict();
const partsQuerySchema = z
  .object({ nodei: positiveId, modi: positiveId })
  .strict();
const offerQuerySchema = z
  .object({
    brand: z.string().trim().min(1).max(120),
    article: z.string().trim().min(1).max(240),
  })
  .strict();
const searchQuerySchema = z
  .object({
    brand: z.string().trim().max(120).optional(),
    article: z.string().trim().min(1).max(240),
  })
  .strict();
const brandsQuerySchema = z
  .object({
    article: z.string().trim().min(1).max(240),
  })
  .strict();
const photoParamsSchema = z.object({
  sha256: z.string().regex(/^[a-f0-9]{64}$/u, 'Некорректный sha256'),
});

const BRAND_HINTS_LIMIT = 30;

/** 30 запросов/мин на покупателя (fallback IP для анонимных запросов). */
function siteRateLimit(): { max: number; timeWindow: string; keyGenerator: (request: FastifyRequest) => string } {
  return {
    max: 30,
    timeWindow: '1 minute',
    keyGenerator: (request) => request.siteCustomer?.id ?? request.ip,
  };
}

/**
 * Грузит публичные офферы для маршрутов поиска. `brand` необязателен: пустая
 * строка/пробелы означают поиск по всем брендам (ключ без brand).
 */
function loadPublicOffers(
  deps: AppDeps,
  db: Database,
  companyId: string,
  query: { article: string; brand?: string },
): ReturnType<typeof loadSiteOffers> {
  const brand = query.brand?.trim() ?? '';

  return loadSiteOffers({
    db,
    companyId,
    ...(brand.length === 0 ? {} : { brand }),
    article: query.article,
    ...(deps.suppliers === undefined ? {} : { suppliers: deps.suppliers }),
    ...(deps.photoLibraryTransport === undefined
      ? {}
      : { photoLibraryTransport: deps.photoLibraryTransport }),
  });
}

function offerDto(result: Awaited<ReturnType<typeof loadSiteOffers>>): {
  availability: 'in_stock' | 'order' | 'unknown';
  partial?: true;
  offers: Array<{
    brand: string;
    article: string;
    name: string;
    retailPriceKopecks: number;
    quantity: number;
    deliveryDays: number;
    isOriginal: boolean;
  }>;
  photo: { sha256: string; mime: string } | null;
  yandexUrl: string;
  fetchedAt: string;
} {
  return {
    availability: result.availability,
    ...(result.partial === true ? { partial: true } : {}),
    offers: result.offers.map((offer) => ({
      brand: offer.brand,
      article: offer.article,
      name: offer.name,
      retailPriceKopecks: offer.retailPriceKopecks,
      quantity: offer.quantity,
      deliveryDays: offer.deliveryDays,
      isOriginal: offer.isOriginal,
    })),
    photo: result.photo === null ? null : { sha256: result.photo.sha256, mime: result.photo.mime },
    yandexUrl: result.yandexUrl,
    fetchedAt: result.fetchedAt,
  };
}

export interface SiteBrandHint {
  brand: string;
  count: number;
  minRetailPriceKopecks: number;
}

/**
 * Подсказки брендов из публичных офферов: регистронезависимый dedupe
 * (сохраняется первое написание), count — число офферов, минимальная розничная
 * цена. Сортировка: count desc, цена asc, brand.localeCompare('ru'); лимит 30.
 */
export function brandHintsFromOffers(
  offers: ReadonlyArray<{ brand: string; retailPriceKopecks: number }>,
): SiteBrandHint[] {
  const byKey = new Map<string, SiteBrandHint>();

  for (const offer of offers) {
    const brand = offer.brand.normalize('NFC').trim();
    if (brand.length === 0) continue;
    const key = brand.toUpperCase();
    const existing = byKey.get(key);

    if (existing === undefined) {
      byKey.set(key, { brand, count: 1, minRetailPriceKopecks: offer.retailPriceKopecks });
      continue;
    }

    existing.count += 1;
    if (offer.retailPriceKopecks < existing.minRetailPriceKopecks) {
      existing.minRetailPriceKopecks = offer.retailPriceKopecks;
    }
  }

  return [...byKey.values()]
    .sort(
      (a, b) =>
        b.count - a.count ||
        a.minRetailPriceKopecks - b.minRetailPriceKopecks ||
        a.brand.localeCompare(b.brand, 'ru'),
    )
    .slice(0, BRAND_HINTS_LIMIT);
}

export async function siteCatalogRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get(
    '/catalog/makes',
    { config: { rateLimit: siteRateLimit() } },
    async (request, reply) => {
      requireSiteCustomer(request);
      const db = requireDb(deps);
      const companyId = siteCompanyId(deps);
      const items = await getSiteManufacturers(deps, db, companyId);

      return reply.send({ items: items.map((item) => ({ id: item.id, name: item.name })) });
    },
  );

  app.get(
    '/catalog/models',
    { config: { rateLimit: siteRateLimit() } },
    async (request, reply) => {
      requireSiteCustomer(request);
      const db = requireDb(deps);
      const companyId = siteCompanyId(deps);
      const query = parseWithSchema(catalogQuerySchema, request.query);
      if (query.mfi === undefined) throw new AppError('VALIDATION_ERROR', 'Укажите mfi', 400);
      const items = await getSiteModels(deps, db, companyId, query.mfi);

      return reply.send({ items });
    },
  );

  app.get(
    '/catalog/modifications',
    { config: { rateLimit: siteRateLimit() } },
    async (request, reply) => {
      requireSiteCustomer(request);
      const db = requireDb(deps);
      const companyId = siteCompanyId(deps);
      const query = parseWithSchema(catalogQuerySchema, request.query);
      if (query.mi === undefined) throw new AppError('VALIDATION_ERROR', 'Укажите mi', 400);
      const items = await getSiteModifications(deps, db, companyId, query.mi);

      return reply.send({ items });
    },
  );

  app.get(
    '/catalog/tree',
    { config: { rateLimit: siteRateLimit() } },
    async (request, reply) => {
      requireSiteCustomer(request);
      const db = requireDb(deps);
      const companyId = siteCompanyId(deps);
      const query = parseWithSchema(catalogQuerySchema, request.query);
      if (query.mi === undefined) throw new AppError('VALIDATION_ERROR', 'Укажите mi', 400);
      const items = await getSiteTree(deps, db, companyId, query.mi);

      return reply.send({ items });
    },
  );

  app.get(
    '/catalog/parts',
    { config: { rateLimit: siteRateLimit() } },
    async (request, reply) => {
      requireSiteCustomer(request);
      const db = requireDb(deps);
      const companyId = siteCompanyId(deps);
      const query = parseWithSchema(partsQuerySchema, request.query);
      const items = await getSiteParts(deps, db, companyId, query.nodei, query.modi);

      return reply.send({ items });
    },
  );

  app.get(
    '/catalog/offers',
    { config: { rateLimit: siteRateLimit() } },
    async (request, reply) => {
      const customer = requireSiteCustomer(request);
      void customer;
      const db = requireDb(deps);
      const companyId = siteCompanyId(deps);
      const query = parseWithSchema(offerQuerySchema, request.query);
      const result = await loadPublicOffers(deps, db, companyId, query);

      return reply.send(offerDto(result));
    },
  );

  // Публичный поиск: гость и покупатель, только публичный DTO (без закупок/поставщиков).
  app.get(
    '/catalog/search',
    { config: { rateLimit: siteRateLimit() } },
    async (request, reply) => {
      const db = requireDb(deps);
      const companyId = siteCompanyId(deps);
      const query = parseWithSchema(searchQuerySchema, request.query);
      const result = await loadPublicOffers(deps, db, companyId, query);

      return reply.send(offerDto(result));
    },
  );

  // Публичные подсказки брендов для поисковой строки; источник — те же публичные офферы.
  app.get(
    '/catalog/brands',
    { config: { rateLimit: siteRateLimit() } },
    async (request, reply) => {
      const db = requireDb(deps);
      const companyId = siteCompanyId(deps);
      const query = parseWithSchema(brandsQuerySchema, request.query);
      const result = await loadPublicOffers(deps, db, companyId, { article: query.article });

      return reply.send({ items: brandHintsFromOffers(result.offers) });
    },
  );

  app.get(
    '/photos/:sha256',
    { config: { rateLimit: siteRateLimit() } },
    async (request, reply) => {
      requireSiteCustomer(request);
      const db = requireDb(deps);
      const companyId = siteCompanyId(deps);
      const { sha256 } = parseWithSchema(photoParamsSchema, request.params);

      try {
        const image = await fetchPhotoImage(
          db,
          companyId,
          deps.photoLibraryTransport ?? createFetchPhotoTransport(),
          sha256,
        );

        return reply
          .type(image.mime)
          .header('content-length', String(image.body.length))
          .header('cache-control', 'private, no-store, max-age=0')
          .header('x-content-type-options', 'nosniff')
          .header('content-security-policy', "default-src 'none'; sandbox")
          .header('referrer-policy', 'no-referrer')
          .send(image.body);
      } catch (error) {
        const status = error instanceof AppError ? error.statusCode : 503;
        return reply.code(status === 404 ? 404 : 503).send();
      }
    },
  );
}
