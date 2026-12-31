import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AppError } from '@autopartsdemo/core';

import {
  SECRETS_KEY_ENV,
  decryptSecret,
  encryptSecret,
  isSecretsKeyConfigured,
  loadSecretsKey,
  type SecretScope,
} from './secrets.js';

const VALID_KEY = Buffer.alloc(32, 7).toString('base64');
const SECRET = { secretKey: 'TEST_SECRET_VALUE', shopId: 'qa-smoke', nested: { enabled: true } };

const scope: SecretScope = {
  companyId: '11111111-1111-4111-8111-111111111111',
  kind: 'fiscal',
  integrationId: 'komtet',
};

let previousKey: string | undefined;

beforeEach(() => {
  previousKey = process.env[SECRETS_KEY_ENV];
  process.env[SECRETS_KEY_ENV] = VALID_KEY;
});

afterEach(() => {
  if (previousKey === undefined) {
    delete process.env[SECRETS_KEY_ENV];
  } else {
    process.env[SECRETS_KEY_ENV] = previousKey;
  }
});

function expectAppError(fn: () => unknown, code: string, statusCode: number): void {
  try {
    fn();
    throw new Error('Ожидалась ошибка, но вызов прошёл');
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
    expect((error as AppError).statusCode).toBe(statusCode);
  }
}

describe('AES-256-GCM секреты интеграций', () => {
  it('roundtrip: encrypt→decrypt возвращает исходный объект; ciphertext не содержит plaintext', () => {
    const encrypted = encryptSecret(scope, SECRET);

    expect(encrypted.keyVersion).toBe(1);
    expect(encrypted.ciphertext).toMatch(
      /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/,
    );
    expect(encrypted.ciphertext).not.toContain('TEST_SECRET_VALUE');
    expect(decryptSecret(scope, encrypted.ciphertext)).toEqual(SECRET);
  });

  it('разные вызовы дают разный IV/ciphertext при одном секрете', () => {
    const first = encryptSecret(scope, SECRET);
    const second = encryptSecret(scope, SECRET);

    expect(first.ciphertext).not.toBe(second.ciphertext);
    expect(decryptSecret(scope, first.ciphertext)).toEqual(SECRET);
    expect(decryptSecret(scope, second.ciphertext)).toEqual(SECRET);
  });

  it('AAD-изоляция: чужая компания/kind/integration_id не расшифровывают секрет', () => {
    const { ciphertext } = encryptSecret(scope, SECRET);

    for (const otherScope of [
      { ...scope, companyId: '22222222-2222-4222-8222-222222222222' },
      { ...scope, kind: 'terminal' as const },
      { ...scope, integrationId: 'alfa' },
    ] satisfies SecretScope[]) {
      expectAppError(() => decryptSecret(otherScope, ciphertext), 'SECRET_DECRYPT_FAILED', 500);
    }

    expect(decryptSecret(scope, ciphertext)).toEqual(SECRET);
  });

  it('подмена ciphertext/tag/версии не проходит проверку GCM', () => {
    const { ciphertext } = encryptSecret(scope, SECRET);
    const parts = ciphertext.split('.');
    const last = parts[3] ?? '';
    const tamperedData = [...parts.slice(0, 3), `${last.slice(0, -2)}AA`].join('.');

    expectAppError(() => decryptSecret(scope, tamperedData), 'SECRET_DECRYPT_FAILED', 500);
    expectAppError(() => decryptSecret(scope, 'v2.aaaa.bbbb.cccc'), 'SECRET_DECRYPT_FAILED', 500);
    expectAppError(() => decryptSecret(scope, 'not-a-ciphertext'), 'SECRET_DECRYPT_FAILED', 500);
  });

  it('ключ отсутствует → 503 SECRETS_KEY_MISSING, не тихий режим', () => {
    const validCiphertext = encryptSecret(scope, SECRET).ciphertext;
    delete process.env[SECRETS_KEY_ENV];

    expect(isSecretsKeyConfigured()).toBe(false);
    expectAppError(() => loadSecretsKey(), 'SECRETS_KEY_MISSING', 503);
    expectAppError(() => encryptSecret(scope, SECRET), 'SECRETS_KEY_MISSING', 503);
    expectAppError(() => decryptSecret(scope, validCiphertext), 'SECRETS_KEY_MISSING', 503);
  });

  it('слабый/некорректный ключ (не 32 байта base64) → 503 SECRETS_KEY_MISSING', () => {
    for (const weak of [
      Buffer.alloc(16, 1).toString('base64'),
      Buffer.alloc(31, 1).toString('base64'),
      Buffer.alloc(33, 1).toString('base64'),
      'not-a-base64-key',
      '!!!!',
    ]) {
      process.env[SECRETS_KEY_ENV] = weak;
      expect(isSecretsKeyConfigured()).toBe(false);
      expectAppError(() => encryptSecret(scope, SECRET), 'SECRETS_KEY_MISSING', 503);
    }
  });

  it('слишком большой секрет → 400 SECRET_TOO_LARGE, ничего не возвращается', () => {
    expectAppError(
      () => encryptSecret(scope, { blob: 'x'.repeat(9_000) }),
      'SECRET_TOO_LARGE',
      400,
    );
  });
});

function encryptSecretWithValidEnvKey(): string {
  process.env[SECRETS_KEY_ENV] = VALID_KEY;
  return encryptSecret(scope, SECRET).ciphertext;
}
