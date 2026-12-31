import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { DocumentFormat } from '@autopartsdemo/db';

/** Корень файлового хранилища документов: <repo>/var/documents (gitignored). */
export const DOCUMENTS_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../../var/documents',
);

export interface StoredDocumentFile {
  /** Путь относительно корня репозитория: var/documents/<company>/<id>.<ext>. */
  readonly relativePath: string;
  readonly sha256: string;
  readonly size: number;
}

export function sha256Buffer(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

export function sha256File(absolutePath: string): string {
  return createHash('sha256').update(readFileSync(absolutePath)).digest('hex');
}

/** Абсолютный путь файла по сохранённому относительному пути (без обхода каталогов). */
export function resolveStoredPath(relativePath: string): string {
  // DOCUMENTS_ROOT = <repo>/var/documents; корень репозитория — на два уровня выше.
  const repoRoot = resolve(DOCUMENTS_ROOT, '../..');
  const absolute = resolve(repoRoot, relativePath);

  if (!absolute.startsWith(resolve(repoRoot, 'var/documents') + '\\') && !absolute.startsWith(resolve(repoRoot, 'var/documents') + '/')) {
    throw new Error('Недопустимый путь документа');
  }

  return absolute;
}

export function documentRelativePath(
  companyId: string,
  documentId: string,
  format: DocumentFormat,
): string {
  return `var/documents/${companyId}/${documentId}.${format}`;
}

/** Записывает файл документа и возвращает путь/SHA-256/размер. */
export function writeDocumentFile(
  companyId: string,
  documentId: string,
  format: DocumentFormat,
  buffer: Buffer,
): StoredDocumentFile {
  const relativePath = documentRelativePath(companyId, documentId, format);
  const absolutePath = resolveStoredPath(relativePath);
  mkdirSync(dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, buffer);

  return { relativePath, sha256: sha256Buffer(buffer), size: buffer.length };
}

/** Удаляет файл (при неудачном рендере файла быть не должно). */
export function removeDocumentFile(relativePath: string): void {
  const absolutePath = resolveStoredPath(relativePath);

  if (existsSync(absolutePath)) {
    rmSync(absolutePath, { force: true });
  }
}
