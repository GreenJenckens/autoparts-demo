/**
 * Выбор позиций корзины для частичного оформления заказа.
 *
 * `seenIds` — id, которые уже были в предыдущем снимке корзины: по ним
 * отличаем новые строки от строк, которые пользователь осознанно снял.
 * Пустой `selectedIds` — валидное состояние «ничего не выбрано»; его нельзя
 * путать с «корзину ещё не показывали».
 */
export interface CartSelectionState {
  readonly seenIds: ReadonlySet<string>
  readonly selectedIds: ReadonlySet<string>
}

export function emptyCartSelection(): CartSelectionState {
  return { seenIds: new Set<string>(), selectedIds: new Set<string>() }
}

/**
 * Синхронизирует выбор с очередным снимком корзины: новые позиции отмечаем
 * выбранными, исчезнувшие — убираем, уже снятые пользователем не трогаем.
 * Функция чистая: повторный вызов с тем же снимком ничего не меняет.
 */
export function syncCartSelection(state: CartSelectionState, itemIds: readonly string[]): CartSelectionState {
  const seenIds = new Set(itemIds)
  const selectedIds = new Set<string>()
  for (const id of itemIds) {
    if (!state.seenIds.has(id) || state.selectedIds.has(id)) selectedIds.add(id)
  }
  return { seenIds, selectedIds }
}

/** Переключает отметку одной позиции, не меняя список уже виденных id. */
export function toggleCartSelection(state: CartSelectionState, id: string): CartSelectionState {
  const selectedIds = new Set(state.selectedIds)
  if (selectedIds.has(id)) selectedIds.delete(id)
  else selectedIds.add(id)
  return { seenIds: state.seenIds, selectedIds }
}

/** Id отмеченных позиций в порядке корзины; отсутствующие в корзине id игнорируются. */
export function selectedCartItemIds(
  cart: { readonly items: readonly { readonly id: string }[] } | undefined,
  selectedIds: ReadonlySet<string>,
): string[] {
  if (cart === undefined) return []
  return cart.items.filter((item) => selectedIds.has(item.id)).map((item) => item.id)
}
