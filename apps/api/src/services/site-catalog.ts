/**
 * Публичный каталог сайта (этап 1b): FAPI manufacturers/models/modifications/tree/
 * products с кэшем site_catalog_cache, дневным бюджетом кредитов и DTO без
 * поставщиков/закупочных цен. Ключ FAPI — integration_secrets kind='fapi'.
 */
import { AppError } from '@autopartsdemo/core';
import type { Database } from '@autopartsdemo/db';
import { siteCatalogCache } from '@autopartsdemo/db';
import {
  FAPI_CATALOG_CREDITS,
  createFapiCatalogClient,
  type FapiCatalogClient,
  type FapiCatalogResult,
} from '@autopartsdemo/integrations';
import { and, eq, gt, sql } from 'drizzle-orm';

import { getSecret } from './integration-secrets.js';
import type { AppDeps } from '../types.js';

export const SITE_CATALOG_NOT_CONFIGURED = 'SITE_CATALOG_NOT_CONFIGURED';
export const SITE_CATALOG_LIMIT = 'SITE_CATALOG_LIMIT';
export const SITE_CATALOG_UNAVAILABLE = 'SITE_CATALOG_UNAVAILABLE';

export const SITE_CATALOG_TTL_MS = {
  manufacturers: 30 * 24 * 60 * 60 * 1_000,
  models: 30 * 24 * 60 * 60 * 1_000,
  modifications: 30 * 24 * 60 * 60 * 1_000,
  tree: 30 * 24 * 60 * 60 * 1_000,
  parts: 7 * 24 * 60 * 60 * 1_000,
} as const;

export type SiteCatalogKind = keyof typeof SITE_CATALOG_TTL_MS;

export interface SiteCatalogManufacturer {
  readonly id: number;
  readonly name: string;
  /** Индекс строки в FAPI (`i`): productList.mfi ссылается на него. */
  readonly indexId: number;
}
export interface SiteCatalogModel {
  readonly id: number;
  readonly name: string;
  readonly fullName: string;
}
export interface SiteCatalogModification {
  readonly id: number;
  readonly name: string;
  readonly fullName: string;
}
export interface SiteCatalogTreeNode {
  readonly id: number;
  readonly name: string;
  readonly parentId: number | null;
  readonly leaf: boolean;
}
export interface SiteCatalogPart {
  readonly article: string;
  readonly name: string;
  readonly brand: string;
  readonly kind: 'oem' | 'aftermarket' | 'unknown';
}

const FAPI_SECRET_KEY = 'fapi';
const FAPI_SECRET_ID = 'fapi';
const DEFAULT_DAILY_CREDITS = 2_000;

/** Дневной бюджет кредитов FAPI для публичного каталога. */
export function siteFapiDailyCredits(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env['SITE_FAPI_DAILY_CREDITS']?.trim() ?? '';
  if (!/^\d{1,7}$/u.test(raw)) return DEFAULT_DAILY_CREDITS;
  const value = Number.parseInt(raw, 10);

  return value >= 1 && value <= 10_000_000 ? value : DEFAULT_DAILY_CREDITS;
}

function startOfUtcDay(now: Date = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

async function resolveCatalogClient(
  deps: AppDeps,
  db: Database,
  companyId: string,
): Promise<FapiCatalogClient> {
  if (deps.fapiCatalog !== undefined) return deps.fapiCatalog;

  const secret = await getSecret(db, {
    companyId,
    kind: FAPI_SECRET_KEY,
    integrationId: FAPI_SECRET_ID,
  });
  const apiKey = typeof secret?.['apiKey'] === 'string' ? secret['apiKey'].trim() : '';
  if (apiKey.length === 0) {
    throw new AppError(SITE_CATALOG_NOT_CONFIGURED, 'FAPI каталог не настроен', 503);
  }

  return createFapiCatalogClient({ apiKey });
}

async function creditsSpentToday(db: Database, companyId: string): Promise<number> {
  const rows = await db
    .select({ total: sql<number>`coalesce(sum(${siteCatalogCache.creditsSpent}), 0)::int` })
    .from(siteCatalogCache)
    .where(
      and(
        eq(siteCatalogCache.companyId, companyId),
        gt(siteCatalogCache.fetchedAt, startOfUtcDay()),
      ),
    );

  return rows[0]?.total ?? 0;
}

function unavailable(message = 'Каталог временно недоступен'): AppError {
  return new AppError(SITE_CATALOG_UNAVAILABLE, message, 503);
}

interface CachedPayload<T> {
  readonly items: T;
}

/**
 * Cache-first FAPI-вызов с TTL и проверкой дневного бюджета ДО платного запроса.
 * Cache-hit не создаёт клиент и не тратит кредиты.
 */
async function cachedCall<T>(
  deps: AppDeps,
  db: Database,
  companyId: string,
  params: {
    readonly kind: SiteCatalogKind;
    readonly cacheKey: string;
    readonly costs: number;
    readonly loader: (client: FapiCatalogClient) => Promise<FapiCatalogResult<T>>;
  },
): Promise<T> {
  const cachedRows = await db
    .select({ payload: siteCatalogCache.payload })
    .from(siteCatalogCache)
    .where(
      and(
        eq(siteCatalogCache.companyId, companyId),
        eq(siteCatalogCache.kind, params.kind),
        eq(siteCatalogCache.cacheKey, params.cacheKey),
        gt(siteCatalogCache.expiresAt, new Date()),
      ),
    )
    .limit(1);
  const cached = cachedRows[0];
  if (cached !== undefined) {
    return (cached.payload as unknown as CachedPayload<T>).items;
  }

  const budget = siteFapiDailyCredits();
  const spent = await creditsSpentToday(db, companyId);
  if (spent + params.costs > budget) {
    throw new AppError(SITE_CATALOG_LIMIT, 'Дневной лимит каталога исчерпан', 503);
  }

  const client = await resolveCatalogClient(deps, db, companyId);
  const result = await params.loader(client);
  if (result.status !== 'ok') {
    throw unavailable('Каталог временно недоступен');
  }

  const now = new Date();
  const expiresAt = new Date(now.getTime() + SITE_CATALOG_TTL_MS[params.kind]);
  const payload = { items: result.items };
  await db
    .insert(siteCatalogCache)
    .values({
      companyId,
      kind: params.kind,
      cacheKey: params.cacheKey,
      payload: payload as unknown as Record<string, unknown>,
      creditsSpent: result.creditsSpent,
      fetchedAt: now,
      expiresAt,
    })
    .onConflictDoUpdate({
      target: [siteCatalogCache.companyId, siteCatalogCache.kind, siteCatalogCache.cacheKey],
      set: {
        payload: payload as unknown as Record<string, unknown>,
        creditsSpent: result.creditsSpent,
        fetchedAt: now,
        expiresAt,
      },
    });

  return result.items;
}

export async function getSiteManufacturers(
  deps: AppDeps,
  db: Database,
  companyId: string,
): Promise<readonly SiteCatalogManufacturer[]> {
  return cachedCall(deps, db, companyId, {
    kind: 'manufacturers',
    cacheKey: 'all',
    costs: FAPI_CATALOG_CREDITS.manufacturers,
    loader: (client) => client.manufacturers(),
  });
}

export async function getSiteModels(
  deps: AppDeps,
  db: Database,
  companyId: string,
  mfi: number,
): Promise<readonly SiteCatalogModel[]> {
  return cachedCall(deps, db, companyId, {
    kind: 'models',
    cacheKey: `mfi=${mfi}`,
    costs: FAPI_CATALOG_CREDITS.models,
    loader: (client) => client.models(mfi),
  });
}

export async function getSiteModifications(
  deps: AppDeps,
  db: Database,
  companyId: string,
  mi: number,
): Promise<readonly SiteCatalogModification[]> {
  return cachedCall(deps, db, companyId, {
    kind: 'modifications',
    cacheKey: `mi=${mi}`,
    costs: FAPI_CATALOG_CREDITS.modifications,
    loader: (client) => client.modifications(mi),
  });
}

export async function getSiteTree(
  deps: AppDeps,
  db: Database,
  companyId: string,
  mi: number,
): Promise<readonly SiteCatalogTreeNode[]> {
  const items = await cachedCall(deps, db, companyId, {
    kind: 'tree',
    cacheKey: `mi=${mi}`,
    costs: FAPI_CATALOG_CREDITS.tree,
    loader: (client) => client.tree(mi),
  });
  const parentIds = new Set(items.map((item) => item.parentId).filter((id): id is number => id !== null));

  return items.map((item) => ({
    id: item.id,
    name: item.name,
    parentId: item.parentId,
    leaf: !parentIds.has(item.id),
  }));
}

async function getSitePartManufacturers(
  deps: AppDeps,
  db: Database,
  companyId: string,
): Promise<readonly SiteCatalogManufacturer[]> {
  return cachedCall(deps, db, companyId, {
    kind: 'manufacturers',
    cacheKey: 'parts',
    costs: FAPI_CATALOG_CREDITS.partManufacturers,
    loader: (client) => client.partManufacturers(),
  });
}

export async function getSiteParts(
  deps: AppDeps,
  db: Database,
  companyId: string,
  nodei: number,
  modi: number,
): Promise<readonly SiteCatalogPart[]> {
  const parts = await cachedCall(deps, db, companyId, {
    kind: 'parts',
    cacheKey: `nodei=${nodei}|modi=${modi}`,
    costs: FAPI_CATALOG_CREDITS.products,
    loader: (client) => client.products(nodei, modi),
  });
  const manufacturers = await getSitePartManufacturers(deps, db, companyId);
  const byId = new Map<number, string>();
  for (const manufacturer of manufacturers) {
    byId.set(manufacturer.id, manufacturer.name);
    byId.set(manufacturer.indexId, manufacturer.name);
  }

  return parts.map((part) => ({
    article: part.article,
    name: part.name,
    brand: byId.get(part.manufacturerId) ?? '',
    kind: part.kind,
  }));
}
