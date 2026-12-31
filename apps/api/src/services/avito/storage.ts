import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { AppError } from '@autopartsdemo/core';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../');
export const AVITO_EXPORTS_ROOT = resolve(REPO_ROOT, 'var/avito-exports');

export function resolveAvitoStorageKey(storageKey: string): string {
  const absolutePath = resolve(REPO_ROOT, storageKey);
  const root = resolve(AVITO_EXPORTS_ROOT);

  if (absolutePath !== root && !absolutePath.startsWith(`${root}${sep}`)) {
    throw new AppError('STORAGE_NOT_CONFIGURED', 'Недопустимый путь хранилища выгрузки', 503);
  }

  return absolutePath;
}

export function avitoStorageReady(): { ready: boolean; reason: string | null } {
  try {
    mkdirSync(AVITO_EXPORTS_ROOT, { recursive: true });
    const probe = resolve(AVITO_EXPORTS_ROOT, '.probe');
    writeFileSync(probe, 'ok');

    return { ready: true, reason: null };
  } catch (error) {
    return {
      ready: false,
      reason: error instanceof Error ? error.message.slice(0, 200) : 'Хранилище недоступно',
    };
  }
}

export interface StoredAvitoGeneration {
  readonly storageKey: string;
  readonly manifestStorageKey: string;
  readonly sha256: string;
  readonly sizeBytes: number;
}

/** Потоковая по смыслу запись: XML + manifest JSON в var/avito-exports. */
export function writeAvitoGenerationFiles(input: {
  readonly companyId: string;
  readonly profileId: string;
  readonly generationId: string;
  readonly xml: string;
  readonly manifest: readonly unknown[];
}): StoredAvitoGeneration {
  const storageKey = `var/avito-exports/${input.companyId}/${input.profileId}/${input.generationId}.xml`;
  const manifestStorageKey = storageKey.replace(/\.xml$/u, '.json');
  const xmlPath = resolveAvitoStorageKey(storageKey);
  const manifestPath = resolveAvitoStorageKey(manifestStorageKey);

  try {
    mkdirSync(dirname(xmlPath), { recursive: true });
    writeFileSync(xmlPath, input.xml, 'utf8');
    writeFileSync(manifestPath, JSON.stringify(input.manifest, null, 2), 'utf8');
  } catch (error) {
    throw new AppError(
      'STORAGE_NOT_CONFIGURED',
      `Хранилище выгрузки Авито недоступно: ${error instanceof Error ? error.message.slice(0, 200) : 'ошибка'}`,
      503,
    );
  }

  const bytes = Buffer.from(input.xml, 'utf8');

  return {
    storageKey,
    manifestStorageKey,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    sizeBytes: bytes.length,
  };
}

export function readAvitoXml(storageKey: string): Buffer {
  return readFileSync(resolveAvitoStorageKey(storageKey));
}

export function readAvitoManifest(storageKey: string): unknown[] {
  try {
    const parsed: unknown = JSON.parse(readFileSync(resolveAvitoStorageKey(storageKey), 'utf8'));

    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
