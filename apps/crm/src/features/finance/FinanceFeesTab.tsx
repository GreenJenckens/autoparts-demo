import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, Status } from '@autopartsdemo/ui'
import * as Dialog from '@radix-ui/react-dialog'
import { AlertTriangle, CheckCircle2, RefreshCw, Save, Search, ShieldCheck } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'

import { ApiError } from '../../lib/api'
import type { FinanceFeeAssessmentDto, FinanceFeeListDto, PaymentMethod } from '../../lib/finance-fees-api'
import { describeFinanceFeeError } from '../../lib/finance-fees-api'
import {
  FEE_HONEST_NOTE,
  FEE_LIMITATIONS,
  FEE_STATUS_META,
  PAYMENT_METHOD_LABELS,
  REFUND_POLICY_LABELS,
  canConfirmFee,
  canManageFeeSettings,
  canReadFees,
  defaultFeeFilters,
  defaultFeePeriodDemoCity,
  emptyFeeSettingsForm,
  feeStatusMeta,
  formatFeeMoney,
  initialConfirmForm,
  methodLabel,
  settingsToFeeForm,
  summaryCaption,
  todayDemoCity,
  validateConfirmFeeForm,
  validateFeePeriod,
  validateFeeSettingsForm,
  type ConfirmFeeForm,
  type FeeFilters,
  type FeeSettingsForm,
  type TariffForm,
} from '../../lib/finance-fees-model'
import { formatShortDateTime } from '../../lib/format'
import { useSession } from '../../lib/session'
import { FinanceV2Modal as Modal } from './FinanceV2Dialog'
import {
  useBackfillFinanceFeesMutation,
  useConfirmFinanceFeeMutation,
  useFinanceFeeSettingsQuery,
  useFinanceFeesQuery,
  useSaveFinanceFeeSettingsMutation,
} from './finance-fees-queries'

const selectClass =
  'h-11 w-full rounded-md border border-border-strong bg-surface px-3 text-sm text-text ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-bg'
const tableInputClass = 'h-9 w-full rounded-md border border-border-strong bg-surface px-2 text-sm text-text tabular-nums'

function FieldError({ message }: { message: string | undefined }) {
  if (!message) return null
  return (
    <span role="alert" className="text-[11px] font-medium text-danger">
      {message}
    </span>
  )
}

function moneyLabel(value: string | null): string {
  return formatFeeMoney(value)
}

function FeeStatusBadge({ status }: { status: FinanceFeeAssessmentDto['status'] }) {
  const meta = feeStatusMeta(status)
  return <Badge tone={meta.tone} dot>{meta.label}</Badge>
}

export function FinanceFeesTab() {
  const session = useSession()
  const role = session.status === 'authenticated' ? session.user.role : null
  const canRead = role !== null && canReadFees(role)
  const canManage = role !== null && canManageFeeSettings(role)

  const [filters, setFilters] = useState<FeeFilters>(() => defaultFeeFilters())
  const settingsQuery = useFinanceFeeSettingsQuery(canManage)
  const feesQuery = useFinanceFeesQuery(
    {
      from: filters.from,
      to: filters.to,
      ...(filters.method === 'all' ? {} : { method: filters.method }),
      ...(filters.status === 'all' ? {} : { status: filters.status }),
      page: filters.page,
      limit: 20,
    },
    canRead,
  )
  const saveSettings = useSaveFinanceFeeSettingsMutation()
  const backfill = useBackfillFinanceFeesMutation()
  const confirmFee = useConfirmFinanceFeeMutation()

  const [form, setForm] = useState<FeeSettingsForm>(emptyFeeSettingsForm)
  const [formErrors, setFormErrors] = useState<Record<string, string>>({})
  const [settingsError, setSettingsError] = useState<string | null>(null)
  const [settingsConflict, setSettingsConflict] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [backfillPeriod, setBackfillPeriod] = useState(() => defaultFeePeriodDemoCity())
  const [backfillError, setBackfillError] = useState<string | null>(null)
  const [backfillResult, setBackfillResult] = useState<{ paymentsScanned: number; refundsScanned: number; created: number; skipped: number } | null>(null)
  const [confirmTarget, setConfirmTarget] = useState<FinanceFeeAssessmentDto | null>(null)
  const [confirmForm, setConfirmForm] = useState<ConfirmFeeForm>({ amount: '', occurredAt: '', reason: '' })
  const [confirmErrors, setConfirmErrors] = useState<{ amount?: string; occurredAt?: string; reason?: string }>({})
  const [confirmError, setConfirmError] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [filterError, setFilterError] = useState<string | null>(null)

  const settings = settingsQuery.data ?? null
  const list = feesQuery.data ?? null

  useEffect(() => {
    if (settings) {
      setForm(settingsToFeeForm(settings))
      setFormErrors({})
      setSettingsError(null)
      setSettingsConflict(false)
    }
  }, [settings])

  const tariffErrors = useMemo(() => formErrors, [formErrors])

  if (!session.status || role === null) return null
  if (!canRead) {
    return <Status kind="warning" title="Нет доступа к комиссиям" description="Реестр комиссий доступен ролям с доступом к финансам; настройки — только владельцу." />
  }

  function updateTariff(method: PaymentMethod, patch: Partial<TariffForm>): void {
    setForm((current) => ({
      ...current,
      tariffs: { ...current.tariffs, [method]: { ...current.tariffs[method], ...patch } },
    }))
  }

  function save(): void {
    setSettingsError(null)
    setSettingsConflict(false)
    setNotice(null)
    const validation = validateFeeSettingsForm(form)
    if (!validation.ok || !validation.draft) {
      setFormErrors(validation.errors)
      return
    }
    setFormErrors({})
    saveSettings
      .mutateAsync({ revision: settings?.revision ?? 0, draft: validation.draft })
      .then((saved) => {
        setForm(settingsToFeeForm(saved))
        setNotice(`Тарифы сохранены, версия ${saved.revision}. Предварительные оценки пересчитаются для новых операций; старые оценки не переписываются.`)
        void feesQuery.refetch()
      })
      .catch((error: unknown) => {
        if (error instanceof ApiError && error.code === 'VERSION_CONFLICT') setSettingsConflict(true)
        setSettingsError(describeFinanceFeeError(error))
      })
  }

  function changeFilters(patch: Partial<FeeFilters>): void {
    setFilterError(null)
    setFilters((current) => ({ ...current, page: 1, ...patch }))
  }

  function runBackfill(): void {
    setBackfillError(null)
    setBackfillResult(null)
    setNotice(null)
    const periodError = validateFeePeriod(backfillPeriod.from, backfillPeriod.to)
    if (periodError) {
      setBackfillError(periodError)
      return
    }
    backfill
      .mutateAsync({ from: backfillPeriod.from, to: backfillPeriod.to })
      .then((result) => {
        setBackfillResult(result)
        setNotice(`Догрузка выполнена: создано ${result.created}, пропущено ${result.skipped}. Это предварительные оценки по тарифу, не банковский факт.`)
        void feesQuery.refetch()
      })
      .catch((error: unknown) => setBackfillError(describeFinanceFeeError(error)))
  }

  function openConfirm(assessment: FinanceFeeAssessmentDto): void {
    setConfirmTarget(assessment)
    setConfirmForm(initialConfirmForm(assessment))
    setConfirmErrors({})
    setConfirmError(null)
  }

  function submitConfirm(): void {
    if (!confirmTarget || confirming) return
    const validation = validateConfirmFeeForm(confirmForm)
    if (!validation.ok) {
      setConfirmErrors(validation.errors)
      return
    }
    setConfirmErrors({})
    setConfirming(true)
    confirmFee
      .mutateAsync({
        assessmentId: confirmTarget.id,
        version: confirmTarget.version,
        amount: confirmForm.amount.trim(),
        occurredAt: confirmForm.occurredAt || null,
        reason: confirmForm.reason.trim(),
      })
      .then((updated) => {
        setConfirmTarget(null)
        setNotice(
          `Комиссия подтверждена: ${moneyLabel(updated.confirmed ?? updated.used)}. Создана одна расходная проводка` +
            `${updated.linkedExpenseId ? '' : ' (ссылка на проводку в ответе не пришла)'}. Это локальный факт CRM, не выписка банка.`,
        )
        void feesQuery.refetch()
      })
      .catch((error: unknown) => {
        if (error instanceof ApiError && error.code === 'CONFLICT') setConfirmError('Комиссия уже подтверждена: повторная проводка не создаётся.')
        else setConfirmError(describeFinanceFeeError(error))
      })
      .finally(() => setConfirming(false))
  }

  const totals = list?.totals ?? { estimated: '0.00', confirmed: '0.00', used: '0.00' }

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle as="h2">Комиссии эквайринга</CardTitle>
              <CardDescription>{FEE_HONEST_NOTE}</CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge tone={canManage ? 'accent' : 'neutral'} dot>{canManage ? 'Владелец: тарифы и подтверждение' : 'только чтение'}</Badge>
              {canManage ? <Badge tone="neutral">Версия тарифов: {settings?.revision ?? 0}</Badge> : null}
              <Button variant="ghost" size="sm" onClick={() => void feesQuery.refetch()} loading={feesQuery.isFetching} loadingLabel="Обновляем" aria-label="Обновить комиссии">
                <RefreshCw aria-hidden="true" />
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <div className="grid gap-2 text-xs sm:grid-cols-4">
            <div className="rounded-md border border-border bg-surface-2/40 px-2.5 py-2">
              <p className="text-muted" title="Расчёт по тарифу для операции; не банковский факт.">Предварительная оценка</p>
              <p className="text-sm font-semibold tabular-nums text-text">{moneyLabel(totals.estimated)}</p>
            </div>
            <div className="rounded-md border border-border bg-surface-2/40 px-2.5 py-2">
              <p className="text-muted" title="Сумма, которую владелец подтвердил вручную.">Подтверждено в CRM</p>
              <p className="text-sm font-semibold tabular-nums text-text">{moneyLabel(totals.confirmed)}</p>
            </div>
            <div className="rounded-md border border-border bg-surface-2/40 px-2.5 py-2">
              <p className="text-muted" title="Подтверждённая сумма, а если подтверждения ещё нет — предварительная оценка по тарифу.">Учтено</p>
              <p className="text-sm font-semibold tabular-nums text-text">{moneyLabel(totals.used)}</p>
            </div>
            <div className="rounded-md border border-border bg-surface-2/40 px-2.5 py-2">
              <p className="text-muted" title="Операции, по которым оценка не рассчитана: тариф не настроен или операция раньше даты начала действия тарифов.">Неизвестно</p>
              <p className="text-sm font-semibold tabular-nums text-text">{list?.unknownCount ?? 0}</p>
            </div>
          </div>
        </CardContent>
      </Card>

      {notice ? <p role="status" className="rounded-md border border-success/25 bg-success-soft px-3 py-2 text-sm text-success">{notice}</p> : null}

      {canManage ? (
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle as="h2">Тарифы по способам оплаты</CardTitle>
                <CardDescription>
                  Пять способов оплаты: процент (0–100, до 4 знаков после запятой), фиксированная сумма, минимум и комиссия возврата в рублях (до 2 знаков), правило возврата и дата начала действия.
                  Новый тариф применяется к операциям с этой даты; ранее рассчитанные оценки не пересчитываются.
                </CardDescription>
              </div>
              <Badge tone="outline">Только владелец</Badge>
            </div>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {settingsConflict ? (
              <Status
                kind="warning"
                compact
                title="Тарифы изменились в другом окне"
                description="Другое действие уже сохранило тарифы. Обновите данные и повторите."
                actions={<Button variant="secondary" size="sm" onClick={() => void settingsQuery.refetch()}>Обновить тарифы</Button>}
              />
            ) : settingsError ? (
              <Status kind="error" compact title="Тарифы не сохранены" description={settingsError} />
            ) : null}
            <div className="grid gap-3 sm:grid-cols-[minmax(0,220px)_minmax(0,1fr)]">
              <label className="flex flex-col gap-1 text-xs font-medium text-muted">
                Дата начала действия тарифов
                <Input type="date" value={form.effectiveFrom} onChange={(event) => setForm({ ...form, effectiveFrom: event.target.value })} invalid={Boolean(formErrors['effectiveFrom'])} aria-label="Дата начала действия тарифов" />
                <FieldError message={formErrors['effectiveFrom']} />
              </label>
              <p className="self-end rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-[11px] leading-relaxed text-warning">
                Это тарифы для предварительной оценки, а не банковские ставки. Оценка не является банковским фактом; подтверждение — отдельное ручное действие владельца.
              </p>
            </div>

            <div className="grid gap-2 lg:grid-cols-2">
              {(Object.keys(PAYMENT_METHOD_LABELS) as PaymentMethod[]).map((method) => {
                const tariff = form.tariffs[method]
                return (
                  <div key={method} className="rounded-md border border-border bg-surface p-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-sm font-semibold text-text">{PAYMENT_METHOD_LABELS[method]}</p>
                      <label className="flex items-center gap-1.5 text-xs text-muted">
                        <input type="checkbox" className="size-4 accent-accent" checked={tariff.configured} onChange={(event) => updateTariff(method, { configured: event.target.checked })} aria-label={`Тариф ${PAYMENT_METHOD_LABELS[method]} включён`} />
                        включён
                      </label>
                    </div>
                    <div className="mt-2 grid gap-2 sm:grid-cols-2">
                      <label className="flex flex-col gap-0.5 text-[11px] text-muted">
                        Процент, %
                        <input className={tableInputClass} value={tariff.percent} onChange={(event) => updateTariff(method, { percent: event.target.value })} aria-label={`Процент ${PAYMENT_METHOD_LABELS[method]}`} />
                        <FieldError message={tariffErrors[`${method}.percent`]} />
                      </label>
                      <label className="flex flex-col gap-0.5 text-[11px] text-muted">
                        Фикс, ₽
                        <input className={tableInputClass} value={tariff.fixed} onChange={(event) => updateTariff(method, { fixed: event.target.value })} aria-label={`Фикс ${PAYMENT_METHOD_LABELS[method]}`} />
                        <FieldError message={tariffErrors[`${method}.fixed`]} />
                      </label>
                      <label className="flex flex-col gap-0.5 text-[11px] text-muted">
                        Минимум, ₽
                        <input className={tableInputClass} value={tariff.minimum} onChange={(event) => updateTariff(method, { minimum: event.target.value })} aria-label={`Минимум ${PAYMENT_METHOD_LABELS[method]}`} />
                        <FieldError message={tariffErrors[`${method}.minimum`]} />
                      </label>
                      <label className="flex flex-col gap-0.5 text-[11px] text-muted">
                        Комиссия возврата, ₽
                        <input className={tableInputClass} value={tariff.refundFixed} onChange={(event) => updateTariff(method, { refundFixed: event.target.value })} aria-label={`Комиссия возврата ${PAYMENT_METHOD_LABELS[method]}`} />
                        <FieldError message={tariffErrors[`${method}.refundFixed`]} />
                      </label>
                      <label className="flex flex-col gap-0.5 text-[11px] text-muted sm:col-span-2">
                        Политика возврата комиссии
                        <select className={selectClass} value={tariff.refundPolicy} onChange={(event) => updateTariff(method, { refundPolicy: event.target.value as TariffForm['refundPolicy'] })} aria-label={`Правило возврата ${PAYMENT_METHOD_LABELS[method]}`}>
                          {Object.entries(REFUND_POLICY_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                        </select>
                      </label>
                    </div>
                  </div>
                )
              })}
            </div>
            <div>
              <Button onClick={save} loading={saveSettings.isPending} loadingLabel="Сохраняем тарифы">
                <Save aria-hidden="true" />
                Сохранить тарифы
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        <Status kind="info" compact title="Тарифы доступны владельцу" description="Бухгалтер видит реестр и суммы, но не может менять тарифы или подтверждать комиссии." />
      )}

      {canManage ? (
        <Card>
          <CardHeader>
            <CardTitle as="h2">Догрузка оценок за период</CardTitle>
            <CardDescription>Находит успешные платежи и возвраты за период по Примерограду времени и создаёт недостающие оценки по тарифу. Это не банковская выписка; повторный запуск не создаёт дублей.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
              <label className="flex flex-col gap-1 text-xs font-medium text-muted">
                С даты
                <Input type="date" value={backfillPeriod.from} onChange={(event) => setBackfillPeriod({ ...backfillPeriod, from: event.target.value })} aria-label="Догрузка оценок с даты" />
              </label>
              <label className="flex flex-col gap-1 text-xs font-medium text-muted">
                По дату (включительно)
                <Input type="date" value={backfillPeriod.to} onChange={(event) => setBackfillPeriod({ ...backfillPeriod, to: event.target.value })} aria-label="Догрузка оценок по дату" />
              </label>
              <div className="flex items-end">
                <Button onClick={runBackfill} loading={backfill.isPending} loadingLabel="Сканируем">
                  <Search aria-hidden="true" />
                  Догрузить оценки
                </Button>
              </div>
            </div>
            {backfillError ? <Status kind="error" compact title="Догрузка не выполнена" description={backfillError} /> : null}
            {backfillResult ? (
              <div className="flex flex-wrap gap-1.5 text-xs">
                <Badge tone="neutral">платежей просканировано: {backfillResult.paymentsScanned}</Badge>
                <Badge tone="neutral">возвратов: {backfillResult.refundsScanned}</Badge>
                <Badge tone="success">создано: {backfillResult.created}</Badge>
                <Badge tone="warning">пропущено: {backfillResult.skipped}</Badge>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle as="h2">Реестр оценок комиссий</CardTitle>
              <CardDescription>
                Оценки комиссий по платежам и возвратам. «Неизвестно» — оценка не рассчитана; «Предварительная оценка» — расчёт по тарифу; «Подтверждено в CRM» — ручное подтверждение владельца; «Учтено» — подтверждённая сумма или оценка, если подтверждения нет. Это не банковский факт. На странице — до 20 записей.
              </CardDescription>
            </div>
            <Badge tone="neutral">{list?.total ?? 0} записей</Badge>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-6">
            <label className="flex flex-col gap-1 text-[11px] font-medium text-muted">
              С даты
              <Input type="date" value={filters.from} onChange={(event) => changeFilters({ from: event.target.value })} aria-label="Комиссии с даты" />
            </label>
            <label className="flex flex-col gap-1 text-[11px] font-medium text-muted">
              По дату
              <Input type="date" value={filters.to} onChange={(event) => changeFilters({ to: event.target.value })} aria-label="Комиссии по дату" />
            </label>
            <label className="flex flex-col gap-1 text-[11px] font-medium text-muted">
              Метод
              <select className={selectClass} value={filters.method} onChange={(event) => changeFilters({ method: event.target.value as FeeFilters['method'] })} aria-label="Фильтр метода комиссии">
                <option value="all">Все методы</option>
                {Object.entries(PAYMENT_METHOD_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-[11px] font-medium text-muted">
              Статус
              <select className={selectClass} value={filters.status} onChange={(event) => changeFilters({ status: event.target.value as FeeFilters['status'] })} aria-label="Фильтр статуса комиссии">
                <option value="all">Все статусы</option>
                <option value="unknown">Неизвестно</option>
                <option value="estimated">Предварительная оценка</option>
                <option value="confirmed">Подтверждено в CRM</option>
              </select>
            </label>
            <div className="flex items-end sm:col-span-2 xl:col-span-1">
              <Button variant="secondary" size="sm" onClick={() => setFilters(defaultFeeFilters())} aria-label="Сбросить фильтры комиссий">Сбросить (текущий месяц)</Button>
            </div>
          </div>
          {filterError ? <p role="alert" className="text-xs text-danger">{filterError}</p> : null}
          <p className="text-[11px] text-muted">Сегодня в Примероград: {todayDemoCity()}. «Предварительная оценка» — расчёт по тарифу; «Подтверждено в CRM» — ручное подтверждение владельца.</p>

          {feesQuery.isPending ? (
            <p className="text-sm text-muted">Загружаем комиссии…</p>
          ) : feesQuery.error ? (
            <Status kind="error" compact title="Комиссии не загружены" description={describeFinanceFeeError(feesQuery.error)} />
          ) : list === null || list.assessments.length === 0 ? (
            <Status kind="empty" compact title="Комиссий за период нет" description="Проверьте период или выполните догрузку оценок (владелец). Оценки создаются из успешных платежей по тарифу; это не банковская выписка." />
          ) : (
            <>
              <div className="overflow-x-auto rounded-md border border-border">
                <table className="w-full min-w-[760px] text-left text-xs">
                  <thead className="bg-surface-2">
                    <tr>
                      <th scope="col" className="px-2 py-1.5">Когда</th>
                      <th scope="col" className="px-2 py-1.5">Метод</th>
                      <th scope="col" className="px-2 py-1.5">Статус</th>
                      <th scope="col" className="px-2 py-1.5 text-right" title="Сумма платежа или возврата, от которой считается комиссия">Сумма операции</th>
                      <th scope="col" className="px-2 py-1.5 text-right">Предварительная оценка</th>
                      <th scope="col" className="px-2 py-1.5 text-right">Подтверждено в CRM</th>
                      <th scope="col" className="px-2 py-1.5 text-right">Учтено</th>
                      <th scope="col" className="px-2 py-1.5">Заказ</th>
                      <th scope="col" className="px-2 py-1.5"><span className="sr-only">Действие</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {list.assessments.map((assessment) => (
                      <tr key={assessment.id} className="border-t border-border align-top">
                        <td className="px-2 py-1.5 text-muted">{formatShortDateTime(assessment.occurredAt)}</td>
                        <td className="px-2 py-1.5">{methodLabel(assessment.method)}</td>
                        <td className="px-2 py-1.5"><FeeStatusBadge status={assessment.status} /></td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{moneyLabel(assessment.gross)}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{moneyLabel(assessment.estimated)}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{moneyLabel(assessment.confirmed)}</td>
                        <td className="px-2 py-1.5 text-right font-medium tabular-nums">{moneyLabel(assessment.used)}</td>
                        <td className="px-2 py-1.5 text-muted">{assessment.orderNumber ? `№${assessment.orderNumber}` : '—'}</td>
                        <td className="px-2 py-1.5 text-right">
                          {canManage && canConfirmFee(role, assessment) ? (
                            <Button size="sm" variant="secondary" onClick={() => openConfirm(assessment)} aria-label={`Подтвердить комиссию от ${formatShortDateTime(assessment.occurredAt) ?? '—'}`}>
                              <CheckCircle2 aria-hidden="true" />
                              Подтвердить
                            </Button>
                          ) : assessment.status === 'confirmed' ? (
                            <Badge tone="success">подтверждено</Badge>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-muted">стр. {list.page} из {Math.max(1, list.totalPages)} · всего {list.total}</span>
                <div className="flex gap-1.5">
                  <Button variant="ghost" size="sm" disabled={list.page <= 1 || feesQuery.isFetching} onClick={() => setFilters((current) => ({ ...current, page: Math.max(1, current.page - 1) }))}>Назад</Button>
                  <Button variant="ghost" size="sm" disabled={list.page >= list.totalPages || feesQuery.isFetching} onClick={() => setFilters((current) => ({ ...current, page: current.page + 1 }))}>Вперёд</Button>
                </div>
              </div>
            </>
          )}

          {list && list.summary.length > 0 ? (
            <div className="rounded-md border border-border bg-surface-2/40 p-2.5">
              <p className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-text"><ShieldCheck aria-hidden="true" className="size-3.5" /> Сводка по методам (в текущем фильтре)</p>
              <div className="grid gap-1 text-[11px] text-muted sm:grid-cols-2">
                {list.summary.map((row) => (
                  <div key={row.method} className="flex flex-wrap justify-between gap-2 rounded border border-border bg-surface px-2 py-1">
                    <span className="font-medium text-text">{methodLabel(row.method)} · {summaryCaption(row)}</span>
                    <span>Предварительная оценка: {moneyLabel(row.estimated)} · Подтверждено в CRM: {moneyLabel(row.confirmed)} · Учтено: {moneyLabel(row.used)}</span>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <details className="rounded-md border border-border bg-surface p-3 text-xs text-muted">
        <summary className="cursor-pointer font-medium text-text"><AlertTriangle aria-hidden="true" className="mr-1 inline size-3.5 text-warning" /> Что важно знать о комиссиях</summary>
        <ul className="mt-1 list-disc space-y-0.5 pl-5">
          {FEE_LIMITATIONS.map((limitation) => <li key={limitation}>{limitation}</li>)}
        </ul>
      </details>

      <Modal
        open={confirmTarget !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmTarget(null)
        }}
        kicker="Комиссии · подтверждение"
        title="Подтвердить комиссию?"
        description="Ручное подтверждение владельца: сумма фиксируется и создаётся ровно одна расходная проводка. Повторное подтверждение отклоняется. Это не банковская выписка."
        footer={
          <>
            <Dialog.Close asChild>
              <Button variant="ghost" disabled={confirming}>Отмена</Button>
            </Dialog.Close>
            <Button onClick={submitConfirm} loading={confirming} loadingLabel="Подтверждаем">
              <CheckCircle2 aria-hidden="true" />
              Подтвердить комиссию
            </Button>
          </>
        }
      >
        {confirmError ? (
          <div className="mb-3">
            <Status kind="error" compact title="Комиссия не подтверждена" description={confirmError} />
          </div>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            Сумма комиссии, ₽ <span className="text-danger">*</span>
            <Input value={confirmForm.amount} onChange={(event) => setConfirmForm({ ...confirmForm, amount: event.target.value })} invalid={Boolean(confirmErrors.amount)} aria-label="Сумма подтверждаемой комиссии" />
            <FieldError message={confirmErrors.amount} />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            Дата комиссии (по Примерограду времени; пусто — сегодня)
            <Input type="date" value={confirmForm.occurredAt} onChange={(event) => setConfirmForm({ ...confirmForm, occurredAt: event.target.value })} invalid={Boolean(confirmErrors.occurredAt)} aria-label="Дата подтверждаемой комиссии" />
            <FieldError message={confirmErrors.occurredAt} />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted sm:col-span-2">
            Основание (от 2 до 500 символов) <span className="text-danger">*</span>
            <Input value={confirmForm.reason} onChange={(event) => setConfirmForm({ ...confirmForm, reason: event.target.value })} placeholder="например: сверено с отчётом банка за 08.11" invalid={Boolean(confirmErrors.reason)} aria-label="Основание подтверждения комиссии" />
            <FieldError message={confirmErrors.reason} />
          </label>
        </div>
        <p className="mt-2 text-[11px] text-muted">
          Предварительная оценка: {confirmTarget ? moneyLabel(confirmTarget.estimated) : '—'} · Сумма операции: {confirmTarget ? moneyLabel(confirmTarget.gross) : '—'} ·
          Метод: {confirmTarget ? methodLabel(confirmTarget.method) : '—'}
        </p>
      </Modal>
    </div>
  )
}

void FEE_STATUS_META
void defaultFeePeriodDemoCity
