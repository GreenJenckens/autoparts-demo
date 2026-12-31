/**
 * Типизированный клиент компании (`/api/v1/company`).
 *
 * Контракт среза 5 (§3.1): `GET /company` — право `company:read`;
 * `PATCH /company` — право `settings:manage`, обязательный `expectedVersion`,
 * успех → версия + 1; устаревшая версия → `409 VERSION_CONFLICT`;
 * неверный формат → `400 VALIDATION_ERROR`; менеджер/бухгалтер → `403`.
 *
 * UI не подменяет успех: если сервер не ответил — экран показывает ошибку,
 * а форма остаётся с введёнными значениями.
 */

import { ApiError, ApiUnavailableError, apiFetch, describeApiError } from './api'
import { asInt, asRecord, asString } from './parse'
import type { CompanyPatch } from './company-model'
import { isLegalForm, type CompanyForm, type CompanyFieldKey, type LegalForm } from './company-model'

export interface CompanyDto {
  id: string
  name: string
  legalForm: LegalForm
  fullName: string | null
  inn: string | null
  kpp: string | null
  ogrn: string | null
  ogrnip: string | null
  legalAddress: string | null
  actualAddress: string | null
  phone: string | null
  email: string | null
  website: string | null
  bankName: string | null
  bankBik: string | null
  bankAccount: string | null
  bankCorrAccount: string | null
  signatoryName: string | null
  signatoryTitle: string | null
  timezone: string
  version: number
  updatedAt: string | null
}

const OPTIONAL_TEXT_FIELDS = [
  'fullName',
  'inn',
  'kpp',
  'ogrn',
  'ogrnip',
  'legalAddress',
  'actualAddress',
  'phone',
  'email',
  'website',
  'bankName',
  'bankBik',
  'bankAccount',
  'bankCorrAccount',
  'signatoryName',
  'signatoryTitle',
] as const satisfies readonly CompanyFieldKey[]

/** Нормализует ответ `{ company }` или сам объект; неизвестная форма → `null`, без догадок. */
export function normalizeCompany(value: unknown): CompanyDto | null {
  const record = asRecord(value)
  if (!record) {
    return null
  }
  const id = asString(record['id'])
  const name = asString(record['name'])
  const legalForm = record['legalForm']
  if (!id || !name || !isLegalForm(legalForm)) {
    return null
  }

  const dto: CompanyDto = {
    id,
    name,
    legalForm,
    fullName: null,
    inn: null,
    kpp: null,
    ogrn: null,
    ogrnip: null,
    legalAddress: null,
    actualAddress: null,
    phone: null,
    email: null,
    website: null,
    bankName: null,
    bankBik: null,
    bankAccount: null,
    bankCorrAccount: null,
    signatoryName: null,
    signatoryTitle: null,
    timezone: asString(record['timezone']) ?? 'Etc/GMT-6',
    version: asInt(record['version']) ?? 1,
    updatedAt: asString(record['updatedAt']),
  }

  for (const key of OPTIONAL_TEXT_FIELDS) {
    const value = asString(record[key])
    // Поля из OPTIONAL_TEXT_FIELDS — все nullable-строки; индексная запись сужает union DTO.
    ;(dto as unknown as Record<string, string | null>)[key] = value
  }

  return dto
}

function readCompanyEnvelope(payload: unknown): CompanyDto {
  const record = asRecord(payload)
  const candidate = asRecord(record?.['company']) ?? record
  const company = normalizeCompany(candidate)
  if (!company) {
    throw new ApiError({
      code: 'INVALID_RESPONSE',
      message: 'Сервер вернул неожиданный ответ по реквизитам компании.',
      status: 200,
    })
  }
  return company
}

/** GET /company — реквизиты компании. */
export async function getCompany(): Promise<CompanyDto> {
  const payload = await apiFetch<unknown>('/company')
  return readCompanyEnvelope(payload)
}

/** PATCH /company — частичное обновление с проверкой версии. */
export async function patchCompany(patch: CompanyPatch): Promise<CompanyDto> {
  const payload = await apiFetch<unknown>('/company', {
    method: 'PATCH',
    json: { ...patch.fields, expectedVersion: patch.expectedVersion },
  })
  return readCompanyEnvelope(payload)
}

/** Устаревшая версия записи: показываем «Обновить данные», а не «сохранено». */
export function isVersionConflict(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.status === 409 || error.code === 'VERSION_CONFLICT')
  )
}

const COMPANY_ERROR_HINTS: Record<string, string> = {
  VERSION_CONFLICT:
    'Данные компании уже изменил другой сотрудник. Нажмите «Обновить данные», проверьте правки и сохраните снова.',
  VALIDATION_ERROR: 'Проверьте реквизиты: сервер отклонил одно из значений.',
  FORBIDDEN: 'Реквизиты компании может менять только владелец.',
  NOT_FOUND: 'Компания не найдена. Возможно, сессия относится к другой компании.',
}

/** Человеческое описание ошибки компании: конфликт версии отдельным текстом. */
export function describeCompanyError(error: unknown): string {
  if (error instanceof ApiError && COMPANY_ERROR_HINTS[error.code]) {
    return COMPANY_ERROR_HINTS[error.code] ?? describeApiError(error)
  }
  if (error instanceof ApiError && error.status === 403) {
    return COMPANY_ERROR_HINTS['FORBIDDEN'] ?? describeApiError(error)
  }
  if (error instanceof ApiError && error.status === 409) {
    return COMPANY_ERROR_HINTS['VERSION_CONFLICT'] ?? describeApiError(error)
  }
  if (error instanceof ApiUnavailableError) {
    return 'Нет связи с сервером: реквизиты не сохранены. Проверьте, что API запущен, и повторите.'
  }
  return describeApiError(error)
}

/** Поля формы для отображения: подпись + значение или честное «не заполнено». */
export function companyFormValue(form: CompanyForm, key: CompanyFieldKey): string {
  const value = form[key]
  return value.length > 0 ? value : '—'
}
