import { AppError, ValidationError } from '@autopartsdemo/core';
import type { Database } from '@autopartsdemo/db';
import { photoLibrarySettings } from '@autopartsdemo/db';
import { eq } from 'drizzle-orm';

import { writeAudit } from '../audit.js';
import {
  deleteSecret,
  getSecret,
  saveSecret,
} from '../integration-secrets.js';
import {
  checkPhotoConnection,
  loadPhotoSettingsRow,
  normalizePhotoOrigin,
  photoPrivateOriginAllowed,
  photoSecretConfigured,
  type PhotoSettingsRow,
} from './client.js';
import type { PhotoLibraryTransport } from './transport.js';

const KIND = 'photo';

export interface PhotoSettingsDto {
  readonly enabled: boolean;
  readonly url: string | null;
  readonly secretConfigured: boolean;
  readonly lastCheckStatus: string;
  readonly lastCheckAt: string | null;
  readonly lastError: string | null;
  /** Серверный opt-in для http/private origin (UI валидирует форму). */
  readonly allowPrivateOrigin: boolean;
}

function toDto(row: PhotoSettingsRow | undefined, secretConfigured: boolean): PhotoSettingsDto {
  return {
    enabled: row?.enabled ?? false,
    url: row?.url ?? null,
    secretConfigured,
    lastCheckStatus: row?.lastCheckStatus ?? 'not_checked',
    lastCheckAt: row?.lastCheckAt?.toISOString() ?? null,
    lastError: row?.lastError ?? null,
    allowPrivateOrigin: photoPrivateOriginAllowed(),
  };
}

export async function getPhotoSettings(
  db: Database,
  companyId: string,
): Promise<PhotoSettingsDto> {
  return toDto(
    await loadPhotoSettingsRow(db, companyId),
    await photoSecretConfigured(db, companyId),
  );
}

export interface SavePhotoSettingsInput {
  readonly enabled: boolean;
  readonly url: string | null;
  readonly apiKey?: string;
}

export async function savePhotoSettings(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly input: SavePhotoSettingsInput;
  },
): Promise<PhotoSettingsDto> {
  let url: string | null = null;

  if (params.input.url !== null && params.input.url !== undefined && params.input.url.trim().length > 0) {
    const normalized = normalizePhotoOrigin(params.input.url.trim(), photoPrivateOriginAllowed());
    if (normalized === null) {
      throw new ValidationError(
        'Адрес фотобазы: публичный HTTPS-origin без пути, query, учётных данных, порта и IP/localhost',
      );
    }
    url = normalized;
  }

  if (params.input.enabled && url === null) {
    throw new ValidationError('Для включения фото-сервера укажите URL');
  }

  let apiKey: string | null = null;
  if (params.input.apiKey !== undefined && params.input.apiKey !== null) {
    apiKey = params.input.apiKey.trim();
    if (apiKey.length === 0 || apiKey.length > 512 || /[\u0000-\u001f\u007f]/u.test(apiKey)) {
      throw new ValidationError('API-ключ: 1–512 символов без control-символов');
    }
  }

  const now = new Date();
  await db
    .insert(photoLibrarySettings)
    .values({
      companyId: params.companyId,
      enabled: params.input.enabled,
      url,
      lastCheckStatus: 'not_checked',
      lastCheckAt: null,
      lastError: null,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: photoLibrarySettings.companyId,
      set: {
        enabled: params.input.enabled,
        url,
        lastCheckStatus: 'not_checked',
        lastCheckAt: null,
        lastError: null,
        updatedAt: now,
      },
    });

  if (apiKey !== null) {
    await saveSecret(db, {
      companyId: params.companyId,
      userId: params.userId,
      kind: KIND,
      integrationId: params.companyId,
      secret: { apiKey },
    });
  }

  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action: 'photo.settings_saved',
    entity: 'photo_library_settings',
    entityId: params.companyId,
    metadata: { enabled: params.input.enabled, apiKeyUpdated: apiKey !== null },
  });

  return getPhotoSettings(db, params.companyId);
}

export async function deletePhotoApiKey(
  db: Database,
  params: { readonly companyId: string; readonly userId: string },
): Promise<boolean> {
  const deleted = await deleteSecret(db, {
    companyId: params.companyId,
    userId: params.userId,
    kind: KIND,
    integrationId: params.companyId,
  });

  return deleted;
}

export interface PhotoCheckResult {
  readonly status: 'connected' | 'blocked_external' | 'error';
  readonly reason: string;
  readonly checkedAt: string;
  readonly allowPrivateOrigin: boolean;
}

export async function checkPhotoSettings(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly transport: PhotoLibraryTransport;
  },
): Promise<PhotoCheckResult> {
  const checkedAt = new Date();
  const row = await loadPhotoSettingsRow(db, params.companyId);
  let status: PhotoCheckResult['status'] = 'connected';
  let reason = '';

  try {
    await checkPhotoConnection(db, params.companyId, params.transport);
  } catch (error) {
    if (error instanceof AppError) {
      status =
        error.code === 'PHOTO_LIBRARY_NOT_CONFIGURED' ? 'blocked_external' : 'error';
      reason = error.message;
    } else {
      status = 'error';
      reason = 'Не удалось проверить фото-сервер';
    }
  }

  const lastError = status === 'connected' ? null : reason.slice(0, 1_000);

  if (row !== undefined) {
    await db
      .update(photoLibrarySettings)
      .set({
        lastCheckStatus: status,
        lastCheckAt: checkedAt,
        lastError,
        updatedAt: checkedAt,
      })
      .where(eq(photoLibrarySettings.companyId, params.companyId));
  }

  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action: 'photo.check_completed',
    entity: 'photo_library_settings',
    entityId: params.companyId,
    metadata: { status },
  });

  return {
    status,
    reason,
    checkedAt: checkedAt.toISOString(),
    allowPrivateOrigin: photoPrivateOriginAllowed(),
  };
}

export async function photoApiKeyForDiagnostics(
  db: Database,
  companyId: string,
): Promise<boolean> {
  const secret = await getSecret(db, { companyId, kind: KIND, integrationId: companyId });

  return typeof secret?.['apiKey'] === 'string';
}
