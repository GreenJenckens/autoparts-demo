import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

import { AppError } from '@autopartsdemo/core';

/**
 * Шифрование секретов интеграций: AES-256-GCM.
 *
 * - ключ: `AUTOPARTS_DEMO_SECRETS_KEY` — base64 ровно 32 байта (AES-256);
 * - AAD: JSON-массив [companyId, kind, integrationId] — секрет нельзя
 *   расшифровать/перенести в другую компанию или интеграцию;
 * - формат: `v1.<iv>.<tag>.<ciphertext>` (base64url), key_version = 1.
 *
 * Значения секретов не логируются и не попадают в ошибки.
 */

export const SECRETS_KEY_ENV = 'AUTOPARTS_DEMO_SECRETS_KEY';
export const SECRET_KEY_VERSION = 1;

export const INTEGRATION_SECRET_KINDS = ['supplier', 'terminal', 'fiscal', 'fapi', 'mail', 'photo'] as const;
export type IntegrationSecretKind = (typeof INTEGRATION_SECRET_KINDS)[number];

export interface SecretScope {
  readonly companyId: string;
  readonly kind: IntegrationSecretKind;
  readonly integrationId: string;
}

const SCHEME_VERSION = 'v1';
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const PLAINTEXT_LIMIT_BYTES = 8_192;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

function secretsKeyError(reason: 'missing' | 'invalid'): AppError {
  const message =
    reason === 'missing'
      ? 'Ключ шифрования секретов интеграций не настроен: задайте AUTOPARTS_DEMO_SECRETS_KEY (base64, 32 байта)'
      : 'Ключ шифрования секретов интеграций некорректен: AUTOPARTS_DEMO_SECRETS_KEY должен быть base64-строкой ровно из 32 байт';

  return new AppError('SECRETS_KEY_MISSING', message, 503);
}

/** Читает и валидирует ключ шифрования (при каждом вызове — тесты меняют env). */
export function loadSecretsKey(): Buffer {
  const raw = process.env[SECRETS_KEY_ENV]?.trim() ?? '';

  if (raw.length === 0) {
    throw secretsKeyError('missing');
  }

  if (!BASE64_PATTERN.test(raw)) {
    throw secretsKeyError('invalid');
  }

  const key = Buffer.from(raw, 'base64');

  if (key.length !== KEY_BYTES) {
    throw secretsKeyError('invalid');
  }

  return key;
}

/** Проверка наличия/корректности ключа без раскрытия значения. */
export function isSecretsKeyConfigured(): boolean {
  try {
    loadSecretsKey();
    return true;
  } catch {
    return false;
  }
}

function aadFor(scope: SecretScope): Buffer {
  return Buffer.from(
    JSON.stringify([scope.companyId, scope.kind, scope.integrationId]),
    'utf8',
  );
}

function decryptFailed(): AppError {
  return new AppError(
    'SECRET_DECRYPT_FAILED',
    'Не удалось расшифровать секрет интеграции: данные повреждены или ключ не совпадает',
    500,
  );
}

export interface EncryptedSecret {
  /** v1.<iv>.<tag>.<ciphertext> base64url. */
  readonly ciphertext: string;
  readonly keyVersion: number;
}

/** Шифрует объект секрета для конкретной интеграции компании. */
export function encryptSecret(
  scope: SecretScope,
  secret: Record<string, unknown>,
): EncryptedSecret {
  const key = loadSecretsKey();
  const plaintext = Buffer.from(JSON.stringify(secret), 'utf8');

  if (plaintext.length === 0 || plaintext.length > PLAINTEXT_LIMIT_BYTES) {
    throw new AppError(
      'SECRET_TOO_LARGE',
      `Секрет должен занимать от 1 до ${PLAINTEXT_LIMIT_BYTES} байт`,
      400,
    );
  }

  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(aadFor(scope));

  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();

  return {
    ciphertext: `${SCHEME_VERSION}.${iv.toString('base64url')}.${tag.toString('base64url')}.${ciphertext.toString('base64url')}`,
    keyVersion: SECRET_KEY_VERSION,
  };
}

/** Расшифровывает секрет строго в рамках его scope (company+kind+integration). */
export function decryptSecret(scope: SecretScope, ciphertext: string): Record<string, unknown> {
  const key = loadSecretsKey();
  const parts = ciphertext.split('.');

  if (parts.length !== 4 || parts[0] !== SCHEME_VERSION) {
    throw decryptFailed();
  }

  const [, ivPart, tagPart, dataPart] = parts;

  if (ivPart === undefined || tagPart === undefined || dataPart === undefined || dataPart.length === 0) {
    throw decryptFailed();
  }

  let iv: Buffer;
  let tag: Buffer;
  let data: Buffer;

  try {
    iv = Buffer.from(ivPart, 'base64url');
    tag = Buffer.from(tagPart, 'base64url');
    data = Buffer.from(dataPart, 'base64url');
  } catch {
    throw decryptFailed();
  }

  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw decryptFailed();
  }

  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(aadFor(scope));
    decipher.setAuthTag(tag);

    const plaintext = Buffer.concat([decipher.update(data), decipher.final()]);
    const parsed: unknown = JSON.parse(plaintext.toString('utf8'));

    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw decryptFailed();
    }

    return parsed as Record<string, unknown>;
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    throw decryptFailed();
  }
}

export { PLAINTEXT_LIMIT_BYTES };

/**
 * Пользовательские секреты (2FA). Тот же ключ/формат, что у секретов интеграций,
 * но AAD привязан к user_id и назначению — секрет нельзя перенести на другого
 * пользователя или использовать в другом сценарии.
 */
function aadForUserSecret(userId: string, purpose: string): Buffer {
  return Buffer.from(JSON.stringify(['user', userId, purpose]), 'utf8');
}

export function encryptUserSecret(userId: string, purpose: string, secret: string): string {
  const key = loadSecretsKey();
  const plaintext = Buffer.from(secret, 'utf8');

  if (plaintext.length === 0 || plaintext.length > PLAINTEXT_LIMIT_BYTES) {
    throw new AppError('SECRET_TOO_LARGE', 'Пользовательский секрет имеет недопустимый размер', 400);
  }

  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(aadForUserSecret(userId, purpose));

  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();

  return `${SCHEME_VERSION}.${iv.toString('base64url')}.${tag.toString('base64url')}.${ciphertext.toString('base64url')}`;
}

export function decryptUserSecret(userId: string, purpose: string, ciphertext: string): string {
  const key = loadSecretsKey();
  const parts = ciphertext.split('.');

  if (parts.length !== 4 || parts[0] !== SCHEME_VERSION) {
    throw decryptFailed();
  }

  const [, ivPart, tagPart, dataPart] = parts;

  if (ivPart === undefined || tagPart === undefined || dataPart === undefined || dataPart.length === 0) {
    throw decryptFailed();
  }

  try {
    const iv = Buffer.from(ivPart, 'base64url');
    const tag = Buffer.from(tagPart, 'base64url');
    const data = Buffer.from(dataPart, 'base64url');

    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
      throw decryptFailed();
    }

    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(aadForUserSecret(userId, purpose));
    decipher.setAuthTag(tag);

    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    throw decryptFailed();
  }
}
