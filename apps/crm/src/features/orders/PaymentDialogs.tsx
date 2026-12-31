import { Badge, Button, Input, Status } from '@autopartsdemo/ui'
import * as Dialog from '@radix-ui/react-dialog'
import { useEffect, useState } from 'react'

import { safeFormatRub } from '../../lib/money'
import {
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHODS,
  type PaymentDto,
  type PaymentMethod,
  type RefundDto,
} from '../../lib/finance-api'
import {
  isManualPaymentMethod,
  refundableAmount,
  validateDebtReason,
  validatePaymentForm,
  validateRefundForm,
} from '../../lib/finance-model'
import { formatMoneyInput } from '../../lib/money-input'
import { Modal } from './OrderDialogs'

const selectClass =
  'h-11 w-full rounded-md border border-border-strong bg-surface px-3 text-sm text-text ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-bg'

// ── приём оплаты ────────────────────────────────────────────────────────────

export interface PaymentDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  orderTotalKopecks: number
  balanceKopecks: number
  pending: boolean
  error: string | null
  onSubmit: (input: { method: PaymentMethod; amountKopecks: number; comment?: string }) => void
}

/** Приём оплаты: ручные методы подтверждаются сразу, терминал/СБП — pending + blocked_external без ключей. */
export function PaymentDialog({
  open,
  onOpenChange,
  orderTotalKopecks,
  balanceKopecks,
  pending,
  error,
  onSubmit,
}: PaymentDialogProps) {
  const [method, setMethod] = useState<PaymentMethod>('cash')
  const [amountInput, setAmountInput] = useState('')
  const [comment, setComment] = useState('')
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})

  useEffect(() => {
    if (open) {
      const suggested = balanceKopecks > 0 ? balanceKopecks : orderTotalKopecks
      setMethod('cash')
      setAmountInput(formatMoneyInput(suggested > 0 ? suggested : undefined))
      setComment('')
      setFieldErrors({})
    }
  }, [open, balanceKopecks, orderTotalKopecks])

  function submit(): void {
    const validation = validatePaymentForm({ method, amountInput, comment })
    if (!validation.ok || !validation.values) {
      setFieldErrors(validation.errors)
      return
    }
    setFieldErrors({})
    onSubmit(validation.values)
  }

  const manual = isManualPaymentMethod(method)

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Принять оплату"
      description="Оплата, возврат и фискальный чек — разные события: успех фиксируется только по подтверждённому результату."
      footer={
        <>
          <Dialog.Close asChild>
            <Button variant="ghost" disabled={pending}>
              Отмена
            </Button>
          </Dialog.Close>
          <Button onClick={submit} loading={pending} loadingLabel="Проводим оплату">
            Принять оплату
          </Button>
        </>
      }
    >
      {error ? (
        <div className="mb-3">
          <Status kind="error" compact title="Оплата не проведена" description={error} />
        </div>
      ) : null}

      <div className="flex flex-col gap-3">
        <label className="flex flex-col gap-1 text-xs font-medium text-muted">
          Способ оплаты
          <select
            className={selectClass}
            value={method}
            onChange={(event) => setMethod(event.target.value as PaymentMethod)}
            disabled={pending}
            aria-label="Способ оплаты"
          >
            {PAYMENT_METHODS.map((value) => (
              <option key={value} value={value}>
                {PAYMENT_METHOD_LABELS[value]}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1 text-xs font-medium text-muted">
          Сумма, ₽ <span className="text-danger">*</span>
          <Input
            name="paymentAmount"
            inputMode="decimal"
            value={amountInput}
            onChange={(event) => setAmountInput(event.target.value)}
            disabled={pending}
            invalid={Boolean(fieldErrors['amount'])}
            aria-label="Сумма оплаты в рублях"
          />
          {fieldErrors['amount'] ? (
            <span role="alert" className="text-xs font-medium text-danger">
              {fieldErrors['amount']}
            </span>
          ) : null}
        </label>

        <p className="rounded-md border border-border bg-surface-2/40 px-3 py-2 text-xs leading-relaxed text-muted">
          {manual
            ? 'Ручная оплата (наличные/перевод) фиксируется сразу и создаёт запись в финансовом журнале.'
            : 'Терминал, СБП и онлайн-эквайринг: платёж останется «ожидает подтверждения». Пока провайдер не подключён, баланс не изменится — успех не подменяется.'}
        </p>

        <label className="flex flex-col gap-1 text-xs font-medium text-muted">
          Комментарий
          <Input
            name="paymentComment"
            value={comment}
            onChange={(event) => setComment(event.target.value)}
            placeholder="Необязательно"
            disabled={pending}
          />
        </label>

        <p className="text-xs text-muted">
          Если сумма больше остатка к оплате, заказ станет «переплачен» — сервер это разрешает, но проверьте сумму.
        </p>
      </div>
    </Modal>
  )
}

// ── возврат денег ───────────────────────────────────────────────────────────

export interface RefundDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  payment: PaymentDto | null
  refunds: readonly RefundDto[]
  pending: boolean
  error: string | null
  onSubmit: (input: { amountKopecks: number; reason: string }) => void
}

export function RefundDialog({ open, onOpenChange, payment, refunds, pending, error, onSubmit }: RefundDialogProps) {
  const [amountInput, setAmountInput] = useState('')
  const [reason, setReason] = useState('')
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})

  useEffect(() => {
    if (open && payment) {
      const max = refundableAmount(payment, refunds)
      setAmountInput(formatMoneyInput(max > 0 ? max : undefined))
      setReason('')
      setFieldErrors({})
    }
  }, [open, payment, refunds])

  function submit(): void {
    if (!payment) return
    const validation = validateRefundForm({ amountInput, reason, payment, refunds })
    if (!validation.ok || !validation.values) {
      setFieldErrors(validation.errors)
      return
    }
    setFieldErrors({})
    onSubmit(validation.values)
  }

  const max = payment ? refundableAmount(payment, refunds) : 0

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Вернуть деньги"
      description="Возврат по подтверждённому платежу. Возврат больше оплаты (за вычетом уже возвращённого) отклоняется сервером."
      footer={
        <>
          <Dialog.Close asChild>
            <Button variant="ghost" disabled={pending}>
              Отмена
            </Button>
          </Dialog.Close>
          <Button onClick={submit} loading={pending} loadingLabel="Оформляем возврат" disabled={max <= 0}>
            Вернуть деньги
          </Button>
        </>
      }
    >
      {error ? (
        <div className="mb-3">
          <Status kind="error" compact title="Возврат не оформлен" description={error} />
        </div>
      ) : null}

      {!payment ? (
        <p className="text-sm text-muted">Платёж не выбран.</p>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="rounded-md border border-border bg-surface-2/40 px-3 py-2 text-sm">
            <p className="text-text">
              Платёж: <strong>{PAYMENT_METHOD_LABELS[payment.method]}</strong> ·{' '}
              {safeFormatRub(payment.amountKopecks)}
            </p>
            <p className="text-xs text-muted">Доступно к возврату: {safeFormatRub(max)}</p>
          </div>

          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            Сумма возврата, ₽ <span className="text-danger">*</span>
            <Input
              name="refundAmount"
              inputMode="decimal"
              value={amountInput}
              onChange={(event) => setAmountInput(event.target.value)}
              disabled={pending}
              invalid={Boolean(fieldErrors['amount'])}
              aria-label="Сумма возврата в рублях"
            />
            {fieldErrors['amount'] ? (
              <span role="alert" className="text-xs font-medium text-danger">
                {fieldErrors['amount']}
              </span>
            ) : null}
          </label>

          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            Причина возврата <span className="text-danger">*</span>
            <Input
              name="refundReason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="Например: клиент отказался, брак"
              disabled={pending}
              invalid={Boolean(fieldErrors['reason'])}
              aria-label="Причина возврата"
            />
            {fieldErrors['reason'] ? (
              <span role="alert" className="text-xs font-medium text-danger">
                {fieldErrors['reason']}
              </span>
            ) : null}
          </label>
        </div>
      )}
    </Modal>
  )
}

// ── выдача с долгом (только владелец) ───────────────────────────────────────

export interface DebtIssueDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  balanceKopecks: number
  pending: boolean
  error: string | null
  onSubmit: (reason: string) => void
}

export function DebtIssueDialog({ open, onOpenChange, balanceKopecks, pending, error, onSubmit }: DebtIssueDialogProps) {
  const [reason, setReason] = useState('')
  const [fieldError, setFieldError] = useState<string | null>(null)

  useEffect(() => {
    if (open) {
      setReason('')
      setFieldError(null)
    }
  }, [open])

  function submit(): void {
    const validation = validateDebtReason(reason)
    if (!validation.ok || !validation.values) {
      setFieldError(validation.message ?? 'Укажите причину')
      return
    }
    setFieldError(null)
    onSubmit(validation.values.reason)
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Выдать заказ с долгом"
      description="Действие только для владельца и попадёт в аудит (order.issued_with_debt). Менеджер такой возможности не имеет."
      footer={
        <>
          <Dialog.Close asChild>
            <Button variant="ghost" disabled={pending}>
              Отмена
            </Button>
          </Dialog.Close>
          <Button variant="danger" onClick={submit} loading={pending} loadingLabel="Выдаём с долгом">
            Выдать с долгом
          </Button>
        </>
      }
    >
      {error ? (
        <div className="mb-3">
          <Status kind="error" compact title="Выдача не выполнена" description={error} />
        </div>
      ) : null}

      <Status
        kind="warning"
        compact
        title={`Заказ не оплачен: долг ${safeFormatRub(balanceKopecks)}`}
        description="Выдача с задолженностью — явное исключение. После подтверждения заказ будет выдан, долг останется в балансе."
      />

      <label className="mt-3 flex flex-col gap-1 text-xs font-medium text-muted">
        Причина выдачи с долгом <span className="text-danger">*</span>
        <Input
          name="debtReason"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          placeholder="Например: постоянный клиент, оплата завтра"
          disabled={pending}
          invalid={Boolean(fieldError)}
          aria-label="Причина выдачи с долгом"
        />
        {fieldError ? (
          <span role="alert" className="text-xs font-medium text-danger">
            {fieldError}
          </span>
        ) : null}
      </label>

      <div className="mt-3 flex items-center gap-2">
        <Badge tone="warning">только владелец</Badge>
        <span className="text-xs text-muted">Менеджеру выдача с долгом недоступна.</span>
      </div>
    </Modal>
  )
}
