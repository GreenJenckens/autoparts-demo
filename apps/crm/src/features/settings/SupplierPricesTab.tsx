import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, Status } from '@autopartsdemo/ui'
import * as Dialog from '@radix-ui/react-dialog'
import { FileSpreadsheet, Pencil, Plus, RefreshCw, Trash2, Upload } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'

import { ApiError } from '../../lib/api'
import type { SupplierDto } from '../../lib/catalog-api'
import { checkSourceMail, describePriceError } from '../../lib/price-import-api'
import type {
  PriceMappingDto,
  PricePreviewDto,
  PriceSourceDto,
  PriceVersionDto,
} from '../../lib/price-import-api'
import {
  PRICE_DELIMITERS,
  PRICE_DELIMITER_LABELS,
  PRICE_ENCODINGS,
  PRICE_ENCODING_LABELS,
  PRICE_FORMATS,
  PRICE_FORMAT_LABELS,
  PRICE_SOURCE_KIND_LABELS,
  canManagePrices,
  emptyPriceMappingForm,
  emptyPriceSourceForm,
  formatFileSize,
  mappingToForm,
  offersTotalPages,
  previewColumnOptions,
  previewStats,
  sourceToForm,
  validatePriceFile,
  validatePriceMappingForm,
  validatePriceSourceForm,
  versionStatusMeta,
  canActivateVersion,
  type PriceMappingForm,
  type PriceSourceForm,
} from '../../lib/price-import-model'
import type { Role } from '../../lib/rbac'
import { useSession } from '../../lib/session'
import { formatShortDateTime } from '../../lib/format'
import { safeFormatRub } from '../../lib/money'
import { useSuppliersQuery } from '../catalog/queries'
import { Modal } from '../orders/OrderDialogs'
import { SourceMailBlock } from './SourceMailBlock'
import { sourceMailPayload, type SourceMailForm } from './source-mail-model'
import { PriceMailCard } from './PriceMailCard'
import {
  useActivatePriceVersionMutation,
  useCreatePriceSourceMutation,
  useCreatePriceVersionMutation,
  useDeletePriceSourceMutation,
  usePreviewPriceFileMutation,
  usePriceSourcesQuery,
  usePriceVersionOffersQuery,
  usePriceVersionsQuery,
  useUpdatePriceSourceMutation,
  useUploadPriceFileMutation,
} from './prices-queries'

const selectClass =
  'h-11 w-full rounded-md border border-border-strong bg-surface px-3 text-sm text-text ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-bg'

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('Не удалось прочитать файл'))
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : ''
      resolve(result.replace(/^data:[^;]+;base64,/u, ''))
    }
    reader.readAsDataURL(file)
  })
}

function FieldError({ message }: { message: string | undefined }) {
  if (!message) return null
  return (
    <span role="alert" className="text-xs font-medium text-danger">
      {message}
    </span>
  )
}

function selectedColumns(columns: readonly string[]): string[] {
  return columns.length > 0 ? [...columns] : []
}

// ── мастер импорта ─────────────────────────────────────────────────────────

function PriceImportWizard({
  open,
  onOpenChange,
  source,
  onDone,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  source: PriceSourceDto | null
  onDone: (message: string) => void
}) {
  const uploadMutation = useUploadPriceFileMutation()
  const previewMutation = usePreviewPriceFileMutation()
  const createVersionMutation = useCreatePriceVersionMutation()
  const activateMutation = useActivatePriceVersionMutation()

  const inputRef = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [fileError, setFileError] = useState<string | null>(null)
  const [fileId, setFileId] = useState<string | null>(null)
  const [mappingForm, setMappingForm] = useState<PriceMappingForm>(emptyPriceMappingForm)
  const [mappingErrors, setMappingErrors] = useState<Partial<Record<keyof PriceMappingForm, string>>>({})
  const [columns, setColumns] = useState<string[]>([])
  const [preview, setPreview] = useState<PricePreviewDto | null>(null)
  const [version, setVersion] = useState<PriceVersionDto | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [activating, setActivating] = useState(false)
  const [activateOpen, setActivateOpen] = useState(false)

  useEffect(() => {
    if (!open) return
    setFile(null)
    setFileError(null)
    setFileId(null)
    setMappingForm(source ? mappingToForm(source.mapping) : emptyPriceMappingForm())
    setMappingErrors({})
    setColumns([])
    setPreview(null)
    setVersion(null)
    setError(null)
    setNotice(null)
    setActivating(false)
    setActivateOpen(false)
    if (inputRef.current) inputRef.current.value = ''
  }, [open, source])

  function updateMapping<K extends keyof PriceMappingForm>(key: K, value: PriceMappingForm[K]): void {
    setMappingForm((current) => ({ ...current, [key]: value }))
    setMappingErrors((current) => {
      if (!(key in current)) return current
      const next = { ...current }
      delete next[key]
      return next
    })
  }

  async function uploadAndDetect(): Promise<void> {
    if (!source) return
    setError(null)
    setNotice(null)
    const validation = validatePriceFile(file)
    if (validation) {
      setFileError(validation)
      return
    }
    setFileError(null)
    if (!file) return
    try {
      const base64 = await fileToBase64(file)
      const uploaded = await uploadMutation.mutateAsync({ sourceId: source.id, file: { fileName: file.name, contentBase64: base64 } })
      setFileId(uploaded.id)
      // Эвристика только чтобы получить колонки; итоговый mapping пользователь задаёт вручную.
      const discovery = validatePriceMappingForm({
        ...emptyPriceMappingForm(),
        headerRow: mappingForm.headerRow,
        format: mappingForm.format,
        encoding: mappingForm.encoding,
        delimiter: mappingForm.delimiter,
        sheet: mappingForm.sheet,
        xmlPath: mappingForm.xmlPath,
        htmlTable: mappingForm.htmlTable,
        article: 'index:0',
        price: 'index:1',
        fixedBrand: 'AUTO',
      })
      if (!discovery.mapping) {
        setError('Не удалось определить колонки: задайте mapping вручную')
        return
      }
      const detected = await previewMutation.mutateAsync({ sourceId: source.id, fileId: uploaded.id, mapping: discovery.mapping })
      setColumns(selectedColumns(detected.columns))
      const options = previewColumnOptions(detected.columns.length > 0 ? detected.columns : [])
      const findOption = (patterns: RegExp[], fallbackIndex: number): string => {
        const index = detected.columns.findIndex((column) => patterns.some((pattern) => pattern.test(column.toLowerCase())))
        if (index >= 0 && options[index]) return options[index]!.value
        return options[fallbackIndex]?.value ?? ''
      }
      const article = findOption([/артикул|article|\bart\b/u], 0)
      const price = findOption([/цена|price|стоимост/u], 1)
      const brand = findOption([/бренд|brand|производител/u], 2)
      const name = findOption([/наимен|name|описан/u], -1)
      setMappingForm((current) => ({ ...current, article, price, brand, name, fixedBrand: '' }))
      setPreview(null)
      setNotice(`Файл загружен (${formatFileSize(uploaded.sizeBytes)}). Определены колонки: ${detected.columns.length || 'нет заголовка — задайте индексы'}.`)
    } catch (uploadError) {
      setError(describePriceError(uploadError))
    }
  }

  async function runPreview(): Promise<void> {
    if (!source || !fileId) {
      setError('Сначала загрузите файл')
      return
    }
    const validation = validatePriceMappingForm(mappingForm)
    if (!validation.ok || !validation.mapping) {
      setMappingErrors(validation.errors)
      return
    }
    setMappingErrors({})
    setError(null)
    setNotice(null)
    try {
      const result = await previewMutation.mutateAsync({ sourceId: source.id, fileId, mapping: validation.mapping })
      setPreview(result)
      if (result.columns.length > 0) setColumns(result.columns)
      if (result.validCount === 0) setError('В файле нет валидных строк: версия не будет создана (пустой импорт).')
    } catch (previewError) {
      setError(describePriceError(previewError))
    }
  }

  async function createVersion(): Promise<void> {
    if (!source || !fileId) return
    const validation = validatePriceMappingForm(mappingForm)
    if (!validation.ok || !validation.mapping) {
      setMappingErrors(validation.errors)
      return
    }
    setError(null)
    try {
      const created = await createVersionMutation.mutateAsync({ sourceId: source.id, fileId, mapping: validation.mapping })
      setVersion(created)
      setNotice(`Версия создана в статусе preview (${created.rowCount} строк, ошибок ${created.errorCount}). Активация — отдельным действием.`)
    } catch (versionError) {
      setError(describePriceError(versionError))
    }
  }

  async function activate(): Promise<void> {
    if (!version || activating) return
    setActivating(true)
    setError(null)
    try {
      await activateMutation.mutateAsync(version.id)
      setActivateOpen(false)
      const message = 'Версия активирована. Предыдущая активная версия переведена в архив; проценка автоматически не меняется.'
      onDone(message)
      onOpenChange(false)
    } catch (activateError) {
      setError(describePriceError(activateError))
    } finally {
      setActivating(false)
    }
  }

  const stats = previewStats(preview)
  const columnOptions = previewColumnOptions(columns)
  const pending = uploadMutation.isPending || previewMutation.isPending || createVersionMutation.isPending

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={`Импорт прайса: ${source?.name ?? ''}`}
      description="Файл → формат/кодировка → mapping → предпросмотр → версия (preview) → явная активация. Автоматического применения к проценке нет."
      footer={
        <>
          <Dialog.Close asChild>
            <Button variant="ghost">Закрыть</Button>
          </Dialog.Close>
          <Button variant="secondary" onClick={() => void runPreview()} loading={previewMutation.isPending} loadingLabel="Проверяем" disabled={!fileId}>
            Проверить mapping
          </Button>
          <Button onClick={() => void createVersion()} loading={createVersionMutation.isPending} loadingLabel="Создаём версию" disabled={!preview || stats.valid === 0}>
            Создать версию
          </Button>
        </>
      }
    >
      {error ? (
        <div className="mb-3">
          <Status kind="error" compact title="Импорт не выполнен" description={error} />
        </div>
      ) : null}
      {notice ? (
        <p role="status" className="mb-3 rounded-md border border-success/25 bg-success-soft px-3 py-2 text-sm text-success">
          {notice}
        </p>
      ) : null}

      <div className="flex flex-col gap-4">
        <section>
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">1. Файл и формат</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-xs font-medium text-muted sm:col-span-2">
              Файл прайса (≤5 МиБ)
              <input
                ref={inputRef}
                type="file"
                accept=".csv,.txt,.xml,.html,.htm,.xlsx"
                onChange={(event) => {
                  setFile(event.target.files?.[0] ?? null)
                  setFileError(null)
                  setFileId(null)
                  setPreview(null)
                  setVersion(null)
                }}
                disabled={pending}
                aria-label="Файл прайса"
                className="text-sm text-text"
              />
              {file ? (
                <span className="text-xs text-muted">
                  {file.name} · {formatFileSize(file.size)}
                </span>
              ) : null}
              <FieldError message={fileError ?? undefined} />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-muted">
              Формат
              <select className={selectClass} value={mappingForm.format} onChange={(event) => updateMapping('format', event.target.value as PriceMappingForm['format'])} aria-label="Формат прайса">
                {PRICE_FORMATS.map((format) => (
                  <option key={format} value={format}>
                    {PRICE_FORMAT_LABELS[format]}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-muted">
              Кодировка
              <select className={selectClass} value={mappingForm.encoding} onChange={(event) => updateMapping('encoding', event.target.value as PriceMappingForm['encoding'])} aria-label="Кодировка прайса">
                {PRICE_ENCODINGS.map((encoding) => (
                  <option key={encoding} value={encoding}>
                    {PRICE_ENCODING_LABELS[encoding]}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-muted">
              Разделитель
              <select className={selectClass} value={mappingForm.delimiter} onChange={(event) => updateMapping('delimiter', event.target.value as PriceMappingForm['delimiter'])} aria-label="Разделитель прайса">
                {PRICE_DELIMITERS.map((delimiter) => (
                  <option key={delimiter} value={delimiter}>
                    {PRICE_DELIMITER_LABELS[delimiter]}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-muted">
              Строка заголовка (0 — без заголовка)
              <Input name="headerRow" inputMode="numeric" value={mappingForm.headerRow} onChange={(event) => updateMapping('headerRow', event.target.value)} aria-label="Строка заголовка" />
              <FieldError message={mappingErrors.headerRow} />
            </label>
            {mappingForm.format === 'xlsx' ? (
              <label className="flex flex-col gap-1 text-xs font-medium text-muted">
                Лист XLSX (пусто — первый)
                <Input name="sheet" value={mappingForm.sheet} onChange={(event) => updateMapping('sheet', event.target.value)} aria-label="Лист XLSX" />
                <FieldError message={mappingErrors.sheet} />
              </label>
            ) : null}
            {mappingForm.format === 'xml' ? (
              <label className="flex flex-col gap-1 text-xs font-medium text-muted">
                XML recordPath
                <Input name="xmlPath" value={mappingForm.xmlPath} onChange={(event) => updateMapping('xmlPath', event.target.value)} placeholder="//item" aria-label="XML recordPath" />
                <FieldError message={mappingErrors.xmlPath} />
              </label>
            ) : null}
            {mappingForm.format === 'html' ? (
              <label className="flex flex-col gap-1 text-xs font-medium text-muted">
                Номер HTML-таблицы
                <Input name="htmlTable" inputMode="numeric" value={mappingForm.htmlTable} onChange={(event) => updateMapping('htmlTable', event.target.value)} placeholder="1" aria-label="Номер HTML-таблицы" />
                <FieldError message={mappingErrors.htmlTable} />
              </label>
            ) : null}
          </div>
          <div className="mt-2">
            <Button size="sm" onClick={() => void uploadAndDetect()} loading={uploadMutation.isPending || previewMutation.isPending} loadingLabel="Загружаем" disabled={!file || pending}>
              <Upload aria-hidden="true" />
              Загрузить и определить колонки
            </Button>
            {fileId ? <span className="ml-2 text-xs text-muted">файл загружен</span> : null}
          </div>
        </section>

        <section>
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">2. Mapping колонок</p>
          <div className="grid gap-3 sm:grid-cols-2">
            {([
              ['article', 'Артикул *'],
              ['brand', 'Бренд'],
              ['price', 'Цена *'],
              ['name', 'Наименование'],
              ['deliveryDays', 'Срок, дней'],
              ['quantity', 'Количество/остаток'],
            ] as const).map(([key, label]) => (
              <label key={key} className="flex flex-col gap-1 text-xs font-medium text-muted">
                {label}
                <select className={selectClass} value={mappingForm[key]} onChange={(event) => updateMapping(key, event.target.value)} aria-label={`Колонка: ${label.replace(' *', '')}`}>
                  <option value="">Не указана</option>
                  {columnOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
                <FieldError message={mappingErrors[key]} />
              </label>
            ))}
            <label className="flex flex-col gap-1 text-xs font-medium text-muted">
              Фиксированный бренд (если нет колонки)
              <Input name="fixedBrand" value={mappingForm.fixedBrand} onChange={(event) => updateMapping('fixedBrand', event.target.value)} aria-label="Фиксированный бренд" />
              <FieldError message={mappingErrors.fixedBrand} />
            </label>
          </div>
        </section>

        {preview ? (
          <section>
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">3. Предпросмотр</p>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Badge tone={stats.errors > 0 ? 'warning' : 'success'} dot>
                валидных: {stats.valid}
              </Badge>
              <Badge tone={stats.errors > 0 ? 'danger' : 'neutral'} dot>
                ошибок: {stats.errors}
              </Badge>
              <Badge tone="neutral">строк: {stats.total}</Badge>
              <span className="text-muted">
                формат {preview.format} · кодировка {preview.encoding} · разделитель {preview.delimiter ?? '—'} · строк ошибок ≤{preview.errors.length}
              </span>
            </div>
            <div className="mt-2 max-h-56 overflow-auto rounded-md border border-border" role="region" aria-label="Предпросмотр прайс-листа" tabIndex={0}>
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-surface-2">
                  <tr>
                    <th className="px-2 py-1">Бренд</th>
                    <th className="px-2 py-1">Артикул</th>
                    <th className="px-2 py-1">Цена</th>
                    <th className="px-2 py-1">Кол-во</th>
                    <th className="px-2 py-1">Срок</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.rows.map((row) => (
                    <tr key={row.id} className="border-t border-border">
                      <td className="px-2 py-1">{row.brand}</td>
                      <td className="px-2 py-1 font-mono">{row.article}</td>
                      <td className="px-2 py-1 tabular-nums">{safeFormatRub(row.priceKopecks)}</td>
                      <td className="px-2 py-1">{row.quantity ?? '—'}</td>
                      <td className="px-2 py-1">{row.deliveryDays ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {preview.errors.length > 0 ? (
              <div className="mt-2 rounded-md border border-danger/25 bg-danger-soft/40 px-2.5 py-2 text-xs">
                <p className="font-medium text-danger">Ошибки с номерами строк (первые {preview.errors.length})</p>
                <ul className="mt-1 max-h-32 list-disc overflow-auto pl-5 text-danger">
                  {preview.errors.map((entry) => (
                    <li key={`${entry.row}:${entry.field}:${entry.message}`}>
                      строка {entry.row}, {entry.field}: {entry.message}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </section>
        ) : null}

        {version ? (
          <section className="rounded-md border border-border bg-surface-2/40 px-3 py-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm font-medium text-text">
                  Версия создана · <Badge tone="warning">preview (не активна)</Badge>
                </p>
                <p className="mt-1 text-xs text-muted">
                  {version.rowCount} строк, ошибок {version.errorCount} · {formatShortDateTime(version.createdAt)}
                </p>
              </div>
              <Button size="sm" variant="secondary" onClick={() => setActivateOpen(true)}>
                Активировать версию
              </Button>
            </div>
          </section>
        ) : null}
      </div>

      <Modal
        open={activateOpen}
        onOpenChange={setActivateOpen}
        title="Активировать версию прайса?"
        description="Активация заменит текущую активную версию (старая уйдёт в архив). Проценка от этого автоматически не меняется — прайс не применяется к поиску без отдельного механизма."
        footer={
          <>
            <Dialog.Close asChild>
              <Button variant="ghost" disabled={activating}>
                Отмена
              </Button>
            </Dialog.Close>
            <Button variant="danger" onClick={() => void activate()} loading={activating} loadingLabel="Активируем">
              Активировать (заменит активную)
            </Button>
          </>
        }
      >
        <p className="text-sm text-muted">Явное действие владельца. Никакого авто-применения к выдаче проценки нет.</p>
      </Modal>
    </Modal>
  )
}

// ── источник ───────────────────────────────────────────────────────────────

function PriceSourceDialog({
  open,
  onOpenChange,
  source,
  suppliers,
  pending,
  error,
  onSubmit,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  source: PriceSourceDto | null
  suppliers: SupplierDto[]
  pending: boolean
  error: string | null
  onSubmit: (form: PriceSourceForm) => void
}) {
  const [form, setForm] = useState<PriceSourceForm>(emptyPriceSourceForm())
  const [errors, setErrors] = useState<Partial<Record<keyof PriceSourceForm, string>>>({})

  useEffect(() => {
    if (!open) return
    setForm(source ? sourceToForm(source) : emptyPriceSourceForm(suppliers[0]?.id ?? ''))
    setErrors({})
  }, [open, source, suppliers])

  function submit(): void {
    const validation = validatePriceSourceForm(form)
    if (!validation.ok) {
      setErrors(validation.errors)
      return
    }
    setErrors({})
    onSubmit(validation.payload as PriceSourceForm)
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={source ? 'Изменить источник прайса' : 'Новый источник прайса'}
      description="Источник — это прайс поставщика: файл вручную или HTTPS-ссылка. Он не применяется к проценке автоматически."
      footer={
        <>
          <Dialog.Close asChild>
            <Button variant="ghost">Отмена</Button>
          </Dialog.Close>
          <Button onClick={submit} loading={pending} loadingLabel="Сохраняем">
            {source ? 'Сохранить' : 'Создать источник'}
          </Button>
        </>
      }
    >
      {error ? (
        <div className="mb-3">
          <Status kind="error" compact title="Источник не сохранён" description={error} />
        </div>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-xs font-medium text-muted">
          Поставщик <span className="text-danger">*</span>
          <select className={selectClass} value={form.supplierId} onChange={(event) => setForm({ ...form, supplierId: event.target.value })} disabled={source !== null} aria-label="Поставщик источника прайса">
            <option value="">Выберите поставщика</option>
            {suppliers.map((supplier) => (
              <option key={supplier.id} value={supplier.id}>
                {supplier.title} ({supplier.id})
              </option>
            ))}
          </select>
          <FieldError message={errors.supplierId} />
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium text-muted">
          Название <span className="text-danger">*</span>
          <Input name="sourceName" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} invalid={Boolean(errors.name)} aria-label="Название источника прайса" />
          <FieldError message={errors.name} />
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium text-muted">
          Тип источника
          <select className={selectClass} value={form.kind} onChange={(event) => setForm({ ...form, kind: event.target.value as 'manual' | 'url' })} aria-label="Тип источника прайса">
            <option value="manual">{PRICE_SOURCE_KIND_LABELS.manual}</option>
            <option value="url">{PRICE_SOURCE_KIND_LABELS.url}</option>
          </select>
        </label>
        {form.kind === 'url' ? (
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            HTTPS URL <span className="text-danger">*</span>
            <Input name="sourceUrl" value={form.url} onChange={(event) => setForm({ ...form, url: event.target.value })} placeholder="https://supplier.example/price.csv" invalid={Boolean(errors.url)} aria-label="URL источника прайса" />
            <FieldError message={errors.url} />
          </label>
        ) : null}
        <label className="flex items-center gap-2 self-end rounded-md border border-border bg-surface px-3 py-2.5 text-sm text-text">
          <input type="checkbox" className="size-4 accent-accent" checked={form.enabled} onChange={(event) => setForm({ ...form, enabled: event.target.checked })} aria-label="Источник прайса включён" />
          Источник включён
        </label>
      </div>
    </Modal>
  )
}

// ── вкладка ───────────────────────────────────────────────────────────────

export function SupplierPricesTab() {
  const session = useSession()
  const role: Role | null = session.status === 'authenticated' ? session.user.role : null
  const suppliersQuery = useSuppliersQuery()
  const suppliers: SupplierDto[] = suppliersQuery.data ?? []
  const [supplierId, setSupplierId] = useState<string>('all')
  const sourcesQuery = usePriceSourcesQuery(supplierId === 'all' ? undefined : supplierId)
  const createSource = useCreatePriceSourceMutation()
  const updateSource = useUpdatePriceSourceMutation()
  const deleteSource = useDeletePriceSourceMutation()

  const [sourceDialog, setSourceDialog] = useState<{ open: boolean; source: PriceSourceDto | null }>({ open: false, source: null })
  const [sourceError, setSourceError] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<PriceSourceDto | null>(null)
  const [wizardSource, setWizardSource] = useState<PriceSourceDto | null>(null)
  const [versionsSource, setVersionsSource] = useState<PriceSourceDto | null>(null)
  const [offersVersion, setOffersVersion] = useState<PriceVersionDto | null>(null)
  const [activateVersionTarget, setActivateVersionTarget] = useState<PriceVersionDto | null>(null)
  const [offersPage, setOffersPage] = useState(0)
  const [notice, setNotice] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [busySourceId, setBusySourceId] = useState<string | null>(null)

  const versionsQuery = usePriceVersionsQuery(versionsSource?.id ?? null)
  const offersQuery = usePriceVersionOffersQuery(offersVersion?.id ?? null, offersPage)
  const activateVersion = useActivatePriceVersionMutation()

  const sources = sourcesQuery.data ?? []
  const supplierTitle = useMemo(() => {
    const map = new Map(suppliers.map((supplier) => [supplier.id, supplier.title]))
    return (id: string): string => map.get(id) ?? id
  }, [suppliers])

  const canManage = role !== null && canManagePrices(role)

  function openCreate(): void {
    setSourceError(null)
    setSourceDialog({ open: true, source: null })
  }

  function openEdit(source: PriceSourceDto): void {
    setSourceError(null)
    setSourceDialog({ open: true, source })
  }

  function submitSource(form: PriceSourceForm): void {
    setSourceError(null)
    const mutation = sourceDialog.source
      ? updateSource.mutateAsync({
          sourceId: sourceDialog.source.id,
          patch: { name: form.name, kind: form.kind, url: form.kind === 'url' ? form.url : null, enabled: form.enabled },
        })
      : createSource.mutateAsync({ supplierId: form.supplierId, name: form.name, kind: form.kind, url: form.url, enabled: form.enabled })
    void mutation
      .then(() => {
        setNotice(sourceDialog.source ? 'Источник прайса сохранён.' : 'Источник прайса создан.')
        setSourceDialog({ open: false, source: null })
      })
      .catch((error: unknown) => setSourceError(describePriceError(error)))
  }

  function toggleSource(source: PriceSourceDto): void {
    if (!canManage) return
    setBusySourceId(source.id)
    setActionError(null)
    updateSource
      .mutateAsync({ sourceId: source.id, patch: { enabled: !source.enabled } })
      .then(() => setNotice(source.enabled ? 'Источник выключен.' : 'Источник включён.'))
      .catch((error: unknown) => setActionError(describePriceError(error)))
      .finally(() => setBusySourceId(null))
  }

  function saveSourceMail(source: PriceSourceDto, form: SourceMailForm): Promise<void> {
    setActionError(null)
    return updateSource
      .mutateAsync({ sourceId: source.id, patch: sourceMailPayload(source, form) })
      .then(() => setNotice('Настройки приёма прайса по почте сохранены.'))
      .catch((error: unknown) => {
        setActionError(describePriceError(error))
        throw error
      })
  }

  function checkSourceMailFor(source: PriceSourceDto) {
    setActionError(null)
    return checkSourceMail(source.id).catch((error: unknown) => {
      setActionError(describePriceError(error))
      throw error
    })
  }

  function submitDelete(): void {
    if (!deleteTarget) return
    setBusySourceId(deleteTarget.id)
    setActionError(null)
    deleteSource
      .mutateAsync(deleteTarget.id)
      .then(() => {
        setNotice('Источник прайса удалён вместе с версиями.')
        setDeleteTarget(null)
      })
      .catch((error: unknown) => setActionError(describePriceError(error)))
      .finally(() => setBusySourceId(null))
  }

  function activate(version: PriceVersionDto): void {
    setActionError(null)
    activateVersion
      .mutateAsync(version.id)
      .then(() => {
        setActivateVersionTarget(null)
        setNotice('Версия активирована; старая активная ушла в архив. Проценка автоматически не меняется.')
      })
      .catch((error: unknown) => setActionError(describePriceError(error)))
  }

  if (!session.status || role === null) return null
  if (!canManage) {
    return <Status kind="warning" title="Нет доступа к прайсам" description="Прайсы настраивает владелец (settings:manage)." />
  }

  return (
    <div className="set2-stack">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle as="h2">Прайсы поставщиков</CardTitle>
              <CardDescription>
                Источники прайсов, ручная загрузка файла (≤5 МиБ), mapping, preview и версии. Ничего не применяется к проценке
                автоматически; активация — явное действие владельца.
              </CardDescription>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <Button size="sm" onClick={openCreate}>
                <Plus aria-hidden="true" />
                Новый источник
              </Button>
              <Button variant="ghost" size="sm" onClick={() => void sourcesQuery.refetch()} loading={sourcesQuery.isFetching} loadingLabel="Обновляем" aria-label="Обновить источники прайсов">
                <RefreshCw aria-hidden="true" />
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <label className="flex max-w-sm flex-col gap-1 text-xs font-medium text-muted">
            Поставщик
            <select className={selectClass} value={supplierId} onChange={(event) => setSupplierId(event.target.value)} aria-label="Фильтр по поставщику прайсов">
              <option value="all">Все поставщики</option>
              {suppliers.map((supplier) => (
                <option key={supplier.id} value={supplier.id}>
                  {supplier.title} ({supplier.id})
                </option>
              ))}
            </select>
          </label>

          {notice ? (
            <p role="status" className="rounded-md border border-success/25 bg-success-soft px-3 py-2 text-sm text-success">
              {notice}
            </p>
          ) : null}
          {actionError ? <Status kind="error" compact title="Действие с прайсом не выполнено" description={actionError} /> : null}

          {sourcesQuery.isPending ? (
            <p className="text-sm text-muted">Загружаем источники…</p>
          ) : sourcesQuery.error ? (
            <Status
              kind="error"
              compact
              title="Источники не загружены"
              description={describePriceError(sourcesQuery.error)}
              actions={
                <Button variant="secondary" size="sm" onClick={() => void sourcesQuery.refetch()}>
                  Повторить
                </Button>
              }
            />
          ) : sources.length === 0 ? (
            <Status kind="empty" compact title="Источников прайсов нет" description="Создайте источник вручную или по HTTPS-ссылке, затем загрузите файл в мастере импорта." />
          ) : (
            <ul className="flex flex-col gap-2" aria-label="Источники прайсов">
              {sources.map((source) => (
                <li key={source.id} className="set2-item rounded-md border border-border bg-surface p-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <FileSpreadsheet aria-hidden="true" className="size-4 text-muted" />
                        <span className="text-sm font-semibold text-text">{source.name}</span>
                        <Badge tone="outline">{PRICE_SOURCE_KIND_LABELS[source.kind]}</Badge>
                        <Badge tone={source.enabled ? 'success' : 'neutral'} dot>
                          {source.enabled ? 'включён' : 'выключен'}
                        </Badge>
                        <Badge tone={source.activeVersionId ? 'success' : 'neutral'} dot>
                          {source.activeVersionId ? 'есть активная версия' : 'нет активной версии'}
                        </Badge>
                      </div>
                      <p className="mt-1 text-xs text-muted">
                        {supplierTitle(source.supplierId)}
                        {source.url ? ` · ${source.url}` : ' · файл вручную'}
                      </p>
                      <p className="text-[11px] text-muted">обновлён {formatShortDateTime(source.updatedAt)}</p>
                    </div>
                    <div className="flex w-full flex-wrap gap-1.5 sm:w-auto sm:shrink-0">
                      <Button size="sm" variant="secondary" onClick={() => setWizardSource(source)}>
                        <Upload aria-hidden="true" />
                        Мастер импорта
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setVersionsSource(source)}>
                        Версии
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => openEdit(source)} disabled={busySourceId === source.id}>
                        <Pencil aria-hidden="true" />
                        Изменить
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => toggleSource(source)}
                        loading={busySourceId === source.id}
                        loadingLabel="Меняем"
                        aria-label={source.enabled ? `Выключить источник ${source.name}` : `Включить источник ${source.name}`}
                      >
                        {source.enabled ? 'Выключить' : 'Включить'}
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setDeleteTarget(source)} aria-label={`Удалить источник ${source.name}`}>
                        <Trash2 aria-hidden="true" />
                        Удалить
                      </Button>
                    </div>
                  </div>
                  <SourceMailBlock
                    key={`${source.id}:${source.channel ?? 'old'}`}
                    source={source}
                    canManage={canManage}
                    onSave={saveSourceMail}
                    onCheck={checkSourceMailFor}
                  />
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <PriceMailCard />

      <PriceSourceDialog
        open={sourceDialog.open}
        onOpenChange={(open) => setSourceDialog({ open, source: open ? sourceDialog.source : null })}
        source={sourceDialog.source}
        suppliers={suppliers}
        pending={createSource.isPending || updateSource.isPending}
        error={sourceError}
        onSubmit={submitSource}
      />

      <Modal
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null)
        }}
        title="Удалить источник прайса?"
        description="Удаляются источник, его версии и офферы. Действие необратимо; для приостановки используйте «Выключить»."
        footer={
          <>
            <Dialog.Close asChild>
              <Button variant="ghost">Отмена</Button>
            </Dialog.Close>
            <Button variant="danger" onClick={submitDelete} loading={busySourceId === deleteTarget?.id} loadingLabel="Удаляем">
              <Trash2 aria-hidden="true" />
              Удалить источник
            </Button>
          </>
        }
      >
        <p className="text-sm text-muted">{deleteTarget ? deleteTarget.name : ''}</p>
      </Modal>

      <PriceImportWizard
        open={wizardSource !== null}
        onOpenChange={(open) => {
          if (!open) setWizardSource(null)
        }}
        source={wizardSource}
        onDone={setNotice}
      />

      <Modal
        open={versionsSource !== null}
        onOpenChange={(open) => {
          if (!open) setVersionsSource(null)
        }}
        title={`Версии прайса: ${versionsSource?.name ?? ''}`}
        description="preview — создана из файла, не активна. Активная версия заменяется только явной активацией; проценка автоматически не меняется."
        footer={
          <Dialog.Close asChild>
            <Button variant="ghost">Закрыть</Button>
          </Dialog.Close>
        }
      >
        {versionsQuery.isPending ? (
          <p className="text-sm text-muted">Загружаем версии…</p>
        ) : versionsQuery.error ? (
          <Status kind="error" compact title="Версии не загружены" description={describePriceError(versionsQuery.error)} />
        ) : (versionsQuery.data ?? []).length === 0 ? (
          <Status kind="empty" compact title="Версий нет" description="Загрузите файл через мастер импорта, чтобы создать первую версию." />
        ) : (
          <ul className="flex flex-col gap-1.5" aria-label="Версии прайса">
            {(versionsQuery.data ?? []).map((version) => {
              const meta = versionStatusMeta(version.status)
              return (
                <li key={version.id} className="rounded border border-border bg-surface px-2.5 py-2">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge tone={meta.tone} dot>
                          {meta.label}
                        </Badge>
                        <span className="text-xs text-muted">{formatShortDateTime(version.createdAt)}</span>
                        <span className="text-[11px] text-muted">{version.rowCount} строк · ошибок {version.errorCount}</span>
                      </div>
                      <p className="mt-0.5 text-[11px] text-muted">{meta.description}</p>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      <Button size="sm" variant="ghost" onClick={() => {
                        setOffersPage(0)
                        setOffersVersion(version)
                      }}>
                        Офферы
                      </Button>
                      {canActivateVersion(version.status) ? (
                        <Button size="sm" variant="secondary" onClick={() => setActivateVersionTarget(version)} disabled={activateVersion.isPending}>
                          Активировать
                        </Button>
                      ) : null}
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </Modal>

      <Modal
        open={activateVersionTarget !== null}
        onOpenChange={(open) => {
          if (!open) setActivateVersionTarget(null)
        }}
        title="Активировать версию прайса?"
        description="Активация заменит текущую активную версию (старая уйдёт в архив). Проценка автоматически не меняется — это снапшот прайса, не авто-применение."
        footer={
          <>
            <Dialog.Close asChild>
              <Button variant="ghost">Отмена</Button>
            </Dialog.Close>
            <Button variant="danger" onClick={() => activateVersionTarget && activate(activateVersionTarget)} loading={activateVersion.isPending} loadingLabel="Активируем">
              Активировать (заменит активную)
            </Button>
          </>
        }
      >
        <p className="text-sm text-muted">
          {activateVersionTarget?.rowCount ?? 0} строк, ошибок {activateVersionTarget?.errorCount ?? 0}. Явное действие владельца.
        </p>
      </Modal>

      <Modal
        open={offersVersion !== null}
        onOpenChange={(open) => {
          if (!open) setOffersVersion(null)
        }}
        title={`Офферы версии · ${offersVersion ? versionStatusMeta(offersVersion.status).label : ''}`}
        description="Пагинация по импортированным офферам. Импорт не меняет проценку автоматически."
        footer={
          <Dialog.Close asChild>
            <Button variant="ghost">Закрыть</Button>
          </Dialog.Close>
        }
      >
        {offersQuery.isPending ? (
          <p className="text-sm text-muted">Загружаем офферы…</p>
        ) : offersQuery.error ? (
          <Status kind="error" compact title="Офферы не загружены" description={describePriceError(offersQuery.error)} />
        ) : (
          <div className="flex flex-col gap-2">
            <div className="max-h-72 overflow-auto rounded-md border border-border">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-surface-2">
                  <tr>
                    <th className="px-2 py-1">Бренд</th>
                    <th className="px-2 py-1">Артикул</th>
                    <th className="px-2 py-1">Цена</th>
                    <th className="px-2 py-1">Кол-во</th>
                    <th className="px-2 py-1">Срок</th>
                  </tr>
                </thead>
                <tbody>
                  {(offersQuery.data?.items ?? []).map((offer) => (
                    <tr key={offer.id} className="border-t border-border">
                      <td className="px-2 py-1">{offer.brand}</td>
                      <td className="px-2 py-1 font-mono">{offer.article}</td>
                      <td className="px-2 py-1 tabular-nums">{safeFormatRub(offer.priceKopecks)}</td>
                      <td className="px-2 py-1">{offer.quantity ?? '—'}</td>
                      <td className="px-2 py-1">{offer.deliveryDays ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-muted">
                {offersQuery.data?.total ?? 0} офферов · стр. {offersPage + 1} из {Math.max(1, offersTotalPages(offersQuery.data?.total ?? 0, 20))}
              </span>
              <div className="flex gap-1.5">
                <Button variant="ghost" size="sm" disabled={offersPage === 0 || offersQuery.isFetching} onClick={() => setOffersPage((page) => Math.max(0, page - 1))}>
                  Назад
                </Button>
                <Button variant="ghost" size="sm" disabled={offersPage + 1 >= offersTotalPages(offersQuery.data?.total ?? 0, 20) || offersQuery.isFetching} onClick={() => setOffersPage((page) => page + 1)}>
                  Вперёд
                </Button>
              </div>
            </div>
          </div>
        )}
      </Modal>
    </div>
  )
}
