import { useNavigate } from '@tanstack/react-router'
import { useEffect, useState } from 'react'

import { RequirePermission } from '../components/RequirePermission'
import {
  emptyCartSelection,
  syncCartSelection,
  toggleCartSelection,
  type CartSelectionState,
} from '../features/orders/cart-selection'
import { CartV2Screen } from '../features/orders/CartV2Screen'
import { ManualItemDialog, useManualCartItem } from '../features/orders/ManualItem'
import {
  useCartQuery,
  useClearCartMutation,
  useRemoveCartItemMutation,
  useUpdateCartItemMutation,
} from '../features/orders/queries'
import { manualItemAddedText } from '../lib/manual-item'
import type { CartItemDto } from '../lib/orders-api'
import { useSession } from '../lib/session'

function CartScreen() {
  const session = useSession()
  const navigate = useNavigate()
  const role = session.status === 'authenticated' ? session.user.role : null

  const cartQuery = useCartQuery()
  const updateMutation = useUpdateCartItemMutation()
  const removeMutation = useRemoveCartItemMutation()
  const clearMutation = useClearCartMutation()

  const [pendingItemId, setPendingItemId] = useState<string | null>(null)
  const [confirmClear, setConfirmClear] = useState(false)
  const [manualOpen, setManualOpen] = useState(false)
  const [manualNotice, setManualNotice] = useState<string | null>(null)
  const [selection, setSelection] = useState<CartSelectionState>(emptyCartSelection)

  const manualItem = useManualCartItem((cart, draft) => {
    setManualOpen(false)
    setManualNotice(manualItemAddedText(draft, cart.totals.totalQty))
  })

  // Новые позиции отмечаем выбранными, удалённые убираем; уже снятые не трогаем.
  useEffect(() => {
    const items = cartQuery.data?.items
    if (items === undefined) return
    const itemIds = items.map((item) => item.id)
    setSelection((current) => syncCartSelection(current, itemIds))
  }, [cartQuery.data?.items])

  function toggleSelected(id: string): void {
    setSelection((current) => toggleCartSelection(current, id))
  }

  function updateQty(item: CartItemDto, qty: number): void {
    if (qty < 1 || qty > 1000) return
    setPendingItemId(item.id)
    updateMutation.mutate(
      { id: item.id, patch: { qty } },
      { onSettled: () => setPendingItemId(null) },
    )
  }

  function removeItem(item: CartItemDto): void {
    setPendingItemId(item.id)
    removeMutation.mutate(item.id, { onSettled: () => setPendingItemId(null) })
  }

  if (role === null) {
    return null
  }

  const busy = updateMutation.isPending || removeMutation.isPending || clearMutation.isPending || cartQuery.isFetching || manualItem.pending

  return (
    <>
      <CartV2Screen
        role={role}
        cart={cartQuery.data}
        isPending={cartQuery.isPending}
        error={cartQuery.error}
        busy={busy}
        clearing={clearMutation.isPending}
        pendingItemId={pendingItemId}
        confirmClear={confirmClear}
        manualNotice={manualNotice}
        onAddManual={() => {
          manualItem.resetError()
          setManualOpen(true)
        }}
        onStartClear={() => setConfirmClear(true)}
        onCancelClear={() => setConfirmClear(false)}
        onConfirmClear={() =>
          clearMutation.mutate(undefined, {
            onSettled: () => setConfirmClear(false),
          })
        }
        onUpdateQty={updateQty}
        onRemove={removeItem}
        selectedIds={selection.selectedIds}
        onToggleSelected={toggleSelected}
        onRetry={() => void cartQuery.refetch()}
        onCreated={(orderId) => {
          void navigate({ to: '/orders/$orderId', params: { orderId }, replace: true })
        }}
      />

      <ManualItemDialog
        open={manualOpen}
        onOpenChange={setManualOpen}
        role={role}
        pending={manualItem.pending}
        error={manualItem.error}
        onSubmit={manualItem.submit}
      />
    </>
  )
}

/** /cart — корзина текущего пользователя (orders:write). */
export function CartPage() {
  return (
    <RequirePermission permission="orders:write">
      <CartScreen />
    </RequirePermission>
  )
}
