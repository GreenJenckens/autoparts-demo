import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, Status } from '@autopartsdemo/ui'
import * as Dialog from '@radix-ui/react-dialog'
import { AlertTriangle, Boxes, CheckCircle2, RefreshCw, RotateCcw, Save, Search, ShieldCheck, Wallet } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'

import { ApiError } from '../../lib/api'
import { describePurchaseError } from '../../lib/purchases-api'
import type { PurchaseAllocationDto, PurchaseExpenseChoiceDto, PurchaseRegisterLineDto } from '../../lib/purchases-api'
import {
  PURCHASE_HONEST_NOTE,
  PURCHASE_LIMITATIONS,
  PURCHASE_REGIME_LABELS,
  PURCHASE_TAX_METHOD_LABEL,
  PURCHASE_VAT_BASIS_LABELS,
  activeAllocations,
  allocationActive,
  canManagePurchases,
  defaultPurchaseFilters,
  emptyPurchaseProfileForm,
  formatRub,
  initialAllocationForm,
  initialVerificationForm,
  lineVerificationVersion,
  pendingReasonLabel,
  profileToForm,
  todayDemoCity,
  totalPagesFromContext,
  validateAllocationForm,
  validatePurchasePeriod,
  validatePurchaseProfileForm,
  validateReverseForm,
  validateVerificationForm,
  verificationMeta,
  type AllocationForm,
  type PurchaseFilters,
  type PurchaseProfileForm,
  type VerificationForm,
} from '../../lib/purchases-model'
import { formatShortDateTime } from '../../lib/format'
import { useSession } from '../../lib/session'
import { FinanceV2Modal as Modal } from './FinanceV2Dialog'
import {
  useAllocatePurchasePaymentMutation,
  usePurchaseContextQuery,
  useReversePurchaseAllocationMutation,
  useSavePurchaseProfileMutation,
  useSavePurchaseVerificationMutation,
} from './purchases-queries'

const selectClass =
  'h-11 w-full rounded-md border border-border-strong bg-surface px-3 text-sm text-text ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-bg'
const tableInputClass = 'h-9 w-full rounded-md border border-border-strong bg-surface px-2 text-sm text-text tabular-nums'

function FieldError({ message }: { message: string | undefined }) {
  if (!message) return null
  return <span role="alert" className="text-[11px] font-medium text-danger">{message}</span>
}

function VerificationBadge({ line }: { line: PurchaseRegisterLineDto }) {
  const meta = verificationMeta(line)
  return <Badge tone={meta.tone} dot>{meta.label}</Badge>
}

export function PurchaseAccountingTab() {
  const session = useSession()
  const role = session.status === 'authenticated' ? session.user.role : null
  const canManage = role !== null && canManagePurchases(role)

  const [filters, setFilters] = useState<PurchaseFilters>(() => defaultPurchaseFilters())
  const [filterError, setFilterError] = useState<string | null>(null)
  const contextQuery = usePurchaseContextQuery({
    from: filters.from,
    to: filters.to,
    page: filters.page,
    limit: 25,
    ...(filters.query.trim() ? { query: filters.query.trim() } : {}),
  }, canManage)
  const saveProfile = useSavePurchaseProfileMutation()
  const saveVerification = useSavePurchaseVerificationMutation()
  const allocate = useAllocatePurchasePaymentMutation()
  const reverseAllocation = useReversePurchaseAllocationMutation()

  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const [profileForm, setProfileForm] = useState<PurchaseProfileForm>(() => emptyPurchaseProfileForm())
  const [profileErrors, setProfileErrors] = useState<Partial<Record<keyof PurchaseProfileForm, string>>>({})
  const [profileError, setProfileError] = useState<string | null>(null)
  const [profileConflict, setProfileConflict] = useState(false)

  const [verifyTarget, setVerifyTarget] = useState<PurchaseRegisterLineDto | null>(null)
  const [verifyForm, setVerifyForm] = useState<VerificationForm>({ confirmed: false, reason: '', supplierDocumentNumber: '', supplierDocumentDate: '' })
  const [verifyErrors, setVerifyErrors] = useState<Partial<Record<keyof VerificationForm, string>>>({})
  const [verifyError, setVerifyError] = useState<string | null>(null)
  const [verifying, setVerifying] = useState(false)

  const [allocateTarget, setAllocateTarget] = useState<PurchaseRegisterLineDto | null>(null)
  const [allocateForm, setAllocateForm] = useState<AllocationForm>({ expenseEntryId: '', amount: '', occurredAt: todayDemoCity(), reason: '' })
  const [allocateErrors, setAllocateErrors] = useState<Partial<Record<keyof AllocationForm, string>>>({})
  const [allocateError, setAllocateError] = useState<string | null>(null)
  const [allocating, setAllocating] = useState(false)
  const [pendingAllocation, setPendingAllocation] = useState<{ requestId: string; expenseEntryId: string; lotId: string; amount: string; reason: string } | null>(null)

  const [reverseTarget, setReverseTarget] = useState<{ line: PurchaseRegisterLineDto; allocation: PurchaseAllocationDto } | null>(null)
  const [reverseReason, setReverseReason] = useState('')
  const [reverseError, setReverseError] = useState<string | null>(null)
  const [reversing, setReversing] = useState(false)
  const [pendingReverse, setPendingReverse] = useState<{ requestId: string; allocationId: string; reason: string } | null>(null)

  const context = contextQuery.data ?? null
  const profile = context?.profile ?? null
  const lines = context?.lines ?? []
  const expenses = context?.expenses ?? []
  const summary = context?.summary ?? null
  const pages = context ? totalPagesFromContext(context) : 1

  useEffect(() => {
    if (!context) return
    setProfileForm(profileToForm(context.profile))
    setProfileErrors({})
    setProfileError(null)
    setProfileConflict(false)
  }, [context?.profile, context])

  if (!session.status || role === null) return null
  if (!canManage) {
    return (
      <Status
        kind="warning"
        title="Закупочный учёт доступен только владельцу"
        description="Профиль, проверки первички и распределения оплат содержат закупочные данные; менеджер и бухгалтер не имеют доступа."
      />
    )
  }

  function applyFilters(patch: Partial<PurchaseFilters>): void {
    setFilterError(null)
    setFilters((current) => ({ ...current, page: 1, ...patch }))
  }

  function save(): void {
    setProfileError(null)
    setProfileConflict(false)
    setNotice(null)
    const validation = validatePurchaseProfileForm(profileForm, profile)
    if (!validation.ok || !validation.draft) {
      setProfileErrors(validation.errors)
      return
    }
    setProfileErrors({})
    saveProfile
      .mutateAsync({ version: context?.profileVersion ?? 0, draft: validation.draft })
      .then((saved) => {
        setNotice(`Налоговый профиль сохранён как версия v${saved.version} (append-only). Прошлые версии не изменяются.`)
        void contextQuery.refetch()
      })
      .catch((err: unknown) => {
        if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') setProfileConflict(true)
        setProfileError(describePurchaseError(err))
      })
  }

  function openVerify(line: PurchaseRegisterLineDto): void {
    setVerifyTarget(line)
    setVerifyForm(initialVerificationForm(line))
    setVerifyErrors({})
    setVerifyError(null)
  }

  function submitVerify(): void {
    if (!verifyTarget || verifying) return
    const validation = validateVerificationForm(verifyForm)
    if (!validation.ok) {
      setVerifyErrors(validation.errors)
      return
    }
    setVerifyErrors({})
    setVerifying(true)
    saveVerification
      .mutateAsync({
        receiptId: verifyTarget.receiptId,
        version: lineVerificationVersion(verifyTarget),
        confirmed: verifyForm.confirmed,
        reason: verifyForm.reason.trim(),
        ...(verifyForm.supplierDocumentNumber.trim() ? { supplierDocumentNumber: verifyForm.supplierDocumentNumber.trim() } : {}),
        ...(verifyForm.supplierDocumentDate ? { supplierDocumentDate: verifyForm.supplierDocumentDate } : {}),
      })
      .then((result) => {
        setVerifyTarget(null)
        setNotice(`Проверка первички сохранена (v${result.version}, ${result.confirmed ? 'подтверждена' : 'не подтверждена'}). Налоговый расход пересчитан по данным; это не налоговая декларация.`)
        void contextQuery.refetch()
      })
      .catch((err: unknown) => setVerifyError(describePurchaseError(err)))
      .finally(() => setVerifying(false))
  }

  function openAllocate(line: PurchaseRegisterLineDto): void {
    setAllocateTarget(line)
    setAllocateForm(initialAllocationForm(line, expenses))
    setAllocateErrors({})
    setAllocateError(null)
  }

  function submitAllocate(): void {
    if (!allocateTarget || allocating) return
    const validation = validateAllocationForm(allocateForm, expenses)
    if (!validation.ok) {
      setAllocateErrors(validation.errors)
      return
    }
    setAllocateErrors({})
    const same = pendingAllocation &&
      pendingAllocation.expenseEntryId === allocateForm.expenseEntryId &&
      pendingAllocation.lotId === allocateTarget.lotId &&
      pendingAllocation.amount === allocateForm.amount.trim() &&
      pendingAllocation.reason === allocateForm.reason.trim()
    const requestId = same && pendingAllocation ? pendingAllocation.requestId : crypto.randomUUID()
    setPendingAllocation({ requestId, expenseEntryId: allocateForm.expenseEntryId, lotId: allocateTarget.lotId, amount: allocateForm.amount.trim(), reason: allocateForm.reason.trim() })
    setAllocating(true)
    allocate
      .mutateAsync({
        requestId,
        expenseEntryId: allocateForm.expenseEntryId,
        lotId: allocateTarget.lotId,
        amount: allocateForm.amount.trim(),
        ...(allocateForm.occurredAt ? { occurredAt: allocateForm.occurredAt } : {}),
        reason: allocateForm.reason.trim(),
      })
      .then((result) => {
        setPendingAllocation(null)
        setAllocateTarget(null)
        setNotice(
          result.replayed
            ? 'Распределение уже было создано ранее (requestId повторён): дубль не создан, деньги повторно не двигались.'
            : `Распределение ${formatRub(result.allocation.amount)} сохранено. Привязка расхода не отправляет деньги и не создаёт повторный расход.`,
        )
        void contextQuery.refetch()
      })
      .catch((err: unknown) => setAllocateError(describePurchaseError(err)))
      .finally(() => setAllocating(false))
  }

  function openReverse(line: PurchaseRegisterLineDto, allocation: PurchaseAllocationDto): void {
    setReverseTarget({ line, allocation })
    setReverseReason('')
    setReverseError(null)
  }

  function submitReverse(): void {
    if (!reverseTarget || reversing) return
    const reasonError = validateReverseForm(reverseReason)
    if (reasonError) {
      setReverseError(reasonError)
      return
    }
    const same = pendingReverse && pendingReverse.allocationId === reverseTarget.allocation.id && pendingReverse.reason === reverseReason.trim()
    const requestId = same && pendingReverse ? pendingReverse.requestId : crypto.randomUUID()
    setPendingReverse({ requestId, allocationId: reverseTarget.allocation.id, reason: reverseReason.trim() })
    setReversing(true)
    reverseAllocation
      .mutateAsync({ allocationId: reverseTarget.allocation.id, requestId, reason: reverseReason.trim() })
      .then((result) => {
        setPendingReverse(null)
        setReverseTarget(null)
        setNotice(result.replayed ? 'Сторно уже было создано (requestId повторён): дубль не создан.' : 'Сторно распределения создано: исходная привязка не удаляется, добавляется компенсирующая запись.')
        void contextQuery.refetch()
      })
      .catch((err: unknown) => setReverseError(describePurchaseError(err)))
      .finally(() => setReversing(false))
  }

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle as="h2">Закупочный учёт</CardTitle>
              <CardDescription>{PURCHASE_HONEST_NOTE}</CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge tone="warning">не налоговый регистр</Badge>
              <Badge tone="neutral">RUB only</Badge>
              <Button variant="ghost" size="sm" onClick={() => void contextQuery.refetch()} loading={contextQuery.isFetching} loadingLabel="Обновляем" aria-label="Обновить закупочный регистр">
                <RefreshCw aria-hidden="true" />
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {contextQuery.isPending ? (
            <p className="text-sm text-muted">Загружаем закупочный регистр…</p>
          ) : contextQuery.error ? (
            <Status kind="error" compact title="Закупочный регистр не загружен" description={describePurchaseError(contextQuery.error)} />
          ) : summary ? (
            <div className="grid gap-2 text-xs sm:grid-cols-4">
              {[
                ['purchaseReceived', summary.purchaseReceived],
                ['supplierPaid', summary.supplierPaid],
                ['recognizedGoodsExpense', summary.recognizedGoodsExpense],
                ['pendingGoodsExpense', summary.pendingGoodsExpense],
              ].map(([label, value]) => (
                <div key={label} className="rounded-md border border-border bg-surface-2/40 px-2.5 py-2">
                  <p className="text-muted">{label}</p>
                  <p className="text-sm font-semibold tabular-nums text-text">{formatRub(value ?? null)}</p>
                </div>
              ))}
              <div className="rounded-md border border-border bg-surface-2/40 px-2.5 py-2">
                <p className="text-muted">taxRegime</p>
                <p className="text-sm font-semibold text-text">{summary.taxRegime ? PURCHASE_REGIME_LABELS[summary.taxRegime] : 'не задан'}</p>
              </div>
              <div className="rounded-md border border-border bg-surface-2/40 px-2.5 py-2">
                <p className="text-muted">taxDoesNotReduce</p>
                <p className="text-sm font-semibold text-text">{summary.taxDoesNotReduce ? 'да (АУСН доходы)' : 'нет'}</p>
              </div>
              <div className="rounded-md border border-border bg-surface-2/40 px-2.5 py-2">
                <p className="text-muted">transitionReview</p>
                <p className="text-sm font-semibold text-text">{summary.transitionReview ? 'нужна сверка перехода' : 'нет'}</p>
              </div>
              <div className="rounded-md border border-border bg-surface-2/40 px-2.5 py-2">
                <p className="text-muted">profile</p>
                <p className="text-sm font-semibold text-text">{summary.profileConfigured ? `v${context?.profileVersion}` : 'не подтверждён'}</p>
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>

      {notice ? <p role="status" className="rounded-md border border-success/25 bg-success-soft px-3 py-2 text-sm text-success">{notice}</p> : null}
      {error ? <Status kind="error" compact title="Действие не выполнено" description={error} /> : null}

      {context && context.warnings.length > 0 ? (
        <div className="rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-xs leading-relaxed text-warning">
          <p className="mb-1 flex items-center gap-1.5 font-medium"><AlertTriangle aria-hidden="true" className="size-3.5" /> Предупреждения сервера</p>
          <ul className="list-disc space-y-0.5 pl-5">
            {context.warnings.map((warning) => <li key={warning}>{warning}</li>)}
          </ul>
        </div>
      ) : null}

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle as="h2">Налоговый профиль</CardTitle>
              <CardDescription>
                Append-only версии: каждое сохранение создаёт новую версию, прошлые не изменяются. Метод — {PURCHASE_TAX_METHOD_LABEL}. Дата начала действует начиная с DemoCity-даты.
              </CardDescription>
            </div>
            <Badge tone="outline">Только владелец</Badge>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {profile ? (
            <div className="flex flex-wrap gap-1.5 text-xs">
              <Badge tone="success">текущая версия v{profile.version}</Badge>
              <Badge tone="neutral">{PURCHASE_REGIME_LABELS[profile.regime]}</Badge>
              <Badge tone="neutral">{PURCHASE_VAT_BASIS_LABELS[profile.vatCostBasis]}</Badge>
              <Badge tone="neutral">с {profile.effectiveFrom}</Badge>
              <Badge tone="neutral">unit_cost</Badge>
            </div>
          ) : (
            <p className="rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-xs text-warning">
              Налоговый профиль не подтверждён: налоговый расход остаётся ожидающим (pending), пока профиль не сохранён. Это не налоговая консультация.
            </p>
          )}
          {profileConflict ? (
            <Status kind="warning" compact title="Профиль изменился (версия)" description="Обновите регистр и повторите сохранение." actions={<Button variant="secondary" size="sm" onClick={() => void contextQuery.refetch()}>Обновить профиль</Button>} />
          ) : profileError ? (
            <Status kind="error" compact title="Профиль не сохранён" description={profileError} />
          ) : null}
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-xs font-medium text-muted">
              Налоговый режим
              <select className={selectClass} value={profileForm.regime} onChange={(event) => setProfileForm({ ...profileForm, regime: event.target.value as PurchaseProfileForm['regime'] })} aria-label="Налоговый режим закупок">
                {Object.entries(PURCHASE_REGIME_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
              <FieldError message={profileErrors.regime} />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-muted">
              Основа учёта НДС
              <select className={selectClass} value={profileForm.vatCostBasis} onChange={(event) => setProfileForm({ ...profileForm, vatCostBasis: event.target.value as PurchaseProfileForm['vatCostBasis'] })} aria-label="Основа учёта НДС закупок">
                {Object.entries(PURCHASE_VAT_BASIS_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
              <FieldError message={profileErrors.vatCostBasis} />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-muted">
              Дата начала действия профиля
              <Input type="date" value={profileForm.effectiveFrom} onChange={(event) => setProfileForm({ ...profileForm, effectiveFrom: event.target.value })} invalid={Boolean(profileErrors.effectiveFrom)} aria-label="Дата начала налогового профиля" />
              <FieldError message={profileErrors.effectiveFrom} />
            </label>
            <label className="flex items-start gap-2 rounded-md border border-border bg-surface px-3 py-2 text-xs text-text">
              <input type="checkbox" className="mt-0.5 size-4 accent-accent" checked={profileForm.confirmed} onChange={(event) => setProfileForm({ ...profileForm, confirmed: event.target.checked })} aria-label="Подтверждаю фактический налоговый профиль" />
              <span>
                Подтверждаю, что режим/НДС соответствуют фактическому учёту. Это не заменяет проверку бухгалтера.
                <FieldError message={profileErrors.confirmed} />
              </span>
            </label>
          </div>
          {profile && profileForm.regime !== profile.regime ? (
            <p className="rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-xs text-warning">
              Переход режима «{PURCHASE_REGIME_LABELS[profile.regime]}» → «{PURCHASE_REGIME_LABELS[profileForm.regime]}»: ранее признанные расходы не сторнируются автоматически, переходящие остатки требуют отдельной сверки (transitionReview).
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={save} loading={saveProfile.isPending} loadingLabel="Сохраняем профиль">
              <Save aria-hidden="true" />
              {profile ? 'Сохранить новую версию' : 'Подтвердить профиль'}
            </Button>
            <span className="text-[11px] text-muted">version {context?.profileVersion ?? 0} · append-only, PATCH не перезаписывает историю.</span>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle as="h2">Регистр партий</CardTitle>
              <CardDescription>Поступления/себестоимость/оплаты/распределения. estimated признаётся только по подтверждённой первичке, оплате и реализации; это подготовка, не КУДиР.</CardDescription>
            </div>
            <Badge tone="neutral">{context?.total ?? 0} строк</Badge>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-6">
            <label className="flex flex-col gap-1 text-[11px] font-medium text-muted">
              С даты
              <Input type="date" value={filters.from} onChange={(event) => applyFilters({ from: event.target.value })} aria-label="Закупки с даты" />
            </label>
            <label className="flex flex-col gap-1 text-[11px] font-medium text-muted">
              По дату
              <Input type="date" value={filters.to} onChange={(event) => applyFilters({ to: event.target.value })} aria-label="Закупки по дату" />
            </label>
            <label className="flex flex-col gap-1 text-[11px] font-medium text-muted sm:col-span-2 xl:col-span-2">
              Поиск (артикул/бренд/имя/заказ/поставщик)
              <Input value={filters.query} onChange={(event) => applyFilters({ query: event.target.value })} placeholder="например BOSCH или №41" aria-label="Поиск по закупкам" />
            </label>
            <div className="flex items-end">
              <Button variant="secondary" size="sm" onClick={() => setFilters(defaultPurchaseFilters())}>Сбросить</Button>
            </div>
            <div className="flex items-end text-[11px] text-muted">Сегодня DemoCity: {todayDemoCity()}</div>
          </div>
          {filterError ? <p role="alert" className="text-xs text-danger">{filterError}</p> : null}

          {contextQuery.isPending ? (
            <p className="text-sm text-muted">Загружаем строки…</p>
          ) : lines.length === 0 ? (
            <Status kind="empty" compact title="Строк за период нет" description="Измените период/поиск. Пустой регистр — честное состояние; налоги не рассчитываются." />
          ) : (
            <>
              <div className="overflow-x-auto rounded-md border border-border">
                <table className="w-full min-w-[980px] text-left text-xs">
                  <thead className="bg-surface-2">
                    <tr>
                      <th className="px-2 py-1.5">Товар</th>
                      <th className="px-2 py-1.5">Поставщик/склад</th>
                      <th className="px-2 py-1.5">Заказ</th>
                      <th className="px-2 py-1.5 text-right">qty/onHand/sold</th>
                      <th className="px-2 py-1.5 text-right">unitCost</th>
                      <th className="px-2 py-1.5 text-right">purchase/paid/unpaid</th>
                      <th className="px-2 py-1.5 text-right">recognized/pending</th>
                      <th className="px-2 py-1.5">Проверка</th>
                      <th className="px-2 py-1.5" />
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((line) => (
                      <tr key={line.lotId} className="border-t border-border align-top">
                        <td className="px-2 py-1.5">
                          <p className="font-mono text-[11px]">{line.brand} / {line.article}</p>
                          <p className="text-[11px] text-muted">{line.name}</p>
                          <p className="text-[10px] text-muted">получено {formatShortDateTime(line.receivedAt)} · поступление {line.receiptNumber}</p>
                        </td>
                        <td className="px-2 py-1.5 text-[11px] text-muted">{line.supplierId ?? '—'}<br />{line.warehouseCode}</td>
                        <td className="px-2 py-1.5 text-[11px]">{line.orderNumber ? `№${line.orderNumber}` : '—'}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{line.quantity} / {line.onHandQuantity} / {line.soldQuantity}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{formatRub(line.unitCost)}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{formatRub(line.purchaseTotal)}<br /><span className="text-success">{formatRub(line.supplierPaid)}</span><br /><span className="text-warning">{formatRub(line.unpaid)}</span></td>
                        <td className="px-2 py-1.5 text-right tabular-nums">
                          <span className="text-text">{formatRub(line.recognizedGoodsExpense)}</span><br />
                          <span className="text-muted">pending {formatRub(line.pendingGoodsExpense)}</span>
                          {line.taxDoesNotReduce ? <div><Badge tone="warning">не уменьшает</Badge></div> : null}
                        </td>
                        <td className="px-2 py-1.5">
                          <VerificationBadge line={line} />
                          {line.pendingReasons.length > 0 ? (
                            <p className="mt-0.5 text-[10px] text-muted">{line.pendingReasons.map(pendingReasonLabel).join('; ')}</p>
                          ) : null}
                        </td>
                        <td className="px-2 py-1.5">
                          <div className="flex flex-col gap-1">
                            <Button size="sm" variant="ghost" onClick={() => openVerify(line)} aria-label={`Проверить первичку ${line.lotId}`}>
                              <ShieldCheck aria-hidden="true" /> Первичка
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => openAllocate(line)} aria-label={`Распределить оплату ${line.lotId}`}>
                              <Wallet aria-hidden="true" /> Распределить
                            </Button>
                            {activeAllocations(line).length > 0 ? (
                              <details className="text-[10px] text-muted">
                                <summary className="cursor-pointer">Распределения: {activeAllocations(line).length}</summary>
                                <ul className="mt-0.5 space-y-1">
                                  {line.allocations.map((allocation) => (
                                    <li key={allocation.id} className="flex flex-wrap items-center gap-1">
                                      <span>{formatRub(allocation.amount)} · {allocation.expenseDescription || allocation.expenseEntryId}</span>
                                      {allocationActive(allocation) ? (
                                        <Button size="sm" variant="ghost" onClick={() => openReverse(line, allocation)} aria-label={`Сторнировать распределение ${allocation.id}`}>
                                          <RotateCcw aria-hidden="true" /> Сторно
                                        </Button>
                                      ) : (
                                        <Badge tone="neutral">сторно</Badge>
                                      )}
                                    </li>
                                  ))}
                                </ul>
                              </details>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-muted">стр. {context?.page ?? 1} из {Math.max(1, pages)} · всего {context?.total ?? 0}</span>
                <div className="flex gap-1.5">
                  <Button variant="ghost" size="sm" disabled={(context?.page ?? 1) <= 1 || contextQuery.isFetching} onClick={() => setFilters((current) => ({ ...current, page: Math.max(1, current.page - 1) }))}>Назад</Button>
                  <Button variant="ghost" size="sm" disabled={(context?.page ?? 1) >= pages || contextQuery.isFetching} onClick={() => setFilters((current) => ({ ...current, page: current.page + 1 }))}>Вперёд</Button>
                </div>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle as="h2">Доступные расходы</CardTitle>
              <CardDescription>Расходы финансового журнала с доступным остатком. Распределение привязывает оплату к партии, но не отправляет деньги и не создаёт повторный расход.</CardDescription>
            </div>
            <Badge tone="neutral">{expenses.length} расходов</Badge>
          </div>
        </CardHeader>
        <CardContent>
          {expenses.length === 0 ? (
            <Status kind="empty" compact title="Нет расходов для распределения" description="Добавьте расход в финансовый журнал или проверьте категории; распределение не создаёт деньги." />
          ) : (
            <div className="overflow-x-auto rounded-md border border-border">
              <table className="w-full min-w-[640px] text-left text-xs">
                <thead className="bg-surface-2">
                  <tr><th className="px-2 py-1.5">Описание</th><th className="px-2 py-1.5">Категория</th><th className="px-2 py-1.5">Дата</th><th className="px-2 py-1.5 text-right">amount</th><th className="px-2 py-1.5 text-right">allocated</th><th className="px-2 py-1.5 text-right">available</th></tr>
                </thead>
                <tbody>
                  {expenses.map((expense: PurchaseExpenseChoiceDto) => (
                    <tr key={expense.id} className="border-t border-border">
                      <td className="px-2 py-1.5">{expense.description}</td>
                      <td className="px-2 py-1.5 text-muted">{expense.category ?? '—'}</td>
                      <td className="px-2 py-1.5 text-muted">{formatShortDateTime(expense.occurredAt)}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{formatRub(expense.amount)}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{formatRub(expense.allocated)}</td>
                      <td className="px-2 py-1.5 text-right font-medium tabular-nums">{formatRub(expense.available)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <details className="rounded-md border border-border bg-surface p-3 text-xs text-muted">
        <summary className="cursor-pointer font-medium text-text"><AlertTriangle aria-hidden="true" className="mr-1 inline size-3.5 text-warning" /> Ограничения закупочного учёта 10J2</summary>
        <ul className="mt-1 list-disc space-y-0.5 pl-5">
          {PURCHASE_LIMITATIONS.map((limitation) => <li key={limitation}>{limitation}</li>)}
        </ul>
      </details>

      <Modal
        open={verifyTarget !== null}
        onOpenChange={(open) => { if (!open) setVerifyTarget(null) }}
        title="Проверка первички"
        description="Append-only проверка поступления. Подтверждение требует номер и дату документа поставщика; это не налоговая декларация."
        footer={
          <>
            <Dialog.Close asChild><Button variant="ghost" disabled={verifying}>Отмена</Button></Dialog.Close>
            <Button onClick={submitVerify} loading={verifying} loadingLabel="Сохраняем проверку"><ShieldCheck aria-hidden="true" /> Сохранить проверку</Button>
          </>
        }
      >
        {verifyError ? <div className="mb-3"><Status kind="error" compact title="Проверка не сохранена" description={verifyError} /></div> : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex items-start gap-2 rounded-md border border-border bg-surface px-3 py-2 text-xs text-text sm:col-span-2">
            <input type="checkbox" className="mt-0.5 size-4 accent-accent" checked={verifyForm.confirmed} onChange={(event) => setVerifyForm({ ...verifyForm, confirmed: event.target.checked })} aria-label="Подтвердить первичку" />
            <span>Первичка подтверждена (номер/дата документа обязательны). Снятая галочка = «не подтверждено» с основанием.</span>
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted sm:col-span-2">
            Основание (2..500)
            <Input value={verifyForm.reason} onChange={(event) => setVerifyForm({ ...verifyForm, reason: event.target.value })} invalid={Boolean(verifyErrors.reason)} aria-label="Основание проверки первички" />
            <FieldError message={verifyErrors.reason} />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            Номер документа поставщика
            <Input value={verifyForm.supplierDocumentNumber} onChange={(event) => setVerifyForm({ ...verifyForm, supplierDocumentNumber: event.target.value })} invalid={Boolean(verifyErrors.supplierDocumentNumber)} aria-label="Номер документа поставщика" />
            <FieldError message={verifyErrors.supplierDocumentNumber} />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            Дата документа поставщика
            <Input type="date" value={verifyForm.supplierDocumentDate} onChange={(event) => setVerifyForm({ ...verifyForm, supplierDocumentDate: event.target.value })} invalid={Boolean(verifyErrors.supplierDocumentDate)} aria-label="Дата документа поставщика" />
            <FieldError message={verifyErrors.supplierDocumentDate} />
          </label>
        </div>
      </Modal>

      <Modal
        open={allocateTarget !== null}
        onOpenChange={(open) => { if (!open) setAllocateTarget(null) }}
        title="Распределить оплату на партию"
        description="Выберите существующий расход с доступным остатком и укажите сумму. Деньги не отправляются; повтор с тем же requestId не создаёт дубль."
        footer={
          <>
            <Dialog.Close asChild><Button variant="ghost" disabled={allocating}>Отмена</Button></Dialog.Close>
            <Button onClick={submitAllocate} loading={allocating} loadingLabel="Распределяем"><Wallet aria-hidden="true" /> Распределить</Button>
          </>
        }
      >
        {allocateError ? <div className="mb-3"><Status kind="error" compact title="Распределение не создано" description={allocateError} /></div> : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-xs font-medium text-muted sm:col-span-2">
            Расход с доступным остатком
            <select className={selectClass} value={allocateForm.expenseEntryId} onChange={(event) => setAllocateForm({ ...allocateForm, expenseEntryId: event.target.value })} aria-label="Расход для распределения">
              <option value="">Выберите расход</option>
              {expenses.map((expense) => <option key={expense.id} value={expense.id}>{expense.description} · available {formatRub(expense.available)}</option>)}
            </select>
            <FieldError message={allocateErrors.expenseEntryId} />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            Сумма, ₽ (2 знака)
            <Input value={allocateForm.amount} onChange={(event) => setAllocateForm({ ...allocateForm, amount: event.target.value })} invalid={Boolean(allocateErrors.amount)} aria-label="Сумма распределения" />
            <FieldError message={allocateErrors.amount} />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            Дата (DemoCity; пусто — сегодня)
            <Input type="date" value={allocateForm.occurredAt} onChange={(event) => setAllocateForm({ ...allocateForm, occurredAt: event.target.value })} invalid={Boolean(allocateErrors.occurredAt)} aria-label="Дата распределения" />
            <FieldError message={allocateErrors.occurredAt} />
          </label>
          <label className="flex flex.col flex-col gap-1 text-xs font-medium text-muted sm:col-span-2">
            Основание (2..500)
            <Input value={allocateForm.reason} onChange={(event) => setAllocateForm({ ...allocateForm, reason: event.target.value })} invalid={Boolean(allocateErrors.reason)} aria-label="Основание распределения" />
            <FieldError message={allocateErrors.reason} />
          </label>
        </div>
        {allocateTarget ? (
          <p className="mt-2 text-[11px] text-muted">
            Партия: {allocateTarget.brand} / {allocateTarget.article} · purchase {formatRub(allocateTarget.purchaseTotal)} · paid {formatRub(allocateTarget.supplierPaid)} · unpaid {formatRub(allocateTarget.unpaid)}
          </p>
        ) : null}
      </Modal>

      <Modal
        open={reverseTarget !== null}
        onOpenChange={(open) => { if (!open) setReverseTarget(null) }}
        title="Сторнировать распределение?"
        description="Исходная привязка не удаляется: создаётся компенсирующее сторно. Повтор с тем же requestId не создаёт дубль."
        footer={
          <>
            <Dialog.Close asChild><Button variant="ghost" disabled={reversing}>Отмена</Button></Dialog.Close>
            <Button variant="danger" onClick={submitReverse} loading={reversing} loadingLabel="Сторнируем"><RotateCcw aria-hidden="true" /> Сторнировать</Button>
          </>
        }
      >
        {reverseError ? <div className="mb-3"><Status kind="error" compact title="Сторно не создано" description={reverseError} /></div> : null}
        <label className="flex flex-col gap-1 text-xs font-medium text-muted">
          Основание сторно (2..500)
          <Input value={reverseReason} onChange={(event) => setReverseReason(event.target.value)} aria-label="Основание сторно" />
        </label>
        {reverseTarget ? <p className="mt-2 text-[11px] text-muted">{formatRub(reverseTarget.allocation.amount)} · {reverseTarget.allocation.expenseDescription}</p> : null}
      </Modal>
    </div>
  )
}

void Boxes
void CheckCircle2
void ApiError
