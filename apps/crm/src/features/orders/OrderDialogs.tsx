import { Badge, Button, Input, Status } from '@autopartsdemo/ui'
import * as Dialog from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import {
  buildIssueLines,
  buildReceiveLines,
  buildReturnLines,
  validateIssueLines,
  validateReceiveLines,
  validateReturnLines,
  type IssueLine,
  type ReceiveLine,
  type ReturnLine,
} from '../../lib/order-model'
import type { OrderDetailDto, OrderItemDto, ReceiptDetailDto } from '../../lib/orders-api'
import { describeOrderError } from '../../lib/orders-api'
import { safeFormatRub } from '../../lib/money'
import { MegarosOrderDialog } from './MegarosOrderDialog'
import { formatMoneyInput, parseMoneyInput } from '../../lib/money-input'
import {
  useCreateSupplierOrderMutation,
  useSaveSupplierOrderContactMutation,
  useSendSupplierOrderRawMutation,
  useSupplierOrderPreflightQuery,
} from './queries'

// ── общая модальная оболочка ────────────────────────────────────────────────

interface ModalProps {
  aboveShell?: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description?: string
  children: ReactNode
  footer?: ReactNode
  /** false — пока идёт pending-операция, окно нельзя закрыть Esc/фоном/крестиком. */
  dismissible?: boolean
}

export function Modal({ open, onOpenChange, title, description, children, footer, dismissible = true, aboveShell = false }: ModalProps) {
  const returnFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (!open) return
    const active = document.activeElement
    if (active instanceof HTMLElement) returnFocusRef.current = active
  }, [open])

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next && !dismissible) return
        onOpenChange(next)
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-overlay" style={aboveShell ? { zIndex: 'var(--ps-z-overlay, 400)' } : undefined} />
        <Dialog.Content
          style={aboveShell ? { zIndex: 'var(--ps-z-dialog, 410)' } : undefined}
          aria-describedby={undefined}
          onOpenAutoFocus={undefined}
          onCloseAutoFocus={(event) => {
            // Возврат фокуса на кнопку-открыватель, а не в BODY (audit defect 7).
            event.preventDefault()
            const target = returnFocusRef.current
            if (target && target.isConnected) target.focus()
          }}
          onEscapeKeyDown={(event) => {
            if (!dismissible) event.preventDefault()
          }}
          onPointerDownOutside={(event) => {
            if (!dismissible) event.preventDefault()
          }}
          className="fixed inset-x-3 top-[6%] z-50 mx-auto flex max-h-[86vh] w-auto max-w-xl flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-pop focus:outline-none sm:left-1/2 sm:right-auto sm:w-[min(620px,94vw)] sm:-translate-x-1/2"
        >
          <div className="flex items-start justify-between gap-3 border-b border-border p-4">
            <div>
              <Dialog.Title className="text-base font-semibold text-text">{title}</Dialog.Title>
              {description ? <p className="mt-0.5 text-sm leading-relaxed text-muted">{description}</p> : null}
            </div>
            {dismissible ? (
              <Dialog.Close asChild>
                <Button variant="ghost" size="sm" className="size-8 shrink-0 p-0" aria-label="Закрыть">
                  <X aria-hidden="true" className="size-4" />
                </Button>
              </Dialog.Close>
            ) : (
              <Button variant="ghost" size="sm" className="size-8 shrink-0 p-0" aria-label="Закрыть" disabled title="Дождитесь завершения операции">
                <X aria-hidden="true" className="size-4" />
              </Button>
            )}
          </div>
          <div className="flex-1 overflow-y-auto p-4">{children}</div>
          {footer ? <div className="flex flex-wrap justify-end gap-2 border-t border-border p-4">{footer}</div> : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function DialogError({ children }: { children: ReactNode }) {
  return <Status kind="error" compact title="Операция не выполнена" description={children} />
}

// ── приёмка ─────────────────────────────────────────────────────────────────

export interface ReceiveDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  receipt: ReceiptDetailDto | null
  orderItems?: readonly OrderItemDto[]
  pending: boolean
  error: string | null
  onSubmit: (items: { receiptItemId: string; qty: number }[], expectedVersion: number) => void
}

/** Стабильный пустой массив: не должен менять идентичность на каждом рендере. */
const EMPTY_ORDER_ITEMS: readonly OrderItemDto[] = []

/** Частичная приёмка: qty ≤ ожидается−принято по каждой позиции. */
export function ReceiveDialog({
  open,
  onOpenChange,
  receipt,
  orderItems = EMPTY_ORDER_ITEMS,
  pending,
  error,
  onSubmit,
}: ReceiveDialogProps) {
  const [lines, setLines] = useState<ReceiveLine[]>([])
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})

  useEffect(() => {
    if (open && receipt) {
      setLines(buildReceiveLines(receipt.items, orderItems))
      setFieldErrors({})
    }
  }, [open, receipt, orderItems])

  function submit(): void {
    const validation = validateReceiveLines(lines)
    if (!validation.ok || !receipt) {
      setFieldErrors(Object.fromEntries(validation.issues.map((issue) => [issue.field, issue.message])))
      return
    }
    setFieldErrors({})
    onSubmit(validation.items, receipt.version)
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Приёмка на транзитный склад"
      dismissible={!pending}
      description="Частичная приёмка допустима: укажите фактически полученное количество. Партии и резервы создадутся автоматически."
      footer={
        <>
          <Dialog.Close asChild>
            <Button variant="ghost" disabled={pending}>
              Отмена
            </Button>
          </Dialog.Close>
          <Button onClick={submit} loading={pending} loadingLabel="Принимаем">
            Принять
          </Button>
        </>
      }
    >
      {error ? (
        <div className="mb-3">
          <DialogError>{error}</DialogError>
        </div>
      ) : null}

      {!receipt ? (
        <p className="text-sm text-muted">Загружаем состав приёмки…</p>
      ) : (
        <ul className="flex flex-col gap-3" aria-label="Позиции приёмки">
          {lines.map((line) => (
            <li key={line.receiptItemId} className="rounded-md border border-border bg-surface p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge tone="outline" className="font-mono">
                      {line.article || '—'}
                    </Badge>
                    <span className="truncate text-sm font-medium text-text">{line.brand}</span>
                  </div>
                  <p className="mt-0.5 line-clamp-2 text-xs text-muted">{line.name}</p>
                </div>
                <span className="text-xs text-muted">
                  ожидается {line.qtyExpected} · принято {line.qtyReceived} · осталось {line.remaining}
                </span>
              </div>
              <div className="mt-2 flex items-end gap-2">
                <label className="flex flex-col gap-1 text-xs font-medium text-muted">
                  Принять, шт.
                  <Input
                    name={`receive-${line.receiptItemId}`}
                    inputMode="numeric"
                    value={line.qty}
                    onChange={(event) =>
                      setLines((current) =>
                        current.map((entry) =>
                          entry.receiptItemId === line.receiptItemId ? { ...entry, qty: event.target.value } : entry,
                        ),
                      )
                    }
                    invalid={Boolean(fieldErrors[line.receiptItemId])}
                    disabled={pending}
                    className="w-28"
                    aria-label={`Количество к приёмке: ${line.article}`}
                  />
                </label>
                {fieldErrors[line.receiptItemId] ? (
                  <p role="alert" className="pb-2 text-xs font-medium text-danger">
                    {fieldErrors[line.receiptItemId]}
                  </p>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}

      {fieldErrors['total'] ? (
        <p role="alert" className="mt-2 text-xs font-medium text-danger">
          {fieldErrors['total']}
        </p>
      ) : null}
    </Modal>
  )
}

// ── выдача ──────────────────────────────────────────────────────────────────

export interface IssueDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  order: OrderDetailDto
  pending: boolean
  error: string | null
  onSubmit: (items: { orderItemId: string; qty: number }[]) => void
}

function QuantityRows({
  lines,
  fieldErrors,
  onQtyChange,
  disabled,
  label,
}: {
  lines: readonly (IssueLine | ReturnLine)[]
  fieldErrors: Record<string, string>
  onQtyChange: (orderItemId: string, value: string) => void
  disabled: boolean
  label: string
}) {
  return (
    <ul className="flex flex-col gap-3" aria-label={label}>
      {lines.map((line) => (
        <li key={line.orderItemId} className="rounded-md border border-border bg-surface p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge tone="outline" className="font-mono">
                  {line.article}
                </Badge>
                <span className="truncate text-sm font-medium text-text">{line.brand}</span>
              </div>
              <p className="mt-0.5 line-clamp-2 text-xs text-muted">{line.name}</p>
            </div>
            <span className="text-xs text-muted">доступно {line.max}</span>
          </div>
          <label className="mt-2 flex flex-col gap-1 text-xs font-medium text-muted">
            {label}
            <Input
              name={`qty-${line.orderItemId}`}
              inputMode="numeric"
              value={line.qtyInput}
              onChange={(event) => onQtyChange(line.orderItemId, event.target.value)}
              invalid={Boolean(fieldErrors[line.orderItemId])}
              disabled={disabled}
              className="w-28"
              aria-label={`Количество: ${line.article}`}
            />
          </label>
          {fieldErrors[line.orderItemId] ? (
            <p role="alert" className="mt-1 text-xs font-medium text-danger">
              {fieldErrors[line.orderItemId]}
            </p>
          ) : null}
        </li>
      ))}
    </ul>
  )
}

export function IssueDialog({ open, onOpenChange, order, pending, error, onSubmit }: IssueDialogProps) {
  const [lines, setLines] = useState<IssueLine[]>([])
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})

  useEffect(() => {
    if (open) {
      setLines(buildIssueLines(order.items))
      setFieldErrors({})
    }
  }, [open, order.items])

  function submit(): void {
    const validation = validateIssueLines(lines)
    if (!validation.ok) {
      setFieldErrors(Object.fromEntries(validation.issues.map((issue) => [issue.field, issue.message])))
      return
    }
    setFieldErrors({})
    onSubmit(validation.items)
  }

  const total = lines.reduce((sum, line) => sum + (Number(line.qtyInput) || 0), 0)

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Выдача покупателю"
      dismissible={!pending}
      description="По умолчанию выдаётся всё зарезервированное количество. Частичная выдача допустима."
      footer={
        <>
          <Dialog.Close asChild>
            <Button variant="ghost" disabled={pending}>
              Отмена
            </Button>
          </Dialog.Close>
          <Button onClick={submit} loading={pending} loadingLabel="Выдаём">
            Выдать · {total} шт.
          </Button>
        </>
      }
    >
      {error ? (
        <div className="mb-3">
          <DialogError>{error}</DialogError>
        </div>
      ) : null}
      {lines.length === 0 ? (
        <p className="text-sm text-muted">Все позиции уже выданы.</p>
      ) : (
        <QuantityRows
          lines={lines}
          fieldErrors={fieldErrors}
          disabled={pending}
          label="Позиции к выдаче"
          onQtyChange={(orderItemId, value) =>
            setLines((current) => current.map((line) => (line.orderItemId === orderItemId ? { ...line, qtyInput: value } : line)))
          }
        />
      )}
      {fieldErrors['total'] ? (
        <p role="alert" className="mt-2 text-xs font-medium text-danger">
          {fieldErrors['total']}
        </p>
      ) : null}
    </Modal>
  )
}

// ── возврат покупателя ──────────────────────────────────────────────────────

export interface ReturnDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  order: OrderDetailDto
  pending: boolean
  error: string | null
  onSubmit: (items: { orderItemId: string; qty: number }[], reason: string) => void
}

export function ReturnDialog({ open, onOpenChange, order, pending, error, onSubmit }: ReturnDialogProps) {
  const [lines, setLines] = useState<ReturnLine[]>([])
  const [reason, setReason] = useState('')
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})

  useEffect(() => {
    if (open) {
      setLines(buildReturnLines(order.items))
      setReason('')
      setFieldErrors({})
    }
  }, [open, order.items])

  function submit(): void {
    const validation = validateReturnLines(lines, reason)
    if (!validation.ok) {
      setFieldErrors(Object.fromEntries(validation.issues.map((issue) => [issue.field, issue.message])))
      return
    }
    setFieldErrors({})
    onSubmit(validation.items, reason.trim())
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Возврат покупателя"
      dismissible={!pending}
      description="Возврат возможен только после выдачи. Количество — не больше выданного и ещё не возвращённого."
      footer={
        <>
          <Dialog.Close asChild>
            <Button variant="ghost" disabled={pending}>
              Отмена
            </Button>
          </Dialog.Close>
          <Button onClick={submit} loading={pending} loadingLabel="Оформляем возврат">
            Оформить возврат
          </Button>
        </>
      }
    >
      {error ? (
        <div className="mb-3">
          <DialogError>{error}</DialogError>
        </div>
      ) : null}
      {lines.length === 0 ? (
        <p className="text-sm text-muted">Возвращать нечего: нет выданных позиций.</p>
      ) : (
        <>
          <QuantityRows
            lines={lines}
            fieldErrors={fieldErrors}
            disabled={pending}
            label="Позиции к возврату"
            onQtyChange={(orderItemId, value) =>
              setLines((current) => current.map((line) => (line.orderItemId === orderItemId ? { ...line, qtyInput: value } : line)))
            }
          />
          <label className="mt-3 flex flex-col gap-1 text-xs font-medium text-muted">
            Причина возврата <span className="text-danger">*</span>
            <Input
              name="returnReason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              disabled={pending}
              invalid={Boolean(fieldErrors['reason'])}
              placeholder="Например: не подошла деталь"
            />
          </label>
          {fieldErrors['reason'] ? (
            <p role="alert" className="mt-1 text-xs font-medium text-danger">
              {fieldErrors['reason']}
            </p>
          ) : null}
        </>
      )}
      {fieldErrors['total'] ? (
        <p role="alert" className="mt-2 text-xs font-medium text-danger">
          {fieldErrors['total']}
        </p>
      ) : null}
    </Modal>
  )
}

// ── отмена заказа ───────────────────────────────────────────────────────────

export interface CancelOrderDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  pending: boolean
  error: string | null
  onSubmit: (reason: string) => void
}

export function CancelOrderDialog({ open, onOpenChange, pending, error, onSubmit }: CancelOrderDialogProps) {
  const [reason, setReason] = useState('')

  useEffect(() => {
    if (open) setReason('')
  }, [open])

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Отмена заказа"
      dismissible={!pending}
      description="Отмена возможна до приёмки. Причина сохранится в истории и аудите."
      footer={
        <>
          <Dialog.Close asChild>
            <Button variant="ghost" disabled={pending}>
              Не отменять
            </Button>
          </Dialog.Close>
          <Button
            variant="danger"
            onClick={() => onSubmit(reason.trim())}
            loading={pending}
            loadingLabel="Отменяем"
            disabled={reason.trim().length < 2}
          >
            Отменить заказ
          </Button>
        </>
      }
    >
      {error ? (
        <div className="mb-3">
          <DialogError>{error}</DialogError>
        </div>
      ) : null}
      <label className="flex flex-col gap-1 text-xs font-medium text-muted">
        Причина отмены <span className="text-danger">*</span>
        <Input
          name="cancelReason"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          disabled={pending}
          placeholder="Например: клиент отказался"
        />
      </label>
    </Modal>
  )
}

// ── редактирование позиции заказа ──────────────────────────────────────────

export interface EditOrderItemDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  item: OrderItemDto | null
  /** Сумма заказа сейчас — для пояснения «было → станет». */
  totalRetailKopecks: number
  /** Последнюю позицию удалять нельзя: сервер тоже это запрещает. */
  canRemove: boolean
  /** Товар уже принят: доступна только розница, без количества и удаления. */
  priceOnly?: boolean
  pending: boolean
  removing: boolean
  error: string | null
  onSubmit: (input: { qty?: number; retailPriceKopecks: number }, reason: string | undefined) => void
  onRemove: () => void
}

/**
 * Количество и розница позиции до оплаты/приёмки. Ошибки — рядом с полями,
 * удаление — в два шага, чтобы случайный клик не убрал строку из заказа.
 */
export function EditOrderItemDialog({
  open,
  onOpenChange,
  item,
  totalRetailKopecks,
  canRemove,
  priceOnly = false,
  pending,
  removing,
  error,
  onSubmit,
  onRemove,
}: EditOrderItemDialogProps) {
  const [qty, setQty] = useState('1')
  const [price, setPrice] = useState('')
  const [reason, setReason] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)

  useEffect(() => {
    if (open) {
      setQty(item === null ? '1' : String(item.qty))
      setPrice(item === null ? '' : formatMoneyInput(item.retailPriceKopecks))
      setReason('')
      setConfirmDelete(false)
    }
  }, [open, item])

  const qtyValue = /^\d{1,4}$/.test(qty.trim()) ? Number(qty.trim()) : null
  const qtyValid = qtyValue !== null && qtyValue >= 1 && qtyValue <= 1_000
  const parsedPrice = parseMoneyInput(price)
  const priceValue = typeof parsedPrice === 'number' ? parsedPrice : null
  const priceValid = priceValue !== null && priceValue <= 100_000_000
  const unchanged =
    item !== null &&
    priceValue !== null &&
    priceValue === item.retailPriceKopecks &&
    (priceOnly || (qtyValid && qtyValue === item.qty))
  const lineKopecks = qtyValid && priceValue !== null ? (qtyValue as number) * priceValue : null
  const nextTotal =
    item !== null && lineKopecks !== null
      ? totalRetailKopecks - item.retailPriceKopecks * item.qty + lineKopecks
      : null

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Изменить позицию"
      dismissible={!pending && !removing}
      description={
        priceOnly
          ? 'Товар уже принят на склад: можно изменить только розницу — до оплаты и выдачи. Изменение попадёт в аудит.'
          : 'Количество и розницу можно менять до оплаты и приёмки товара. Изменение попадёт в аудит.'
      }
      footer={
        <>
          <Dialog.Close asChild>
            <Button variant="ghost" disabled={pending || removing}>
              Отмена
            </Button>
          </Dialog.Close>
          <Button
            onClick={() => {
              if (qtyValid && priceValue !== null) {
                onSubmit(
                  priceOnly
                    ? { retailPriceKopecks: priceValue }
                    : { qty: qtyValue as number, retailPriceKopecks: priceValue },
                  reason.trim() === '' ? undefined : reason.trim(),
                )
              }
            }}
            loading={pending}
            loadingLabel="Сохраняем"
            disabled={!qtyValid || !priceValid || unchanged || pending || removing}
          >
            Сохранить
          </Button>
        </>
      }
    >
      {error ? (
        <div className="mb-3">
          <DialogError>{error}</DialogError>
        </div>
      ) : null}
      {item ? (
        <div className="flex flex-col gap-3">
          <div className="rounded-md border border-border bg-surface p-3">
            <p className="text-sm font-medium text-text">
              {item.brand} · <span className="font-mono">{item.article}</span>
            </p>
            <p className="mt-0.5 text-xs text-muted">{item.name}</p>
            <p className="mt-1 text-xs text-muted">
              Сейчас: {item.qty} шт. × {safeFormatRub(item.retailPriceKopecks)} = {safeFormatRub(item.retailPriceKopecks * item.qty)}
            </p>
          </div>
          <div className={priceOnly ? 'grid gap-3' : 'grid gap-3 sm:grid-cols-2'}>
            {priceOnly ? null : (
              <label className="flex flex-col gap-1 text-xs font-medium text-muted">
                Количество <span className="text-danger">*</span>
                <Input
                  name="orderItemQty"
                  inputMode="numeric"
                  value={qty}
                  onChange={(event) => setQty(event.target.value)}
                  disabled={pending || removing}
                  aria-invalid={!qtyValid}
                />
              </label>
            )}
            <label className="flex flex-col gap-1 text-xs font-medium text-muted">
              Розница за штуку, ₽ <span className="text-danger">*</span>
              <Input
                name="orderItemPrice"
                inputMode="decimal"
                value={price}
                onChange={(event) => setPrice(event.target.value)}
                disabled={pending || removing}
                aria-invalid={!priceValid}
              />
            </label>
          </div>
          <p className={!qtyValid || !priceValid ? 'text-xs text-danger' : 'text-xs text-muted'}>
            {!priceOnly && !qtyValid
              ? 'Количество — целое число от 1 до 1000.'
              : !priceValid
                ? 'Введите розничную цену в рублях, например 3000 или 3000,00.'
                : unchanged
                  ? 'Ничего не изменилось.'
                  : nextTotal === null
                    ? '—'
                    : priceOnly
                      ? `Розница ${safeFormatRub(item.retailPriceKopecks)} → ${safeFormatRub(priceValue)} · заказ ${safeFormatRub(totalRetailKopecks)} → ${safeFormatRub(nextTotal)}`
                      : `Сумма позиции ${safeFormatRub(lineKopecks ?? 0)} · заказ ${safeFormatRub(totalRetailKopecks)} → ${safeFormatRub(nextTotal)}`}
          </p>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            Причина изменения (необязательно)
            <Input
              name="orderItemReason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              disabled={pending || removing}
              placeholder="Например: скидка по согласованию с клиентом"
            />
          </label>
          {canRemove && !priceOnly ? (
            <div className="mt-1 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
              <p className="text-xs text-muted">Позицию можно убрать из заказа до оплаты и приёмки.</p>
              {confirmDelete ? (
                <div className="flex gap-2">
                  <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(false)} disabled={removing}>
                    Оставить
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    onClick={onRemove}
                    loading={removing}
                    loadingLabel="Удаляем"
                    disabled={pending}
                  >
                    Да, удалить
                  </Button>
                </div>
              ) : (
                <Button variant="secondary" size="sm" onClick={() => setConfirmDelete(true)} disabled={pending}>
                  Удалить позицию
                </Button>
              )}
            </div>
          ) : null}
        </div>
      ) : null}
    </Modal>
  )
}

// ── заказ поставщику ────────────────────────────────────────────────────────

export interface SupplierOrderDialogProps {
  initialSupplierId?: string
  open: boolean
  onOpenChange: (open: boolean) => void
  order: OrderDetailDto
  onDone: () => void
}

/**
 * Окно заказа поставщику: параметры и позиции строятся по дескриптору из API
 * поставщика (`preflight`). Цены и справочники не выдумываются: если источник
 * не отдал возможность — поля нет, кнопка отправки недоступна.
 */
export function SupplierOrderDialog({ open, onOpenChange, order, onDone, initialSupplierId }: SupplierOrderDialogProps) {
  const suppliers = useMemo(() => {
    const map = new Map<string, number>()
    for (const item of order.items) {
      if (item.supplierId) {
        map.set(item.supplierId, (map.get(item.supplierId) ?? 0) + item.qty)
      }
    }
    return Array.from(map.entries()).map(([supplierId, qty]) => ({ supplierId, qty }))
  }, [order.items])

  const [chosen, setChosen] = useState('')
  const preferred = chosen || initialSupplierId || ''
  const selected = suppliers.some((x) => x.supplierId === preferred) ? preferred : (suppliers[0]?.supplierId ?? '')
  useEffect(() => { if (!open) setChosen('') }, [open])

  const props = { open, onOpenChange, order, onDone, suppliers, selected, setSelected: setChosen }
  if (selected === 'megaros') return <MegarosOrderDialog key={order.id} {...props} Shell={Modal} />
  return <LegacySupplierOrderDialog {...props} />
}

function LegacySupplierOrderDialog({ open, onOpenChange, order, onDone, suppliers, selected, setSelected }: SupplierOrderDialogProps & {
  suppliers: Array<{ supplierId: string; qty: number }>
  selected: string
  setSelected: (id: string) => void
}) {
  const [qty, setQty] = useState<Record<string, number>>({})
  const [comments, setComments] = useState<Record<string, string>>({})
  const [payment, setPayment] = useState('')
  const [delivery, setDelivery] = useState('')
  const [address, setAddress] = useState('')
  const [organization, setOrganization] = useState('')
  const [partial, setPartial] = useState(false)
  const [contactName, setContactName] = useState('')
  const [contactPhone, setContactPhone] = useState('')
  const [saveContact, setSaveContact] = useState(true)
  const [comment, setComment] = useState('')
  const [error, setError] = useState<string | null>(null)

  const preflight = useSupplierOrderPreflightQuery(order.id, selected === '' ? null : selected, open)
  const create = useCreateSupplierOrderMutation()
  const sendRaw = useSendSupplierOrderRawMutation()
  const saveContactMutation = useSaveSupplierOrderContactMutation()
  const data = preflight.data ?? null

  useEffect(() => {
    if (!data) return
    setQty(Object.fromEntries(data.positions.map((position) => [position.orderItemId, position.qty])))
    setComments({})
    setPayment(data.paymentMethods[0]?.id ?? '')
    setDelivery(data.deliveryMethods[0]?.id ?? '')
    setAddress(data.addresses[0]?.id ?? '')
    setOrganization(data.organizations[0]?.id ?? '')
    setPartial(false)
    setContactName(data.contact?.name ?? '')
    setContactPhone(data.contact?.phone ?? '')
    setComment('')
    setError(null)
  }, [data])

  const positions = data?.positions ?? []
  const totalKopecks = positions.reduce(
    (sum, position) => sum + (qty[position.orderItemId] ?? 0) * (position.purchasePriceKopecks ?? 0),
    0,
  )
  const canSubmit =
    data?.status === 'ready' &&
    data.capabilities.submitOrder &&
    contactName.trim().length > 0 &&
    contactPhone.trim().length > 0 &&
    (!data.capabilities.paymentMethods || payment.length > 0) &&
    (data.deliveryMethods.length === 0 || delivery.length > 0) &&
    (data.addresses.length === 0 || address.length > 0)
  const busy = create.isPending || sendRaw.isPending || saveContactMutation.isPending

  function patchQty(orderItemId: string, value: string, max: number): void {
    const parsed = Number.parseInt(value, 10)
    const next = Number.isFinite(parsed) ? Math.min(Math.max(parsed, 1), max) : 1
    setQty((current) => ({ ...current, [orderItemId]: next }))
  }

  async function submit(sendNow: boolean): Promise<void> {
    setError(null)
    if (!data) return
    if (data.status !== 'ready' && sendNow) {
      setError(data.reason ?? 'Поставщик не подтвердил условия заказа')
      return
    }
    const items = positions.map((position) => {
      const lineComment = comments[position.orderItemId]?.trim()

      return {
        orderItemId: position.orderItemId,
        qty: qty[position.orderItemId] ?? position.qty,
        ...(lineComment ? { comment: lineComment } : {}),
      }
    })

    if (items.some((item) => item.qty <= 0)) {
      setError('Количество должно быть положительным')
      return
    }
    if (sendNow && data.status === 'ready') {
      if (contactName.trim().length === 0 || contactPhone.trim().length < 5) {
        setError('Укажите контактное лицо и телефон')
        return
      }
      if (
        (data.capabilities.paymentMethods && !payment) ||
        (data.deliveryMethods.length > 0 && !delivery) ||
        (data.addresses.length > 0 && !address)
      ) {
        setError('Выберите обязательные параметры заказа')
        return
      }
    }

    try {
      if (saveContact && contactName.trim().length > 0 && contactPhone.trim().length >= 5) {
        await saveContactMutation.mutateAsync({ name: contactName.trim(), phone: contactPhone.trim() })
      }

      const created = await create.mutateAsync({
        orderId: order.id,
        supplierId: selected,
        items,
        ...(data.status === 'ready'
          ? {
              params: {
                ...(data.capabilities.paymentMethods && payment ? { paymentMethodId: payment } : {}),
                ...(data.deliveryMethods.length > 0 && delivery ? { deliveryMethodId: delivery } : {}),
                ...(data.addresses.length > 0 && address ? { addressId: address } : {}),
                ...(data.organizations.length > 0 && organization ? { organizationId: organization } : {}),
                partialDelivery: partial,
                contactName: contactName.trim(),
                contactPhone: contactPhone.trim(),
                ...(comment.trim() ? { comment: comment.trim() } : {}),
              },
            }
          : {}),
      })

      if (sendNow) {
        const result = await sendRaw.mutateAsync(created.id)
        if (result.status !== 'sent') {
          setError(result.errorMessage ?? `Поставщик не подтвердил отправку (${result.status})`)
          return
        }
      }

      onDone()
      onOpenChange(false)
    } catch (submitError) {
      setError(describeOrderError(submitError))
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Отправка заказа поставщику"
      dismissible={!busy}
      description="Параметры заказа берутся из API поставщика: оплата, доставка, адреса и организации."
      footer={
        <>
          <Dialog.Close asChild>
            <Button variant="ghost" disabled={busy}>
              Отмена
            </Button>
          </Dialog.Close>
          <Button variant="secondary" onClick={() => void submit(false)} loading={create.isPending} loadingLabel="Создаём" disabled={busy || positions.length === 0}>
            Создать черновик
          </Button>
          <Button onClick={() => void submit(true)} loading={create.isPending || sendRaw.isPending} loadingLabel="Отправляем" disabled={busy || !canSubmit}>
            Отправить
          </Button>
        </>
      }
    >
      {error ? (
        <div className="mb-3">
          <DialogError>{error}</DialogError>
        </div>
      ) : null}

      {suppliers.length > 1 ? (
        <label className="mb-3 flex flex-col gap-1 text-xs font-medium text-muted">
          Поставщик
          <select
            className="h-10 rounded-md border border-border bg-surface px-3 text-sm text-text"
            value={selected}
            onChange={(event) => setSelected(event.target.value)}
            disabled={busy}
          >
            {suppliers.map((entry) => (
              <option key={entry.supplierId} value={entry.supplierId}>
                {entry.supplierId}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      {preflight.isLoading ? (
        <Status kind="loading" compact title="Получаем условия у поставщика…" />
      ) : preflight.isError ? (
        <Status kind="error" compact title="Не удалось получить условия заказа" description={describeOrderError(preflight.error)} />
      ) : data ? (
        <div className="flex flex-col gap-4">
          <div className="rounded-md border border-border bg-surface px-3 py-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-semibold text-text">{data.title}</span>
              <Badge tone={data.status === 'ready' ? 'success' : 'warning'} dot>
                {data.status === 'ready' ? 'Условия получены' : data.status === 'blocked_external' ? 'Нет доступа' : 'Ошибка условий'}
              </Badge>
            </div>
            {data.status !== 'ready' ? (
              <p className="mt-1 text-xs text-muted">
                {data.reason ?? 'API поставщика не отдал параметры заказа.'} Можно создать черновик и отметить отправку вручную.
              </p>
            ) : null}
          </div>

          <div>
            <h4 className="text-sm font-semibold text-text">Выбранные позиции</h4>
            <ul className="mt-2 flex flex-col gap-2">
              {positions.map((position) => (
                <li key={position.orderItemId} className="rounded-md border border-border bg-surface px-3 py-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-text">
                        {position.brand} {position.article}
                      </p>
                      <p className="truncate text-xs text-muted">{position.name}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Input
                        name={`qty-${position.orderItemId}`}
                        type="number"
                        min={1}
                        max={position.qty}
                        value={qty[position.orderItemId] ?? position.qty}
                        onChange={(event) => patchQty(position.orderItemId, event.target.value, position.qty)}
                        disabled={busy}
                        className="w-20"
                      />
                      <span className="text-xs text-muted">
                        {position.purchasePriceKopecks === null
                          ? 'цена не подтверждена'
                          : `${((position.purchasePriceKopecks * (qty[position.orderItemId] ?? position.qty)) / 100).toFixed(2)} ₽`}
                      </span>
                    </div>
                  </div>
                  {data.capabilities.lineComments && data.capabilities.submitOrder ? (
                    <Input
                      name={`comment-${position.orderItemId}`}
                      value={comments[position.orderItemId] ?? ''}
                      onChange={(event) =>
                        setComments((current) => ({ ...current, [position.orderItemId]: event.target.value }))
                      }
                      placeholder="Комментарий к позиции"
                      maxLength={50}
                      disabled={busy}
                      className="mt-2"
                    />
                  ) : null}
                </li>
              ))}
            </ul>
            <p className="mt-2 text-right text-sm font-semibold text-text">
              Сумма закупки: {(totalKopecks / 100).toFixed(2)} ₽
            </p>
          </div>

          {data.status === 'ready' && data.capabilities.submitOrder ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="flex flex-col gap-1 text-xs font-medium text-muted">
                Способ оплаты *
                <select
                  className="h-10 rounded-md border border-border bg-surface px-3 text-sm text-text"
                  value={payment}
                  onChange={(event) => setPayment(event.target.value)}
                  disabled={busy || data.paymentMethods.length === 0}
                >
                  <option value="">
                    {data.paymentMethods.length === 0 ? 'Не требуется' : 'Выберите способ оплаты'}
                  </option>
                  {data.paymentMethods.map((option) => (
                    <option key={option.id} value={option.id}>{option.title}</option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1 text-xs font-medium text-muted">
                Организация (если требуется)
                <select
                  className="h-10 rounded-md border border-border bg-surface px-3 text-sm text-text"
                  value={organization}
                  onChange={(event) => setOrganization(event.target.value)}
                  disabled={busy}
                >
                  <option value="">Не выбрано</option>
                  {data.organizations.map((option) => (
                    <option key={option.id} value={option.id}>{option.title}</option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1 text-xs font-medium text-muted">
                Способ доставки *
                <select
                  className="h-10 rounded-md border border-border bg-surface px-3 text-sm text-text"
                  value={delivery}
                  onChange={(event) => setDelivery(event.target.value)}
                  disabled={busy}
                >
                  <option value="">Выберите способ доставки</option>
                  {data.deliveryMethods.map((option) => (
                    <option key={option.id} value={option.id}>{option.title}</option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1 text-xs font-medium text-muted">
                Адрес доставки *
                <select
                  className="h-10 rounded-md border border-border bg-surface px-3 text-sm text-text"
                  value={address}
                  onChange={(event) => setAddress(event.target.value)}
                  disabled={busy}
                >
                  <option value="">Выберите адрес</option>
                  {data.addresses.map((option) => (
                    <option key={option.id} value={option.id}>{option.title}</option>
                  ))}
                </select>
              </label>

              {data.capabilities.partialDelivery ? (
                <label className="flex cursor-pointer items-center gap-2 text-sm text-text">
                  <input
                    type="checkbox"
                    checked={partial}
                    onChange={(event) => setPartial(event.target.checked)}
                    disabled={busy}
                    className="size-4 accent-accent-fill"
                  />
                  Доставка по частям
                </label>
              ) : null}

              <label className="flex flex-col gap-1 text-xs font-medium text-muted">
                Контактное лицо *
                <Input
                  name="contactName"
                  value={contactName}
                  onChange={(event) => setContactName(event.target.value)}
                  disabled={busy}
                  maxLength={200}
                />
              </label>

              <label className="flex flex-col gap-1 text-xs font-medium text-muted">
                Телефон контакта *
                <Input
                  name="contactPhone"
                  value={contactPhone}
                  onChange={(event) => setContactPhone(event.target.value)}
                  disabled={busy}
                  maxLength={32}
                  placeholder="+7…"
                />
              </label>

              <label className="flex cursor-pointer items-center gap-2 text-sm text-text">
                <input
                  type="checkbox"
                  checked={saveContact}
                  onChange={(event) => setSaveContact(event.target.checked)}
                  disabled={busy}
                  className="size-4 accent-accent-fill"
                />
                Сохранить контакт для моего аккаунта
              </label>

              <label className="flex flex-col gap-1 text-xs font-medium text-muted sm:col-span-2">
                Комментарий к заказу
                <Input
                  name="orderComment"
                  value={comment}
                  onChange={(event) => setComment(event.target.value)}
                  disabled={busy}
                  maxLength={500}
                />
              </label>
            </div>
          ) : null}

          <p className="text-xs text-muted">
            Проверка не создаёт заказ у поставщика. «Отправить» оформит закупку через API; контакты клиента
            поставщику не передаются.
          </p>
        </div>
      ) : null}
    </Modal>
  )
}
// ── ручная отправка закупки ─────────────────────────────────────────────────

export interface MarkSentDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  pending: boolean
  error: string | null
  onSubmit: (note: string) => void
}

export function MarkSentDialog({ open, onOpenChange, pending, error, onSubmit }: MarkSentDialogProps) {
  const [note, setNote] = useState('')

  useEffect(() => {
    if (open) setNote('')
  }, [open])

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Отметить отправку вручную"
      dismissible={!pending}
      description="Используйте, если API поставщика недоступен: закупка будет помечена как отправленная вручную."
      footer={
        <>
          <Dialog.Close asChild>
            <Button variant="ghost" disabled={pending}>
              Отмена
            </Button>
          </Dialog.Close>
          <Button onClick={() => onSubmit(note.trim())} loading={pending} loadingLabel="Сохраняем" disabled={note.trim().length < 3}>
            Отметить отправленной
          </Button>
        </>
      }
    >
      {error ? (
        <div className="mb-3">
          <DialogError>{error}</DialogError>
        </div>
      ) : null}
      <label className="flex flex-col gap-1 text-xs font-medium text-muted">
        Как отправлено <span className="text-danger">*</span>
        <Input
          name="markSentNote"
          value={note}
          onChange={(event) => setNote(event.target.value)}
          disabled={pending}
          placeholder="Например: отправлено на почту поставщику"
        />
      </label>
      <p className="mt-2 text-xs text-muted">
        Это действие не отправляет заказ поставщику — оно лишь фиксирует факт ручной отправки.
      </p>
    </Modal>
  )
}
