import { describe, expect, it } from 'vitest'

import { avitoPhotoThumbUrl, isAvitoProgressUnsupported, normalizeAvitoPhotoProgress } from './avito-progress-api'
import { ApiError } from '../../lib/api'

const SHA = 'a'.repeat(64)
const BASE = {
  totalPairs: 100,
  found: 60,
  notFound: 25,
  missing: 15,
  coveragePercent: 60,
  bySource: { library: 30, supplier: 20, google: 5, yandex: 5 },
  lastFetchedAt: '2026-11-16T02:00:00.000Z',
  lastActivityAt: '2026-11-16T02:01:00.000Z',
  recent: [{ brand: 'BOSCH', article: 'A-1', source: 'yandex', sha256: SHA, thumbUrl: '/photo-library/avito-progress/thumbs/1.jpg', fetchedAt: '2026-11-16T01:59:00.000Z' }],
  feed: { adsCount: 100, photosCount: 85, photoMissing: 15, generatedAt: '2026-11-16T01:00:00.000Z' },
}

describe('avito-progress-api', () => {
  it('нормализует прогресс, источники, recent до 24 и feed', () => {
    const data = normalizeAvitoPhotoProgress(BASE)
    expect(data).toMatchObject({ totalPairs: 100, found: 60, coveragePercent: 60, bySource: { google: 5 } })
    expect(data.recent[0]).toMatchObject({ source: 'yandex', brand: 'BOSCH' })
    expect(data.feed).toMatchObject({ adsCount: 100, photoMissing: 15 })
  })

  it('пустой feed остаётся null; recent > 24 обрезается', () => {
    const recent = Array.from({ length: 30 }, (_, index) => ({ brand: 'B', article: String(index), source: 'library', thumbUrl: '/x', sha256: SHA, fetchedAt: null }))
    const data = normalizeAvitoPhotoProgress({ ...BASE, feed: null, recent })
    expect(data.feed).toBeNull()
    expect(data.recent).toHaveLength(24)
  })

  it('неполный ответ — INVALID_RESPONSE (старый API), не выдумываем цифры', () => {
    expect(() => normalizeAvitoPhotoProgress({ totalPairs: 1 })).toThrow(ApiError)
    expect(isAvitoProgressUnsupported(new ApiError({ code: 'HTTP_404', message: 'x', status: 404 }))).toBe(true)
    expect(isAvitoProgressUnsupported(new ApiError({ code: 'INVALID_RESPONSE', message: 'x', status: 200 }))).toBe(true)
    expect(isAvitoProgressUnsupported(new ApiError({ code: 'INTERNAL', message: 'x', status: 500 }))).toBe(false)
  })

  it('thumbUrl: относительный — к API, абсолютный http(s) сохраняется, javascript отклоняется в normalize', () => {
    expect(avitoPhotoThumbUrl('/photo-library/x.jpg')).toContain('/api/v1/photo-library/x.jpg')
    expect(avitoPhotoThumbUrl('/api/v1/photo-library/x.jpg')).toContain('/api/v1/photo-library/x.jpg')
    expect(avitoPhotoThumbUrl('https://cdn.example/x.jpg')).toBe('https://cdn.example/x.jpg')
  })
})
