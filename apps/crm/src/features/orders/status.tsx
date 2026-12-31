import { Badge, cn } from '@autopartsdemo/ui'
import { Check, X } from 'lucide-react'

import { formatShortDateTime } from '../../lib/format'
import {
  ORDER_STATUS_META,
  RECEIPT_STATUS_META,
  SUPPLIER_ORDER_STATUS_META,
  movementKindMeta,
  stepperSteps,
} from '../../lib/order-model'
import type { OrderHistoryEntryDto, OrderStatus, ReceiptStatus, SupplierOrderStatus } from '../../lib/orders-api'

export function OrderStatusBadge({ status, className }: { status: OrderStatus; className?: string }) {
  const meta = ORDER_STATUS_META[status]
  return (
    <Badge tone={meta.tone} dot className={cn('shrink-0', className)}>
      {meta.label}
    </Badge>
  )
}

export function SupplierOrderStatusBadge({ status }: { status: SupplierOrderStatus }) {
  const meta = SUPPLIER_ORDER_STATUS_META[status]
  return (
    <Badge tone={meta.tone} dot className="shrink-0">
      {meta.label}
    </Badge>
  )
}

export function ReceiptStatusBadge({ status }: { status: ReceiptStatus }) {
  const meta = RECEIPT_STATUS_META[status]
  return (
    <Badge tone={meta.tone} dot className="shrink-0">
      {meta.label}
    </Badge>
  )
}

/** Статусный stepper: пройдено/текущий/дальше. На мобильном прокручивается, не ломая ширину. */
export function StatusStepper({ status }: { status: OrderStatus }) {
  const { steps, cancelled } = stepperSteps(status)

  return (
    <div className="flex flex-col gap-2">
      <ol className="flex min-w-0 items-start gap-1 overflow-x-auto pb-1" aria-label="Этапы заказа">
        {steps.map((step, index) => (
          <li key={step.status} className="flex min-w-[3.25rem] flex-1 flex-col items-center gap-1.5 text-center sm:min-w-[5.5rem]">
            <div className="flex w-full items-center">
              <span aria-hidden="true" className={cn('h-px flex-1', index === 0 ? 'bg-transparent' : step.state === 'done' ? 'bg-accent/50' : 'bg-border')} />
              <span
                aria-hidden="true"
                className={cn(
                  'grid size-7 shrink-0 place-items-center rounded-full border text-xs font-semibold',
                  step.state === 'done'
                    ? 'border-accent-fill bg-accent-fill text-accent-fill-fg'
                    : step.state === 'current'
                      ? 'border-accent bg-accent-soft text-accent'
                      : 'border-border bg-surface text-muted',
                )}
              >
                {step.state === 'done' ? <Check className="size-3.5" /> : index + 1}
              </span>
              <span aria-hidden="true" className={cn('h-px flex-1', index === steps.length - 1 ? 'bg-transparent' : step.state === 'done' ? 'bg-accent/50' : 'bg-border')} />
            </div>
            <span
              className={cn(
                'text-[10px] leading-tight sm:text-[11px]',
                step.state === 'current' ? 'font-semibold text-text' : step.state === 'done' ? 'text-muted' : 'text-muted/70',
              )}
              title={step.label}
            >
              <span className="hidden sm:inline">{step.label}</span>
              <span className="sm:hidden">{step.short}</span>
            </span>
          </li>
        ))}
      </ol>

      {cancelled ? (
        <p className="flex items-center gap-1.5 rounded-md border border-danger/25 bg-danger-soft px-3 py-2 text-sm text-danger">
          <X aria-hidden="true" className="size-4 shrink-0" />
          Заказ отменён
        </p>
      ) : null}
    </div>
  )
}

/** История статусов: автор, время, основание — без выдуманных событий. */
export function HistoryTimeline({ history }: { history: readonly OrderHistoryEntryDto[] }) {
  if (history.length === 0) {
    return <p className="text-sm text-muted">История изменений пока пуста.</p>
  }

  return (
    <ol className="flex flex-col gap-0" aria-label="История заказа">
      {history.map((entry) => {
        const time = formatShortDateTime(entry.createdAt)
        return (
          <li key={entry.id} className="relative flex gap-3 pb-4 pl-1 last:pb-0">
            <span aria-hidden="true" className="mt-1.5 size-2 shrink-0 rounded-full bg-accent" />
            <div className="min-w-0">
              <p className="text-sm text-text">
                {entry.fromStatus ? (
                  <>
                    <span className="text-muted">{ORDER_STATUS_META[entry.fromStatus].label}</span>
                    {' → '}
                  </>
                ) : null}
                <strong className="font-semibold">{ORDER_STATUS_META[entry.toStatus].label}</strong>
              </p>
              <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted">
                <span>{entry.actorName ?? 'Система'}</span>
                {time ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{time}</span>
                  </>
                ) : null}
              </p>
              {entry.reason ? <p className="mt-0.5 text-xs leading-relaxed text-muted">Основание: {entry.reason}</p> : null}
            </div>
          </li>
        )
      })}
    </ol>
  )
}

export function MovementKindBadge({ kind }: { kind: string }) {
  const meta = movementKindMeta(kind)
  return (
    <Badge tone={meta.tone}>
      {meta.label} {meta.sign > 0 ? '+' : '−'}
    </Badge>
  )
}
