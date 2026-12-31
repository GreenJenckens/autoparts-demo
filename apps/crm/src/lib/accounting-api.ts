/**
 * Клиент обмена с 1С (10H1, /api/v1/accounting/exchange).
 *
 * Все маршруты owner/settings:manage. Реального подключения к 1С нет:
 * status='not_connected', compatibleOneCAdapter=null, importedIntoOneC=false.
 * Пакет — внутренний детерминированный JSON AutoPartsDemo, не EnterpriseData.
 */

import { ApiError, ApiUnavailableError, apiDownloadFile, apiFetch, describeApiError, type DownloadedFile } from './api'
import { asArray, asInt, asRecord, asString, readNested } from './parse'

export const ACCOUNTING_SOURCES = ['unselected', 'crm', 'one_c'] as const
export type AccountingSource = (typeof ACCOUNTING_SOURCES)[number]

export const ACCOUNTING_TIME_ZONE = 'Etc/GMT-6'

export interface AccountingDraftDto {
  configuration: string
  targetName: string
  startDate: string
  bankSource: AccountingSource
  cashSource: AccountingSource
}

export interface AccountingSettingsDto extends AccountingDraftDto {
  revision: number
  sourceInstanceId: string
  status: 'not_connected'
}

export interface AccountingPackageDto {
  id: string
  createdAt: string
  from: string
  to: string
  eventCount: number
  contentHash: string
  state: 'prepared'
  warnings: string[]
}

export interface AccountingContextDto {
  settings: AccountingSettingsDto
  packages: AccountingPackageDto[]
  limitations: string[]
}

export interface AccountingPackageDetailDto {
  package: AccountingPackageDto
  snapshot: Record<string, unknown>
}

function invalidResponse(message: string): ApiError {
  return new ApiError({ code: 'INVALID_RESPONSE', message, status: 200 })
}

function isSource(value: unknown): value is AccountingSource {
  return typeof value === 'string' && (ACCOUNTING_SOURCES as readonly string[]).includes(value)
}

export function normalizeAccountingSettings(value: unknown): AccountingSettingsDto {
  const record = asRecord(value)
  if (!record) throw invalidResponse('Сервер вернул неожиданный ответ настроек обмена с 1С.')
  const revision = asInt(record['revision'])
  if (revision === null) throw invalidResponse('В настройках обмена нет revision.')
  const bank = record['bankSource']
  const cash = record['cashSource']
  return {
    configuration: asString(record['configuration']) ?? '',
    targetName: asString(record['targetName']) ?? '',
    startDate: asString(record['startDate']) ?? '',
    bankSource: isSource(bank) ? bank : 'unselected',
    cashSource: isSource(cash) ? cash : 'unselected',
    revision,
    sourceInstanceId: asString(record['sourceInstanceId']) ?? '',
    status: 'not_connected',
  }
}

export function normalizeAccountingPackage(value: unknown): AccountingPackageDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  if (!record || !id) return null
  return {
    id,
    createdAt: asString(record['createdAt']) ?? '',
    from: asString(record['from']) ?? '',
    to: asString(record['to']) ?? '',
    eventCount: asInt(record['eventCount']) ?? 0,
    contentHash: asString(record['contentHash']) ?? '',
    state: 'prepared',
    warnings: asArray(record['warnings']).filter((item): item is string => typeof item === 'string'),
  }
}

function readPackage(payload: unknown): AccountingPackageDto {
  const packageDto = normalizeAccountingPackage(readNested(payload, 'package'))
  if (!packageDto) throw invalidResponse('Сервер вернул неожиданный ответ по пакету обмена.')
  return packageDto
}

/** GET /accounting/exchange — контекст: настройки, история ≤100, ограничения. */
export async function getAccountingContext(): Promise<AccountingContextDto> {
  const payload = await apiFetch<unknown>('/accounting/exchange')
  const record = asRecord(payload)
  if (!record) throw invalidResponse('Сервер вернул неожиданный ответ контекста 1С.')
  const settings = normalizeAccountingSettings(record['settings'])
  const packages = asArray(record['packages'])
    .map(normalizeAccountingPackage)
    .filter((item): item is AccountingPackageDto => item !== null)
  return {
    settings,
    packages,
    limitations: asArray(record['limitations']).filter((item): item is string => typeof item === 'string'),
  }
}

/** GET /accounting/exchange/settings */
export async function getAccountingSettings(): Promise<AccountingSettingsDto> {
  const payload = await apiFetch<unknown>('/accounting/exchange/settings')
  return normalizeAccountingSettings(readNested(payload, 'settings'))
}

/** PUT /accounting/exchange/settings — optimistic revision (409 VERSION_CONFLICT). */
export async function saveAccountingSettings(input: { revision: number; draft: AccountingDraftDto }): Promise<AccountingSettingsDto> {
  const payload = await apiFetch<unknown>('/accounting/exchange/settings', {
    method: 'PUT',
    json: { revision: input.revision, draft: input.draft },
  })
  return normalizeAccountingSettings(readNested(payload, 'settings'))
}

/** POST /accounting/exchange/packages — requestId идемпотентен для периода+revision. */
export async function createAccountingPackage(input: {
  requestId: string
  revision: number
  from: string
  to: string
}): Promise<AccountingPackageDto> {
  return readPackage(
    await apiFetch<unknown>('/accounting/exchange/packages', {
      method: 'POST',
      json: input,
    }),
  )
}

/** GET /accounting/exchange/packages/:id */
export async function getAccountingPackage(packageId: string): Promise<AccountingPackageDetailDto> {
  const payload = await apiFetch<unknown>(`/accounting/exchange/packages/${encodeURIComponent(packageId)}`)
  const record = asRecord(payload)
  if (!record) throw invalidResponse('Сервер вернул неожиданный ответ пакета.')
  const packageDto = normalizeAccountingPackage(record['package'])
  if (!packageDto) throw invalidResponse('В ответе нет пакета.')
  return { package: packageDto, snapshot: asRecord(record['snapshot']) ?? {} }
}

/** GET /accounting/exchange/packages/:id/download — blob + Content-Disposition. */
export async function downloadAccountingPackage(packageId: string): Promise<DownloadedFile> {
  return apiDownloadFile(`/accounting/exchange/packages/${encodeURIComponent(packageId)}/download`)
}

/** Сохранение blob в браузере (filename по умолчанию — autopartsdemo-accounting-<id>.json). */
export async function saveAccountingPackageFile(packageId: string): Promise<string | null> {
  const file = await downloadAccountingPackage(packageId)
  const filename = file.filename ?? `autopartsdemo-accounting-${packageId}.json`
  const url = URL.createObjectURL(file.blob)
  try {
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    document.body.appendChild(link)
    link.click()
    link.remove()
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
  }
  return filename
}

// ── ошибки ─────────────────────────────────────────────────────────────────

const ACCOUNTING_ERROR_HINTS: Record<string, string> = {
  VALIDATION_ERROR: 'Проверьте настройки/период: сервер отклонил данные обмена.',
  VERSION_CONFLICT: 'Настройки обмена изменились (revision): обновите данные и повторите.',
  ACCOUNTING_PACKAGE_INTEGRITY: 'Контрольная сумма пакета не совпала: скачивание остановлено сервером.',
  FORBIDDEN: 'Обмен с 1С доступен только владельцу (settings:manage).',
  NOT_FOUND: 'Пакет обмена не найден.',
  CONFLICT: 'Конфликт: requestId уже использован с другим периодом или revision.',
}

export function describeAccountingError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code && ACCOUNTING_ERROR_HINTS[error.code]) return ACCOUNTING_ERROR_HINTS[error.code] ?? error.message
    if (error.status === 403) return ACCOUNTING_ERROR_HINTS['FORBIDDEN'] ?? describeApiError(error)
    if (error.status === 409) return ACCOUNTING_ERROR_HINTS['VERSION_CONFLICT'] ?? describeApiError(error)
    return error.message
  }
  if (error instanceof ApiUnavailableError) {
    return 'Нет связи с сервером: действие с обменом 1С не выполнено. Проверьте API и повторите.'
  }
  return describeApiError(error)
}
