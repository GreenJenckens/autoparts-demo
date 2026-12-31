import { AppError, ValidationError } from '@autopartsdemo/core';
import type { Database } from '@autopartsdemo/db';
import { photoLibrarySettings } from '@autopartsdemo/db';
import { eq } from 'drizzle-orm';

import { normalizeAllowedOrigin } from '../../lib/origin.js';
import { getSecret, hasSecret } from '../integration-secrets.js';
import {
  PhotoTransportError,
  type PhotoLibraryTransport,
  type PhotoTransportRequest,
  type PhotoTransportResponse,
} from './transport.js';

export const MAX_PHOTO_JSON_BYTES = 2 * 1024 * 1024;
export const MAX_PHOTO_BYTES = 100 * 1024 * 1024;
export const MAX_PHOTO_CURSOR = 1_000;
export const PHOTO_HASH = /^[a-f0-9]{64}$/u;
export const PHOTO_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

const CONFIGURED_PATH = '/api/v1/health';
const PHOTO_TIMEOUT_MS = 20_000;
const IMAGE_TIMEOUT_MS = 60_000;
const BULK_TIMEOUT_MS = 60_000;
const PHOTO_KEY = 'photo';

export interface PhotoConnection {
  readonly transport: PhotoLibraryTransport;
  readonly origin: string;
  readonly key: string;
}

export interface PhotoSettingsRow {
  readonly id: string;
  readonly companyId: string;
  readonly enabled: boolean;
  readonly url: string | null;
  readonly lastCheckStatus: string;
  readonly lastCheckAt: Date | null;
  readonly lastError: string | null;
  readonly updatedAt: Date;
}

/** Opt-in для локального/внутреннего фото-сервера: PHOTO_LIBRARY_ALLOW_PRIVATE_ORIGIN=1. */
export function photoPrivateOriginAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env['PHOTO_LIBRARY_ALLOW_PRIVATE_ORIGIN']?.trim().toLowerCase() ?? '';

  return value === '1' || value === 'true';
}

/**
 * Строгая проверка HTTPS-origin (10I default), либо opt-in private origin.
 * allowPrivate=true допускает http/IP/localhost/порт, но path/query/учётные данные запрещены.
 */
export function normalizePhotoOrigin(raw: string, allowPrivate = false): string | null {
  return normalizeAllowedOrigin(raw, allowPrivate);
}

export async function loadPhotoSettingsRow(
  db: Database,
  companyId: string,
): Promise<PhotoSettingsRow | undefined> {
  const rows = await db
    .select()
    .from(photoLibrarySettings)
    .where(eq(photoLibrarySettings.companyId, companyId))
    .limit(1);
  const row = rows[0];

  return row === undefined
    ? undefined
    : {
        id: row.id,
        companyId: row.companyId,
        enabled: row.enabled,
        url: row.url,
        lastCheckStatus: row.lastCheckStatus,
        lastCheckAt: row.lastCheckAt,
        lastError: row.lastError,
        updatedAt: row.updatedAt,
      };
}

function envValue(name: string): string | null {
  const value = process.env[name]?.trim() ?? '';

  return value.length === 0 ? null : value;
}

/**
 * Эффективная конфигурация: настройки компании (url/enabled) + ключ в
 * integration_secrets kind='photo' (write-only), fallback на env.
 */
export async function resolvePhotoConnection(
  db: Database,
  companyId: string,
  transport: PhotoLibraryTransport,
): Promise<PhotoConnection> {
  if (!transport.available) {
    throw new AppError(
      'PHOTO_LIBRARY_NOT_CONFIGURED',
      transport.unavailableReason ?? 'Фото-сервер не подключён',
      503,
    );
  }

  const row = await loadPhotoSettingsRow(db, companyId);
  const envUrl = envValue('PHOTO_LIBRARY_URL');
  const envKey = envValue('PHOTO_LIBRARY_API_KEY');
  const configured = row === undefined ? Boolean(envUrl && envKey) : row.enabled;
  const rawUrl = row?.url ?? envUrl;
  const secret = await getSecret(db, { companyId, kind: PHOTO_KEY, integrationId: companyId });
  const rawKey = typeof secret?.['apiKey'] === 'string' ? secret['apiKey'] : envKey;

  if (!configured || rawUrl === null || rawKey === null) {
    throw new AppError(
      'PHOTO_LIBRARY_NOT_CONFIGURED',
      'Сервер фотографий не подключён. Задайте адрес и ключ в настройках CRM.',
      503,
    );
  }

  const origin = normalizePhotoOrigin(rawUrl, photoPrivateOriginAllowed());
  if (origin === null) {
    throw new AppError(
      'PHOTO_LIBRARY_NOT_CONFIGURED',
      'Адрес фотобазы должен быть публичным HTTPS-именем без пути и учётных данных.',
      503,
    );
  }

  return { transport, origin, key: rawKey };
}

function photoRequest(
  connection: PhotoConnection,
  input: {
    readonly path: string;
    readonly method: 'GET' | 'POST';
    readonly accept: string;
    readonly body?: string;
    readonly timeoutMs: number;
    readonly maxBytes: number;
  },
): Promise<PhotoTransportResponse> {
  return connection.transport
    .request({
      url: `${connection.origin}${input.path}`,
      method: input.method,
      headers: {
        authorization: `Bearer ${connection.key}`,
        accept: input.accept,
        ...(input.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(input.body === undefined ? {} : { body: input.body }),
      timeoutMs: input.timeoutMs,
      maxBytes: input.maxBytes,
    })
    .catch((error: unknown) => {
      if (error instanceof PhotoTransportError) {
        if (error.code === 'timeout') {
          throw new AppError('PHOTO_UPSTREAM_TIMEOUT', 'Сервер фотографий не ответил вовремя', 504);
        }
        if (error.code === 'too_large') {
          throw new AppError('PHOTO_RESPONSE_TOO_LARGE', 'Ответ фото-сервера больше допустимого', 502);
        }
        throw new AppError('PHOTO_UPSTREAM_UNAVAILABLE', 'Не удалось связаться с сервером фотографий', 502);
      }
      throw error;
    });
}

function mapUpstreamStatus(status: number, image: boolean): never {
  if (status === 400) {
    throw new AppError('PHOTO_QUERY_INVALID', 'Проверьте параметры поиска фотографий', 400);
  }
  if (status === 401 || status === 403 || status === 428) {
    throw new AppError('PHOTO_UPSTREAM_ACCESS_DENIED', 'Сервер фотографий отклонил ключ CRM', 502);
  }
  if (status === 429 || status === 503) {
    throw new AppError('PHOTO_UPSTREAM_BUSY', 'Сервер фотографий временно занят', 503);
  }
  if (status === 404 && image) {
    throw new AppError('PHOTO_NOT_FOUND', 'Фотография не найдена', 404);
  }
  if (status >= 300 && status < 400) {
    throw new AppError('PHOTO_UPSTREAM_REDIRECT', 'Перенаправления фото-сервера не поддерживаются', 502);
  }
  throw new AppError('PHOTO_UPSTREAM_UNAVAILABLE', 'Сервер фотографий временно недоступен', 502);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function badResponse(): never {
  throw new AppError('PHOTO_INVALID_RESPONSE', 'Сервер фотографий вернул некорректный ответ', 502);
}

function text(value: unknown, max: number): string {
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f\u007f]/u.test(value)) badResponse();

  return value;
}

function integer(value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): number {
  if (!Number.isSafeInteger(value) || Number(value) < min || Number(value) > max) badResponse();

  return Number(value);
}

function strings(value: unknown, maxLength: number, maxItems = 1_000): string[] {
  if (!Array.isArray(value) || value.length > maxItems) badResponse();

  return value.map((item) => text(item, maxLength));
}

function parseJsonBody(response: PhotoTransportResponse, key: string): unknown {
  if (response.status !== 200) mapUpstreamStatus(response.status, false);
  const contentType = response.headers['content-type'] ?? '';
  if (!/^application\/json(?:\s*;|\s*$)/iu.test(contentType)) badResponse();
  if (response.body.length === 0 || response.body.length > MAX_PHOTO_JSON_BYTES) badResponse();
  const raw = response.body.toString('utf8');
  if (raw.includes(key)) badResponse();

  try {
    return JSON.parse(raw) as unknown;
  } catch {
    badResponse();
  }
}

export interface PhotoSearchQuery {
  readonly article: string;
  readonly brand?: string | null;
  readonly limit?: number;
  readonly cursor?: string | null;
}

export interface PhotoSearchItem {
  readonly id: string;
  readonly photoId: string;
  readonly brand: string;
  readonly article: string;
  readonly url: string;
  readonly size: number;
  readonly mime: string;
  readonly width: number;
  readonly height: number;
  readonly confidence: string;
  readonly sourceIds: readonly string[];
  readonly occurrences: number;
  readonly rightsStatus: readonly string[];
  readonly publishable: false;
  readonly requiresReview: false;
  readonly factoryOEVerified: boolean;
}

export interface PhotoSearchResult {
  readonly items: readonly PhotoSearchItem[];
  readonly nextCursor: string | null;
  readonly total: number;
  readonly article: string;
  readonly brand: string | null;
  readonly matchMode: 'exact' | 'normalized' | 'none';
  readonly ambiguous: boolean;
  readonly articleVariants: readonly { readonly brand: string; readonly articles: readonly string[] }[];
  readonly includeCandidates: false;
}

function normalizeSearchInput(input: PhotoSearchQuery): {
  article: string;
  brand: string;
  limit: number;
  cursor: string | null;
} {
  const article = typeof input.article === 'string' ? input.article.normalize('NFC').trim() : '';

  if (article.length < 1 || article.length > 240 || /[\u0000-\u001f\u007f]/u.test(article)) {
    throw new ValidationError('Артикул: 1–240 символов без control-символов');
  }
  const brandRaw = input.brand ?? '';
  const brand = typeof brandRaw === 'string' ? brandRaw.normalize('NFC').trim() : '';
  if (brand.length > 160 || /[\u0000-\u001f\u007f]/u.test(brand)) {
    throw new ValidationError('Бренд: до 160 символов без control-символов');
  }
  const limit = input.limit ?? 100;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
    throw new ValidationError('limit: 1–200');
  }
  const cursor = input.cursor ?? null;
  if (cursor !== null && !/^[A-Za-z0-9_-]{1,1000}$/u.test(cursor)) {
    throw new ValidationError('Некорректный cursor');
  }

  return { article, brand, limit, cursor };
}

function parseSearchResult(value: unknown, limit: number, query: { article: string; brand: string }): PhotoSearchResult {
  const data = isRecord(value) ? value : badResponse();
  if (
    !Array.isArray(data['items']) ||
    data['items'].length > limit ||
    !Array.isArray(data['articleVariants']) ||
    data['articleVariants'].length > 10_000 ||
    !['exact', 'normalized', 'none'].includes(String(data['matchMode'])) ||
    data['includeCandidates'] !== false
  ) {
    badResponse();
  }

  let nextCursor: string | null = null;
  if (data['nextCursor'] !== null) {
    nextCursor = text(data['nextCursor'], MAX_PHOTO_CURSOR);
    if (nextCursor.length === 0 || !/^[A-Za-z0-9_-]+$/u.test(nextCursor)) badResponse();
  }

  const items = data['items'].map((raw): PhotoSearchItem => {
    const row = isRecord(raw) ? raw : badResponse();
    const id = text(row['id'], 64);
    const photoId = text(row['photoId'], 64);
    const mime = text(row['mime'], 40);
    if (!PHOTO_HASH.test(id) || !PHOTO_HASH.test(photoId) || !(PHOTO_MIME_TYPES as readonly string[]).includes(mime)) {
      badResponse();
    }
    if (row['requiresReview'] !== false || !['manual_confirmed', 'published_catalogue_number', 'filename_convention'].includes(String(row['confidence']))) {
      badResponse();
    }
    const sourceIds = strings(row['sourceIds'], 120);
    if (sourceIds.some((source) => !/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/u.test(source))) badResponse();

    return {
      id,
      photoId,
      brand: text(row['brand'], 160),
      article: text(row['article'], 240),
      url: `/api/catalog/photos/${id}`,
      size: integer(row['size'], 1, MAX_PHOTO_BYTES),
      mime,
      width: integer(row['width'], 1, 50_000_000),
      height: integer(row['height'], 1, 50_000_000),
      confidence: text(row['confidence'], 80),
      sourceIds,
      occurrences: integer(row['occurrences'], 1),
      rightsStatus: strings(row['rightsStatus'], 100),
      publishable: false,
      requiresReview: false,
      factoryOEVerified: row['factoryOEVerified'] === true,
    };
  });

  const total = integer(data['total'], 0);
  if (items.length > total) badResponse();
  const brand = data['brand'] === null ? null : text(data['brand'], 160);
  const article = text(data['article'], 240);
  if (brand === null ? false : true) {
    // Сервер должен эхо-подтвердить запрос; без этого сопоставление не считается безопасным.
    if (brand === null || brand.normalize('NFC').toLowerCase() !== query.brand.normalize('NFC').toLowerCase()) badResponse();
  }
  if (article.normalize('NFC').toLowerCase() !== query.article.normalize('NFC').toLowerCase()) badResponse();

  return {
    items,
    nextCursor,
    total,
    article,
    brand,
    matchMode: data['matchMode'] as PhotoSearchResult['matchMode'],
    ambiguous: data['ambiguous'] === true,
    articleVariants: data['articleVariants'].map((raw) => {
      const row = isRecord(raw) ? raw : badResponse();

      return { brand: text(row['brand'], 160), articles: strings(row['articles'], 240, 100) };
    }),
    includeCandidates: false,
  };
}

export async function searchPhotoLibrary(
  db: Database,
  companyId: string,
  transport: PhotoLibraryTransport,
  input: PhotoSearchQuery,
): Promise<PhotoSearchResult> {
  const query = normalizeSearchInput(input);
  const connection = await resolvePhotoConnection(db, companyId, transport);
  const params = new URLSearchParams({ article: query.article, limit: String(query.limit) });
  if (query.brand.length > 0) params.set('brand', query.brand);
  if (query.cursor !== null) params.set('cursor', query.cursor);
  const response = await photoRequest(connection, {
    path: `/api/v1/photos?${params.toString()}`,
    method: 'GET',
    accept: 'application/json',
    timeoutMs: PHOTO_TIMEOUT_MS,
    maxBytes: MAX_PHOTO_JSON_BYTES,
  });
  const parsed = parseJsonBody(response, connection.key);

  return parseSearchResult(parsed, query.limit, { article: query.article, brand: query.brand });
}

export function detectPhotoMime(bytes: Buffer): (typeof PHOTO_MIME_TYPES)[number] | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
    bytes.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }

  return null;
}

export function assertPhotoByteLimit(size: number): void {
  if (size <= 0) throw new AppError('PHOTO_EMPTY', 'Фотография пуста', 502);
  if (size > MAX_PHOTO_BYTES) {
    throw new AppError('PHOTO_RESPONSE_TOO_LARGE', 'Фотография больше 100 МиБ', 502);
  }
}

/**
 * Загрузка фото-фолбэка в фотобиблиотеку (POST /api/v1/photos/import):
 * тело JSON с base64, сервер проверяет PIL/размеры/sha и кладёт объект+occurrence
 * source_id='avito-fallback'. Идемпотентно по sha. Байты в БД CRM не попадают.
 */
export async function importPhotoToLibrary(
  db: Database,
  companyId: string,
  transport: PhotoLibraryTransport,
  input: {
    readonly brand: string;
    readonly article: string;
    readonly sourceUrl: string;
    readonly sourceId?: string;
    readonly bytes: Buffer;
  },
): Promise<{ readonly sha256: string }> {
  const brand = typeof input.brand === 'string' ? input.brand.normalize('NFC').trim() : '';
  const article = typeof input.article === 'string' ? input.article.normalize('NFC').trim() : '';
  const sourceUrl = typeof input.sourceUrl === 'string' ? input.sourceUrl.trim() : '';
  if (brand.length === 0 || brand.length > 500 || /[\u0000-\u001f\u007f]/u.test(brand)) {
    throw new ValidationError('Некорректный бренд для импорта фото');
  }
  if (article.length === 0 || article.length > 500 || /[\u0000-\u001f\u007f]/u.test(article)) {
    throw new ValidationError('Некорректный артикул для импорта фото');
  }
  if (sourceUrl.length === 0 || sourceUrl.length > 2048) {
    throw new ValidationError('Некорректный sourceUrl для импорта фото');
  }
  if (input.bytes.length < 10 * 1024 || input.bytes.length > MAX_PHOTO_BYTES) {
    throw new ValidationError('Фото для импорта: 10 КБ–10 МБ');
  }

  const connection = await resolvePhotoConnection(db, companyId, transport);
  const body = JSON.stringify({
    brand,
    article,
    sourceUrl,
    ...(input.sourceId === undefined || input.sourceId.length === 0 ? {} : { sourceId: input.sourceId }),
    imageBase64: input.bytes.toString('base64'),
  });
  if (Buffer.byteLength(body, 'utf8') > 14 * 1024 * 1024) {
    throw new ValidationError('Фото для импорта больше допустимого размера запроса');
  }
  const response = await photoRequest(connection, {
    path: '/api/v1/photos/import',
    method: 'POST',
    accept: 'application/json',
    body,
    timeoutMs: 60_000,
    maxBytes: MAX_PHOTO_JSON_BYTES,
  });
  if (response.status !== 200) mapUpstreamStatus(response.status, false);
  const contentType = response.headers['content-type'] ?? '';
  if (!/^application\/json(?:\s*;|\s*$)/iu.test(contentType)) badResponse();
  let parsed: unknown;
  try {
    parsed = JSON.parse(response.body.toString('utf8')) as unknown;
  } catch {
    badResponse();
  }
  if (
    !isRecord(parsed) ||
    parsed['status'] !== 'ok' ||
    typeof parsed['sha256'] !== 'string' ||
    !PHOTO_HASH.test(parsed['sha256'])
  ) {
    badResponse();
  }
  const sha256 = parsed['sha256'];

  return { sha256 };
}

export async function fetchPhotoImage(
  db: Database,
  companyId: string,
  transport: PhotoLibraryTransport,
  sha256: string,
): Promise<{ readonly body: Buffer; readonly mime: string; readonly size: number }> {
  if (!PHOTO_HASH.test(sha256)) throw new AppError('PHOTO_NOT_FOUND', 'Фотография не найдена', 404);
  const connection = await resolvePhotoConnection(db, companyId, transport);
  const response = await photoRequest(connection, {
    path: `/api/v1/images/${sha256}`,
    method: 'GET',
    accept: PHOTO_MIME_TYPES.join(', '),
    timeoutMs: IMAGE_TIMEOUT_MS,
    maxBytes: MAX_PHOTO_BYTES,
  });

  if (response.status !== 200) mapUpstreamStatus(response.status, true);
  assertPhotoByteLimit(response.body.length);
  const mime = detectPhotoMime(response.body);
  if (mime === null) {
    throw new AppError('PHOTO_INVALID_RESPONSE', 'Фото-сервер вернул неподдерживаемый файл', 502);
  }

  return { body: response.body, mime, size: response.body.length };
}

export interface PhotoBulkImage {
  readonly id: string;
  readonly photoId: string;
  readonly mime: string;
  readonly size: number;
  readonly width: number | null;
  readonly height: number | null;
  readonly sourceBrand: string | null;
  readonly sourceArticle: string | null;
  readonly matchMode: string | null;
}

export interface PhotoBulkLookup {
  readonly brand: string;
  readonly article: string;
  readonly status: 'found' | 'missing' | 'ambiguous' | 'unavailable';
  /** exact | brand_alias | article_variant (или null у старого сервера). */
  readonly matchMode: string | null;
  readonly images: readonly PhotoBulkImage[];
}

export interface PhotoBulkResult {
  readonly items: readonly PhotoBulkLookup[];
  readonly partial: boolean;
  readonly generation: string | null;
  readonly snapshotId: string | null;
}

function optionalText(value: unknown, max: number): string | null {
  if (value === undefined || value === null) return null;

  return text(value, max);
}

function parseBulkImage(raw: unknown): PhotoBulkImage {
  const row = isRecord(raw) ? raw : badResponse();
  const id = text(row['id'], 64);
  const photoId = optionalText(row['photoId'], 64) ?? id;
  const mime = text(row['mime'], 40);
  if (!PHOTO_HASH.test(id) || !PHOTO_HASH.test(photoId) || !(PHOTO_MIME_TYPES as readonly string[]).includes(mime)) {
    badResponse();
  }
  if (row['requiresReview'] !== undefined && row['requiresReview'] !== false) badResponse();
  if (row['publishable'] !== undefined && row['publishable'] !== false) badResponse();
  const sourceBrand = optionalText(row['sourceBrand'] ?? row['brand'], 160);
  const sourceArticle = optionalText(row['sourceArticle'] ?? row['article'], 240);
  const matchMode = optionalText(row['matchMode'], 40);

  return {
    id,
    photoId,
    mime,
    size: integer(row['size'], 1, MAX_PHOTO_BYTES),
    width: row['width'] === undefined ? null : integer(row['width'], 1, 50_000_000),
    height: row['height'] === undefined ? null : integer(row['height'], 1, 50_000_000),
    sourceBrand,
    sourceArticle,
    matchMode,
  };
}

/** Bulk-метаданные для 10I2: пары article+brand, батчами ≤500; без скачивания фото. */
export async function lookupPhotoMetadataBulk(
  db: Database,
  companyId: string,
  transport: PhotoLibraryTransport,
  input: {
    readonly items: readonly { readonly article: string; readonly brand: string }[];
    readonly generation?: string | null;
    readonly snapshotId?: string | null;
  },
): Promise<PhotoBulkResult> {
  if (!Array.isArray(input.items) || input.items.length === 0 || input.items.length > 500) {
    throw new ValidationError('Bulk: 1–500 пар article+brand');
  }
  const normalized = input.items.map((item) => {
    const article = typeof item.article === 'string' ? item.article.normalize('NFC').trim() : '';
    const brand = typeof item.brand === 'string' ? item.brand.normalize('NFC').trim() : '';
    if (
      article.length === 0 ||
      article.length > 240 ||
      brand.length === 0 ||
      brand.length > 160 ||
      /[\u0000-\u001f\u007f]/u.test(article) ||
      /[\u0000-\u001f\u007f]/u.test(brand)
    ) {
      throw new ValidationError('Bulk: некорректная пара article+brand');
    }

    return { article, brand };
  });
  const connection = await resolvePhotoConnection(db, companyId, transport);
  const response = await photoRequest(connection, {
    path: '/api/v1/photos/bulk',
    method: 'POST',
    accept: 'application/json',
    body: JSON.stringify({
      items: normalized,
      ...(input.generation ? { generation: input.generation } : {}),
      ...(input.snapshotId ? { snapshotId: input.snapshotId } : {}),
    }),
    timeoutMs: BULK_TIMEOUT_MS,
    maxBytes: MAX_PHOTO_JSON_BYTES,
  });
  const parsed = parseJsonBody(response, connection.key);
  const data = isRecord(parsed) ? parsed : badResponse();
  if (!Array.isArray(data['items']) || data['items'].length !== normalized.length) badResponse();
  const rawGeneration = data['generation'];
  const generation =
    typeof rawGeneration === 'number' && Number.isSafeInteger(rawGeneration) && rawGeneration >= 0
      ? String(rawGeneration)
      : optionalText(rawGeneration, 80);
  const snapshotId = optionalText(data['snapshotId'], 80);
  if (snapshotId !== null && !PHOTO_HASH.test(snapshotId)) badResponse();
  const items = data['items'].map((raw, index): PhotoBulkLookup => {
    const requested = normalized[index]!;
    const row = isRecord(raw) ? raw : badResponse();
    const status = String(row['status']);
    if (!['found', 'missing', 'ambiguous', 'unavailable'].includes(status)) badResponse();
    const imagesRaw = row['images'] ?? [];
    if (!Array.isArray(imagesRaw) || imagesRaw.length > 50) badResponse();
    const images = imagesRaw.map(parseBulkImage);
    const unique = new Map<string, PhotoBulkImage>();

    for (const image of images) {
      const previous = unique.get(image.id);
      if (previous !== undefined && (previous.mime !== image.mime || previous.size !== image.size)) badResponse();
      unique.set(image.id, image);
    }

    return {
      brand: optionalText(row['brand'], 160) ?? requested.brand,
      article: optionalText(row['article'], 240) ?? requested.article,
      status: status as PhotoBulkLookup['status'],
      matchMode: optionalText(row['matchMode'], 40),
      images: [...unique.values()],
    };
  });

  return {
    items,
    partial: items.some((item) => item.status === 'unavailable'),
    generation,
    snapshotId,
  };
}

export const MAX_THUMB_BYTES = 5 * 1024 * 1024;
const BROWSE_TIMEOUT_MS = 20_000;
const THUMB_TIMEOUT_MS = 20_000;

export interface PhotoLibraryBrowseInput {
  readonly q?: string | null;
  readonly brand?: string | null;
  readonly article?: string | null;
  readonly limit?: number;
  readonly cursor?: string | null;
  readonly sort?: 'new' | 'brand';
}

export interface PhotoLibraryBrowseItem {
  readonly sha256: string;
  readonly brand: string;
  readonly article: string;
  readonly confidence: string;
  readonly rightsStatus: readonly string[];
  readonly sourceIds: readonly string[];
  readonly occurrences: number;
  readonly factoryOEVerified: boolean;
  readonly size: number;
  readonly mime: string;
  readonly width: number;
  readonly height: number;
  readonly createdAt: string;
  readonly thumbUrl: string;
}

export interface PhotoLibraryBrowseResult {
  readonly items: readonly PhotoLibraryBrowseItem[];
  readonly total: number;
  readonly nextCursor: string | null;
  readonly tookMs: number;
}

function optionalBoundedText(value: unknown, max: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') badResponse();
  const textValue = value.normalize('NFC').trim();
  if (textValue.length === 0) return null;
  if (textValue.length > max || /[\u0000-\u001f\u007f]/u.test(textValue)) badResponse();

  return textValue;
}

function parseBrowseItem(raw: unknown): PhotoLibraryBrowseItem {
  const row = isRecord(raw) ? raw : badResponse();
  const sha256 = text(row['sha256'], 64);
  if (!PHOTO_HASH.test(sha256)) badResponse();
  const thumbUrl = text(row['thumbUrl'], 500);
  if (!thumbUrl.startsWith('/api/v1/thumbs/') || /[\u0000-\u001f\u007f]/u.test(thumbUrl)) badResponse();
  const createdAt = text(row['createdAt'], 80);
  if (!Number.isFinite(Date.parse(createdAt))) badResponse();
  const confidence = text(row['confidence'], 80);
  if (!['published_catalogue_number', 'filename_convention', 'manual_confirmed'].includes(confidence)) {
    badResponse();
  }

  return {
    sha256,
    brand: text(row['brand'], 160),
    article: text(row['article'], 240),
    confidence,
    rightsStatus: strings(row['rightsStatus'], 100),
    sourceIds: strings(row['sourceIds'], 120),
    occurrences: integer(row['occurrences'], 0),
    factoryOEVerified: row['factoryOEVerified'] === true,
    size: integer(row['size'], 1, MAX_PHOTO_BYTES),
    mime: text(row['mime'], 40),
    width: integer(row['width'], 1, 50_000_000),
    height: integer(row['height'], 1, 50_000_000),
    createdAt,
    thumbUrl,
  };
}

export async function browsePhotoLibrary(
  db: Database,
  companyId: string,
  transport: PhotoLibraryTransport,
  input: PhotoLibraryBrowseInput,
): Promise<PhotoLibraryBrowseResult> {
  const q = optionalBoundedText(input.q, 120);
  const brand = optionalBoundedText(input.brand, 160);
  const article = optionalBoundedText(input.article, 240);
  const limit = input.limit ?? 48;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new ValidationError('limit: 1–100');
  }
  const cursor = optionalBoundedText(input.cursor, 1_000);
  if (cursor !== null && !/^[A-Za-z0-9_-]+$/u.test(cursor)) {
    throw new ValidationError('Некорректный cursor');
  }
  const sort = input.sort ?? 'new';
  if (sort !== 'new' && sort !== 'brand') throw new ValidationError('sort: new|brand');

  const connection = await resolvePhotoConnection(db, companyId, transport);
  const params = new URLSearchParams({ limit: String(limit), sort });
  if (q !== null) params.set('q', q);
  if (brand !== null) params.set('brand', brand);
  if (article !== null) params.set('article', article);
  if (cursor !== null) params.set('cursor', cursor);
  const response = await photoRequest(connection, {
    path: `/api/v1/library/photos?${params.toString()}`,
    method: 'GET',
    accept: 'application/json',
    timeoutMs: BROWSE_TIMEOUT_MS,
    maxBytes: MAX_PHOTO_JSON_BYTES,
  });
  const data = isRecord(parseJsonBody(response, connection.key)) ? (parseJsonBody(response, connection.key) as Record<string, unknown>) : badResponse();
  if (!Array.isArray(data['items']) || data['items'].length > limit) badResponse();
  const items = data['items'].map(parseBrowseItem);
  const total = integer(data['total'], 0);
  if (items.length > total) badResponse();
  const nextCursor = data['nextCursor'] === null ? null : text(data['nextCursor'], 1_000);
  if (nextCursor !== null && !/^[A-Za-z0-9_-]+$/u.test(nextCursor)) badResponse();

  return {
    items,
    total,
    nextCursor,
    tookMs: integer(data['tookMs'], 0),
  };
}

export interface PhotoLibraryStats {
  readonly objects: number;
  readonly occurrences: number;
  readonly brands: number;
  readonly articles: number;
  readonly sources: number;
  readonly rights: Readonly<Record<string, number>>;
  readonly updatedAt: string;
}

export async function getPhotoLibraryStats(
  db: Database,
  companyId: string,
  transport: PhotoLibraryTransport,
): Promise<PhotoLibraryStats> {
  const connection = await resolvePhotoConnection(db, companyId, transport);
  const response = await photoRequest(connection, {
    path: '/api/v1/library/stats',
    method: 'GET',
    accept: 'application/json',
    timeoutMs: BROWSE_TIMEOUT_MS,
    maxBytes: MAX_PHOTO_JSON_BYTES,
  });
  const parsed = parseJsonBody(response, connection.key);
  const data = isRecord(parsed) ? parsed : badResponse();
  if (!isRecord(data['rights'])) badResponse();
  const rights: Record<string, number> = {};
  for (const [key, value] of Object.entries(data['rights'])) {
    if (key.length === 0 || key.length > 80) badResponse();
    rights[key] = integer(value, 0);
  }
  const updatedAt = text(data['updatedAt'], 80);
  if (!Number.isFinite(Date.parse(updatedAt))) badResponse();

  return {
    objects: integer(data['objects'], 0),
    occurrences: integer(data['occurrences'], 0),
    brands: integer(data['brands'], 0),
    articles: integer(data['articles'], 0),
    sources: integer(data['sources'], 0),
    rights,
    updatedAt,
  };
}

export interface PhotoLibraryBrand {
  readonly brand: string;
  readonly photos: number;
}

export async function listPhotoLibraryBrands(
  db: Database,
  companyId: string,
  transport: PhotoLibraryTransport,
  input: { readonly q?: string | null; readonly limit?: number } = {},
): Promise<{ readonly items: readonly PhotoLibraryBrand[]; readonly total: number }> {
  const q = optionalBoundedText(input.q, 120);
  const limit = input.limit ?? 50;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
    throw new ValidationError('limit: 1–200');
  }
  const connection = await resolvePhotoConnection(db, companyId, transport);
  const params = new URLSearchParams({ limit: String(limit) });
  if (q !== null) params.set('q', q);
  const response = await photoRequest(connection, {
    path: `/api/v1/library/brands?${params.toString()}`,
    method: 'GET',
    accept: 'application/json',
    timeoutMs: BROWSE_TIMEOUT_MS,
    maxBytes: MAX_PHOTO_JSON_BYTES,
  });
  const parsed = parseJsonBody(response, connection.key);
  const data = isRecord(parsed) ? parsed : badResponse();
  if (!Array.isArray(data['items']) || data['items'].length > limit) badResponse();
  const items = data['items'].map((raw): PhotoLibraryBrand => {
    const row = isRecord(raw) ? raw : badResponse();

    return { brand: text(row['brand'], 160), photos: integer(row['photos'], 0) };
  });

  return { items, total: data['total'] === undefined ? items.length : integer(data['total'], 0) };
}

export interface PhotoLibraryArticle {
  readonly article: string;
  readonly brand: string;
  readonly photos: number;
}

export async function listPhotoLibraryArticles(
  db: Database,
  companyId: string,
  transport: PhotoLibraryTransport,
  input: { readonly brand?: string | null; readonly q?: string | null; readonly limit?: number } = {},
): Promise<{ readonly items: readonly PhotoLibraryArticle[]; readonly total: number }> {
  const brand = optionalBoundedText(input.brand, 160);
  const q = optionalBoundedText(input.q, 120);
  const limit = input.limit ?? 50;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
    throw new ValidationError('limit: 1–200');
  }
  const connection = await resolvePhotoConnection(db, companyId, transport);
  const params = new URLSearchParams({ limit: String(limit) });
  if (brand !== null) params.set('brand', brand);
  if (q !== null) params.set('q', q);
  const response = await photoRequest(connection, {
    path: `/api/v1/library/articles?${params.toString()}`,
    method: 'GET',
    accept: 'application/json',
    timeoutMs: BROWSE_TIMEOUT_MS,
    maxBytes: MAX_PHOTO_JSON_BYTES,
  });
  const parsed = parseJsonBody(response, connection.key);
  const data = isRecord(parsed) ? parsed : badResponse();
  if (!Array.isArray(data['items']) || data['items'].length > limit) badResponse();
  const items = data['items'].map((raw): PhotoLibraryArticle => {
    const row = isRecord(raw) ? raw : badResponse();

    return {
      article: text(row['article'], 240),
      brand: text(row['brand'], 160),
      photos: integer(row['photos'], 0),
    };
  });

  return { items, total: data['total'] === undefined ? items.length : integer(data['total'], 0) };
}

export async function fetchPhotoThumbnail(
  db: Database,
  companyId: string,
  transport: PhotoLibraryTransport,
  sha256: string,
  width = 320,
): Promise<{ readonly body: Buffer; readonly size: number }> {
  if (!PHOTO_HASH.test(sha256)) throw new AppError('PHOTO_NOT_FOUND', 'Фотография не найдена', 404);
  if (!Number.isSafeInteger(width) || width < 64 || width > 640) {
    throw new ValidationError('w: 64–640');
  }
  const connection = await resolvePhotoConnection(db, companyId, transport);
  const response = await photoRequest(connection, {
    path: `/api/v1/thumbs/${sha256}?w=${width}`,
    method: 'GET',
    accept: 'image/jpeg',
    timeoutMs: THUMB_TIMEOUT_MS,
    maxBytes: MAX_THUMB_BYTES,
  });
  if (response.status !== 200) mapUpstreamStatus(response.status, true);
  if (response.body.length === 0 || response.body.length > MAX_THUMB_BYTES) badResponse();
  if (!detectPhotoMime(response.body)?.includes('jpeg')) {
    // Thumb route по контракту возвращает JPEG; PNG/WEBP здесь не принимаются.
    badResponse();
  }
  const contentType = response.headers['content-type'] ?? '';
  if (contentType.length > 0 && !/^image\/jpeg(?:\s*;|\s*$)/iu.test(contentType)) badResponse();

  return { body: response.body, size: response.body.length };
}

/** Health-check без скачивания изображений и поиска. */
export async function checkPhotoConnection(
  db: Database,
  companyId: string,
  transport: PhotoLibraryTransport,
): Promise<{ readonly connected: boolean; readonly reason: string }> {
  const connection = await resolvePhotoConnection(db, companyId, transport);
  const response = await photoRequest(connection, {
    path: CONFIGURED_PATH,
    method: 'GET',
    accept: 'application/json',
    timeoutMs: 8_000,
    maxBytes: MAX_PHOTO_JSON_BYTES,
  });
  if (response.status !== 200) mapUpstreamStatus(response.status, false);

  return { connected: true, reason: '' };
}

export async function photoSecretConfigured(db: Database, companyId: string): Promise<boolean> {
  return hasSecret(db, companyId, PHOTO_KEY, companyId);
}
