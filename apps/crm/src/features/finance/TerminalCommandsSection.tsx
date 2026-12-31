import { Badge, Button, Input, Status } from '@autopartsdemo/ui'
import * as Dialog from '@radix-ui/react-dialog'
import { AlertTriangle, ChevronLeft, ChevronRight, RefreshCw, ShieldAlert } from 'lucide-react'
import { useState } from 'react'

import {
  describeTerminalError,
  type ManualResolutionInput,
  type TerminalCommandDto,
  type TerminalCommandStatus,
  type TerminalManualDecision,
  type TerminalManualEvidence,
} from '../../lib/terminal-api'
import {
  AGENT_STATE_LABELS,
  TERMINAL_MANUAL_DECISION_LABELS,
  TERMINAL_MANUAL_EVIDENCE_LABELS,
  TERMINAL_STATUS_META,
  agentStateLabel,
  buildManualResolutionEvidence,
  canCancelCommand,
  canResolveManually,
  commandKindLabel,
  commandStatusMeta,
  commandsNeedPolling,
  commandsTotalPages,
  EMPTY_MANUAL_RESOLUTION,
  validateManualResolutionForm,
  type ManualResolutionForm,
} from '../../lib/terminal-model'
import { formatShortDateTime } from '../../lib/format'
import { safeFormatRub } from '../../lib/money'
import { FinanceV2Modal as Modal } from './FinanceV2Dialog'

const selectClass =
  'h-10 rounded-md border border-border-strong bg-surface px-2.5 text-xs text-text ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-bg'

export interface TerminalCommandsFilters {
  status: TerminalCommandStatus | 'all'
  page: number
}

export interface TerminalCommandsSectionProps {
  commands: readonly TerminalCommandDto[]
  total: number
  isPending: boolean
  isFetching: boolean
  error: unknown
  filters: TerminalCommandsFilters
  limit?: number
  canAct: boolean
  canResolve: boolean
  busyCommandId: string | null
  title?: string
  onFiltersChange: (filters: TerminalCommandsFilters) => void
  onCancel: (command: TerminalCommandDto) => Promise<void>
  onManualResolve: (command: TerminalCommandDto, resolution: ManualResolutionInput) => Promise<void>
  onRetry: () => void
  showFilter?: boolean
}

function ManualResolutionDialog({
  command,
  open,
  onOpenChange,
  onSubmit,
  pending,
}: {
  command: TerminalCommandDto | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onSubmit: (command: TerminalCommandDto, form: ManualResolutionForm) => Promise<void>
  pending: boolean
}) {
  const [form, setForm] = useState<ManualResolutionForm>(EMPTY_MANUAL_RESOLUTION)
  const [errors, setErrors] = useState<Partial<Record<keyof ManualResolutionForm, string>>>({})
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  function update<K extends keyof ManualResolutionForm>(key: K, value: ManualResolutionForm[K]): void {
    setForm((current) => ({ ...current, [key]: value }))
    setErrors((current) => {
      if (!(key in current)) return current
      const next = { ...current }
      delete next[key]
      return next
    })
  }

  async function submit(): Promise<void> {
    if (!command || saving || pending) return
    const validation = validateManualResolutionForm(form)
    if (!validation.ok) {
      setErrors(validation.errors)
      return
    }
    setErrors({})
    setSaving(true)
    setSubmitError(null)
    try {
      await onSubmit(command, form)
      onOpenChange(false)
    } catch (error) {
      setSubmitError(describeTerminalError(error))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      kicker="Терминал · ручное решение"
      title="Ручное решение по unknown-команде"
      description="Это решение владельца, а НЕ ответ банка: authority=operator, bankVerified=false. Действие необратимо и попадёт в аудит."
      footer={
        <>
          <Dialog.Close asChild>
            <Button variant="ghost" disabled={saving || pending}>
              Отмена
            </Button>
          </Dialog.Close>
          <Button variant="danger" onClick={() => void submit()} loading={saving || pending} loadingLabel="Применяем решение">
            Применить решение
          </Button>
        </>
      }
    >
      {submitError ? (
        <div className="mb-3">
          <Status kind="error" compact title="Ручное решение не применено" description={submitError} />
        </div>
      ) : null}
      {command ? (
        <div className="flex flex-col gap-3">
          <div className="rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-xs text-warning">
            <p className="flex items-center gap-1.5 font-medium">
              <AlertTriangle aria-hidden="true" className="size-3.5" />
              {commandKindLabel(command.kind)} · {safeFormatRub(command.amountKopecks)} · команда {command.id.slice(0, 8)}…
            </p>
            <p className="mt-1">
              Исход неизвестен. Новые денежные команды заблокированы. Решение принимает только владелец по банковской
              выписке/звонку; «payment_confirmed» ≠ подтверждение банка.
            </p>
          </div>

          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            Решение
            <select
              className={selectClass}
              value={form.decision}
              onChange={(event) => update('decision', event.target.value as TerminalManualDecision)}
              disabled={saving || pending}
              aria-label="Решение по unknown"
            >
              {Object.entries(TERMINAL_MANUAL_DECISION_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>

          {form.decision === 'payment_confirmed' ? (
            <label className="flex flex-col gap-1 text-xs font-medium text-muted">
              Способ оплаты
              <select
                className={selectClass}
                value={form.method}
                onChange={(event) => update('method', event.target.value as 'card' | 'sbp')}
                disabled={saving || pending}
                aria-label="Способ подтверждённой оплаты"
              >
                <option value="card">Карта</option>
                <option value="sbp">СБП</option>
              </select>
            </label>
          ) : null}

          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            Источник подтверждения
            <select
              className={selectClass}
              value={form.evidenceSource}
              onChange={(event) => update('evidenceSource', event.target.value as TerminalManualEvidence)}
              disabled={saving || pending}
              aria-label="Источник подтверждения"
            >
              {Object.entries(TERMINAL_MANUAL_EVIDENCE_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            Ссылка/номер документа <span className="text-danger">*</span>
            <Input
              name="manualReference"
              value={form.reference}
              onChange={(event) => update('reference', event.target.value)}
              placeholder="Номер выписки/чека/обращения"
              disabled={saving || pending}
              invalid={Boolean(errors.reference)}
              aria-label="Ссылка на документ"
            />
            {errors.reference ? <span role="alert" className="text-xs text-danger">{errors.reference}</span> : null}
          </label>

          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            Причина решения <span className="text-danger">*</span>
            <Input
              name="manualReason"
              value={form.reason}
              onChange={(event) => update('reason', event.target.value)}
              placeholder="Например: оплата подтверждена по выписке банка"
              disabled={saving || pending}
              invalid={Boolean(errors.reason)}
              aria-label="Причина ручного решения"
            />
            {errors.reason ? <span role="alert" className="text-xs text-danger">{errors.reason}</span> : null}
          </label>

          <label className="flex items-start gap-2 rounded-md border border-danger/25 bg-danger-soft/40 px-3 py-2 text-xs text-danger">
            <input
              type="checkbox"
              className="mt-0.5 size-4 accent-accent"
              checked={form.confirmed}
              onChange={(event) => update('confirmed', event.target.checked)}
              disabled={saving || pending}
              aria-label="Подтвердить ручное решение"
            />
            Подтверждаю: это ручное решение оператора, а не автоматический ответ банка. Понимаю риск ошибки.
          </label>
          {errors.confirmed ? <span role="alert" className="text-xs text-danger">{errors.confirmed}</span> : null}
        </div>
      ) : null}
    </Modal>
  )
}

/**
 * Секция «Финансы → Терминал»: история команд, отмена до выдачи агенту,
 * блокирующий баннер при unknown и owner-only ручное решение.
 */
export function TerminalCommandsSection({
  commands,
  total,
  isPending,
  isFetching,
  error,
  filters,
  limit = 10,
  canAct,
  canResolve,
  busyCommandId,
  title = 'Терминал Альфа-Банка: команды',
  onFiltersChange,
  onCancel,
  onManualResolve,
  onRetry,
  showFilter = true,
}: TerminalCommandsSectionProps) {
  const [manualTarget, setManualTarget] = useState<TerminalCommandDto | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [cancellingId, setCancellingId] = useState<string | null>(null)

  const hasUnknown = commands.some((command) => command.status === 'unknown')
  const polling = commandsNeedPolling(commands)
  const pages = commandsTotalPages(total, limit)
  const page = filters.page + 1

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold text-text">{title}</p>
        <div className="flex flex-wrap items-center gap-1.5">
          {polling ? <Badge tone="outline">автообновление</Badge> : null}
          <Badge tone="neutral" dot>
            {total} команд
          </Badge>
          <Button variant="ghost" size="sm" className="size-8 p-0" onClick={onRetry} loading={isFetching} loadingLabel="Обновляем" aria-label="Обновить историю терминала">
            <RefreshCw aria-hidden="true" className="size-3.5" />
          </Button>
        </div>
      </div>

      {hasUnknown ? (
        <div className="rounded-md border border-warning/40 bg-warning-soft px-3 py-2.5" role="status">
          <p className="flex items-center gap-1.5 text-sm font-medium text-warning">
            <ShieldAlert aria-hidden="true" className="size-4" />
            Есть команда с неизвестным исходом: новые денежные команды заблокированы
          </p>
          <p className="mt-1 text-xs leading-relaxed text-warning">
            Сверьте операцию в кабинете банка. {canResolve ? 'Владелец может принять ручное решение — оно будет помечено как operator/bankVerified=false.' : 'Ручное решение доступно только владельцу.'}
          </p>
        </div>
      ) : null}

      {showFilter ? (
        <label className="flex max-w-[240px] flex-col gap-1 text-[11px] font-medium text-muted">
          Статус
          <select
            className={selectClass}
            value={filters.status}
            onChange={(event) => onFiltersChange({ ...filters, page: 0, status: event.target.value as TerminalCommandsFilters['status'] })}
            aria-label="Фильтр по статусу терминальной команды"
          >
            <option value="all">Все статусы</option>
            {Object.entries(TERMINAL_STATUS_META).map(([status, meta]) => (
              <option key={status} value={status}>
                {meta.label}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      {actionError ? <Status kind="error" compact title="Действие с командой не выполнено" description={actionError} /> : null}
      {notice ? (
        <p role="status" className="rounded-md border border-success/25 bg-success-soft px-2.5 py-2 text-xs text-success">
          {notice}
        </p>
      ) : null}

      {isPending ? (
        <p className="text-sm text-muted">Загружаем команды…</p>
      ) : error ? (
        <Status
          kind="error"
          compact
          title="История команд не загружена"
          description={describeTerminalError(error)}
          actions={
            <Button variant="secondary" size="sm" onClick={onRetry}>
              Повторить
            </Button>
          }
        />
      ) : commands.length === 0 ? (
        <Status
          kind="empty"
          compact
          title="Команд терминала нет"
          description={filters.status === 'all' ? 'Терминальные оплаты ещё не создавались.' : 'По выбранному статусу команд нет.'}
        />
      ) : (
        <ul className="flex flex-col gap-1.5" aria-label="История терминальных команд">
          {commands.map((command) => {
            const meta = commandStatusMeta(command.status)
            const busy = busyCommandId === command.id || cancellingId === command.id
            const cancelable = canAct && canCancelCommand(command)
            const unknown = command.status === 'unknown'
            const created = formatShortDateTime(command.createdAt)
            return (
              <li key={command.id} className="rounded border border-border bg-surface px-2.5 py-2">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-medium text-text">{commandKindLabel(command.kind)}</span>
                      <span className="text-sm font-semibold tabular-nums text-text">{safeFormatRub(command.amountKopecks)}</span>
                      <Badge tone={meta.tone} dot>
                        {meta.label}
                      </Badge>
                      <span className="text-[11px] text-muted">{created}</span>
                      {command.agentState ? <span className="text-[11px] text-muted">агент: {agentStateLabel(command.agentState)}</span> : null}
                    </div>
                    <p className="mt-1 flex flex-wrap gap-x-3 text-[11px] text-muted">
                      <span>id {command.id.slice(0, 8)}…</span>
                      {command.providerRef ? <span className="font-mono">bank ref: {command.providerRef}</span> : null}
                      {command.startedAt ? <span>начата {formatShortDateTime(command.startedAt)}</span> : null}
                      {command.finishedAt ? <span>завершена {formatShortDateTime(command.finishedAt)}</span> : null}
                    </p>
                    {command.errorMessage ? <p className="mt-1 text-[11px] text-danger">{command.errorMessage}</p> : null}
                    {unknown ? (
                      <p className="mt-1 text-[11px] text-warning">
                        Исход неизвестен: новые команды заблокированы, автоматического повтора нет.
                      </p>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-1.5">
                    {cancelable ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        loading={busy}
                        loadingLabel="Отменяем"
                        onClick={() => {
                          setActionError(null)
                          setNotice(null)
                          setCancellingId(command.id)
                          void onCancel(command)
                            .then(() => setNotice('Команда отменена до выдачи агенту.'))
                            .catch((error: unknown) => setActionError(describeTerminalError(error)))
                            .finally(() => setCancellingId(null))
                        }}
                      >
                        Отменить
                      </Button>
                    ) : null}
                    {unknown && canResolve ? (
                      <Button size="sm" variant="danger" onClick={() => setManualTarget(command)}>
                        Ручное решение
                      </Button>
                    ) : null}
                  </div>
                </div>
              </li>
            )
          })}
        </ul>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] text-muted">
          {total === 0 ? 'нет записей' : `стр. ${page} из ${Math.max(1, pages)} · всего ${total}`}
        </span>
        <div className="flex gap-1.5">
          <Button variant="ghost" size="sm" disabled={filters.page === 0 || isFetching} onClick={() => onFiltersChange({ ...filters, page: Math.max(0, filters.page - 1) })}>
            <ChevronLeft aria-hidden="true" />
            Назад
          </Button>
          <Button variant="ghost" size="sm" disabled={page >= pages || isFetching} onClick={() => onFiltersChange({ ...filters, page: filters.page + 1 })}>
            Вперёд
            <ChevronRight aria-hidden="true" />
          </Button>
        </div>
      </div>

      <ManualResolutionDialog
        command={manualTarget}
        open={manualTarget !== null}
        onOpenChange={(open) => {
          if (!open) setManualTarget(null)
        }}
        pending={busyCommandId === manualTarget?.id}
        onSubmit={async (command, form) => {
          setActionError(null)
          // Сервер принимает строго {decision, evidence?}; лишние поля дают 400 VALIDATION_ERROR.
          await onManualResolve(command, {
            decision: form.decision,
            evidence: buildManualResolutionEvidence(form),
          })
          setNotice(
            'Ручное решение применено: authority=operator, bankVerified=false. Статус команды обновится из сервера.',
          )
        }}
      />
    </div>
  )
}
