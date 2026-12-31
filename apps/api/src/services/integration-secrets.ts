import { ValidationError } from '@autopartsdemo/core';
import type { Database } from '@autopartsdemo/db';
import { integrationSecrets } from '@autopartsdemo/db';
import { and, eq } from 'drizzle-orm';

import {
  INTEGRATION_SECRET_KINDS,
  decryptSecret,
  encryptSecret,
  type IntegrationSecretKind,
  type SecretScope,
} from '../lib/secrets.js';
import { writeAudit } from './audit.js';

const INTEGRATION_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const SECRET_MAX_BYTES = 8_192;

export interface IntegrationSecretSummary {
  readonly kind: IntegrationSecretKind;
  readonly integrationId: string;
  readonly keyVersion: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SecretPresence {
  readonly keyVersion: number;
  readonly updatedAt: string;
}

export function assertIntegrationSecretKind(kind: string): IntegrationSecretKind {
  if (!(INTEGRATION_SECRET_KINDS as readonly string[]).includes(kind)) {
    throw new ValidationError('Неизвестный вид интеграции: допустимы supplier, terminal, fiscal, fapi');
  }

  return kind as IntegrationSecretKind;
}

export function assertIntegrationId(integrationId: string): string {
  if (!INTEGRATION_ID_PATTERN.test(integrationId)) {
    throw new ValidationError(
      'Идентификатор интеграции: от 1 до 64 символов, латиница в нижнем регистре, цифры, «-» и «_»',
    );
  }

  return integrationId;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Рекурсивно запрещает null-значения в секрете (явные пустые значения неоднозначны). */
function findNullPath(value: unknown, path: string[]): string | null {
  if (value === null) {
    return path.join('.') === '' ? '(root)' : path.join('.');
  }

  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      const found = findNullPath(item, [...path, String(index)]);
      if (found !== null) return found;
    }

    return null;
  }

  if (typeof value === 'object' && value !== null) {
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      const found = findNullPath(nested, [...path, key]);
      if (found !== null) return found;
    }
  }

  return null;
}

export function assertSecretPayload(secret: unknown): Record<string, unknown> {
  if (!isPlainObject(secret)) {
    throw new ValidationError('secret должен быть объектом');
  }

  let serialized: string;

  try {
    serialized = JSON.stringify(secret);
  } catch {
    throw new ValidationError('secret должен быть сериализуемым объектом');
  }

  const byteLength = Buffer.byteLength(serialized, 'utf8');

  if (byteLength < 1 || byteLength > SECRET_MAX_BYTES) {
    throw new ValidationError(`secret должен занимать от 1 до ${SECRET_MAX_BYTES} байт`);
  }

  const nullPath = findNullPath(secret, []);

  if (nullPath !== null) {
    throw new ValidationError(`secret не должен содержать null (поле «${nullPath}»)`);
  }

  return secret;
}

function scopeOf(
  companyId: string,
  kind: IntegrationSecretKind,
  integrationId: string,
): SecretScope {
  return { companyId, kind, integrationId };
}

/**
 * Сохраняет секрет (upsert: повторный PUT заменяет значение).
 * Наружу — только факт/метаданные; значения не возвращаются и не логируются.
 */
export async function saveSecret(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly kind: string;
    readonly integrationId: string;
    readonly secret: unknown;
  },
): Promise<IntegrationSecretSummary> {
  const kind = assertIntegrationSecretKind(params.kind);
  const integrationId = assertIntegrationId(params.integrationId);
  const secret = assertSecretPayload(params.secret);
  const scope = scopeOf(params.companyId, kind, integrationId);
  const { ciphertext, keyVersion } = encryptSecret(scope, secret);
  const now = new Date();

  const rows = await db
    .insert(integrationSecrets)
    .values({
      companyId: params.companyId,
      kind,
      integrationId,
      ciphertext,
      keyVersion,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [integrationSecrets.companyId, integrationSecrets.kind, integrationSecrets.integrationId],
      set: { ciphertext, keyVersion, updatedAt: now },
    })
    .returning();
  const row = rows[0];

  if (row === undefined) {
    throw new Error('Не удалось сохранить секрет интеграции');
  }

  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action: 'integration.secret_saved',
    entity: 'integration_secret',
    entityId: `${kind}:${integrationId}`,
    // Только метаданные: значение секрета в аудит не попадает.
    metadata: { kind, integrationId, keyVersion },
  });

  return {
    kind,
    integrationId,
    keyVersion: row.keyVersion,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Внутреннее чтение секрета (расшифровка). Наружу не отдаётся. */
export async function getSecret(
  db: Database,
  params: { readonly companyId: string; readonly kind: string; readonly integrationId: string },
): Promise<Record<string, unknown> | null> {
  const kind = assertIntegrationSecretKind(params.kind);
  const integrationId = assertIntegrationId(params.integrationId);

  const rows = await db
    .select()
    .from(integrationSecrets)
    .where(
      and(
        eq(integrationSecrets.companyId, params.companyId),
        eq(integrationSecrets.kind, kind),
        eq(integrationSecrets.integrationId, integrationId),
      ),
    )
    .limit(1);
  const row = rows[0];

  if (row === undefined) {
    return null;
  }

  return decryptSecret(scopeOf(params.companyId, kind, integrationId), row.ciphertext);
}

export async function hasSecret(
  db: Database,
  companyId: string,
  kind: IntegrationSecretKind,
  integrationId: string,
): Promise<boolean> {
  const rows = await db
    .select({ id: integrationSecrets.id })
    .from(integrationSecrets)
    .where(
      and(
        eq(integrationSecrets.companyId, companyId),
        eq(integrationSecrets.kind, kind),
        eq(integrationSecrets.integrationId, integrationId),
      ),
    )
    .limit(1);

  return rows.length > 0;
}

/** Пакетная проверка наличия секретов вида (без расшифровки и значений). */
export async function listSecretPresence(
  db: Database,
  companyId: string,
  kind: IntegrationSecretKind,
): Promise<Map<string, SecretPresence>> {
  const rows = await db
    .select({
      integrationId: integrationSecrets.integrationId,
      keyVersion: integrationSecrets.keyVersion,
      updatedAt: integrationSecrets.updatedAt,
    })
    .from(integrationSecrets)
    .where(and(eq(integrationSecrets.companyId, companyId), eq(integrationSecrets.kind, kind)));

  return new Map(
    rows.map((row) => [
      row.integrationId,
      { keyVersion: row.keyVersion, updatedAt: row.updatedAt.toISOString() },
    ]),
  );
}

/** Удаляет секрет; false — если секрета не было. */
export async function deleteSecret(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly kind: string;
    readonly integrationId: string;
  },
): Promise<boolean> {
  const kind = assertIntegrationSecretKind(params.kind);
  const integrationId = assertIntegrationId(params.integrationId);

  const rows = await db
    .delete(integrationSecrets)
    .where(
      and(
        eq(integrationSecrets.companyId, params.companyId),
        eq(integrationSecrets.kind, kind),
        eq(integrationSecrets.integrationId, integrationId),
      ),
    )
    .returning({ id: integrationSecrets.id });

  if (rows.length === 0) {
    return false;
  }

  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action: 'integration.secret_deleted',
    entity: 'integration_secret',
    entityId: `${kind}:${integrationId}`,
    metadata: { kind, integrationId },
  });

  return true;
}
