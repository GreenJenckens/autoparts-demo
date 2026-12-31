import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Status } from '@autopartsdemo/ui'
import * as Dialog from '@radix-ui/react-dialog'
import { KeyRound, PlugZap, RotateCw, ShieldAlert, Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'

import { describeIntegrationSecretError, type IntegrationSecretKind } from '../../lib/integrations-api'
import { SUPPLIER_IDS } from '../../lib/catalog-api'
import {
  fapiSecretDefinition,
  integrationSecretDefinition,
  secretStatusLabel,
  type IntegrationSecretDefinition,
} from '../../lib/integrations-model'
import { describeSettingsError, type IntegrationsSnapshot } from '../../lib/settings-api'
import {
  INTEGRATION_KIND_LABELS,
  integrationSummaryText,
  summarizeIntegrations,
  type IntegrationView,
} from '../../lib/settings-model'
import { Modal } from '../orders/OrderDialogs'
import { KomtetSettingsCard, type KomtetSettingsCardProps } from './KomtetSettingsCard'
import { SupplierSecretDialog } from './SupplierSecretDialog'
import { TerminalSettingsCard, type TerminalSettingsCardProps } from './TerminalSettingsCard'

export interface IntegrationsTabProps {
  snapshot: IntegrationsSnapshot | undefined
  isPending: boolean
  isFetching: boolean
  error: unknown
  onRetry: () => void
  /** Управлять секретами может только роль с settings:manage (владелец). */
  canManage: boolean
  onSaveSecret: (
    kind: Extract<IntegrationSecretKind, 'supplier' | 'fapi' | 'fiscal'>,
    integrationId: string,
    secret: Record<string, string>,
  ) => Promise<void>
  onDeleteSecret: (
    kind: Extract<IntegrationSecretKind, 'supplier' | 'fapi' | 'fiscal'>,
    integrationId: string,
  ) => Promise<void>
  /** Данные/колбэки карточки КОМТЕТ (10B2-UI). Без них показывается read-only статус. */
  komtet?: Omit<KomtetSettingsCardProps, 'statusView'>
  /** Данные/колбэки карточки терминала (10C-UI). */
  terminal?: TerminalSettingsCardProps
}

const TONE_BADGE: Record<IntegrationView['tone'], 'success' | 'warning' | 'danger' | 'neutral'> = {
  success: 'success',
  warning: 'warning',
  danger: 'danger',
  neutral: 'neutral',
}

const TONE_BORDER: Record<IntegrationView['tone'], string> = {
  success: 'border-success/25 bg-success-soft/40',
  warning: 'border-warning/25 bg-warning-soft/40',
  danger: 'border-danger/25 bg-danger-soft/40',
  neutral: 'border-border bg-surface-2/40',
}

function ReadOnlyIntegrationCard({ view }: { view: IntegrationView }) {
  return (
    <li className={`flex flex-col gap-1.5 rounded-md border px-3 py-2.5 ${TONE_BORDER[view.tone]}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-medium text-text" title={view.title}>
            {view.title}
          </span>
          {view.source === 'static' ? <Badge tone="outline">справочно</Badge> : null}
        </span>
        <Badge tone={TONE_BADGE[view.tone]} dot className="shrink-0">
          {view.statusLabel}
        </Badge>
      </div>
      <p className="text-xs leading-snug text-muted">
        {INTEGRATION_KIND_LABELS[view.kind]}
        {view.reason ? ` · ${view.reason}` : ''}
      </p>
      {view.missing.length > 0 ? (
        <p className="font-mono text-[10px] leading-snug text-muted">Нет в окружении: {view.missing.join(', ')}</p>
      ) : null}
    </li>
  )
}

function SupplierSecretCard({
  view,
  definition,
  configured,
  canManage,
  onManage,
  onDelete,
}: {
  view: IntegrationView
  definition: IntegrationSecretDefinition
  configured: boolean | null
  canManage: boolean
  onManage: () => void
  onDelete: () => void
}) {
  const configuredLabel =
    definition.kind === 'fapi'
      ? configured === true
        ? 'секрет сохранён (API не подтверждает наличие)'
        : 'наличие секрета API не отдаёт'
      : secretStatusLabel(configured === true)
  const configuredTone: 'success' | 'warning' | 'neutral' =
    configured === true ? 'success' : configured === false ? 'neutral' : 'warning'

  return (
    <li className={`flex flex-col gap-1.5 rounded-md border px-3 py-2.5 ${TONE_BORDER[view.tone]}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="truncate text-sm font-medium text-text" title={view.title}>
          {view.title}
        </span>
        <Badge tone={TONE_BADGE[view.tone]} dot className="shrink-0">
          {view.statusLabel}
        </Badge>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {view.kind === 'supplier' ? (
          <Badge tone={view.enabled === false ? 'neutral' : 'outline'} dot>
            {view.enabled === false ? 'подключение отключено' : 'подключение включено'}
          </Badge>
        ) : null}
        <Badge tone={configuredTone} dot>
          {configuredLabel}
        </Badge>
      </div>

      <p className="text-xs leading-snug text-muted">
        {view.reason ??
          (view.status === 'ready'
            ? 'Адаптер сообщает о готовности. Секрет задаётся отдельно и не влияет на уже подтверждённый статус.'
            : 'Статус адаптера не получен от API.')}
      </p>
      {view.missing.length > 0 ? (
        <p className="font-mono text-[10px] leading-snug text-muted">Нет в окружении: {view.missing.join(', ')}</p>
      ) : null}

      <div className="mt-1 flex flex-wrap items-center gap-1.5">
        <Button
          size="sm"
          variant="secondary"
          onClick={onManage}
          disabled={!canManage}
          title={canManage ? 'Сохранить зашифрованный секрет' : 'Нужен владелец (settings:manage)'}
          aria-label={`Настроить секрет ${view.title}`}
        >
          <KeyRound aria-hidden="true" />
          {configured === true ? 'Изменить секрет' : 'Настроить секрет'}
        </Button>
        {configured === true ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={onDelete}
            disabled={!canManage}
            aria-label={`Удалить секрет ${view.title}`}
          >
            <Trash2 aria-hidden="true" />
            Удалить секрет
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="ghost"
          disabled
          title="Эндпоинт проверки соединения ещё не реализован — запрос не выполняется"
          aria-label={`Проверить соединение ${view.title}`}
        >
          <PlugZap aria-hidden="true" />
          Проверить соединение
        </Button>
      </div>
    </li>
  )
}

/**
 * Вкладка «Интеграции»: статусы 8 поставщиков, FAPI, терминала и КОМТЕТ.
 * Владелец может сохранить/удалить зашифрованный секрет; значения после сохранения
 * не показываются. «Подключено» не подменяется: статус остаётся blocked_external,
 * пока адаптер не подтвердит готовность.
 */
export function IntegrationsTab({
  snapshot,
  isPending,
  isFetching,
  error,
  onRetry,
  canManage,
  onSaveSecret,
  onDeleteSecret,
  komtet,
  terminal,
}: IntegrationsTabProps) {
  const [overrides, setOverrides] = useState<Record<string, boolean>>({})
  const [dialogDefinition, setDialogDefinition] = useState<IntegrationSecretDefinition | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<IntegrationSecretDefinition | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const suppliers = useMemo(() => snapshot?.views.filter((view) => view.kind === 'supplier') ?? [], [snapshot])
  const fapiView = snapshot?.views.find((view) => view.kind === 'fapi') ?? null
  const fiscalView = snapshot?.views.find((view) => view.kind === 'fiscal') ?? null
  const other = useMemo(
    () =>
      snapshot?.views.filter(
        (view) =>
          view.kind !== 'supplier' &&
          view.kind !== 'fapi' &&
          (komtet ? view.kind !== 'fiscal' : true) &&
          (terminal ? view.kind !== 'terminal' : true),
      ) ?? [],
    [snapshot, komtet, terminal],
  )
  const summary = snapshot ? summarizeIntegrations(snapshot.views) : null
  const configuredCount = suppliers.filter((view) => overrides[view.id] ?? view.secretConfigured === true).length

  function configuredFor(id: string, kind: IntegrationView['kind']): boolean | null {
    const override = overrides[id]
    if (override !== undefined) {
      return override
    }
    if (kind === 'fapi') {
      return null
    }
    const view = snapshot?.views.find((entry) => entry.id === id)
    return view?.secretConfigured === true
  }

  async function handleSave(secret: Record<string, string>): Promise<void> {
    if (!dialogDefinition) {
      return
    }
    await onSaveSecret(
      dialogDefinition.kind as Extract<IntegrationSecretKind, 'supplier' | 'fapi' | 'fiscal'>,
      dialogDefinition.integrationId,
      secret,
    )
  }

  function handleSaved(): void {
    if (!dialogDefinition) {
      return
    }
    const definition = dialogDefinition
    setOverrides((current) => ({ ...current, [definition.integrationId]: true }))
    setNotice(
      definition.kind === 'fapi'
        ? 'Секрет FAPI сохранён на сервере (ответ 204). Отдельного статуса FAPI нет — «подключено» не показываем; значение больше не отображается.'
        : `Секрет ${definition.title} сохранён на сервере (ответ 204). Значение больше не отображается; статус поставщика остаётся blocked_external, пока адаптер не подтвердит готовность.`,
    )
    setActionError(null)
    setDialogDefinition(null)
  }

  async function handleDelete(): Promise<void> {
    if (!deleteTarget || deleting) {
      return
    }
    setDeleting(true)
    setActionError(null)
    try {
      await onDeleteSecret(
        deleteTarget.kind as Extract<IntegrationSecretKind, 'supplier' | 'fapi' | 'fiscal'>,
        deleteTarget.integrationId,
      )
      setOverrides((current) => ({ ...current, [deleteTarget.integrationId]: false }))
      setNotice(`Секрет ${deleteTarget.title} удалён. Адаптер снова работает без секрета (blocked_external), пока ключи не заданы.`)
      setDeleteTarget(null)
    } catch (deleteError) {
      setActionError(describeIntegrationSecretError(deleteError))
    } finally {
      setDeleting(false)
    }
  }

  if (isPending) {
    return (
      <div className="flex flex-col gap-3" aria-busy="true">
        <Status kind="loading" title="Загружаем статусы интеграций…" description="Реальные ответы API, без демо-значений." />
        <div className="grid gap-2 sm:grid-cols-2">
          {[0, 1, 2, 3].map((index) => (
            <div key={index} className="animate-pulse rounded-md border border-border bg-surface p-3">
              <div className="h-4 w-36 rounded bg-surface-2" />
              <div className="mt-2 h-3 w-52 rounded bg-surface-2" />
              <div className="mt-2 h-7 w-32 rounded bg-surface-2" />
            </div>
          ))}
        </div>
      </div>
    )
  }

  if (error) {
    return (
      <Status
        kind="error"
        title="Статусы интеграций не загружены"
        description={describeSettingsError(error)}
        actions={
          <Button variant="secondary" size="sm" onClick={onRetry} loading={isFetching} loadingLabel="Повторяем">
            <RotateCw aria-hidden="true" />
            Повторить
          </Button>
        }
      />
    )
  }

  if (!snapshot) {
    return <Status kind="empty" title="Статусы недоступны" description="Сервер не вернул статусы интеграций." />
  }

  const fapiDefinition = fapiSecretDefinition()

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle as="h3">Состояние подключений</CardTitle>
              <CardDescription>
                {summary ? integrationSummaryText(summary) : ''}. Секретов поставщиков настроено: {configuredCount} из{' '}
                {suppliers.length}. Сохранение секрета не делает интеграцию «подключённой» — это подтверждает только адаптер.
              </CardDescription>
            </div>
            <Button variant="secondary" size="sm" onClick={onRetry} loading={isFetching} loadingLabel="Обновляем">
              <RotateCw aria-hidden="true" />
              Обновить
            </Button>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {snapshot.errors.length > 0 ? (
            <div className="flex flex-col gap-2">
              {snapshot.errors.map((message) => (
                <Status key={message} kind="warning" compact title="Часть статусов не получена" description={message} />
              ))}
            </div>
          ) : null}

          {notice ? (
            <p role="status" className="rounded-md border border-success/25 bg-success-soft px-3 py-2 text-sm text-success">
              {notice}
            </p>
          ) : null}
          {actionError ? (
            <Status kind="error" compact title="Действие с секретом не выполнено" description={actionError} />
          ) : null}

          <div className="flex items-start gap-3 rounded-md border border-info/25 bg-info-soft/40 px-3 py-2.5">
            <PlugZap aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-info" />
            <p className="text-xs leading-relaxed text-muted">
              «Подключено» показывается только когда адаптер реально подтвердил готовность. Отсутствие ключей — честный
              статус <code className="font-mono">blocked_external</code>, а не сбой интерфейса. Секреты хранятся в
              зашифрованном виде и после сохранения не отображаются.
            </p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
              <CardTitle as="h3">Поставщики ({SUPPLIER_IDS.length})</CardTitle>
          <CardDescription>
            Статусы адаптеров и зашифрованные секреты. Настраивать секреты может владелец (settings:manage); проверка
            соединения появится вместе с адаптером — фиктивных запросов нет.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ul aria-label="Статусы поставщиков" className="grid gap-2 sm:grid-cols-2">
            {suppliers.map((view) => {
              const definition = integrationSecretDefinition(view.id)
              if (!definition) {
                return <ReadOnlyIntegrationCard key={view.id} view={view} />
              }
              return (
                <SupplierSecretCard
                  key={view.id}
                  view={view}
                  definition={definition}
                  configured={configuredFor(view.id, view.kind)}
                  canManage={canManage}
                  onManage={() => {
                    setActionError(null)
                    setNotice(null)
                    setDialogDefinition(definition)
                  }}
                  onDelete={() => {
                    setActionError(null)
                    setNotice(null)
                    setDeleteTarget(definition)
                  }}
                />
              )
            })}
          </ul>
          {!canManage ? (
            <p className="mt-3 text-xs text-muted">
              Только чтение: сохранять и удалять секреты может владелец компании (право settings:manage).
            </p>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle as="h3">FAPI (аналоги)</CardTitle>
          <CardDescription>
            Отдельного статус-эндпоинта FAPI нет. Секрет можно сохранить; «подключено» не показываем — адаптер
            подтвердит готовность отдельно.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ul aria-label="Статус FAPI" className="grid gap-2 sm:grid-cols-2">
            <SupplierSecretCard
              view={
                fapiView ?? {
                  id: 'fapi',
                  title: 'FAPI (аналоги)',
                  kind: 'fapi',
                  status: 'blocked_external',
                  statusLabel: 'blocked_external',
                  tone: 'warning',
                  reason: 'Статус FAPI не получен от API.',
                  missing: [],
                  source: 'static',
                }
              }
              definition={fapiDefinition}
              configured={configuredFor('fapi', 'fapi')}
              canManage={canManage}
              onManage={() => {
                setActionError(null)
                setNotice(null)
                setDialogDefinition(fapiDefinition)
              }}
              onDelete={() => {
                setActionError(null)
                setNotice(null)
                setDeleteTarget(fapiDefinition)
              }}
            />
          </ul>
        </CardContent>
      </Card>

      {komtet ? <KomtetSettingsCard {...komtet} statusView={fiscalView} /> : null}
      {terminal ? <TerminalSettingsCard {...terminal} /> : null}

      {terminal ? null : <Card>
        <CardHeader>
          <CardTitle as="h3">{komtet ? 'Терминал Альфа-Банка' : 'Терминал и КОМТЕТ'}</CardTitle>
          <CardDescription>
            {komtet
              ? 'Оплата картой — только чтение статуса; КОМТЕТ настраивается карточкой выше.'
              : 'Оплата картой и фискальные чеки — только чтение статусов.'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ul aria-label="Статусы прочих интеграций" className="grid gap-2 sm:grid-cols-2">
            {other.map((view) => (
              <ReadOnlyIntegrationCard key={view.id} view={view} />
            ))}
          </ul>
          <p className="mt-3 flex items-start gap-2 text-xs text-muted">
            <ShieldAlert aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
            Значения секретов не возвращаются API и не попадают в интерфейс: показываются только статусы и имена
            отсутствующих переменных окружения.
          </p>
        </CardContent>
      </Card>}

      <SupplierSecretDialog
        open={dialogDefinition !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDialogDefinition(null)
          }
        }}
        definition={dialogDefinition}
        onSubmit={handleSave}
        onSaved={handleSaved}
      />

      <Modal
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null)
        }}
        title="Удалить секрет интеграции?"
        description={
          deleteTarget
            ? `Секрет ${deleteTarget.title} будет удалён с сервера. Адаптер перестанет получать ключи и вернётся к blocked_external; потребуется настроить секрет заново.`
            : ''
        }
        footer={
          <>
            <Dialog.Close asChild>
              <Button variant="ghost" disabled={deleting}>
                Отмена
              </Button>
            </Dialog.Close>
            <Button variant="danger" onClick={() => void handleDelete()} loading={deleting} loadingLabel="Удаляем секрет">
              <Trash2 aria-hidden="true" />
              Удалить секрет
            </Button>
          </>
        }
      >
        <p className="text-sm text-muted">
          Действие необратимо: значение секрета сервер не хранит в открытом виде, восстановить его нельзя — только задать
          новое.
        </p>
      </Modal>
    </div>
  )
}
