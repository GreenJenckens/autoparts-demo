import { describe, expect, it } from 'vitest'

import { parseOrderRegistrySearch, parseWarehouseSearch } from './registry-search'

describe('URL реестра заказов', () => {
  it('валидные статус и поиск сохраняются', () => {
    expect(parseOrderRegistrySearch({ status: 'confirmed', search: ' 17 ' })).toEqual({
      status: 'confirmed',
      search: '17',
    })
  })

  it('неизвестный статус/пустой поиск отбрасываются', () => {
    expect(parseOrderRegistrySearch({ status: 'shipped', search: '   ' })).toEqual({})
    expect(parseOrderRegistrySearch({})).toEqual({})
  })
})

describe('URL склада', () => {
  it('допустимые вкладки', () => {
    expect(parseWarehouseSearch({ tab: 'lots' })).toEqual({ tab: 'lots' })
    expect(parseWarehouseSearch({ tab: 'movements' })).toEqual({ tab: 'movements' })
    expect(parseWarehouseSearch({ tab: 'receipts' })).toEqual({ tab: 'receipts' })
  })

  it('неизвестная вкладка → приёмка по умолчанию', () => {
    expect(parseWarehouseSearch({ tab: 'nope' })).toEqual({})
    expect(parseWarehouseSearch({})).toEqual({})
  })
})
