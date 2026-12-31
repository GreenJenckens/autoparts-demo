import { ArrowLeft, Ban, PackageCheck, RefreshCw, Truck, Undo2, X } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'

import { formatShortDateTime } from '../../lib/format'
import { PAYMENT_STATUS_META, type BalanceState, type IssueMoneyGate } from '../../lib/finance-model'
import { safeFormatRub } from '../../lib/money'
import { ORDER_STATUS_META, formatOrderNumber, type OrderAction } from '../../lib/order-model'
import type { OrderDetailDto } from '../../lib/orders-api'
import { can, type Role } from '../../lib/rbac'
import {
  ORDER_ACTION_SHORT_LABELS,
  chipToneClass,
  formatSignedRub,
  heroReasons,
  orderActionTone,
  type MoneyState,
} from './OrderCardV2Model'

const ACTION_ICONS: Partial<Record<OrderAction, LucideIcon>> = {
  confirm: PackageCheck,
  create_supplier_order: Truck,
  receive: PackageCheck,
  issue: Truck,
  return_customer: Undo2,
  cancel: Ban,
}

export interface OrderCardV2HeroProps {
  order: OrderDetailDto
  role: Role
  /** Розница заказа (с учётом маскировки/фолбэка по позициям). */
  retailTotalKopecks: number
  balance: BalanceState
  moneyState: MoneyState
  moneyGate: IssueMoneyGate
  /** Все действия по статусу+правам+серверу (до денежного гейта). */
  actions: readonly OrderAction[]
  /** Действия, реально показанные кнопками в hero. */
  displayActions: readonly OrderAction[]
  busy: boolean
  isFetching?: boolean
  onBack: () => void
  onAction: (action: OrderAction) => void
}

/**
 * Hero карточки заказа v2: возврат к реестру, крупный номер, честные статусы
 * (заказ + оплата, если она уже загружена), клиент и суммы, метаданные и
 * действия по правам. Ничего не скрывает молча: если «Выдать» недоступна,
 * причина показана рядом с кнопками.
 */
export function OrderCardV2Hero({
  order,
  role,
  retailTotalKopecks,
  balance,
  moneyState,
  moneyGate,
  actions,
  displayActions,
  busy,
  isFetching = false,
  onBack,
  onAction,
}: OrderCardV2HeroProps) {
  const statusMeta = ORDER_STATUS_META[order.status]
  const paymentMeta = PAYMENT_STATUS_META[balance.paymentStatus]
  const created = formatShortDateTime(order.createdAt)
  const updated = formatShortDateTime(order.updatedAt)
  const canWarehouseWrite = can(role, 'warehouse:write')
  const serverRestricts = order.availableActions.length > 0
  const serverAllowsIssue = !serverRestricts || order.availableActions.includes('issue')
  const reasons = heroReasons({
    status: order.status,
    canWarehouseWrite,
    serverRestricts,
    serverAllowsIssue,
    issueAvailable: actions.includes('issue'),
    issueShown: displayActions.includes('issue'),
    moneyKnown: moneyState === 'known',
    gateKind: moneyGate.kind,
    balanceKopecks: balance.balanceKopecks,
    busy,
  })

  const hasSide = displayActions.length > 0 || reasons.length > 0

  return (
    <header className="oc2-hero">
      <div className="oc2-hero__main">
        <button type="button" className="oc2-back" onClick={onBack}>
          <ArrowLeft aria-hidden="true" />
          К заказам
        </button>

        <div className="oc2-hero__title-row">
          <h1 className="oc2-hero__title" id="oc2-order-title">
            {formatOrderNumber(order.number)}
          </h1>
          <div className="oc2-hero__chips">
            <span className={`oc2-chip ${chipToneClass(statusMeta.tone)}`}>{statusMeta.label}</span>
            {moneyState === 'known' ? (
              <span className={`oc2-chip ${chipToneClass(paymentMeta.tone)}`}>{paymentMeta.label}</span>
            ) : (
              <span className="oc2-chip oc2-chip--outline oc2-chip--muted">
                {moneyState === 'pending' ? 'оплата загружается…' : 'оплата недоступна'}
              </span>
            )}
            {isFetching ? (
              <span className="oc2-hero__sync" role="status">
                обновляем данные…
              </span>
            ) : null}
          </div>
        </div>

        <p className="oc2-hero__lead">
          Клиент: <strong className="oc2-hero__client">{order.clientName || 'не указан'}</strong>
          {order.clientPhone ? (
            <>
              <span className="oc2-dot" aria-hidden="true">
                {' '}
                ·{' '}
              </span>
              <span className="oc2-mono">{order.clientPhone}</span>
            </>
          ) : null}
          <span className="oc2-dot" aria-hidden="true">
            {' '}
            ·{' '}
          </span>
          розница <strong className="oc2-mono">{safeFormatRub(retailTotalKopecks)}</strong>
          {moneyState === 'known' && balance.balanceKopecks > 0 ? (
            <>
              <span className="oc2-dot" aria-hidden="true">
                {' '}
                ·{' '}
              </span>
              остаток <strong className="oc2-mono">{safeFormatRub(balance.balanceKopecks)}</strong>
            </>
          ) : null}
          {moneyState === 'known' && balance.balanceKopecks < 0 ? (
            <>
              <span className="oc2-dot" aria-hidden="true">
                {' '}
                ·{' '}
              </span>
              переплата <strong className="oc2-mono">{safeFormatRub(Math.abs(balance.balanceKopecks))}</strong>
            </>
          ) : null}
        </p>

        <p className="oc2-hero__meta">
          {created ? (
            <span>
              создан{' '}
              <time className="oc2-mono" dateTime={order.createdAt}>
                {created}
              </time>
            </span>
          ) : null}
          {created && updated ? (
            <span aria-hidden="true" className="oc2-dot">
              ·
            </span>
          ) : null}
          {updated ? (
            <span>
              обновлён{' '}
              <time className="oc2-mono" dateTime={order.updatedAt}>
                {updated}
              </time>
            </span>
          ) : null}
          <span aria-hidden="true" className="oc2-dot">
            ·
          </span>
          <span>
            версия <span className="oc2-mono">{order.version}</span>
          </span>
          {order.clientEmail ? (
            <>
              <span aria-hidden="true" className="oc2-dot">
                ·
              </span>
              <span>{order.clientEmail}</span>
            </>
          ) : null}
        </p>

        {order.comment ? (
          <p className="oc2-hero__comment">
            <span className="oc2-hero__comment-key">Комментарий:</span> {order.comment}
          </p>
        ) : null}

        {order.cancelReason ? (
          <p className="oc2-hero__cancel" role="note">
            <X aria-hidden="true" />
            <span>Причина отмены: {order.cancelReason}</span>
          </p>
        ) : null}
      </div>

      {hasSide ? (
        <div className="oc2-hero__side">
          {displayActions.length > 0 ? (
            <div className="oc2-hero__actions" role="group" aria-label="Действия с заказом">
              {displayActions.map((action) => {
                const Icon = ACTION_ICONS[action]
                const tone = orderActionTone(action)
                return (
                  <button
                    key={action}
                    type="button"
                    className={`oc2-btn oc2-btn--${tone}`}
                    onClick={() => onAction(action)}
                    disabled={busy}
                    title={busy ? 'Дождитесь завершения операции' : undefined}
                  >
                    {Icon ? <Icon aria-hidden="true" /> : null}
                    {ORDER_ACTION_SHORT_LABELS[action]}
                  </button>
                )
              })}
            </div>
          ) : null}
          {reasons.length > 0 ? (
            <ul className="oc2-hero__reasons" aria-label="Почему действия недоступны">
              {reasons.map((reason) => (
                <li key={reason} className="oc2-reason">
                  {reason}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </header>
  )
}

/** Ошибка действия/конфликт версий: честный баннер с обновлением данных. */
export function OrderCardV2ActionError({
  message,
  conflict,
  onReload,
  onDismiss,
}: {
  message: string
  conflict: boolean
  onReload: () => void
  onDismiss: () => void
}) {
  return (
    <div className={`oc2-alert ${conflict ? 'oc2-alert--warn' : 'oc2-alert--error'}`} role="alert">
      <span className="oc2-alert__mark" aria-hidden="true">
        {conflict ? <RefreshCw /> : <Ban />}
      </span>
      <div className="oc2-alert__body">
        <p className="oc2-alert__title">{conflict ? 'Конфликт версий' : 'Операция не выполнена'}</p>
        <p className="oc2-alert__text">{message}</p>
        <div className="oc2-alert__actions">
          <button type="button" className="oc2-btn oc2-btn--secondary oc2-btn--sm" onClick={onReload}>
            <RefreshCw aria-hidden="true" />
            Обновить данные
          </button>
          <button type="button" className="oc2-btn oc2-btn--ghost oc2-btn--sm" onClick={onDismiss}>
            Скрыть
          </button>
        </div>
      </div>
    </div>
  )
}
