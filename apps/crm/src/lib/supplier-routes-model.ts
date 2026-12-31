/**
 * Модель маршрутов поставщика: форма, валидация, предпросмотр представления,
 * массовый импорт. Маршрут меняет представление (имя/цвет/срок), но не исходные
 * поля предложения; предпросмотр в UI — только форма, не реальные офферы.
 */

import {
  SUPPLIER_ROUTE_DELIVERY_MODES,
  type BulkRouteFailure,
  type SupplierRouteDelivery,
  type SupplierRouteDeliveryMode,
  type SupplierRouteDraftInput,
  type SupplierRouteDto,
} from './supplier-routes-api'
import { parseMoneyInput } from './money-input'
import { can, type Role } from './rbac'

export const ROUTE_DELIVERY_LABELS: Record<SupplierRouteDeliveryMode, string> = {
  supplier: 'Как у поставщика',
  fixed: 'Фиксированный срок',
  add: 'Добавить часы к сроку поставщика',
  text: 'Текст срока',
}

export interface SupplierRouteForm {
  name: string
  code: string
  priority: string
  enabled: boolean
  warehouseIds: string
  brandsInclude: string
  brandsExclude: string
  articlesInclude: string
  articlesExclude: string
  descriptionInclude: string
  descriptionExclude: string
  priceFromRub: string
  priceToRub: string
  sourceHoursFrom: string
  sourceHoursTo: string
  color: string
  deliveryMode: SupplierRouteDeliveryMode
  deliveryMinHours: string
  deliveryMaxHours: string
  deliveryText: string
}

const MAX_LIST_ITEMS = 200
const MAX_ITEM_LENGTH = 3000
const MAX_NAME = 200
const MAX_COLOR = /^#[0-9a-fA-F]{6}$/u
const CODE_PATTERN = /^[A-Za-z0-9_-]{1,64}$/u

export function emptySupplierRouteForm(): SupplierRouteForm {
  return {
    name: '',
    code: '',
    priority: '0',
    enabled: true,
    warehouseIds: '',
    brandsInclude: '',
    brandsExclude: '',
    articlesInclude: '',
    articlesExclude: '',
    descriptionInclude: '',
    descriptionExclude: '',
    priceFromRub: '',
    priceToRub: '',
    sourceHoursFrom: '',
    sourceHoursTo: '',
    color: '',
    deliveryMode: 'supplier',
    deliveryMinHours: '',
    deliveryMaxHours: '',
    deliveryText: '',
  }
}

function joinList(values: readonly string[]): string {
  return [...values].join('\n')
}

export function routeToForm(route: SupplierRouteDto): SupplierRouteForm {
  return {
    name: route.name,
    code: route.code ?? '',
    priority: String(route.priority),
    enabled: route.enabled,
    warehouseIds: joinList(route.warehouseIds),
    brandsInclude: joinList(route.filters.brands.include),
    brandsExclude: joinList(route.filters.brands.exclude),
    articlesInclude: joinList(route.filters.articles.include),
    articlesExclude: joinList(route.filters.articles.exclude),
    descriptionInclude: joinList(route.filters.description.include),
    descriptionExclude: joinList(route.filters.description.exclude),
    priceFromRub: route.filters.purchasePrice.from === null ? '' : String(route.filters.purchasePrice.from / 100).replace('.', ','),
    priceToRub: route.filters.purchasePrice.to === null ? '' : String(route.filters.purchasePrice.to / 100).replace('.', ','),
    sourceHoursFrom: route.filters.sourceMinHours.from === null ? '' : String(route.filters.sourceMinHours.from),
    sourceHoursTo: route.filters.sourceMinHours.to === null ? '' : String(route.filters.sourceMinHours.to),
    color: route.color ?? '',
    deliveryMode: route.delivery.mode,
    deliveryMinHours: route.delivery.minHours === null ? '' : String(route.delivery.minHours),
    deliveryMaxHours: route.delivery.maxHours === null ? '' : String(route.delivery.maxHours),
    deliveryText: route.delivery.text,
  }
}

/** Разбирает список «через запятую/перенос/точку с запятой», trim + уникальность. */
export function splitLiteralList(value: string): string[] {
  const items = value
    .split(/[\n,;]+/u)
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
  return [...new Set(items)]
}

export interface SupplierRouteFormValidation {
  ok: boolean
  errors: Partial<Record<keyof SupplierRouteForm, string>>
  payload?: SupplierRouteDraftInput
}

function parseOptionalInt(value: string, min: number, max: number, label: string): { value: number | null; error: string | null } {
  const trimmed = value.trim()
  if (trimmed.length === 0) return { value: null, error: null }
  if (!/^-?\d+$/u.test(trimmed)) return { value: null, error: `${label}: целое число` }
  const parsed = Number(trimmed)
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) return { value: null, error: `${label}: от ${min} до ${max}` }
  return { value: parsed, error: null }
}

function validateLists(
  values: readonly { key: keyof SupplierRouteForm; label: string; list: string[] }[],
): Partial<Record<keyof SupplierRouteForm, string>> {
  const errors: Partial<Record<keyof SupplierRouteForm, string>> = {}
  for (const entry of values) {
    if (entry.list.length > MAX_LIST_ITEMS) errors[entry.key] = `${entry.label}: не более ${MAX_LIST_ITEMS} значений`
    else if (entry.list.some((item) => item.length > MAX_ITEM_LENGTH)) {
      errors[entry.key] = `${entry.label}: значение длиннее ${MAX_ITEM_LENGTH} символов`
    }
  }
  return errors
}

function parseOptionalPrice(value: string): { value: number | null; error: string | null } {
  if (value.trim().length === 0) return { value: null, error: null }
  const parsed = parseMoneyInput(value)
  if (parsed === undefined || parsed === null || !Number.isSafeInteger(parsed)) {
    return { value: null, error: 'Цена — неотрицательное число в рублях' }
  }
  return { value: parsed, error: null }
}

/** Валидация формы и сборка тела для POST/PATCH (деньги формы ₽ → копейки). */
export function validateSupplierRouteForm(form: SupplierRouteForm): SupplierRouteFormValidation {
  const errors: Partial<Record<keyof SupplierRouteForm, string>> = {}
  const name = form.name.trim()
  if (name.length === 0) errors.name = 'Укажите название маршрута'
  else if (name.length > MAX_NAME) errors.name = `Название — не длиннее ${MAX_NAME} символов`

  const code = form.code.trim()
  if (code.length > 0 && !CODE_PATTERN.test(code)) {
    errors.code = 'Код: 1–64 символа, латиница/цифры/«-»/«_» или пусто'
  }

  const priority = parseOptionalInt(form.priority, -1_000, 1_000, 'Приоритет')
  if (priority.error) errors.priority = priority.error

  const priceFrom = parseOptionalPrice(form.priceFromRub)
  const priceTo = parseOptionalPrice(form.priceToRub)
  if (priceFrom.error) errors.priceFromRub = priceFrom.error
  if (priceTo.error) errors.priceToRub = priceTo.error
  if (priceFrom.value !== null && priceTo.value !== null && priceFrom.value >= priceTo.value) {
    errors.priceToRub = 'Верхняя граница цены должна быть больше нижней (верхняя не включается)'
  }

  const hoursFrom = parseOptionalInt(form.sourceHoursFrom, 0, 87_600, 'Срок «от»')
  const hoursTo = parseOptionalInt(form.sourceHoursTo, 0, 87_600, 'Срок «до»')
  if (hoursFrom.error) errors.sourceHoursFrom = hoursFrom.error
  if (hoursTo.error) errors.sourceHoursTo = hoursTo.error
  if (hoursFrom.value !== null && hoursTo.value !== null && hoursFrom.value >= hoursTo.value) {
    errors.sourceHoursTo = 'Верхняя граница срока должна быть больше нижней (верхняя не включается)'
  }

  const color = form.color.trim().toLowerCase()
  if (color.length > 0 && !MAX_COLOR.test(color)) errors.color = 'Цвет — #rrggbb'

  const warehouses = splitLiteralList(form.warehouseIds)
  const brandsInclude = splitLiteralList(form.brandsInclude)
  const brandsExclude = splitLiteralList(form.brandsExclude)
  const articlesInclude = splitLiteralList(form.articlesInclude)
  const articlesExclude = splitLiteralList(form.articlesExclude)
  const descriptionInclude = splitLiteralList(form.descriptionInclude)
  const descriptionExclude = splitLiteralList(form.descriptionExclude)
  Object.assign(
    errors,
    validateLists([
      { key: 'warehouseIds', label: 'Склады', list: warehouses },
      { key: 'brandsInclude', label: 'Бренды (include)', list: brandsInclude },
      { key: 'brandsExclude', label: 'Бренды (exclude)', list: brandsExclude },
      { key: 'articlesInclude', label: 'Артикулы (include)', list: articlesInclude },
      { key: 'articlesExclude', label: 'Артикулы (exclude)', list: articlesExclude },
      { key: 'descriptionInclude', label: 'Описание (include)', list: descriptionInclude },
      { key: 'descriptionExclude', label: 'Описание (exclude)', list: descriptionExclude },
    ]),
  )

  let deliveryMin: number | null = null
  let deliveryMax: number | null = null
  if (form.deliveryMode === 'fixed' || form.deliveryMode === 'add') {
    const min = parseOptionalInt(form.deliveryMinHours, 0, 87_600, 'Срок (мин)')
    const max = parseOptionalInt(form.deliveryMaxHours, 0, 87_600, 'Срок (макс)')
    if (min.value === null) errors.deliveryMinHours = 'Укажите минимальный срок в часах'
    else if (min.error) errors.deliveryMinHours = min.error
    if (max.value === null) errors.deliveryMaxHours = 'Укажите максимальный срок в часах'
    else if (max.error) errors.deliveryMaxHours = max.error
    if (min.value !== null && max.value !== null && max.value < min.value) {
      errors.deliveryMaxHours = 'Максимальный срок не может быть меньше минимального'
    }
    deliveryMin = min.value
    deliveryMax = max.value
  } else if (form.deliveryMode === 'text') {
    if (form.deliveryText.trim().length === 0) errors.deliveryText = 'Для текстового режима укажите текст'
  }

  const ok = Object.keys(errors).length === 0
  if (!ok) return { ok, errors }

  const payload: SupplierRouteDraftInput = {
    name,
    code: code.length > 0 ? code : null,
    priority: priority.value ?? 0,
    enabled: form.enabled,
    warehouseIds: warehouses,
    filters: {
      brands: { include: brandsInclude, exclude: brandsExclude },
      articles: { include: articlesInclude, exclude: articlesExclude },
      description: { include: descriptionInclude, exclude: descriptionExclude },
      purchasePrice: { from: priceFrom.value, to: priceTo.value },
      sourceMinHours: { from: hoursFrom.value, to: hoursTo.value },
    },
    color: color.length > 0 ? color : null,
    delivery: {
      mode: form.deliveryMode,
      ...(form.deliveryMode === 'fixed' || form.deliveryMode === 'add'
        ? { minHours: deliveryMin, maxHours: deliveryMax }
        : { minHours: null, maxHours: null }),
      text: form.deliveryMode === 'text' ? form.deliveryText.trim() : '',
    },
  }
  return { ok, errors, payload }
}

/** Представление срока для карточки и предпросмотра. */
export function routeDeliveryLabel(delivery: { mode: SupplierRouteDeliveryMode; minHours: number | null; maxHours: number | null; text: string }): string {
  switch (delivery.mode) {
    case 'supplier':
      return 'Срок: как у поставщика'
    case 'fixed': {
      if (delivery.minHours === null || delivery.maxHours === null) return 'Срок: фиксированный (не задан)'
      return delivery.minHours === delivery.maxHours
        ? `Срок: ${delivery.minHours} ч`
        : `Срок: ${delivery.minHours}–${delivery.maxHours} ч`
    }
    case 'add': {
      if (delivery.minHours === null || delivery.maxHours === null) return 'Срок: + (не задан)'
      return delivery.minHours === delivery.maxHours
        ? `Срок: +${delivery.minHours} ч`
        : `Срок: +${delivery.minHours}–${delivery.maxHours} ч`
    }
    case 'text':
      return delivery.text.length > 0 ? `Срок: ${delivery.text}` : 'Срок: текст не задан'
  }
}

export interface RoutePresentationPreview {
  title: string
  color: string | null
  deliveryLabel: string
  note: string
}

/** Предпросмотр «как будет выглядеть в проценке» — только форма, не реальные офферы. */
export function routePresentationPreview(form: SupplierRouteForm): RoutePresentationPreview {
  const validation = validateSupplierRouteForm(form)
  const payload = validation.payload
  const delivery: SupplierRouteDelivery =
    payload?.delivery !== undefined
      ? {
          mode: payload.delivery.mode,
          minHours: payload.delivery.minHours ?? null,
          maxHours: payload.delivery.maxHours ?? null,
          text: payload.delivery.text ?? '',
        }
      : {
          mode: form.deliveryMode,
          minHours: form.deliveryMinHours.trim() ? Number(form.deliveryMinHours) : null,
          maxHours: form.deliveryMaxHours.trim() ? Number(form.deliveryMaxHours) : null,
          text: form.deliveryText,
        }
  return {
    title: form.name.trim() || 'Название маршрута',
    color: form.color.trim() && MAX_COLOR.test(form.color.trim()) ? form.color.trim().toLowerCase() : null,
    deliveryLabel: routeDeliveryLabel(delivery),
    note: 'Предпросмотр формы: реальные предложения и цены не меняются.',
  }
}

export function summarizeRouteFilters(route: Pick<SupplierRouteDto, 'filters'>): string[] {
  const parts: string[] = []
  const add = (label: string, filter: { include: string[]; exclude: string[] }): void => {
    if (filter.include.length > 0) parts.push(`${label} +${filter.include.length}`)
    if (filter.exclude.length > 0) parts.push(`${label} −${filter.exclude.length}`)
  }
  add('бренды', route.filters.brands)
  add('артикулы', route.filters.articles)
  add('описание', route.filters.description)
  const price = route.filters.purchasePrice
  if (price.from !== null || price.to !== null) {
    const from = price.from === null ? '…' : `${(price.from / 100).toLocaleString('ru-RU')} ₽`
    const to = price.to === null ? '…' : `${(price.to / 100).toLocaleString('ru-RU')} ₽`
    parts.push(`закупка ${from}–${to}`)
  }
  const hours = route.filters.sourceMinHours
  if (hours.from !== null || hours.to !== null) {
    const from = hours.from === null ? '…' : `${hours.from} ч`
    const to = hours.to === null ? '…' : `${hours.to} ч`
    parts.push(`исходный срок ${from}–${to}`)
  }
  return parts
}

export function routeStatusLabel(route: Pick<SupplierRouteDto, 'enabled' | 'archivedAt'>): {
  label: string
  tone: 'success' | 'neutral' | 'warning'
} {
  if (route.archivedAt) return { label: 'в архиве', tone: 'neutral' }
  if (!route.enabled) return { label: 'выключен', tone: 'warning' }
  return { label: 'включён', tone: 'success' }
}

export function canManageSupplierRoutes(role: Role): boolean {
  return can(role, 'settings:manage')
}

export function canReadSupplierRoutes(role: Role): boolean {
  return can(role, 'catalog:read')
}

export interface BulkParseResult {
  ok: boolean
  error?: string
  items?: SupplierRouteDraftInput[]
}

/** JSON-импорт: массив объектов или {items:[...]}, максимум 100. */
export function parseBulkRoutesJson(text: string): BulkParseResult {
  const trimmed = text.trim()
  if (trimmed.length === 0) return { ok: false, error: 'Вставьте JSON с маршрутами' }
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return { ok: false, error: 'Некорректный JSON: исправьте синтаксис и повторите' }
  }
  const rawItems = Array.isArray(parsed) ? parsed : Array.isArray((parsed as { items?: unknown }).items) ? (parsed as { items: unknown[] }).items : null
  if (rawItems === null) return { ok: false, error: 'Ожидается массив маршрутов или объект {items:[...]}' }
  if (rawItems.length === 0) return { ok: false, error: 'Массив маршрутов пуст' }
  if (rawItems.length > 100) return { ok: false, error: 'За один импорт можно создать не более 100 маршрутов' }
  const items: SupplierRouteDraftInput[] = []
  for (const [index, rawItem] of rawItems.entries()) {
    if (typeof rawItem !== 'object' || rawItem === null || Array.isArray(rawItem)) {
      return { ok: false, error: `Элемент ${index + 1}: ожидается объект` }
    }
    const record = rawItem as Record<string, unknown>
    if (typeof record['name'] !== 'string' || record['name'].trim().length === 0) {
      return { ok: false, error: `Элемент ${index + 1}: укажите name` }
    }
    items.push(record as unknown as SupplierRouteDraftInput)
  }
  return { ok: true, items }
}

export const BULK_ROUTES_EXAMPLE = JSON.stringify(
  [
    { name: 'РОССКО — быстрый склад', code: 'ROSSKO-FAST', priority: 10, enabled: true, warehouseIds: ['msk'], delivery: { mode: 'add', minHours: 24, maxHours: 48 }, color: '#2f7cf6' },
    { name: 'РОССКО — текстовый срок', code: 'ROSSKO-TEXT', priority: 20, delivery: { mode: 'text', text: 'уточняйте при заказе' } },
  ],
  null,
  2,
)

export function summarizeBulkFailures(failures: readonly BulkRouteFailure[]): string {
  if (failures.length === 0) return ''
  return failures.map((failure) => `#${failure.index + 1}: ${failure.error}`).join('; ')
}

void SUPPLIER_ROUTE_DELIVERY_MODES
