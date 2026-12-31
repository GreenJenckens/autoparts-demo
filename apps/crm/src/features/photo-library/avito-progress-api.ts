/**
 * Прогресс фонового поиска фото для Авито (task-130).
 *
 * Контракт GET /photo-library/avito-progress. Пока backend не готов, 404/405/501
 * и неполный ответ трактуются как «сервер не поддерживает», без фейковых цифр.
 */
import { API_BASE_URL, ApiError, apiFetch } from '../../lib/api'
import { asArray, asInt, asRecord, asString } from '../../lib/parse'

export const AVITO_PHOTO_SOURCES = ['library', 'supplier', 'manufacturer', 'google', 'yandex'] as const
export type AvitoPhotoSource = (typeof AVITO_PHOTO_SOURCES)[number]

export interface AvitoRecentPhotoDto {
  brand: string
  article: string
  source: AvitoPhotoSource | string
  sha256: string | null
  thumbUrl: string
  fetchedAt: string | null
}

export interface AvitoFeedStatsDto {
  adsCount: number
  photosCount: number
  photoMissing: number
  generatedAt: string | null
}

export interface AvitoPhotoProgressDto {
  totalPairs: number
  found: number
  notFound: number
  missing: number
  coveragePercent: number
  bySource: Record<'library' | 'supplier' | 'google' | 'yandex', number>
  lastFetchedAt: string | null
  lastActivityAt: string | null
  recent: AvitoRecentPhotoDto[]
  feed: AvitoFeedStatsDto | null
}

function invalid(message: string): ApiError {
  return new ApiError({ code: 'INVALID_RESPONSE', message, status: 200 })
}

function readCount(record: Record<string, unknown>, key: string): number | null {
  const value = asInt(record[key])
  return value !== null && value >= 0 ? value : null
}

function normalizeRecent(value: unknown): AvitoRecentPhotoDto | null {
  const record = asRecord(value)
  if (!record) return null
  const brand = asString(record['brand'])
  const article = asString(record['article'])
  const source = asString(record['source'])
  const thumbUrl = asString(record['thumbUrl'])
  if (!brand || !article || !source || !thumbUrl) return null
  if (!/^https?:\/\//u.test(thumbUrl) && !thumbUrl.startsWith('/')) return null
  return {
    brand,
    article,
    source,
    sha256: asString(record['sha256']),
    thumbUrl,
    fetchedAt: asString(record['fetchedAt']),
  }
}

function normalizeFeed(value: unknown): AvitoFeedStatsDto | null {
  const record = asRecord(value)
  if (!record) return null
  const adsCount = readCount(record, 'adsCount')
  const photosCount = readCount(record, 'photosCount')
  const photoMissing = readCount(record, 'photoMissing')
  if (adsCount === null || photosCount === null || photoMissing === null) return null
  return { adsCount, photosCount, photoMissing, generatedAt: asString(record['generatedAt']) }
}

export function normalizeAvitoPhotoProgress(payload: unknown): AvitoPhotoProgressDto {
  const record = asRecord(payload)
  if (!record) throw invalid('Сервер не вернул прогресс фото для Авито.')
  const totalPairs = readCount(record, 'totalPairs')
  const found = readCount(record, 'found')
  const notFound = readCount(record, 'notFound')
  const missing = readCount(record, 'missing')
  const coverageRaw = record['coveragePercent']
  const coveragePercent = typeof coverageRaw === 'number' && Number.isFinite(coverageRaw) ? Math.min(100, Math.max(0, coverageRaw)) : null
  const bySourceRaw = asRecord(record['bySource'])
  const bySource = {
    library: bySourceRaw ? readCount(bySourceRaw, 'library') : null,
    supplier: bySourceRaw ? readCount(bySourceRaw, 'supplier') : null,
    google: bySourceRaw ? readCount(bySourceRaw, 'google') : null,
    yandex: bySourceRaw ? readCount(bySourceRaw, 'yandex') : null,
  }
  if (
    totalPairs === null ||
    found === null ||
    notFound === null ||
    missing === null ||
    coveragePercent === null ||
    bySource.library === null ||
    bySource.supplier === null ||
    bySource.google === null ||
    bySource.yandex === null
  ) {
    throw invalid('Сервер не вернул обязательные поля прогресса фото для Авито.')
  }
  return {
    totalPairs,
    found,
    notFound,
    missing,
    coveragePercent,
    bySource: bySource as AvitoPhotoProgressDto['bySource'],
    lastFetchedAt: asString(record['lastFetchedAt']),
    lastActivityAt: asString(record['lastActivityAt']),
    recent: asArray(record['recent'])
      .map(normalizeRecent)
      .filter((photo): photo is AvitoRecentPhotoDto => photo !== null)
      .slice(0, 24),
    feed: normalizeFeed(record['feed']),
  }
}

export async function fetchAvitoPhotoProgress(): Promise<AvitoPhotoProgressDto> {
  return normalizeAvitoPhotoProgress(await apiFetch<unknown>('/photo-library/avito-progress'))
}

/** thumbUrl из ответа: относительный путь — наш API; абсолютный — только http(s) (без javascript). */
export function avitoPhotoThumbUrl(url: string): string {
  if (/^https?:\/\//u.test(url)) return url
  return `${API_BASE_URL}${url.startsWith('/api/v1/') ? url.slice('/api/v1'.length) : url}`
}

export function isAvitoProgressUnsupported(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 404 || error.status === 405 || error.status === 501 || error.code === 'INVALID_RESPONSE')
}
