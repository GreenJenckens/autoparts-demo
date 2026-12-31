/**
 * Per-company FAPI runtime (T4): ключ читается из `integration_secrets`
 * (kind='fapi', integration_id='fapi'), расшифровывается через сервис секретов
 * и превращается в FapiClient. Кэш — per-app+db+company, отпечаток секрета
 * (keyVersion/updatedAt) проверяется на каждом обращении; PUT/DELETE секрета
 * инвалидирует кэш через `invalidateFapiRuntime`.
 *
 * Правила:
 * - нет сохранённого секрета — fallback `deps.fapi` (env/live/фейк в тестах);
 *   если fallback не задан — честный blocked_external (без сети);
 * - секрет есть, но не расшифровывается/неполный/битый — blocked_external,
 *   fallback НЕ подставляется и значения секрета в причину не попадают;
 * - ошибка расшифровки не превращается в 500: клиент сразу blocked_external;
 * - секрет компании A не виден компании B (ключ кэша + WHERE company_id).
 */

import type { Database } from '@autopartsdemo/db';
import {
  createFapiClient,
  type FapiClient,
  type FapiClientStats,
  type FapiConfig,
  type FapiLookupInput,
  type FapiLookupResult,
  type HttpTransport,
  type IntegrationStatus,
} from '@autopartsdemo/integrations';

import { getSecret, listSecretPresence } from '../services/integration-secrets.js';

export const FAPI_SECRET_KIND = 'fapi';
export const FAPI_SECRET_INTEGRATION_ID = 'fapi';
/** TTL кэша; изменения секрета из другого процесса видны по отпечатку. */
export const FAPI_RUNTIME_CACHE_TTL_MS = 5 * 60 * 1_000;

const MAX_API_KEY_LENGTH = 512;
const MAX_LICENSE_LENGTH = 64;
const CONTROL_CHARS = /[\u0000-\u001f\u007f\u200b-\u200f\ufeff]/u;
const MISSING_API_KEY = ['FAPI_API_KEY'] as const;
const MISSING_LICENSE = ['FAPI_LICENSE'] as const;

export interface FapiRuntimeDeps {
  readonly db?: Database;
  readonly fapi?: FapiClient;
}

interface RuntimeCacheEntry {
  readonly client: FapiClient;
  readonly fingerprint: string;
  readonly expiresAt: number;
}

const runtime: {
  transport: HttpTransport | undefined;
  cacheTtlMs: number;
  now: () => number;
} = {
  transport: undefined,
  cacheTtlMs: FAPI_RUNTIME_CACHE_TTL_MS,
  now: () => Date.now(),
};

const clientCache = new Map<string, RuntimeCacheEntry>();
const cacheKeysByCompany = new Map<string, Set<string>>();
const dbNamespaces = new WeakMap<object, number>();
const fallbackNamespaces = new WeakMap<object, number>();
let nextNamespace = 1;

function namespaceOf(namespaces: WeakMap<object, number>, value: object): number {
  const existing = namespaces.get(value);

  if (existing !== undefined) return existing;

  const created = nextNamespace;
  nextNamespace += 1;
  namespaces.set(value, created);

  return created;
}

/** Клиент-заглушка: все запросы blocked_external, сеть не вызывается. */
export function blockedFapiClient(
  reason: string,
  missing: readonly string[] = MISSING_API_KEY,
): FapiClient {
  const lookup = async (input: FapiLookupInput): Promise<FapiLookupResult> => ({
    status: 'blocked_external',
    article: input.article,
    reason,
    missing: [...missing],
    creditsSpent: 0,
  });

  return {
    lookupAnalogs: lookup,
    async fetchImage(input) {
      void input;
      return {
        status: 'blocked_external',
        reason,
        creditsSpent: 0,
        billableOutcomeUnknown: false,
      };
    },
    status(): IntegrationStatus {
      return 'blocked_external';
    },
    stats(): FapiClientStats {
      return { creditsSpent: 0, cacheHits: 0, cacheEntries: 0 };
    },
  };
}

/** Fallback без deps.fapi (нет БД/dev/test): не ходит в сеть без ключа. */
const emptyFallback = blockedFapiClient(
  'FAPI не настроен: нет ключа компании и fallback-клиента.',
  ['FAPI_API_KEY'],
);

export interface FapiRuntimeOptions {
  /** Транспорт для реального клиента; в тестах — fake, production — fetch. */
  readonly transport?: HttpTransport;
  readonly cacheTtlMs?: number;
  readonly now?: () => number;
}

/** Настраивает runtime (server.ts может передать общий transport; тесты — fake). */
export function initFapiRuntime(options: FapiRuntimeOptions = {}): void {
  if (options.transport !== undefined) runtime.transport = options.transport;
  if (options.cacheTtlMs !== undefined) {
    runtime.cacheTtlMs = Math.max(0, Math.floor(options.cacheTtlMs));
  }
  if (options.now !== undefined) runtime.now = options.now;
}

/** Полный сброс кэша/настроек (изоляция тестов). */
export function resetFapiRuntime(): void {
  clientCache.clear();
  cacheKeysByCompany.clear();
  runtime.transport = undefined;
  runtime.cacheTtlMs = FAPI_RUNTIME_CACHE_TTL_MS;
  runtime.now = () => Date.now();
}

/** Сбрасывает кэш компании после PUT/DELETE секрета kind=fapi. */
export function invalidateFapiRuntime(companyId: string): void {
  const keys = cacheKeysByCompany.get(companyId);

  if (keys === undefined) return;

  for (const key of keys) clientCache.delete(key);
  cacheKeysByCompany.delete(companyId);
}

function rememberCacheKey(companyId: string, key: string): void {
  const keys = cacheKeysByCompany.get(companyId) ?? new Set<string>();
  keys.add(key);
  cacheKeysByCompany.set(companyId, keys);
}

function cacheKeyFor(db: object, fallback: FapiClient, companyId: string): string {
  return `${namespaceOf(dbNamespaces, db)}:${namespaceOf(fallbackNamespaces, fallback)}:${companyId}`;
}

function fingerprintOf(meta: { readonly keyVersion: number; readonly updatedAt: string } | undefined): string {
  return meta === undefined ? 'none' : `${meta.keyVersion}:${meta.updatedAt}`;
}

function secretClient(secret: Readonly<Record<string, unknown>>): FapiClient {
  const apiKeyRaw = secret['apiKey'];

  if (typeof apiKeyRaw !== 'string') {
    return blockedFapiClient('FAPI: в сохранённом секрете нет строкового apiKey.', MISSING_API_KEY);
  }

  const apiKey = apiKeyRaw.trim();

  if (apiKey.length === 0 || apiKey.length > MAX_API_KEY_LENGTH || CONTROL_CHARS.test(apiKey)) {
    return blockedFapiClient(
      'FAPI: сохранённый apiKey пуст или содержит недопустимые символы; сохраните ключ заново.',
      MISSING_API_KEY,
    );
  }

  let licenseExpiresAt: string | undefined;

  if (secret['licenseExpiresAt'] !== undefined && secret['licenseExpiresAt'] !== null) {
    const raw = secret['licenseExpiresAt'];

    if (typeof raw !== 'string') {
      return blockedFapiClient(
        'FAPI: licenseExpiresAt должен быть строкой даты ISO 8601; сохраните ключ заново.',
        MISSING_LICENSE,
      );
    }

    const license = raw.trim();

    if (license.length === 0 || license.length > MAX_LICENSE_LENGTH || CONTROL_CHARS.test(license)) {
      return blockedFapiClient(
        'FAPI: licenseExpiresAt некорректен; сохраните ключ заново.',
        MISSING_LICENSE,
      );
    }

    if (!Number.isFinite(Date.parse(license))) {
      return blockedFapiClient(
        'FAPI: licenseExpiresAt некорректен; сохраните ключ заново.',
        MISSING_LICENSE,
      );
    }

    licenseExpiresAt = license;
  }

  const config: FapiConfig =
    licenseExpiresAt === undefined ? { apiKey } : { apiKey, licenseExpiresAt };

  return createFapiClient({
    config,
    ...(runtime.transport === undefined ? {} : { transport: runtime.transport }),
  });
}

/**
 * Клиент FAPI для компании: сохранённый секрет имеет приоритет; без секрета —
 * fallback (env/live/фейк). Никогда не бросает наружу ошибку расшифровки.
 */
export async function fapiClientFor(
  deps: FapiRuntimeDeps,
  companyId: string,
): Promise<FapiClient> {
  const fallback = deps.fapi ?? emptyFallback;
  const db = deps.db;

  if (db === undefined) {
    return fallback;
  }

  const presence = await listSecretPresence(db, companyId, FAPI_SECRET_KIND);
  const meta = presence.get(FAPI_SECRET_INTEGRATION_ID);
  const fingerprint = fingerprintOf(meta);
  const key = cacheKeyFor(db, fallback, companyId);
  const cached = clientCache.get(key);
  const nowMs = runtime.now();

  if (cached !== undefined && cached.expiresAt > nowMs && cached.fingerprint === fingerprint) {
    return cached.client;
  }

  // Нет секрета — прежний env/live fallback (без секрета клиент честно blocked).
  if (meta === undefined) {
    clientCache.set(key, {
      client: fallback,
      fingerprint,
      expiresAt: nowMs + runtime.cacheTtlMs,
    });
    rememberCacheKey(companyId, key);
    return fallback;
  }

  let client: FapiClient;

  try {
    const secret = await getSecret(db, {
      companyId,
      kind: FAPI_SECRET_KIND,
      integrationId: FAPI_SECRET_INTEGRATION_ID,
    });

    if (secret === null) {
      // Между presence и чтением секрет удалён: fallback, без кэша ошибки.
      return fallback;
    }

    client = secretClient(secret);
  } catch {
    // Ошибка расшифровки/ключа шифрования: блокируем FAPI, не 500 и не env-fallback.
    return blockedFapiClient(
      'FAPI: сохранённый ключ не удалось расшифровать; проверьте ключ шифрования и сохраните секрет заново.',
      MISSING_API_KEY,
    );
  }

  // Битый/неполный секрет не кэшируем: после исправления ключа или env его
  // можно проверить повторно без рестарта (кэш обновится по fingerprint).
  if (client.status() !== 'blocked_external') {
    clientCache.set(key, {
      client,
      fingerprint,
      expiresAt: nowMs + runtime.cacheTtlMs,
    });
    rememberCacheKey(companyId, key);
  }

  return client;
}
