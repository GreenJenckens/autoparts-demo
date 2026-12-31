import { CircleAlert, ClipboardCheck, Loader2 } from 'lucide-react'
import { useRef, useState } from 'react'

import { createRequestId } from '../../lib/ids'
import { safeFormatRub } from '../../lib/money'
import { cartPurchaseTotalsFor, canSeePurchasePrices } from '../../lib/order-model'
import { describeOrderError, type CartDto, type ClientDto } from '../../lib/orders-api'
import type { Role } from '../../lib/rbac'
import { ClientPicker } from './ClientPicker'
import { useCreateOrderMutation } from './queries'

export interface CheckoutPanelProps {
  cart: CartDto
  cartUpdating?: boolean
  role: Role
  /** Позиции, отмеченные в корзине; пусто — оформлять нечего. */
  selectedItemIds?: readonly string[]
  onCreated: (orderId: string) => void
}

/**
 * Итоги корзины и оформление заказа v2 с идемпотентным requestId.
 *
 * Выбор клиента обязателен, комментарий необязателен, повторное нажатие
 * защищено requestId. Если `selectedItemIds` не передан — итоги и заказ
 * считаются по всей корзине; если передан — только по отмеченным позициям,
 * а пустой выбор блокирует оформление.
 */
export function CheckoutPanel({ cart, role, selectedItemIds, onCreated, cartUpdating = false }: CheckoutPanelProps) {
  const [client, setClient] = useState<ClientDto | null>(null)
  const [comment, setComment] = useState('')
  const [clientError, setClientError] = useState<string | null>(null)
  const mutation = useCreateOrderMutation()
  const attempt = useRef<{ key: string; requestId: string } | null>(null)

  const selected = selectedItemIds === undefined
    ? cart.items
    : cart.items.filter((item) => selectedItemIds.includes(item.id))
  const selectedQty = selected.reduce((sum, item) => sum + item.qty, 0)
  const selectedRetail = selected.reduce((sum, item) => sum + item.lineRetailKopecks, 0)
  const purchaseKnown = selected.every((item) => item.linePurchaseKopecks !== undefined)
  const selectedPurchase = purchaseKnown
    ? selected.reduce((sum, item) => sum + (item.linePurchaseKopecks ?? 0), 0)
    : undefined
  const selectedMargin =
    purchaseKnown && selectedPurchase !== undefined ? selectedRetail - selectedPurchase : undefined
  const purchaseTotals = cartPurchaseTotalsFor({ ...cart, items: selected }, role)
  const showPurchase = canSeePurchasePrices(role)

  function submit(): void {
    if (selected.length === 0 || cartUpdating || mutation.isPending) return
    if (!client) {
      setClientError('Выберите или создайте клиента')
      return
    }
    setClientError(null)
    const key = JSON.stringify([client.id, comment.trim(), selected.map(i => [i.id, i.qty, i.retailPriceKopecks]).sort((a,b) => String(a[0]).localeCompare(String(b[0])))])
    if (!attempt.current || attempt.current.key !== key) attempt.current = { key, requestId: createRequestId() }
    mutation.mutate(
      {
        clientId: client.id,
        requestId: attempt.current.requestId,
        ...(comment.trim() ? { comment: comment.trim() } : {}),
        ...(selectedItemIds === undefined ? {} : { cartItemIds: [...selectedItemIds] }),
      },
      {
        onSuccess: (order) => { attempt.current = null; onCreated(order.id) },
      },
    )
  }

  return (
    <section id="cv2-checkout" className="cv2-sheet cv2-checkout" aria-labelledby="cv2-checkout-title">
      <div className="cv2-sheet__head">
        <div className="cv2-sheet__heading">
          <p className="cv2-sheet__eyebrow">Итоги и оформление</p>
          <h2 id="cv2-checkout-title" className="cv2-sheet__title">
            Оформление заказа
          </h2>
        </div>
      </div>

      <p className="cv2-sheet__note">Клиент обязателен: в заказе сохранится снимок его контактов.</p>

      <div className="cv2-board" role="group" aria-label="Итоги к оформлению">
        <p className="cv2-board__label">Розница к оформлению</p>
        <p className="cv2-board__value">{safeFormatRub(selectedRetail)}</p>
        <dl className="cv2-board__kv">
          <div className="cv2-board__cell">
            <dt>Позиции</dt>
            <dd>
              {selected.length} из {cart.items.length}
            </dd>
          </div>
          <div className="cv2-board__cell">
            <dt>Количество</dt>
            <dd>{selectedQty} шт.</dd>
          </div>
          {showPurchase && purchaseTotals ? (
            <>
              {selectedPurchase !== undefined ? (
                <div className="cv2-board__cell">
                  <dt>Закупка</dt>
                  <dd>{safeFormatRub(selectedPurchase)}</dd>
                </div>
              ) : null}
              {selectedMargin !== undefined ? (
                <div className="cv2-board__cell">
                  <dt>Маржа</dt>
                  <dd>{safeFormatRub(selectedMargin)}</dd>
                </div>
              ) : null}
            </>
          ) : null}
        </dl>
      </div>

      <div className="cv2-checkout__form">
        <div className="cv2-field">
          <p className="cv2-field__label">Клиент</p>
          <div className="cv2-picker">
            <ClientPicker
              value={client}
              onChange={(next) => {
                setClient(next)
                if (next) setClientError(null)
              }}
              disabled={mutation.isPending}
            />
          </div>
        </div>
        {clientError ? (
          <p role="alert" className="cv2-field__error">
            {clientError}
          </p>
        ) : null}

        <div className="cv2-field">
          <label htmlFor="order-comment" className="cv2-field__label">
            Комментарий
          </label>
          <input
            id="order-comment"
            name="comment"
            className="cv2-input"
            value={comment}
            onChange={(event) => setComment(event.target.value)}
            placeholder="Например: клиент ждёт звонка"
            disabled={mutation.isPending}
            aria-describedby="order-comment-hint"
          />
          <p id="order-comment-hint" className="cv2-field__hint">
            Необязательно: попадёт в заказ
          </p>
        </div>
      </div>

      {mutation.error ? (
        <div className="cv2-notice cv2-notice--danger" role="alert">
          <CircleAlert aria-hidden="true" />
          <div>
            <p className="cv2-notice__title">Не получено подтверждение оформления</p>
            <p className="cv2-notice__text">{describeOrderError(mutation.error)}</p>
          </div>
        </div>
      ) : null}

      <button
        type="button"
        className="cv2-btn cv2-btn--primary cv2-btn--lg cv2-btn--block cv2-checkout__submit"
        onClick={submit}
        disabled={selected.length === 0 || mutation.isPending || cartUpdating}
        aria-busy={mutation.isPending || undefined}
      >
        {mutation.isPending ? (
          <Loader2 aria-hidden="true" className="cv2-spin" />
        ) : (
          <ClipboardCheck aria-hidden="true" />
        )}
        Оформить заказ
        {mutation.isPending ? <span className="cv2-sr-only">Оформляем заказ</span> : null}
      </button>

      <p className="cv2-checkout__fine">
        Заказ создаётся из отмеченных позиций: снимок клиента и приёмка. Отмеченные позиции уберутся из корзины.
        Повторное нажатие не создаст дубль — используется ключ идемпотентности.
      </p>
    </section>
  )
}
