import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, Status } from '@autopartsdemo/ui'
import * as Dialog from '@radix-ui/react-dialog'
import { Download, Inbox, Mail, RefreshCw, ShieldAlert, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'

import { ApiError } from '../../lib/api'
import type { MailCheckResponseDto, MailEventDto, MailPollSummaryDto } from '../../lib/price-mail-api'
import { downloadMailEventEml, describePriceMailError } from '../../lib/price-mail-api'
import {
  MAX_MAIL_POLL_LIMIT,
  MAIL_CHECK_META,
  MAIL_EVENT_STATUSES,
  MAIL_FILTER_HELP,
  MAIL_NO_AUTO_APPLY_NOTE,
  MAIL_POLL_META,
  MAIL_PROVIDER_LABELS,
  MAIL_EVENT_STATUS_META,
  clampPollLimit,
  driverStatusView,
  emptyPriceMailForm,
  eventsTotalPages,
  mailboxToForm,
  mailEventStatusMeta,
  pollSummaryText,
  splitSenderFilters,
  validatePriceMailForm,
  type PriceMailForm,
} from '../../lib/price-mail-model'
import { formatShortDateTime } from '../../lib/format'
import type { Role } from '../../lib/rbac'
import { useSession } from '../../lib/session'
import { usePriceSourcesQuery } from './prices-queries'
import {
  useCheckMailboxMutation,
  useDeleteMailboxPasswordMutation,
  useMailEventsQuery,
  useMailboxSettingsQuery,
  usePollMailboxMutation,
  useSaveMailboxSettingsMutation,
} from './price-mail-queries'
import { Modal } from '../orders/OrderDialogs'

const selectClass =
  'h-11 w-full rounded-md border border-border-strong bg-surface px-3 text-sm text-text ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-bg'
const textareaClass =
  'min-h-[64px] w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-text ' +
  'placeholder:text-muted/75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-bg'

const EVENT_PAGE_SIZE = 10

function FieldError({ message }: { message: string | undefined }) {
  if (!message) return null
  return (
    <span role="alert" className="text-xs font-medium text-danger">
      {message}
    </span>
  )
}

async function saveEmlFile(event: MailEventDto): Promise<void> {
  const file = await downloadMailEventEml(event.id)
  const filename = file.filename ?? `price-mail-${event.uid || event.id}.eml`
  const url = URL.createObjectURL(file.blob)
  try {
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    document.body.appendChild(link)
    link.click()
    link.remove()
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
  }
}

/**
 * «Почта прайсов» (10F2): настройки ящика, write-only пароль, check/poll,
 * журнал писем и owner-only .eml. Реальный IMAP честно blocked_external;
 * почта не активирует версии автоматически.
 */
export function PriceMailCard() {
  const session = useSession()
  const role: Role | null = session.status === 'authenticated' ? session.user.role : null
  const mailboxQuery = useMailboxSettingsQuery()
  const sourcesQuery = usePriceSourcesQuery()
  const saveMutation = useSaveMailboxSettingsMutation()
  const deletePasswordMutation = useDeleteMailboxPasswordMutation()
  const checkMutation = useCheckMailboxMutation()
  const pollMutation = usePollMailboxMutation()

  const [form, setForm] = useState<PriceMailForm>(emptyPriceMailForm)
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<keyof PriceMailForm, string>>>({})
  const [saveError, setSaveError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [checkResult, setCheckResult] = useState<MailCheckResponseDto | null>(null)
  const [checkError, setCheckError] = useState<string | null>(null)
  const [pollSummary, setPollSummary] = useState<MailPollSummaryDto | null>(null)
  const [pollError, setPollError] = useState<string | null>(null)
  const [pollLimit, setPollLimit] = useState('20')
  const [pollLimitError, setPollLimitError] = useState<string | null>(null)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [journalStatus, setJournalStatus] = useState<'all' | (typeof MAIL_EVENT_STATUSES)[number]>('all')
  const [journalPage, setJournalPage] = useState(0)
  const [downloadingId, setDownloadingId] = useState<string | null>(null)
  const [downloadError, setDownloadError] = useState<string | null>(null)

  const mailbox = mailboxQuery.data ?? null
  const eventsQuery = useMailEventsQuery({
    ...(journalStatus === 'all' ? {} : { status: journalStatus }),
    limit: EVENT_PAGE_SIZE,
    offset: journalPage * EVENT_PAGE_SIZE,
  })
  const events = eventsQuery.data?.items ?? []
  const total = eventsQuery.data?.total ?? 0
  const pages = eventsTotalPages(total, EVENT_PAGE_SIZE)
  const driver = driverStatusView(mailbox)
  const sourceOptions = useMemo(
    () => (sourcesQuery.data ?? []).map((source) => ({ id: source.id, label: source.name })),
    [sourcesQuery.data],
  )

  useEffect(() => {
    if (!mailboxQuery.isSuccess) return
    setForm(mailbox ? mailboxToForm(mailbox) : emptyPriceMailForm())
    setFieldErrors({})
  }, [mailbox, mailboxQuery.isSuccess])

  function update<K extends keyof PriceMailForm>(key: K, value: PriceMailForm[K]): void {
    setForm((current) => ({ ...current, [key]: value }))
    setFieldErrors((current) => {
      if (!(key in current)) return current
      const next = { ...current }
      delete next[key]
      return next
    })
  }

  function save(): void {
    setSaveError(null)
    setNotice(null)
    const validation = validatePriceMailForm(form)
    if (!validation.ok || !validation.payload) {
      setFieldErrors(validation.errors)
      return
    }
    setFieldErrors({})
    saveMutation
      .mutateAsync(validation.payload)
      .then((saved) => {
        setForm(mailboxToForm(saved))
        setNotice(
          saved.secretConfigured
            ? 'Настройки почты сохранены. Пароль приложения записан (значение не отображается).'
            : 'Настройки почты сохранены. Пароль приложения не задан.',
        )
        setCheckResult(null)
      })
      .catch((error: unknown) => {
        setSaveError(describePriceMailError(error))
        if (error instanceof ApiError && error.code === 'SECRETS_KEY_MISSING') {
          setNotice(null)
        }
      })
  }

  function runCheck(): void {
    setCheckError(null)
    setCheckResult(null)
    setNotice(null)
    checkMutation
      .mutateAsync()
      .then((result) => {
        setCheckResult(result)
        if (result.status === 'blocked_external') {
          setNotice(`Проверка: blocked_external — ${result.reason ?? 'IMAP-драйвер не установлен'}. Фейкового «подключено» нет.`)
        } else if (result.status === 'connected') {
          setNotice('Проверка: подключено (read-only IMAP). Письма не импортировались.')
        }
      })
      .catch((error: unknown) => setCheckError(describePriceMailError(error)))
  }

  function runPoll(): void {
    const limit = clampPollLimit(pollLimit)
    if (limit === null) {
      setPollLimitError(`Лимит poll: целое число от 1 до ${MAX_MAIL_POLL_LIMIT}`)
      return
    }
    setPollLimitError(null)
    setPollError(null)
    setPollSummary(null)
    setNotice(null)
    pollMutation
      .mutateAsync(limit)
      .then((summary) => {
        setPollSummary(summary)
        if (summary.status === 'blocked_external') {
          setNotice(`Poll: blocked_external — ${summary.reason ?? 'IMAP-драйвер не установлен'}. Писем не обработано.`)
        }
      })
      .catch((error: unknown) => setPollError(describePriceMailError(error)))
  }

  function deletePassword(): void {
    setSaveError(null)
    deletePasswordMutation
      .mutateAsync()
      .then(() => {
        setDeleteOpen(false)
        setNotice('Пароль приложения удалён. Проверка/получение писем будут недоступны до сохранения нового пароля.')
      })
      .catch((error: unknown) => setSaveError(describePriceMailError(error)))
  }

  function downloadEml(event: MailEventDto): void {
    setDownloadError(null)
    setDownloadingId(event.id)
    saveEmlFile(event)
      .catch((error: unknown) => setDownloadError(describePriceMailError(error)))
      .finally(() => setDownloadingId(null))
  }

  if (!session.status || role === null) return null
  if (role !== 'owner') {
    return (
      <Card>
        <CardHeader>
          <CardTitle as="h3">Почта прайсов</CardTitle>
        </CardHeader>
        <CardContent>
          <Status kind="warning" compact title="Нет доступа" description="Почта прайсов доступна только владельцу (settings:manage)." />
        </CardContent>
      </Card>
    )
  }

  if (mailboxQuery.isPending) {
    return (
      <Card aria-busy="true">
        <CardHeader>
          <CardTitle as="h3">Почта прайсов</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted">Загружаем настройки почты…</p>
        </CardContent>
      </Card>
    )
  }

  if (mailboxQuery.error) {
    return (
      <Card>
        <CardHeader>
          <CardTitle as="h3">Почта прайсов</CardTitle>
        </CardHeader>
        <CardContent>
          <Status
            kind="error"
            compact
            title="Настройки почты не загружены"
            description={describePriceMailError(mailboxQuery.error)}
            actions={
              <Button variant="secondary" size="sm" onClick={() => void mailboxQuery.refetch()}>
                Повторить
              </Button>
            }
          />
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
            <CardTitle as="h3">Почта прайсов</CardTitle>
            <Badge tone="outline">10F2</Badge>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone={mailbox ? (mailbox.secretConfigured ? 'success' : 'warning') : 'neutral'} dot>
              {mailbox ? (mailbox.secretConfigured ? 'пароль настроен' : 'пароль не настроен') : 'ящик не настроен'}
            </Badge>
            <Badge tone={driver.tone} dot>
              {driver.label}
            </Badge>
          </div>
        </div>
        <CardDescription>
          Приём прайсов с отдельного ящика (Mail.ru/Яндекс/Gmail) вручную. Read-only IMAP, литеральные фильтры
          с `*`, журнал писем. Почта не активирует версии прайсов автоматически.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {notice ? (
          <p role="status" className="rounded-md border border-success/25 bg-success-soft px-3 py-2 text-sm text-success">
            {notice}
          </p>
        ) : null}
        {saveError ? <Status kind="error" compact title="Настройки почты не сохранены" description={saveError} /> : null}
        {!driver.available ? (
          <div className="rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-xs leading-relaxed text-warning" role="status">
            <ShieldAlert aria-hidden="true" className="mr-1 inline size-3.5" />
            Драйвер почты: <span className="font-mono">blocked_external</span> — {driver.reason ?? 'IMAP-драйвер не установлен'}.
            «Подключено» не показывается, письма не забираются; проверка честно вернёт причину.
          </div>
        ) : null}

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            Провайдер
            <select className={selectClass} value={form.provider} onChange={(event) => update('provider', event.target.value as PriceMailForm['provider'])} aria-label="Провайдер почты">
              {Object.entries(MAIL_PROVIDER_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            <span>
              Email ящика <span className="text-danger">*</span>
            </span>
            <Input name="mailEmail" type="email" value={form.email} onChange={(event) => update('email', event.target.value)} invalid={Boolean(fieldErrors.email)} aria-label="Email ящика прайсов" />
            <FieldError message={fieldErrors.email} />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted sm:col-span-2">
            <span>
              Отправители (по одному в строке или через запятую; литералы, `*` — wildcard){' '}
              <span className="text-danger">*</span>
            </span>
            <textarea className={textareaClass} value={form.senderFilters} onChange={(event) => update('senderFilters', event.target.value)} placeholder="fixture-418@example.test\n*@tiss.ru" aria-label="Отправители почты прайсов" />
            <FieldError message={fieldErrors.senderFilters} />
            <span className="text-[11px] text-muted">{MAIL_FILTER_HELP}</span>
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            <span>
              Фильтр темы <span className="text-danger">*</span>
            </span>
            <Input name="mailSubject" value={form.subjectFilter} onChange={(event) => update('subjectFilter', event.target.value)} placeholder="*прайс*" invalid={Boolean(fieldErrors.subjectFilter)} aria-label="Фильтр темы письма" />
            <FieldError message={fieldErrors.subjectFilter} />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            <span>
              Фильтр имени вложения <span className="text-danger">*</span>
            </span>
            <Input name="mailFilename" value={form.filenameFilter} onChange={(event) => update('filenameFilter', event.target.value)} placeholder="*.csv" invalid={Boolean(fieldErrors.filenameFilter)} aria-label="Фильтр имени вложения" />
            <FieldError message={fieldErrors.filenameFilter} />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            Источник прайса (опционально)
            <select className={selectClass} value={form.sourceId} onChange={(event) => update('sourceId', event.target.value)} aria-label="Источник прайса для почты">
              <option value="">Не привязывать</option>
              {sourceOptions.map((source) => (
                <option key={source.id} value={source.id}>
                  {source.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            Пароль приложения (write-only)
            <Input
              name="mailPassword"
              type="password"
              autoComplete="new-password"
              value={form.password}
              onChange={(event) => update('password', event.target.value)}
              placeholder={mailbox?.secretConfigured ? 'Настроен — оставьте пустым' : 'Пароль приложения'}
              invalid={Boolean(fieldErrors.password)}
              aria-label="Пароль приложения почты"
            />
            <FieldError message={fieldErrors.password} />
            <span className="text-[11px] text-muted">После сохранения значение не отображается. Пустое поле = не менять.</span>
          </label>
          <label className="flex items-center gap-2 self-end rounded-md border border-border bg-surface px-3 py-2.5 text-sm text-text">
            <input type="checkbox" className="size-4 accent-accent" checked={form.enabled} onChange={(event) => update('enabled', event.target.checked)} aria-label="Почта прайсов включена" />
            Приём почты включён
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={save} loading={saveMutation.isPending} loadingLabel="Сохраняем почту">
            Сохранить
          </Button>
          {mailbox?.secretConfigured ? (
            <Button variant="ghost" size="sm" onClick={() => setDeleteOpen(true)} disabled={deletePasswordMutation.isPending}>
              <Trash2 aria-hidden="true" />
              Удалить пароль
            </Button>
          ) : null}
          <Button variant="secondary" size="sm" onClick={runCheck} loading={checkMutation.isPending} loadingLabel="Проверяем">
            Проверить подключение
          </Button>
          <Button variant="secondary" size="sm" onClick={runPoll} loading={pollMutation.isPending} loadingLabel="Забираем письма" title="Ручной poll: read-only IMAP">
            <Inbox aria-hidden="true" />
            Забрать письма сейчас
          </Button>
          <label className="flex items-center gap-2 text-xs text-muted">
            Лимит писем
            <Input name="pollLimit" inputMode="numeric" value={pollLimit} onChange={(event) => setPollLimit(event.target.value)} className="h-9 w-20" aria-label="Лимит писем для poll" />
            {pollLimitError ? <span role="alert" className="text-xs text-danger">{pollLimitError}</span> : null}
          </label>
        </div>

        {checkError ? <Status kind="error" compact title="Проверка не выполнена" description={checkError} /> : null}
        {checkResult ? (
          <div className="rounded-md border border-border bg-surface-2/40 px-3 py-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={MAIL_CHECK_META[checkResult.status].tone} dot>
                {MAIL_CHECK_META[checkResult.status].label}
              </Badge>
              {checkResult.reason ? <span className="text-warning">{checkResult.reason}</span> : null}
              {checkResult.checkedAt ? <span className="text-muted">проверено {formatShortDateTime(checkResult.checkedAt)}</span> : null}
            </div>
            <p className="mt-1 text-muted">Проверка read-only: письма не импортируются и не активируют версии.</p>
          </div>
        ) : null}
        {pollError ? <Status kind="error" compact title="Poll не выполнен" description={pollError} /> : null}
        {pollSummary ? (
          <div className="rounded-md border border-border bg-surface-2/40 px-3 py-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={MAIL_POLL_META[pollSummary.status].tone} dot>
                {MAIL_POLL_META[pollSummary.status].label}
              </Badge>
              {pollSummary.reason ? <span className="text-warning">{pollSummary.reason}</span> : null}
              {pollSummary.uidValidityChanged ? <Badge tone="warning">UIDVALIDITY изменился</Badge> : null}
            </div>
            <p className="mt-1 text-muted">{pollSummaryText(pollSummary)}</p>
          </div>
        ) : null}

        <div className="border-t border-border pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-muted">
              <Mail aria-hidden="true" className="size-4" />
              <p className="text-sm font-semibold text-text">Журнал писем</p>
              <Badge tone="neutral" dot>
                {total} событий
              </Badge>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <select
                className="h-9 rounded-md border border-border-strong bg-surface px-2 text-xs text-text"
                value={journalStatus}
                onChange={(event) => {
                  setJournalPage(0)
                  setJournalStatus(event.target.value as typeof journalStatus)
                }}
                aria-label="Фильтр журнала почты"
              >
                <option value="all">Все статусы</option>
                {Object.entries(MAIL_EVENT_STATUS_META).map(([status, meta]) => (
                  <option key={status} value={status}>
                    {meta.label}
                  </option>
                ))}
              </select>
              <Button variant="ghost" size="sm" onClick={() => void eventsQuery.refetch()} loading={eventsQuery.isFetching} loadingLabel="Обновляем" aria-label="Обновить журнал почты">
                <RefreshCw aria-hidden="true" />
              </Button>
            </div>
          </div>

          {downloadError ? (
            <div className="mt-2">
              <Status kind="error" compact title=".eml не скачан" description={downloadError} />
            </div>
          ) : null}

          {eventsQuery.isPending ? (
            <p className="mt-2 text-sm text-muted">Загружаем журнал…</p>
          ) : eventsQuery.error ? (
            <div className="mt-2">
              <Status kind="error" compact title="Журнал не загружен" description={describePriceMailError(eventsQuery.error)} />
            </div>
          ) : events.length === 0 ? (
            <p className="mt-2 rounded-md border border-border bg-surface-2/40 px-3 py-2 text-xs text-muted">
              {journalStatus === 'all' ? 'Журнал пуст: писем ещё не забирали.' : 'По выбранному статусу событий нет.'}
            </p>
          ) : (
            <ul className="mt-2 flex flex-col gap-1.5" aria-label="Журнал писем прайсов">
              {events.map((event) => {
                const meta = mailEventStatusMeta(event.status)
                return (
                  <li key={event.id} className="rounded border border-border bg-surface px-2.5 py-2">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge tone={meta.tone} dot>
                            {meta.label}
                          </Badge>
                          <span className="truncate text-sm font-medium text-text">{event.subject || '(без темы)'}</span>
                          <span className="text-[11px] text-muted">{formatShortDateTime(event.receivedAt)}</span>
                        </div>
                        <p className="mt-0.5 text-[11px] text-muted">
                          от {event.from}
                          {event.filename ? ` · ${event.filename}` : ''}
                          {event.uid ? ` · UID ${event.uid}` : ''}
                        </p>
                        {event.errorMessage ? <p className="mt-0.5 text-[11px] text-danger">{event.errorMessage}</p> : null}
                      </div>
                      {event.hasEml ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => downloadEml(event)}
                          loading={downloadingId === event.id}
                          loadingLabel="Скачиваем"
                          title="Скачать исходное письмо .eml (только владелец)"
                        >
                          <Download aria-hidden="true" />
                          Скачать .eml
                        </Button>
                      ) : null}
                    </div>
                  </li>
                )
              })}
            </ul>
          )}

          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] text-muted">
              {total === 0 ? 'нет записей' : `стр. ${journalPage + 1} из ${Math.max(1, pages)} · всего ${total}`}
            </span>
            <div className="flex gap-1.5">
              <Button variant="ghost" size="sm" disabled={journalPage === 0 || eventsQuery.isFetching} onClick={() => setJournalPage((page) => Math.max(0, page - 1))}>
                Назад
              </Button>
              <Button variant="ghost" size="sm" disabled={journalPage + 1 >= pages || eventsQuery.isFetching} onClick={() => setJournalPage((page) => page + 1)}>
                Вперёд
              </Button>
            </div>
          </div>
        </div>

        <p className="text-xs leading-relaxed text-muted">{MAIL_NO_AUTO_APPLY_NOTE}</p>
      </CardContent>

      <Modal
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title="Удалить пароль приложения?"
        description="Пароль удаляется безвозвратно. Проверка подключения и получение писем будут недоступны до сохранения нового пароля."
        footer={
          <>
            <Dialog.Close asChild>
              <Button variant="ghost">Отмена</Button>
            </Dialog.Close>
            <Button variant="danger" onClick={deletePassword} loading={deletePasswordMutation.isPending} loadingLabel="Удаляем">
              <Trash2 aria-hidden="true" />
              Удалить пароль
            </Button>
          </>
        }
      >
        <p className="text-sm text-muted">Настройки ящика (email/фильтры) останутся без изменений.</p>
      </Modal>
    </Card>
  )
}

void splitSenderFilters
