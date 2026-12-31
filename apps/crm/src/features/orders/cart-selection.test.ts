import { describe, expect, it } from 'vitest'

import {
  emptyCartSelection,
  selectedCartItemIds,
  syncCartSelection,
  toggleCartSelection,
} from './cart-selection'

const IDS = ['ci-1', 'ci-2', 'ci-3'] as const

function allSelected(): ReturnType<typeof emptyCartSelection> {
  return syncCartSelection(emptyCartSelection(), IDS)
}

describe('cart-selection: частичное оформление корзины', () => {
  it('первый снимок корзины отмечает все позиции', () => {
    const state = allSelected()
    expect([...state.selectedIds]).toEqual([...IDS])
    expect([...state.seenIds]).toEqual([...IDS])
  })

  it('обновление корзины с теми же id сохраняет выбор пользователя, включая снятые позиции', () => {
    let state = allSelected()
    state = toggleCartSelection(state, 'ci-2')
    expect([...state.selectedIds]).toEqual(['ci-1', 'ci-3'])

    const afterRefresh = syncCartSelection(state, IDS)
    expect([...afterRefresh.selectedIds]).toEqual(['ci-1', 'ci-3'])
  })

  it('если снято всё, обновление корзины не отмечает позиции заново', () => {
    let state = allSelected()
    for (const id of IDS) state = toggleCartSelection(state, id)
    expect(state.selectedIds.size).toBe(0)

    const afterRefresh = syncCartSelection(state, IDS)
    expect(afterRefresh.selectedIds.size).toBe(0)
  })

  it('новая позиция отмечается, уже снятые пользователем остаются снятыми', () => {
    let state = allSelected()
    state = toggleCartSelection(state, 'ci-2')

    const next = syncCartSelection(state, [...IDS, 'ci-4'])
    expect([...next.selectedIds]).toEqual(['ci-1', 'ci-3', 'ci-4'])
  })

  it('если снято всё, новая позиция становится единственной отмеченной', () => {
    let state = allSelected()
    for (const id of IDS) state = toggleCartSelection(state, id)

    const next = syncCartSelection(state, [...IDS, 'ci-4'])
    expect([...next.selectedIds]).toEqual(['ci-4'])
  })

  it('удалённая позиция пропадает из выбора, остальные отметки сохраняются', () => {
    let state = allSelected()
    state = toggleCartSelection(state, 'ci-2')

    const next = syncCartSelection(state, ['ci-2', 'ci-3'])
    expect([...next.selectedIds]).toEqual(['ci-3'])
    expect([...next.seenIds]).toEqual(['ci-2', 'ci-3'])
  })

  it('после частичного заказа оставшиеся снятые позиции не отмечаются сами', () => {
    let state = allSelected()
    state = toggleCartSelection(state, 'ci-2')

    const afterOrder = syncCartSelection(state, ['ci-2'])
    expect(afterOrder.selectedIds.size).toBe(0)

    const withNew = syncCartSelection(afterOrder, ['ci-2', 'ci-4'])
    expect([...withNew.selectedIds]).toEqual(['ci-4'])
  })

  it('очистка корзины сбрасывает выбор; следующая новая позиция снова отмечается', () => {
    let state = allSelected()
    state = toggleCartSelection(state, 'ci-2')

    const cleared = syncCartSelection(state, [])
    expect(cleared.selectedIds.size).toBe(0)
    expect(cleared.seenIds.size).toBe(0)

    const recreated = syncCartSelection(cleared, ['ci-9'])
    expect([...recreated.selectedIds]).toEqual(['ci-9'])
  })

  it('toggle возвращает новое состояние и не мутирует исходное', () => {
    const state = allSelected()
    const next = toggleCartSelection(state, 'ci-1')

    expect(state.selectedIds.size).toBe(3)
    expect(next.selectedIds.size).toBe(2)
    expect(next.selectedIds.has('ci-1')).toBe(false)
    expect(next.seenIds).toBe(state.seenIds)
  })

  it('selectedCartItemIds отдаёт id в порядке корзины и игнорирует чужие/удалённые id', () => {
    const cart = { items: [{ id: 'ci-2' }, { id: 'ci-1' }] }
    const selected = new Set(['ci-1', 'ci-2', 'ci-gone'])

    expect(selectedCartItemIds(cart, selected)).toEqual(['ci-2', 'ci-1'])
    expect(selectedCartItemIds(cart, new Set())).toEqual([])
    expect(selectedCartItemIds(undefined, selected)).toEqual([])
  })
})
