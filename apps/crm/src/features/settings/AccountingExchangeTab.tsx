import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, Status } from '@autopartsdemo/ui'
import { AlertTriangle, Copy, Download, FileJson, RefreshCw, Save } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'

import { ApiError } from '../../lib/api'
import type { AccountingPackageDto } from '../../lib/accounting-api'
import { describeAccountingError } from '../../lib/accounting-api'
import {
  ACCOUNTING_CONFIGURATION_HINTS,
  ACCOUNTING_SOURCE_LABELS,
  accountingStatusView,
  canManageAccounting,
  defaultPeriodDemoCity,
  emptyAccountingForm,
  emptyPeriodWarning,
  limitationsOf,
  packageStateMeta,
  requestIdForPeriod,
  settingsToForm,
  shortHash,
  todayInDemoCity,
  validateAccountingForm,
  validateAccountingPeriod,
  type AccountingForm,
  type PendingRequest,
} from '../../lib/accounting-model'
import { formatShortDateTime } from '../../lib/format'
import { useSession } from '../../lib/session'
import {
  useAccountingContextQuery,
  useCreateAccountingPackageMutation,
  useDownloadAccountingPackageMutation,
  useSaveAccountingSettingsMutation,
} from './accounting-queries'

const selectClass =
  'h-11 w-full rounded-md border border-border-strong bg-surface px-3 text-sm text-text ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-bg'

function FieldError({ message }: { message: string | undefined }) {
  if (!message) return null
  return (
    <span role="alert" className="text-xs font-medium text-danger">
      {message}
    </span>
  )
}

function LimitationsCard({ limitations }: { limitations: readonly string[] }) {
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <AlertTriangle aria-hidden="true" className="size-4 text-warning" />
          <CardTitle as="h3">Ограничения 10H1</CardTitle>
          <Badge tone="warning">1С не подключена</Badge>
          <Badge tone="neutral">taxRegisterStatus=not_confirmed</Badge>
        </div>
        <CardDescription>
          Это внутренняя подготовка JSON для бухгалтера, а не «выгружено в 1С» и не EnterpriseData. Никакого импорта в 1С
          интерфейс не выполняет и не заявляет.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="list-disc space-y-1 pl-5 text-xs leading-relaxed text-muted" aria-label="Ограничения обмена с 1С">
          {limitations.map((limitation) => (
            <li key={limitation}>{limitation}</li>
          ))}
        </ul>
      </CardContent>
    </Card>
  )
}

function PackageCard({
  packageDto,
  onDownload,
  downloading,
}: {
  packageDto: AccountingPackageDto
  onDownload: (packageDto: AccountingPackageDto) => void
  downloading: boolean
}) {
  const meta = packageStateMeta(packageDto.state)
  const [copied, setCopied] = useState(false)
  const emptyWarning = emptyPeriodWarning(packageDto)

  function copyHash(): void {
    void navigator.clipboard?.writeText(packageDto.contentHash)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1_500)
  }

  return (
    <div className="set2-item rounded-md border border-border bg-surface p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone={meta.tone} dot>{meta.label}</Badge>
            <Badge tone="neutral">{eventCountLabel(packageDto.eventCount)}</Badge>
            <span className="text-xs text-muted">
              период {packageDto.from} — {packageDto.to} (Etc/GMT-6, включительно) · создан {formatShortDateTime(packageDto.createdAt)}
            </span>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <code className="break-all text-[10px] text-muted" title={packageDto.contentHash}>sha256: {shortHash(packageDto.contentHash, 24)}</code>
            <Button size="sm" variant="ghost" onClick={copyHash} aria-label={`Скопировать hash пакета ${packageDto.id}`}>
              <Copy aria-hidden="true" className="size-3.5" />
              {copied ? 'Скопировано' : 'Copy hash'}
            </Button>
          </div>
        </div>
        <Button size="sm" variant="secondary" onClick={() => onDownload(packageDto)} loading={downloading} loadingLabel="Скачиваем JSON">
          <Download aria-hidden="true" />
          Скачать JSON
        </Button>
      </div>
      {emptyWarning ? (
        <p className="mt-2 rounded-md border border-warning/30 bg-warning-soft px-2.5 py-1.5 text-[11px] text-warning" role="status">
          {emptyWarning}
        </p>
      ) : null}
      {packageDto.warnings.length > 0 ? (
        <details className="mt-2 text-[11px] text-muted">
          <summary className="cursor-pointer">Warnings пакета: {packageDto.warnings.length}</summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {packageDto.warnings.map((warning) => <li key={warning}>{warning}</li>)}
          </ul>
        </details>
      ) : null}
    </div>
  )
}

function eventCountLabel(count: number): string {
  return count === 0 ? 'eventCount=0 (пустой период)' : `событий: ${count}`
}

export function AccountingExchangeTab() {
  const session = useSession()
  const role = session.status === 'authenticated' ? session.user.role : null
  const contextQuery = useAccountingContextQuery()
  const saveSettings = useSaveAccountingSettingsMutation()
  const createPackage = useCreateAccountingPackageMutation()
  const downloadPackage = useDownloadAccountingPackageMutation()

  const [form, setForm] = useState<AccountingForm>(emptyAccountingForm)
  const [formErrors, setFormErrors] = useState<Partial<Record<keyof AccountingForm, string>>>({})
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saveConflict, setSaveConflict] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  const defaults = defaultPeriodDemoCity()
  const [period, setPeriod] = useState({ from: defaults.from, to: defaults.to })
  const [periodErrors, setPeriodErrors] = useState<{ from?: string; to?: string }>({})
  const [packageError, setPackageError] = useState<string | null>(null)
  const [createdPackage, setCreatedPackage] = useState<AccountingPackageDto | null>(null)
  const [pendingRequest, setPendingRequest] = useState<PendingRequest | null>(null)
  const [downloadingId, setDownloadingId] = useState<string | null>(null)
  const [downloadError, setDownloadError] = useState<string | null>(null)

  const context = contextQuery.data ?? null
  const settings = context?.settings ?? null
  const limitations = useMemo(() => limitationsOf(context), [context])
  const status = accountingStatusView(settings)

  useEffect(() => {
    if (context?.settings) {
      setForm(settingsToForm(context.settings))
      setFormErrors({})
      setSaveError(null)
      setSaveConflict(false)
    }
  }, [context?.settings])

  const canManage = role !== null && canManageAccounting(role)
  if (!session.status || role === null) return null
  if (!canManage) {
    return (
      <Card>
        <CardHeader>
          <CardTitle as="h2">Обмен с 1С</CardTitle>
        </CardHeader>
        <CardContent>
          <Status kind="warning" title="Нет доступа к обмену с 1С" description="Настройки и пакеты обмена доступны только владельцу (settings:manage)." />
        </CardContent>
      </Card>
    )
  }

  if (contextQuery.isPending) {
    return <Card><CardContent><p className="py-6 text-sm text-muted">Загружаем контекст обмена с 1С…</p></CardContent></Card>
  }

  if (contextQuery.error || context === null) {
    return (
      <Card>
        <CardHeader><CardTitle as="h2">Обмен с 1С</CardTitle></CardHeader>
        <CardContent>
          <Status
            kind="error"
            compact
            title="Контекст обмена не загружен"
            description={describeAccountingError(contextQuery.error)}
            actions={<Button variant="secondary" size="sm" onClick={() => void contextQuery.refetch()}>Повторить</Button>}
          />
        </CardContent>
      </Card>
    )
  }

  function update<K extends keyof AccountingForm>(key: K, value: AccountingForm[K]): void {
    setForm((current) => ({ ...current, [key]: value }))
    setFormErrors((current) => {
      if (!(key in current)) return current
      const next = { ...current }
      delete next[key]
      return next
    })
  }

  function save(): void {
    setSaveError(null)
    setSaveConflict(false)
    setNotice(null)
    const validation = validateAccountingForm(form)
    if (!validation.ok || !validation.draft) {
      setFormErrors(validation.errors)
      return
    }
    setFormErrors({})
    saveSettings
      .mutateAsync({ revision: settings?.revision ?? 0, draft: validation.draft })
      .then((saved) => {
        setForm(settingsToForm(saved))
        setNotice(`Настройки обмена сохранены (revision ${saved.revision}). 1С по-прежнему не подключена.`)
      })
      .catch((error: unknown) => {
        if (error instanceof ApiError && error.code === 'VERSION_CONFLICT') setSaveConflict(true)
        setSaveError(describeAccountingError(error))
      })
  }

  function buildPackage(): void {
    setPackageError(null)
    setDownloadError(null)
    setCreatedPackage(null)
    const validation = validateAccountingPeriod(period, settings?.startDate ?? '')
    if (!validation.ok) {
      setPeriodErrors(validation.errors)
      return
    }
    setPeriodErrors({})
    const revision = settings?.revision ?? 0
    const requestId = requestIdForPeriod(pendingRequest, period.from, period.to, revision, () => crypto.randomUUID())
    setPendingRequest({ requestId, from: period.from, to: period.to, revision })
    createPackage
      .mutateAsync({ requestId, revision, from: period.from, to: period.to })
      .then((packageDto) => {
        setCreatedPackage(packageDto)
        setPendingRequest(null)
        setNotice(
          packageDto.eventCount > 0
            ? `Пакет подготовлен: событий ${packageDto.eventCount}. Это не «выгружено в 1С» — импорт не выполнялся.`
            : 'Пакет подготовлен, но за период нет событий (eventCount=0). Это честный пустой пакет, не ошибка и не выгрузка в 1С.',
        )
        void contextQuery.refetch()
      })
      .catch((error: unknown) => setPackageError(describeAccountingError(error)))
  }

  function download(packageDto: AccountingPackageDto): void {
    setDownloadError(null)
    setDownloadingId(packageDto.id)
    downloadPackage
      .mutateAsync(packageDto.id)
      .then((filename) => setNotice(`JSON-пакет скачан: ${filename ?? `autopartsdemo-accounting-${packageDto.id}.json`}. Импорт в 1С не выполнялся.`))
      .catch((error: unknown) => setDownloadError(describeAccountingError(error)))
      .finally(() => setDownloadingId(null))
  }

  return (
    <div className="set2-stack">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle as="h2">Обмен с 1С</CardTitle>
              <CardDescription>
                Настройки подготовки аккаунтинга и immutable-пакеты фактов. Реального adapter/импорта нет: пакет — внутренний
                JSON AutoPartsDemo для проверки бухгалтером. Период — Etc/GMT-6, границы включительно.
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge tone={status.tone} dot>{status.label}</Badge>
              <Badge tone="neutral">revision {settings?.revision ?? 0}</Badge>
              <Button variant="ghost" size="sm" onClick={() => void contextQuery.refetch()} loading={contextQuery.isFetching} loadingLabel="Обновляем" aria-label="Обновить контекст 1С">
                <RefreshCw aria-hidden="true" />
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <p className="rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-xs leading-relaxed text-warning">
            {status.description}
          </p>
          {saveConflict ? (
            <Status
              kind="warning"
              compact
              title="Настройки изменились (revision)"
              description="Другое действие уже сохранило настройки. Обновите данные и повторите."
              actions={<Button variant="secondary" size="sm" onClick={() => void contextQuery.refetch()}>Обновить данные</Button>}
            />
          ) : saveError ? (
            <Status kind="error" compact title="Настройки не сохранены" description={saveError} />
          ) : null}

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-xs font-medium text-muted">
              <span>
                Конфигурация 1С <span className="text-danger">*</span>
              </span>
              <Input
                name="accountingConfiguration"
                value={form.configuration}
                onChange={(event) => update('configuration', event.target.value)}
                invalid={Boolean(formErrors.configuration)}
                aria-label="Конфигурация 1С"
                list="accounting-configurations"
              />
              <datalist id="accounting-configurations">
                {ACCOUNTING_CONFIGURATION_HINTS.map((hint) => <option key={hint} value={hint} />)}
              </datalist>
              <FieldError message={formErrors.configuration} />
              <span className="text-[11px] text-muted">Типовые варианты — подсказки; свободный ввод разрешён.</span>
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-muted">
              <span>
                Имя цели (база/организация) <span className="text-danger">*</span>
              </span>
              <Input name="accountingTarget" value={form.targetName} onChange={(event) => update('targetName', event.target.value)} invalid={Boolean(formErrors.targetName)} aria-label="Имя цели обмена с 1С" />
              <FieldError message={formErrors.targetName} />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-muted">
              Дата начала обмена (можно пусто)
              <Input type="date" name="accountingStartDate" value={form.startDate} onChange={(event) => update('startDate', event.target.value)} invalid={Boolean(formErrors.startDate)} aria-label="Дата начала обмена" />
              <FieldError message={formErrors.startDate} />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-muted">
              Основной источник банковских операций
              <select className={selectClass} value={form.bankSource} onChange={(event) => update('bankSource', event.target.value as AccountingForm['bankSource'])} aria-label="Источник банковских операций">
                {(Object.keys(ACCOUNTING_SOURCE_LABELS) as AccountingForm['bankSource'][]).map((source) => (
                  <option key={source} value={source}>{ACCOUNTING_SOURCE_LABELS[source]}</option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-muted">
              Основной источник кассовых операций
              <select className={selectClass} value={form.cashSource} onChange={(event) => update('cashSource', event.target.value as AccountingForm['cashSource'])} aria-label="Источник кассовых операций">
                {(Object.keys(ACCOUNTING_SOURCE_LABELS) as AccountingForm['cashSource'][]).map((source) => (
                  <option key={source} value={source}>{ACCOUNTING_SOURCE_LABELS[source]}</option>
                ))}
              </select>
            </label>
            <div className="flex flex-col justify-end">
              <Button onClick={save} loading={saveSettings.isPending} loadingLabel="Сохраняем настройки">
                <Save aria-hidden="true" />
                Сохранить настройки
              </Button>
            </div>
          </div>
          {settings?.startDate ? <p className="text-[11px] text-muted">Начало периода не может быть раньше {settings.startDate}.</p> : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle as="h2">Подготовка пакета</CardTitle>
          <CardDescription>
            Immutable-пакет фактов за период (склад/деньги/фискальные подтверждения). Пакет не отправляется в 1С; после подготовки
            скачайте JSON и передайте бухгалтеру. Пустой период — честный eventCount=0.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
            <label className="flex flex-col gap-1 text-xs font-medium text-muted">
              <span>
                Период с (DemoCity) <span className="text-danger">*</span>
              </span>
              <Input type="date" value={period.from} onChange={(event) => setPeriod({ ...period, from: event.target.value })} invalid={Boolean(periodErrors.from)} aria-label="Начало периода пакета" />
              <FieldError message={periodErrors.from} />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-muted">
              <span>
                по (включительно) <span className="text-danger">*</span>
              </span>
              <Input type="date" value={period.to} onChange={(event) => setPeriod({ ...period, to: event.target.value })} invalid={Boolean(periodErrors.to)} aria-label="Конец периода пакета" />
              <FieldError message={periodErrors.to} />
            </label>
            <div className="flex items-end">
              <Button onClick={buildPackage} loading={createPackage.isPending} loadingLabel="Формируем пакет">
                <FileJson aria-hidden="true" />
                Сформировать пакет
              </Button>
            </div>
          </div>
          <p className="text-[11px] text-muted">
            Сегодня в DemoCity: {todayInDemoCity()}. Период включительно; повтор после ошибки переиспользует тот же requestId и не создаёт дубликат.
          </p>
          {packageError ? <Status kind="error" compact title="Пакет не подготовлен" description={packageError} /> : null}
          {notice ? <p role="status" className="rounded-md border border-success/25 bg-success-soft px-3 py-2 text-sm text-success">{notice}</p> : null}
          {createdPackage ? (
            <div className="rounded-md border border-accent/40 bg-accent-soft/40 p-3">
              <p className="text-sm font-medium text-text">Пакет подготовлен · state={packageStateMeta(createdPackage.state).label}</p>
              <p className="mt-1 text-xs text-muted">
                событий {createdPackage.eventCount} · период {createdPackage.from} — {createdPackage.to} · warnings {createdPackage.warnings.length}
              </p>
              <p className="mt-1 break-all text-[11px] text-muted">sha256: {createdPackage.contentHash}</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <Button size="sm" variant="secondary" onClick={() => void navigator.clipboard?.writeText(createdPackage.contentHash)}>
                  <Copy aria-hidden="true" /> Copy полный hash
                </Button>
                <Button size="sm" variant="ghost" onClick={() => void navigator.clipboard?.writeText(shortHash(createdPackage.contentHash))}>
                  Copy сокращённый
                </Button>
                <Button size="sm" variant="ghost" onClick={() => download(createdPackage)} loading={downloadingId === createdPackage.id} loadingLabel="Скачиваем JSON">
                  <Download aria-hidden="true" /> Скачать JSON
                </Button>
              </div>
              {emptyPeriodWarning(createdPackage) ? (
                <p className="mt-2 rounded-md border border-warning/30 bg-warning-soft px-2.5 py-1.5 text-[11px] text-warning">{emptyPeriodWarning(createdPackage)}</p>
              ) : null}
              {createdPackage.warnings.length > 0 ? (
                <details className="mt-2 text-[11px] text-muted">
                  <summary className="cursor-pointer">Warnings пакета ({createdPackage.warnings.length})</summary>
                  <ul className="mt-1 list-disc space-y-0.5 pl-5">
                    {createdPackage.warnings.map((warning) => <li key={warning}>{warning}</li>)}
                  </ul>
                </details>
              ) : null}
            </div>
          ) : null}
          {downloadError ? <Status kind="error" compact title="JSON не скачан" description={downloadError} /> : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle as="h2">История пакетов</CardTitle>
              <CardDescription>До 100 последних пакетов; immutable, скачивание проверяет content_hash. Это подготовка, не импорт в 1С.</CardDescription>
            </div>
            <Badge tone="neutral">{context.packages.length} пакетов</Badge>
          </div>
        </CardHeader>
        <CardContent>
          {context.packages.length === 0 ? (
            <Status kind="empty" compact title="Пакетов ещё нет" description="Выберите период и нажмите «Сформировать пакет». Пустой период допустим: событий будет 0 с честным warning." />
          ) : (
            <div className="flex flex-col gap-2" aria-label="История пакетов 1С">
              {context.packages.map((packageDto) => (
                <PackageCard key={packageDto.id} packageDto={packageDto} onDownload={download} downloading={downloadingId === packageDto.id} />
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <LimitationsCard limitations={limitations} />
    </div>
  )
}
