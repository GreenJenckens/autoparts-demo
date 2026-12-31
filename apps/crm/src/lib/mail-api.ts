/** SMTP-настройки CRM (task-136) и тестовое письмо. Пароль write-only. */
import { ApiError, ApiUnavailableError, apiFetch, describeApiError } from './api'
import { asBool, asInt, asRecord, asString } from './parse'

export interface MailSettingsDto {
  configured: boolean
  host: string
  port: number
  secure: boolean
  user: string
  from: string
  fromName: string
  passwordSet: boolean
  updatedAt: string | null
}

export interface SaveMailSettingsInput {
  host: string
  port: number
  secure: boolean
  user: string
  password?: string
  from: string
  fromName: string
}

export interface MailTestResultDto {
  sent: boolean
}

function invalid(message: string): ApiError {
  return new ApiError({ code: 'INVALID_RESPONSE', message, status: 200 })
}

export function normalizeMailSettings(value: unknown): MailSettingsDto {
  const record = asRecord(value)
  if (!record) throw invalid('Сервер не вернул настройки почты.')
  return {
    configured: asBool(record['configured']),
    host: asString(record['host']) ?? '',
    port: asInt(record['port']) ?? 0,
    secure: asBool(record['secure']),
    user: asString(record['user']) ?? '',
    from: asString(record['from']) ?? '',
    fromName: asString(record['fromName']) ?? '',
    passwordSet: asBool(record['passwordSet']),
    updatedAt: asString(record['updatedAt']),
  }
}

export async function getMailSettings(): Promise<MailSettingsDto> {
  return normalizeMailSettings(await apiFetch<unknown>('/settings/mail'))
}

export async function saveMailSettings(input: SaveMailSettingsInput): Promise<MailSettingsDto> {
  const payload = await apiFetch<unknown>('/settings/mail', {
    method: 'PUT',
    json: {
      host: input.host.trim(),
      port: input.port,
      secure: input.secure,
      user: input.user.trim(),
      ...(input.password !== undefined && input.password.length > 0 ? { password: input.password } : {}),
      from: input.from.trim(),
      fromName: input.fromName.trim(),
    },
  })
  return normalizeMailSettings(payload)
}

export async function sendTestMail(to?: string): Promise<MailTestResultDto> {
  const payload = await apiFetch<unknown>('/settings/mail/test', {
    method: 'POST',
    json: to ? { to: to.trim() } : {},
  })
  const record = asRecord(payload)
  if (!record || record['sent'] !== true) throw invalid('Сервер не подтвердил отправку тестового письма.')
  return { sent: true }
}

export async function deleteMailSettings(): Promise<void> {
  await apiFetch<unknown>('/settings/mail', { method: 'DELETE' })
}

export function describeMailError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 403) return 'Настройки почты доступны только владельцу (settings:manage).'
    if (error.code === 'SMTP_NOT_CONFIGURED' || error.status === 409) return 'Почта не настроена: заполните SMTP и сохраните настройки.'
    if (error.status === 502 || error.status === 504) return 'SMTP-сервер не принял письмо. Проверьте хост, порт, шифрование и пароль приложения.'
    return error.message
  }
  if (error instanceof ApiUnavailableError) return 'Нет связи с API: настройки почты не сохранены.'
  return describeApiError(error)
}
