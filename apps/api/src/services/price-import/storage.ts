import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { failPriceFile } from './limits.js';

/** Корень хранения исходных прайс-файлов (вне git: var/). */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../');
export const PRICE_FILES_ROOT = resolve(REPO_ROOT, 'var/price-files');

export interface StoredPriceFile {
  readonly storageKey: string;
  readonly absolutePath: string;
  readonly sha256: string;
  readonly sizeBytes: number;
}

function safeExtension(fileName: string): string {
  const extension = extname(fileName).toLowerCase().replace(/^\./u, '');

  return /^[a-z0-9]{1,8}$/u.test(extension) ? extension : 'bin';
}

export function resolvePriceStorageKey(storageKey: string): string {
  const absolutePath = resolve(REPO_ROOT, storageKey);
  const root = resolve(REPO_ROOT, 'var/price-files');

  if (absolutePath !== root && !absolutePath.startsWith(`${root}${sep}`)) {
    failPriceFile('Недопустимый путь файла прайса.');
  }

  return absolutePath;
}

export function writePriceFile(
  companyId: string,
  fileId: string,
  fileName: string,
  bytes: Buffer,
): StoredPriceFile {
  if (!/^[0-9a-f-]{36}$/iu.test(companyId) || !/^[0-9a-f-]{36}$/iu.test(fileId)) {
    failPriceFile('Некорректный идентификатор файла прайса.');
  }

  const storageKey = `var/price-files/${companyId}/${fileId}.${safeExtension(fileName)}`;
  const absolutePath = resolvePriceStorageKey(storageKey);

  mkdirSync(dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, bytes);

  return {
    storageKey,
    absolutePath,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    sizeBytes: bytes.length,
  };
}

export function readPriceFile(storageKey: string): Buffer {
  return readFileSync(resolvePriceStorageKey(storageKey));
}
