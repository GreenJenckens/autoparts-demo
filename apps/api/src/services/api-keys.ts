import { randomBytes } from 'node:crypto';

import type { Database } from '@autopartsdemo/db';
import { apiKeys, companies, type ApiKey, type Company } from '@autopartsdemo/db';
import { and, desc, eq, isNull } from 'drizzle-orm';

import { sha256Hex } from '../lib/crypto.js';

/** Права API-ключа в этом срезе: только чтение компании. */
export const API_KEY_SCOPE_COMPANY_READ = 'company:read';
export const API_KEY_SCOPES = [API_KEY_SCOPE_COMPANY_READ] as const;

/** Сырой ключ: pa_<8 hex prefix>_<32 hex>. */
const API_KEY_PATTERN = /^pa_[0-9a-f]{8}_[0-9a-f]{32}$/;

export interface ApiKeyDto {
  readonly id: string;
  readonly name: string;
  readonly prefix: string;
  readonly scopes: string[];
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
  readonly revokedAt: string | null;
}

export interface GeneratedApiKey {
  /** Сырой ключ — показывается один раз и в БД не хранится. */
  readonly key: string;
  readonly prefix: string;
  /** SHA-256 полного ключа — единственное, что попадает в БД. */
  readonly hash: string;
}

/** Публичное представление ключа: без key_hash и без сырого секрета. */
export function toApiKeyDto(row: ApiKey): ApiKeyDto {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    scopes: row.scopes,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
  };
}

/** Генерирует ключ `pa_<prefix>_<32 hex>`, где prefix — первые 8 hex секрета. */
export function generateApiKey(): GeneratedApiKey {
  const secret = randomBytes(16).toString('hex');
  const prefix = secret.slice(0, 8);
  const key = `pa_${prefix}_${secret}`;

  return { key, prefix, hash: sha256Hex(key) };
}

/** Хэш присланного ключа; невалидный формат — null (единый 401 без деталей). */
export function hashApiKeyHeader(raw: string): string | null {
  const trimmed = raw.trim();

  return API_KEY_PATTERN.test(trimmed) ? sha256Hex(trimmed) : null;
}

export async function listApiKeys(db: Database, companyId: string): Promise<ApiKeyDto[]> {
  const rows = await db
    .select()
    .from(apiKeys)
    .where(eq(apiKeys.companyId, companyId))
    .orderBy(desc(apiKeys.createdAt), desc(apiKeys.id));

  return rows.map(toApiKeyDto);
}

export async function createApiKey(
  db: Database,
  params: { readonly companyId: string; readonly userId: string; readonly name: string },
): Promise<{ readonly apiKey: ApiKeyDto; readonly rawKey: string }> {
  const generated = generateApiKey();

  const rows = await db
    .insert(apiKeys)
    .values({
      companyId: params.companyId,
      name: params.name,
      prefix: generated.prefix,
      keyHash: generated.hash,
      scopes: [...API_KEY_SCOPES],
      createdByUserId: params.userId,
    })
    .returning();
  const created = rows[0];

  if (created === undefined) {
    throw new Error('Не удалось создать API-ключ');
  }

  return { apiKey: toApiKeyDto(created), rawKey: generated.key };
}

/**
 * Отзывает ключ компании. Возвращает строку или `undefined`, если ключ
 * не найден, чужой или уже отозван (повторный DELETE → 404).
 */
export async function revokeApiKey(
  db: Database,
  companyId: string,
  id: string,
): Promise<ApiKeyDto | undefined> {
  const rows = await db
    .update(apiKeys)
    .set({ revokedAt: new Date() })
    .where(
      and(eq(apiKeys.id, id), eq(apiKeys.companyId, companyId), isNull(apiKeys.revokedAt)),
    )
    .returning();
  const revoked = rows[0];

  return revoked === undefined ? undefined : toApiKeyDto(revoked);
}

export interface ResolvedApiKey {
  readonly apiKey: ApiKey;
  readonly company: Company;
}

/**
 * Проверяет X-Api-Key: ключ существует, не отозван, имеет scope company:read.
 * Успешная проверка обновляет `last_used_at`. Любая ошибка → undefined (единый 401).
 */
export async function resolveApiKey(
  db: Database,
  rawKey: string,
): Promise<ResolvedApiKey | undefined> {
  const keyHash = hashApiKeyHeader(rawKey);

  if (keyHash === null) {
    return undefined;
  }

  const rows = await db
    .select({ apiKey: apiKeys, company: companies })
    .from(apiKeys)
    .innerJoin(companies, eq(apiKeys.companyId, companies.id))
    .where(and(eq(apiKeys.keyHash, keyHash), isNull(apiKeys.revokedAt)))
    .limit(1);
  const row = rows[0];

  if (row === undefined) {
    return undefined;
  }

  if (!row.apiKey.scopes.includes(API_KEY_SCOPE_COMPANY_READ)) {
    return undefined;
  }

  await db
    .update(apiKeys)
    .set({ lastUsedAt: new Date() })
    .where(eq(apiKeys.id, row.apiKey.id));

  return { apiKey: row.apiKey, company: row.company };
}
