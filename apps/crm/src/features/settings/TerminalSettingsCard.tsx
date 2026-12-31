import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, Status } from '@autopartsdemo/ui'
import * as Dialog from '@radix-ui/react-dialog'
import { Copy, KeyRound, MonitorSmartphone, PlugZap, RefreshCw, RotateCw, ShieldAlert, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'

import { ApiError } from '../../lib/api'
import { describeTerminalError, type TerminalAgentDto, type TerminalPairingDto, type TerminalSettingsDto, type TerminalSettingsDto as SettingsDto } from '../../lib/terminal-api'
import {
  agentConnectionView,
  agentContractView,
  canManageTerminal,
  capabilityKindLabel,
  findTerminalCapability,
  formatCountdown,
  pairingRemainingSeconds,
  settingsToTerminalForm,
  validateTerminalSettingsForm,
  type TerminalSettingsForm,
} from '../../lib/terminal-model'
import type { Role } from '../../lib/rbac'
import { formatShortDateTime } from '../../lib/format'
import { Modal } from '../orders/OrderDialogs'

export interface TerminalSettingsCardProps {
  settings: TerminalSettingsDto | undefined
  isPending: boolean
  loadError: unknown
  agents: TerminalAgentDto[]
  agentsPending: boolean
  agentsError: unknown
  canManage: boolean
  role: Role
  onReload: () => void
  onReloadAgents: () => void
  onSaveSettings: (input: {
    expectedVersion: number
    name?: string
    workstation?: string
    comPort?: string | null
    bankTerminalId?: string | null
  }) => Promise<TerminalSettingsDto>
  onCreatePairing: () => Promise<TerminalPairingDto>
  onRevokeAgent: (agentId: string) => Promise<TerminalAgentDto>
}

function emptyForm(): TerminalSettingsForm {
  return { name: 'Терминал', workstation: '', comPort: '', bankTerminalId: '' }
}

export function TerminalSettingsCard({
  settings,
  isPending,
  loadError,
  agents,
  agentsPending,
  agentsError,
  canManage,
  role,
  onReload,
  onReloadAgents,
  onSaveSettings,
  onCreatePairing,
  onRevokeAgent,
}: TerminalSettingsCardProps) {
  const [form, setForm] = useState<TerminalSettingsForm>(() => (settings ? settingsToTerminalForm(settings) : emptyForm()))
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<keyof TerminalSettingsForm, string>>>({})
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [conflict, setConflict] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  const [pairing, setPairing] = useState<TerminalPairingDto | null>(null)
  const [pairingError, setPairingError] = useState<string | null>(null)
  const [pairingBusy, setPairingBusy] = useState(false)
  const [remaining, setRemaining] = useState(0)
  const [copyNotice, setCopyNotice] = useState<string | null>(null)

  const [revokeTarget, setRevokeTarget] = useState<TerminalAgentDto | null>(null)
  const [revokeBusy, setRevokeBusy] = useState(false)
  const [revokeError, setRevokeError] = useState<string | null>(null)

  useEffect(() => {
    if (settings) setForm(settingsToTerminalForm(settings))
  }, [settings])

  useEffect(() => {
    if (!pairing) {
      setRemaining(0)
      return
    }
    setRemaining(pairingRemainingSeconds(pairing.expiresAt))
    const timer = window.setInterval(() => {
      setRemaining(pairingRemainingSeconds(pairing.expiresAt))
    }, 1_000)
    return () => window.clearInterval(timer)
  }, [pairing])

  const activeAgents = agents.filter((agent) => !agent.revokedAt)
  const connection = useMemo(() => (activeAgents[0] ? agentConnectionView(activeAgents[0]) : null), [activeAgents])

  if (isPending) {
    return (
      <Card aria-busy="true">
        <CardHeader>
          <CardTitle as="h3">Терминал Альфа-Банка</CardTitle>
        </CardHeader>
        <CardContent>
          <Status kind="loading" compact title="Загружаем настройки терминала…" />
        </CardContent>
      </Card>
    )
  }

  if (loadError || !settings) {
    return (
      <Card>
        <CardHeader>
          <CardTitle as="h3">Терминал Альфа-Банка</CardTitle>
        </CardHeader>
        <CardContent>
          <Status
            kind="error"
            compact
            title="Настройки терминала не загружены"
            description={describeTerminalError(loadError)}
            actions={
              <Button variant="secondary" size="sm" onClick={onReload}>
                <RefreshCw aria-hidden="true" />
                Повторить
              </Button>
            }
          />
        </CardContent>
      </Card>
    )
  }

  function update<K extends keyof TerminalSettingsForm>(key: K, value: TerminalSettingsForm[K]): void {
    setForm((current) => ({ ...current, [key]: value }))
    setFieldErrors((current) => {
      if (!(key in current)) return current
      const next = { ...current }
      delete next[key]
      return next
    })
  }

  async function submitSettings(): Promise<void> {
    if (!settings || saving) return
    const validation = validateTerminalSettingsForm(form)
    if (!validation.ok) {
      setFieldErrors(validation.errors)
      return
    }
    setFieldErrors({})
    setSaving(true)
    setSaveError(null)
    setConflict(false)
    setNotice(null)
    try {
      const saved = await onSaveSettings({
        expectedVersion: settings.version,
        name: form.name.trim(),
        workstation: form.workstation.trim(),
        comPort: form.comPort.trim() ? form.comPort.trim() : null,
        bankTerminalId: form.bankTerminalId.trim() ? form.bankTerminalId.trim() : null,
      })
      setNotice(`Настройки терминала сохранены. Новая версия: ${saved.version}. Сохранение не доказывает связь с агентом.`)
    } catch (error) {
      if (error instanceof ApiError && error.code === 'VERSION_CONFLICT') setConflict(true)
      setSaveError(describeTerminalError(error))
    } finally {
      setSaving(false)
    }
  }

  async function createPairing(): Promise<void> {
    if (pairingBusy) return
    setPairingBusy(true)
    setPairingError(null)
    setCopyNotice(null)
    try {
      const created = await onCreatePairing()
      setPairing(created)
    } catch (error) {
      setPairingError(describeTerminalError(error))
    } finally {
      setPairingBusy(false)
    }
  }

  async function copyCode(): Promise<void> {
    if (!pairing) return
    setCopyNotice(null)
    try {
      await navigator.clipboard.writeText(pairing.code)
      setCopyNotice('Код скопирован. Он показывается один раз — передайте его агенту.')
    } catch {
      setCopyNotice('Не удалось скопировать автоматически: выделите код вручную.')
    }
  }

  async function revokeAgent(): Promise<void> {
    if (!revokeTarget || revokeBusy) return
    setRevokeBusy(true)
    setRevokeError(null)
    try {
      await onRevokeAgent(revokeTarget.id)
      setNotice(`Агент «${revokeTarget.workstation ?? revokeTarget.id.slice(0, 8)}» отозван. Начатые операции сохраняются.`)
      setRevokeTarget(null)
    } catch (error) {
      setRevokeError(describeTerminalError(error))
    } finally {
      setRevokeBusy(false)
    }
  }

  const pairingExpired = pairing !== null && remaining <= 0

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-muted">
            <MonitorSmartphone aria-hidden="true" className="size-4" />
            <CardTitle as="h3">Терминал Альфа-Банка</CardTitle>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone={settings.id ? 'success' : 'neutral'} dot>
              {settings.id ? 'настройки сохранены' : 'настройки не сохранены'}
            </Badge>
            {connection ? (
              <Badge tone={connection.tone} dot>
                {connection.label}
              </Badge>
            ) : (
              <Badge tone="neutral" dot>
                агент не привязан
              </Badge>
            )}
          </div>
        </div>
        <CardDescription>
          Настройки рабочего места и привязка C#-агента (Терминал/СБП). Код привязки действует 10 минут и показывается один
          раз; «на связи» подтверждается только агентом, а не сохранением формы.
        </CardDescription>
      </CardHeader>

      <CardContent className="flex flex-col gap-4">
        {notice ? (
          <p role="status" className="rounded-md border border-success/25 bg-success-soft px-3 py-2 text-sm text-success">
            {notice}
          </p>
        ) : null}
        {saveError ? (
          <Status
            kind={conflict ? 'warning' : 'error'}
            compact
            title={conflict ? 'Настройки уже изменены' : 'Настройки не сохранены'}
            description={saveError}
            actions={
              conflict ? (
                <Button variant="secondary" size="sm" onClick={onReload}>
                  <RotateCw aria-hidden="true" />
                  Обновить данные
                </Button>
              ) : null
            }
          />
        ) : null}

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            Название терминала
            <Input
              name="terminalName"
              value={form.name}
              onChange={(event) => update('name', event.target.value)}
              disabled={!canManage || saving}
              invalid={Boolean(fieldErrors.name)}
              aria-label="Название терминала"
            />
            {fieldErrors.name ? <span role="alert" className="text-xs text-danger">{fieldErrors.name}</span> : null}
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            Рабочее место (ПК агента)
            <Input
              name="terminalWorkstation"
              value={form.workstation}
              onChange={(event) => update('workstation', event.target.value)}
              placeholder="Например, PC-CASHIER-1"
              disabled={!canManage || saving}
              invalid={Boolean(fieldErrors.workstation)}
              aria-label="Рабочее место терминала"
            />
            {fieldErrors.workstation ? <span role="alert" className="text-xs text-danger">{fieldErrors.workstation}</span> : null}
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            COM-порт
            <Input
              name="terminalComPort"
              value={form.comPort}
              onChange={(event) => update('comPort', event.target.value)}
              placeholder="COM3 (необязательно)"
              disabled={!canManage || saving}
              invalid={Boolean(fieldErrors.comPort)}
              aria-label="COM-порт терминала"
            />
            {fieldErrors.comPort ? <span role="alert" className="text-xs text-danger">{fieldErrors.comPort}</span> : null}
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            TID банковского терминала
            <Input
              name="terminalBankTerminalId"
              value={form.bankTerminalId}
              onChange={(event) => update('bankTerminalId', event.target.value)}
              placeholder="Необязательно, подтверждает агент"
              disabled={!canManage || saving}
              invalid={Boolean(fieldErrors.bankTerminalId)}
              aria-label="TID банковского терминала"
            />
            {fieldErrors.bankTerminalId ? <span role="alert" className="text-xs text-danger">{fieldErrors.bankTerminalId}</span> : null}
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => void submitSettings()} loading={saving} loadingLabel="Сохраняем настройки" disabled={!canManage}>
            Сохранить настройки
          </Button>
          <span className="text-xs text-muted">Версия: {settings.version} · optimistic lock</span>
        </div>

        <div className="grid gap-3 border-t border-border pt-3 sm:grid-cols-2">
          <div className="flex flex-col gap-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted">Привязка агента</p>
            <p className="text-xs leading-relaxed text-muted">
              Код генерируется на сервере, хранится только в виде hаша и действует 10 минут. После истечения создайте новый.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void createPairing()}
                loading={pairingBusy}
                loadingLabel="Создаём код"
                disabled={!canManage || (settings.id === null && !settings.name)}
              >
                <KeyRound aria-hidden="true" />
                Создать код привязки (10 минут)
              </Button>
            </div>
            {pairingError ? <Status kind="error" compact title="Код не создан" description={pairingError} /> : null}
            {pairing ? (
              <div className="rounded-md border border-border bg-surface-2/40 px-3 py-2">
                <p className="text-xs text-muted">Код привязки (показывается один раз):</p>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <code className={`break-all font-mono text-sm ${pairingExpired ? 'text-muted line-through' : 'text-text'}`}>
                    {pairing.code}
                  </code>
                  <Button variant="ghost" size="sm" onClick={() => void copyCode()} disabled={pairingExpired}>
                    <Copy aria-hidden="true" />
                    Копировать
                  </Button>
                </div>
                <p className="mt-1 text-[11px] text-muted">
                  {pairingExpired
                    ? 'Код истёк — создайте новый.'
                    : `Действует ещё ${formatCountdown(remaining)} · истекает ${formatShortDateTime(pairing.expiresAt)}`}
                </p>
                {copyNotice ? <p className="text-[11px] text-muted">{copyNotice}</p> : null}
              </div>
            ) : null}
          </div>

          <div className="flex flex-col gap-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted">Состояние связи</p>
            <p className="text-xs leading-relaxed text-muted">
              Статус «на связи» — последняя активность агента ≤ 2 минут. Пустое состояние означает, что агент ещё не привязан;
              факт связи подтверждается только агентом.
            </p>
            {connection ? (
              <p className="text-xs text-muted">
                <Badge tone={connection.tone} dot>
                  {connection.label}
                </Badge>{' '}
                {connection.lastSeenLabel} · {connection.transportLabel}
              </p>
            ) : (
              <p className="rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-xs text-warning">
                Нет активного агента: терминальные операции будут blocked_external до привязки.
              </p>
            )}
          </div>
        </div>

        <div className="rounded-md border border-border bg-surface-2/40 px-3 py-2">
          <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Контракт и возможности</p>
          {activeAgents[0] ? (
            (() => {
              const contract = agentContractView(activeAgents[0]!)
              const caps = contract.capabilities.length > 0 ? contract.capabilities : (settings.capabilities ?? [])
              const moneyKinds = ['purchase_card', 'purchase_sbp', 'refund']
              return (
                <div className="flex flex-col gap-1.5 text-[11px] text-muted">
                  <div className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
                    <p><span className="font-medium text-text">Агент:</span> {contract.agentId.slice(0, 8)}… · v{contract.agentVersion ?? '—'}</p>
                    <p><span className="font-medium text-text">Последняя связь:</span> {contract.lastSeenAt ? formatShortDateTime(contract.lastSeenAt) : 'не выходил на связь'}</p>
                    <p><span className="font-medium text-text">Драйвер:</span> {contract.driverName ?? 'не объявлен'}{contract.driverVersion ? ` v${contract.driverVersion}` : ''}{contract.driverArchitecture ? ` (${contract.driverArchitecture})` : ''}</p>
                    <p className="break-all"><span className="font-medium text-text">contractId:</span> {contract.contractId ? <span className="font-mono">{contract.contractId}</span> : 'не подтверждён'}</p>
                    <p><span className="font-medium text-text">TID:</span> {contract.bankTerminalId ?? settings.bankTerminalId ?? 'не подтверждён'}</p>
                    <p><span className="font-medium text-text">Модель:</span> {contract.terminalModel ?? 'не объявлена'}</p>
                  </div>
                  {caps.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1.5" aria-label="Возможности проверенного контракта">
                      {moneyKinds.map((kind) => {
                        const capability = findTerminalCapability(caps, kind)
                        const available = capability?.supported === true && capability?.reviewed === true && capability?.available === true && capability?.reason === null
                        return (
                          <Badge key={kind} tone={available ? 'success' : capability ? 'warning' : 'neutral'}>
                            {capabilityKindLabel(kind)}: {available ? 'доступно' : capability?.reason ?? 'не разрешено контрактом'}
                            {capability && !capability.reviewed ? ' · не проверено' : ''}
                          </Badge>
                        )
                      })}
                    </div>
                  ) : (
                    <p className="rounded-md border border-warning/30 bg-warning-soft px-2 py-1 text-warning">
                      Агент не объявил проверенный контракт/capabilities: денежные операции недоступны до подтверждения контракта
                      сервером. Токены и секреты здесь не показываются.
                    </p>
                  )}
                </div>
              )
            })()
          ) : (settings.capabilities ?? []).length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {(settings.capabilities ?? []).map((capability) => (
                <Badge key={capability.kind} tone={capability.supported && capability.reviewed && capability.available ? 'success' : 'warning'}>
                  {capabilityKindLabel(capability.kind)}: {capability.supported && capability.reviewed && capability.available ? 'доступно' : capability.reason ?? 'недоступно'}
                </Badge>
              ))}
            </div>
          ) : (
            <p className="text-[11px] text-muted">
              Нет активного агента: agent/version/driver/contractId/TID/capabilities появятся после привязки и первого poll.
            </p>
          )}
        </div>

        <div className="border-t border-border pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted">Агенты</p>
            <Button variant="ghost" size="sm" onClick={onReloadAgents} loading={agentsPending} loadingLabel="Обновляем" aria-label="Обновить агентов терминала">
              <RefreshCw aria-hidden="true" />
              Обновить
            </Button>
          </div>
          {agentsError ? (
            <div className="mt-2">
              <Status kind="error" compact title="Агенты не загружены" description={describeTerminalError(agentsError)} />
            </div>
          ) : agentsPending ? (
            <p className="mt-2 text-sm text-muted">Загружаем агентов…</p>
          ) : agents.length === 0 ? (
            <p className="mt-2 rounded-md border border-border bg-surface-2/40 px-3 py-2 text-xs text-muted">
              Агенты ещё не привязывались. Создайте код выше и введите его в C#-агенте.
            </p>
          ) : (
            <ul className="mt-2 flex flex-col gap-1.5" aria-label="Агенты терминала">
              {agents.map((agent) => {
                const view = agentConnectionView(agent)
                return (
                  <li key={agent.id} className="rounded border border-border bg-surface px-2.5 py-2">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-sm font-medium text-text">{agent.workstation ?? 'рабочее место не указано'}</span>
                          <Badge tone={view.tone} dot>
                            {view.label}
                          </Badge>
                          {agent.revokedAt ? <Badge tone="neutral">revoked</Badge> : null}
                        </div>
                        <p className="mt-0.5 flex flex-wrap gap-x-3 text-[11px] text-muted">
                          <span>agent v{agent.agentVersion ?? '—'}</span>
                          <span>{view.lastSeenLabel}</span>
                          <span>{view.transportLabel}</span>
                          <span className="font-mono">id {agent.id.slice(0, 8)}…</span>
                        </p>
                        {agent.capabilities && agent.capabilities.length > 0 ? (
                          <p className="mt-0.5 font-mono text-[10px] text-muted">capabilities: {agent.capabilities.join(', ')}</p>
                        ) : null}
                      </div>
                      {!agent.revokedAt && canManage ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setRevokeError(null)
                            setRevokeTarget(agent)
                          }}
                          aria-label={`Отозвать агента ${agent.workstation ?? agent.id}`}
                        >
                          <Trash2 aria-hidden="true" />
                          Отозвать
                        </Button>
                      ) : null}
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </div>

        <div className="rounded-md border border-info/25 bg-info-soft/40 px-3 py-2 text-xs leading-relaxed text-muted">
          <ShieldAlert aria-hidden="true" className="mr-1 inline size-3.5" />
          Настройки и привязка не доказывают готовность терминала: кнопки оплаты проверяют предпросмотр и показывают
          blocked_reason. Менеджер может проводить оплату, но не привязывать терминал и не решать unknown вручную.
        </div>
      </CardContent>

      <Modal
        open={revokeTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRevokeTarget(null)
        }}
        title="Отозвать агента терминала?"
        description="Агент потеряет доступ к новым командам. Начатые операции сохраняются, но новые терминальные оплаты станут
          недоступны до привязки нового агента."
        footer={
          <>
            <Dialog.Close asChild>
              <Button variant="ghost" disabled={revokeBusy}>
                Отмена
              </Button>
            </Dialog.Close>
            <Button variant="danger" onClick={() => void revokeAgent()} loading={revokeBusy} loadingLabel="Отзываем">
              <Trash2 aria-hidden="true" />
              Отозвать
            </Button>
          </>
        }
      >
        {revokeError ? <Status kind="error" compact title="Агент не отозван" description={revokeError} /> : null}
        <p className="text-sm text-muted">
          {revokeTarget ? `Агент «${revokeTarget.workstation ?? revokeTarget.id.slice(0, 8)}» будет отозван.` : ''}
        </p>
      </Modal>
    </Card>
  )
}

void canManageTerminal
