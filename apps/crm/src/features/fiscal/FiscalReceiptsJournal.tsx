import { Badge, Button, Input, Status } from '@autopartsdemo/ui'
import { ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react'
import { useState } from 'react'

import { describeFiscalError, type FiscalReceiptDto, type FiscalReceiptStatus } from '../../lib/fiscal-api'
import {
  FISCAL_RECEIPT_STATUS_META,
  canSendReceipt,
  canSyncReceipt,
  isReceiptUnknownNoRetry,
  receiptStatusMeta,
  receiptsTotalPages,
} from '../../lib/fiscal-model'
import { formatShortDateTime } from '../../lib/format'
import { safeFormatRub } from '../../lib/money'

const selectClass =
  'h-10 rounded-md border border-border-strong bg-surface px-2.5 text-xs text-text ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-bg'

export interface FiscalReceiptsJournalFilters {
  status: FiscalReceiptStatus | 'all'
  page: number
  orderId?: string
}

export interface FiscalReceiptsJournalProps {
  receipts: readonly FiscalReceiptDto[]
  total: number
  isPending: boolean
  isFetching: boolean
  error: unknown
  filters: FiscalReceiptsJournalFilters
  canAct: boolean
  busyReceiptId: string | null
  actionError?: string | null
  notice?: string | null
  limit?: number
  showOrderFilter?: boolean
  title?: string
  onFiltersChange: (filters: FiscalReceiptsJournalFilters) => void
  onSend: (receipt: FiscalReceiptDto) => void
  onSync: (receipt: FiscalReceiptDto) => void
  onRetry: () => void
}

/**
 * Журнал фискальных чеков КОМТЕТ (10B2b): статусы, суммы, действия.
 * unknown нельзя отправить повторно — только сверка; никакого фейкового успеха.
 */
export function FiscalReceiptsJournal({
  receipts,
  total,
  isPending,
  isFetching,
  error,
  filters,
  canAct,
  busyReceiptId,
  actionError,
  notice,
  limit = 10,
  showOrderFilter = false,
  title = 'Журнал фискальных чеков',
  onFiltersChange,
  onSend,
  onSync,
  onRetry,
}: FiscalReceiptsJournalProps) {
  const [orderDraft, setOrderDraft] = useState(filters.orderId ?? '')
  const pages = receiptsTotalPages(total, limit)
  const page = filters.page + 1

  return (
    <div className="rounded-md border border-border bg-surface p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold text-text">{title}</p>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone="neutral" dot>
            {total} чеков
          </Badge>
          <Button
            variant="ghost"
            size="sm"
            className="size-8 p-0"
            onClick={onRetry}
            loading={isFetching}
            loadingLabel="Обновляем"
            aria-label="Обновить журнал чеков"
          >
            <RefreshCw aria-hidden="true" className="size-3.5" />
          </Button>
        </div>
      </div>

      <div className="mt-2 flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-[11px] font-medium text-muted">
          Статус
          <select
            className={selectClass}
            value={filters.status}
            onChange={(event) =>
              onFiltersChange({
                ...filters,
                page: 0,
                status: event.target.value as FiscalReceiptsJournalFilters['status'],
              })
            }
            aria-label="Фильтр по статусу чека"
          >
            <option value="all">Все статусы</option>
            {Object.entries(FISCAL_RECEIPT_STATUS_META).map(([status, meta]) => (
              <option key={status} value={status}>
                {meta.label}
              </option>
            ))}
          </select>
        </label>

        {showOrderFilter ? (
          <div className="flex flex-1 flex-wrap items-end gap-2">
            <label className="flex min-w-[220px] flex-1 flex-col gap-1 text-[11px] font-medium text-muted">
              ID заказа
              <Input
                name="receiptOrderFilter"
                value={orderDraft}
                onChange={(event) => setOrderDraft(event.target.value)}
                placeholder="UUID заказа (необязательно)"
                className="h-10 text-xs"
                aria-label="Фильтр чеков по ID заказа"
              />
            </label>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => onFiltersChange({ ...filters, page: 0, orderId: orderDraft.trim() || undefined })}
            >
              Применить
            </Button>
            {filters.orderId ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setOrderDraft('')
                  onFiltersChange({ ...filters, page: 0, orderId: undefined })
                }}
              >
                Сбросить заказ
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      {actionError ? (
        <div className="mt-2">
          <Status kind="error" compact title="Действие с чеком не выполнено" description={actionError} />
        </div>
      ) : null}
      {notice ? (
        <p role="status" className="mt-2 rounded-md border border-success/25 bg-success-soft px-2.5 py-2 text-xs text-success">
          {notice}
        </p>
      ) : null}

      <div className="mt-2">
        {isPending ? (
          <p className="text-sm text-muted">Загружаем чеки…</p>
        ) : error ? (
          <Status
            kind="error"
            compact
            title="Журнал чеков не загружен"
            description={describeFiscalError(error)}
            actions={
              <Button variant="secondary" size="sm" onClick={onRetry}>
                Повторить
              </Button>
            }
          />
        ) : receipts.length === 0 ? (
          <Status
            kind="empty"
            compact
            title="Чеков нет"
            description={
              filters.status === 'all' && !filters.orderId
                ? 'Фискальные чеки ещё не создавались. Создайте чек из предпросмотра.'
                : 'По выбранному фильтру чеков нет. Измените фильтр.'
            }
          />
        ) : (
          <ul className="flex flex-col gap-1.5" aria-label="Фискальные чеки">
            {receipts.map((receipt) => {
              const meta = receiptStatusMeta(receipt.status)
              const amount = receipt.amountKopecks
              const busy = busyReceiptId === receipt.id
              const unknownNoRetry = isReceiptUnknownNoRetry(receipt.status)
              const created = formatShortDateTime(receipt.createdAt)
              return (
                <li key={receipt.id} className="rounded border border-border bg-surface px-2.5 py-2">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge tone={meta.tone} dot>
                          {meta.label}
                        </Badge>
                        <span className="text-sm font-medium tabular-nums text-text">{safeFormatRub(amount)}</span>
                        <span className="text-[11px] text-muted">{created}</span>
                        {receipt.fiscalDocNo ? (
                          <span className="font-mono text-[11px] text-muted">ФД № {receipt.fiscalDocNo}</span>
                        ) : null}
                      </div>
                      <p className="mt-1 text-[11px] leading-snug text-muted">
                        {receipt.taskId ? `taskId: ${receipt.taskId}` : 'taskId ещё нет'}
                        {receipt.providerState ? ` · состояние КОМТЕТ: ${receipt.providerState}` : ''}
                        {receipt.lastSyncedAt ? ` · сверен ${formatShortDateTime(receipt.lastSyncedAt)}` : ''}
                      </p>
                      {receipt.errorMessage ? (
                        <p className="mt-1 text-[11px] leading-snug text-danger">{receipt.errorMessage}</p>
                      ) : null}
                      {unknownNoRetry ? (
                        <p className="mt-1 text-[11px] leading-snug text-warning">
                          Результат отправки неизвестен: автоповтор запрещён, сверьте по исходному чеку.
                        </p>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 flex-wrap gap-1.5">
                      {canAct && canSendReceipt(receipt) ? (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => onSend(receipt)}
                          loading={busy}
                          loadingLabel="Отправляем"
                        >
                          Отправить
                        </Button>
                      ) : null}
                      {canAct && canSyncReceipt(receipt) ? (
                        <Button size="sm" variant="ghost" onClick={() => onSync(receipt)} loading={busy} loadingLabel="Сверяем">
                          Сверить
                        </Button>
                      ) : null}
                      {!canAct ? (
                        <span className="text-[11px] text-muted">только чтение (нет orders:payment)</span>
                      ) : null}
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] text-muted">
          {total === 0 ? 'нет записей' : `стр. ${page} из ${Math.max(1, pages)} · всего ${total}`}
        </span>
        <div className="flex gap-1.5">
          <Button
            variant="ghost"
            size="sm"
            disabled={filters.page === 0 || isFetching}
            onClick={() => onFiltersChange({ ...filters, page: Math.max(0, filters.page - 1) })}
          >
            <ChevronLeft aria-hidden="true" />
            Назад
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={page >= pages || isFetching}
            onClick={() => onFiltersChange({ ...filters, page: filters.page + 1 })}
          >
            Вперёд
            <ChevronRight aria-hidden="true" />
          </Button>
        </div>
      </div>
    </div>
  )
}
