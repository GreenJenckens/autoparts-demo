/**
 * Модель Avito-выгрузки (10G1): definition-форма, валидация, отчёт/guards/feed.
 * XML — черновик (contract.verified=false); scheduler 10G2 отсутствует;
 * фото library — 10I, склады/photoSource ограничены.
 */

import {
  AVITO_DEDUP_MODES,
  AVITO_FORMATS,
  type AvitoDefinitionDto,
  type AvitoDiffDto,
  type AvitoFormat,
  type AvitoGenerationDto,
  type AvitoGenerationStatus,
  type AvitoGuardDto,
  type AvitoProfileDto,
  type AvitoReportDto,
} from './avito-api'
import { parseMoneyInput } from './money-input'
import { can, type Role } from './rbac'

export type BadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info' | 'outline'

export const AVITO_FORMAT_LABELS: Record<AvitoFormat, string> = {
  ads: 'Объявления',
  stock: 'Остатки',
}

/** Подпись формата профиля для видимого UI; значение формата в API остаётся ads/stock. */
export function avitoFormatLabel(format: string): string {
  if (format === 'ads') return AVITO_FORMAT_LABELS.ads
  if (format === 'stock') return AVITO_FORMAT_LABELS.stock
  return 'Другое'
}

export const AVITO_DEDUP_LABELS: Record<(typeof AVITO_DEDUP_MODES)[number], string> = {
  price_stock_delivery: 'Цена → остаток → срок',
  delivery_price_stock: 'Срок → цена → остаток',
}

export const AVITO_TEMPLATE_VARIABLES = ['article', 'brand', 'price', 'condition', 'availability'] as const
export type AvitoTemplateVariable = (typeof AVITO_TEMPLATE_VARIABLES)[number]

export const AVITO_GENERATION_STATUS_META: Record<
  AvitoGenerationStatus,
  { label: string; noteLabel: string; tone: BadgeTone; description: string }
> = {
  candidate: { label: 'Кандидат', noteLabel: 'кандидат', tone: 'warning', description: 'XML сформирован, но не активен: активация — отдельное явное действие.' },
  active: { label: 'Активен (XML)', noteLabel: 'активен (XML)', tone: 'success', description: 'Активная генерация: её XML отдают публичная и приватная ссылки автозагрузки.' },
  archived: { label: 'В архиве', noteLabel: 'в архиве', tone: 'neutral', description: 'Заменена более новой активной генерацией; XML доступен владельцу для диагностики.' },
  failed: { label: 'Ошибка', noteLabel: 'ошибка', tone: 'danger', description: 'Генерация завершилась ошибкой; активный XML не изменён.' },
}

export function generationStatusMeta(status: AvitoGenerationStatus) {
  return AVITO_GENERATION_STATUS_META[status]
}

export const AVITO_GUARD_LABELS: Record<string, string> = {
  category_missing: 'Не задана категория Авито',
  address_missing: 'Не задан адрес',
  source_not_ready: 'У источника нет активной версии прайса',
  source_stale: 'Активная версия источника старше допустимого возраста (часы)',
  empty_result: 'В результате нет ни одного объявления',
  drop_over_limit: 'Сокращение объявлений превышает допустимый процент снижения',
  base_not_ready: 'У базового профиля объявлений нет активной генерации',
}

export const AVITO_REASON_LABELS: Record<string, string> = {
  brand_excluded: 'бренд исключён',
  brand_not_included: 'бренд не входит в список для выгрузки',
  retail_price_below_min: 'цена ниже минимальной',
  retail_price_above_max: 'цена выше максимальной',
  retail_price_invalid: 'некорректная розничная цена',
  currency_unsupported: 'валюта не рубли',
  price_invalid: 'некорректная цена',
  quantity_below_minimum: 'остаток ниже минимума',
  quantity_unknown: 'неизвестный остаток',
  photo_missing: 'нет фото',
  photo_ambiguous: 'неоднозначные фото',
  photo_server_error: 'ошибка фото-сервера',
  photo_not_configured: 'фото-сервер не подключён',
  photo_rights_not_confirmed: 'права на фото не подтверждены',
  source_stale: 'источник устарел',
  source_not_ready: 'нет активной версии',
  article_invalid: 'некорректный артикул',
  condition_invalid: 'некорректное состояние',
  template_invalid: 'ошибка шаблона',
  title_invalid: 'ошибка заголовка',
  description_invalid: 'ошибка описания',
  price_stock_delivery: 'дубликат (цена/остаток/срок)',
  delivery_price_stock: 'дубликат (срок/цена/остаток)',
}

export type AvitoCapabilityKind = 'storage' | 'scheduler' | 'publicFeed' | 'contract'

/**
 * Русская продуктовая подпись причины недоступности возможности.
 * Сервер отдаёт технические строки (имена env, коды этапов) — в UI их не показываем,
 * но смысл ограничения сохраняем. Неизвестную причину не проглатываем: показываем как есть.
 */
export function avitoCapabilityReason(kind: AvitoCapabilityKind, reason: string | null | undefined): string {
  const raw = reason?.trim() ?? ''
  if (kind === 'scheduler') return 'Автоматическое расписание и автообновление ещё не реализованы.'
  if (kind === 'contract') return 'Официальный контракт Авито не подтверждён; XML — черновик.'
  if (kind === 'storage') {
    if (!raw) return '—'
    return 'Хранилище файлов недоступно: проверьте права на запись и свободное место.'
  }
  if (!raw) return '—'
  if (/AUTOPARTS_DEMO_AVITO_FEED_KEY/u.test(raw) && /AUTOPARTS_DEMO_PUBLIC_ORIGIN/u.test(raw)) {
    return 'На сервере не заданы ключ и публичный адрес для ссылок автозагрузки.'
  }
  if (/AUTOPARTS_DEMO_AVITO_FEED_KEY/u.test(raw)) {
    return /ожидается|base64/iu.test(raw)
      ? 'Ключ ссылок автозагрузки настроен неверно: нужен ключ 32 байта в base64.'
      : 'Ключ ссылок автозагрузки не задан на сервере.'
  }
  if (/AUTOPARTS_DEMO_PUBLIC_ORIGIN/u.test(raw)) {
    return /ожидается|origin/iu.test(raw)
      ? 'Публичный адрес сервера настроен неверно: нужен https-адрес без пути и параметров.'
      : 'Публичный адрес сервера не задан.'
  }
  return /[А-Яа-яЁё]/u.test(raw) ? raw : 'Публичная лента не настроена на сервере.'
}

const AVITO_PREVIEW_CONDITION_LABELS: Record<string, string> = {
  new: 'Новое',
  used: 'Б/у',
}

const AVITO_PREVIEW_AVAILABILITY_LABELS: Record<string, string> = {
  in_stock: 'В наличии',
  'in stock': 'В наличии',
  instock: 'В наличии',
  available: 'В наличии',
  out_of_stock: 'Нет в наличии',
  'out of stock': 'Нет в наличии',
  missing: 'Нет в наличии',
  absent: 'Нет в наличии',
  to_order: 'Под заказ',
  on_order: 'Под заказ',
  preorder: 'Под заказ',
  under_order: 'Под заказ',
}

/** Состояние товара в предпросмотре: английские коды сервера показываем по-русски, данные не меняем. */
export function previewConditionLabel(value: string | null | undefined): string {
  const raw = value?.trim() ?? ''
  if (!raw) return '—'
  return AVITO_PREVIEW_CONDITION_LABELS[raw.toLowerCase()] ?? raw
}

/** Наличие товара в предпросмотре: английские коды сервера показываем по-русски, данные не меняем. */
export function previewAvailabilityLabel(value: string | null | undefined): string {
  const raw = value?.trim() ?? ''
  if (!raw) return '—'
  return AVITO_PREVIEW_AVAILABILITY_LABELS[raw.toLowerCase()] ?? raw
}

export interface AvitoSourceOption {
  id: string
  name: string
  activeVersionId: string | null
  enabled: boolean
}

export interface AvitoPriceProfileOption {
  id: string
  name: string
  version: number
  markupBp: number
  fixedKopecks: number
  rounding: string
}

export interface AvitoProfileForm {
  name: string
  format: AvitoFormat
  baseProfileId: string
  sources: string[]
  priceProfileId: string
  priceProfileVersion: number
  retailMinRub: string
  retailMaxRub: string
  brandsInclude: string
  brandsExclude: string
  minimumGuaranteedQuantity: string
  maxSourceAgeHours: string
  dedupMode: (typeof AVITO_DEDUP_MODES)[number]
  category: string
  goodsType: string
  adType: string
  condition: string
  availability: string
  titleTemplate: string
  descriptionTemplate: string
  managerName: string
  contactPhone: string
  address: string
  ownStockConfirmed: boolean
  maxDropPercent: string
  photoSource: 'price' | 'library'
  requirePhotos: boolean
  photoRightsConfirmed: boolean
}

export function emptyAvitoProfileForm(priceProfile?: AvitoPriceProfileOption | null): AvitoProfileForm {
  return {
    name: '',
    format: 'ads',
    baseProfileId: '',
    sources: [],
    priceProfileId: priceProfile?.id ?? '',
    priceProfileVersion: priceProfile?.version ?? 1,
    retailMinRub: '',
    retailMaxRub: '',
    brandsInclude: '',
    brandsExclude: '',
    minimumGuaranteedQuantity: '',
    maxSourceAgeHours: '',
    dedupMode: 'price_stock_delivery',
    category: '',
    goodsType: '',
    adType: '',
    condition: '',
    availability: '',
    titleTemplate: '{brand} {article}',
    descriptionTemplate: '{brand} {article}. Цена {price}.',
    managerName: '',
    contactPhone: '',
    address: '',
    ownStockConfirmed: false,
    maxDropPercent: '20',
    photoSource: 'price',
    requirePhotos: false,
    photoRightsConfirmed: false,
  }
}

function asStringValue(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function asNumberValue(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** Собирает форму из сохранённого profile.definition (сервер нормализует definition). */
export function profileToForm(profile: AvitoProfileDto): AvitoProfileForm {
  const definition = profile.definition
  const filters: Record<string, unknown> = asRecord(definition['filters']) ?? {}
  const content: Record<string, unknown> = asRecord(definition['content']) ?? {}
  const dedup = asRecord(definition['dedup'])
  const sources = Array.isArray(definition['sources'])
    ? definition['sources']
        .map((source) => asRecord(source))
        .map((source) => (source && typeof source['sourceId'] === 'string' ? source['sourceId'] : null))
        .filter((id): id is string => id !== null)
    : profile.sourceIds
  const priceVersion = asNumberValue(definition['priceProfileVersion'])
  return {
    name: profile.name,
    format: profile.format,
    baseProfileId: profile.baseProfileId ?? '',
    sources,
    priceProfileId: asStringValue(definition['priceProfileId']),
    priceProfileVersion: priceVersion ?? 1,
    retailMinRub: kopecksToRubInput(filters['retailPriceMinKopecks']),
    retailMaxRub: kopecksToRubInput(filters['retailPriceMaxKopecks']),
    brandsInclude: asStringList(filters['brandsInclude']).join('\n'),
    brandsExclude: asStringList(filters['brandsExclude']).join('\n'),
    minimumGuaranteedQuantity: numberToInput(filters['minimumGuaranteedQuantity']),
    maxSourceAgeHours: numberToInput(filters['maxSourceAgeHours']),
    dedupMode: dedup?.['mode'] === 'delivery_price_stock' ? 'delivery_price_stock' : 'price_stock_delivery',
    category: asStringValue(content?.['category']),
    goodsType: asStringValue(content?.['goodsType']),
    adType: asStringValue(content?.['adType']),
    condition: asStringValue(content?.['condition']),
    availability: asStringValue(content?.['availability']),
    titleTemplate: asStringValue(content?.['titleTemplate']),
    descriptionTemplate: asStringValue(content?.['descriptionTemplate']),
    managerName: asStringValue(content?.['managerName']),
    contactPhone: asStringValue(content?.['contactPhone']),
    address: asStringValue(content?.['address']),
    ownStockConfirmed: content?.['ownStockConfirmed'] === true,
    maxDropPercent: String(asNumberValue(definition['maxDropPercent']) ?? 20),
    photoSource: content?.['photoSource'] === 'library' ? 'library' : 'price',
    requirePhotos: content?.['requirePhotos'] === true,
    photoRightsConfirmed: content?.['photoRightsConfirmed'] === true,
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function asStringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function numberToInput(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : ''
}

function kopecksToRubInput(value: unknown): string {
  const kopecks = asNumberValue(value)
  return kopecks === null ? '' : (kopecks / 100).toFixed(2).replace('.', ',')
}

export function splitAvitoList(value: string, maxItemLength = 200): { items: string[]; tooLong: boolean; tooMany: boolean } {
  const items = value
    .split(/[\n,;]+/u)
    .map((item) => item.normalize('NFC').trim())
    .filter((item) => item.length > 0)
  return {
    items: [...new Set(items)],
    tooLong: items.some((item) => item.length > maxItemLength),
    tooMany: items.length > 200,
  }
}

export function extractTemplateVariables(template: string): string[] {
  return [...template.matchAll(/\{([^{}]+)\}/gu)].map((match) => match[1] ?? '')
}

export function validateAvitoTemplate(template: string): string | null {
  for (const variable of extractTemplateVariables(template)) {
    if (variable === 'name') return 'Переменная {name} не поддерживается: наименование товара не хранится в прайсе'
    if (!(AVITO_TEMPLATE_VARIABLES as readonly string[]).includes(variable)) {
      return `Неизвестная переменная {${variable}}; допустимы {article}, {brand}, {price}, {condition}, {availability}`
    }
  }
  return null
}

function parseOptionalIntField(value: string, min: number, max: number, label: string): { value: number | null; error: string | null } {
  const trimmed = value.trim()
  if (trimmed.length === 0) return { value: null, error: null }
  if (!/^\d+$/u.test(trimmed)) return { value: null, error: `${label}: целое число` }
  const parsed = Number(trimmed)
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) return { value: null, error: `${label}: от ${min} до ${max}` }
  return { value: parsed, error: null }
}

function parseOptionalRub(value: string, label: string): { value: number | null; error: string | null } {
  const trimmed = value.trim()
  if (trimmed.length === 0) return { value: null, error: null }
  const parsed = parseMoneyInput(trimmed)
  if (parsed === undefined || parsed === null || !Number.isSafeInteger(parsed) || parsed < 0) {
    return { value: null, error: `${label}: неотрицательная сумма в рублях (≤2 знака)` }
  }
  return { value: parsed, error: null }
}

export interface AvitoProfileValidation {
  ok: boolean
  errors: Partial<Record<keyof AvitoProfileForm, string>>
  draft?: { name: string; format: AvitoFormat; baseProfileId?: string | null; definition: AvitoDefinitionDto }
}

/** Валидация формы и сборка draft definition для create/PATCH. */
export function validateAvitoProfileForm(form: AvitoProfileForm): AvitoProfileValidation {
  const errors: Partial<Record<keyof AvitoProfileForm, string>> = {}
  const name = form.name.trim()
  if (name.length === 0) errors.name = 'Укажите название профиля'
  else if (name.length > 200) errors.name = 'Название — не длиннее 200 символов'

  if (form.format === 'stock' && form.baseProfileId.trim().length === 0) {
    errors.baseProfileId = 'Для профиля остатков выберите базовый профиль объявлений'
  }

  const selectedSources = [...new Set(form.sources)]
  if (selectedSources.length === 0) errors.sources = 'Выберите от 1 до 20 источников прайсов'
  else if (selectedSources.length > 20) errors.sources = 'Не более 20 источников'

  const priceVersion = parseOptionalIntField(String(form.priceProfileVersion), 1, 1_000_000, 'Версия ценового профиля')
  if (priceVersion.error) errors.priceProfileVersion = priceVersion.error
  if (form.priceProfileId.trim().length === 0) errors.priceProfileId = 'Выберите ценовой профиль'
  else if (form.priceProfileVersion < 1) errors.priceProfileVersion = 'Версия ценового профиля обязательна'

  const min = parseOptionalRub(form.retailMinRub, 'Мин. цена')
  const max = parseOptionalRub(form.retailMaxRub, 'Макс. цена')
  if (min.error) errors.retailMinRub = min.error
  if (max.error) errors.retailMaxRub = max.error
  if (min.value !== null && max.value !== null && min.value > max.value) {
    errors.retailMaxRub = 'Макс. цена не может быть меньше мин.'
  }

  const brandsInclude = splitAvitoList(form.brandsInclude, 200)
  const brandsExclude = splitAvitoList(form.brandsExclude, 200)
  if (brandsInclude.tooMany || brandsExclude.tooMany) errors.brandsInclude = 'Не более 200 брендов в каждом списке'
  if (brandsInclude.tooLong || brandsExclude.tooLong) errors.brandsInclude = 'Бренд — не длиннее 200 символов'

  const minQuantity = parseOptionalIntField(form.minimumGuaranteedQuantity, 0, 1_000_000, 'Минимальный остаток')
  if (minQuantity.error) errors.minimumGuaranteedQuantity = minQuantity.error
  const maxAge = parseOptionalIntField(form.maxSourceAgeHours, 0, 87_600, 'Макс. возраст источника')
  if (maxAge.error) errors.maxSourceAgeHours = maxAge.error

  const maxDrop = parseOptionalIntField(form.maxDropPercent, 0, 100, 'Максимальное снижение объявлений, %')
  if (maxDrop.error) errors.maxDropPercent = maxDrop.error
  else if (maxDrop.value === null) errors.maxDropPercent = 'Максимальное снижение объявлений: от 0 до 100 %'

  const titleTemplate = form.titleTemplate.trim()
  if (titleTemplate.length === 0) errors.titleTemplate = 'Укажите шаблон заголовка'
  else if (titleTemplate.length > 1_000) errors.titleTemplate = 'Заголовок — не длиннее 1000 символов'
  else {
    const templateError = validateAvitoTemplate(titleTemplate)
    if (templateError) errors.titleTemplate = templateError
  }
  const descriptionTemplate = form.descriptionTemplate.trim()
  if (descriptionTemplate.length === 0) errors.descriptionTemplate = 'Укажите шаблон описания'
  else if (descriptionTemplate.length > 15_000) errors.descriptionTemplate = 'Описание — не длиннее 15000 символов'
  else {
    const templateError = validateAvitoTemplate(descriptionTemplate)
    if (templateError) errors.descriptionTemplate = templateError
  }

  if (form.category.length > 200) errors.category = 'Категория — не длиннее 200 символов'
  if (form.goodsType.length > 200) errors.goodsType = 'Тип товара — не длиннее 200 символов'
  if (form.adType.length > 200) errors.adType = 'Тип объявления — не длиннее 200 символов'
  if (form.condition.length > 100) errors.condition = 'Состояние — не длиннее 100 символов'
  if (form.availability.length > 100) errors.availability = 'Наличие — не длиннее 100 символов'
  if (form.managerName.length > 200) errors.managerName = 'Менеджер — не длиннее 200 символов'
  if (form.contactPhone.length > 100) errors.contactPhone = 'Телефон — не длиннее 100 символов'
  if (form.address.length > 1_000) errors.address = 'Адрес — не длиннее 1000 символов'

  if (form.photoSource !== 'price' && form.photoSource !== 'library') {
    errors.photoSource = 'Источник фото: только «Без фото» или «Фото-библиотека»'
  }
  if (form.photoSource === 'library') {
    if (!form.requirePhotos) errors.requirePhotos = 'Для фото из библиотеки включите «Требовать фото»'
    if (!form.photoRightsConfirmed) errors.photoRightsConfirmed = 'Подтвердите «права на фото подтверждены владельцем»'
  } else if (form.requirePhotos) {
    errors.requirePhotos = '«Требовать фото» доступно только для фото-библиотеки'
  }

  const ok = Object.keys(errors).length === 0
  if (!ok) return { ok, errors }

  const definition: AvitoDefinitionDto = {
    priceProfileId: form.priceProfileId.trim(),
    priceProfileVersion: priceVersion.value ?? form.priceProfileVersion,
    sources: selectedSources.map((sourceId) => ({ sourceId, warehouseIds: [] })),
    filters: {
      retailPriceMinKopecks: min.value,
      retailPriceMaxKopecks: max.value,
      brandsInclude: brandsInclude.items,
      brandsExclude: brandsExclude.items,
      minimumGuaranteedQuantity: minQuantity.value,
      maxSourceAgeHours: maxAge.value,
    },
    dedup: { mode: form.dedupMode },
    content: {
      category: form.category.trim(),
      goodsType: form.goodsType.trim(),
      adType: form.adType.trim(),
      condition: form.condition.trim(),
      availability: form.availability.trim(),
      titleTemplate,
      descriptionTemplate,
      managerName: form.managerName.trim(),
      contactPhone: form.contactPhone.trim(),
      address: form.address.trim(),
      ownStockConfirmed: form.ownStockConfirmed,
      photoSource: form.photoSource,
      requirePhotos: form.photoSource === 'library' ? form.requirePhotos : false,
      // 10I2: поле прав появляется в схеме только вместе с library; для price не отправляем,
      // чтобы текущий 10G1 .strict() не отвергал профиль.
      ...(form.photoSource === 'library' ? { photoRightsConfirmed: form.photoRightsConfirmed } : {}),
    },
    maxDropPercent: maxDrop.value ?? 0,
  }

  return {
    ok,
    errors,
    draft: {
      name,
      format: form.format,
      ...(form.format === 'stock' ? { baseProfileId: form.baseProfileId.trim() } : { baseProfileId: null }),
      definition,
    },
  }
}

// ── отчёт/guards/активация/feed ────────────────────────────────────────────

export function reasonLabel(code: string): string {
  return AVITO_REASON_LABELS[code] ?? 'другая причина'
}

export function guardLabel(guard: AvitoGuardDto): string {
  const mapped = AVITO_GUARD_LABELS[guard.code]
  if (mapped) return mapped
  return /[А-Яа-яЁё]/u.test(guard.message) ? guard.message : 'Условие активации не выполнено'
}

/** Текст ошибки строки отчёта без английских кодов: русское сообщение сервера или словарь причины. */
export function issueText(issue: { code: string; message: string }): string {
  const message = issue.message.trim()
  if (/[А-Яа-яЁё]/u.test(message)) return message
  const mapped = AVITO_REASON_LABELS[issue.code]
  if (mapped) return mapped.charAt(0).toUpperCase() + mapped.slice(1)
  return 'Ошибка обработки строки'
}

/**
 * Текст ошибки генерации без служебного префикса вида CODE:. Сервер может прислать
 * английский код/системное сообщение — показываем понятную русскую причину.
 */
export function generationFailureText(message: string | null | undefined): string {
  const raw = (message ?? '').trim()
  if (!raw) return 'Причина не указана сервером.'
  const match = /^([A-Z][A-Z0-9_]{2,}):\s*(.*)$/su.exec(raw)
  const code = match?.[1] ?? ''
  const rest = (match?.[2] ?? raw).trim()
  if (/[А-Яа-яЁё]/u.test(rest)) return rest.charAt(0).toUpperCase() + rest.slice(1)
  if (code === 'MEMORY_GUARD' || raw === 'MEMORY_GUARD') return 'Недостаточно памяти для генерации; действующий XML сохранён.'
  if (/photo|PHOTO_LIBRARY/iu.test(raw)) return 'Фото-сервер недоступен или не настроен; генерация остановлена.'
  if (/STORAGE|storage|ENOENT|EACCES|EPERM|ENOSPC|mkdir/iu.test(raw)) {
    return 'Хранилище XML недоступно: проверьте права на запись и свободное место.'
  }
  if (/[А-Яа-яЁё]/u.test(raw)) return raw
  return 'Генерация завершилась ошибкой; подробности — в журнале аудита.'
}

export function reportIssuesPreview(report: AvitoReportDto | null, limit = 20): Array<{ code: string; message: string; rowId?: string }> {
  if (!report) return []
  return report.issues.slice(0, limit)
}

/** Активация разрешена только для candidate без guards и непустого результата. */
export function canActivateGeneration(generation: AvitoGenerationDto | null): { allowed: boolean; reason: string | null } {
  if (!generation) return { allowed: false, reason: 'Кандидат не выбран' }
  if (generation.status === 'active') return { allowed: false, reason: 'Генерация уже активна' }
  if (generation.status !== 'candidate') {
    return { allowed: false, reason: `Статус «${generationStatusMeta(generation.status).label}» не активируется` }
  }
  if (generation.guards.length > 0) {
    return { allowed: false, reason: `Активация заблокирована запретами (${generation.guards.length})` }
  }
  if (!generation.report || generation.report.generated <= 0) return { allowed: false, reason: 'Пустая генерация: нет объявлений' }
  return { allowed: true, reason: null }
}

export function diffSummary(diff: AvitoDiffDto): string {
  return `добавлено ${diff.added} · удалено ${diff.removed} · цена изменилась ${diff.priceChanged} · было ${diff.previousCount} · снижение ${diff.dropPercent}%`
}

export function formatAvitoBytes(value: number | null): string {
  if (value === null || !Number.isFinite(value) || value < 0) return '—'
  if (value < 1024) return `${value} Б`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1).replace('.', ',')} КБ`
  return `${(value / (1024 * 1024)).toFixed(2).replace('.', ',')} МБ`
}

export function feedsUrlLabel(url: string | null): string {
  return url ?? 'Ссылка не показывается повторно: создайте новый токен'
}

export function canManageAvito(role: Role): boolean {
  return can(role, 'settings:manage')
}

export function canSeeAvitoNav(role: Role): boolean {
  return role === 'owner'
}

/** Честные ограничения 10G1, которые обязаны быть видны в UI. */
export const AVITO_HONEST_LIMITS =
  'XML — совместимый с образцом черновик: официальный контракт Авито не подтверждён. ' +
  'Автоматическое расписание и автозапуск не реализованы. Фото из библиотеки подключаются частично: блок <Images> не формируется. ' +
  'Склады не фильтруются (список складов пуст). Приёмка и модерация на Авито не выполняются.'

void AVITO_FORMATS
