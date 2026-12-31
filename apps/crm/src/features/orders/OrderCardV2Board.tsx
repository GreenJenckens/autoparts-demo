import { Check, X } from 'lucide-react'

import type { PaymentStatusKind } from '../../lib/finance-api'
import { PAYMENT_STATUS_META } from '../../lib/finance-model'
import { safeFormatRub } from '../../lib/money'
import { ORDER_STATUS_META, pluralPositions, stepperSteps } from '../../lib/order-model'
import type { OrderStatus } from '../../lib/orders-api'
import type { BoardFigures } from './OrderCardV2Model'

export interface OrderCardV2BoardProps {
  figures: BoardFigures
  /** Статус оплаты из balance; задаётся только когда оплаты реально загружены. */
  paymentStatus?: PaymentStatusKind
}

/**
 * Тёмное табло заказа v2. Показывает только реальные числа:
 * - розница — из заказа; закупка/маржа — только если их вернул API и роль их видит;
 * - оплачено/возвращено/остаток — только после успешной загрузки оплат;
 *   пока оплаты грузятся или недоступны, вместо нулей стоят «…»/«—».
 */
export function OrderCardV2Board({ figures, paymentStatus }: OrderCardV2BoardProps) {
  const known = figures.moneyState === 'known'
  const moneyNote =
    figures.moneyState === 'pending'
      ? 'загружаем оплаты…'
      : figures.moneyState === 'error'
        ? 'оплаты не загружены'
        : null
  const moneyValue = (kopecks: number | undefined): string => {
    if (known && kopecks !== undefined) return safeFormatRub(kopecks)
    return figures.moneyState === 'pending' ? '…' : '—'
  }

  const due = figures.dueKopecks ?? 0
  const over = figures.overKopecks ?? 0
  const balanceKnown = known && figures.balanceKopecks !== undefined
  const remainingLabel = over > 0 ? 'Переплата' : due > 0 ? 'Остаток к оплате' : 'Остаток'
  const remainingValue = balanceKnown
    ? over > 0
      ? safeFormatRub(over)
      : safeFormatRub(due)
    : moneyValue(undefined)
  const remainingNote = known
    ? `${paymentStatus ? PAYMENT_STATUS_META[paymentStatus].label : 'Оплата'}${(figures.unconfirmedCount ?? 0) > 0 ? ` · не подтверждено платежей: ${figures.unconfirmedCount}` : ''}`
    : moneyNote
  const remainingClass = known
    ? due > 0
      ? 'oc2-board__cell--alert'
      : 'oc2-board__cell--ok'
    : 'oc2-board__cell--unknown'
  const columns = 4 + (figures.purchaseKopecks !== undefined ? 1 : 0) + (figures.marginKopecks !== undefined ? 1 : 0)

  return (
    <section className="oc2-board-wrap" aria-label="Сводка по заказу">
      <dl className="oc2-board" data-cols={columns}>
        <div className="oc2-board__cell oc2-board__cell--signal">
          <dt className="oc2-board__label">Розница заказа</dt>
          <dd className="oc2-board__value oc2-board__value--money">{safeFormatRub(figures.retailKopecks)}</dd>
          <dd className="oc2-board__note">
            {pluralPositions(figures.positions)} · {figures.totalQty} шт.
          </dd>
        </div>

        {figures.purchaseKopecks !== undefined ? (
          <div className="oc2-board__cell">
            <dt className="oc2-board__label">Закупка</dt>
            <dd className="oc2-board__value oc2-board__value--money">{safeFormatRub(figures.purchaseKopecks)}</dd>
            <dd className="oc2-board__note">по позициям заказа</dd>
          </div>
        ) : null}

        {figures.marginKopecks !== undefined ? (
          <div className={`oc2-board__cell ${figures.marginKopecks < 0 ? 'oc2-board__cell--alert' : ''}`}>
            <dt className="oc2-board__label">Маржа</dt>
            <dd className="oc2-board__value oc2-board__value--money">{safeFormatRub(figures.marginKopecks)}</dd>
            <dd className="oc2-board__note">розница минус закупка</dd>
          </div>
        ) : null}

        <div className={`oc2-board__cell ${known && (figures.paidKopecks ?? 0) > 0 ? 'oc2-board__cell--ok' : ''}`}>
          <dt className="oc2-board__label">Оплачено</dt>
          <dd className="oc2-board__value oc2-board__value--money">{moneyValue(figures.paidKopecks)}</dd>
          <dd className="oc2-board__note">{known ? 'подтверждённые платежи' : moneyNote}</dd>
        </div>

        <div className={`oc2-board__cell ${known && (figures.refundedKopecks ?? 0) > 0 ? 'oc2-board__cell--warn' : ''}`}>
          <dt className="oc2-board__label">Возвращено</dt>
          <dd className="oc2-board__value oc2-board__value--money">{moneyValue(figures.refundedKopecks)}</dd>
          <dd className="oc2-board__note">{known ? 'подтверждённые возвраты' : moneyNote}</dd>
        </div>

        <div className={`oc2-board__cell ${remainingClass}`}>
          <dt className="oc2-board__label">{remainingLabel}</dt>
          <dd className="oc2-board__value oc2-board__value--money">{remainingValue}</dd>
          <dd className="oc2-board__note">{remainingNote}</dd>
        </div>
      </dl>
    </section>
  )
}

/**
 * Маршрут заказа v2: линейные этапы из `stepperSteps` (без выдуманных дат),
 * отменённый заказ не маскируется под «все этапы пройдены».
 * Список сохраняет доступное имя «Этапы заказа».
 */
export function OrderCardV2Route({ status }: { status: OrderStatus }) {
  const { steps, cancelled } = stepperSteps(status)

  return (
    <section className="oc2-sheet oc2-route-sheet" aria-labelledby="oc2-route-title">
      <div className="oc2-sheet__head">
        <h2 className="oc2-sheet__title" id="oc2-route-title">
          Маршрут заказа
        </h2>
        <span className="oc2-sheet__meta">
          этапов: {steps.length} · оплата в маршрут не входит
        </span>
      </div>

      {cancelled ? (
        <p className="oc2-route-sheet__cancelled" role="note">
          <X aria-hidden="true" />
          Заказ отменён
        </p>
      ) : null}

      <ol className="oc2-route" data-cancelled={cancelled ? 'true' : undefined} aria-label="Этапы заказа">
        {steps.map((step, index) => {
          const state = cancelled ? 'cancelled' : step.state
          return (
            <li
              key={step.status}
              className={`oc2-route__step oc2-route__step--${state}`}
              aria-current={state === 'current' ? 'step' : undefined}
            >
              <span className="oc2-route__node" aria-hidden="true">
                {state === 'done' ? <Check /> : state === 'cancelled' ? <X /> : index + 1}
              </span>
              <span className="oc2-route__label">
                <span className="oc2-route__label-full">{step.label}</span>
                <span className="oc2-route__label-short">{step.short}</span>
              </span>
            </li>
          )
        })}
      </ol>

      <p className="oc2-route-sheet__foot">
        Текущий этап: <strong>{ORDER_STATUS_META[status].label}</strong>. Оплата в маршрут не входит — у неё отдельный
        блок «Оплата» и балансовая линейка.
      </p>
    </section>
  )
}
