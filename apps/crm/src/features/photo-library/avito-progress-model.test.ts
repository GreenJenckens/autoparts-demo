import { describe, expect, it } from 'vitest'

import { avitoSourceView, formatCoveragePercent, isProgressActive } from './avito-progress-model'

describe('avito-progress-model', () => {
  it('внешние источники получают предупреждение, производитель/поставщик — trust', () => {
    expect(avitoSourceView('yandex')).toMatchObject({ label: 'Яндекс', trustLabel: 'Внешний источник — может быть недостоверным', external: true })
    expect(avitoSourceView('google').external).toBe(true)
    expect(avitoSourceView('manufacturer').trustLabel).toBe('Подтверждено производителем')
    expect(avitoSourceView('supplier').trustLabel).toBe('Фото поставщика')
    expect(avitoSourceView('unknown-source').trustLabel).toBeNull()
  })

  it('прогрев активен только если последняя активность <3 минут', () => {
    const now = Date.parse('2026-11-16T03:00:00.000Z')
    expect(isProgressActive('2026-11-16T02:58:00.000Z', now)).toBe(true)
    expect(isProgressActive('2026-11-16T02:56:59.000Z', now)).toBe(false)
    expect(isProgressActive(null, now)).toBe(false)
  })

  it('процент покрытия форматируется по-русски', () => {
    expect(formatCoveragePercent(60)).toBe('60 %')
    expect(formatCoveragePercent(14.5)).toBe('14,5 %')
  })
})
