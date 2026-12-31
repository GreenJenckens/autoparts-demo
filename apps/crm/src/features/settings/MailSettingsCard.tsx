import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, Status } from '@autopartsdemo/ui'
import { Mail, RefreshCw, Send, Save } from 'lucide-react'
import { useEffect, useState } from 'react'

import { describeMailError, type MailSettingsDto } from '../../lib/mail-api'
import { formatShortDateTime } from '../../lib/format'
import { useSession } from '../../lib/session'
import {
  useMailSettingsQuery,
  useSaveMailSettingsMutation,
  useTestMailMutation,
} from './mail-queries'

interface MailForm {
  host: string
  port: string
  secure: boolean
  user: string
  password: string
  from: string
  fromName: string
}

const EMPTY_FORM: MailForm = { host: '', port: '465', secure: true, user: '', password: '', from: '', fromName: '' }

function settingsToForm(settings: MailSettingsDto | null): MailForm {
  if (!settings) return EMPTY_FORM
  return {
    host: settings.host,
    port: String(settings.port || 465),
    secure: settings.secure,
    user: settings.user,
    password: '',
    from: settings.from,
    fromName: settings.fromName,
  }
}

function FieldError({ message }: { message: string | undefined }) {
  if (!message) return null
  return <span role="alert" className="text-xs font-medium text-danger">{message}</span>
}

/** SMTP-карточка в Настройки → Интеграции (owner-only settings:manage). */
export function MailSettingsCard() {
  const session = useSession()
  const role = session.status === 'authenticated' ? session.user.role : null
  const canManage = role === 'owner'
  const settingsQuery = useMailSettingsQuery(canManage)
  const saveSettings = useSaveMailSettingsMutation()
  const testMail = useTestMailMutation()

  const [form, setForm] = useState<MailForm>(EMPTY_FORM)
  const [errors, setErrors] = useState<Partial<Record<keyof MailForm, string>>>({})
  const [saveError, setSaveError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [testTo, setTestTo] = useState('')
  const [testError, setTestError] = useState<string | null>(null)

  const settings = settingsQuery.data ?? null

  useEffect(() => {
    if (!settingsQuery.isSuccess) return
    setForm(settingsToForm(settings))
    setTestTo(settings?.from ?? '')
    setErrors({})
    setSaveError(null)
  }, [settings, settingsQuery.isSuccess])

  function update<K extends keyof MailForm>(key: K, value: MailForm[K]): void {
    setForm((current) => ({ ...current, [key]: value }))
    setErrors((current) => {
      if (!(key in current)) return current
      const next = { ...current }
      delete next[key]
      return next
    })
  }

  function validate(): { ok: boolean; payload?: { host: string; port: number; secure: boolean; user: string; password?: string; from: string; fromName: string } } {
    const next: Partial<Record<keyof MailForm, string>> = {}
    if (form.host.trim().length === 0) next.host = 'Укажите SMTP-хост'
    if (form.port.trim().length === 0) next.port = 'Укажите порт'
    if (!/^\d{1,5}$/u.test(form.port.trim())) next.port = 'Порт — целое число 1..65535'
    else if (Number(form.port) < 1 || Number(form.port) > 65_535) next.port = 'Порт — 1..65535'
    if (form.user.trim().length === 0) next.user = 'Укажите SMTP-пользователя'
    if (form.from.trim().length === 0) next.from = 'Укажите адрес отправителя'
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(form.from.trim())) next.from = 'Некорректный email отправителя'
    if (form.fromName.trim().length === 0) next.fromName = 'Укажите имя отправителя'
    if (!settings?.passwordSet && form.password.length === 0) next.password = 'Укажите пароль приложения'
    setErrors(next)
    if (Object.keys(next).length > 0) return { ok: false }
    return {
      ok: true,
      payload: {
        host: form.host.trim(),
        port: Number(form.port),
        secure: form.secure,
        user: form.user.trim(),
        ...(form.password.length > 0 ? { password: form.password } : {}),
        from: form.from.trim(),
        fromName: form.fromName.trim(),
      },
    }
  }

  function save(): void {
    setSaveError(null)
    setNotice(null)
    const validation = validate()
    if (!validation.ok || !validation.payload) return
    saveSettings
      .mutateAsync(validation.payload)
      .then((saved) => {
        setForm(settingsToForm(saved))
        setTestTo(saved.from)
        setNotice('Настройки почты сохранены. Пароль не возвращается сервером.')
      })
      .catch((error: unknown) => setSaveError(describeMailError(error)))
  }

  function sendTest(): void {
    setTestError(null)
    setNotice(null)
    testMail
      .mutateAsync(testTo.trim() || undefined)
      .then(() => setNotice(`Тестовое письмо отправлено на ${testTo.trim() || settings?.from || form.from}.`))
      .catch((error: unknown) => setTestError(describeMailError(error)))
  }

  if (!session.status || role === null) return null
  if (!canManage) {
    return (
      <Card>
        <CardHeader><CardTitle as="h3">Почта</CardTitle></CardHeader>
        <CardContent><Status kind="info" compact title="Нет доступа" description="Настройки почты доступны только владельцу (settings:manage)." /></CardContent>
      </Card>
    )
  }
  if (settingsQuery.isPending) {
    return <Card><CardContent><p className="py-6 text-sm text-muted">Загружаем настройки почты…</p></CardContent></Card>
  }
  if (settingsQuery.error) {
    return (
      <Card>
        <CardHeader><CardTitle as="h3">Почта</CardTitle></CardHeader>
        <CardContent>
          <Status kind="error" compact title="Настройки почты не загружены" description={describeMailError(settingsQuery.error)} actions={<Button variant="secondary" size="sm" onClick={() => void settingsQuery.refetch()}>Повторить</Button>} />
        </CardContent>
      </Card>
    )
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-muted">
            <Mail aria-hidden="true" className="size-4" />
            <CardTitle as="h3">Почта</CardTitle>
            <Badge tone="outline">SMTP</Badge>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone={settings?.configured ? 'success' : 'warning'} dot>{settings?.configured ? 'настроена' : 'не настроена'}</Badge>
            <Badge tone={settings?.passwordSet ? 'success' : 'neutral'} dot>{settings?.passwordSet ? 'пароль задан' : 'пароль не задан'}</Badge>
            {settings?.updatedAt ? <span className="text-[11px] text-muted">обновлено {formatShortDateTime(settings.updatedAt)}</span> : null}
          </div>
        </div>
        <CardDescription>
          SMTP для приглашений, сброса пароля и тестовых писем. Пароль write-only: после сохранения сервер его не возвращает.
          Письма отправляются от имени из поля «From»; приглашения/сброс при ошибке остаются доступны ручной ссылкой.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {settings && !settings.configured ? (
          <p className="rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-xs text-warning">
            Почта не настроена: приглашения и сброс пароля будут показаны одноразовой ссылкой для ручной передачи.
          </p>
        ) : null}
        {notice ? <p role="status" className="rounded-md border border-success/25 bg-success-soft px-3 py-2 text-sm text-success">{notice}</p> : null}
        {saveError ? <Status kind="error" compact title="Настройки почты не сохранены" description={saveError} /> : null}

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            SMTP-хост
            <Input value={form.host} onChange={(event) => update('host', event.target.value)} placeholder="smtp.mail.ru" invalid={Boolean(errors.host)} aria-label="SMTP-хост" />
            <FieldError message={errors.host} />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            Порт
            <Input inputMode="numeric" value={form.port} onChange={(event) => update('port', event.target.value)} invalid={Boolean(errors.port)} aria-label="SMTP-порт" />
            <FieldError message={errors.port} />
          </label>
          <label className="flex items-center gap-2 rounded-md border border-border bg-surface px-3 py-2.5 text-sm text-text">
            <input type="checkbox" className="size-4 accent-accent" checked={form.secure} onChange={(event) => update('secure', event.target.checked)} aria-label="SMTP TLS/SSL" />
            TLS/SSL (secure)
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            SMTP-пользователь
            <Input value={form.user} onChange={(event) => update('user', event.target.value)} autoComplete="off" invalid={Boolean(errors.user)} aria-label="SMTP-пользователь" />
            <FieldError message={errors.user} />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            Пароль приложения
            <Input type="password" value={form.password} onChange={(event) => update('password', event.target.value)} placeholder={settings?.passwordSet ? 'не менять' : 'пароль приложения'} autoComplete="new-password" invalid={Boolean(errors.password)} aria-label="Пароль приложения SMTP" />
            <FieldError message={errors.password} />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            From (email)
            <Input type="email" value={form.from} onChange={(event) => update('from', event.target.value)} invalid={Boolean(errors.from)} aria-label="Email отправителя" />
            <FieldError message={errors.from} />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            Имя отправителя
            <Input value={form.fromName} onChange={(event) => update('fromName', event.target.value)} invalid={Boolean(errors.fromName)} aria-label="Имя отправителя" />
            <FieldError message={errors.fromName} />
          </label>
        </div>

        <p className="text-xs text-muted">Письма уходят с {form.from.trim() ? `${form.fromName.trim() || 'без имени'} <${form.from.trim()}>` : '— укажите From —'}.</p>

        <div className="flex flex-wrap items-end gap-2">
          <Button onClick={save} loading={saveSettings.isPending} loadingLabel="Сохраняем">
            <Save aria-hidden="true" />
            Сохранить
          </Button>
          <Button variant="secondary" onClick={() => void settingsQuery.refetch()} loading={settingsQuery.isFetching} loadingLabel="Обновляем" aria-label="Обновить настройки почты">
            <RefreshCw aria-hidden="true" />
          </Button>
        </div>

        <div className="rounded-md border border-border bg-surface-2/40 p-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted">Проверка отправки</p>
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <label className="flex min-w-48 flex-1 flex-col gap-1 text-xs font-medium text-muted">
              Получатель тестового письма (по умолчанию From)
              <Input type="email" value={testTo} onChange={(event) => setTestTo(event.target.value)} placeholder={form.from || 'email'} aria-label="Получатель тестового письма" />
            </label>
            <Button variant="secondary" onClick={sendTest} loading={testMail.isPending} loadingLabel="Отправляем" disabled={!settings?.configured} title={settings?.configured ? 'Отправить тестовое письмо' : 'Сначала сохраните настройки почты'}>
              <Send aria-hidden="true" />
              Отправить тестовое письмо
            </Button>
          </div>
          {testError ? <div className="mt-2"><Status kind="error" compact title="Тестовое письмо не отправлено" description={testError} /></div> : null}
          {!settings?.configured ? <p className="mt-2 text-[11px] text-muted">Тест станет доступен после сохранения настроек.</p> : null}
        </div>
      </CardContent>
    </Card>
  )
}
