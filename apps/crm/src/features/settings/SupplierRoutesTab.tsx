import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, Status } from '@autopartsdemo/ui'
import * as Dialog from '@radix-ui/react-dialog'
import { Archive, Copy, Pencil, Plus, RefreshCw, RotateCcw, Trash2, Upload } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'

import { ApiError } from '../../lib/api'
import type { SupplierDto } from '../../lib/catalog-api'
import type {
  BulkRouteResult,
  SupplierRouteDeliveryMode,
  SupplierRouteDraftInput,
  SupplierRouteDto,
} from '../../lib/supplier-routes-api'
import { describeRouteError } from '../../lib/supplier-routes-api'
import {
  BULK_ROUTES_EXAMPLE,
  ROUTE_DELIVERY_LABELS,
  canManageSupplierRoutes,
  emptySupplierRouteForm,
  parseBulkRoutesJson,
  routeDeliveryLabel,
  routePresentationPreview,
  routeStatusLabel,
  routeToForm,
  summarizeBulkFailures,
  summarizeRouteFilters,
  validateSupplierRouteForm,
  type SupplierRouteForm,
} from '../../lib/supplier-routes-model'
import type { Role } from '../../lib/rbac'
import { useSession } from '../../lib/session'
import { formatShortDateTime } from '../../lib/format'
import { useSuppliersQuery } from '../catalog/queries'
import { Modal } from '../orders/OrderDialogs'
import {
  useArchiveSupplierRouteMutation,
  useBulkCreateSupplierRoutesMutation,
  useCopySupplierRouteMutation,
  useCreateSupplierRouteMutation,
  useDeleteSupplierRouteMutation,
  usePatchSupplierRouteMutation,
  useSupplierRoutesQuery,
} from './routes-queries'

const selectClass =
  'h-11 w-full rounded-md border border-border-strong bg-surface px-3 text-sm text-text ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-bg'
const textareaClass =
  'min-h-[76px] w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-text ' +
  'placeholder:text-muted/75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-bg'

function FieldError({ message }: { message: string | undefined }) {
  if (!message) return null
  return (
    <span role="alert" className="text-xs font-medium text-danger">
      {message}
    </span>
  )
}

// ── форма маршрута ─────────────────────────────────────────────────────────

function RouteFormDialog({
  open,
  onOpenChange,
  route,
  pending,
  serverError,
  conflict,
  onReload,
  onSubmit,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  route: SupplierRouteDto | null
  pending: boolean
  serverError: string | null
  conflict: boolean
  onReload: () => void
  onSubmit: (payload: SupplierRouteDraftInput) => Promise<void>
}) {
  const [form, setForm] = useState<SupplierRouteForm>(emptySupplierRouteForm)
  const [errors, setErrors] = useState<Partial<Record<keyof SupplierRouteForm, string>>>({})
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    setForm(route ? routeToForm(route) : emptySupplierRouteForm())
    setErrors({})
    setSaving(false)
  }, [open, route])

  function update<K extends keyof SupplierRouteForm>(key: K, value: SupplierRouteForm[K]): void {
    setForm((current) => ({ ...current, [key]: value }))
    setErrors((current) => {
      if (!(key in current)) return current
      const next = { ...current }
      delete next[key]
      return next
    })
  }

  async function submit(): Promise<void> {
    if (saving || pending) return
    const validation = validateSupplierRouteForm(form)
    if (!validation.ok || !validation.payload) {
      setErrors(validation.errors)
      return
    }
    setErrors({})
    setSaving(true)
    try {
      await onSubmit(validation.payload)
      onOpenChange(false)
    } catch {
      // Ошибка уже показана родителем через serverError; форма остаётся открытой.
    } finally {
      setSaving(false)
    }
  }

  const preview = routePresentationPreview(form)
  const textDelivery = form.deliveryMode === 'text'
  const numericDelivery = form.deliveryMode === 'fixed' || form.deliveryMode === 'add'

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={route ? `Маршрут «${route.name}»` : 'Новый маршрут поставщика'}
      description="Маршрут меняет представление предложений (название, цвет, срок), но не исходные цены/остатки. Версия защищает от параллельных правок."
      footer={
        <>
          <Dialog.Close asChild>
            <Button variant="ghost" disabled={saving || pending}>
              Отмена
            </Button>
          </Dialog.Close>
          <Button onClick={() => void submit()} loading={saving || pending} loadingLabel="Сохраняем маршрут">
            {route ? 'Сохранить изменения' : 'Создать маршрут'}
          </Button>
        </>
      }
    >
      {conflict ? (
        <div className="mb-3">
          <Status
            kind="warning"
            compact
            title="Маршрут уже изменён"
            description="Данные устарели. Обновите список и повторите."
            actions={
              <Button variant="secondary" size="sm" onClick={onReload}>
                <RotateCcw aria-hidden="true" />
                Обновить данные
              </Button>
            }
          />
        </div>
      ) : serverError ? (
        <div className="mb-3">
          <Status kind="error" compact title="Маршрут не сохранён" description={serverError} />
        </div>
      ) : null}

      <div className="flex flex-col gap-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            Название <span className="text-danger">*</span>
            <Input name="routeName" value={form.name} onChange={(event) => update('name', event.target.value)} invalid={Boolean(errors.name)} aria-label="Название маршрута" />
            <FieldError message={errors.name} />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            Код (необязательно)
            <Input name="routeCode" value={form.code} onChange={(event) => update('code', event.target.value)} placeholder="ROSSKO-FAST" invalid={Boolean(errors.code)} aria-label="Код маршрута" />
            <FieldError message={errors.code} />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            Приоритет (меньше — раньше)
            <Input name="routePriority" inputMode="numeric" value={form.priority} onChange={(event) => update('priority', event.target.value)} invalid={Boolean(errors.priority)} aria-label="Приоритет маршрута" />
            <FieldError message={errors.priority} />
          </label>
          <label className="flex items-center gap-2 self-end rounded-md border border-border bg-surface px-3 py-2.5 text-sm text-text">
            <input type="checkbox" className="size-4 accent-accent" checked={form.enabled} onChange={(event) => update('enabled', event.target.checked)} aria-label="Маршрут включён" />
            Маршрут включён
          </label>
        </div>

        <label className="flex flex-col gap-1 text-xs font-medium text-muted">
          Склады (по одному или через запятую; пусто — все склады)
          <textarea className={textareaClass} value={form.warehouseIds} onChange={(event) => update('warehouseIds', event.target.value)} placeholder="msk\nspb" aria-label="Склады маршрута" />
          <FieldError message={errors.warehouseIds} />
        </label>

        <div className="rounded-md border border-border p-3">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Фильтры (literal, без regex)</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-xs font-medium text-muted">
              Бренды — include
              <textarea className={textareaClass} value={form.brandsInclude} onChange={(event) => update('brandsInclude', event.target.value)} aria-label="Бренды include" />
              <FieldError message={errors.brandsInclude} />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-muted">
              Бренды — exclude
              <textarea className={textareaClass} value={form.brandsExclude} onChange={(event) => update('brandsExclude', event.target.value)} aria-label="Бренды exclude" />
              <FieldError message={errors.brandsExclude} />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-muted">
              Артикулы — include
              <textarea className={textareaClass} value={form.articlesInclude} onChange={(event) => update('articlesInclude', event.target.value)} aria-label="Артикулы include" />
              <FieldError message={errors.articlesInclude} />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-muted">
              Артикулы — exclude
              <textarea className={textareaClass} value={form.articlesExclude} onChange={(event) => update('articlesExclude', event.target.value)} aria-label="Артикулы exclude" />
              <FieldError message={errors.articlesExclude} />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-muted">
              Описание — include
              <textarea className={textareaClass} value={form.descriptionInclude} onChange={(event) => update('descriptionInclude', event.target.value)} aria-label="Описание include" />
              <FieldError message={errors.descriptionInclude} />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-muted">
              Описание — exclude
              <textarea className={textareaClass} value={form.descriptionExclude} onChange={(event) => update('descriptionExclude', event.target.value)} aria-label="Описание exclude" />
              <FieldError message={errors.descriptionExclude} />
            </label>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            Закупочная цена от, ₽
            <Input name="routePriceFrom" inputMode="decimal" value={form.priceFromRub} onChange={(event) => update('priceFromRub', event.target.value)} invalid={Boolean(errors.priceFromRub)} aria-label="Цена от" />
            <FieldError message={errors.priceFromRub} />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            Закупочная цена до, ₽ (не включается)
            <Input name="routePriceTo" inputMode="decimal" value={form.priceToRub} onChange={(event) => update('priceToRub', event.target.value)} invalid={Boolean(errors.priceToRub)} aria-label="Цена до" />
            <FieldError message={errors.priceToRub} />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            Исходный срок от, ч
            <Input name="routeHoursFrom" inputMode="numeric" value={form.sourceHoursFrom} onChange={(event) => update('sourceHoursFrom', event.target.value)} invalid={Boolean(errors.sourceHoursFrom)} aria-label="Исходный срок от" />
            <FieldError message={errors.sourceHoursFrom} />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            Исходный срок до, ч (не включается)
            <Input name="routeHoursTo" inputMode="numeric" value={form.sourceHoursTo} onChange={(event) => update('sourceHoursTo', event.target.value)} invalid={Boolean(errors.sourceHoursTo)} aria-label="Исходный срок до" />
            <FieldError message={errors.sourceHoursTo} />
          </label>
        </div>

        <div className="rounded-md border border-border p-3">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Представление в проценке</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-xs font-medium text-muted">
              Цвет (#rrggbb)
              <div className="flex items-center gap-2">
                <Input name="routeColor" value={form.color} onChange={(event) => update('color', event.target.value)} placeholder="#2f7cf6" invalid={Boolean(errors.color)} aria-label="Цвет маршрута" />
                <span className="size-9 shrink-0 rounded-md border border-border" style={{ backgroundColor: /^#[0-9a-fA-F]{6}$/u.test(form.color.trim()) ? form.color.trim() : 'transparent' }} aria-hidden="true" />
              </div>
              <FieldError message={errors.color} />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-muted">
              Режим срока
              <select className={selectClass} value={form.deliveryMode} onChange={(event) => update('deliveryMode', event.target.value as SupplierRouteDeliveryMode)} aria-label="Режим срока">
                {Object.entries(ROUTE_DELIVERY_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {numericDelivery ? (
              <>
                <label className="flex flex-col gap-1 text-xs font-medium text-muted">
                  Срок мин, ч
                  <Input name="routeDeliveryMin" inputMode="numeric" value={form.deliveryMinHours} onChange={(event) => update('deliveryMinHours', event.target.value)} invalid={Boolean(errors.deliveryMinHours)} aria-label="Срок минимум часов" />
                  <FieldError message={errors.deliveryMinHours} />
                </label>
                <label className="flex flex-col gap-1 text-xs font-medium text-muted">
                  Срок макс, ч
                  <Input name="routeDeliveryMax" inputMode="numeric" value={form.deliveryMaxHours} onChange={(event) => update('deliveryMaxHours', event.target.value)} invalid={Boolean(errors.deliveryMaxHours)} aria-label="Срок максимум часов" />
                  <FieldError message={errors.deliveryMaxHours} />
                </label>
              </>
            ) : null}
            {textDelivery ? (
              <label className="flex flex-col gap-1 text-xs font-medium text-muted sm:col-span-2">
                Текст срока
                <Input name="routeDeliveryText" value={form.deliveryText} onChange={(event) => update('deliveryText', event.target.value)} placeholder="например: уточняйте при заказе" invalid={Boolean(errors.deliveryText)} aria-label="Текст срока" />
                <FieldError message={errors.deliveryText} />
              </label>
            ) : null}
          </div>

          <div className="mt-3 rounded-md border border-border bg-surface-2/40 px-3 py-2">
            <p className="text-[11px] uppercase tracking-wide text-muted">Предпросмотр</p>
            <p className="mt-1 flex flex-wrap items-center gap-2 text-sm font-medium text-text">
              <span className="inline-block size-2.5 rounded-full" style={{ backgroundColor: preview.color ?? '#9ca3af' }} aria-hidden="true" />
              {preview.title}
            </p>
            <p className="text-xs text-muted">{preview.deliveryLabel}</p>
            <p className="mt-1 text-[11px] text-muted">{preview.note}</p>
          </div>
        </div>
      </div>
    </Modal>
  )
}

// ── импорт ────────────────────────────────────────────────────────────────

function BulkImportDialog({
  open,
  onOpenChange,
  pending,
  supplierTitle,
  onImport,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  pending: boolean
  supplierTitle: string
  onImport: (items: SupplierRouteDraftInput[]) => Promise<BulkRouteResult>
}) {
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<BulkRouteResult | null>(null)
  const [importing, setImporting] = useState(false)

  useEffect(() => {
    if (open) {
      setText('')
      setError(null)
      setResult(null)
      setImporting(false)
    }
  }, [open])

  async function submit(): Promise<void> {
    if (importing || pending) return
    const parsed = parseBulkRoutesJson(text)
    if (!parsed.ok || !parsed.items) {
      setError(parsed.error ?? 'Проверьте JSON')
      return
    }
    setError(null)
    setImporting(true)
    try {
      setResult(await onImport(parsed.items))
    } catch (importError) {
      setError(describeRouteError(importError))
    } finally {
      setImporting(false)
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={`Импорт маршрутов: ${supplierTitle}`}
      description="JSON-массив маршрутов (не более 100). Сервер создаёт валидные записи и возвращает честный отчёт created/failed по каждому элементу."
      footer={
        <>
          <Dialog.Close asChild>
            <Button variant="ghost" disabled={importing || pending}>
              Закрыть
            </Button>
          </Dialog.Close>
          <Button onClick={() => void submit()} loading={importing || pending} loadingLabel="Импортируем">
            <Upload aria-hidden="true" />
            Импортировать
          </Button>
        </>
      }
    >
      {error ? (
        <div className="mb-3">
          <Status kind="error" compact title="Импорт не выполнен" description={error} />
        </div>
      ) : null}
      <div className="flex flex-col gap-3">
        <label className="flex flex-col gap-1 text-xs font-medium text-muted">
          JSON маршрутов
          <textarea className={`${textareaClass} min-h-[180px] font-mono text-xs`} value={text} onChange={(event) => setText(event.target.value)} placeholder={BULK_ROUTES_EXAMPLE} aria-label="JSON маршрутов для импорта" disabled={importing || pending} />
        </label>
        <details className="text-xs text-muted">
          <summary className="cursor-pointer select-none">Пример JSON</summary>
          <pre className="mt-1 max-h-48 overflow-auto rounded-md border border-border bg-surface-2/40 p-2 font-mono text-[10px]">{BULK_ROUTES_EXAMPLE}</pre>
        </details>
        {result ? (
          <div className="rounded-md border border-border bg-surface-2/40 px-3 py-2 text-xs">
            <p className="font-medium text-text">
              Создано: {result.created} · ошибок: {result.failed.length}
            </p>
            {result.failed.length > 0 ? (
              <ul className="mt-1 list-disc pl-5 text-danger" aria-label="Ошибки импорта">
                {result.failed.map((failure) => (
                  <li key={failure.index}>#{failure.index + 1}: {failure.error}</li>
                ))}
              </ul>
            ) : null}
            <p className="mt-1 text-muted">{summarizeBulkFailures(result.failed) || 'Все элементы импортированы.'}</p>
          </div>
        ) : null}
      </div>
    </Modal>
  )
}

// ── вкладка ───────────────────────────────────────────────────────────────

export function SupplierRoutesTab() {
  const session = useSession()
  const role: Role | null = session.status === 'authenticated' ? session.user.role : null
  const suppliersQuery = useSuppliersQuery()
  const suppliers: SupplierDto[] = suppliersQuery.data ?? []
  const [supplierId, setSupplierId] = useState<string | null>(null)
  const [showArchived, setShowArchived] = useState(false)
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<SupplierRouteDto | null>(null)
  const [copyTarget, setCopyTarget] = useState<SupplierRouteDto | null>(null)
  const [archiveTarget, setArchiveTarget] = useState<SupplierRouteDto | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<SupplierRouteDto | null>(null)
  const [bulkOpen, setBulkOpen] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [formServerError, setFormServerError] = useState<string | null>(null)
  const [conflict, setConflict] = useState(false)
  const [busyRouteId, setBusyRouteId] = useState<string | null>(null)
  const [copyName, setCopyName] = useState('')
  const [copyCode, setCopyCode] = useState('')
  const [copyError, setCopyError] = useState<string | null>(null)

  useEffect(() => {
    if (supplierId === null && suppliers.length > 0) setSupplierId(suppliers[0]!.id)
  }, [supplierId, suppliers])

  const routesQuery = useSupplierRoutesQuery(supplierId)
  const createMutation = useCreateSupplierRouteMutation(supplierId)
  const patchMutation = usePatchSupplierRouteMutation(supplierId)
  const copyMutation = useCopySupplierRouteMutation(supplierId)
  const archiveMutation = useArchiveSupplierRouteMutation(supplierId)
  const deleteMutation = useDeleteSupplierRouteMutation(supplierId)
  const bulkMutation = useBulkCreateSupplierRoutesMutation(supplierId)

  const supplier = suppliers.find((item) => item.id === supplierId) ?? null
  const routes = useMemo(() => routesQuery.data ?? [], [routesQuery.data])
  const visibleRoutes = useMemo(
    () => routes.filter((route) => showArchived || route.archivedAt === null),
    [routes, showArchived],
  )
  const activeCount = routes.filter((route) => route.enabled && !route.archivedAt).length
  const canManage = role !== null && canManageSupplierRoutes(role)

  function openCreate(): void {
    setEditing(null)
    setConflict(false)
    setFormServerError(null)
    setFormOpen(true)
  }

  function openEdit(route: SupplierRouteDto): void {
    setEditing(route)
    setConflict(false)
    setFormServerError(null)
    setFormOpen(true)
  }

  function submitForm(payload: SupplierRouteDraftInput): Promise<void> {
    setFormServerError(null)
    setConflict(false)
    if (!canManage) return Promise.reject(new Error('нет прав'))
    return (editing
      ? patchMutation.mutateAsync({ ...payload, routeId: editing.id, expectedVersion: editing.version })
      : createMutation.mutateAsync(payload)
    )
      .then(() => {
        setNotice(editing ? 'Маршрут сохранён.' : 'Маршрут создан.')
        setEditing(null)
      })
      .catch((error: unknown) => {
        if (error instanceof ApiError && error.code === 'VERSION_CONFLICT') setConflict(true)
        setFormServerError(describeRouteError(error))
        throw error
      })
  }

  function toggleEnabled(route: SupplierRouteDto): void {
    if (!canManage) return
    setBusyRouteId(route.id)
    setActionError(null)
    patchMutation
      .mutateAsync({ routeId: route.id, expectedVersion: route.version, enabled: !route.enabled })
      .then(() => setNotice(route.enabled ? 'Маршрут выключен.' : 'Маршрут включён.'))
      .catch((error: unknown) => setActionError(describeRouteError(error)))
      .finally(() => setBusyRouteId(null))
  }

  function openCopy(route: SupplierRouteDto): void {
    setCopyTarget(route)
    setCopyName(`${route.name} (копия)`)
    setCopyCode('')
    setCopyError(null)
  }

  function submitCopy(): void {
    if (!copyTarget) return
    setCopyError(null)
    copyMutation
      .mutateAsync({ routeId: copyTarget.id, expectedVersion: copyTarget.version, name: copyName.trim(), code: copyCode.trim() || undefined })
      .then(() => {
        setNotice('Копия маршрута создана (выключена).')
        setCopyTarget(null)
      })
      .catch((error: unknown) => setCopyError(describeRouteError(error)))
  }

  function submitArchive(archived: boolean): void {
    if (!archiveTarget) return
    setBusyRouteId(archiveTarget.id)
    setActionError(null)
    archiveMutation
      .mutateAsync({ routeId: archiveTarget.id, archived, expectedVersion: archiveTarget.version })
      .then(() => {
        setNotice(archived ? 'Маршрут в архиве. Его активные предложения больше не применяются.' : 'Маршрут восстановлен из архива.')
        setArchiveTarget(null)
      })
      .catch((error: unknown) => setActionError(describeRouteError(error)))
      .finally(() => setBusyRouteId(null))
  }

  function submitDelete(): void {
    if (!deleteTarget) return
    setBusyRouteId(deleteTarget.id)
    setActionError(null)
    deleteMutation
      .mutateAsync(deleteTarget.id)
      .then(() => {
        setNotice('Маршрут удалён безвозвратно.')
        setDeleteTarget(null)
      })
      .catch((error: unknown) => setActionError(describeRouteError(error)))
      .finally(() => setBusyRouteId(null))
  }

  if (!session.status || role === null) return null

  if (!canManage) {
    return (
      <Status kind="warning" title="Нет доступа к маршрутам" description="Маршруты поставщиков настраивает владелец (settings:manage)." />
    )
  }

  return (
    <div className="set2-stack">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle as="h2">Маршруты поставщиков</CardTitle>
              <CardDescription>
                Представление предложений в проценке: склады, literal include/exclude, диапазоны цены и срока, цвет и режим
                срока. Исходные цены/остатки поставщика не меняются.
              </CardDescription>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <Button size="sm" onClick={openCreate} disabled={supplierId === null}>
                <Plus aria-hidden="true" />
                Новый маршрут
              </Button>
              <Button size="sm" variant="secondary" onClick={() => setBulkOpen(true)} disabled={supplierId === null}>
                <Upload aria-hidden="true" />
                Импорт (до 100)
              </Button>
              <Button variant="ghost" size="sm" onClick={() => void routesQuery.refetch()} loading={routesQuery.isFetching} loadingLabel="Обновляем" aria-label="Обновить маршруты">
                <RefreshCw aria-hidden="true" />
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
            <label className="flex flex-col gap-1 text-xs font-medium text-muted">
              Поставщик
              <select className={selectClass} value={supplierId ?? ''} onChange={(event) => setSupplierId(event.target.value || null)} aria-label="Поставщик маршрутов">
                {suppliers.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.title} ({item.id})
                  </option>
                ))}
              </select>
            </label>
            <div className="flex items-end">
              <Badge tone="neutral" dot>
                {activeCount} активных · {routes.length} всего
              </Badge>
            </div>
            <label className="flex items-end gap-2 text-xs text-muted">
              <input type="checkbox" className="size-4 accent-accent" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} aria-label="Показать архивные маршруты" />
              Показать архивные
            </label>
          </div>

          {notice ? (
            <p role="status" className="rounded-md border border-success/25 bg-success-soft px-3 py-2 text-sm text-success">
              {notice}
            </p>
          ) : null}
          {actionError ? <Status kind="error" compact title="Действие с маршрутом не выполнено" description={actionError} /> : null}

          {suppliersQuery.isPending ? (
            <p className="text-sm text-muted">Загружаем поставщиков…</p>
          ) : suppliersQuery.error ? (
            <Status kind="error" compact title="Поставщики не загружены" description="Проверьте API и повторите." />
          ) : routesQuery.isPending ? (
            <p className="text-sm text-muted">Загружаем маршруты…</p>
          ) : routesQuery.error ? (
            <Status
              kind="error"
              compact
              title="Маршруты не загружены"
              description={describeRouteError(routesQuery.error)}
              actions={
                <Button variant="secondary" size="sm" onClick={() => void routesQuery.refetch()}>
                  Повторить
                </Button>
              }
            />
          ) : visibleRoutes.length === 0 ? (
            <Status
              kind="empty"
              compact
              title="Маршрутов нет"
              description="Создайте маршрут или импортируйте JSON. Без маршрутов проценка показывает предложения поставщика без изменений."
            />
          ) : (
            <ul className="flex flex-col gap-2" aria-label="Маршруты поставщика">
              {visibleRoutes.map((route) => {
                const status = routeStatusLabel(route)
                const filters = summarizeRouteFilters(route)
                const busy = busyRouteId === route.id
                return (
                  <li key={route.id} className="set2-item rounded-md border border-border bg-surface p-3">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="inline-block size-2.5 rounded-full" style={{ backgroundColor: route.color ?? '#9ca3af' }} aria-hidden="true" />
                          <span className="text-sm font-semibold text-text">{route.name}</span>
                          {route.code ? <Badge tone="outline" className="font-mono">{route.code}</Badge> : null}
                          <Badge tone={status.tone}>{status.label}</Badge>
                          <Badge tone="neutral">priority {route.priority}</Badge>
                        </div>
                        <p className="mt-1 text-xs text-muted">
                          {routeDeliveryLabel(route.delivery)} · версия {route.version} · обновлён {formatShortDateTime(route.updatedAt)}
                        </p>
                        <p className="mt-1 text-xs text-muted">
                          Склады: {route.warehouseIds.length === 0 ? 'все' : route.warehouseIds.join(', ')}
                        </p>
                        <p className="mt-0.5 flex flex-wrap gap-1 text-[11px] text-muted">
                          {filters.length === 0 ? 'Фильтры: без ограничений' : filters.map((part) => <span key={part} className="rounded-pill border border-border bg-surface-2 px-1.5 py-0.5">{part}</span>)}
                        </p>
                      </div>
                      <div className="flex w-full flex-wrap gap-1.5 sm:w-auto sm:shrink-0">
                        <Button size="sm" variant="secondary" onClick={() => openEdit(route)} disabled={busy}>
                          <Pencil aria-hidden="true" />
                          Изменить
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => openCopy(route)} disabled={busy}>
                          <Copy aria-hidden="true" />
                          Копия
                        </Button>
                        {route.archivedAt === null ? (
                          <Button
                            size="sm"
                            variant={route.enabled ? 'ghost' : 'secondary'}
                            onClick={() => toggleEnabled(route)}
                            loading={busy}
                            loadingLabel="Меняем"
                            aria-label={route.enabled ? `Выключить маршрут ${route.name}` : `Включить маршрут ${route.name}`}
                          >
                            {route.enabled ? 'Выключить' : 'Включить'}
                          </Button>
                        ) : null}
                        {route.archivedAt === null ? (
                          <Button size="sm" variant="ghost" onClick={() => setArchiveTarget(route)} disabled={busy} aria-label={`В архив ${route.name}`}>
                            <Archive aria-hidden="true" />
                            В архив
                          </Button>
                        ) : (
                          <Button size="sm" variant="ghost" onClick={() => setArchiveTarget(route)} disabled={busy} aria-label={`Восстановить маршрут ${route.name}`}>
                            <RotateCcw aria-hidden="true" />
                            Восстановить
                          </Button>
                        )}
                        <Button size="sm" variant="ghost" onClick={() => setDeleteTarget(route)} disabled={busy} aria-label={`Удалить маршрут ${route.name}`}>
                          <Trash2 aria-hidden="true" />
                          Удалить
                        </Button>
                      </div>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <RouteFormDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        route={editing}
        pending={createMutation.isPending || patchMutation.isPending}
        serverError={formServerError}
        conflict={conflict}
        onReload={() => {
          setFormOpen(false)
          setConflict(false)
          setFormServerError(null)
          void routesQuery.refetch()
        }}
        onSubmit={submitForm}
      />

      <Modal
        open={copyTarget !== null}
        onOpenChange={(open) => {
          if (!open) setCopyTarget(null)
        }}
        title="Копировать маршрут"
        description="Копия создаётся выключенной и без архивной метки; сегодняшние предложения не затрагиваются."
        footer={
          <>
            <Dialog.Close asChild>
              <Button variant="ghost">Отмена</Button>
            </Dialog.Close>
            <Button onClick={submitCopy} loading={copyMutation.isPending} loadingLabel="Копируем">
              Создать копию
            </Button>
          </>
        }
      >
        {copyError ? (
          <div className="mb-3">
            <Status kind="error" compact title="Копия не создана" description={copyError} />
          </div>
        ) : null}
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            Название копии
            <Input name="copyRouteName" value={copyName} onChange={(event) => setCopyName(event.target.value)} aria-label="Название копии маршрута" />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            Код копии (необязательно)
            <Input name="copyRouteCode" value={copyCode} onChange={(event) => setCopyCode(event.target.value)} placeholder="оставьте пустым — без кода" aria-label="Код копии маршрута" />
          </label>
        </div>
      </Modal>

      <Modal
        open={archiveTarget !== null}
        onOpenChange={(open) => {
          if (!open) setArchiveTarget(null)
        }}
        title={archiveTarget?.archivedAt ? 'Восстановить маршрут?' : 'Отправить маршрут в архив?'}
        description="Архивный маршрут не применяется к предложениям, но остаётся в истории; восстановление вернёт его в список."
        footer={
          <>
            <Dialog.Close asChild>
              <Button variant="ghost">Отмена</Button>
            </Dialog.Close>
            <Button variant="secondary" onClick={() => submitArchive(archiveTarget?.archivedAt === null)} loading={busyRouteId === archiveTarget?.id} loadingLabel="Сохраняем">
              {archiveTarget?.archivedAt ? 'Восстановить' : 'В архив'}
            </Button>
          </>
        }
      >
        <p className="text-sm text-muted">{archiveTarget ? archiveTarget.name : ''}</p>
      </Modal>

      <Modal
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null)
        }}
        title="Удалить маршрут?"
        description="Удаление безвозвратно: восстановить можно только из резервной копии БД. Для скрытия используйте архив."
        footer={
          <>
            <Dialog.Close asChild>
              <Button variant="ghost">Отмена</Button>
            </Dialog.Close>
            <Button variant="danger" onClick={submitDelete} loading={busyRouteId === deleteTarget?.id} loadingLabel="Удаляем">
              <Trash2 aria-hidden="true" />
              Удалить навсегда
            </Button>
          </>
        }
      >
        <p className="text-sm text-muted">{deleteTarget ? `Маршрут «${deleteTarget.name}» будет удалён.` : ''}</p>
      </Modal>

      <BulkImportDialog
        open={bulkOpen}
        onOpenChange={setBulkOpen}
        pending={bulkMutation.isPending}
        supplierTitle={supplier?.title ?? supplierId ?? ''}
        onImport={async (items) => {
          const result = await bulkMutation.mutateAsync(items)
          setNotice(`Импорт: создано ${result.created}, ошибок ${result.failed.length}.`)
          return result
        }}
      />
    </div>
  )
}
