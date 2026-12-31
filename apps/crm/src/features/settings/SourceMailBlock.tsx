import { Badge, Button, Input, Status } from '@autopartsdemo/ui'
import { Mail, RefreshCw, Save } from 'lucide-react'
import { useState } from 'react'

import { describeApiError, type ApiError } from '../../lib/api'
import type { PriceSourceDto, SourceMailCheckDto } from '../../lib/price-import-api'
import { formatShortDateTime } from '../../lib/format'
import {
  SOURCE_MAIL_HELP,
  SOURCE_MAIL_UNSUPPORTED,
  isSourceMailUnsupported,
  sourceMailPayload,
  sourceMailToForm,
  validateSourceMailForm,
  type SourceMailForm,
} from './source-mail-model'

const textareaClass =
  'min-h-[60px] w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-text ' +
  'placeholder:text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-bg'

function fieldError(message: string | undefined) {
  if (!message) return null
  return <span role="alert" className="text-[11px] font-medium text-danger">{message}</span>
}

export interface SourceMailBlockProps {
  source: PriceSourceDto
  canManage: boolean
  onSave: (source: PriceSourceDto, form: SourceMailForm) => Promise<void>
  onCheck: (source: PriceSourceDto) => Promise<SourceMailCheckDto>
}

/**
 * «Приём по почте» у конкретного источника прайса (task-118).
 * Поля появляются только если сервер отдал channel; старый API честно
 * показывает «не поддерживается» и не рисует фейковых фильтров.
 */
export function SourceMailBlock({ source, canManage, onSave, onCheck }: SourceMailBlockProps) {
  const supported = source.channel !== undefined
  const [form, setForm] = useState<SourceMailForm>(() => sourceMailToForm(source))
  const [errors, setErrors] = useState<Partial<Record<'senders' | 'subjectFilter' | 'filenameFilter', string>>>({})
  const [saving, setSaving] = useState(false)
  const [checking, setChecking] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [checkError, setCheckError] = useState<string | null>(null)
  const [checkResult, setCheckResult] = useState<SourceMailCheckDto | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [unsupported, setUnsupported] = useState(!supported)

  function update<K extends keyof SourceMailForm>(key: K, value: SourceMailForm[K]): void {
    setForm((current) => ({ ...current, [key]: value }))
    setErrors((current) => {
      if (!(key in current)) return current
      const next = { ...current }
      delete next[key as keyof typeof next]
      return next
    })
  }

  async function save(): Promise<void> {
    if (!canManage || !form.enabled) return
    const validation = validateSourceMailForm(form)
    if (!validation.ok) {
      setErrors(validation.errors)
      return
    }
    setErrors({})
    setSaveError(null)
    setNotice(null)
    setSaving(true)
    try {
      await onSave(source, form)
      setNotice('Настройки приёма по почте сохранены. Импорт запускается автоматически после получения файла.')
    } catch (error) {
      const message = describeApiError(error)
      setSaveError(isSourceMailUnsupported(error) ? SOURCE_MAIL_UNSUPPORTED : message)
      if (isSourceMailUnsupported(error)) setUnsupported(true)
    } finally {
      setSaving(false)
    }
  }

  async function check(): Promise<void> {
    if (!canManage || !form.enabled) return
    setCheckError(null)
    setCheckResult(null)
    setChecking(true)
    try {
      setCheckResult(await onCheck(source))
    } catch (error) {
      setCheckError(
        isSourceMailUnsupported(error)
          ? 'Сервер не поддерживает проверку почты для источника — обновите backend CRM.'
          : describeApiError(error),
      )
    } finally {
      setChecking(false)
    }
  }

  return (
    <section className="mt-2 rounded-md border border-border bg-surface-2/30 px-3 py-2.5" aria-label={`Приём по почте ${source.name}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted">
          <Mail aria-hidden="true" className="size-3.5" />
          Приём по почте
        </p>
        {source.channel === 'mail' ? (
          <Badge tone="success" dot>письма принимаются</Badge>
        ) : null}
      </div>

      {unsupported ? (
        <p className="mt-1 rounded-md border border-warning/30 bg-warning-soft px-2.5 py-2 text-xs leading-relaxed text-warning">
          {SOURCE_MAIL_UNSUPPORTED}
        </p>
      ) : (
        <>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            <label className="flex items-center gap-2 rounded-md border border-border bg-surface px-2.5 py-2 text-xs text-text">
              <input
                type="checkbox"
                className="size-4 accent-accent"
                checked={form.enabled}
                disabled={!canManage}
                onChange={(event) => update('enabled', event.target.checked)}
                aria-label={`Принимать прайсы по почте для ${source.name}`}
              />
              Принимать прайсы по почте
            </label>
            <label className="flex items-center gap-2 rounded-md border border-border bg-surface px-2.5 py-2 text-xs text-text">
              <input
                type="checkbox"
                className="size-4 accent-accent"
                checked={form.automaticImport}
                disabled={!canManage || !form.enabled}
                onChange={(event) => update('automaticImport', event.target.checked)}
                aria-label={`Автоимпорт писем для ${source.name}`}
              />
              Автоимпорт после получения письма
            </label>
          </div>

          {form.enabled ? (
            <div className="mt-2 grid gap-2 lg:grid-cols-2">
              <label className="flex flex-col gap-1 text-xs font-medium text-muted lg:col-span-2">
                Отправители (через запятую или с новой строки)
                <textarea
                  className={textareaClass}
                  value={form.senders}
                  disabled={!canManage}
                  onChange={(event) => update('senders', event.target.value)}
                  placeholder="fixture-418@example.test, *@armtek.ru"
                  aria-label="Отправители писем с прайсами"
                />
                {fieldError(errors.senders)}
              </label>
              <label className="flex flex-col gap-1 text-xs font-medium text-muted">
                Тема письма (wildcard *)
                <Input
                  value={form.subjectFilter}
                  disabled={!canManage}
                  onChange={(event) => update('subjectFilter', event.target.value)}
                  placeholder="*прайс*"
                  invalid={Boolean(errors.subjectFilter)}
                  aria-label="Фильтр темы письма"
                />
                {fieldError(errors.subjectFilter)}
              </label>
              <label className="flex flex-col gap-1 text-xs font-medium text-muted">
                Имя вложения (wildcard *)
                <Input
                  value={form.filenameFilter}
                  disabled={!canManage}
                  onChange={(event) => update('filenameFilter', event.target.value)}
                  placeholder="*.xlsx"
                  invalid={Boolean(errors.filenameFilter)}
                  aria-label="Фильтр имени вложения"
                />
                {fieldError(errors.filenameFilter)}
              </label>
            </div>
          ) : (
            <p className="mt-2 text-xs text-muted">Включите приём, чтобы задать отправителей, тему и имя вложения.</p>
          )}

          <p className="mt-2 text-[11px] leading-relaxed text-muted">{SOURCE_MAIL_HELP}</p>

          {source.lastMailAt ? (
            <p className="mt-1 text-[11px] text-muted">Последнее подходящее письмо: {formatShortDateTime(source.lastMailAt)}</p>
          ) : null}

          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              onClick={() => void save()}
              loading={saving}
              loadingLabel="Сохраняем"
              disabled={!canManage || !form.enabled}
            >
              <Save aria-hidden="true" />
              Сохранить приём по почте
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void check()}
              loading={checking}
              loadingLabel="Проверяем"
              disabled={!canManage || !form.enabled || source.channel !== 'mail'}
              title={source.channel !== 'mail' ? 'Сначала включите и сохраните приём по почте' : undefined}
            >
              <RefreshCw aria-hidden="true" />
              Проверить почту
            </Button>
          </div>

          {saveError ? <div className="mt-2"><Status kind="error" compact title="Настройки не сохранены" description={saveError} /></div> : null}
          {checkError ? <div className="mt-2"><Status kind="error" compact title="Почта не проверена" description={checkError} /></div> : null}
          {checkResult ? (
            <div className="mt-2 rounded-md border border-border bg-surface px-2.5 py-2 text-xs text-muted">
              {checkResult.found ? (
                <div className="flex flex-col gap-0.5">
                  <p className="font-medium text-success">Найдено подходящее письмо</p>
                  <p>От: {checkResult.from ?? '—'}</p>
                  <p>Тема: {checkResult.subject ?? '—'}</p>
                  <p>Дата: {checkResult.receivedAt ? formatShortDateTime(checkResult.receivedAt) : '—'}</p>
                  <p>Файл: {checkResult.filename ?? '—'}</p>
                </div>
              ) : (
                <>
                  <p className="font-medium text-text">Подходящих писем нет — импорт не запускался.</p>
                  {checkResult.reason ? <p className="mt-0.5">{checkResult.reason}</p> : null}
                </>
              )}
            </div>
          ) : null}
          {notice ? <p role="status" className="mt-2 rounded-md border border-success/25 bg-success-soft px-2.5 py-2 text-xs text-success">{notice}</p> : null}
        </>
      )}
    </section>
  )
}
