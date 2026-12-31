import { Badge, Button, Input, Status } from '@autopartsdemo/ui'
import * as Dialog from '@radix-ui/react-dialog'
import { Link } from '@tanstack/react-router'
import { CircleAlert, CreditCard, Loader2, RefreshCw, Smartphone, Terminal } from 'lucide-react'
import { useState } from 'react'

import { ApiError } from '../../lib/api'
import { createRequestId } from '../../lib/ids'
import { formatMoneyInput, parseMoneyInput } from '../../lib/money-input'
import { safeFormatRub } from '../../lib/money'
import type { OrderDetailDto } from '../../lib/orders-api'
import type { Role } from '../../lib/rbac'
import {
  describeTerminalError,
  type TerminalCommandDto,
  type TerminalCommandPreviewResult,
} from '../../lib/terminal-api'
import {
  agentStateLabel,
  canCancelCommand,
  canPayViaTerminal,
  commandKindLabel,
  commandStatusMeta,
  commandsNeedPolling,
  terminalKindAvailability,
  terminalReadyState,
  type TerminalOrderMethod,
} from '../../lib/terminal-model'
import { formatShortDateTime } from '../../lib/format'
import {
  useCancelTerminalCommandMutation,
  useCreateTerminalCommandMutation,
  usePreviewTerminalCommandMutation,
  useTerminalCommandsQuery,
} from '../terminal/queries'
import { Modal } from './OrderDialogs'
import { chipToneClass } from './OrderCardV2Model'

export interface TerminalPaymentBlockProps {
  order: OrderDetailDto
  role: Role
}

/**
 * Оплата через терминал из карточки заказа (10C-UI).
 * Реальный банк не эмулируется: preview показывает terminalReady/blockedReason,
 * команда создаётся только при готовом терминале, статусы — из API с поллингом.
 * Card/SBP доступны только если активный проверенный контракт агента разрешает
 * purchase_card/purchase_sbp; при неизвестных возможностях СБП disabled с причиной.
 * Логика запросов и правила доступности не менялись — обновлена презентация (v2).
 */
export function TerminalPaymentBlock({ order, role }: TerminalPaymentBlockProps) {
  const canPay = canPayViaTerminal(role)
  const commandsQuery = useTerminalCommandsQuery({ orderId: order.id, limit: 5 }, canPay)
  const previewMutation = usePreviewTerminalCommandMutation()
  const createMutation = useCreateTerminalCommandMutation()
  const cancelMutation = useCancelTerminalCommandMutation()

  const [dialogOpen, setDialogOpen] = useState(false)
  const [selectedKind, setSelectedKind] = useState<TerminalOrderMethod>('purchase_card')
  const [amountInput, setAmountInput] = useState('')
  const [amountError, setAmountError] = useState<string | null>(null)
  const [preview, setPreview] = useState<TerminalCommandPreviewResult | null>(null)
  const [dialogError, setDialogError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [cancellingId, setCancellingId] = useState<string | null>(null)

  if (!canPay) {
    return null
  }

  const commands = commandsQuery.data?.items ?? []
  const unknown = commands.some((command) => command.status === 'unknown')
  const polling = commandsNeedPolling(commands)
  const previewReady = terminalReadyState(preview ?? undefined)
  // T1: возможности проверенного контракта приходят вместе с плоским ответом команд.
  const capabilities = commandsQuery.data?.capabilities
  const cardAvailability = terminalKindAvailability(capabilities, 'purchase_card')
  const sbpAvailability = terminalKindAvailability(capabilities, 'purchase_sbp')

  function openDialog(kind: TerminalOrderMethod): void {
    setSelectedKind(kind)
    setAmountInput(formatMoneyInput(order.totalRetailKopecks))
    setAmountError(null)
    setPreview(null)
    setDialogError(null)
    setDialogOpen(true)
  }

  function requestPreview(): void {
    const amount = parseMoneyInput(amountInput)
    if (amount === undefined || amount === null || amount <= 0) {
      setAmountError('Сумма — положительное число в рублях')
      return
    }
    if (amount > order.totalRetailKopecks) {
      setAmountError('Сумма не может превышать сумму заказа')
      return
    }
    setAmountError(null)
    setDialogError(null)
    setPreview(null)
    previewMutation
      .mutateAsync({ orderId: order.id, kind: selectedKind, amountKopecks: amount })
      .then((result) => setPreview(result))
      .catch((error: unknown) => setDialogError(describeTerminalError(error)))
  }

  async function createCommand(): Promise<void> {
    if (!preview || !preview.terminalReady) return
    const amount = parseMoneyInput(amountInput)
    if (amount === undefined || amount === null) return
    setDialogError(null)
    try {
      const command = await createMutation.mutateAsync({
        requestId: createRequestId(),
        previewHash: preview.previewHash,
        orderId: order.id,
        kind: selectedKind,
        amountKopecks: amount,
      })
      setDialogOpen(false)
      setPreview(null)
      setNotice(
        command.status === 'pending'
          ? `Команда создана (${safeFormatRub(command.amountKopecks)}, ожидает агента). Оплата ещё НЕ подтверждена — статус обновляется автоматически.`
          : `Команда создана со статусом «${commandStatusMeta(command.status).label}».`,
      )
    } catch (error) {
      if (error instanceof ApiError && error.code === 'PREVIEW_CHANGED') {
        setPreview(null)
      }
      setDialogError(describeTerminalError(error))
    }
  }

  function cancelCommand(command: TerminalCommandDto): void {
    if (cancellingId !== null) return
    setCancellingId(command.id)
    setActionError(null)
    setNotice(null)
    cancelMutation
      .mutateAsync(command.id)
      .then(() => setNotice('Команда отменена до выдачи агенту.'))
      .catch((error: unknown) => setActionError(describeTerminalError(error)))
      .finally(() => setCancellingId(null))
  }

  return (
    <section className="oc2-sheet oc2-terminal" aria-labelledby="oc2-terminal-title">
      <div className="oc2-sheet__head">
        <div className="oc2-sheet__heading">
          <h2 className="oc2-sheet__title oc2-sheet__title--ico" id="oc2-terminal-title">
            <Terminal aria-hidden="true" />
            Оплата через терминал
          </h2>
        </div>
        <div className="oc2-sheet__tools">
          <span className="oc2-chip oc2-chip--outline">Альфа-Банк</span>
          {polling ? <span className="oc2-chip oc2-chip--warning">обновляется</span> : null}
          {unknown ? <span className="oc2-chip oc2-chip--warning">unknown-блокировка</span> : null}
        </div>
      </div>

      <p className="oc2-sheet__lead">
        Оплата картой/СБП через C#-агент на рабочем месте. Статусы «ожидает агента / получена / выполняется» не означают
        оплату: успех — только подтверждённый банком результат. Способ доступен только если проверенный контракт агента
        разрешает соответствующую операцию; при неизвестном контракте СБП недоступен с честной причиной.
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
            <p className="oc2-notice__title">Действие с терминалом не выполнено</p>
            <p className="oc2-notice__text">{actionError}</p>
          </div>
        </div>
      ) : null}
      {unknown ? (
        <div className="oc2-callout oc2-callout--warning" role="status">
          Есть команда с неизвестным исходом: новые терминальные оплаты заблокированы. Сверка и ручное решение —{' '}
          <Link to="/finance" className="oc2-link">
            Финансы → Терминал
          </Link>{' '}
          (только владелец).
        </div>
      ) : null}

      <div className="oc2-btnrow">
        <button
          type="button"
          className="oc2-btn oc2-btn--primary oc2-btn--sm"
          onClick={() => openDialog('purchase_card')}
          disabled={unknown || !cardAvailability.available}
          title={!cardAvailability.available ? cardAvailability.reason ?? undefined : undefined}
        >
          <CreditCard aria-hidden="true" />
          Оплата картой
        </button>
        <button
          type="button"
          className="oc2-btn oc2-btn--secondary oc2-btn--sm"
          onClick={() => openDialog('purchase_sbp')}
          disabled={unknown || !sbpAvailability.available}
          title={!sbpAvailability.available ? sbpAvailability.reason ?? undefined : undefined}
          aria-label="Оплата СБП"
        >
          <Smartphone aria-hidden="true" />
          Оплата СБП
        </button>
        <button
          type="button"
          className="oc2-btn oc2-btn--ghost oc2-btn--sm"
          onClick={() => void commandsQuery.refetch()}
          disabled={commandsQuery.isFetching}
          aria-busy={commandsQuery.isFetching || undefined}
        >
          {commandsQuery.isFetching ? (
            <Loader2 aria-hidden="true" className="oc2-spin" />
          ) : (
            <RefreshCw aria-hidden="true" />
          )}
          Обновить статусы
          {commandsQuery.isFetching ? <span className="oc2-sr-only">Обновляем</span> : null}
        </button>
      </div>

      {!sbpAvailability.available ? (
        <p className="oc2-hint oc2-hint--box">
          СБП недоступен: {sbpAvailability.reason ?? 'возможности контракта не подтверждены'}.
        </p>
      ) : null}

      <div className="oc2-subsection">
        <h3 className="oc2-subtitle">Команды по заказу</h3>
        {commandsQuery.isPending ? (
          <p className="oc2-loadingline" role="status">
            Загружаем команды…
          </p>
        ) : commandsQuery.error ? (
          <div className="oc2-notice oc2-notice--error" role="alert">
            <CircleAlert aria-hidden="true" />
            <div className="oc2-notice__body">
              <p className="oc2-notice__title">Команды не загружены</p>
              <p className="oc2-notice__text">{describeTerminalError(commandsQuery.error)}</p>
            </div>
          </div>
        ) : commands.length === 0 ? (
          <p className="oc2-emptyline">Терминальных команд по заказу ещё нет.</p>
        ) : (
          <ul className="oc2-cmdlist" aria-label="Терминальные команды заказа">
            {commands.map((command) => {
              const meta = commandStatusMeta(command.status)
              const cancelable = canCancelCommand(command)
              const cancelling = cancellingId === command.id
              return (
                <li key={command.id} className="oc2-cmdrow">
                  <div className="oc2-cmdrow__main">
                    <div className="oc2-cmdrow__head">
                      <span className="oc2-cmdrow__kind">{commandKindLabel(command.kind)}</span>
                      <span className="oc2-cmdrow__sum oc2-mono">{safeFormatRub(command.amountKopecks)}</span>
                      <span className={`oc2-chip ${chipToneClass(meta.tone)}`}>{meta.label}</span>
                      <span className="oc2-cmdrow__time">{formatShortDateTime(command.createdAt)}</span>
                    </div>
                    <p className="oc2-cmdrow__meta">
                      {command.agentState ? <span>агент: {agentStateLabel(command.agentState)}</span> : null}
                      {command.providerRef ? <span className="oc2-mono">ref: {command.providerRef}</span> : null}
                      {command.errorMessage ? <span className="oc2-cmdrow__error">{command.errorMessage}</span> : null}
                    </p>
                  </div>
                  {cancelable ? (
                    <button
                      type="button"
                      className="oc2-btn oc2-btn--ghost oc2-btn--sm"
                      onClick={() => cancelCommand(command)}
                      disabled={cancelling}
                      aria-busy={cancelling || undefined}
                    >
                      {cancelling ? (
                        <Loader2 aria-hidden="true" className="oc2-spin" />
                      ) : null}
                      Отменить
                      {cancelling ? <span className="oc2-sr-only">Отменяем</span> : null}
                    </button>
                  ) : null}
                </li>
              )
            })}
          </ul>
        )}
      </div>

      <Modal
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        title={selectedKind === 'purchase_sbp' ? 'Оплата СБП через терминал' : 'Оплата картой через терминал'}
        description="Предпросмотр проверяет готовность агента/терминала и выбранный способ. Создание команды ничего не подтверждает само по себе: результат придёт от банка через агента."
        footer={
          <>
            <Dialog.Close asChild>
              <Button variant="ghost">Закрыть</Button>
            </Dialog.Close>
            <Button
              onClick={() => void createCommand()}
              loading={createMutation.isPending}
              loadingLabel="Создаём команду"
              disabled={!preview || !preview.terminalReady || previewMutation.isPending}
              title={
                preview && !preview.terminalReady
                  ? preview.blockedReason ?? 'Терминал не готов'
                  : 'Создать команду терминала'
              }
            >
              Создать команду
            </Button>
          </>
        }
      >
        {dialogError ? (
          <div className="mb-3">
            <Status kind="error" compact title="Команда не создана" description={dialogError} />
          </div>
        ) : null}

        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            Сумма, ₽ <span className="text-danger">*</span>
            <Input
              name="terminalAmount"
              inputMode="decimal"
              value={amountInput}
              onChange={(event) => setAmountInput(event.target.value)}
              disabled={previewMutation.isPending || createMutation.isPending}
              invalid={Boolean(amountError)}
              aria-label="Сумма оплаты терминалом"
            />
            {amountError ? <span role="alert" className="text-xs text-danger">{amountError}</span> : null}
          </label>

          <Button variant="secondary" onClick={requestPreview} loading={previewMutation.isPending} loadingLabel="Проверяем терминал">
            Предпросмотр команды
          </Button>

          {preview ? (
            <div className="flex flex-col gap-1.5 rounded-md border border-border bg-surface-2/40 px-3 py-2 text-xs">
              <p className="flex flex-wrap items-center gap-2">
                <Badge tone={previewReady.tone} dot>
                  {previewReady.label}
                </Badge>
                <span className="text-muted">
                  {commandKindLabel(selectedKind)} · {safeFormatRub(preview.preview.amountKopecks)} · заказ №{preview.preview.orderNumber}
                </span>
              </p>
              {!previewReady.ready ? (
                <p className="text-warning">Причина: {previewReady.reason ?? 'не указана'}</p>
              ) : (
                <p className="text-muted">Терминал готов по данным агента. Создание команды отправит её агенту, но не подтвердит оплату.</p>
              )}
              <p className="truncate font-mono text-[10px] text-muted" title={preview.previewHash}>
                previewHash: {preview.previewHash.slice(0, 24)}…
              </p>
              <p className="text-[11px] text-muted">contractId: {preview.preview.contractId || '—'}</p>
            </div>
          ) : null}
        </div>
      </Modal>
    </section>
  )
}
