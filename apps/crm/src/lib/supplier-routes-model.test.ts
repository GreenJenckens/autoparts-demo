import { describe, expect, it } from 'vitest'

import type { SupplierRouteDto } from './supplier-routes-api'
import {
  BULK_ROUTES_EXAMPLE,
  canManageSupplierRoutes,
  canReadSupplierRoutes,
  emptySupplierRouteForm,
  parseBulkRoutesJson,
  routeDeliveryLabel,
  routePresentationPreview,
  routeStatusLabel,
  routeToForm,
  splitLiteralList,
  summarizeBulkFailures,
  summarizeRouteFilters,
  validateSupplierRouteForm,
  type SupplierRouteForm,
} from './supplier-routes-model'

const ROUTE: SupplierRouteDto = {
  id: 'r1',
  supplierId: 'rossko',
  code: 'FAST',
  name: 'РОССКО — быстрый',
  enabled: true,
  priority: 10,
  warehouseIds: ['msk'],
  filters: {
    brands: { include: ['BOSCH'], exclude: [] },
    articles: { include: [], exclude: [] },
    description: { include: [], exclude: ['б/у'] },
    purchasePrice: { from: 100000, to: 500000 },
    sourceMinHours: { from: 24, to: 96 },
  },
  color: '#2f7cf6',
  delivery: { mode: 'add', minHours: 24, maxHours: 48, text: '' },
  archivedAt: null,
  version: 3,
  createdAt: '2026-11-08T10:00:00.000Z',
  updatedAt: '2026-11-08T10:00:00.000Z',
}

function validForm(overrides: Partial<SupplierRouteForm> = {}): SupplierRouteForm {
  return {
    ...emptySupplierRouteForm(),
    name: 'Новый маршрут',
    code: 'NEW',
    ...overrides,
  }
}

describe('маршруты: форма и валидация', () => {
  it('разбор списков через запятую/перенос и уникальность', () => {
    expect(splitLiteralList(' A, B\nC; A ')).toEqual(['A', 'B', 'C'])
    expect(splitLiteralList('')).toEqual([])
  })

  it('routeToForm и обратная сборка payload', () => {
    const form = routeToForm(ROUTE)
    expect(form).toMatchObject({ name: 'РОССКО — быстрый', code: 'FAST', priority: '10', priceFromRub: '1000', priceToRub: '5000' })
    expect(form.brandsInclude).toBe('BOSCH')
    expect(form.deliveryMode).toBe('add')
    const validation = validateSupplierRouteForm(form)
    expect(validation.ok).toBe(true)
    expect(validation.payload).toMatchObject({
      name: 'РОССКО — быстрый',
      enabled: true,
      priority: 10,
      warehouseIds: ['msk'],
      filters: {
        purchasePrice: { from: 100000, to: 500000 },
        sourceMinHours: { from: 24, to: 96 },
        brands: { include: ['BOSCH'], exclude: [] },
      },
      delivery: { mode: 'add', minHours: 24, maxHours: 48 },
    })
  })

  it('невалидные код/цвет/цена/срок/режим срока отклоняются', () => {
    expect(validateSupplierRouteForm(validForm({ name: ' ' })).errors.name).toContain('название')
    expect(validateSupplierRouteForm(validForm({ code: 'плохой код!' })).errors.code).toBeTruthy()
    expect(validateSupplierRouteForm(validForm({ color: '#fff' })).errors.color).toContain('#rrggbb')
    expect(validateSupplierRouteForm(validForm({ priceFromRub: '100', priceToRub: '100' })).errors.priceToRub).toContain('больше нижней')
    expect(validateSupplierRouteForm(validForm({ sourceHoursFrom: '48', sourceHoursTo: '24' })).errors.sourceHoursTo).toContain('больше нижней')
    expect(validateSupplierRouteForm(validForm({ deliveryMode: 'fixed' })).errors.deliveryMinHours).toBeTruthy()
    expect(validateSupplierRouteForm(validForm({ deliveryMode: 'text', deliveryText: '' })).errors.deliveryText).toBeTruthy()
    expect(validateSupplierRouteForm(validForm({ deliveryMode: 'fixed', deliveryMinHours: '48', deliveryMaxHours: '24' })).errors.deliveryMaxHours).toContain('меньше минимального')
  })

  it('деньги формы переводятся в копейки, пустые диапазоны — null', () => {
    const validation = validateSupplierRouteForm(validForm({ priceFromRub: '1 234,50', priceToRub: '', sourceHoursFrom: '', sourceHoursTo: '' }))
    expect(validation.ok).toBe(true)
    expect(validation.payload?.filters?.purchasePrice).toEqual({ from: 123450, to: null })
    expect(validation.payload?.filters?.sourceMinHours).toEqual({ from: null, to: null })
    expect(validation.payload?.delivery).toEqual({ mode: 'supplier', minHours: null, maxHours: null, text: '' })
  })

  it('предпросмотр: название/цвет/срок и честная пометка', () => {
    const preview = routePresentationPreview(
      validForm({ name: 'Быстрый', color: '#2F7CF6', deliveryMode: 'add', deliveryMinHours: '24', deliveryMaxHours: '48' }),
    )
    expect(preview.title).toBe('Быстрый')
    expect(preview.color).toBe('#2f7cf6')
    expect(preview.deliveryLabel).toContain('+24–48 ч')
    expect(preview.note).toContain('реальные предложения')
  })
})

describe('маршруты: представление и статусы', () => {
  it('режимы срока', () => {
    expect(routeDeliveryLabel({ mode: 'supplier', minHours: null, maxHours: null, text: '' })).toBe('Срок: как у поставщика')
    expect(routeDeliveryLabel({ mode: 'fixed', minHours: 24, maxHours: 48, text: '' })).toBe('Срок: 24–48 ч')
    expect(routeDeliveryLabel({ mode: 'fixed', minHours: 24, maxHours: 24, text: '' })).toBe('Срок: 24 ч')
    expect(routeDeliveryLabel({ mode: 'add', minHours: 6, maxHours: 12, text: '' })).toBe('Срок: +6–12 ч')
    expect(routeDeliveryLabel({ mode: 'text', minHours: null, maxHours: null, text: 'уточняйте' })).toBe('Срок: уточняйте')
  })

  it('сводка фильтров и статус', () => {
    const parts = summarizeRouteFilters(ROUTE)
    expect(parts).toContain('бренды +1')
    expect(parts).toContain('описание −1')
    expect(parts.some((part) => part.startsWith('закупка '))).toBe(true)
    expect(parts).toContain('исходный срок 24 ч–96 ч')
    expect(routeStatusLabel(ROUTE)).toEqual({ label: 'включён', tone: 'success' })
    expect(routeStatusLabel({ enabled: false, archivedAt: null }).label).toBe('выключен')
    expect(routeStatusLabel({ enabled: true, archivedAt: '2026-11-08T10:00:00Z' }).label).toBe('в архиве')
  })

  it('RBAC и bulk-парсер', () => {
    expect(canManageSupplierRoutes('owner')).toBe(true)
    expect(canManageSupplierRoutes('manager')).toBe(false)
    expect(canReadSupplierRoutes('manager')).toBe(true)
    expect(parseBulkRoutesJson('').error).toContain('Вставьте JSON')
    expect(parseBulkRoutesJson('{').error).toContain('Некорректный JSON')
    expect(parseBulkRoutesJson('{"x":1}').error).toContain('массив')
    expect(parseBulkRoutesJson('[]').error).toContain('пуст')
    expect(parseBulkRoutesJson(JSON.stringify([{ name: '' }])).error).toContain('укажите name')
    const tooMany = Array.from({ length: 101 }, (_, index) => ({ name: `R${index}` }))
    expect(parseBulkRoutesJson(JSON.stringify(tooMany)).error).toContain('не более 100')
    const parsed = parseBulkRoutesJson(BULK_ROUTES_EXAMPLE)
    expect(parsed.ok).toBe(true)
    expect(parsed.items).toHaveLength(2)
    expect(parseBulkRoutesJson(JSON.stringify({ items: [{ name: 'A' }] })).ok).toBe(true)
    expect(summarizeBulkFailures([{ index: 1, error: 'Код занят' }])).toBe('#2: Код занят')
  })
})
