import { describe, expect, it } from 'vitest'

import { offerPhotoOriginalUrl, offerPhotoUrl, normalizePhotoLookup } from './photo-lookup-api'
import { API_BASE_URL } from '../../lib/api'

const SHA = 'a'.repeat(64)

describe('photo-lookup-api: защита от внешних URL и честные статусы', () => {
  it('нормализует ok с относительным thumbUrl', () => {
    expect(
      normalizePhotoLookup({
        status: 'ok',
        photos: [{ sha256: SHA, thumbUrl: `/catalog/photos/${SHA}/thumb?w=320`, width: 640, height: 480, brand: 'BOSCH', article: 'A-1' }],
      }),
    ).toMatchObject({
      status: 'ok',
      photos: [{ sha256: SHA, width: 640, height: 480, brand: 'BOSCH', article: 'A-1' }],
    })
  })

  it('отбрасывает внешние thumbUrl и не делает из них фото', () => {
    expect(
      normalizePhotoLookup({ status: 'ok', photos: [{ sha256: SHA, thumbUrl: 'https://evil.test/photo.jpg' }] }),
    ).toEqual({ status: 'error', photos: [] })
  })

  it('disabled/empty/error остаются пустыми без выдуманных фото', () => {
    for (const status of ['empty', 'disabled', 'blocked_external', 'error'] as const) {
      expect(normalizePhotoLookup({ status, photos: [] })).toEqual({ status, photos: [] })
    }
  })

  it('строит только внутренние URL прокси', () => {
    expect(offerPhotoUrl(`/catalog/photos/${SHA}/thumb?w=320`)).toBe(`${API_BASE_URL}/catalog/photos/${SHA}/thumb?w=320`)
    expect(offerPhotoOriginalUrl(SHA)).toBe(`${API_BASE_URL}/catalog/photos/${SHA}`)
  })
})
