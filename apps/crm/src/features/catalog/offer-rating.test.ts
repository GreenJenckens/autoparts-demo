import { describe, expect, it } from 'vitest'

import { offerRatingView } from './offer-rating'

describe('offerRatingView: тексты рейтинга в строке', () => {
  it('три уровня с счётчиками и источником', () => {
    expect(offerRatingView({ positive: 3, negative: 0, manufacturerConfirmed: true, level: 'manufacturer' }, 'fapi')).toMatchObject({
      label: 'Подтверждено производителем', tone: 'success', detail: 'Подтверждено производителем. Подтверждают: 3 · Возражают: 0 · источник: FAPI',
    })
    expect(offerRatingView({ positive: 2, negative: 0, manufacturerConfirmed: false, level: 'suitable' }, 'supplier')).toMatchObject({
      label: 'Подойдёт', tone: 'success', detail: 'Подойдёт. Подтверждают: 2 · Возражают: 0 · источник: поставщик',
    })
    expect(offerRatingView({ positive: 1, negative: 2, manufacturerConfirmed: false, level: 'consultation' }, null)).toMatchObject({
      label: 'Нужна консультация', tone: 'warning',
    })
  })

  it('null/undefined → нейтральное «Кросс не подтверждён» без чисел', () => {
    expect(offerRatingView(null, null)).toMatchObject({ label: 'Кросс не подтверждён', tone: 'neutral' })
    expect(offerRatingView(undefined, 'fapi').detail).toBe('Кросс не подтверждён FAPI · источник: FAPI')
  })
})
