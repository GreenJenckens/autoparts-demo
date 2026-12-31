import { Plus } from 'lucide-react'

import { safeFormatRub } from '../../lib/money'
import { pluralPositions, type OrderPurchaseSummary } from '../../lib/order-model'
import type { OrderDetailDto, OrderItemDto } from '../../lib/orders-api'
import { orderQuantities, receivedQtyForItem } from './OrderCardV2Model'

export interface OrderCardV2PositionsProps {
  order: OrderDetailDto
  purchaseSummary: OrderPurchaseSummary
  /** Роль видит закупочные цены (catalog:price_purchase). */
  showPurchase: boolean
  /** Состав и цены редактируются полностью (до оплаты/приёмки). */
  orderEditable: boolean
  /** Принятый заказ: можно менять только розницу до оплаты и выдачи. */
  priceEditable: boolean
  /** Честное пояснение, что можно менять и почему. */
  editReasonText: string
  onAdd: () => void
  onEdit: (item: OrderItemDto) => void
}

/**
 * Позиции заказа v2: плотная таблица-список на широком экране и карточки на
 * узком — один и тот же DOM (`display: grid` / flex), поэтому кнопки и данные
 * не дублируются. Поля — только из OrderItemDto и строк приёмки:
 * бренд, артикул, название, происхождение, кол-во, принято, выдано, возвращено,
 * срок, поставщик, розница, закупка/маржа (если роль видит и API прислал).
 */
export function OrderCardV2Positions({
  order,
  purchaseSummary,
  showPurchase,
  orderEditable,
  priceEditable,
  editReasonText,
  onAdd,
  onEdit,
}: OrderCardV2PositionsProps) {
  const quantities = orderQuantities(order)
  const editable = orderEditable || priceEditable
  const editLabel = orderEditable ? 'Изменить' : 'Изменить цену'
  const purchaseAttr = showPurchase ? 'true' : 'false'

  return (
    <section className="oc2-sheet oc2-pos" aria-labelledby="oc2-positions-title">
      <div className="oc2-sheet__head">
        <div className="oc2-sheet__heading">
          <h2 className="oc2-sheet__title" id="oc2-positions-title">
            Позиции
          </h2>
        </div>
        <div className="oc2-sheet__tools">
          <span className="oc2-sheet__meta">
            {pluralPositions(quantities.positions)} · {quantities.totalQty} шт.
          </span>
          {orderEditable ? (
            <button type="button" className="oc2-btn oc2-btn--secondary oc2-btn--sm" onClick={onAdd}>
              <Plus aria-hidden="true" />
              Добавить позицию
            </button>
          ) : null}
        </div>
      </div>

      {order.items.length === 0 ? (
        <p className="oc2-emptyline">Позиций в заказе пока нет.</p>
      ) : (
        <div className="oc2-pos__table">
          <div className="oc2-pos__head" aria-hidden="true" data-purchase={purchaseAttr}>
            <span>Позиция</span>
            <span className="oc2-num">Кол-во</span>
            <span className="oc2-num">Принято</span>
            <span className="oc2-num">Выдано</span>
            <span className="oc2-num">Возвр.</span>
            <span className="oc2-num">Розница</span>
            {showPurchase ? <span className="oc2-num">Закупка / маржа</span> : null}
            <span className="oc2-num">Действие</span>
          </div>

          <ul className="oc2-pos__list" data-purchase={purchaseAttr} aria-label="Позиции заказа">
            {order.items.map((item) => {
              const received = receivedQtyForItem(order, item)
              const manual = item.origin === 'manual'
              const lineRetail = item.retailPriceKopecks * item.qty
              const linePurchase =
                item.purchasePriceKopecks !== undefined ? item.purchasePriceKopecks * item.qty : undefined
              const lineMargin = item.marginKopecks !== undefined ? item.marginKopecks * item.qty : undefined
              return (
                <li key={item.id} className="oc2-posrow">
                  <div className="oc2-posrow__head">
                    <div className="oc2-posrow__ident">
                      <p className="oc2-posrow__name">{item.name}</p>
                      <p className="oc2-posrow__sub">
                        <span className="oc2-posrow__brand">{item.brand}</span>
                        <span className="oc2-dot" aria-hidden="true">
                          {' '}
                          ·{' '}
                        </span>
                        <span className="oc2-mono oc2-posrow__article">{item.article}</span>
                      </p>
                      <p className="oc2-posrow__tags">
                        {manual ? (
                          <span className="oc2-chip oc2-chip--info">Введено вручную</span>
                        ) : (
                          <span className={`oc2-chip ${item.isOriginal ? 'oc2-chip--accent' : 'oc2-chip--neutral'}`}>
                            {item.isOriginal ? 'оригинал' : 'аналог'}
                          </span>
                        )}
                        <span className="oc2-posrow__term">
                          срок: {item.deliveryDays === 0 ? 'сегодня' : `${item.deliveryDays} дн.`}
                        </span>
                        {item.supplierId ? (
                          <span className="oc2-posrow__supplier oc2-mono">{item.supplierId}</span>
                        ) : null}
                      </p>
                    </div>

                    <div className="oc2-posrow__price oc2-num">
                      <span className="oc2-posrow__price-label">розница</span>
                      <span className="oc2-posrow__price-sum">{safeFormatRub(lineRetail)}</span>
                      {item.qty > 1 ? (
                        <span className="oc2-posrow__price-unit">
                          {safeFormatRub(item.retailPriceKopecks)} × {item.qty}
                        </span>
                      ) : null}
                    </div>
                  </div>

                  <dl className="oc2-posrow__stats">
                    <div className="oc2-posrow__stat oc2-posrow__stat--qty">
                      <dt>Кол-во</dt>
                      <dd className="oc2-mono">{item.qty}</dd>
                    </div>
                    <div className="oc2-posrow__stat oc2-posrow__stat--recv">
                      <dt>Принято</dt>
                      <dd className="oc2-mono">{received ?? '—'}</dd>
                    </div>
                    <div className="oc2-posrow__stat oc2-posrow__stat--issued">
                      <dt>Выдано</dt>
                      <dd className="oc2-mono">{item.issuedQty}</dd>
                    </div>
                    <div className="oc2-posrow__stat oc2-posrow__stat--ret">
                      <dt>Возвращено</dt>
                      <dd className="oc2-mono">{item.returnedQty}</dd>
                    </div>
                    {showPurchase ? (
                      <div className="oc2-posrow__stat oc2-posrow__stat--cost">
                        <dt>Закупка / маржа</dt>
                        <dd>
                          <span className="oc2-posrow__cost oc2-mono">
                            {linePurchase !== undefined ? safeFormatRub(linePurchase) : '—'}
                          </span>
                          {lineMargin !== undefined ? (
                            <span className="oc2-posrow__margin oc2-mono">маржа {safeFormatRub(lineMargin)}</span>
                          ) : null}
                        </dd>
                      </div>
                    ) : null}
                  </dl>

                  <div className="oc2-posrow__act">
                    {editable ? (
                      <button
                        type="button"
                        className="oc2-btn oc2-btn--secondary oc2-btn--sm"
                        onClick={() => onEdit(item)}
                      >
                        {editLabel}
                      </button>
                    ) : (
                      <span className="oc2-posrow__dash" aria-hidden="true">
                        —
                      </span>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      )}

      <dl className="oc2-pos__totals" aria-label="Итоги по позициям">
        <div className="oc2-pos__tot">
          <dt className="oc2-pos__tot-label">Итого розница</dt>
          <dd className="oc2-pos__tot-val">{safeFormatRub(purchaseSummary.retailTotalKopecks)}</dd>
        </div>
        {purchaseSummary.purchaseTotalKopecks !== undefined ? (
          <div className="oc2-pos__tot">
            <dt className="oc2-pos__tot-label">Итого закупка</dt>
            <dd className="oc2-pos__tot-val">{safeFormatRub(purchaseSummary.purchaseTotalKopecks)}</dd>
          </div>
        ) : null}
        {purchaseSummary.marginTotalKopecks !== undefined ? (
          <div className="oc2-pos__tot">
            <dt className="oc2-pos__tot-label">Итого маржа</dt>
            <dd className="oc2-pos__tot-val">{safeFormatRub(purchaseSummary.marginTotalKopecks)}</dd>
          </div>
        ) : null}
      </dl>

      <p className="oc2-pos__meta">
        {quantities.receivedQty !== null && quantities.expectedQty !== null
          ? `Принято ${quantities.receivedQty} из ${quantities.expectedQty} шт. · `
          : ''}
        выдано {quantities.issuedQty} · возвращено {quantities.returnedQty}
      </p>
      <p className="oc2-reason oc2-pos__reason">{editReasonText}</p>
    </section>
  )
}
