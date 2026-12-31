import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { AppError } from '@autopartsdemo/core';
import type { PhotoMime } from '@autopartsdemo/integrations';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../');
export const AVITO_PHOTOS_ROOT = resolve(REPO_ROOT, 'var/avito-photos');

const EXTENSIONS: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

function safeId(value: string): boolean {
  return /^[0-9a-f-]{36}$/iu.test(value);
}

export function resolveAvitoPhotoStorageKey(storageKey: string): string {
  const absolutePath = resolve(REPO_ROOT, storageKey);
  const root = resolve(AVITO_PHOTOS_ROOT);

  if (absolutePath !== root && !absolutePath.startsWith(`${root}${sep}`)) {
    throw new AppError('STORAGE_NOT_CONFIGURED', 'Недопустимый путь фото-фолбэка Авито', 503);
  }

  return absolutePath;
}

export function avitoPhotoStorageKey(companyId: string, sha256: string, mime: PhotoMime): string {
  const extension = EXTENSIONS[mime] ?? 'bin';
  return `var/avito-photos/${companyId}/${sha256}.${extension}`;
}

export interface StoredAvitoPhoto {
  readonly sha256: string;
  readonly storageKey: string;
  readonly bytes: number;
  readonly mime: PhotoMime;
}

/** Пишет фото локально (0600) и возвращает sha256/storageKey; в БД байты не попадают. */
export function writeAvitoPhoto(companyId: string, body: Buffer, mime: PhotoMime): StoredAvitoPhoto {
  if (!safeId(companyId)) throw new AppError('STORAGE_NOT_CONFIGURED', 'Некорректный companyId', 400);
  if (body.length === 0) throw new AppError('PHOTO_INVALID', 'Пустое фото', 400);

  const sha256 = createHash('sha256').update(body).digest('hex');
  const storageKey = avitoPhotoStorageKey(companyId, sha256, mime);
  const absolutePath = resolveAvitoPhotoStorageKey(storageKey);

  try {
    mkdirSync(dirname(absolutePath), { recursive: true, mode: 0o700 });
    writeFileSync(absolutePath, body, { mode: 0o600 });
  } catch (error) {
    throw new AppError(
      'STORAGE_NOT_CONFIGURED',
      `Хранилище фото-фолбэка Авито недоступно: ${error instanceof Error ? error.message.slice(0, 200) : 'ошибка'}`,
      503,
    );
  }

  return { sha256, storageKey, bytes: body.length, mime };
}

/** Читает локальное фото; null, если файл потерян (тогда кеш-строку надо удалить). */
export function readAvitoPhoto(storageKey: string): Buffer | null {
  try {
    return readFileSync(resolveAvitoPhotoStorageKey(storageKey));
  } catch {
    return null;
  }
}
