/**
 * Фото оффера из нашей фото-библиотеки (task-114).
 *
 * API отдаёт только sha256 и относительный thumbUrl на наш прокси;
 * внешние URL фото-сервера в UI не попадают. Выключенная/недоступная
 * библиотека — честный пустой статус, а не ошибка страницы.
 */
import { API_BASE_URL, apiFetch } from '../../lib/api'
import { asArray, asInt, asRecord, asString } from '../../lib/parse'

export const PHOTO_LOOKUP_STATUSES = ['ok', 'empty', 'disabled', 'blocked_external', 'error'] as const
export type PhotoLookupStatus = (typeof PHOTO_LOOKUP_STATUSES)[number]

export interface OfferPhotoDto {
  sha256: string
  /** Относительный путь на наш /catalog/photos/:sha256/thumb; без внешнего origin. */
  thumbUrl: string
  width?: number
  height?: number
  article?: string
  brand?: string
}

export interface OfferPhotoLookupDto {
  status: PhotoLookupStatus
  photos: OfferPhotoDto[]
  reason?: string
}

function normalizePhoto(value: unknown): OfferPhotoDto | null {
  const record = asRecord(value)
  const sha256 = record ? asString(record['sha256']) : null
  const thumbUrl = record ? asString(record['thumbUrl']) : null
  if (!record || !sha256 || !/^[0-9a-f]{64}$/u.test(sha256) || !thumbUrl || !thumbUrl.startsWith('/catalog/photos/')) return null
  const photo: OfferPhotoDto = { sha256, thumbUrl }
  const width = asInt(record['width'])
  const height = asInt(record['height'])
  if (width !== null) photo.width = width
  if (height !== null) photo.height = height
  const article = asString(record['article'])
  const brand = asString(record['brand'])
  if (article !== null) photo.article = article
  if (brand !== null) photo.brand = brand
  return photo
}

export function normalizePhotoLookup(value: unknown): OfferPhotoLookupDto {
  const record = asRecord(value)
  const status = record ? asString(record['status']) : null
  const normalizedStatus = PHOTO_LOOKUP_STATUSES.includes(status as PhotoLookupStatus) ? (status as PhotoLookupStatus) : 'error'
  const photos = asArray(record?.['photos'])
    .map(normalizePhoto)
    .filter((photo): photo is OfferPhotoDto => photo !== null)
  const reason = record ? asString(record['reason']) : null
  const finalStatus = photos.length > 0 ? 'ok' : normalizedStatus === 'ok' ? 'error' : normalizedStatus
  return { status: finalStatus, photos, ...(reason ? { reason } : {}) }
}

export async function lookupOfferPhoto(input: { brand: string; article: string; limit?: number }): Promise<OfferPhotoLookupDto> {
  const query = new URLSearchParams({
    brand: input.brand.trim(),
    article: input.article.trim(),
    limit: String(input.limit ?? 2),
  })
  const payload = await apiFetch<unknown>(`/catalog/photos/lookup?${query.toString()}`)
  return normalizePhotoLookup(payload)
}

/** URL нашего прокси для <img>; затемняет только относительный путь, не внешний origin. */
export function offerPhotoUrl(path: string): string {
  return `${API_BASE_URL}${path.startsWith('/') ? path : `/${path}`}`
}

export function offerPhotoOriginalUrl(sha256: string): string {
  return `${API_BASE_URL}/catalog/photos/${encodeURIComponent(sha256)}`
}
