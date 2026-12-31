import { describe, expect, it } from 'vitest'

import {
  aiConfidenceLabel,
  aiKindLabel,
  defaultPhotoLimits,
  defaultQueryLimits,
  formatFileSize,
  formatOfferAvailability,
  formatPhotoLimit,
  formatResultTimestamp,
  mediaTypeLabel,
  mediaTypesLabel,
  moreOffersLabel,
  photoHint,
  pluralCount,
  pluralRu,
  readFileAsBase64,
  validateAiPhoto,
  validateQuery,
  validateVin,
} from './model'

const VALID_VIN = '000DEMAA5T0000001'
const PHOTO_LIMITS = defaultPhotoLimits()

describe('validateVin', () => {
  it('принимает 17 символов, верхний регистр и убирает пробельные символы', () => {
    expect(validateVin(` 000demaa 5t0000001 `)).toEqual({ ok: true, value: VALID_VIN })
    expect(validateVin(VALID_VIN)).toEqual({ ok: true, value: VALID_VIN })
  })

  it('отвергает пустой, короткий, длинный VIN и недопустимые I/O/Q/кириллицу', () => {
    expect(validateVin('   ')).toMatchObject({ ok: false })
    expect(validateVin('')).toMatchObject({ ok: false, error: expect.stringContaining('Введите VIN') })
    expect(validateVin('000DEMAA5T000000')).toMatchObject({
      ok: false,
      error: expect.stringContaining('ровно 17 символов'),
    })
    expect(validateVin('000DEMAA5T00000016')).toMatchObject({
      ok: false,
      error: expect.stringContaining('сейчас 18'),
    })
    expect(validateVin('000DEMAI5T0000001')).toMatchObject({
      ok: false,
      error: expect.stringContaining('кроме I, O и Q'),
    })
    expect(validateVin('000DEMAO5T0000001')).toMatchObject({ ok: false })
    expect(validateVin('000DEMAQ5T0000001')).toMatchObject({ ok: false })
    expect(validateVin('А123ВЕ45678901234')).toMatchObject({
      ok: false,
      error: expect.stringContaining('латинские буквы'),
    })
    expect(validateVin('000DEMAA-5T000000')).toMatchObject({ ok: false })
  })
})

describe('validateQuery', () => {
  const limits = defaultQueryLimits()

  it('trim и границы 2..300 из статуса', () => {
    expect(validateQuery('  фильтр  ', limits)).toEqual({ ok: true, value: 'фильтр' })
    expect(validateQuery('аб', limits)).toEqual({ ok: true, value: 'аб' })
    expect(validateQuery('   ', limits)).toMatchObject({ ok: false, error: 'Опишите, что нужно подобрать.' })
    expect(validateQuery('а', limits)).toMatchObject({
      ok: false,
      error: expect.stringContaining('минимум 2 символа'),
    })
    expect(validateQuery('a'.repeat(300), limits).ok).toBe(true)
    expect(validateQuery('a'.repeat(301), limits)).toMatchObject({
      ok: false,
      error: expect.stringContaining('длиннее 300 символов'),
    })
  })

  it('учитывает переданные сервером лимиты', () => {
    expect(validateQuery('абв', { minLength: 4, maxLength: 5 })).toMatchObject({
      ok: false,
      error: expect.stringContaining('минимум 4 символа'),
    })
    expect(validateQuery('абвгд', { minLength: 4, maxLength: 5 })).toEqual({ ok: true, value: 'абвгд' })
    expect(validateQuery('абвгде', { minLength: 4, maxLength: 5 })).toMatchObject({ ok: false })
  })
})

describe('validateAiPhoto и лимиты из статуса', () => {
  it('принимает JPEG/PNG/WebP в пределах maxBytes', () => {
    expect(validateAiPhoto({ type: 'image/jpeg', size: 1024 }, PHOTO_LIMITS)).toEqual({
      ok: true,
      value: 'image/jpeg',
    })
    expect(validateAiPhoto({ type: 'image/png', size: 8_388_608 }, PHOTO_LIMITS)).toEqual({
      ok: true,
      value: 'image/png',
    })
    expect(validateAiPhoto({ type: 'image/webp', size: 1 }, PHOTO_LIMITS)).toEqual({
      ok: true,
      value: 'image/webp',
    })
  })

  it('отвергает пустое фото, неподдерживаемый формат, пустой и слишком большой файл', () => {
    expect(validateAiPhoto(null, PHOTO_LIMITS)).toEqual({ ok: false, error: 'Прикрепите фото СТС.' })
    expect(validateAiPhoto({ type: 'image/gif', size: 100 }, PHOTO_LIMITS)).toMatchObject({
      ok: false,
      error: expect.stringContaining('JPEG, PNG или WebP'),
    })
    expect(validateAiPhoto({ type: 'application/pdf', size: 100 }, PHOTO_LIMITS).ok).toBe(false)
    expect(validateAiPhoto({ type: 'image/jpeg', size: 0 }, PHOTO_LIMITS)).toMatchObject({
      ok: false,
      error: expect.stringContaining('пустой'),
    })
    expect(validateAiPhoto({ type: 'image/jpeg', size: 8_388_609 }, PHOTO_LIMITS)).toMatchObject({
      ok: false,
      error: expect.stringContaining('больше 8 МБ'),
    })
  })

  it('использует лимиты статуса, а не только константы', () => {
    const limits = { maxBytes: 1_048_576, mediaTypes: ['image/png'] as const }
    expect(validateAiPhoto({ type: 'image/jpeg', size: 100 }, limits)).toMatchObject({ ok: false })
    expect(validateAiPhoto({ type: 'image/png', size: 1_048_577 }, limits)).toMatchObject({
      ok: false,
      error: expect.stringContaining('больше 1 МБ'),
    })
    expect(photoHint({ maxBytes: 1_048_576, mediaTypes: ['image/png'] })).toBe('PNG · до 1 МБ')
  })

  it('человеческие подписи форматов и размеров', () => {
    expect(mediaTypeLabel('image/jpeg')).toBe('JPEG')
    expect(mediaTypeLabel('image/png')).toBe('PNG')
    expect(mediaTypeLabel('image/webp')).toBe('WebP')
    expect(mediaTypesLabel(['image/jpeg', 'image/png', 'image/webp'])).toBe('JPEG, PNG или WebP')
    expect(mediaTypesLabel(['image/jpeg', 'image/png'])).toBe('JPEG или PNG')
    expect(mediaTypesLabel(['image/jpeg'])).toBe('JPEG')
    expect(formatPhotoLimit(8 * 1024 * 1024)).toBe('8 МБ')
    expect(formatPhotoLimit(1_572_864)).toBe('1,5 МБ')
    expect(formatPhotoLimit(512 * 1024)).toBe('512 КБ')
    expect(formatFileSize(512)).toBe('512 Б')
    expect(formatFileSize(2048)).toBe('2,0 КБ')
    expect(formatFileSize(1_572_864)).toBe('1,5 МБ')
    expect(formatFileSize(Number.NaN)).toBe('—')
  })
})

describe('readFileAsBase64', () => {
  it('возвращает base64 без data-префикса', async () => {
    const file = new File(['abc'], 'sts.jpg', { type: 'image/jpeg' })
    await expect(readFileAsBase64(file)).resolves.toBe('YWJj')
  })
})

describe('подписи и правила предметной области', () => {
  it('уверенность и тип позиции', () => {
    expect(aiConfidenceLabel('high')).toBe('Высокая уверенность ИИ')
    expect(aiConfidenceLabel('medium')).toBe('Средняя уверенность ИИ')
    expect(aiConfidenceLabel('low')).toBe('Требует проверки')
    expect(aiKindLabel('oem')).toBe('OEM')
    expect(aiKindLabel('aftermarket')).toBe('Аналог')
    expect(aiKindLabel('unknown')).toBe('Тип не указан')
  })

  it('доступность считается только по quantity и deliveryDays', () => {
    expect(formatOfferAvailability({ quantity: 4, deliveryDays: 1 })).toBe('В наличии: 4 шт.')
    expect(formatOfferAvailability({ quantity: 4, deliveryDays: 0 })).toBe('В наличии: 4 шт.')
    expect(formatOfferAvailability({ quantity: 0, deliveryDays: 2 })).toBe('Под заказ · 2 дн.')
    expect(formatOfferAvailability({ quantity: 3, deliveryDays: 3 })).toBe('Под заказ · 3 дн.')
    expect(formatOfferAvailability({ quantity: 0, deliveryDays: 0 })).toBe('Уточняйте наличие')
  })

  it('склонения и «Ещё N предложений»', () => {
    expect(pluralRu(1, 'позиция', 'позиции', 'позиций')).toBe('позиция')
    expect(pluralRu(2, 'позиция', 'позиции', 'позиций')).toBe('позиции')
    expect(pluralRu(5, 'позиция', 'позиции', 'позиций')).toBe('позиций')
    expect(pluralRu(11, 'позиция', 'позиции', 'позиций')).toBe('позиций')
    expect(pluralCount(0, 'позиция', 'позиции', 'позиций')).toBe('0 позиций')
    expect(moreOffersLabel(0)).toBeNull()
    expect(moreOffersLabel(1)).toBeNull()
    expect(moreOffersLabel(2)).toBe('Ещё 1 предложение')
    expect(moreOffersLabel(3)).toBe('Ещё 2 предложения')
    expect(moreOffersLabel(6)).toBe('Ещё 5 предложений')
  })

  it('время ответа форматируется только для валидной даты', () => {
    expect(formatResultTimestamp('2026-12-17T10:00:00.000Z')).toMatch(/\d{2}\.\d{2}\.\d{4}/)
    expect(formatResultTimestamp('')).toBeNull()
    expect(formatResultTimestamp('not-a-date')).toBeNull()
  })
})
