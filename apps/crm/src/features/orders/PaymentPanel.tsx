import {
  CircleAlert,
  CreditCard,
  HandCoins,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  TriangleAlert,
  Undo2,
  X,
} from 'lucide-react'
import { useState } from 'react'

import { formatShortDateTime } from '../../lib/format'
import { createRequestId } from '../../lib/ids'
import {
  PAYMENT_METHOD_LABELS,
  describeFinanceError,
  type PaymentDto,
  type PaymentStatus,
  type RefundDto,
  type RefundStatus,
  type TerminalStatusDto,
} from '../../lib/finance-api'
import {
  PAYMENT_STATUS_META,
  canTakePayments,
  issueMoneyGate,
  refundableAmount,
  resolveOrderBalance,
} from '../../lib/finance-model'
import { safeFormatRub } from '../../lib/money'
import type { OrderStatus } from '../../lib/orders-api'
import type { Role } from '../../lib/rbac'
import { DebtIssueDialog, PaymentDialog, RefundDialog } from './PaymentDialogs'
import { buildBalanceBar, chipToneClass } from './OrderCardV2Model'
import {
  useCancelPaymentMutation,
  useCreatePaymentMutation,
  useIssueOrderMutation,
  useOrderPaymentsQuery,
  useRefundPaymentMutation,
} from './queries'

type DialogKind = 'payment' | 'refund' | 'debt' | null

const PAYMENT_STATE_META: Record<PaymentStatus, { label: string; tone: 'neutral' | 'accent' | 'success' | 'warning' | 'danger' }> = {
  pending: { label: 'Ожидает подтверждения', tone: 'warning' },
  succeeded: { label: 'Подтверждён', tone: 'success' },
  failed: { label: 'Ошибка', tone: 'danger' },
  unknown: { label: 'Неизвестный результат', tone: 'warning' },
  cancelled: { label: 'Отменён', tone: 'neutral' },
}

const REFUND_STATE_META: Record<RefundStatus, { label: string; tone: 'neutral' | 'accent' | 'success' | 'warning' | 'danger' }> = {
  pending: { label: 'Ожидает', tone: 'warning' },
  succeeded: { label: 'Возвращено', tone: 'success' },
  failed: { label: 'Ошибка', tone: 'danger' },
  blocked_external: { label: 'Нет доступа к API', tone: 'warning' },
  cancelled: { label: 'Отменён', tone: 'neutral' },
}

/** Статусы терминала и чека: серверные коды не показываются на рабочем экране. */
const OPERATION_STATUS_LABELS: Record<string, string> = {
  pending: 'ожидает',
  succeeded: 'подтверждено',
  processing: 'обрабатывается',
  processed: 'обработано',
  failed: 'ошибка',
  cancelled: 'отменено',
  blocked_external: 'нет доступа',
  ready: 'готово',
  unknown: 'неизвестный результат',
}

function operationStatusLabel(status: string): string {
  return OPERATION_STATUS_LABELS[status] ?? status
}

function IntegrationChip({ title, status }: { title: string; status: TerminalStatusDto | null }) {
  const ready = status?.status === 'ready'
  return (
    <div className="oc2-integration">
      <div className="oc2-integration__head">
        <span className="oc2-integration__title">{title}</span>
        <span className={`oc2-chip ${chipToneClass(status === null ? 'neutral' : ready ? 'success' : 'warning')}`}>
          {status === null ? 'нет данных' : ready ? 'готов' : 'нет доступа'}
        </span>
      </div>
      {status && !ready ? (
        <p className="oc2-integration__note">{status.reason ?? 'Внешний сервис не настроен'}</p>
      ) : null}
      {status === null ? <p className="oc2-integration__note">Статус интеграции не получен.</p> : null}
    </div>
  )
}

function PaymentRow({
  payment,
  refunds,
  canPay,
  onRefund,
  onCancel,
  cancelling,
}: {
  payment: PaymentDto
  refunds: readonly RefundDto[]
  canPay: boolean
  onRefund: (payment: PaymentDto) => void
  onCancel: (payment: PaymentDto) => void
  cancelling: boolean
}) {
  const meta = PAYMENT_STATE_META[payment.status]
  const refundable = refundableAmount(payment, refunds)
  const created = formatShortDateTime(payment.createdAt)
  const showCancel = canPay && payment.status === 'pending'
  const showRefund = canPay && payment.status === 'succeeded' && refundable > 0
  return (
    <li className="oc2-payrow" data-status={payment.status}>
      <div className="oc2-payrow__main">
        <div className="oc2-payrow__head">
          <span className="oc2-payrow__method">{PAYMENT_METHOD_LABELS[payment.method]}</span>
          <span className={`oc2-chip ${chipToneClass(meta.tone)}`}>{meta.label}</span>
          {payment.paidAt ? <span className="oc2-payrow__time">{formatShortDateTime(payment.paidAt)}</span> : null}
        </div>
        {payment.comment ? <p className="oc2-payrow__sub">{payment.comment}</p> : null}
        {payment.terminalCommand ? (
          <p className="oc2-payrow__meta">
            <Smartphone aria-hidden="true" />
            <span>терминал: {operationStatusLabel(payment.terminalCommand.status)}</span>
            {payment.terminalCommand.errorMessage ? (
              <span className="oc2-payrow__warn">{payment.terminalCommand.errorMessage}</span>
            ) : null}
          </p>
        ) : null}
        {payment.fiscalReceipt ? (
          <p className="oc2-payrow__meta">
            <CreditCard aria-hidden="true" />
            <span>чек: {operationStatusLabel(payment.fiscalReceipt.status)}</span>
            {payment.fiscalReceipt.fiscalDocNo ? (
              <span className="oc2-mono">№ {payment.fiscalReceipt.fiscalDocNo}</span>
            ) : null}
            {payment.fiscalReceipt.errorCode ? <span className="oc2-payrow__warn">чек не пробит</span> : null}
          </p>
        ) : null}
        {created ? <p className="oc2-payrow__created">создан {created}</p> : null}
      </div>
      <div className="oc2-payrow__side">
        <span className="oc2-payrow__sum">{safeFormatRub(payment.amountKopecks)}</span>
        {showCancel || showRefund ? (
          <div className="oc2-payrow__actions">
            {showCancel ? (
              <button
                type="button"
                className="oc2-btn oc2-btn--ghost oc2-btn--sm"
                onClick={() => onCancel(payment)}
                disabled={cancelling}
                aria-busy={cancelling || undefined}
                title="Только ожидающий платёж можно отменить"
              >
                {cancelling ? (
                  <Loader2 aria-hidden="true" className="oc2-spin" />
                ) : (
                  <X aria-hidden="true" />
                )}
                Отменить
                {cancelling ? <span className="oc2-sr-only">Отменяем</span> : null}
              </button>
            ) : null}
            {showRefund ? (
              <button
                type="button"
                className="oc2-btn oc2-btn--secondary oc2-btn--sm"
                onClick={() => onRefund(payment)}
              >
                <Undo2 aria-hidden="true" />
                Вернуть деньги
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </li>
  )
}

export interface PaymentPanelProps {
  orderId: string
  orderTotalKopecks: number
  orderStatus: OrderStatus
  role: Role
  /** Право warehouse:write — для показа контроля «Выдать при долге». */
  canIssuePermission: boolean
}

/**
 * Блок «Оплата» в карточке заказа (v2): баланс и статус, полоса
 * «оплачено / остаток», платежи/возвраты, приём оплаты и возврат, честные
 * статусы терминала/чека. При долге «Выдать» недоступна с объяснением;
 * владелец может явно выдать с долгом.
 * Логика запросов, идемпотентность и права не менялись — только презентация.
 */
export function PaymentPanel({ orderId, orderTotalKopecks, orderStatus, role, canIssuePermission }: PaymentPanelProps) {
  const paymentsQuery = useOrderPaymentsQuery(orderId)
  const createPayment = useCreatePaymentMutation()
  const refundPayment = useRefundPaymentMutation()
  const cancelPayment = useCancelPaymentMutation()
  const issueOrder = useIssueOrderMutation()

  const [dialog, setDialog] = useState<DialogKind>(null)
  const [refundTarget, setRefundTarget] = useState<PaymentDto | null>(null)
  const [panelError, setPanelError] = useState<string | null>(null)
  const [dialogError, setDialogError] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ kind: 'success' | 'warning'; text: string } | null>(null)

  const balance = resolveOrderBalance(orderTotalKopecks, paymentsQuery.data)
  const statusMeta = PAYMENT_STATUS_META[balance.paymentStatus]
  const canPay = canTakePayments(role) && orderStatus !== 'cancelled'
  const gate = issueMoneyGate(balance, role)
  const showIssueControl = orderStatus === 'ready' && canIssuePermission && gate.kind !== 'allowed'

  function openDialog(kind: DialogKind): void {
    setDialogError(null)
    setPanelError(null)
    setDialog(kind)
  }

  function handleError(error: unknown): void {
    setDialogError(describeFinanceError(error))
  }

  if (paymentsQuery.isPending) {
    return (
      <section className="oc2-sheet oc2-pay" aria-labelledby="oc2-pay-title" aria-busy="true">
        <div className="oc2-sheet__head">
          <div className="oc2-sheet__heading">
            <h2 className="oc2-sheet__title oc2-sheet__title--ico" id="oc2-pay-title">
              <HandCoins aria-hidden="true" />
              Оплата
            </h2>
          </div>
        </div>
        <div className="oc2-state oc2-state--loading oc2-state--compact" role="status" aria-live="polite">
          <span className="oc2-state__icon" aria-hidden="true">
            <Loader2 className="oc2-spin" />
          </span>
          <div className="oc2-state__body">
            <p className="oc2-state__title">Загружаем платежи…</p>
          </div>
        </div>
      </section>
    )
  }

  if (paymentsQuery.error) {
    return (
      <section className="oc2-sheet oc2-pay" aria-labelledby="oc2-pay-title">
        <div className="oc2-sheet__head">
          <div className="oc2-sheet__heading">
            <h2 className="oc2-sheet__title oc2-sheet__title--ico" id="oc2-pay-title">
              <HandCoins aria-hidden="true" />
              Оплата
            </h2>
          </div>
        </div>
        <div className="oc2-state oc2-state--error oc2-state--compact" role="alert">
          <span className="oc2-state__icon" aria-hidden="true">
            <CircleAlert />
          </span>
          <div className="oc2-state__body">
            <p className="oc2-state__title">Не удалось загрузить оплаты</p>
            <p className="oc2-state__text">{describeFinanceError(paymentsQuery.error)}</p>
            <div className="oc2-state__actions">
              <button
                type="button"
                className="oc2-btn oc2-btn--secondary oc2-btn--sm"
                onClick={() => void paymentsQuery.refetch()}
              >
                <RefreshCw aria-hidden="true" />
                Повторить
              </button>
            </div>
          </div>
        </div>
      </section>
    )
  }

  const data = paymentsQuery.data
  const payments = data?.payments ?? []
  const refunds = data?.refunds ?? []
  const bar = buildBalanceBar(balance, payments)
  const balanceNegative = balance.balanceKopecks < 0

  return (
    <section className="oc2-sheet oc2-pay" aria-labelledby="oc2-pay-title">
      <div className="oc2-sheet__head">
        <div className="oc2-sheet__heading">
          <h2 className="oc2-sheet__title oc2-sheet__title--ico" id="oc2-pay-title">
            <HandCoins aria-hidden="true" />
            Оплата
          </h2>
        </div>
        <div className="oc2-sheet__tools">
          <span className={`oc2-chip ${chipToneClass(statusMeta.tone)}`}>{statusMeta.label}</span>
          <button
            type="button"
            className="oc2-iconbtn"
            aria-label="Обновить оплаты"
            title="Обновить оплаты"
            onClick={() => void paymentsQuery.refetch()}
            aria-busy={paymentsQuery.isFetching || undefined}
          >
            <RefreshCw aria-hidden="true" className={paymentsQuery.isFetching ? 'oc2-spin' : undefined} />
          </button>
        </div>
      </div>

      <dl className="oc2-pay__totals" aria-label="Итоги по оплате">
        <div className="oc2-pay__tot">
          <dt>Итого</dt>
          <dd>{safeFormatRub(balance.totalKopecks)}</dd>
        </div>
        <div className={`oc2-pay__tot ${balance.paidKopecks > 0 ? 'oc2-pay__tot--ok' : 'oc2-pay__tot--zero'}`}>
          <dt>Оплачено</dt>
          <dd>{safeFormatRub(balance.paidKopecks)}</dd>
        </div>
        <div className={`oc2-pay__tot ${balance.refundedKopecks > 0 ? '' : 'oc2-pay__tot--zero'}`}>
          <dt>Возвращено</dt>
          <dd>{safeFormatRub(balance.refundedKopecks)}</dd>
        </div>
        <div
          className={`oc2-pay__tot ${
            balance.balanceKopecks > 0 ? 'oc2-pay__tot--due' : balanceNegative ? 'oc2-pay__tot--over' : 'oc2-pay__tot--zero'
          }`}
        >
          <dt>{balanceNegative ? 'Переплата' : 'Баланс'}</dt>
          <dd>{safeFloatRubLabel(balance.balanceKopecks)}</dd>
        </div>
      </dl>

      <div className="oc2-pay__bar">
        <div className="oc2-bar" role="img" aria-label={bar.ariaLabel}>
          {bar.segments.map((segment) => (
            <span
              key={segment.kind}
              className={`oc2-bar__seg oc2-bar__seg--${segment.kind}`}
              style={{ width: `${segment.percent}%` }}
            />
          ))}
          {bar.segments.length === 0 ? <span className="oc2-bar__seg oc2-bar__seg--empty" /> : null}
        </div>
        <ul className="oc2-legend">
          <li>
            <span className="oc2-legend__swatch oc2-legend__swatch--paid" aria-hidden="true" />
            {bar.refundedKopecks > 0 ? 'Оплачено с учётом возвратов' : 'Оплачено'}{' '}
            <span className="oc2-legend__sum oc2-mono">{safeFormatRub(Math.max(0, bar.netPaidKopecks))}</span>
          </li>
          {bar.dueKopecks > 0 ? (
            <li>
              <span className="oc2-legend__swatch oc2-legend__swatch--due" aria-hidden="true" />
              Остаток <span className="oc2-legend__sum oc2-mono">{safeFormatRub(bar.dueKopecks)}</span>
            </li>
          ) : null}
          {bar.overKopecks > 0 ? (
            <li>
              <span className="oc2-legend__swatch oc2-legend__swatch--over" aria-hidden="true" />
              Переплата <span className="oc2-legend__sum oc2-mono">{safeFormatRub(bar.overKopecks)}</span>
            </li>
          ) : null}
          {bar.refundedKopecks > 0 ? (
            <li>
              <span className="oc2-legend__swatch oc2-legend__swatch--refund" aria-hidden="true" />
              Возвращено <span className="oc2-legend__sum oc2-mono">{safeFormatRub(bar.refundedKopecks)}</span>
            </li>
          ) : null}
          {bar.unconfirmedKopecks > 0 ? (
            <li>
              <span className="oc2-legend__swatch oc2-legend__swatch--unknown" aria-hidden="true" />
              Не подтверждено <span className="oc2-legend__sum oc2-mono">{safeFormatRub(bar.unconfirmedKopecks)}</span> (не
              входит в оплату)
            </li>
          ) : null}
        </ul>
      </div>

      <div className="oc2-pay__integrations">
        <IntegrationChip title="Терминал (Альфа-Банк)" status={data?.terminal ?? null} />
        <IntegrationChip title="Фискальный чек (КОМТЕТ)" status={data?.fiscal ?? null} />
      </div>

      {panelError ? (
        <div className="oc2-notice oc2-notice--error" role="alert">
          <CircleAlert aria-hidden="true" />
          <div className="oc2-notice__body">
            <p className="oc2-notice__title">Действие не выполнено</p>
            <p className="oc2-notice__text">{panelError}</p>
          </div>
        </div>
      ) : null}

      {notice ? (
        <p role="status" className={`oc2-flash oc2-flash--${notice.kind === 'success' ? 'ok' : 'warning'}`}>
          {notice.text}
        </p>
      ) : null}

      {showIssueControl ? (
        <div className="oc2-gate" role="status">
          <span className="oc2-gate__icon" aria-hidden="true">
            <TriangleAlert />
          </span>
          <div className="oc2-gate__body">
            <p className="oc2-gate__title">
              {gate.kind === 'debt_override'
                ? `Долг ${safeFormatRub(balance.balanceKopecks)} — обычная выдача недоступна`
                : `Заказ не оплачен: долг ${safeFormatRub(balance.balanceKopecks)}`}
            </p>
            <p className="oc2-gate__text">{gate.reason}</p>
            <div className="oc2-gate__actions">
              {gate.kind === 'debt_override' ? (
                <button type="button" className="oc2-btn oc2-btn--danger oc2-btn--sm" onClick={() => openDialog('debt')}>
                  <ShieldAlert aria-hidden="true" />
                  Выдать с долгом
                </button>
              ) : (
                <button
                  type="button"
                  className="oc2-btn oc2-btn--secondary oc2-btn--sm"
                  disabled
                  title="После оплаты баланс обнулится"
                >
                  Выдать нельзя
                </button>
              )}
            </div>
          </div>
        </div>
      ) : null}

      <div className="oc2-pay__actions">
        {canPay ? (
          <button type="button" className="oc2-btn oc2-btn--primary oc2-btn--sm" onClick={() => openDialog('payment')}>
            <HandCoins aria-hidden="true" />
            Принять оплату
          </button>
        ) : null}
        <span className="oc2-hint">
          {canPay
            ? 'Оплата принимается только для заказа, который не отменён.'
            : 'Принимать оплату и оформлять возврат могут владелец и менеджер.'}
        </span>
      </div>

      <div className="oc2-subsection">
        <h3 className="oc2-subtitle">Платежи</h3>
        {payments.length === 0 ? (
          <p className="oc2-emptyline">
            Платежей пока нет. Баланс к оплате: {safeFormatRub(Math.max(0, balance.balanceKopecks))}.
          </p>
        ) : (
          <ul className="oc2-paylist" aria-label="Платежи по заказу">
            {payments.map((payment) => (
              <PaymentRow
                key={payment.id}
                payment={payment}
                refunds={refunds}
                canPay={canPay}
                cancelling={cancelPayment.isPending}
                onRefund={(target) => {
                  setRefundTarget(target)
                  openDialog('refund')
                }}
                onCancel={(target) => {
                  setPanelError(null)
                  cancelPayment.mutate(target.id, {
                    onError: (error) => setPanelError(describeFinanceError(error)),
                    onSuccess: () => setNotice({ kind: 'success', text: 'Платёж отменён — баланс пересчитан.' }),
                  })
                }}
              />
            ))}
          </ul>
        )}
      </div>

      {refunds.length > 0 ? (
        <div className="oc2-subsection">
          <h3 className="oc2-subtitle">Возвраты</h3>
          <ul className="oc2-paylist" aria-label="Возвраты по заказу">
            {refunds.map((refund) => {
              const meta = REFUND_STATE_META[refund.status]
              const created = formatShortDateTime(refund.createdAt)
              return (
                <li key={refund.id} className="oc2-payrow">
                  <div className="oc2-payrow__main">
                    <div className="oc2-payrow__head">
                      <span className="oc2-payrow__method">{PAYMENT_METHOD_LABELS[refund.method]}</span>
                      <span className={`oc2-chip ${chipToneClass(meta.tone)}`}>{meta.label}</span>
                      {created ? <span className="oc2-payrow__time">{created}</span> : null}
                    </div>
                    {refund.reason ? <p className="oc2-payrow__sub">Причина: {refund.reason}</p> : null}
                  </div>
                  <div className="oc2-payrow__side">
                    <span className="oc2-payrow__sum">{safeFormatRub(refund.amountKopecks)}</span>
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      ) : null}

      <p className="oc2-fineprint">
        <CircleAlert aria-hidden="true" />
        <span>
          Баланс = итог − подтверждённые платежи + подтверждённые возвраты. Ожидающие и неуспешные операции баланс не
          меняют.
        </span>
      </p>

      <PaymentDialog
        open={dialog === 'payment'}
        onOpenChange={(open) => setDialog(open ? 'payment' : null)}
        orderTotalKopecks={orderTotalKopecks}
        balanceKopecks={balance.balanceKopecks}
        pending={createPayment.isPending}
        error={dialog === 'payment' ? dialogError : null}
        onSubmit={(input) => {
          createPayment.mutate(
            { orderId, payment: { ...input, requestId: createRequestId() } },
            {
              onSuccess: (payment) => {
                setDialog(null)
                setNotice(
                  payment.status === 'succeeded'
                    ? { kind: 'success', text: `Оплата ${safeFormatRub(payment.amountKopecks)} подтверждена.` }
                    : {
                        kind: 'warning',
                        text:
                          `Платёж создан, но не подтверждён (${PAYMENT_STATE_META[payment.status].label}).` +
                          (payment.terminalCommand?.errorMessage ? ` ${payment.terminalCommand.errorMessage}` : ' Баланс не изменился.'),
                      },
                )
              },
              onError: handleError,
            },
          )
        }}
      />

      <RefundDialog
        open={dialog === 'refund'}
        onOpenChange={(open) => setDialog(open ? 'refund' : null)}
        payment={refundTarget}
        refunds={refunds}
        pending={refundPayment.isPending}
        error={dialog === 'refund' ? dialogError : null}
        onSubmit={(input) => {
          if (!refundTarget) return
          refundPayment.mutate(
            { paymentId: refundTarget.id, refund: { ...input, requestId: createRequestId() } },
            {
              onSuccess: (refund) => {
                setDialog(null)
                setRefundTarget(null)
                setNotice(
                  refund.status === 'succeeded'
                    ? { kind: 'success', text: `Возврат ${safeFormatRub(refund.amountKopecks)} оформлен.` }
                    : { kind: 'warning', text: `Возврат создан в статусе «${REFUND_STATE_META[refund.status].label}».` },
                )
              },
              onError: handleError,
            },
          )
        }}
      />

      <DebtIssueDialog
        open={dialog === 'debt'}
        onOpenChange={(open) => setDialog(open ? 'debt' : null)}
        balanceKopecks={balance.balanceKopecks}
        pending={issueOrder.isPending}
        error={dialog === 'debt' ? dialogError : null}
        onSubmit={(reason) => {
          issueOrder.mutate(
            { orderId, issue: { allowDebt: true, reason } },
            {
              onSuccess: () => {
                setDialog(null)
                setNotice({ kind: 'warning', text: 'Заказ выдан с задолженностью — действие записано в аудит.' })
              },
              onError: handleError,
            },
          )
        }}
      />
    </section>
  )
}

/** Баланс со знаком: 0 ₽ без минуса, переплата — «−…». */
function safeFloatRubLabel(kopecks: number): string {
  try {
    return kopecks === 0 ? '0,00 ₽' : kopecks < 0 ? `−${safeFormatRub(Math.abs(kopecks))}` : safeFormatRub(kopecks)
  } catch {
    return '—'
  }
}
