/**
 * Модель импорта прайсов: формы источника/маппинга, лимиты файла, статусы версий,
 * предпросмотр. Прайс не применяется к проценке автоматически; активация — явная.
 */

import {
  MAX_PRICE_FILE_BYTES,
  PRICE_DELIMITERS,
  PRICE_ENCODINGS,
  PRICE_FORMATS,
  PRICE_VERSION_STATUSES,
  type PriceColumnRef,
  type PriceDelimiter,
  type PriceEncoding,
  type PriceFormat,
  type PriceMappingDto,
  type PricePreviewDto,
  type PriceSourceDto,
  type PriceVersionStatus,
} from './price-import-api'
import { can, type Role } from './rbac'

export type BadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info' | 'outline'

export const PRICE_FORMAT_LABELS: Record<PriceFormat, string> = {
  auto: 'Авто (по расширению)',
  csv: 'CSV / TXT',
  xml: 'XML',
  html: 'HTML-таблица',
  xlsx: 'XLSX',
}

export const PRICE_ENCODING_LABELS: Record<PriceEncoding, string> = {
  auto: 'Авто',
  'utf-8': 'UTF-8',
  cp1251: 'Windows-1251 (CP1251)',
  'utf-16le': 'UTF-16LE',
}

export const PRICE_DELIMITER_LABELS: Record<PriceDelimiter, string> = {
  auto: 'Авто',
  ',': 'Запятая (,)',
  ';': 'Точка с запятой (;)',
  '\t': 'Табуляция',
  '|': 'Вертикальная черта (|)',
}

export const PRICE_SOURCE_KIND_LABELS: Record<'manual' | 'url', string> = {
  manual: 'Файл вручную',
  url: 'Ссылка HTTPS',
}

export const PRICE_VERSION_STATUS_META: Record<
  PriceVersionStatus,
  { label: string; tone: BadgeTone; description: string }
> = {
  preview: {
    label: 'preview (не активна)',
    tone: 'warning',
    description: 'Версия создана из файла, но не применяется: активация — отдельное явное действие.',
  },
  active: {
    label: 'активна',
    tone: 'success',
    description: 'Активная версия прайса источника. Она не меняет проценку автоматически в рамках 10F1.',
  },
  archived: {
    label: 'архив',
    tone: 'neutral',
    description: 'Заменена более новой активной версией; доступна для просмотра офферов.',
  },
}

export function versionStatusMeta(status: PriceVersionStatus): {
  label: string
  tone: BadgeTone
  description: string
} {
  return PRICE_VERSION_STATUS_META[status]
}

export function canActivateVersion(status: PriceVersionStatus): boolean {
  return status !== 'active'
}

export interface PriceSourceForm {
  supplierId: string
  name: string
  kind: 'manual' | 'url'
  url: string
  enabled: boolean
}

export function emptyPriceSourceForm(supplierId = ''): PriceSourceForm {
  return { supplierId, name: '', kind: 'manual', url: '', enabled: true }
}

export function sourceToForm(source: PriceSourceDto): PriceSourceForm {
  return {
    supplierId: source.supplierId,
    name: source.name,
    kind: source.kind,
    url: source.url ?? '',
    enabled: source.enabled,
  }
}

export interface PriceSourceFormValidation {
  ok: boolean
  errors: Partial<Record<keyof PriceSourceForm, string>>
  payload?: { supplierId: string; name: string; kind: 'manual' | 'url'; url: string | null; enabled: boolean }
}

const HTTPS_URL = /^https:\/\/\S+$/u

export function validatePriceSourceForm(form: PriceSourceForm): PriceSourceFormValidation {
  const errors: Partial<Record<keyof PriceSourceForm, string>> = {}
  if (form.supplierId.trim().length === 0) errors.supplierId = 'Выберите поставщика'
  const name = form.name.trim()
  if (name.length === 0) errors.name = 'Укажите название источника'
  else if (name.length > 200) errors.name = 'Название — не длиннее 200 символов'
  if (form.kind === 'url') {
    const url = form.url.trim()
    if (url.length === 0) errors.url = 'Для источника-ссылки нужен HTTPS URL'
    else if (!HTTPS_URL.test(url) || url.length > 2_000) errors.url = 'URL должен начинаться с https:// и быть не длиннее 2000 символов'
  }
  const ok = Object.keys(errors).length === 0
  return {
    ok,
    errors,
    ...(ok
      ? {
          payload: {
            supplierId: form.supplierId.trim(),
            name,
            kind: form.kind,
            url: form.kind === 'url' ? form.url.trim() : null,
            enabled: form.enabled,
          },
        }
      : {}),
  }
}

// ── mapping ────────────────────────────────────────────────────────────────

export interface PriceMappingForm {
  format: PriceFormat
  encoding: PriceEncoding
  delimiter: PriceDelimiter
  sheet: string
  xmlPath: string
  htmlTable: string
  headerRow: string
  article: string
  brand: string
  fixedBrand: string
  price: string
  name: string
  deliveryDays: string
  quantity: string
}

export function emptyPriceMappingForm(): PriceMappingForm {
  return {
    format: 'auto',
    encoding: 'auto',
    delimiter: 'auto',
    sheet: '',
    xmlPath: '',
    htmlTable: '',
    headerRow: '1',
    article: '',
    brand: '',
    fixedBrand: '',
    price: '',
    name: '',
    deliveryDays: '',
    quantity: '',
  }
}

/** Значения селектов колонок: `name:<заголовок>` или `index:<n>`. */
export function columnOptionValue(ref: PriceColumnRef | undefined): string {
  if (!ref) return ''
  if (ref.name !== undefined) return `name:${ref.name}`
  if (ref.index !== undefined) return `index:${ref.index}`
  return ''
}

export function columnOptionLabel(ref: PriceColumnRef | undefined, columns: readonly string[]): string {
  if (!ref) return '—'
  if (ref.name !== undefined) return ref.name
  if (ref.index !== undefined) return columns[ref.index] ?? `Колонка #${ref.index + 1}`
  return '—'
}

export function parseColumnOption(value: string): PriceColumnRef | undefined {
  const trimmed = value.trim()
  if (trimmed.length === 0) return undefined
  if (trimmed.startsWith('name:')) {
    const name = trimmed.slice(5).trim()
    return name.length > 0 ? { name } : undefined
  }
  if (trimmed.startsWith('index:')) {
    const index = Number(trimmed.slice(6))
    return Number.isSafeInteger(index) && index >= 0 ? { index } : undefined
  }
  return { name: trimmed }
}

export function mappingToForm(mapping: Record<string, unknown> | null | undefined): PriceMappingForm {
  const form = emptyPriceMappingForm()
  if (!mapping) return form
  const record = mapping
  const asFormat = record['format']
  if (typeof asFormat === 'string' && (PRICE_FORMATS as readonly string[]).includes(asFormat)) form.format = asFormat as PriceFormat
  const asEncoding = record['encoding']
  if (typeof asEncoding === 'string' && (PRICE_ENCODINGS as readonly string[]).includes(asEncoding)) form.encoding = asEncoding as PriceEncoding
  const asDelimiter = record['delimiter']
  if (typeof asDelimiter === 'string' && (PRICE_DELIMITERS as readonly string[]).includes(asDelimiter)) form.delimiter = asDelimiter as PriceDelimiter
  if (typeof record['sheet'] === 'string') form.sheet = record['sheet']
  if (typeof record['xmlPath'] === 'string') form.xmlPath = record['xmlPath']
  if (typeof record['htmlTable'] === 'number') form.htmlTable = String(record['htmlTable'])
  if (typeof record['headerRow'] === 'number') form.headerRow = String(record['headerRow'])
  const asRef = (value: unknown): string => {
    if (typeof value !== 'object' || value === null) return ''
    const row = value as Record<string, unknown>
    if (typeof row['name'] === 'string') return `name:${row['name']}`
    if (typeof row['index'] === 'number') return `index:${row['index']}`
    return ''
  }
  form.article = asRef(record['article'])
  form.brand = asRef(record['brand'])
  form.price = asRef(record['price'])
  form.name = asRef(record['name'])
  form.deliveryDays = asRef(record['deliveryDays'])
  form.quantity = asRef(record['quantity'])
  if (typeof record['fixedBrand'] === 'string') form.fixedBrand = record['fixedBrand']
  return form
}

export interface PriceMappingValidation {
  ok: boolean
  errors: Partial<Record<keyof PriceMappingForm, string>>
  mapping?: PriceMappingDto
}

function parseOptionalIntField(value: string, min: number, max: number, label: string): { value: number | undefined; error?: string } {
  const trimmed = value.trim()
  if (trimmed.length === 0) return { value: undefined }
  if (!/^\d+$/u.test(trimmed)) return { value: undefined, error: `${label}: целое число` }
  const parsed = Number(trimmed)
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) return { value: undefined, error: `${label}: от ${min} до ${max}` }
  return { value: parsed }
}

/** Проверка mapping: article+price обязательны; нужен brand или fixedBrand; формат-специфичные поля. */
export function validatePriceMappingForm(form: PriceMappingForm): PriceMappingValidation {
  const errors: Partial<Record<keyof PriceMappingForm, string>> = {}
  const article = parseColumnOption(form.article)
  const price = parseColumnOption(form.price)
  if (!article) errors.article = 'Укажите колонку артикула'
  if (!price) errors.price = 'Укажите колонку цены'
  const brand = parseColumnOption(form.brand)
  const fixedBrand = form.fixedBrand.trim()
  if (!brand && fixedBrand.length === 0) errors.brand = 'Укажите колонку бренда или фиксированный бренд'
  if (fixedBrand.length > 200) errors.fixedBrand = 'Фиксированный бренд — не длиннее 200 символов'

  const headerRow = parseOptionalIntField(form.headerRow, 0, 10, 'Строка заголовка')
  if (headerRow.error) errors.headerRow = headerRow.error
  const htmlTable = parseOptionalIntField(form.htmlTable, 1, 50, 'Номер HTML-таблицы')
  if (htmlTable.error) errors.htmlTable = htmlTable.error
  if (form.format === 'xlsx' && form.sheet.trim().length > 100) errors.sheet = 'Лист — не длиннее 100 символов'
  if (form.xmlPath.trim().length > 300) errors.xmlPath = 'XML recordPath — не длиннее 300 символов'

  const ok = Object.keys(errors).length === 0
  if (!ok || !article || !price) return { ok: false, errors }

  const mapping: PriceMappingDto = {
    format: form.format,
    encoding: form.encoding,
    delimiter: form.delimiter,
    ...(form.format === 'xlsx' && form.sheet.trim() ? { sheet: form.sheet.trim() } : {}),
    ...(form.format === 'xml' && form.xmlPath.trim() ? { xmlPath: form.xmlPath.trim() } : {}),
    ...(form.format === 'html' && htmlTable.value !== undefined ? { htmlTable: htmlTable.value } : {}),
    ...(headerRow.value !== undefined ? { headerRow: headerRow.value } : {}),
    article,
    ...(brand ? { brand } : {}),
    ...(fixedBrand.length > 0 ? { fixedBrand } : {}),
    price,
    ...(parseColumnOption(form.name) ? { name: parseColumnOption(form.name) } : {}),
    ...(parseColumnOption(form.deliveryDays) ? { deliveryDays: parseColumnOption(form.deliveryDays) } : {}),
    ...(parseColumnOption(form.quantity) ? { quantity: parseColumnOption(form.quantity) } : {}),
  }
  return { ok: true, errors, mapping }
}

// ── файл/статусы/итоги ─────────────────────────────────────────────────────

export function validatePriceFile(file: { name: string; size: number } | null): string | null {
  if (!file) return 'Выберите файл прайса'
  if (file.name.trim().length === 0) return 'У файла нет имени'
  if (file.size <= 0) return 'Файл пуст: импортировать нечего'
  if (file.size > MAX_PRICE_FILE_BYTES) return 'Файл больше 5 МиБ: разделите прайс или загрузите меньший файл'
  return null
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes < 1024) return `${bytes} Б`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace('.', ',')} КБ`
  return `${(bytes / (1024 * 1024)).toFixed(2).replace('.', ',')} МБ`
}

export function previewStats(preview: PricePreviewDto | null): { valid: number; errors: number; total: number } {
  return {
    valid: preview?.validCount ?? 0,
    errors: preview?.errorCount ?? 0,
    total: preview?.totalDataRows ?? 0,
  }
}

export function previewColumnOptions(columns: readonly string[]): { value: string; label: string }[] {
  const options = columns.map((column, index) => ({
    value: `name:${column}`,
    label: `${index + 1}. ${column}`,
  }))
  if (options.length === 0) {
    return Array.from({ length: 8 }, (_, index) => ({ value: `index:${index}`, label: `Колонка #${index + 1}` }))
  }
  return options
}

export function offersTotalPages(total: number, limit: number): number {
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(limit) || limit <= 0) return 0
  return Math.ceil(total / limit)
}

export function canManagePrices(role: Role): boolean {
  return can(role, 'settings:manage')
}

export function canReadPrices(role: Role): boolean {
  return can(role, 'catalog:read')
}

/** 10F2 (почта прайсов) ещё не реализован в API — раздел disabled с честной пометкой. */
export const PRICE_MAIL_API_AVAILABLE = false
export const PRICE_MAIL_UNAVAILABLE_NOTE =
  'Почта прайсов (10F2: Mail.ru IMAP, ingest MIME/ZIP) ещё не реализована на сервере. Раздел неактивен и не выполняет запросов.'

void PRICE_VERSION_STATUSES

export { PRICE_DELIMITERS, PRICE_ENCODINGS, PRICE_FORMATS }
