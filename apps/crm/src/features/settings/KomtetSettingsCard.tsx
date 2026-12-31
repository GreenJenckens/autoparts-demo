import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, Status } from '@autopartsdemo/ui'
import * as Dialog from '@radix-ui/react-dialog'
import { KeyRound, PlugZap, RefreshCw, RotateCw, ShieldCheck, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'

import { ApiError } from '../../lib/api'
import {
  FISCAL_RESPONSIBILITIES,
  KOMTET_SNO_VALUES,
  KOMTET_VAT_RATES,
  describeFiscalError,
  isFiscalNotConfigured,
  type FiscalCheckResultDto,
  type FiscalResponsibility,
  type FiscalSettingsDto,
  type FiscalSettingsSaveInput,
  type KomtetSno,
  type KomtetVat,
} from '../../lib/fiscal-api'
import {
  FISCAL_CHECK_META,
  FISCAL_RESPONSIBILITY_LABELS,
  KOMTET_SNO_LABELS,
  KOMTET_VAT_LABELS,
  checkStatusMeta,
  settingsToForm,
  validateFiscalSettingsForm,
  type FiscalSettingsForm,
} from '../../lib/fiscal-model'
import { formatShortDateTime } from '../../lib/format'
import { komtetSecretDefinition } from '../../lib/integrations-model'
import type { IntegrationView } from '../../lib/settings-model'
import { Modal } from '../orders/OrderDialogs'
import { SupplierSecretDialog } from './SupplierSecretDialog'

const selectClass =
  'h-11 w-full rounded-md border border-border-strong bg-surface px-3 text-sm text-text ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-bg'

const TONE_BADGE: Record<'success' | 'warning' | 'danger' | 'neutral', 'success' | 'warning' | 'danger' | 'neutral'> = {
  success: 'success',
  warning: 'warning',
  danger: 'danger',
  neutral: 'neutral',
}

export interface KomtetSettingsCardProps {
  settings: FiscalSettingsDto | undefined
  isPending: boolean
  loadError: unknown
  canManage: boolean
  /** Статус из общего снапшота интеграций (`/fiscal/status`), если есть. */
  statusView?: IntegrationView | null
  onReload: () => void
  onSaveSettings: (input: FiscalSettingsSaveInput) => Promise<FiscalSettingsDto>
  onSaveSecret: (secret: Record<string, string>) => Promise<void>
  onDeleteSecret: () => Promise<void>
  onCheck: () => Promise<FiscalCheckResultDto>
}

/**
 * Карточка «КОМТЕТ Касса»: настройки фискального контура, секрет кассы,
 * read-only проверка доступа. Отправка чеков — 10B2b, здесь её нет.
 */
export function KomtetSettingsCard({
  settings,
  isPending,
  loadError,
  canManage,
  statusView,
  onReload,
  onSaveSettings,
  onSaveSecret,
  onDeleteSecret,
  onCheck,
}: KomtetSettingsCardProps) {
  const [form, setForm] = useState<FiscalSettingsForm | null>(null)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [conflict, setConflict] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  const [checking, setChecking] = useState(false)
  const [checkResult, setCheckResult] = useState<FiscalCheckResultDto | null>(null)
  const [checkError, setCheckError] = useState<string | null>(null)

  const [secretOverride, setSecretOverride] = useState<boolean | undefined>(undefined)
  const [secretDialogOpen, setSecretDialogOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [secretBusy, setSecretBusy] = useState(false)
  const [secretError, setSecretError] = useState<string | null>(null)

  useEffect(() => {
    if (settings) {
      setForm(settingsToForm(settings))
    }
  }, [settings])

  if (isPending) {
    return (
      <Card aria-busy="true">
        <CardHeader>
          <CardTitle as="h3">КОМТЕТ Касса</CardTitle>
        </CardHeader>
        <CardContent>
          <Status kind="loading" compact title="Загружаем настройки КОМТЕТ…" />
        </CardContent>
      </Card>
    )
  }

  if (loadError || !settings || !form) {
    return (
      <Card>
        <CardHeader>
          <CardTitle as="h3">КОМТЕТ Касса</CardTitle>
        </CardHeader>
        <CardContent>
          <Status
            kind="error"
            compact
            title="Настройки КОМТЕТ не загружены"
            description={describeFiscalError(loadError)}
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

  const secretConfigured = secretOverride ?? settings.secretConfigured
  const status = checkResult?.status ?? settings.lastCheckStatus
  const statusMeta = status ? checkStatusMeta(status) : null
  const checkedAt = checkResult?.at ?? settings.lastCheckedAt
  const checkReason = checkResult?.reason ?? settings.lastCheckError

  function update<K extends keyof FiscalSettingsForm>(key: K, value: FiscalSettingsForm[K]): void {
    setForm((current) => (current ? { ...current, [key]: value } : current))
    setFieldErrors((current) => {
      if (!(key in current)) return current
      const next = { ...current }
      delete next[key]
      return next
    })
  }

  function submitSettings(): void {
    if (!form || !settings || saving) return
    const validation = validateFiscalSettingsForm(form)
    if (!validation.ok) {
      setFieldErrors(
        Object.fromEntries(Object.entries(validation.errors).map(([key, value]) => [key, value ?? ''])),
      )
      return
    }
    setFieldErrors({})
    setSaving(true)
    setSaveError(null)
    setConflict(false)
    setNotice(null)
    void onSaveSettings({ expectedVersion: settings.version, ...validation.values })
      .then((saved) => {
        setNotice(`Настройки сохранены. Новая версия: ${saved.version}.`)
      })
      .catch((error: unknown) => {
        if (error instanceof ApiError && error.code === 'VERSION_CONFLICT') {
          setConflict(true)
        }
        setSaveError(describeFiscalError(error))
      })
      .finally(() => setSaving(false))
  }

  function runCheck(): void {
    if (checking) return
    setChecking(true)
    setCheckError(null)
    setCheckResult(null)
    void onCheck()
      .then((result) => {
        setCheckResult(result)
        if (result.status === 'blocked_external') {
          setNotice('Проверка не выполнялась: настройки/секрет не готовы. Чек не отправлялся.')
        } else if (result.status === 'ready') {
          setNotice('Очередь КОМТЕТ доступна (read-only проверка). Отправка чеков появится в 10B2b.')
        }
      })
      .catch((error: unknown) => setCheckError(describeFiscalError(error)))
      .finally(() => setChecking(false))
  }

  async function saveSecret(secret: Record<string, string>): Promise<void> {
    await onSaveSecret(secret)
  }

  function handleSecretSaved(): void {
    setSecretOverride(true)
    setSecretDialogOpen(false)
    setNotice(
      'Секрет КОМТЕТ сохранён на сервере. Значение не отображается; статус «доступ есть» подтверждает только проверка.',
    )
  }

  async function deleteSecret(): Promise<void> {
    if (secretBusy) return
    setSecretBusy(true)
    setSecretError(null)
    try {
      await onDeleteSecret()
      setSecretOverride(false)
      setDeleteOpen(false)
      setCheckResult(null)
      setNotice('Секрет КОМТЕТ удалён. Без ключей проверка доступа вернёт blocked_external.')
    } catch (error) {
      setSecretError(describeFiscalError(error))
    } finally {
      setSecretBusy(false)
    }
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-muted">
            <ShieldCheck aria-hidden="true" className="size-4" />
            <CardTitle as="h3">КОМТЕТ Касса</CardTitle>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone={secretConfigured ? 'success' : 'neutral'} dot>
              {secretConfigured ? 'секрет настроен' : 'секрет не настроен'}
            </Badge>
            {statusMeta ? (
              <Badge tone={TONE_BADGE[statusMeta.tone]} dot>
                {statusMeta.label}
              </Badge>
            ) : (
              <Badge tone="neutral" dot>
                не проверялось
              </Badge>
            )}
          </div>
        </div>
        <CardDescription>
          Настройки фискального контура и секрет кассы. Проверка доступа — только чтение очереди, чек не отправляется.
          Отправка чеков и журнал появятся после 10B2b — фиктивных кнопок нет.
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
          <label className="flex items-center gap-2 rounded-md border border-border bg-surface px-3 py-2.5 text-sm text-text">
            <input
              type="checkbox"
              className="size-4 accent-accent"
              checked={form.enabled}
              onChange={(event) => update('enabled', event.target.checked)}
              disabled={!canManage || saving}
              aria-label="Фискальный контур включён"
            />
            Фискальный контур включён
          </label>

          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            СНО (система налогообложения)
            <select
              className={selectClass}
              value={form.sno}
              onChange={(event) => update('sno', event.target.value)}
              disabled={!canManage || saving}
              aria-label="СНО"
            >
              <option value="">Не задано</option>
              {KOMTET_SNO_VALUES.map((value) => (
                <option key={value} value={String(value)}>
                  {value} — {KOMTET_SNO_LABELS[value as KomtetSno]}
                </option>
              ))}
            </select>
            {fieldErrors['sno'] ? (
              <span role="alert" className="text-xs font-medium text-danger">
                {fieldErrors['sno']}
              </span>
            ) : null}
          </label>

          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            Адрес расчётов
            <Input
              name="paymentAddress"
              value={form.paymentAddress}
              onChange={(event) => update('paymentAddress', event.target.value)}
              placeholder="г. Примероград, ул. Ленина, 1"
              disabled={!canManage || saving}
              invalid={Boolean(fieldErrors['paymentAddress'])}
              aria-label="Адрес расчётов"
            />
            {fieldErrors['paymentAddress'] ? (
              <span role="alert" className="text-xs font-medium text-danger">
                {fieldErrors['paymentAddress']}
              </span>
            ) : null}
          </label>

          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            ИНН организации
            <Input
              name="companyInn"
              value={form.companyInn}
              onChange={(event) => update('companyInn', event.target.value)}
              placeholder="10 или 12 цифр"
              disabled={!canManage || saving}
              invalid={Boolean(fieldErrors['companyInn'])}
              aria-label="ИНН организации"
            />
            {fieldErrors['companyInn'] ? (
              <span role="alert" className="text-xs font-medium text-danger">
                {fieldErrors['companyInn']}
              </span>
            ) : null}
          </label>

          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            НДС по умолчанию
            <select
              className={selectClass}
              value={form.defaultVat}
              onChange={(event) => update('defaultVat', event.target.value)}
              disabled={!canManage || saving}
              aria-label="НДС по умолчанию"
            >
              <option value="">Не задан</option>
              {KOMTET_VAT_RATES.map((value) => (
                <option key={value} value={value}>
                  {KOMTET_VAT_LABELS[value as KomtetVat]} (тег {value})
                </option>
              ))}
            </select>
            {fieldErrors['defaultVat'] ? (
              <span role="alert" className="text-xs font-medium text-danger">
                {fieldErrors['defaultVat']}
              </span>
            ) : null}
          </label>

          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            Ответственность за фискализацию
            <select
              className={selectClass}
              value={form.fiscalResponsibility}
              onChange={(event) => update('fiscalResponsibility', event.target.value as FiscalResponsibility)}
              disabled={!canManage || saving}
              aria-label="Ответственность за фискализацию"
            >
              {FISCAL_RESPONSIBILITIES.map((value) => (
                <option key={value} value={value}>
                  {FISCAL_RESPONSIBILITY_LABELS[value]}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={submitSettings} loading={saving} loadingLabel="Сохраняем настройки" disabled={!canManage}>
            Сохранить настройки
          </Button>
          <span className="text-xs text-muted">Версия записи: {settings.version} · optimistic lock</span>
        </div>

        <div className="grid gap-3 border-t border-border pt-3 sm:grid-cols-2">
          <div className="flex flex-col gap-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted">Секрет КОМТЕТ</p>
            <p className="text-xs leading-relaxed text-muted">
              shopId / secretKey / queueId хранятся в зашифрованном виде. После сохранения значение не отображается.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setSecretError(null)
                  setSecretDialogOpen(true)
                }}
                disabled={!canManage}
              >
                <KeyRound aria-hidden="true" />
                {secretConfigured ? 'Изменить секрет' : 'Настроить секрет'}
              </Button>
              {secretConfigured ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setDeleteOpen(true)}
                  disabled={!canManage || secretBusy}
                >
                  <Trash2 aria-hidden="true" />
                  Удалить секрет
                </Button>
              ) : null}
            </div>
            {secretError ? <Status kind="error" compact title="Секрет не удалён" description={secretError} /> : null}
          </div>

          <div className="flex flex-col gap-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted">Доступ к очереди КОМТЕТ</p>
            <p className="text-xs leading-relaxed text-muted">
              Read-only проверка: GET очереди, без отправки чеков. «Доступ есть» — только когда КОМТЕТ подтвердил.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" size="sm" onClick={runCheck} loading={checking} loadingLabel="Проверяем">
                <PlugZap aria-hidden="true" />
                Проверить доступ
              </Button>
              {checkedAt ? <span className="text-xs text-muted">проверено {formatShortDateTime(checkedAt)}</span> : null}
            </div>
            {checkError ? <Status kind="error" compact title="Проверка не выполнена" description={checkError} /> : null}
            {statusMeta ? (
              <p className="text-xs leading-relaxed text-muted">
                <Badge tone={TONE_BADGE[statusMeta.tone]} dot>
                  {statusMeta.label}
                </Badge>{' '}
                {checkResult?.reason ?? checkReason ?? statusMeta.description}
                {checkResult?.queueId ? ` · queueId: ${checkResult.queueId}` : ''}
              </p>
            ) : null}
            {checkResult?.status === 'error' && (checkResult.httpStatus || checkResult.errorCode) ? (
              <p className="font-mono text-[11px] text-muted">
                {checkResult.errorCode ?? 'error'}
                {checkResult.httpStatus ? ` · HTTP ${checkResult.httpStatus}` : ''}
              </p>
            ) : null}
          </div>
        </div>

        <div className="rounded-md border border-info/25 bg-info-soft/40 px-3 py-2 text-xs leading-relaxed text-muted">
          «Подключено» не подменяется: даже с сохранённым секретом интеграция остаётся без статуса «готов», пока проверка
          доступа не вернёт <span className="font-mono">ready</span>. Отправка чека в этой волне недоступна.
        </div>
      </CardContent>

      <SupplierSecretDialog
        open={secretDialogOpen}
        onOpenChange={(open) => {
          if (!open) setSecretDialogOpen(false)
        }}
        definition={komtetSecretDefinition()}
        onSubmit={saveSecret}
        onSaved={handleSecretSaved}
      />

      <Modal
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title="Удалить секрет КОМТЕТ?"
        description="Без секрета проверка доступа вернёт blocked_external, а предпросмотр чека покажет «фискальный контур не настроен»."
        footer={
          <>
            <Dialog.Close asChild>
              <Button variant="ghost" disabled={secretBusy}>
                Отмена
              </Button>
            </Dialog.Close>
            <Button variant="danger" onClick={() => void deleteSecret()} loading={secretBusy} loadingLabel="Удаляем секрет">
              <Trash2 aria-hidden="true" />
              Удалить секрет
            </Button>
          </>
        }
      >
        <p className="text-sm text-muted">
          Значение секрета сервер в открытом виде не хранит — восстановить нельзя, только задать заново.
        </p>
      </Modal>
    </Card>
  )
}
