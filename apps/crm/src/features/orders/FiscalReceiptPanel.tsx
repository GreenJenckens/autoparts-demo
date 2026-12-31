import { Badge, Button, Input, Status } from '@autopartsdemo/ui'
import * as Dialog from '@radix-ui/react-dialog'
import { Link } from '@tanstack/react-router'
import { CircleAlert, FileCheck2, Loader2, ReceiptText, RefreshCw } from 'lucide-react'
import { useState } from 'react'

import { ApiError } from '../../lib/api'
import {
  KOMTET_PURPOSES,
  KOMTET_RECEIPT_PAYMENT_METHODS,
  KOMTET_VAT_RATES,
  describeFiscalError,
  fiscalIssuesFromMessage,
  isFiscalNotConfigured,
  isPreviewChanged,
  isReceiptUnknownNoRetry,
  type FiscalPreviewInput,
  type FiscalPreviewResponseDto,
  type FiscalReceiptDto,
  type FiscalReceiptStatus,
  type KomtetPurpose,
  type KomtetReceiptPaymentMethod,
  type KomtetVat,
} from '../../lib/fiscal-api'
import {
  DEFAULT_PREVIEW_FORM,
  KOMTET_PURPOSE_LABELS,
  KOMTET_RECEIPT_METHOD_LABELS,
  KOMTET_SNO_LABELS,
  KOMTET_VAT_LABELS,
  canCreateFiscalReceipt,
  canPreviewFiscalReceipt,
  canReadFiscalReceipts,
  canSendReceipt,
  canSyncReceipt,
  isReceiptUnknownNoRetry as isUnknownStatus,
  receiptStatusMeta,
  validateFiscalPreviewForm,
  type FiscalPreviewForm,
} from '../../lib/fiscal-model'
import { formatShortDateTime } from '../../lib/format'
import { createRequestId } from '../../lib/ids'
import { safeFormatRub } from '../../lib/money'
import type { OrderDetailDto } from '../../lib/orders-api'
import type { Role } from '../../lib/rbac'
import { FiscalReceiptsJournal, type FiscalReceiptsJournalFilters } from '../fiscal/FiscalReceiptsJournal'
import {
  useCreateFiscalReceiptMutation,
  useFiscalPreviewMutation,
  useFiscalReceiptsQuery,
  useSendFiscalReceiptMutation,
  useSyncFiscalReceiptMutation,
} from '../fiscal/queries'
import { Modal } from './OrderDialogs'
import { chipToneClass } from './OrderCardV2Model'

const selectClass =
  'h-11 w-full rounded-md border border-border-strong bg-surface px-3 text-sm text-text ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-bg'

const RECEIPT_PAGE_SIZE = 10

function vatLabel(vat: string): string {
  return (KOMTET_VAT_LABELS as Record<string, string>)[vat] ?? vat
}

interface PreviewSnapshot {
  response: FiscalPreviewResponseDto
  input: FiscalPreviewInput
}

export interface FiscalReceiptPanelProps {
  order: OrderDetailDto
  role: Role
}

/**
 * Блок «Фискальный чек» в карточке заказа (10B2b).
 * Полный цикл: предпросмотр → создание чека по previewHash → отправка → сверка,
 * плюс журнал чеков по заказу. unknown не повторяется автоматически; чек не
 * подтверждает оплату и не меняет её.
 * Журнал виден по finance:read (бухгалтер — только чтение); создание/отправка — orders:payment.
 */
export function FiscalReceiptPanel({ order, role }: FiscalReceiptPanelProps) {
  const previewMutation = useFiscalPreviewMutation()
  const createMutation = useCreateFiscalReceiptMutation()
  const sendMutation = useSendFiscalReceiptMutation()
  const syncMutation = useSyncFiscalReceiptMutation()

  const canCreate = canCreateFiscalReceipt(role)
  const canPreview = canPreviewFiscalReceipt(role)
  const canRead = canReadFiscalReceipts(role)

  const [open, setOpen] = useState(false)
  const [form, setForm] = useState<FiscalPreviewForm>(DEFAULT_PREVIEW_FORM)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [snapshot, setSnapshot] = useState<PreviewSnapshot | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [notConfiguredIssues, setNotConfiguredIssues] = useState<string[] | null>(null)
  const [previewStale, setPreviewStale] = useState(false)
  const [dialogError, setDialogError] = useState<string | null>(null)

  const [currentReceipt, setCurrentReceipt] = useState<FiscalReceiptDto | null>(null)
  const [busyReceiptId, setBusyReceiptId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const [journalFilters, setJournalFilters] = useState<FiscalReceiptsJournalFilters>({
    status: 'all',
    page: 0,
  })
  const receiptsQuery = useFiscalReceiptsQuery(
    {
      orderId: order.id,
      ...(journalFilters.status === 'all' ? {} : { status: journalFilters.status }),
      limit: RECEIPT_PAGE_SIZE,
      offset: journalFilters.page * RECEIPT_PAGE_SIZE,
    },
    canRead,
  )

  if (!canPreview && !canRead) {
    return null
  }

  function openDialog(): void {
    setForm({
      ...DEFAULT_PREVIEW_FORM,
      recipientEmail: order.clientEmail ?? '',
      recipientPhone: order.clientPhone ?? '',
    })
    setFieldErrors({})
    setSnapshot(null)
    setPreviewError(null)
    setNotConfiguredIssues(null)
    setPreviewStale(false)
    setDialogError(null)
    setOpen(true)
  }

  function update<K extends keyof FiscalPreviewForm>(key: K, value: FiscalPreviewForm[K]): void {
    setForm((current) => ({ ...current, [key]: value }))
    setFieldErrors((current) => {
      if (!(key in current)) return current
      const next = { ...current }
      delete next[key]
      return next
    })
  }

  function buildPreviewInput(): FiscalPreviewInput | null {
    const validation = validateFiscalPreviewForm(form)
    if (!validation.ok) {
      setFieldErrors(Object.fromEntries(Object.entries(validation.errors).map(([key, value]) => [key, value ?? ''])))
      return null
    }
    return {
      orderId: order.id,
      purpose: form.purpose,
      paymentMethod: form.paymentMethod,
      ...(validation.recipient ? { recipient: validation.recipient } : {}),
      ...(validation.vat ? { vat: validation.vat } : {}),
      print: form.print,
    }
  }

  function requestPreview(): void {
    const input = buildPreviewInput()
    if (!input) return
    setPreviewError(null)
    setDialogError(null)
    setNotConfiguredIssues(null)
    setPreviewStale(false)
    setSnapshot(null)
    previewMutation
      .mutateAsync(input)
      .then((response) => {
        setSnapshot({ response, input })
      })
      .catch((error: unknown) => {
        if (isFiscalNotConfigured(error) && error instanceof ApiError) {
          setNotConfiguredIssues(fiscalIssuesFromMessage(error.message))
        }
        setPreviewError(describeFiscalError(error))
      })
  }

  async function createFromPreview(): Promise<void> {
    if (!snapshot || !canCreate) return
    setDialogError(null)
    setPreviewStale(false)
    try {
      const receipt = await createMutation.mutateAsync({
        orderId: order.id,
        requestId: createRequestId(),
        previewHash: snapshot.response.previewHash,
        purpose: snapshot.input.purpose,
        paymentMethod: snapshot.input.paymentMethod,
        ...(snapshot.input.allocations ? { allocations: snapshot.input.allocations } : {}),
        ...(snapshot.input.recipient ? { recipient: snapshot.input.recipient } : {}),
        vat: snapshot.input.vat,
        print: snapshot.input.print,
      })
      setCurrentReceipt(receipt)
      setSnapshot(null)
      setOpen(false)
      setNotice(
        receipt.status === 'pending'
          ? `Чек создан (${safeFormatRub(receipt.amountKopecks)}, ожидает отправки). Отправьте его в КОМТЕТ — сам он не уходит.`
          : `Чек создан со статусом «${receiptStatusMeta(receipt.status).label}».`,
      )
    } catch (error) {
      if (isPreviewChanged(error)) {
        setPreviewStale(true)
      }
      setDialogError(describeFiscalError(error))
    }
  }

  function refreshReceipt(receipt: FiscalReceiptDto): void {
    setCurrentReceipt(receipt)
    setNotice(`Чек обновлён: «${receiptStatusMeta(receipt.status).label}».`)
  }

  function sendReceipt(receipt: FiscalReceiptDto): void {
    if (!canCreate || busyReceiptId !== null) return
    if (!canSendReceipt(receipt)) return
    setBusyReceiptId(receipt.id)
    setActionError(null)
    setNotice(null)
    sendMutation
      .mutateAsync(receipt.id)
      .then((updated) => {
        refreshReceipt(updated)
        if (isReceiptUnknownNoRetry(updated.status)) {
          setActionError('Исход отправки неизвестен. Автоповтор запрещён — сверьте чек по исходному документу в КОМТЕТ.')
        }
      })
      .catch((error: unknown) => setActionError(describeFiscalError(error)))
      .finally(() => setBusyReceiptId(null))
  }

  function syncReceipt(receipt: FiscalReceiptDto): void {
    if (!canCreate || busyReceiptId !== null) return
    setBusyReceiptId(receipt.id)
    setActionError(null)
    setNotice(null)
    syncMutation
      .mutateAsync(receipt.id)
      .then((updated) => refreshReceipt(updated))
      .catch((error: unknown) => setActionError(describeFiscalError(error)))
      .finally(() => setBusyReceiptId(null))
  }

  const currentMeta = currentReceipt ? receiptStatusMeta(currentReceipt.status) : null
  const currentUnknown = currentReceipt ? isUnknownStatus(currentReceipt.status) : false

  return (
    <section className="oc2-sheet oc2-fiscal" aria-labelledby="oc2-fiscal-title">
      <div className="oc2-sheet__head">
        <div className="oc2-sheet__heading">
          <h2 className="oc2-sheet__title oc2-sheet__title--ico" id="oc2-fiscal-title">
            <ReceiptText aria-hidden="true" />
            Фискальный чек
          </h2>
        </div>
        <div className="oc2-sheet__tools">
          <span className="oc2-chip oc2-chip--outline">КОМТЕТ</span>
          {canCreate ? (
            <span className="oc2-chip oc2-chip--neutral">отправка по кнопке</span>
          ) : (
            <span className="oc2-chip oc2-chip--neutral">только чтение</span>
          )}
        </div>
      </div>

      <p className="oc2-sheet__lead">
        Предпросмотр → создание по неизменяемому previewHash → отправка → сверка. Чек не подтверждает оплату и не меняет
        её; результат «неизвестен» не повторяется автоматически.
      </p>

      {notice ? (
        <p role="status" className="oc2-flash oc2-flash--ok">
          {notice}
        </p>
      ) : null}
      {actionError ? (
        <div className="oc2-notice oc2-notice--error" role="alert">
          <CircleAlert aria-hidden="true" />
          <div className="oc2-notice__body">
            <p className="oc2-notice__title">Действие с чеком не выполнено</p>
            <p className="oc2-notice__text">{actionError}</p>
          </div>
        </div>
      ) : null}

      <div className="oc2-btnrow">
        {canCreate ? (
          <button type="button" className="oc2-btn oc2-btn--primary oc2-btn--sm" onClick={openDialog}>
            <FileCheck2 aria-hidden="true" />
            Предпросмотр чека
          </button>
        ) : (
          <span className="oc2-hint">
            Создавать и отправлять чеки может роль с правом orders:payment; журнал доступен по finance:read.
          </span>
        )}
      </div>

      {currentReceipt && currentMeta ? (
        <div className="oc2-subcard">
          <div className="oc2-subcard__head">
            <div className="oc2-subcard__ident">
              <span className={`oc2-chip ${chipToneClass(currentMeta.tone)}`}>{currentMeta.label}</span>
              <span className="oc2-subcard__sum oc2-mono">{safeFormatRub(currentReceipt.amountKopecks)}</span>
              <span className="oc2-subcard__time">от {formatShortDateTime(currentReceipt.createdAt)}</span>
            </div>
            <div className="oc2-subcard__actions">
              {canCreate && canSendReceipt(currentReceipt) ? (
                <button
                  type="button"
                  className="oc2-btn oc2-btn--primary oc2-btn--sm"
                  onClick={() => sendReceipt(currentReceipt)}
                  disabled={busyReceiptId === currentReceipt.id}
                  aria-busy={busyReceiptId === currentReceipt.id || undefined}
                >
                  {busyReceiptId === currentReceipt.id ? <Loader2 aria-hidden="true" className="oc2-spin" /> : null}
                  Отправить чек
                  {busyReceiptId === currentReceipt.id ? <span className="oc2-sr-only">Отправляем</span> : null}
                </button>
              ) : null}
              {canCreate && canSyncReceipt(currentReceipt) ? (
                <button
                  type="button"
                  className="oc2-btn oc2-btn--secondary oc2-btn--sm"
                  onClick={() => syncReceipt(currentReceipt)}
                  disabled={busyReceiptId === currentReceipt.id}
                  aria-busy={busyReceiptId === currentReceipt.id || undefined}
                >
                  {busyReceiptId === currentReceipt.id ? (
                    <Loader2 aria-hidden="true" className="oc2-spin" />
                  ) : (
                    <RefreshCw aria-hidden="true" />
                  )}
                  Сверить
                  {busyReceiptId === currentReceipt.id ? <span className="oc2-sr-only">Сверяем</span> : null}
                </button>
              ) : null}
              {canCreate && (currentReceipt.status === 'failed' || currentReceipt.status === 'blocked_external') ? (
                <button type="button" className="oc2-btn oc2-btn--secondary oc2-btn--sm" onClick={openDialog}>
                  Предпросмотр заново
                </button>
              ) : null}
            </div>
          </div>
          <p className="oc2-subcard__desc">{currentMeta.description}</p>
          <p className="oc2-subcard__meta">
            {currentReceipt.taskId ? <span>taskId: {currentReceipt.taskId}</span> : <span>ещё не отправлен</span>}
            {currentReceipt.providerState ? <span>состояние КОМТЕТ: {currentReceipt.providerState}</span> : null}
            {currentReceipt.fiscalDocNo ? (
              <span className="oc2-mono oc2-subcard__fiscal">ФД № {currentReceipt.fiscalDocNo}</span>
            ) : null}
            {currentReceipt.lastSyncedAt ? <span>сверен {formatShortDateTime(currentReceipt.lastSyncedAt)}</span> : null}
          </p>
          {currentReceipt.errorMessage ? <p className="oc2-subcard__error">{currentReceipt.errorMessage}</p> : null}
          {currentUnknown ? (
            <p className="oc2-callout oc2-callout--warning">
              Результат отправки неизвестен: автоповтор запрещён. Сверьте по исходному чеку в кабинете КОМТЕТ.
            </p>
          ) : null}
        </div>
      ) : null}

      {canRead ? (
        <div className="oc2-journal">
          <FiscalReceiptsJournal
            receipts={receiptsQuery.data?.items ?? []}
            total={receiptsQuery.data?.total ?? 0}
            isPending={receiptsQuery.isPending}
            isFetching={receiptsQuery.isFetching}
            error={receiptsQuery.error}
            filters={journalFilters}
            canAct={canCreate}
            busyReceiptId={busyReceiptId}
            actionError={null}
            notice={null}
            limit={RECEIPT_PAGE_SIZE}
            title={`Чеки по заказу №${order.number ?? order.id.slice(0, 8)}`}
            onFiltersChange={setJournalFilters}
            onSend={(receipt) => {
              setCurrentReceipt(receipt)
              sendReceipt(receipt)
            }}
            onSync={(receipt) => {
              setCurrentReceipt(receipt)
              syncReceipt(receipt)
            }}
            onRetry={() => void receiptsQuery.refetch()}
          />
        </div>
      ) : null}

      <Modal
        open={open}
        onOpenChange={setOpen}
        title="Предпросмотр чека КОМТЕТ"
        description="Предпросмотр строит снимок по заказу и подтверждённым оплатам. Создание чека ничего не отправляет; отправка — отдельным действием."
        footer={
          <>
            <Dialog.Close asChild>
              <Button variant="ghost">Закрыть</Button>
            </Dialog.Close>
            <Button
              onClick={requestPreview}
              loading={previewMutation.isPending}
              loadingLabel="Формируем предпросмотр"
              variant={snapshot ? 'secondary' : 'primary'}
            >
              {snapshot ? 'Обновить предпросмотр' : 'Сформировать предпросмотр'}
            </Button>
          </>
        }
      >
        {previewError ? (
          <div className="mb-3 flex flex-col gap-2">
            <Status kind="error" compact title="Предпросмотр не сформирован" description={previewError} />
            {notConfiguredIssues ? (
              <div className="rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-xs text-warning">
                <p className="font-medium">Что нужно настроить:</p>
                <ul className="mt-1 list-disc pl-5">
                  {notConfiguredIssues.map((issue) => (
                    <li key={issue}>{issue}</li>
                  ))}
                </ul>
                <p className="mt-2">
                  Настройки КОМТЕТ доступны владельцу:{' '}
                  <Link to="/settings" search={{ tab: 'integrations' }} className="underline">
                    Настройки → Интеграции
                  </Link>
                  .
                </p>
              </div>
            ) : null}
          </div>
        ) : null}

        {dialogError ? (
          <div className="mb-3 flex flex-col gap-2">
            <Status kind="error" compact title="Чек не создан" description={dialogError} />
            {previewStale ? (
              <p className="rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-xs text-warning">
                Данные чека изменились после предпросмотра. Нажмите «Обновить предпросмотр» и создайте чек заново.
              </p>
            ) : null}
          </div>
        ) : null}

        <div className="flex flex-col gap-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-xs font-medium text-muted">
              Назначение чека
              <select
                className={selectClass}
                value={form.purpose}
                onChange={(event) => update('purpose', event.target.value as KomtetPurpose)}
                disabled={previewMutation.isPending || createMutation.isPending}
                aria-label="Назначение чека"
              >
                {KOMTET_PURPOSES.map((value) => (
                  <option key={value} value={value}>
                    {KOMTET_PURPOSE_LABELS[value]}
                  </option>
                ))}
              </select>
              {fieldErrors['purpose'] ? (
                <span role="alert" className="text-xs font-medium text-danger">
                  {fieldErrors['purpose']}
                </span>
              ) : null}
            </label>

            <label className="flex flex-col gap-1 text-xs font-medium text-muted">
              Способ расчёта
              <select
                className={selectClass}
                value={form.paymentMethod}
                onChange={(event) => update('paymentMethod', event.target.value as KomtetReceiptPaymentMethod)}
                disabled={previewMutation.isPending || createMutation.isPending}
                aria-label="Способ расчёта"
              >
                {KOMTET_RECEIPT_PAYMENT_METHODS.map((value) => (
                  <option key={value} value={value} disabled={value !== 'full_payment'}>
                    {KOMTET_RECEIPT_METHOD_LABELS[value]}
                    {value !== 'full_payment' ? ' — требует распределения (позже)' : ''}
                  </option>
                ))}
              </select>
              {fieldErrors['paymentMethod'] ? (
                <span role="alert" className="text-xs font-medium text-danger">
                  {fieldErrors['paymentMethod']}
                </span>
              ) : null}
            </label>

            <label className="flex flex-col gap-1 text-xs font-medium text-muted">
              НДС
              <select
                className={selectClass}
                value={form.vat}
                onChange={(event) => update('vat', event.target.value)}
                disabled={previewMutation.isPending || createMutation.isPending}
                aria-label="НДС предпросмотра"
              >
                <option value="">Из настроек КОМТЕТ</option>
                {KOMTET_VAT_RATES.map((value) => (
                  <option key={value} value={value}>
                    {vatLabel(value)} (тег {value})
                  </option>
                ))}
              </select>
              {fieldErrors['vat'] ? (
                <span role="alert" className="text-xs font-medium text-danger">
                  {fieldErrors['vat']}
                </span>
              ) : null}
            </label>

            <label className="flex items-center gap-2 rounded-md border border-border bg-surface px-3 py-2.5 text-sm text-text">
              <input
                type="checkbox"
                className="size-4 accent-accent"
                checked={form.print}
                onChange={(event) => update('print', event.target.checked)}
                disabled={previewMutation.isPending || createMutation.isPending}
                aria-label="Печать чека"
              />
              Печать после отправки
            </label>

            <label className="flex flex-col gap-1 text-xs font-medium text-muted">
              Email получателя
              <Input
                name="recipientEmail"
                type="email"
                value={form.recipientEmail}
                onChange={(event) => update('recipientEmail', event.target.value)}
                placeholder="Необязательно"
                disabled={previewMutation.isPending || createMutation.isPending}
                invalid={Boolean(fieldErrors['recipientEmail'])}
                aria-label="Email получателя чека"
              />
              {fieldErrors['recipientEmail'] ? (
                <span role="alert" className="text-xs font-medium text-danger">
                  {fieldErrors['recipientEmail']}
                </span>
              ) : null}
            </label>

            <label className="flex flex-col gap-1 text-xs font-medium text-muted">
              Телефон получателя
              <Input
                name="recipientPhone"
                value={form.recipientPhone}
                onChange={(event) => update('recipientPhone', event.target.value)}
                placeholder="Необязательно"
                disabled={previewMutation.isPending || createMutation.isPending}
                invalid={Boolean(fieldErrors['recipientPhone'])}
                aria-label="Телефон получателя чека"
              />
              {fieldErrors['recipientPhone'] ? (
                <span role="alert" className="text-xs font-medium text-danger">
                  {fieldErrors['recipientPhone']}
                </span>
              ) : null}
            </label>
          </div>

          {snapshot ? (
            <div className="flex flex-col gap-2 rounded-md border border-border bg-surface p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-semibold text-text">Предпросмотр чека</p>
                <Badge tone={snapshot.response.canSend ? 'success' : 'warning'} dot>
                  {snapshot.response.canSend ? 'можно создать и отправить' : 'есть блокирующие проблемы'}
                </Badge>
              </div>

              {snapshot.response.issues.length > 0 ? (
                <div className="rounded-md border border-warning/30 bg-warning-soft px-2.5 py-2 text-xs text-warning">
                  <p className="font-medium">Проблемы (canSend: false):</p>
                  <ul className="mt-1 list-disc pl-5">
                    {snapshot.response.issues.map((issue) => (
                      <li key={issue}>{issue}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {snapshot.response.warnings.length > 0 ? (
                <div className="rounded-md border border-info/25 bg-info-soft/40 px-2.5 py-2 text-xs text-muted">
                  <p className="font-medium">Предупреждения (не блокируют):</p>
                  <ul className="mt-1 list-disc pl-5">
                    {snapshot.response.warnings.map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                </div>
              ) : null}

              <ul className="flex flex-col gap-1.5" aria-label="Строки чека">
                {snapshot.response.preview.lines.map((line) => (
                  <li key={line.orderLineId} className="rounded border border-border px-2 py-1.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-text">
                        {line.brand} {line.article} · {line.name}
                      </span>
                      <span className="tabular-nums text-text">{safeFormatRub(line.totalKopecks)}</span>
                    </div>
                    <p className="mt-0.5 text-muted">
                      {line.qty} × {safeFormatRub(line.priceKopecks)} · {vatLabel(line.vat)} ·{' '}
                      {KOMTET_RECEIPT_METHOD_LABELS[line.paymentMethod] ?? line.paymentMethod}
                    </p>
                  </li>
                ))}
              </ul>

              <div className="flex flex-col gap-0.5 border-t border-border pt-2 text-sm">
                <div className="flex items-center justify-between">
                  <span className="text-muted">Итого чека</span>
                  <span className="font-semibold tabular-nums text-text">
                    {safeFormatRub(snapshot.response.preview.totalKopecks)}
                  </span>
                </div>
                <p className="text-xs text-muted">
                  СНО:{' '}
                  {snapshot.response.preview.company.sno === null
                    ? 'не задано'
                    : KOMTET_SNO_LABELS[snapshot.response.preview.company.sno]}{' '}
                  · ИНН: {snapshot.response.preview.company.inn || '—'} · адрес расчётов:{' '}
                  {snapshot.response.preview.company.paymentAddress || '—'}
                </p>
                <p className="truncate font-mono text-[10px] text-muted" title={snapshot.response.previewHash}>
                  previewHash: {snapshot.response.previewHash.slice(0, 24)}…
                </p>
              </div>

              <div className="flex flex-wrap gap-2">
                <Button
                  onClick={() => void createFromPreview()}
                  loading={createMutation.isPending}
                  loadingLabel="Создаём чек"
                  disabled={!snapshot.response.canSend || previewStale}
                  title={
                    !snapshot.response.canSend
                      ? 'Сначала устраните блокирующие проблемы в предпросмотре'
                      : previewStale
                        ? 'Обновите предпросмотр'
                        : 'Создать чек по этому previewHash (отправка — отдельным действием)'
                  }
                >
                  Создать чек
                </Button>
                <span className="self-center text-xs text-muted">
                  Создание не отправляет чек: отправка — отдельной кнопкой в карточке/журнале.
                </span>
              </div>
            </div>
          ) : null}
        </div>
      </Modal>
    </section>
  )
}
