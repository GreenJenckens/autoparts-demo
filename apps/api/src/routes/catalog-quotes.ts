import { NotFoundError } from '@autopartsdemo/core';
import { can } from '@autopartsdemo/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { fapiClientFor } from '../lib/fapi-runtime.js';
import { requireDb } from '../lib/db.js';
import { supplierRegistry } from '../lib/suppliers.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireAuth } from '../plugins/auth.js';
import { requirePermission } from '../plugins/rbac.js';
import {
  getAnalogs,
  getQuote,
  listQuotes,
  runQuoteSearch,
  type OfferKind,
  type QuoteDeps,
  type QuoteFilters,
  type QuoteSort,
} from '../services/quotes.js';
import type { AppDeps } from '../types.js';

const paramsSchema = z.object({
  id: z.uuid('Некорректный идентификатор поиска'),
});

const createQuoteSchema = z
  .object({
    article: z.string().trim().min(1, 'Укажите артикул').max(256, 'Артикул слишком длинный'),
    brand: z.string().trim().max(256, 'Бренд слишком длинный').nullish(),
    exactOnly: z.boolean().optional(),
    profileId: z.uuid('Некорректный идентификатор профиля').optional(),
    requestId: z.uuid('requestId должен быть UUID').optional(),
  })
  .strict();

const historyQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1, 'limit от 1 до 50').max(50, 'limit от 1 до 50').default(20),
  })
  .strict();

const SORT_MODES = [
  'price_asc',
  'price_desc',
  'delivery_asc',
  'delivery_desc',
  'brand_asc',
] as const;

const KIND_MODES = ['original', 'analog'] as const;

/** `?brand=A&brand=B` и (для удобства) `?brand=A,B` → список брендов. */
function splitBrands(value: unknown): string[] | undefined {
  if (value === undefined) {
    return undefined;
  }

  const raw = Array.isArray(value) ? value : [value];
  const brands = raw.flatMap((item) => {
    if (typeof item !== 'string') {
      return [];
    }

    return item.split(',');
  });

  const trimmed = brands.map((brand) => brand.trim()).filter((brand) => brand.length > 0);

  return trimmed.length > 0 ? trimmed : undefined;
}

const filterQuerySchema = z
  .object({
    brand: z.preprocess(splitBrands, z.array(z.string().min(1).max(256)).optional()),
    minDeliveryDays: z.coerce.number().int().min(0).max(365).optional(),
    maxDeliveryDays: z.coerce.number().int().min(0).max(365).optional(),
    inStock: z
      .enum(['true', 'false', '1', '0'])
      .transform((value) => value === 'true' || value === '1')
      .optional(),
    minPrice: z.coerce.number().int().min(0).max(1_000_000_000_000).optional(),
    maxPrice: z.coerce.number().int().min(0).max(1_000_000_000_000).optional(),
    kind: z.enum(KIND_MODES).optional(),
    sort: z.enum(SORT_MODES).optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.minDeliveryDays === undefined ||
      value.maxDeliveryDays === undefined ||
      value.minDeliveryDays <= value.maxDeliveryDays,
    { message: 'minDeliveryDays не может быть больше maxDeliveryDays' },
  )
  .refine(
    (value) =>
      value.minPrice === undefined || value.maxPrice === undefined || value.minPrice <= value.maxPrice,
    { message: 'minPrice не может быть больше maxPrice' },
  );

function toQuoteFilters(
  input: z.infer<typeof filterQuerySchema>,
): QuoteFilters {
  return {
    brands: input.brand,
    minDeliveryDays: input.minDeliveryDays,
    maxDeliveryDays: input.maxDeliveryDays,
    inStock: input.inStock,
    minPriceKopecks: input.minPrice,
    maxPriceKopecks: input.maxPrice,
    kind: input.kind as OfferKind | undefined,
    sort: input.sort as QuoteSort | undefined,
  };
}

async function quoteDeps(deps: AppDeps, companyId: string): Promise<QuoteDeps> {
  return {
    db: requireDb(deps),
    suppliers: supplierRegistry(deps),
    // Per-company FAPI: секрет из integration_secrets (kind=fapi), fallback —
    // env/live/фейк в тестах. Без ключа клиент честно blocked_external.
    fapi: await fapiClientFor(deps, companyId),
  };
}

export async function catalogQuotesRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.post(
    '/catalog/quotes',
    { preHandler: requirePermission(deps, 'catalog:read') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const input = parseWithSchema(createQuoteSchema, request.body);

      const result = await runQuoteSearch(await quoteDeps(deps, auth.company.id), {
        companyId: auth.company.id,
        userId: auth.user.id,
        input: {
          article: input.article,
          brand: input.brand ?? undefined,
          exactOnly: input.exactOnly,
          profileId: input.profileId,
          requestId: input.requestId,
        },
        canSeePurchasePrice: can(auth.user.role, 'catalog:price_purchase'),
      });

      return reply.code(201).send(result);
    },
  );

  app.get(
    '/catalog/quotes',
    { preHandler: requirePermission(deps, 'catalog:read') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const query = parseWithSchema(historyQuerySchema, request.query);
      const items = await listQuotes(db, auth.company.id, query.limit);

      return reply.send({ items });
    },
  );

  app.get(
    '/catalog/quotes/:id',
    { preHandler: requirePermission(deps, 'catalog:read') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const { id } = parseWithSchema(paramsSchema, request.params);
      const filtersInput = parseWithSchema(filterQuerySchema, request.query);

      const result = await getQuote(await quoteDeps(deps, auth.company.id), {
        companyId: auth.company.id,
        searchId: id,
        filters: toQuoteFilters(filtersInput),
        canSeePurchasePrice: can(auth.user.role, 'catalog:price_purchase'),
      });

      if (result === null) {
        throw new NotFoundError('Поиск не найден');
      }

      return reply.send(result);
    },
  );

  app.post(
    '/catalog/quotes/:id/analogs',
    { preHandler: requirePermission(deps, 'catalog:read') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const { id } = parseWithSchema(paramsSchema, request.params);

      const result = await getAnalogs(await quoteDeps(deps, auth.company.id), {
        companyId: auth.company.id,
        searchId: id,
      });

      if (result === null) {
        throw new NotFoundError('Поиск не найден');
      }

      return reply.send(result);
    },
  );
}
