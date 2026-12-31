/**
 * FAPI Catalog API (`catalogList/dt/...`): справочники для каталога сайта.
 * Каждый метод — отдельный платный GET по прайсу FAPI; ошибка/таймаут/битый JSON
 * отдаются как `status:'error'` с creditsSpent=0 и безопасным текстом без ключа.
 */

import type { HttpTransport } from '../http';
import { createHttpTransport } from '../http';
import { buildUrl, fetchJson, isRecord, readArray, readText } from '../suppliers/shared';

export const FAPI_CATALOG_BASE_URL = 'https://fapi.iisis.ru/fapi/v2/';
export const FAPI_CATALOG_CREDITS = {
  manufacturers: 3,
  partManufacturers: 3,
  models: 8,
  modifications: 8,
  tree: 8,
  products: 8,
} as const;

const CATALOG_TIMEOUT_MS = 15_000;
const CATALOG_MAX_BYTES = 4 * 1024 * 1024;

export type FapiCatalogResult<T> =
  | { readonly status: 'ok'; readonly items: T; readonly creditsSpent: number }
  | { readonly status: 'error'; readonly message: string; readonly creditsSpent: 0 };

export interface FapiCatalogClient {
  manufacturers(): Promise<FapiCatalogResult<readonly { id: number; name: string; indexId: number }[]>>;
  partManufacturers(): Promise<FapiCatalogResult<readonly { id: number; name: string; indexId: number }[]>>;
  models(mfi: number): Promise<FapiCatalogResult<readonly { id: number; name: string; fullName: string }[]>>;
  modifications(mi: number): Promise<FapiCatalogResult<readonly { id: number; name: string; fullName: string }[]>>;
  tree(mi: number): Promise<FapiCatalogResult<readonly { id: number; name: string; parentId: number | null }[]>>;
  products(
    nodei: number,
    modi: number,
  ): Promise<FapiCatalogResult<readonly { article: string; name: string; manufacturerId: number; kind: 'oem' | 'aftermarket' | 'unknown' }[]>>;
}

export interface FapiCatalogOptions {
  readonly apiKey: string;
  readonly transport?: HttpTransport;
  readonly baseUrl?: string;
  readonly now?: () => Date;
}

type RecordValue = Record<string, unknown>;

function intId(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  }
  if (typeof value !== 'string' || !/^\d{1,15}$/u.test(value.trim())) return null;
  const parsed = Number.parseInt(value.trim(), 10);

  return Number.isSafeInteger(parsed) ? parsed : null;
}

function safeMessage(message: string, apiKey: string): string {
  const withoutKey = apiKey.length > 0 ? message.replaceAll(apiKey, '[redacted]') : message;
  const safe = withoutKey.replace(/[\u0000-\u001f\u007f]/gu, ' ').trim().slice(0, 300);

  return safe.length > 0 ? safe : 'FAPI каталог недоступен';
}

function parseManufacturers(value: unknown): { id: number; name: string; indexId: number }[] | null {
  if (!isRecord(value)) return null;
  const rows = readArray(value['mf']);
  if (rows === null) return null;
  const items: { id: number; name: string; indexId: number }[] = [];
  for (const row of rows) {
    if (!isRecord(row)) return null;
    const id = intId(row['dbi']);
    const indexId = intId(row['i']);
    const name = readText(row['ds'], 256) ?? readText(row['da'], 256);
    if (id === null || indexId === null || name === null) return null;
    items.push({ id, name, indexId });
  }

  return items;
}

function parseModels(value: unknown): { id: number; name: string; fullName: string }[] | null {
  if (!isRecord(value)) return null;
  const rows = readArray(value['m']);
  if (rows === null) return null;
  const items: { id: number; name: string; fullName: string }[] = [];
  for (const row of rows) {
    if (!isRecord(row)) return null;
    const id = intId(row['dbi']);
    const name = readText(row['d'], 256) ?? readText(row['fd'], 256);
    if (id === null || name === null) return null;
    items.push({ id, name, fullName: readText(row['fd'], 256) ?? name });
  }

  return items;
}

function parseModifications(value: unknown): { id: number; name: string; fullName: string }[] | null {
  return parseModels(value);
}

function parseTree(value: unknown): { id: number; name: string; parentId: number | null }[] | null {
  const rows = readArray(value);
  if (rows === null) return null;
  const items: { id: number; name: string; parentId: number | null }[] = [];
  for (const row of rows) {
    if (!isRecord(row)) return null;
    const id = intId(row['i']);
    const name = readText(row['d'], 256);
    if (id === null || name === null) return null;
    const parent = intId(row['pi']);
    items.push({ id, name, parentId: parent === null || parent === 0 ? null : parent });
  }

  return items;
}

function parseProducts(
  value: unknown,
): { article: string; name: string; manufacturerId: number; kind: 'oem' | 'aftermarket' | 'unknown' }[] | null {
  const rows = isRecord(value) ? readArray(value['p']) : readArray(value);
  if (rows === null) return null;
  const items: {
    article: string;
    name: string;
    manufacturerId: number;
    kind: 'oem' | 'aftermarket' | 'unknown';
  }[] = [];
  for (const row of rows) {
    if (!isRecord(row)) return null;
    const article = readText(row['ns'], 256) ?? readText(row['n'], 256);
    const manufacturerId = intId(row['mfi']);
    if (article === null || manufacturerId === null) return null;
    const kind = row['tp'] === 50 ? 'aftermarket' : row['tp'] === 10 ? 'oem' : 'unknown';
    items.push({ article, name: readText(row['d'], 1000) ?? '', manufacturerId, kind });
  }

  return items;
}

/** Клиент catalogDt. Каждый вызов — отдельный оплачиваемый GET без кэша/ретраев. */
export function createFapiCatalogClient(options: FapiCatalogOptions): FapiCatalogClient {
  const apiKey = options.apiKey.trim();
  const transport = options.transport ?? createHttpTransport();
  const baseUrl = (options.baseUrl ?? FAPI_CATALOG_BASE_URL).endsWith('/')
    ? (options.baseUrl ?? FAPI_CATALOG_BASE_URL)
    : `${options.baseUrl ?? FAPI_CATALOG_BASE_URL}/`;
  void options.now;

  async function get<T>(
    path: string,
    query: Readonly<Record<string, string>>,
    credits: number,
    parse: (value: unknown) => T | null,
  ): Promise<FapiCatalogResult<T>> {
    if (apiKey.length === 0) {
      return { status: 'error', message: 'Ключ FAPI не задан', creditsSpent: 0 };
    }
    const outcome = await fetchJson(transport, {
      url: buildUrl(baseUrl, path, query),
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
        'Accept-Encoding': 'gzip',
      },
      timeoutMs: CATALOG_TIMEOUT_MS,
      idempotent: true,
      maxResponseBytes: CATALOG_MAX_BYTES,
    });
    if (!outcome.ok) {
      return { status: 'error', message: safeMessage(outcome.error.message, apiKey), creditsSpent: 0 };
    }
    const items = parse(outcome.value);
    if (items === null) {
      return { status: 'error', message: 'FAPI вернул некорректный ответ каталога', creditsSpent: 0 };
    }

    return { status: 'ok', items, creditsSpent: credits };
  }

  return {
    manufacturers: () =>
      get('catalogList/dt/manufacturerList', {}, FAPI_CATALOG_CREDITS.manufacturers, parseManufacturers),
    partManufacturers: () =>
      get('manufacturerList', {}, FAPI_CATALOG_CREDITS.partManufacturers, parseManufacturers),
    models: (mfi) =>
      get('catalogList/dt/modelList', { mfi: String(mfi) }, FAPI_CATALOG_CREDITS.models, parseModels),
    modifications: (mi) =>
      get(
        'catalogList/dt/modificationList',
        { mi: String(mi) },
        FAPI_CATALOG_CREDITS.modifications,
        parseModifications,
      ),
    tree: (mi) => get('catalogList/dt/treeList', { mi: String(mi) }, FAPI_CATALOG_CREDITS.tree, parseTree),
    products: (nodei, modi) =>
      get(
        'catalogList/dt/productList',
        { nodei: String(nodei), modi: String(modi) },
        FAPI_CATALOG_CREDITS.products,
        parseProducts,
      ),
  };
}

export type { RecordValue };
