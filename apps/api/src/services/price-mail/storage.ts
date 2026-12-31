import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PriceFileError } from '../price-import/limits.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../');
export const PRICE_MAIL_ROOT = resolve(REPO_ROOT, 'var/price-mail');

export interface StoredEml {
  readonly storageKey: string;
  readonly absolutePath: string;
  readonly sha256: string;
  readonly sizeBytes: number;
}

function safeId(value: string): boolean {
  return /^[0-9a-f-]{36}$/iu.test(value);
}

export function resolveMailStorageKey(storageKey: string): string {
  const absolutePath = resolve(REPO_ROOT, storageKey);
  const root = resolve(PRICE_MAIL_ROOT);

  if (absolutePath !== root && !absolutePath.startsWith(`${root}${sep}`)) {
    throw new PriceFileError('Недопустимый путь .eml-файла.');
  }

  return absolutePath;
}

/** Приватное хранение исходного .eml (вне git), читает только владелец через API. */
export function writeMailEml(companyId: string, eventId: string, raw: Buffer): StoredEml {
  if (!safeId(companyId) || !safeId(eventId)) {
    throw new PriceFileError('Некорректный идентификатор письма.');
  }

  const storageKey = `var/price-mail/${companyId}/${eventId}.eml`;
  const absolutePath = resolveMailStorageKey(storageKey);
  mkdirSync(dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, raw);

  return {
    storageKey,
    absolutePath,
    sha256: createHash('sha256').update(raw).digest('hex'),
    sizeBytes: raw.length,
  };
}

export function readMailEml(storageKey: string): Buffer {
  return readFileSync(resolveMailStorageKey(storageKey));
}
