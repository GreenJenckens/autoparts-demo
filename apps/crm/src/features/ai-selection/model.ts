/**
 * Модель экрана ИИ-подбора: валидация VIN/запроса/фото, подписи и форматирование.
 * Без сетевых вызовов и React — покрывается отдельными unit-тестами.
 */

import {
  AI_DEFAULT_MAX_PHOTO_BYTES,
  AI_DEFAULT_QUERY_MAX_LENGTH,
  AI_DEFAULT_QUERY_MIN_LENGTH,
  AI_SELECTION_MEDIA_TYPES,
  normalizeCrmVin,
  stripBase64DataUrl,
  type AiSelectionConfidence,
  type AiSelectionKind,
  type AiSelectionMediaType,
  type AiSelectionOffer,
} from '../../lib/ai-selection-api'

export const VIN_LENGTH = 17
export const VIN_PATTERN = /^[A-HJ-NPR-Z0-9]{17}$/u

export type FieldValidation<T = string> = { ok: true; value: T } | { ok: false; error: string }

export interface PhotoLimits {
  maxBytes: number
  mediaTypes: readonly AiSelectionMediaType[]
}

export interface QueryLimits {
  minLength: number
  maxLength: number
}

export interface AiFormErrors {
  vin?: string
  photo?: string
  query?: string
  consent?: string
}

/** Русская форма существительного после числа: 1 позиция, 2 позиции, 5 позиций. */
export function pluralRu(value: number, one: string, few: string, many: string): string {
  const abs = Math.abs(Math.trunc(value))
  const tens = abs % 100
  const units = abs % 10
  if (tens > 10 && tens < 20) return many
  if (units > 1 && units < 5) return few
  if (units === 1) return one
  return many
}

export function formatCount(value: number): string {
  return new Intl.NumberFormat('ru-RU').format(value)
}

export function pluralCount(value: number, one: string, few: string, many: string): string {
  return `${formatCount(value)} ${pluralRu(value, one, few, many)}`
}

export function normalizeVin(value: string): string {
  return normalizeCrmVin(value)
}

/** VIN: ровно 17 латинских букв/цифр, без I, O, Q; регистр и пробелы нормализуются. */
export function validateVin(raw: string): FieldValidation<string> {
  const value = normalizeVin(raw)
  if (value.length === 0) {
    return { ok: false, error: 'Введите VIN автомобиля — 17 символов.' }
  }
  if (/[^A-HJ-NPR-Z0-9]/u.test(value)) {
    return { ok: false, error: 'VIN может содержать только латинские буквы и цифры, кроме I, O и Q.' }
  }
  if (value.length !== VIN_LENGTH) {
    return {
      ok: false,
      error: `VIN должен содержать ровно ${VIN_LENGTH} символов (сейчас ${value.length}).`,
    }
  }
  return { ok: true, value }
}

/** Запрос: trim, длина в пределах лимитов из статуса API. */
export function validateQuery(raw: string, limits: QueryLimits): FieldValidation<string> {
  const value = raw.trim()
  if (value.length === 0) {
    return { ok: false, error: 'Опишите, что нужно подобрать.' }
  }
  if (value.length < limits.minLength) {
    return {
      ok: false,
      error: `Добавьте описание детали: минимум ${pluralCount(limits.minLength, 'символ', 'символа', 'символов')}.`,
    }
  }
  if (value.length > limits.maxLength) {
    return {
      ok: false,
      error: `Запрос длиннее ${limits.maxLength} ${pluralRu(limits.maxLength, 'символа', 'символов', 'символов')} (сейчас ${value.length}). Сократите описание.`,
    }
  }
  return { ok: true, value }
}

export function mediaTypeLabel(mediaType: AiSelectionMediaType): string {
  if (mediaType === 'image/jpeg') return 'JPEG'
  if (mediaType === 'image/png') return 'PNG'
  return 'WebP'
}

export function mediaTypesLabel(mediaTypes: readonly AiSelectionMediaType[]): string {
  const labels = mediaTypes.map(mediaTypeLabel)
  if (labels.length === 0) return AI_SELECTION_MEDIA_TYPES.map(mediaTypeLabel).join(', ')
  if (labels.length === 1) return labels[0] ?? ''
  if (labels.length === 2) return labels.join(' или ')
  return `${labels.slice(0, -1).join(', ')} или ${labels.at(-1)}`
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes < 1024) return `${Math.round(bytes)} Б`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace('.', ',')} КБ`
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} МБ`
}

/** Лимит размера для подсказки: 8 МиБ → «8 МБ», 1,5 МиБ → «1,5 МБ». */
export function formatPhotoLimit(maxBytes: number): string {
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) return formatFileSize(AI_DEFAULT_MAX_PHOTO_BYTES)
  if (maxBytes < 1024 * 1024) return `${Math.max(1, Math.round(maxBytes / 1024))} КБ`
  const megabytes = maxBytes / (1024 * 1024)
  const text = Number.isInteger(megabytes) ? String(megabytes) : megabytes.toFixed(1).replace('.', ',')
  return `${text} МБ`
}

export function photoHint(limits: PhotoLimits): string {
  return `${mediaTypesLabel(limits.mediaTypes)} · до ${formatPhotoLimit(limits.maxBytes)}`
}

export function defaultQueryLimits(): QueryLimits {
  return { minLength: AI_DEFAULT_QUERY_MIN_LENGTH, maxLength: AI_DEFAULT_QUERY_MAX_LENGTH }
}

export function defaultPhotoLimits(): PhotoLimits {
  return { maxBytes: AI_DEFAULT_MAX_PHOTO_BYTES, mediaTypes: [...AI_SELECTION_MEDIA_TYPES] }
}

/** Проверка файла фото СТС по MIME-типу и размеру из статуса. */
export function validateAiPhoto(
  file: Pick<File, 'type' | 'size'> | null | undefined,
  limits: PhotoLimits,
): FieldValidation<AiSelectionMediaType> {
  if (!file) {
    return { ok: false, error: 'Прикрепите фото СТС.' }
  }
  if (!(limits.mediaTypes as readonly string[]).includes(file.type)) {
    return {
      ok: false,
      error: `Формат не поддерживается. Загрузите ${mediaTypesLabel(limits.mediaTypes)}.`,
    }
  }
  if (file.size <= 0) {
    return { ok: false, error: 'Файл пустой. Выберите другое фото СТС.' }
  }
  if (file.size > limits.maxBytes) {
    return {
      ok: false,
      error: `Файл больше ${formatPhotoLimit(limits.maxBytes)}. Уменьшите фото и повторите.`,
    }
  }
  return { ok: true, value: file.type as AiSelectionMediaType }
}

/**
 * Читает файл как data URL и возвращает только base64 (без `data:…;base64,`).
 * Именно такой формат ждёт POST /ai-selection.
 */
export function readFileAsBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('Не удалось прочитать файл. Выберите другое фото СТС.'))
    reader.onload = () => {
      if (typeof reader.result !== 'string' || reader.result.length === 0) {
        reject(new Error('Не удалось прочитать файл. Выберите другое фото СТС.'))
        return
      }
      const cleaned = stripBase64DataUrl(reader.result)
      if (cleaned.length === 0) {
        reject(new Error('Не удалось прочитать файл. Выберите другое фото СТС.'))
        return
      }
      resolve(cleaned)
    }
    reader.readAsDataURL(file)
  })
}

export function aiConfidenceLabel(confidence: AiSelectionConfidence): string {
  if (confidence === 'high') return 'Высокая уверенность ИИ'
  if (confidence === 'medium') return 'Средняя уверенность ИИ'
  return 'Требует проверки'
}

export function aiKindLabel(kind: AiSelectionKind): string {
  if (kind === 'oem') return 'OEM'
  if (kind === 'aftermarket') return 'Аналог'
  return 'Тип не указан'
}

/**
 * Честная доступность только по данным лучшего оффера:
 * наличие — при quantity>0 и доставке ≤1 дня; иначе «под заказ» или «уточняйте».
 */
export function formatOfferAvailability(offer: Pick<AiSelectionOffer, 'quantity' | 'deliveryDays'>): string {
  if (offer.quantity > 0 && offer.deliveryDays <= 1) {
    return `В наличии: ${formatCount(offer.quantity)} шт.`
  }
  if (offer.quantity > 0 || offer.deliveryDays > 0) {
    return `Под заказ · ${offer.deliveryDays} дн.`
  }
  return 'Уточняйте наличие'
}

export function moreOffersLabel(totalOffers: number): string | null {
  const more = Math.max(0, totalOffers - 1)
  if (more === 0) return null
  return `Ещё ${pluralCount(more, 'предложение', 'предложения', 'предложений')}`
}

/** Реальное время ответа API в локальном формате; пустую/битую дату не выдумываем. */
export function formatResultTimestamp(value: string | null | undefined): string | null {
  if (!value) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return new Intl.DateTimeFormat('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date)
}
