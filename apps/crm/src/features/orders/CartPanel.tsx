import { Minus, Plus, Trash2 } from 'lucide-react'

import { safeFormatRub } from '../../lib/money'
import { cartItemPurchaseFor, canSeePurchasePrices } from '../../lib/order-model'
import type { CartDto, CartItemDto } from '../../lib/orders-api'
import type { Role } from '../../lib/rbac'

export interface CartPanelProps {
  cart: CartDto
  role: Role
  /** Идёт изменение конкретной позиции (id) — блокируем её контролы. */
  pendingItemId?: string | null
  disabled?: boolean
  onUpdateQty: (item: CartItemDto, qty: number) => void
  onRemove: (item: CartItemDto) => void
  /** Выбранные позиции для оформления заказа. */
  selectedIds?: ReadonlySet<string>
  onToggleSelected?: (id: string) => void
}

function QtyControl({
  item,
  disabled,
  onUpdateQty,
}: {
  item: CartItemDto
  disabled: boolean
  onUpdateQty: (item: CartItemDto, qty: number) => void
}) {
  return (
    <div className="cv2-qty" role="group" aria-label={`Количество: ${item.article}`}>
      <button
        type="button"
        aria-label={`Уменьшить количество: ${item.article}`}
        className="cv2-qty__btn"
        disabled={disabled || item.qty <= 1}
        onClick={() => onUpdateQty(item, item.qty - 1)}
      >
        <Minus aria-hidden="true" />
      </button>
      <span className="cv2-qty__value" aria-live="polite">
        {item.qty}
      </span>
      <button
        type="button"
        aria-label={`Увеличить количество: ${item.article}`}
        className="cv2-qty__btn"
        disabled={disabled || item.qty >= 1000}
        onClick={() => onUpdateQty(item, item.qty + 1)}
      >
        <Plus aria-hidden="true" />
      </button>
    </div>
  )
}

/**
 * Позиции корзины v2: плотные строки сметы — артикул, бренд, название, срок,
 * количество, розничная сумма строки; закупка/маржа — только с правом
 * `catalog:price_purchase` и только если сервер прислал поля.
 */
export function CartPanel({
  cart,
  role,
  pendingItemId,
  disabled = false,
  onUpdateQty,
  onRemove,
  selectedIds,
  onToggleSelected,
}: CartPanelProps) {
  const showPurchase = canSeePurchasePrices(role)

  return (
    <section className="cv2-sheet cv2-items" aria-labelledby="cv2-items-title">
      <div className="cv2-sheet__head">
        <div className="cv2-sheet__heading">
          <p className="cv2-sheet__eyebrow">Смета</p>
          <h2 id="cv2-items-title" className="cv2-sheet__title">
            Позиции корзины
          </h2>
        </div>
        <span className="cv2-chip cv2-chip--neutral cv2-mono">
          {cart.totals.itemCount} поз. · {cart.totals.totalQty} шт.
        </span>
      </div>

      <p className="cv2-sheet__note">
        Заказ — снимок: изменения каталога и клиента не перепишут уже оформленные позиции.
      </p>

      <ul className="cv2-lines" aria-label="Позиции корзины">
        {cart.items.map((item) => {
          const purchase = cartItemPurchaseFor(item, role)
          const itemPending = pendingItemId === item.id
          const manual = item.origin === 'manual'
          return (
            <li
              key={item.id}
              className="cv2-line"
              data-pending={itemPending ? 'true' : undefined}
              aria-busy={itemPending || undefined}
            >
              <div className="cv2-line__main">
                {selectedIds !== undefined && onToggleSelected !== undefined ? (
                  <label className="cv2-line__check">
                    <input
                      type="checkbox"
                      className="cv2-check"
                      checked={selectedIds.has(item.id)}
                      onChange={() => onToggleSelected(item.id)}
                      disabled={disabled || itemPending}
                      aria-label={`Выбрать позицию ${item.brand} ${item.article}`}
                    />
                  </label>
                ) : null}

                <div className="cv2-line__info">
                  <div className="cv2-line__tags">
                    <span className="cv2-chip cv2-chip--outline cv2-line__article">{item.article}</span>
                    <span className="cv2-line__brand" title={item.brand}>
                      {item.brand}
                    </span>
                    {manual ? (
                      <span className="cv2-chip cv2-chip--info">Введено вручную</span>
                    ) : (
                      <span className={`cv2-chip ${item.isOriginal ? 'cv2-chip--accent' : 'cv2-chip--neutral'}`}>
                        {item.isOriginal ? 'оригинал' : 'аналог'}
                      </span>
                    )}
                  </div>

                  <p className="cv2-line__name" title={item.name}>
                    {item.name}
                  </p>

                  <p className="cv2-line__meta">
                    <span>срок: {item.deliveryDays === 0 ? 'сегодня' : `${item.deliveryDays} дн.`}</span>
                    {manual ? (
                      <>
                        <span aria-hidden="true" className="cv2-dot">
                          ·
                        </span>
                        <span>цены введены вручную</span>
                      </>
                    ) : null}
                    {item.supplierId ? (
                      <>
                        <span aria-hidden="true" className="cv2-dot">
                          ·
                        </span>
                        <span className="cv2-mono">{item.supplierId}</span>
                      </>
                    ) : null}
                  </p>
                </div>
              </div>

              <div className="cv2-line__side">
                <div className="cv2-line__price">
                  <span className="cv2-line__price-label">розница</span>
                  <span className="cv2-line__sum">{safeFormatRub(item.lineRetailKopecks)}</span>
                  {item.qty > 1 ? (
                    <span className="cv2-line__unit">
                      {safeFormatRub(item.retailPriceKopecks)} × {item.qty}
                    </span>
                  ) : null}
                </div>

                {showPurchase && purchase ? (
                  <div className="cv2-line__purchase">
                    <span>закупка {safeFormatRub(purchase.linePurchaseKopecks ?? 0)}</span>
                    {purchase.lineMarginKopecks !== undefined ? (
                      <span>маржа {safeFormatRub(purchase.lineMarginKopecks)}</span>
                    ) : null}
                  </div>
                ) : null}

                <div className="cv2-line__controls">
                  <QtyControl item={item} disabled={disabled || itemPending} onUpdateQty={onUpdateQty} />
                  <button
                    type="button"
                    className="cv2-iconbtn"
                    aria-label={`Удалить позицию: ${item.article}`}
                    disabled={disabled || itemPending}
                    onClick={() => onRemove(item)}
                  >
                    <Trash2 aria-hidden="true" />
                  </button>
                </div>
              </div>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
