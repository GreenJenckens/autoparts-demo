/**
 * API фотобиблиотеки (T3: /api/v1/catalog/photos/library*).
 *
 * Типы продублированы здесь по CONTRACT.md §5.2/§6.2, чтобы не зависеть от
 * параллельной работы T3. Данные только читаются; права проверяет сервер
 * (catalog:read), картинки — приватный прокси с cookie-сессией.
 */

import { ApiError, ApiUnavailableError, API_BASE_URL, apiFetch, describeApiError } from '../../lib/api'
import { asArray, asBool, asInt, asRecord, asString } from '../../lib/parse'

export type PhotoConfidence = 'published_catalogue_number' | 'filename_convention' | 'manual_confirmed' | string

export interface PhotoLibraryItemDto {
  sha256: string
  brand: string
  article: string
  confidence: PhotoConfidence
  rightsStatus: string[]
  sourceIds: string[]
  occurrences: number
  factoryOEVerified: boolean
  size: number
  mime: string
  width: number
  height: number
  createdAt: string
  thumbUrl: string | null
}

export interface PhotoLibraryBrowseDto {
  items: PhotoLibraryItemDto[]
  total: number
  nextCursor: string | null
  tookMs: number
}

export interface PhotoLibraryStatsDto {
  objects: number
  occurrences: number
  brands: number
  articles: number
  sources: number
  rights: Record<string, number>
  updatedAt: string | null
}

export interface PhotoLibraryBrandDto {
  brand: string
  photos: number
}

export interface PhotoLibraryBrandsDto {
  items: PhotoLibraryBrandDto[]
  total: number
}

export interface PhotoLibraryQuery {
  q?: string
  brand?: string
  article?: string
  limit?: number
  cursor?: string | null
  sort?: 'new' | 'brand'
}

function invalidResponse(message: string): ApiError {
  return new ApiError({ code: 'INVALID_RESPONSE', message, status: 200 })
}

function normalizeItem(value: unknown): PhotoLibraryItemDto | null {
  const record = asRecord(value)
  const sha256 = record ? asString(record['sha256']) : null
  if (!record || !sha256) return null
  return {
    sha256,
    brand: asString(record['brand']) ?? '',
    article: asString(record['article']) ?? '',
    confidence: asString(record['confidence']) ?? 'unknown',
    rightsStatus: asArray(record['rightsStatus']).filter((item): item is string => typeof item === 'string'),
    sourceIds: asArray(record['sourceIds']).filter((item): item is string => typeof item === 'string'),
    occurrences: asInt(record['occurrences']) ?? 0,
    factoryOEVerified: asBool(record['factoryOEVerified']),
    size: asInt(record['size']) ?? 0,
    mime: asString(record['mime']) ?? 'image/jpeg',
    width: asInt(record['width']) ?? 0,
    height: asInt(record['height']) ?? 0,
    createdAt: asString(record['createdAt']) ?? '',
    thumbUrl: asString(record['thumbUrl']),
  }
}

export function normalizeStats(value: unknown): PhotoLibraryStatsDto {
  const record = asRecord(value)
  if (!record) throw invalidResponse('Сервер вернул неожиданный ответ статистики фотобиблиотеки.')
  const rightsRecord = asRecord(record['rights']) ?? {}
  return {
    objects: asInt(record['objects']) ?? 0,
    occurrences: asInt(record['occurrences']) ?? 0,
    brands: asInt(record['brands']) ?? 0,
    articles: asInt(record['articles']) ?? 0,
    sources: asInt(record['sources']) ?? 0,
    rights: Object.fromEntries(
      Object.entries(rightsRecord)
        .map(([key, count]) => [key, asInt(count) ?? 0] as const)
        .filter(([, count]) => count > 0),
    ),
    updatedAt: asString(record['updatedAt']),
  }
}

export function normalizeBrowse(value: unknown): PhotoLibraryBrowseDto {
  const record = asRecord(value)
  if (!record) throw invalidResponse('Сервер вернул неожиданный ответ списка фотографий.')
  return {
    items: asArray(record['items'])
      .map(normalizeItem)
      .filter((item): item is PhotoLibraryItemDto => item !== null),
    total: asInt(record['total']) ?? 0,
    nextCursor: asString(record['nextCursor']),
    tookMs: asInt(record['tookMs']) ?? 0,
  }
}

export function normalizeBrands(value: unknown): PhotoLibraryBrandsDto {
  const record = asRecord(value)
  if (!record) throw invalidResponse('Сервер вернул неожиданный ответ брендов фотобиблиотеки.')
  return {
    items: asArray(record['items'])
      .map((entry): PhotoLibraryBrandDto | null => {
        const row = asRecord(entry)
        const brand = row ? asString(row['brand']) : null
        if (!row || !brand) return null
        return { brand, photos: asInt(row['photos']) ?? 0 }
      })
      .filter((entry): entry is PhotoLibraryBrandDto => entry !== null),
    total: asInt(record['total']) ?? 0,
  }
}

function buildBrowseQuery(query: PhotoLibraryQuery): string {
  const params = new URLSearchParams()
  const q = query.q?.trim() ?? ''
  if (q.length > 0) params.set('q', q)
  if (query.brand) params.set('brand', query.brand)
  if (query.article) params.set('article', query.article)
  params.set('limit', String(Math.min(100, Math.max(1, Math.trunc(query.limit ?? 48)))))
  if (query.cursor) params.set('cursor', query.cursor)
  if (query.sort === 'brand') params.set('sort', 'brand')
  return params.toString()
}

/** GET /catalog/photos/library — browse (q/brand/article/cursor/sort). */
export async function fetchPhotoLibrary(query: PhotoLibraryQuery = {}): Promise<PhotoLibraryBrowseDto> {
  return normalizeBrowse(await apiFetch<unknown>(`/catalog/photos/library?${buildBrowseQuery(query)}`))
}

/** GET /catalog/photos/library/stats */
export async function fetchPhotoLibraryStats(): Promise<PhotoLibraryStatsDto> {
  return normalizeStats(await apiFetch<unknown>('/catalog/photos/library/stats'))
}

/** GET /catalog/photos/library/brands?q= */
export async function fetchPhotoLibraryBrands(q: string): Promise<PhotoLibraryBrandsDto> {
  const params = new URLSearchParams({ limit: '200' })
  const trimmed = q.trim()
  if (trimmed.length > 0) params.set('q', trimmed)
  return normalizeBrands(await apiFetch<unknown>(`/catalog/photos/library/brands?${params.toString()}`))
}

/** Миниатюра через приватный прокси CRM (cookie-сессия), 320 px. */
export function photoThumbUrl(sha256: string, width = 320): string {
  return `${API_BASE_URL}/catalog/photos/${encodeURIComponent(sha256)}/thumb?w=${width}`
}

/** Оригинал через приватный прокси CRM. */
export function photoOriginalUrl(sha256: string): string {
  return `${API_BASE_URL}/catalog/photos/${encodeURIComponent(sha256)}`
}

const PHOTO_LIBRARY_ERROR_HINTS: Record<string, string> = {
  PHOTO_LIBRARY_NOT_CONFIGURED: 'Фото-сервер не настроен: владелец не сохранил URL/API-ключ в Настройки → Интеграции.',
  FORBIDDEN: 'Нет прав на фотобиблиотеку (нужен catalog:read).',
  UNAUTHORIZED: 'Сессия истекла: войдите заново.',
  VALIDATION_ERROR: 'Сервер отклонил параметры поиска фотобиблиотеки.',
}

export function describePhotoLibraryError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code && PHOTO_LIBRARY_ERROR_HINTS[error.code]) return PHOTO_LIBRARY_ERROR_HINTS[error.code] ?? error.message
    if (error.code.startsWith('PHOTO_UPSTREAM_')) {
      return `Фото-сервер недоступен (${error.code}): ${error.message}`
    }
    if (error.status === 403) return PHOTO_LIBRARY_ERROR_HINTS['FORBIDDEN'] ?? describeApiError(error)
    if (error.status === 503) return PHOTO_LIBRARY_ERROR_HINTS['PHOTO_LIBRARY_NOT_CONFIGURED'] ?? describeApiError(error)
    return error.message
  }
  if (error instanceof ApiUnavailableError) {
    return 'Сервер CRM недоступен: фотобиблиотека не загружена. Проверьте связь и повторите.'
  }
  return describeApiError(error)
}
