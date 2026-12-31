import { describe, expect, it } from 'vitest'

import type { QuoteSourceDto, SupplierDto } from '../../lib/catalog-api'
import {
  hasReadySource,
  pendingSourceChips,
  preflightChips,
  sourcePreflightView,
  sourceStatusView,
  sourceSummaryLine,
  type SourceChipInput,
} from './source-status'

function chip(overrides: Partial<SourceChipInput> = {}): SourceChipInput {
  return { supplierId: 'rossko', title: 'ROSSKO', status: 'ready', offerCount: 0, ...overrides }
}

function source(overrides: Partial<QuoteSourceDto> = {}): QuoteSourceDto {
  return {
    supplierId: 'rossko',
    title: 'ROSSKO',
    status: 'ready',
    offerCount: 0,
    durationMs: 120,
    ...overrides,
  }
}

describe('sourceStatusView: статусы источника', () => {
  it('загрузка — «запрашиваем», а не «пусто»', () => {
    const view = sourceStatusView(chip({ status: 'loading' }))
    expect(view).toMatchObject({ tone: 'neutral', label: 'запрашиваем…' })
  })

  it('отключённый источник', () => {
    expect(sourceStatusView(chip({ status: 'disabled' })).label).toBe('отключён')
  })

  it('ready с предложениями — готово и количество', () => {
    const view = sourceStatusView(chip({ status: 'ready', offerCount: 3, durationMs: 250 }))
    expect(view.tone).toBe('success')
    expect(view.label).toBe('готово · 3')
    expect(view.detail).toContain('250 мс')
  })

  it('ready без предложений — честное «пусто», а не ошибка', () => {
    const view = sourceStatusView(chip({ status: 'ready', offerCount: 0 }))
    expect(view.tone).toBe('neutral')
    expect(view.label).toBe('пусто')
  })

  it('blocked_external показывает безопасную причину', () => {
    const withReason = sourceStatusView(
      chip({ status: 'blocked_external', errorCode: 'not_configured', errorMessage: 'Ключ ROSSKO не настроен' }),
    )
    expect(withReason.tone).toBe('warning')
    expect(withReason.label).toBe('нет доступа')
    expect(withReason.detail).toBe('Ключ ROSSKO не настроен')

    const withoutReason = sourceStatusView(chip({ status: 'blocked_external' }))
    expect(withoutReason.detail).toContain('не настроены ключи')
  })

  it('error — красный статус с причиной', () => {
    const view = sourceStatusView(chip({ status: 'error', errorMessage: 'Таймаут 8 с' }))
    expect(view.tone).toBe('danger')
    expect(view.label).toBe('ошибка')
    expect(view.detail).toBe('Таймаут 8 с')
  })
})

describe('preflight: статусы до первого поиска', () => {
  const supplier = (overrides: Partial<SupplierDto> = {}): SupplierDto => ({
    id: 'rossko',
    title: 'ROSSKO',
    status: 'ready',
    enabled: true,
    secretConfigured: false,
    ...overrides,
  })

  it('«настроен» вместо «пусто» — офферов ещё не запрашивали', () => {
    const view = sourcePreflightView(chip({ status: 'ready', offerCount: undefined }))
    expect(view.label).toBe('настроен')
    expect(view.tone).toBe('success')
  })

  it('blocked_external и в preflight остаётся честным «нет доступа»', () => {
    const view = sourcePreflightView(chip({ status: 'blocked_external', errorMessage: 'Нет ключа' }))
    expect(view.label).toBe('нет доступа')
    expect(view.detail).toBe('Нет ключа')
  })

  it('маппит 7 источников из GET /suppliers, выключенные — «отключён»', () => {
    const chips = preflightChips([
      supplier(),
      supplier({ id: 'tiss', title: 'TISS', status: 'blocked_external' }),
      supplier({ id: 'megaros', title: 'Мегарос', enabled: false }),
    ])
    expect(chips).toHaveLength(3)
    expect(chips[2]?.status).toBe('disabled')
    expect(chips[1]?.status).toBe('blocked_external')
  })

  it('пустой ответ поставщиков → 10 чипов «запрашиваем»', () => {
    const chips = preflightChips([])
    expect(chips).toHaveLength(10)
    expect(chips.every((entry) => entry.status === 'loading')).toBe(true)
    expect(new Set(chips.map((entry) => entry.supplierId)).size).toBe(10)
  })
})

describe('pendingSourceChips', () => {
  it('ровно 10 источников с известными названиями', () => {
    const chips = pendingSourceChips()
    expect(chips.map((entry) => entry.supplierId)).toEqual([
      'rossko',
      'voskhod',
      'unicon',
      'forum',
      'atrust',
      'tiss',
      'megaros',
      'armtek',
      'partkom',
      'partkom_alt',
    ])
    expect(chips.map((entry) => entry.title)).toContain('Восход-Авто')
  })
})

describe('сводка по источникам', () => {
  it('считает готовые/без доступа/с ошибкой', () => {
    const summary = sourceSummaryLine([
      source(),
      source({ supplierId: 'tiss', status: 'ready', offerCount: 2 }),
      source({ supplierId: 'forum', status: 'blocked_external' }),
      source({ supplierId: 'megaros', status: 'error' }),
    ])
    expect(summary).toBe('ответили 2 из 4 · без доступа 1 · с ошибкой 1')
  })

  it('пустой список — честная фраза, а не «0 из 0»', () => {
    expect(sourceSummaryLine([])).toContain('ещё не получены')
  })

  it('hasReadySource различает «все заблокированы» и «часть ответила»', () => {
    expect(hasReadySource([source({ status: 'blocked_external' })])).toBe(false)
    expect(hasReadySource([source({ status: 'blocked_external' }), source()])).toBe(true)
  })
})
