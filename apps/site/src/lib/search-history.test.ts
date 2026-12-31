import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  SEARCH_HISTORY_KEY,
  SEARCH_HISTORY_LIMIT,
  clearSearchHistory,
  readSearchHistory,
  rememberSearch,
  writeSearchHistory,
} from './search-history'

beforeEach(() => {
  window.localStorage.clear()
})

describe('search-history: история поисков в localStorage', () => {
  it('пустое/отсутствующее значение → []', () => {
    expect(readSearchHistory()).toEqual([])
    window.localStorage.setItem(SEARCH_HISTORY_KEY, '')
    expect(readSearchHistory()).toEqual([])
  })

  it('повреждённый JSON, не-массив и мусорные элементы не роняют чтение', () => {
    window.localStorage.setItem(SEARCH_HISTORY_KEY, '{not-json')
    expect(readSearchHistory()).toEqual([])
    window.localStorage.setItem(SEARCH_HISTORY_KEY, '{"article":"X"}')
    expect(readSearchHistory()).toEqual([])
    window.localStorage.setItem(
      SEARCH_HISTORY_KEY,
      JSON.stringify([
        null,
        'строка',
        { article: '' },
        { article: '   ', brand: 'TOYOTA' },
        { article: 42 },
        { article: ' 4851080494 ', brand: ' TOYOTA ' },
        { article: 'TAB-551', brand: null },
        { article: '4851080494', brand: 'TOYOTA' },
      ]),
    )
    expect(readSearchHistory()).toEqual([
      { article: '4851080494', brand: 'TOYOTA' },
      { article: 'TAB-551', brand: '' },
    ])
  })

  it('rememberSearch ставит запрос в начало, схлопывает дубли без учёта регистра и хранит не больше 6', () => {
    let list = rememberSearch({ article: 'A1', brand: 'TOYOTA' })
    expect(list).toEqual([{ article: 'A1', brand: 'TOYOTA' }])
    list = rememberSearch({ article: 'a1', brand: 'toyota' })
    expect(list).toEqual([{ article: 'a1', brand: 'toyota' }])
    list = rememberSearch({ article: 'A1', brand: 'KYB' })
    expect(list).toEqual([
      { article: 'A1', brand: 'KYB' },
      { article: 'a1', brand: 'toyota' },
    ])
    for (let i = 0; i < 8; i += 1) list = rememberSearch({ article: `ART-${i}`, brand: '' })
    expect(list).toHaveLength(SEARCH_HISTORY_LIMIT)
    expect(list.map((entry) => entry.article)).toEqual(['ART-7', 'ART-6', 'ART-5', 'ART-4', 'ART-3', 'ART-2'])
    expect(JSON.parse(window.localStorage.getItem(SEARCH_HISTORY_KEY) ?? 'null')).toEqual(list)
  })

  it('rememberSearch чистит управляющие символы и не сохраняет пустой артикул', () => {
    expect(rememberSearch({ article: '   ', brand: 'TOYOTA' })).toEqual([])
    expect(window.localStorage.getItem(SEARCH_HISTORY_KEY)).toBeNull()
    const list = rememberSearch({ article: ' 48\u0000 51\t080494 ', brand: ' TO\u001fYOTA ' })
    expect(list).toEqual([{ article: '48 51 080494', brand: 'TO YOTA' }])
  })

  it('writeSearchHistory нормализует, дедуплицирует и ограничивает 6 записями; clear удаляет ключ', () => {
    writeSearchHistory([
      { article: 'A', brand: 'B' },
      { article: 'a', brand: 'b' },
      { article: 'A', brand: 'C' },
      { article: '', brand: 'X' },
    ])
    expect(readSearchHistory()).toEqual([
      { article: 'A', brand: 'B' },
      { article: 'A', brand: 'C' },
    ])
    clearSearchHistory()
    expect(window.localStorage.getItem(SEARCH_HISTORY_KEY)).toBeNull()
    expect(readSearchHistory()).toEqual([])
  })

  it('недоступное хранилище (исключение localStorage) не роняет поиск', () => {
    const getSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage disabled')
    })
    const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    const removeSpy = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('storage disabled')
    })
    expect(readSearchHistory()).toEqual([])
    expect(() => writeSearchHistory([{ article: 'A', brand: 'B' }])).not.toThrow()
    // в памяти запись считается добавленной, но в недоступное хранилище не попадает
    expect(rememberSearch({ article: 'A', brand: 'B' })).toEqual([{ article: 'A', brand: 'B' }])
    expect(() => clearSearchHistory()).not.toThrow()
    getSpy.mockRestore()
    setSpy.mockRestore()
    removeSpy.mockRestore()
  })
})
