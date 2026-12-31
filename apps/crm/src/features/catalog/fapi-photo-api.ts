/**
 * Платное фото FAPI (task-124).
 *
 * Сначала GET кеша: если фото уже запрашивалось компанией — кредит не тратится.
 * POST с confirmCredits=true — только после явного подтверждения; url с сервера
 * относительный и всегда наш /api/v1/catalog/fapi/photos, внешних URL не принимаем.
 */
import { API_BASE_URL, ApiError, apiDownloadFile, apiFetch, describeApiError } from '../../lib/api'
import { asInt, asString, asRecord } from '../../lib/parse'

export const FAPI_PHOTO_CREDIT_COST = 50

export interface FapiPhotoCacheDto {
  status: 'cached' | 'not_fetched' | 'blocked_external'
  url?: string
  reason?: string
}

export interface FapiPhotoRequestDto {
  status: 'ok'
  url: string
  creditsSpent: number
  cached: boolean
}

function photoPath(brand: string, article: string): string {
  return `/catalog/fapi/photos/${encodeURIComponent(brand.trim())}/${encodeURIComponent(article.trim())}`
}

/** Относительный URL сервера → абсолютный URL нашего API (без внешних origin). */
export function fapiPhotoUrl(url: string): string {
  if (!url.startsWith('/api/v1/catalog/fapi/photos/')) {
    throw new ApiError({ code: 'INVALID_RESPONSE', message: 'Сервер вернул неверный URL фото FAPI.', status: 200 })
  }
  return `${API_BASE_URL}${url.slice('/api/v1'.length)}`
}

/** GET кеша: 200 image/jpeg → object URL; 404 not_fetched; 503 blocked_external. */
export async function getCachedFapiPhoto(brand: string, article: string): Promise<FapiPhotoCacheDto> {
  try {
    const file = await apiDownloadFile(photoPath(brand, article))
    return { status: 'cached', url: URL.createObjectURL(file.blob) }
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      return { status: 'not_fetched' }
    }
    if (error instanceof ApiError && error.status === 503) {
      return { status: 'blocked_external', reason: 'FAPI недоступен' }
    }
    throw error
  }
}

/** POST платного фото; вызывать только после подтверждения 50 кредитов. */
export async function requestFapiPhoto(brand: string, article: string): Promise<FapiPhotoRequestDto> {
  const payload = await apiFetch<unknown>('/catalog/fapi/photos', {
    method: 'POST',
    json: { brand: brand.trim(), article: article.trim(), confirmCredits: true },
  })
  const record = asRecord(payload)
  const url = record ? asString(record['url']) : null
  if (!record || record['status'] !== 'ok' || !url) {
    throw new ApiError({ code: 'INVALID_RESPONSE', message: 'Сервер не вернул фото FAPI.', status: 200 })
  }
  return {
    status: 'ok',
    url: fapiPhotoUrl(url),
    creditsSpent: asInt(record['creditsSpent']) ?? 0,
    cached: record['cached'] === true,
  }
}

export function describeFapiPhotoError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 402 || error.code === 'FAPI_CREDITS_REQUIRED') return 'Закончились кредиты FAPI'
    if (error.status === 404 || error.code === 'FAPI_PHOTO_NOT_FOUND') return 'У FAPI нет фото'
    if (error.status === 409) {
      if (error.code === 'FAPI_MANUFACTURER_UNKNOWN') return 'Нет данных производителя FAPI — сначала выполните поиск аналогов'
      return 'Фото уже запрашивается'
    }
    if (error.status === 503) return 'FAPI недоступен'
    return describeApiError(error)
  }
  return 'Не удалось запросить фото FAPI'
}
