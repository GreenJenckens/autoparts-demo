import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { AppError } from '@autopartsdemo/core';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../');
export const FAPI_PHOTOS_ROOT = resolve(REPO_ROOT, 'var/fapi-photos');
export const FAPI_PHOTO_MAX_BYTES = 5 * 1024 * 1024;

export function fapiPhotoStorageKey(companyId: string, sha256: string): string {
  return `var/fapi-photos/${companyId}/${sha256}.jpg`;
}

function resolveStorageKey(storageKey: string): string {
  const absolutePath = resolve(REPO_ROOT, storageKey);
  const root = resolve(FAPI_PHOTOS_ROOT);

  if (absolutePath !== root && !absolutePath.startsWith(`${root}${sep}`)) {
    throw new AppError('STORAGE_NOT_CONFIGURED', 'Недопустимый путь фото FAPI', 503);
  }

  return absolutePath;
}

export interface StoredFapiPhoto {
  readonly storageKey: string;
  readonly sha256: string;
  readonly bytes: number;
}

/** Сохраняет JPEG в var/fapi-photos/<company>/<sha>.jpg (не в БД). */
export function writeFapiPhoto(
  companyId: string,
  bytes: Buffer,
): StoredFapiPhoto {
  if (bytes.length === 0 || bytes.length > FAPI_PHOTO_MAX_BYTES) {
    throw new AppError('FAPI_PHOTO_INVALID', 'Фото FAPI пустое или больше 5 МиБ', 503);
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const storageKey = fapiPhotoStorageKey(companyId, sha256);
  const absolutePath = resolveStorageKey(storageKey);

  try {
    mkdirSync(dirname(absolutePath), { recursive: true });
    writeFileSync(absolutePath, bytes, { mode: 0o600 });
  } catch (error) {
    throw new AppError(
      'STORAGE_NOT_CONFIGURED',
      `Хранилище фото FAPI недоступно: ${error instanceof Error ? error.message.slice(0, 200) : 'ошибка'}`,
      503,
    );
  }

  return { storageKey, sha256, bytes: bytes.length };
}

export function readFapiPhoto(storageKey: string): Buffer | null {
  const absolutePath = resolveStorageKey(storageKey);
  if (!existsSync(absolutePath)) return null;

  return readFileSync(absolutePath);
}
