/** Клиент публичного сайта: /api/site/v1, cookie-сессия покупателя, site_csrf. */

const DEFAULT_SITE_API_BASE = import.meta.env.DEV
  ? 'http://127.0.0.1:3001/api/site/v1'
  : '/api/site/v1'

export const SITE_API_BASE: string =
  (import.meta.env.VITE_SITE_API_URL as string | undefined)?.replace(/\/+$/u, '') ??
  DEFAULT_SITE_API_BASE

export type EmailDeliveryStatus = 'sent' | 'failed' | 'not_configured'

export interface EmailDelivery {
  status: EmailDeliveryStatus
  error?: string
}

export interface Customer {
  id: string
  email: string
  firstName: string
  lastName: string
  phone: string
  emailVerified: boolean | null
}

export class SiteApiError extends Error {
  readonly code: string
  readonly status: number

  constructor(input: { code: string; message: string; status: number }) {
    super(input.message)
    this.name = 'SiteApiError'
    this.code = input.code
    this.status = input.status
  }
}

function invalid(message: string): SiteApiError {
  return new SiteApiError({ code: 'INVALID_RESPONSE', message, status: 200 })
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null
}

export function normalizeCustomer(value: unknown): Customer | null {
  const record = asRecord(value)
  if (!record) return null
  const email = asString(record['email'])
  const id = asString(record['id']) ?? email
  if (!email || !id) return null
  const emailVerifiedRaw = record['emailVerified']
  const emailVerifiedAt = record['emailVerifiedAt']
  const emailVerified =
    typeof emailVerifiedRaw === 'boolean'
      ? emailVerifiedRaw
      : typeof emailVerifiedAt === 'string' && emailVerifiedAt.length > 0
        ? true
        : emailVerifiedAt === null
          ? false
          : null
  return {
    id,
    email,
    firstName: asString(record['firstName']) ?? '',
    lastName: asString(record['lastName']) ?? '',
    phone: asString(record['phone']) ?? '',
    emailVerified,
  }
}

export function normalizeEmailDelivery(value: unknown): EmailDelivery | null {
  const record = asRecord(value)
  const status = record ? asString(record['status']) : null
  if (status !== 'sent' && status !== 'failed' && status !== 'not_configured') return null
  return { status, ...(asString(record?.['error']) ? { error: asString(record?.['error']) as string } : {}) }
}

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null
  const prefix = `${name}=`
  for (const part of document.cookie.split(';')) {
    const item = part.trim()
    if (item.startsWith(prefix)) return decodeURIComponent(item.slice(prefix.length))
  }
  return null
}

async function readError(response: Response): Promise<SiteApiError> {
  let code = `HTTP_${response.status}`
  let message = response.status === 401 ? 'Нужно войти в аккаунт.' : 'Запрос не выполнен. Повторите попытку.'
  try {
    const body = asRecord(await response.json())
    const error = body ? asRecord(body['error']) : null
    if (error) {
      code = asString(error['code']) ?? code
      message = asString(error['message']) ?? message
    } else if (body) {
      // Некоторые маршруты отдают ошибку без обёртки `error`: поддерживаем и плоский `{code,message}`.
      const plainCode = asString(body['code'])
      if (plainCode) {
        code = plainCode
        message = asString(body['message']) ?? message
      }
    }
  } catch {
    // не JSON — оставляем нейтральное сообщение
  }
  return new SiteApiError({ code, message, status: response.status })
}

let csrfRequestLoading: Promise<void> | null = null

async function ensureCsrf(): Promise<void> {
  csrfRequestLoading = (async () => {
    const response = await fetch(`${SITE_API_BASE}/auth/csrf`, { credentials: 'include', headers: { accept: 'application/json' } })
    if (!response.ok && response.status !== 204) throw await readError(response)
  })().finally(() => {
    csrfRequestLoading = null
  })
  return csrfRequestLoading
}

async function request<T>(
  path: string,
  options: { method?: string; json?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  const method = options.method ?? 'GET'
  const headers = new Headers({ accept: 'application/json' })
  if (options.json !== undefined) headers.set('content-type', 'application/json')
  if (method !== 'GET') {
    await ensureCsrf()
    const token = readCookie('site_csrf')
    if (!token) throw new SiteApiError({ code: 'CSRF_UNAVAILABLE', message: 'Не удалось получить CSRF-токен сайта. Обновите страницу.', status: 0 })
    headers.set('x-site-csrf-token', token)
  }
  const response = await fetch(`${SITE_API_BASE}${path}`, {
    method,
    credentials: 'include',
    headers,
    ...(options.json !== undefined ? { body: JSON.stringify(options.json) } : {}),
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
  })
  if (response.status === 204) return undefined as T
  if (!response.ok) throw await readError(response)
  try {
    return (await response.json()) as T
  } catch {
    throw invalid('Сервер вернул неожиданный ответ сайта.')
  }
}

export interface RegisterInput {
  returnTo?: string
  email: string
  password: string
  firstName: string
  lastName: string
  phone: string
}

export interface RegisterResult {
  status: string
  emailDelivery: EmailDelivery | null
}

export async function registerCustomer(input: RegisterInput): Promise<RegisterResult> {
  const payload = await request<unknown>('/auth/register', {
    method: 'POST',
    json: {
      email: input.email.trim().toLowerCase(),
      password: input.password,
      firstName: input.firstName.trim(),
      lastName: input.lastName.trim(),
      phone: input.phone.trim(),
      consent: true,
      ...(input.returnTo ? { returnTo: input.returnTo } : {}),
    },
  })
  const record = asRecord(payload)
  if (!record) throw invalid('Сервер не вернул статус регистрации.')
  return { status: asString(record['status']) ?? 'created', emailDelivery: normalizeEmailDelivery(record['emailDelivery']) }
}

export async function resendVerification(email: string, returnTo?: string | null): Promise<EmailDelivery | null> {
  const payload = await request<unknown>('/auth/verify/resend', { method: 'POST', json: { email: email.trim().toLowerCase(), ...(returnTo ? { returnTo } : {}) } })
  const record = asRecord(payload)
  return normalizeEmailDelivery(record?.['emailDelivery'])
}

export async function verifyEmail(token: string): Promise<Customer | null> {
  const payload = await request<unknown>('/auth/verify', { method: 'POST', json: { token } })
  const record = asRecord(payload)
  return normalizeCustomer(record?.['customer'] ?? payload)
}

export async function loginCustomer(email: string, password: string): Promise<Customer> {
  const payload = await request<unknown>('/auth/login', { method: 'POST', json: { email: email.trim().toLowerCase(), password } })
  const record = asRecord(payload)
  const customer = normalizeCustomer(record?.['customer'])
  if (!customer) throw invalid('Сервер не вернул данные покупателя после входа.')
  return customer
}

export async function logoutCustomer(): Promise<void> {
  await request('/auth/logout', { method: 'POST' })
}

export async function me(): Promise<Customer | null> {
  try {
    const payload = await request<unknown>('/auth/me')
    const record = asRecord(payload)
    return normalizeCustomer(record?.['customer'] ?? payload)
  } catch (error) {
    if (error instanceof SiteApiError && error.status === 401) return null
    throw error
  }
}

export async function requestPasswordReset(email: string, returnTo?: string | null): Promise<EmailDelivery | null> {
  const payload = await request<unknown>('/auth/password-reset/request', { method: 'POST', json: { email: email.trim().toLowerCase(), ...(returnTo ? { returnTo } : {}) } })
  const record = asRecord(payload)
  return normalizeEmailDelivery(record?.['emailDelivery'])
}

export async function confirmPasswordReset(token: string, password: string): Promise<void> {
  await request('/auth/password-reset/confirm', { method: 'POST', json: { token, password } })
}

export interface BonusEntry {
  id: string
  kind: string
  amountKopecks: number
  reason: string | null
  createdAt: string
}

export interface BonusSummary {
  balanceKopecks: number
  maxSpendPercent: number
  items: BonusEntry[]
}

/** Баланс и история бонусов покупателя. */
export async function getBonuses(): Promise<BonusSummary> {
  const payload = await request<unknown>('/bonuses')
  const record = asRecord(payload)
  const items = Array.isArray(record?.['items']) ? (record?.['items'] as unknown[]) : []
  return {
    balanceKopecks: Number(record?.['balanceKopecks'] ?? 0),
    maxSpendPercent: Number(record?.['maxSpendPercent'] ?? 30),
    items: items
      .map((raw) => {
        const row = asRecord(raw)
        if (!row) return null
        return {
          id: asString(row['id']) ?? '',
          kind: asString(row['kind']) ?? '',
          amountKopecks: Number(row['amountKopecks'] ?? 0),
          reason: asString(row['reason']),
          createdAt: asString(row['createdAt']) ?? '',
        }
      })
      .filter((row): row is BonusEntry => row !== null),
  }
}

export interface PickRequestInput {
  name: string
  phone: string
  email?: string
  vehicle?: string
  part: string
  comment?: string
}

/** Заявка на подбор детали: уходит менеджеру в CRM. */
export async function submitPickRequest(input: PickRequestInput): Promise<void> {
  await request('/requests', { method: 'POST', json: input })
}

export interface SitePaymentStart {
  paymentUrl: string
  paymentId: string
}

/** Создаёт платёж Альфа-Банка для заказа и возвращает ссылку на форму. */
export async function startOrderPayment(orderId: string): Promise<SitePaymentStart> {
  const payload = await request<unknown>(`/orders/${encodeURIComponent(orderId)}/payment`, { method: 'POST' })
  const record = asRecord(payload)
  const paymentUrl = asString(record?.['paymentUrl'])
  const paymentId = asString(record?.['paymentId'])
  if (!paymentUrl || !paymentId) throw new SiteApiError({ code: 'INVALID_RESPONSE', message: 'Сервер не вернул ссылку на оплату.', status: 0 })
  return { paymentUrl, paymentId }
}

/** Сверяет статус платежа с банком. */
export async function getOrderPayment(orderId: string): Promise<{ status: string; paid: boolean }> {
  const payload = await request<unknown>(`/orders/${encodeURIComponent(orderId)}/payment`)
  const record = asRecord(payload)
  return { status: asString(record?.['status']) ?? 'unknown', paid: record?.['paid'] === true }
}

export function describeSiteError(error: unknown): string {
  if (error instanceof SiteApiError) {
    if (error.code === 'CSRF_UNAVAILABLE') return error.message
    if (error.status === 429) return 'Слишком много попыток. Подождите минуту и повторите.'
    if (error.status === 503) return 'Каталог временно недоступен или исчерпан лимит запросов. Попробуйте позже.'
    if (error.status >= 500) return 'Сервер временно недоступен. Попробуйте позже.'
    return error.message
  }
  if (error instanceof TypeError) return 'Нет связи с сайтом. Проверьте интернет и повторите.'
  return 'Не удалось выполнить запрос. Повторите попытку.'
}

// ── каталог подбора FAPI (этап 1b) ──────────────────────────────────────────

export interface CatalogMake {
  id: number
  name: string
}

export interface CatalogModel {
  id: number
  name: string
  fullName: string
}

export interface CatalogModification {
  id: number
  name: string
  fullName: string
}

export interface CatalogNode {
  id: number
  name: string
  parentId: number | null
  leaf: boolean
}

export type CatalogPartKind = 'oem' | 'aftermarket' | 'unknown'

export interface CatalogPart {
  article: string
  name: string
  brand: string
  kind: CatalogPartKind
}

export type CatalogAvailability = 'in_stock' | 'order' | 'unknown'

export interface CatalogOffer {
  brand: string
  article: string
  name: string
  retailPriceKopecks: number
  quantity: number
  deliveryDays: number
  isOriginal: boolean
}

export interface CatalogPhoto {
  sha256: string
  mime: string
}

export interface CatalogResult {
  partial?: true
  availability: CatalogAvailability
  offers: CatalogOffer[]
  photo: CatalogPhoto | null
  yandexUrl: string | null
  fetchedAt: string | null
}

function readItems<T>(payload: unknown, normalize: (value: unknown) => T | null): T[] {
  const record = asRecord(payload)
  const items = record ? record['items'] : null
  if (!Array.isArray(items)) throw invalid('Сервер не вернул список каталога.')
  return items.map(normalize).filter((item): item is T => item !== null)
}

function normalizeMake(value: unknown): CatalogMake | null {
  const record = asRecord(value)
  const id = record ? asNumber(record['id']) : null
  const name = record ? asString(record['name']) : null
  return id !== null && name ? { id, name } : null
}

function normalizeVehicleVariant(value: unknown): CatalogModel | CatalogModification | null {
  const record = asRecord(value)
  const id = record ? asNumber(record['id']) : null
  const name = record ? asString(record['name']) : null
  const fullName = record ? asString(record['fullName']) : null
  return id !== null && name ? { id, name, fullName: fullName ?? name } : null
}

function normalizeNode(value: unknown): CatalogNode | null {
  const record = asRecord(value)
  const id = record ? asNumber(record['id']) : null
  const name = record ? asString(record['name']) : null
  const parentIdRaw = record?.['parentId']
  const parentId = parentIdRaw === null || parentIdRaw === undefined ? null : asNumber(parentIdRaw)
  if (id === null || !name) return null
  return { id, name, parentId, leaf: record?.['leaf'] === true }
}

function normalizePart(value: unknown): CatalogPart | null {
  const record = asRecord(value)
  const article = record ? asString(record['article']) : null
  const name = record ? asString(record['name']) : null
  const brand = record ? asString(record['brand']) : null
  const kind = record ? asString(record['kind']) : null
  if (!article || !name || !brand) return null
  return { article, name, brand, kind: kind === 'oem' || kind === 'aftermarket' ? kind : 'unknown' }
}

function normalizeOffer(value: unknown): CatalogOffer | null {
  const record = asRecord(value)
  if (!record) return null
  const brand = asString(record['brand'])
  const article = asString(record['article'])
  const name = asString(record['name'])
  const retailPriceKopecks = asNumber(record['retailPriceKopecks'])
  const quantity = asNumber(record['quantity'])
  const deliveryDays = asNumber(record['deliveryDays'])
  if (!brand || !article || retailPriceKopecks === null || retailPriceKopecks < 0 || quantity === null || !Number.isSafeInteger(quantity) || quantity < 0 || deliveryDays === null || !Number.isSafeInteger(deliveryDays) || deliveryDays < 0) return null
  return {
    brand,
    article,
    name: name || `${brand} ${article}`,
    retailPriceKopecks,
    quantity,
    deliveryDays,
    isOriginal: record['isOriginal'] === true,
  }
}

function normalizeCatalogResult(payload: unknown): CatalogResult {
  const record = asRecord(payload)
  if (!record) throw invalid('Сервер не вернул результат каталога.')
  const availability = record['availability']
  const photoRecord = asRecord(record['photo'])
  const sha256 = photoRecord ? asString(photoRecord['sha256']) : null
  const mime = photoRecord ? asString(photoRecord['mime']) : null
  const yandexUrl = asString(record['yandexUrl'])
  return {
    availability: availability === 'in_stock' || availability === 'order' ? availability : 'unknown',
    ...(record['partial'] === true ? { partial: true as const } : {}),
    offers: Array.isArray(record['offers'])
      ? record['offers'].map(normalizeOffer).filter((offer): offer is CatalogOffer => offer !== null)
      : [],
    photo: sha256 && mime ? { sha256, mime } : null,
    yandexUrl: yandexUrl && /^https?:\/\//u.test(yandexUrl) ? yandexUrl : null,
    fetchedAt: asString(record['fetchedAt']),
  }
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function encodeQuery(params: Record<string, string | number | undefined>): string {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') query.set(key, String(value))
  }
  const text = query.toString()
  return text.length > 0 ? `?${text}` : ''
}

export async function listCatalogMakes(): Promise<CatalogMake[]> {
  return readItems(await request('/catalog/makes'), normalizeMake)
}

export async function listCatalogModels(mfi: number): Promise<CatalogModel[]> {
  return readItems(await request(`/catalog/models${encodeQuery({ mfi })}`), normalizeVehicleVariant) as CatalogModel[]
}

export async function listCatalogModifications(mi: number): Promise<CatalogModification[]> {
  return readItems(await request(`/catalog/modifications${encodeQuery({ mi })}`), normalizeVehicleVariant) as CatalogModification[]
}

export async function listCatalogTree(mi: number): Promise<CatalogNode[]> {
  return readItems(await request(`/catalog/tree${encodeQuery({ mi })}`), normalizeNode)
}

export async function listCatalogParts(nodei: number, modi: number): Promise<CatalogPart[]> {
  return readItems(await request(`/catalog/parts${encodeQuery({ nodei, modi })}`), normalizePart)
}

/** Публичный поиск по артикулу (бренд необязателен). Поддерживает отмену через AbortSignal. */
export async function searchCatalog(
  article: string,
  brand?: string,
  options: { signal?: AbortSignal } = {},
): Promise<CatalogResult> {
  const payload = await request<unknown>(
    `/catalog/search${encodeQuery({ article: article.trim(), brand: brand?.trim() })}`,
    options.signal !== undefined ? { signal: options.signal } : {},
  )
  return normalizeCatalogResult(payload)
}

/** Подсказка брендов для введённого артикула: публичный GET /catalog/brands?article=... */
export interface CatalogBrandSuggestion {
  brand: string
  count: number
  minRetailPriceKopecks: number
}

function normalizeBrandSuggestion(value: unknown): CatalogBrandSuggestion | null {
  const record = asRecord(value)
  if (!record) return null
  const brand = asString(record['brand'])
  const count = asNumber(record['count'])
  const minRetailPriceKopecks = asNumber(record['minRetailPriceKopecks'])
  if (
    !brand ||
    count === null ||
    count < 0 ||
    minRetailPriceKopecks === null ||
    minRetailPriceKopecks < 0
  ) {
    return null
  }
  return {
    brand,
    count: Math.trunc(count),
    minRetailPriceKopecks: Math.trunc(minRetailPriceKopecks),
  }
}

export async function getCatalogBrands(
  article: string,
  options: { signal?: AbortSignal } = {},
): Promise<CatalogBrandSuggestion[]> {
  const normalized = article.trim()
  if (normalized.length === 0) return []
  return readItems(
    await request<unknown>(
      `/catalog/brands${encodeQuery({ article: normalized })}`,
      options.signal !== undefined ? { signal: options.signal } : {},
    ),
    normalizeBrandSuggestion,
  )
}

export async function getCatalogOffers(brand: string, article: string): Promise<CatalogResult> {
  return normalizeCatalogResult(await request(`/catalog/offers${encodeQuery({ brand: brand.trim(), article: article.trim() })}`))
}

/** URL авторизованной картинки; в production относительный /api/site/v1 (same-origin cookie). */
export function sitePhotoUrl(sha256: string): string {
  return `${SITE_API_BASE}/photos/${encodeURIComponent(sha256)}`
}

export function isUnauthorized(error: unknown): boolean {
  return error instanceof SiteApiError && error.status === 401
}

export function formatSiteRub(kopecks: number): string {
  try {
    return new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', maximumFractionDigits: 2 }).format(kopecks / 100)
  } catch {
    return '—'
  }
}

// ── VIN/кузов и гараж (этап 1c) ─────────────────────────────────────────────

export type VehicleInputKind = 'vin' | 'frame'
export type VehicleConfidence = 'decoded' | 'verified' | 'probable'

export interface VehicleCharacteristic {
  key: string
  label: string
  value: string
}

export interface VehicleCandidate {
  id: string
  source: VehicleInputKind
  make: string
  model: string
  generation: string | null
  bodyType: string | null
  yearsFrom: number | null
  yearsTo: number | null
  engine: string | null
  drive: string | null
  transmission: string | null
  confidence: VehicleConfidence
  sourceUrl: string | null
  chassisCode: string | null
  notes: string | null
  fapiMakeId: number | null
  fapiMakeName: string | null
  fapiModelName: string | null
  fapiGenerationCode: string | null
  characteristics: VehicleCharacteristic[]
}

export interface VehicleResolveResult {
  input: { kind: VehicleInputKind; label: string; hash: string }
  candidates: VehicleCandidate[]
  warnings: string[]
}

export interface GarageVehicle {
  id: string
  kind: 'vin' | 'frame' | 'manual'
  inputLabel: string
  chassisCode: string | null
  make: string
  model: string
  generation: string
  bodyType: string | null
  yearsFrom: number | null
  yearsTo: number | null
  engine: string | null
  drive: string | null
  transmission: string | null
  confidence: VehicleConfidence
  sourceUrl: string | null
  fapiMakeId: number | null
  fapiModelName: string | null
  fapiGenerationCode: string | null
  fapiModelId: number | null
  fapiModificationId: number | null
  label: string
  isPrimary: boolean
  createdAt: string
}

export interface SiteOrderItem {
  id: string
  brand: string
  article: string
  name: string
  priceKopecks: number
  quantity: number
  deliveryDays: number
}

export interface SiteOrder {
  id: string
  number: string
  status: string
  totalKopecks: number
  customerName: string
  phone: string
  email: string
  deliveryMethod: 'pickup' | 'delivery'
  address: string | null
  comment: string | null
  createdAt: string
  items: SiteOrderItem[]
}

function normalizeCharacteristic(value: unknown): VehicleCharacteristic | null {
  const record = asRecord(value)
  const key = record ? asString(record['key']) : null
  const label = record ? asString(record['label']) : null
  const text = record ? asString(record['value']) : null
  return key && label && text ? { key, label, value: text } : null
}

function normalizeCandidate(value: unknown): VehicleCandidate | null {
  const record = asRecord(value)
  if (!record) return null
  const id = asString(record['id'])
  const source = record['source']
  const make = asString(record['make'])
  const model = asString(record['model'])
  if (!id || !make || !model || (source !== 'vin' && source !== 'frame')) return null
  const confidence = record['confidence']
  return {
    id,
    source,
    make,
    model,
    generation: asString(record['generation']),
    bodyType: asString(record['bodyType']),
    yearsFrom: asNumber(record['yearsFrom']),
    yearsTo: asNumber(record['yearsTo']),
    engine: asString(record['engine']),
    drive: asString(record['drive']),
    transmission: asString(record['transmission']),
    confidence:
      confidence === 'decoded' || confidence === 'verified' || confidence === 'probable'
        ? confidence
        : 'probable',
    sourceUrl: asString(record['sourceUrl']),
    chassisCode: asString(record['chassisCode']),
    notes: asString(record['notes']),
    fapiMakeId: asNumber(record['fapiMakeId']),
    fapiMakeName: asString(record['fapiMakeName']),
    fapiModelName: asString(record['fapiModelName']),
    fapiGenerationCode: asString(record['fapiGenerationCode']),
    characteristics: Array.isArray(record['characteristics'])
      ? record['characteristics']
          .map(normalizeCharacteristic)
          .filter((item): item is VehicleCharacteristic => item !== null)
      : [],
  }
}

export async function resolveVehicle(query: string): Promise<VehicleResolveResult> {
  const payload = await request<unknown>('/vehicle/resolve', {
    method: 'POST',
    json: { query: query.trim() },
  })
  const record = asRecord(payload)
  const input = record ? asRecord(record['input']) : null
  const kind = input?.['kind']
  const label = input ? asString(input['label']) : null
  const hash = input ? asString(input['hash']) : null
  if (!record || !input || (kind !== 'vin' && kind !== 'frame') || !label || !hash) {
    throw invalid('Сервер не вернул результат определения автомобиля.')
  }
  return {
    input: { kind, label, hash },
    candidates: Array.isArray(record['candidates'])
      ? record['candidates'].map(normalizeCandidate).filter((item): item is VehicleCandidate => item !== null)
      : [],
    warnings: Array.isArray(record['warnings'])
      ? record['warnings'].filter((item): item is string => typeof item === 'string')
      : [],
  }
}

function normalizeGarageVehicle(value: unknown): GarageVehicle | null {
  const record = asRecord(value)
  if (!record) return null
  const kind = record['kind']
  const candidate = normalizeCandidate({
    ...record,
    source: kind === 'vin' ? 'vin' : 'frame',
  })
  if (!candidate) return null
  const id = asString(record['id'])
  const inputLabel = asString(record['inputLabel'])
  const label = asString(record['label'])
  if (!id || !inputLabel || !label || (kind !== 'vin' && kind !== 'frame' && kind !== 'manual')) return null
  return {
    ...candidate,
    id,
    generation: candidate.generation ?? '',
    kind,
    inputLabel,
    label,
    isPrimary: record['isPrimary'] === true,
    fapiModelId: asNumber(record['fapiModelId']),
    fapiModificationId: asNumber(record['fapiModificationId']),
    createdAt: asString(record['createdAt']) ?? '',
  }
}

export async function listGarage(): Promise<GarageVehicle[]> {
  return readItems(await request('/vehicle/garage'), normalizeGarageVehicle)
}

export async function saveGarageVehicle(
  candidate: VehicleCandidate,
  input: { kind: VehicleInputKind; hash: string; label: string },
): Promise<GarageVehicle> {
  const payload = await request<unknown>('/vehicle/garage', {
    method: 'POST',
    json: {
      kind: input.kind,
      inputHash: input.hash,
      inputLabel: input.label,
      chassisCode: candidate.chassisCode,
      make: candidate.make,
      model: candidate.model,
      generation: candidate.generation,
      bodyType: candidate.bodyType,
      yearsFrom: candidate.yearsFrom,
      yearsTo: candidate.yearsTo,
      engine: candidate.engine,
      drive: candidate.drive,
      transmission: candidate.transmission,
      confidence: candidate.confidence,
      ...(candidate.sourceUrl ? { sourceUrl: candidate.sourceUrl } : {}),
      fapiMakeId: candidate.fapiMakeId,
      fapiModelName: candidate.fapiModelName,
      fapiGenerationCode: candidate.fapiGenerationCode,
    },
  })
  const record = asRecord(payload)
  const item = record ? normalizeGarageVehicle(record['item']) : null
  if (!item) throw invalid('Сервер не вернул сохранённый автомобиль.')
  return item
}

export async function deleteGarageVehicle(id: string): Promise<void> {
  await request(`/vehicle/garage/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

function normalizeOrderItem(value: unknown): SiteOrderItem | null {
  const record = asRecord(value)
  if (!record) return null
  const id = asString(record['id'])
  const brand = asString(record['brand'])
  const article = asString(record['article'])
  const name = asString(record['name'])
  const priceKopecks = asNumber(record['priceKopecks'])
  const quantity = asNumber(record['quantity'])
  const deliveryDays = asNumber(record['deliveryDays'])
  if (!id || !brand || !article || !name || priceKopecks === null || quantity === null || deliveryDays === null) {
    return null
  }
  return { id, brand, article, name, priceKopecks, quantity, deliveryDays }
}

function normalizeOrder(value: unknown): SiteOrder | null {
  const record = asRecord(value)
  if (!record) return null
  const id = asString(record['id'])
  const number = asString(record['number'])
  const status = asString(record['status'])
  const totalKopecks = asNumber(record['totalKopecks'])
  const customerName = asString(record['customerName'])
  const phone = asString(record['phone'])
  const email = asString(record['email'])
  const deliveryMethod = record['deliveryMethod']
  if (
    !id ||
    !number ||
    !status ||
    totalKopecks === null ||
    !customerName ||
    !phone ||
    !email ||
    (deliveryMethod !== 'pickup' && deliveryMethod !== 'delivery')
  ) {
    return null
  }
  return {
    id,
    number,
    status,
    totalKopecks,
    customerName,
    phone,
    email,
    deliveryMethod,
    address: asString(record['address']),
    comment: asString(record['comment']),
    createdAt: asString(record['createdAt']) ?? '',
    items: Array.isArray(record['items'])
      ? record['items'].map(normalizeOrderItem).filter((item): item is SiteOrderItem => item !== null)
      : [],
  }
}

export interface CreateOrderInput {
  useBonusesKopecks?: number
  customerName: string
  phone: string
  email: string
  deliveryMethod: 'pickup' | 'delivery'
  address?: string
  comment?: string
  items: Array<{ brand: string; article: string; name?: string; quantity: number; expectedPriceKopecks: number; expectedDeliveryDays: number }>
}

export async function createSiteOrder(input: CreateOrderInput): Promise<SiteOrder> {
  const payload = await request<unknown>('/orders', {
    method: 'POST',
    json: {
      ...input,
      deliveryMethod: input.deliveryMethod,
    },
  })
  const record = asRecord(payload)
  const order = record ? normalizeOrder(record['order']) : null
  if (!order) throw invalid('Сервер не вернул созданный заказ.')
  return order
}

export async function listSiteOrders(): Promise<SiteOrder[]> {
  return readItems(await request('/orders'), normalizeOrder)
}

export async function getSiteOrder(id: string): Promise<SiteOrder | null> {
  const payload = await request<unknown>(`/orders/${encodeURIComponent(id)}`)
  const record = asRecord(payload)
  return record ? normalizeOrder(record['order']) : null
}

// ── ИИ-подбор запчастей по VIN или фото СТС ────────────────────────────────

export type AiSelectionInputType = 'vin' | 'photo'
export type AiSelectionConfidence = 'high' | 'medium' | 'low'
export type AiSelectionMediaType = 'image/jpeg' | 'image/png' | 'image/webp'

const AI_MEDIA_TYPES: readonly AiSelectionMediaType[] = ['image/jpeg', 'image/png', 'image/webp']
const AI_DEFAULT_MAX_BYTES = 8 * 1024 * 1024
const AI_DEFAULT_MODEL_LABEL = 'DeepSeek Flash 4.1'

export interface AiSelectionStatus {
  available: boolean
  model: string
  modelLabel: string
  inputModes: AiSelectionInputType[]
  photo: { maxBytes: number; mediaTypes: AiSelectionMediaType[] }
  query: { minLength: number; maxLength: number }
}

/** Предложение поставщика по позиции ИИ-подбора (совпадает с предложением каталога). */
export type AiSelectionOffer = CatalogOffer

export interface AiSelectionItem {
  id: string
  brand: string
  article: string
  name: string
  kind: CatalogPartKind
  reason: string
  confidence: AiSelectionConfidence
  availability: CatalogAvailability
  offers: AiSelectionOffer[]
  bestOffer: AiSelectionOffer
  photo: CatalogPhoto | null
  yandexUrl: string | null
}

export interface AiSelectionVehicle {
  vinMasked: string | null
  make: string | null
  model: string | null
  year: number | null
  engine: string | null
  bodyType: string | null
  confidence: AiSelectionConfidence
  notes: string[]
}

/** Известные инструменты агентного ИИ-подбора (контракт backend). */
export const AI_RESEARCH_TOOLS = ['decode_vin', 'web_search', 'web_fetch', 'fapi_get_crosses', 'check_offers'] as const
export type AiResearchTool = (typeof AI_RESEARCH_TOOLS)[number]

/** Публичный источник из веб-поиска/чтения страниц. */
export interface AiResearchSource {
  title: string
  url: string
}

/**
 * Безопасная сводка «как шёл подбор»: без chain-of-thought, промпта и аргументов инструментов.
 * Приходит только от backend; клиент дополнительно валидирует и чистит поля.
 */
export interface AiResearchTrace {
  reasoningEnabled: true
  /** Число обращений к модели, включая финальное. */
  steps: number
  /** Число реально исполненных инструментов. */
  toolCalls: number
  /** Уникальные имена реально вызванных инструментов из известного набора. */
  toolsUsed: string[]
  /** До 8 http(s)-источников; заголовок обрезан, URL проверен. */
  sources: AiResearchSource[]
  reasoningTokens: number
  fapiCredits: number
}

export type AiAnalogsStatus = 'ready' | 'blocked_external' | 'error'
export type AiAnalogRatingLevel = 'manufacturer' | 'suitable' | 'consultation'

export interface AiAnalogRating {
  positive: number
  negative: number
  manufacturerConfirmed: boolean
  level: AiAnalogRatingLevel
}

/** Аналог оригинального номера из FAPI: только каталог, без цен/наличия. */
export interface AiAnalog {
  brand: string
  article: string
  articleOriginal?: string
  name: string
  rating: AiAnalogRating | null
  isOriginal?: false
}

/** Группа «оригинальный номер → аналоги FAPI» — приходит в новом ответе backend. */
export interface AiAnalogGroup {
  id: string
  /** Ссылка на items[].id, если по оригиналу есть подтверждённые офферы; иначе null. */
  itemId: string | null
  brand: string
  article: string
  name: string | null
  reason: string
  confidence: AiSelectionConfidence
  analogsStatus: AiAnalogsStatus
  analogs: AiAnalog[]
  analogsTotal: number
  analogsTruncated: boolean
  warning?: string
}

export interface AiSelectionResult {
  requestId: string
  model: string
  modelLabel: string
  inputType: AiSelectionInputType
  vehicle: AiSelectionVehicle
  query: string
  items: AiSelectionItem[]
  warnings: string[]
  fetchedAt: string
  /** Опционально для обратной совместимости со старыми ответами без research. */
  research?: AiResearchTrace
  /**
   * Опционально для обратной совместимости: старые ответы без поля рендерятся
   * как раньше (legacy items). Новый backend присылает массив (пустой допустим).
   */
  analogGroups?: AiAnalogGroup[]
}

export type AiSelectionInput =
  | { inputType: 'vin'; vin: string; query: string; consent: true }
  | {
      inputType: 'photo'
      image: { mediaType: AiSelectionMediaType; dataBase64: string }
      query: string
      consent: true
    }

function normalizeConfidence(value: unknown): AiSelectionConfidence {
  return value === 'high' || value === 'medium' ? value : 'low'
}

function normalizeMediaType(value: unknown): AiSelectionMediaType | null {
  return typeof value === 'string' && (AI_MEDIA_TYPES as readonly string[]).includes(value)
    ? (value as AiSelectionMediaType)
    : null
}

function readStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return (value as unknown[]).filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
}

export function normalizeAiSelectionStatus(payload: unknown): AiSelectionStatus {
  const record = asRecord(payload)
  if (!record || typeof record['available'] !== 'boolean') {
    throw invalid('Сервер не вернул статус ИИ-подбора.')
  }
  const modes = Array.isArray(record['inputModes'])
    ? (record['inputModes'] as unknown[]).filter(
        (item): item is AiSelectionInputType => item === 'vin' || item === 'photo',
      )
    : []
  const photo = asRecord(record['photo'])
  const query = asRecord(record['query'])
  const maxBytesRaw = photo ? asNumber(photo['maxBytes']) : null
  const minLengthRaw = query ? asNumber(query['minLength']) : null
  const maxLengthRaw = query ? asNumber(query['maxLength']) : null
  const minLength = minLengthRaw !== null && minLengthRaw >= 0 ? Math.trunc(minLengthRaw) : 2
  const maxLength =
    maxLengthRaw !== null && maxLengthRaw >= Math.max(1, minLength)
      ? Math.trunc(maxLengthRaw)
      : Math.max(300, minLength)
  const mediaTypes =
    photo && Array.isArray(photo['mediaTypes'])
      ? [
          ...new Set(
            (photo['mediaTypes'] as unknown[])
              .map(normalizeMediaType)
              .filter((item): item is AiSelectionMediaType => item !== null),
          ),
        ]
      : []
  return {
    available: record['available'],
    model: asString(record['model']) ?? '',
    modelLabel: asString(record['modelLabel']) ?? AI_DEFAULT_MODEL_LABEL,
    inputModes: modes.length > 0 ? [...new Set(modes)] : ['vin', 'photo'],
    photo: {
      maxBytes: maxBytesRaw !== null && maxBytesRaw > 0 ? Math.trunc(maxBytesRaw) : AI_DEFAULT_MAX_BYTES,
      mediaTypes: mediaTypes.length > 0 ? mediaTypes : [...AI_MEDIA_TYPES],
    },
    query: { minLength, maxLength },
  }
}

function normalizeAiOffer(value: unknown): AiSelectionOffer | null {
  const record = asRecord(value)
  if (!record) return null
  const brand = asString(record['brand'])
  const article = asString(record['article'])
  const name = asString(record['name'])
  const retailPriceKopecks = asNumber(record['retailPriceKopecks'])
  const quantity = asNumber(record['quantity'])
  const deliveryDays = asNumber(record['deliveryDays'])
  if (
    !brand ||
    !article ||
    retailPriceKopecks === null ||
    retailPriceKopecks < 0 ||
    quantity === null ||
    quantity < 0 ||
    deliveryDays === null ||
    deliveryDays < 0
  ) {
    return null
  }
  return {
    brand,
    article,
    name: name ?? `${brand} ${article}`,
    retailPriceKopecks: Math.trunc(retailPriceKopecks),
    quantity: Math.trunc(quantity),
    deliveryDays: Math.trunc(deliveryDays),
    isOriginal: record['isOriginal'] === true,
  }
}

function normalizeAiItem(value: unknown): AiSelectionItem | null {
  const record = asRecord(value)
  if (!record) return null
  const id = asString(record['id'])
  const brand = asString(record['brand'])
  const article = asString(record['article'])
  if (!id || !brand || !article) return null
  const offers = Array.isArray(record['offers'])
    ? (record['offers'] as unknown[])
        .map(normalizeAiOffer)
        .filter((offer): offer is AiSelectionOffer => offer !== null)
    : []
  const bestOffer = normalizeAiOffer(record['bestOffer']) ?? offers[0] ?? null
  if (!bestOffer) return null
  const kind = record['kind']
  const availability = record['availability']
  const photoRecord = asRecord(record['photo'])
  const photoSha = photoRecord ? asString(photoRecord['sha256']) : null
  const photoMime = photoRecord ? asString(photoRecord['mime']) : null
  const yandexRaw = asString(record['yandexUrl'])
  return {
    id,
    brand,
    article,
    name: asString(record['name']) ?? bestOffer.name,
    kind: kind === 'oem' || kind === 'aftermarket' ? kind : 'unknown',
    reason: asString(record['reason']) ?? '',
    confidence: normalizeConfidence(record['confidence']),
    availability: availability === 'in_stock' || availability === 'order' ? availability : 'unknown',
    offers,
    bestOffer,
    photo: photoSha && photoMime ? { sha256: photoSha, mime: photoMime } : null,
    yandexUrl: yandexRaw && /^https?:\/\//u.test(yandexRaw) ? yandexRaw : null,
  }
}

function normalizeAiVehicle(record: Record<string, unknown>): AiSelectionVehicle {
  const yearRaw = asNumber(record['year'])
  return {
    vinMasked: asString(record['vinMasked']),
    make: asString(record['make']),
    model: asString(record['model']),
    year: yearRaw !== null && Number.isInteger(yearRaw) && yearRaw > 1800 && yearRaw < 2100 ? yearRaw : null,
    engine: asString(record['engine']),
    bodyType: asString(record['bodyType']),
    confidence: normalizeConfidence(record['confidence']),
    notes: readStringList(record['notes']),
  }
}

const AI_RESEARCH_TOOL_SET: ReadonlySet<string> = new Set(AI_RESEARCH_TOOLS)
const AI_RESEARCH_MAX_TOOLS = 10
const AI_RESEARCH_MAX_SOURCES = 8
const AI_RESEARCH_TITLE_MAX_LENGTH = 200
const AI_RESEARCH_URL_MAX_LENGTH = 2048

function readResearchCounter(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
  return Math.trunc(value)
}

/**
 * Очищает URL источника: только абсолютный http(s) без учётных данных и управляющих символов.
 * `javascript:`, `data:`, `ftp:` и относительные адреса возвращают null.
 */
export function normalizeResearchUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  if (raw.length === 0 || raw.length > AI_RESEARCH_URL_MAX_LENGTH) return null
  if (/[\u0000-\u0020\u007f]/u.test(raw)) return null
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    if (url.username.length > 0 || url.password.length > 0) return null
    return raw
  } catch {
    return null
  }
}

function researchSourceTitle(value: unknown, url: string): string {
  let title = typeof value === 'string' ? value : ''
  title = title.normalize('NFC').replace(/[\u0000-\u001f\u007f]/gu, ' ').replace(/\s+/gu, ' ').trim()
  if (title.length === 0) {
    try {
      title = new URL(url).hostname
    } catch {
      title = 'Источник'
    }
  }
  return title.slice(0, AI_RESEARCH_TITLE_MAX_LENGTH)
}

/**
 * Валидирует и чистит `research`. Любое некорректное поле счётчиков или
 * `reasoningEnabled !== true` → undefined, чтобы старый/битый ответ не ломал результат.
 */
export function normalizeAiResearch(value: unknown): AiResearchTrace | undefined {
  const record = asRecord(value)
  if (!record || record['reasoningEnabled'] !== true) return undefined
  const steps = readResearchCounter(record['steps'])
  const toolCalls = readResearchCounter(record['toolCalls'])
  const reasoningTokens = readResearchCounter(record['reasoningTokens'])
  const fapiCredits = readResearchCounter(record['fapiCredits'])
  if (steps === null || toolCalls === null || reasoningTokens === null || fapiCredits === null) return undefined

  const toolsUsed: string[] = []
  if (Array.isArray(record['toolsUsed'])) {
    for (const raw of record['toolsUsed'] as unknown[]) {
      if (toolsUsed.length >= AI_RESEARCH_MAX_TOOLS) break
      if (typeof raw !== 'string') continue
      const tool = raw.trim()
      if (!AI_RESEARCH_TOOL_SET.has(tool) || toolsUsed.includes(tool)) continue
      toolsUsed.push(tool)
    }
  }

  const sources: AiResearchSource[] = []
  const seenUrls = new Set<string>()
  if (Array.isArray(record['sources'])) {
    for (const raw of record['sources'] as unknown[]) {
      if (sources.length >= AI_RESEARCH_MAX_SOURCES) break
      const source = asRecord(raw)
      if (!source) continue
      const url = normalizeResearchUrl(source['url'])
      if (!url || seenUrls.has(url)) continue
      seenUrls.add(url)
      sources.push({ title: researchSourceTitle(source['title'], url), url })
    }
  }

  return { reasoningEnabled: true, steps, toolCalls, toolsUsed, sources, reasoningTokens, fapiCredits }
}

const AI_ANALOG_BRAND_MAX_LENGTH = 120
const AI_ANALOG_ARTICLE_MAX_LENGTH = 120
const AI_ANALOG_NAME_MAX_LENGTH = 200
const AI_ANALOG_REASON_MAX_LENGTH = 300
const AI_ANALOG_WARNING_MAX_LENGTH = 300
const AI_ANALOG_ID_MAX_LENGTH = 64

function cleanAnalogText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return ''
  return value
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, maxLength)
}

/** Счётчик рейтинга/итогов: целое ≥ 0; отрицательное обрезается до 0, нечисло → null. */
function readAnalogCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : null
}

/** Рейтинг FAPI; при невалидном уровне/счётчиках → null («Рейтинг недоступен»). */
export function normalizeAiAnalogRating(value: unknown): AiAnalogRating | null {
  const record = asRecord(value)
  if (!record) return null
  const level = record['level']
  if (level !== 'manufacturer' && level !== 'suitable' && level !== 'consultation') return null
  const positive = readAnalogCount(record['positive'])
  const negative = readAnalogCount(record['negative'])
  if (positive === null || negative === null) return null
  return { positive, negative, manufacturerConfirmed: record['manufacturerConfirmed'] === true, level }
}

/** Валидный аналог: обязательны непустые brand/article; остальные поля чистятся. */
export function normalizeAiAnalog(value: unknown): AiAnalog | null {
  const record = asRecord(value)
  if (!record) return null
  const brand = cleanAnalogText(record['brand'], AI_ANALOG_BRAND_MAX_LENGTH)
  const article = cleanAnalogText(record['article'], AI_ANALOG_ARTICLE_MAX_LENGTH)
  if (!brand || !article) return null
  const articleOriginal = cleanAnalogText(record['articleOriginal'], AI_ANALOG_ARTICLE_MAX_LENGTH)
  return {
    brand,
    article,
    ...(articleOriginal ? { articleOriginal } : {}),
    name: cleanAnalogText(record['name'], AI_ANALOG_NAME_MAX_LENGTH),
    rating: normalizeAiAnalogRating(record['rating']),
    isOriginal: false,
  }
}

/**
 * Группа оригинального номера и его аналогов. Невалидная группа (без id/brand/article)
 * отбрасывается; статус вне union → 'error'; analogsTotal не меньше числа аналогов.
 */
export function normalizeAiAnalogGroup(value: unknown): AiAnalogGroup | null {
  const record = asRecord(value)
  if (!record) return null
  const id = cleanAnalogText(record['id'], AI_ANALOG_ID_MAX_LENGTH)
  const brand = cleanAnalogText(record['brand'], AI_ANALOG_BRAND_MAX_LENGTH)
  const article = cleanAnalogText(record['article'], AI_ANALOG_ARTICLE_MAX_LENGTH)
  if (!id || !brand || !article) return null
  const rawItemId = record['itemId']
  const itemId =
    typeof rawItemId === 'string'
      ? cleanAnalogText(rawItemId, AI_ANALOG_ID_MAX_LENGTH) || null
      : null
  const name = cleanAnalogText(record['name'], AI_ANALOG_NAME_MAX_LENGTH) || null
  const reason = cleanAnalogText(record['reason'], AI_ANALOG_REASON_MAX_LENGTH)
  const rawStatus = record['analogsStatus']
  const analogsStatus: AiAnalogsStatus =
    rawStatus === 'ready' || rawStatus === 'blocked_external' || rawStatus === 'error' ? rawStatus : 'error'
  const analogs = Array.isArray(record['analogs'])
    ? (record['analogs'] as unknown[])
        .map(normalizeAiAnalog)
        .filter((item): item is AiAnalog => item !== null)
    : []
  const analogsTotal = Math.max(readAnalogCount(record['analogsTotal']) ?? analogs.length, analogs.length)
  const analogsTruncated = record['analogsTruncated'] === true || analogsTotal > analogs.length
  const warning = cleanAnalogText(record['warning'], AI_ANALOG_WARNING_MAX_LENGTH)
  return {
    id,
    itemId,
    brand,
    article,
    name,
    reason,
    confidence: normalizeConfidence(record['confidence']),
    analogsStatus,
    analogs,
    analogsTotal,
    analogsTruncated,
    ...(warning ? { warning } : {}),
  }
}

/** `analogGroups` отсутствует/не массив → undefined (legacy); массив (в т.ч. пустой) сохраняется. */
export function normalizeAiAnalogGroups(value: unknown): AiAnalogGroup[] | undefined {
  if (!Array.isArray(value)) return undefined
  return (value as unknown[])
    .map(normalizeAiAnalogGroup)
    .filter((group): group is AiAnalogGroup => group !== null)
}

function normalizeAiSelectionResult(payload: unknown, fallbackInputType: AiSelectionInputType): AiSelectionResult {
  const record = asRecord(payload)
  const vehicleRecord = record ? asRecord(record['vehicle']) : null
  if (!record || !vehicleRecord || !Array.isArray(record['items'])) {
    throw invalid('Сервер вернул неполный результат ИИ-подбора. Повторите попытку.')
  }
  const rawItems = record['items'] as unknown[]
  const research = normalizeAiResearch(record['research'])
  const analogGroups = normalizeAiAnalogGroups(record['analogGroups'])
  return {
    requestId: asString(record['requestId']) ?? '',
    model: asString(record['model']) ?? '',
    modelLabel: asString(record['modelLabel']) ?? AI_DEFAULT_MODEL_LABEL,
    inputType:
      record['inputType'] === 'vin' || record['inputType'] === 'photo' ? record['inputType'] : fallbackInputType,
    vehicle: normalizeAiVehicle(vehicleRecord),
    query: typeof record['query'] === 'string' ? record['query'] : '',
    items: rawItems.map(normalizeAiItem).filter((item): item is AiSelectionItem => item !== null),
    warnings: readStringList(record['warnings']),
    fetchedAt: asString(record['fetchedAt']) ?? '',
    ...(research ? { research } : {}),
    ...(analogGroups !== undefined ? { analogGroups } : {}),
  }
}

/** Публичный статус ИИ-подбора: доступен ли, какая модель и лимиты ввода. */
export async function getAiSelectionStatus(): Promise<AiSelectionStatus> {
  return normalizeAiSelectionStatus(await request<unknown>('/ai-selection/status'))
}

/** Запуск ИИ-подбора по VIN или фото СТС (нужны сессия покупателя и site CSRF). */
export async function runAiSelection(
  input: AiSelectionInput,
  options: { signal?: AbortSignal } = {},
): Promise<AiSelectionResult> {
  const json: AiSelectionInput =
    input.inputType === 'vin'
      ? {
          inputType: 'vin',
          vin: input.vin.trim().toUpperCase(),
          query: input.query.trim(),
          consent: true,
        }
      : {
          inputType: 'photo',
          image: {
            mediaType: input.image.mediaType,
            dataBase64: input.image.dataBase64.replace(/^data:[^;]+;base64,/u, ''),
          },
          query: input.query.trim(),
          consent: true,
        }
  const payload = await request<unknown>('/ai-selection', {
    method: 'POST',
    json,
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
  })
  return normalizeAiSelectionResult(payload, input.inputType)
}
