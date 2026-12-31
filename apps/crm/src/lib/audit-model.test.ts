import { describe, expect, it } from 'vitest'

import {
  EMPTY_AUDIT_FILTERS,
  activeAuditFilterCount,
  auditActionLabel,
  auditEntityLabel,
  auditTargetLabel,
  formatAuditDateTime,
  isAuditReader,
  metadataEntries,
  metadataValueText,
  parseAuditFilters,
  toAuditSearch,
  validateAuditPeriod,
  type AuditItemDto,
} from './audit-model'

function makeItem(overrides: Partial<AuditItemDto> = {}): AuditItemDto {
  return {
    id: 'a1',
    createdAt: '2026-11-06T08:05:09.000Z',
    action: 'company.updated',
    entity: 'company',
    entityId: 'c1',
    actor: { id: 'u1', name: 'Иван', email: 'fixture-76@example.test' },
    metadata: { changed: ['phone'] },
    ...overrides,
  }
}

describe('фильтры аудита и URL', () => {
  it('читает фильтры из search и отбрасывает пустые значения', () => {
    const filters = parseAuditFilters({ action: 'company.updated', entity: '', actor: 'u1', from: '2026-11-01' })
    expect(filters).toEqual({ action: 'company.updated', entity: '', actorUserId: 'u1', from: '2026-11-01', to: '' })
    expect(activeAuditFilterCount(filters)).toBe(3)
    expect(activeAuditFilterCount(EMPTY_AUDIT_FILTERS)).toBe(0)
  })

  it('фильтры → search-параметры: пустые не попадают в URL', () => {
    const search = toAuditSearch({
      action: 'api_key.created',
      entity: '',
      actorUserId: '',
      from: '2026-11-01',
      to: '',
    })
    expect(search).toEqual({ action: 'api_key.created', from: '2026-11-01' })
  })

  it('период проверяется: from не позже to', () => {
    expect(validateAuditPeriod('2026-11-01', '2026-11-06')).toBeNull()
    expect(validateAuditPeriod('2026-11-06', '2026-11-01')).toContain('позже')
    expect(validateAuditPeriod('', '')).toBeNull()
  })
})

describe('подписи событий, сущностей и metadata', () => {
  it('известные события переводятся, неизвестные показываются как есть', () => {
    expect(auditActionLabel('company.updated')).toBe('Реквизиты компании изменены')
    expect(auditActionLabel('payment.succeeded')).toBe('Платёж принят')
    expect(auditActionLabel('order.status_changed')).toBe('Статус заказа изменён')
    expect(auditActionLabel('custom.event')).toBe('custom.event')
    expect(auditEntityLabel('api_key')).toBe('API-ключ')
    expect(auditEntityLabel('unknown_entity')).toBe('unknown_entity')
  })

  it('metadata раскрывается с подписями и без падений на объектах', () => {
    const entries = metadataEntries({ changed: ['phone', 'email'], emailFrom: 'fixture-2@example.test', to: 3, flag: true })
    expect(entries.map((entry) => entry.label)).toContain('Изменённые поля')
    expect(entries.find((entry) => entry.key === 'changed')?.value).toContain('phone')
    expect(metadataValueText(null)).toBe('—')
    expect(metadataValueText('')).toBe('—')
    expect(metadataValueText(true)).toBe('true')
    expect(metadataEntries(null)).toEqual([])
  })

  it('строка объекта: короткий id и сущность', () => {
    expect(auditTargetLabel(makeItem())).toBe('Компания · c1')
    const longId = auditTargetLabel(makeItem({ entity: 'order', entityId: '1234567890abcdef' }))
    expect(longId).toContain('…')
    expect(auditTargetLabel(makeItem({ entityId: null }))).toBe('Компания')
  })
})

describe('время и права', () => {
  it('форматирует время события и не показывает Invalid Date', () => {
    expect(formatAuditDateTime('2026-11-06T08:05:09.000Z')).toMatch(/06\.11\.2026/)
    expect(formatAuditDateTime('bad')).toBe('—')
    expect(formatAuditDateTime(null)).toBe('—')
  })

  it('аудит доступен только владельцу', () => {
    expect(isAuditReader('owner')).toBe(true)
    expect(isAuditReader('manager')).toBe(false)
    expect(isAuditReader('accountant')).toBe(false)
  })
})
