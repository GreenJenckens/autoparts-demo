import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, Status } from '@autopartsdemo/ui'
import * as Dialog from '@radix-ui/react-dialog'
import { Image, PlugZap, ShieldCheck, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'

import { ApiError } from '../../lib/api'
import { describePhotoError } from '../../lib/photo-library-api'
import type { PhotoCheckResultDto } from '../../lib/photo-library-api'
import {
  PHOTO_PRIVATE_PROXY_NOTE,
  canManagePhotoSettings,
  emptyPhotoSettingsForm,
  normalizePhotoOrigin,
  photoSettingsToForm,
  photoStatusMeta,
  validatePhotoSettingsForm,
  type PhotoSettingsForm,
} from '../../lib/photo-library-model'
import { formatShortDateTime } from '../../lib/format'
import { useSession } from '../../lib/session'
import { Modal } from '../orders/OrderDialogs'
import {
  useCheckPhotoSettingsMutation,
  useDeletePhotoApiKeyMutation,
  usePhotoSettingsQuery,
  useSavePhotoSettingsMutation,
} from './photo-library-queries'

function FieldError({ message }: { message: string | undefined }) {
  if (!message) return null
  return <span role="alert" className="text-xs font-medium text-danger">{message}</span>
}

/** 10I1 — фото-сервер в Настройки → Интеграции (owner-only). */
export function PhotoLibraryCard() {
  const session = useSession()
  const role = session.status === 'authenticated' ? session.user.role : null
  const canManage = role !== null && canManagePhotoSettings(role)
  const settingsQuery = usePhotoSettingsQuery(canManage)
  const saveSettings = useSavePhotoSettingsMutation()
  const deleteKey = useDeletePhotoApiKeyMutation()
  const checkSettings = useCheckPhotoSettingsMutation()

  const [form, setForm] = useState<PhotoSettingsForm>(emptyPhotoSettingsForm)
  const [errors, setErrors] = useState<PhotoSettingsForm extends never ? never : { url?: string; apiKey?: string; enabled?: string }>({})
  const [saveError, setSaveError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [checkResult, setCheckResult] = useState<PhotoCheckResultDto | null>(null)
  const [checkError, setCheckError] = useState<string | null>(null)
  const [deleteOpen, setDeleteOpen] = useState(false)

  const settings = settingsQuery.data ?? null
  const allowPrivateOrigin = settings?.allowPrivateOrigin ?? false
  const status = photoStatusMeta(settings?.lastCheckStatus ?? 'not_checked')

  useEffect(() => {
    if (settingsQuery.isSuccess) {
      setForm(photoSettingsToForm(settingsQuery.data ?? null))
      setErrors({})
      setSaveError(null)
    }
  }, [settingsQuery.data, settingsQuery.isSuccess])

  if (!session.status || role === null) return null
  if (!canManage) {
    return (
      <Card>
        <CardHeader><CardTitle as="h3">Фото-сервер</CardTitle></CardHeader>
        <CardContent><Status kind="info" compact title="Нет доступа" description="Настройки фото-сервера доступны владельцу (settings:manage)." /></CardContent>
      </Card>
    )
  }

  if (settingsQuery.isPending) {
    return <Card><CardContent><p className="py-6 text-sm text-muted">Загружаем настройки фото-сервера…</p></CardContent></Card>
  }
  if (settingsQuery.error) {
    return (
      <Card>
        <CardHeader><CardTitle as="h3">Фото-сервер</CardTitle></CardHeader>
        <CardContent>
          <Status kind="error" compact title="Настройки фото-сервера не загружены" description={describePhotoError(settingsQuery.error)} actions={<Button variant="secondary" size="sm" onClick={() => void settingsQuery.refetch()}>Повторить</Button>} />
        </CardContent>
      </Card>
    )
  }

  function update<K extends keyof PhotoSettingsForm>(key: K, value: PhotoSettingsForm[K]): void {
    setForm((current) => ({ ...current, [key]: value }))
    setErrors((current) => {
      if (!(key in current)) return current
      const next = { ...current }
      delete next[key]
      return next
    })
  }

  function save(): void {
    setSaveError(null)
    setNotice(null)
    const validation = validatePhotoSettingsForm(form, allowPrivateOrigin)
    if (!validation.ok || !validation.payload) {
      setErrors(validation.errors)
      return
    }
    setErrors({})
    saveSettings
      .mutateAsync(validation.payload)
      .then((saved) => {
        setForm(photoSettingsToForm(saved))
        setCheckResult(null)
        setNotice(
          saved.url
            ? `Настройки фото-сервера сохранены. ${saved.secretConfigured ? 'API-ключ настроен.' : 'API-ключ не задан — проверка/поиск фото вернут blocked_external.'}`
            : 'Настройки сохранены: URL пуст, фото-сервер честно не подключён.',
        )
      })
      .catch((error: unknown) => setSaveError(describePhotoError(error)))
  }

  function check(): void {
    setCheckError(null)
    setCheckResult(null)
    setNotice(null)
    checkSettings
      .mutateAsync()
      .then((result) => {
        setCheckResult(result)
        if (result.status === 'connected') setNotice('Проверка: connected. Фото доступны только через приватный прокси CRM (publishable=false).')
        else if (result.status === 'blocked_external') setNotice(`Проверка: blocked_external — ${result.reason || 'фото-сервер не подключён'}. Фейкового «подключено» нет.`)
      })
      .catch((error: unknown) => setCheckError(describePhotoError(error)))
  }

  function removeKey(): void {
    deleteKey
      .mutateAsync()
      .then(() => {
        setDeleteOpen(false)
        setForm((current) => ({ ...current, apiKey: '' }))
        setNotice('API-ключ фото-сервера удалён. Поиск/прокси фото будут blocked_external до сохранения нового ключа.')
        void settingsQuery.refetch()
      })
      .catch((error: unknown) => setSaveError(describePhotoError(error)))
  }

  const urlHint = normalizePhotoOrigin(form.url, allowPrivateOrigin) ?? null

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-muted">
            <Image aria-hidden="true" className="size-4" />
            <CardTitle as="h3">Фото-сервер</CardTitle>
            <Badge tone="outline">10I1</Badge>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone={settings?.enabled ? 'success' : 'neutral'} dot>{settings?.enabled ? 'включён' : 'выключен'}</Badge>
            <Badge tone={settings?.secretConfigured ? 'success' : 'warning'} dot>{settings?.secretConfigured ? 'API-ключ настроен' : 'API-ключ не задан'}</Badge>
            <Badge tone={status.tone} dot>{status.label}</Badge>
            <a href="/photo-library" className="rounded-pill border border-border px-2.5 py-1 text-xs font-semibold text-text hover:bg-surface-2">Открыть фотобиблиотеку</a>
          </div>
        </div>
        <CardDescription>
          Внешний фото-сервер: поиск фото по артикулу и приватный image proxy. Фото не публикуются наружу
          (publishable=false) и не подменяются демо-данными. {PHOTO_PRIVATE_PROXY_NOTE}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {notice ? <p role="status" className="rounded-md border border-success/25 bg-success-soft px-3 py-2 text-sm text-success">{notice}</p> : null}
        {saveError ? <Status kind="error" compact title="Настройки фото-сервера не сохранены" description={saveError} /> : null}
        {settings && !settings.enabled ? (
          <p className="rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-xs text-warning">
            Фото-сервер не подключён: включите его и укажите URL/API-ключ. Без ключа поиск фото честно вернёт blocked_external.
          </p>
        ) : null}

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-xs font-medium text-muted sm:col-span-2">
            URL фото-сервера (HTTPS-origin{allowPrivateOrigin ? ' или private HTTP' : ''})
            <Input name="photoUrl" value={form.url} onChange={(event) => update('url', event.target.value)} placeholder={allowPrivateOrigin ? "http://127.0.0.1:55500" : "https://photos.example.invalid"} invalid={Boolean(errors.url)} aria-label="URL фото-сервера" />
            <FieldError message={errors.url} />
            <span className="text-[11px] text-muted">
              {urlHint
                ? `Нормализованный origin: ${urlHint}${allowPrivateOrigin ? ' (private origin разрешён сервером)' : ''}`
                : allowPrivateOrigin
                  ? 'Разрешены HTTPS-origin и http/private origin (RFC1918/loopback/адреса стенда) с портом; без пути/query/учётных данных.'
                  : 'Без пути/query/учётных данных/порта и без IP/localhost. Пусто — фото-сервер не подключён.'}
            </span>
          </label>
          <label className="flex items-start gap-2 rounded-md border border-border bg-surface px-3 py-2 text-xs text-text">
            <input type="checkbox" className="mt-0.5 size-4 accent-accent" checked={form.enabled} onChange={(event) => update('enabled', event.target.checked)} aria-label="Фото-сервер включён" />
            <span>
              Фото-сервер включён (для включения обязателен URL).
              <FieldError message={errors.enabled} />
            </span>
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            API-ключ (write-only)
            <Input name="photoApiKey" type="password" autoComplete="new-password" value={form.apiKey} onChange={(event) => update('apiKey', event.target.value)} placeholder={settings?.secretConfigured ? 'Настроен — оставьте пустым' : 'API-ключ фото-сервера'} invalid={Boolean(errors.apiKey)} aria-label="API-ключ фото-сервера" />
            <FieldError message={errors.apiKey} />
            <span className="text-[11px] text-muted">После сохранения значение не отображается. Пустое поле = не менять.</span>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={save} loading={saveSettings.isPending} loadingLabel="Сохраняем фото-сервер">
            <PlugZap aria-hidden="true" /> Сохранить
          </Button>
          <Button variant="secondary" size="sm" onClick={check} loading={checkSettings.isPending} loadingLabel="Проверяем">
            <ShieldCheck aria-hidden="true" /> Проверить подключение
          </Button>
          {settings?.secretConfigured ? (
            <Button variant="ghost" size="sm" onClick={() => setDeleteOpen(true)} disabled={deleteKey.isPending}>
              <Trash2 aria-hidden="true" /> Удалить API-ключ
            </Button>
          ) : null}
        </div>

        {checkError ? <Status kind="error" compact title="Проверка не выполнена" description={checkError} /> : null}
        {checkResult ? (
          <div className="rounded-md border border-border bg-surface-2/40 px-3 py-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={photoStatusMeta(checkResult.status).tone} dot>{photoStatusMeta(checkResult.status).label}</Badge>
              {checkResult.reason ? <span className="text-warning">{checkResult.reason}</span> : null}
              {checkResult.checkedAt ? <span className="text-muted">проверено {formatShortDateTime(checkResult.checkedAt)}</span> : null}
            </div>
            <p className="mt-1 text-muted">{photoStatusMeta(checkResult.status).description}</p>
          </div>
        ) : null}
        {settings?.lastCheckAt ? (
          <p className="text-[11px] text-muted">
            Последняя проверка: {settings.lastCheckStatus} · {formatShortDateTime(settings.lastCheckAt)}
            {settings.lastError ? ` · ${settings.lastError}` : ''}
          </p>
        ) : null}
      </CardContent>

      <Modal
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title="Удалить API-ключ фото-сервера?"
        description="Ключ удаляется безвозвратно; настройки URL/enabled остаются. Поиск фото и прокси вернут blocked_external до сохранения нового ключа."
        footer={
          <>
            <Dialog.Close asChild><Button variant="ghost" disabled={deleteKey.isPending}>Отмена</Button></Dialog.Close>
            <Button variant="danger" onClick={removeKey} loading={deleteKey.isPending} loadingLabel="Удаляем"><Trash2 aria-hidden="true" /> Удалить ключ</Button>
          </>
        }
      >
        <p className="text-sm text-muted">Публичные ссылки на фото не создаются (publishable=false).</p>
      </Modal>
    </Card>
  )
}
