/**
 * Клиент сотрудников и публичных форм приглашения/сброса.
 *
 * Контракт среза 5 §3.3–3.4:
 * - `POST /staff/invites` → `{ user, inviteToken, inviteExpiresAt }` (токен один раз);
 * - `PATCH /staff/:id/role`, `POST /staff/:id/deactivate` — последний владелец защищён сервером;
 * - `POST /staff/:id/password-reset-link` → `{ resetToken, expiresAt, user }` (только хэш в БД);
 * - `POST /auth/invite/accept` и `POST /auth/password-reset` — без сессии.
 *
 * Автоматической email-доставки нет (SMTP отсутствует): UI честно говорит
 * «передайте ссылку вручную», а не «письмо отправлено».
 */

import { ApiError, ApiUnavailableError, apiFetch, describeApiError } from './api'
import { asRecord, asString, readItems, readNested } from './parse'
import { isRole, type Role } from './rbac'
import type { StaffMemberDto, StaffStatus } from './staff-model'
import { isStaffStatus } from './staff-model'

export function normalizeStaffMember(value: unknown): StaffMemberDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  const email = record ? asString(record['email']) : null
  const name = record ? asString(record['name']) : null
  const role = record?.['role']
  if (!record || !id || !email || !name || !isRole(role)) {
    return null
  }
  const status: StaffStatus = isStaffStatus(record['status']) ? record['status'] : 'deactivated'
  return {
    id,
    email,
    name,
    role,
    status,
    createdAt: asString(record['createdAt']),
    inviteExpiresAt: asString(record['inviteExpiresAt']),
  }
}

/** GET /staff — сотрудники своей компании (staff:read). */
export async function listStaff(): Promise<StaffMemberDto[]> {
  const payload = await apiFetch<unknown>('/staff')
  return readItems(payload)
    .map(normalizeStaffMember)
    .filter((member): member is StaffMemberDto => member !== null)
}

export type EmailDeliveryStatus = 'sent' | 'failed' | 'not_configured'

export interface EmailDeliveryDto {
  status: EmailDeliveryStatus
  error?: string
}

export interface InvitedStaff {
  user: StaffMemberDto
  inviteToken: string
  inviteExpiresAt: string | null
  /** task-136: null у старого API/если сервер не вернул доставку. */
  emailDelivery: EmailDeliveryDto | null
}

export function normalizeEmailDelivery(value: unknown): EmailDeliveryDto | null {
  const record = asRecord(value)
  const status = record ? asString(record['status']) : null
  if (status !== 'sent' && status !== 'failed' && status !== 'not_configured') return null
  return { status, ...(asString(record?.['error']) ? { error: asString(record?.['error']) as string } : {}) }
}

/** POST /staff/invites — приглашение; токен возвращается один раз. */
export async function inviteStaff(email: string, role: Role, sendEmail = true): Promise<InvitedStaff> {
  const payload = await apiFetch<unknown>('/staff/invites', {
    method: 'POST',
    json: { email: email.trim().toLowerCase(), role, sendEmail },
  })
  const record = asRecord(payload)
  const user = normalizeStaffMember(record?.['user'])
  const inviteToken = record ? asString(record['inviteToken']) : null
  if (!user || !inviteToken) {
    throw new ApiError({
      code: 'INVALID_RESPONSE',
      message: 'Сервер не вернул ссылку приглашения. Повторите приглашение.',
      status: 200,
    })
  }
  return { user, inviteToken, inviteExpiresAt: asString(record?.['inviteExpiresAt']), emailDelivery: normalizeEmailDelivery(record?.['emailDelivery']) }
}

/** PATCH /staff/:id/role — смена роли (последний владелец защищён сервером). */
export async function changeStaffRole(id: string, role: Role): Promise<StaffMemberDto> {
  const payload = await apiFetch<unknown>(`/staff/${encodeURIComponent(id)}/role`, {
    method: 'PATCH',
    json: { role },
  })
  const user = normalizeStaffMember(readNested(payload, 'user'))
  if (!user) {
    throw new ApiError({
      code: 'INVALID_RESPONSE',
      message: 'Сервер вернул неожиданный ответ при смене роли.',
      status: 200,
    })
  }
  return user
}

/** POST /staff/:id/deactivate — деактивация с отзывом сессий. */
export async function deactivateStaff(id: string): Promise<void> {
  await apiFetch<unknown>(`/staff/${encodeURIComponent(id)}/deactivate`, { method: 'POST' })
}

export interface IssuedResetLink {
  resetToken: string
  expiresAt: string | null
  user: StaffMemberDto
  /** task-136: доставка письма; null — старый API или письмо не запрашивалось. */
  emailDelivery: EmailDeliveryDto | null
}

/** POST /staff/:id/password-reset-link — одноразовая ссылка сброса (1 час). */
export async function createPasswordResetLink(id: string, sendEmail = true): Promise<IssuedResetLink> {
  const payload = await apiFetch<unknown>(`/staff/${encodeURIComponent(id)}/password-reset-link`, {
    method: 'POST',
    json: { sendEmail },
  })
  const record = asRecord(payload)
  const resetToken = record ? asString(record['resetToken']) : null
  const user = normalizeStaffMember(record?.['user'])
  if (!resetToken || !user) {
    throw new ApiError({
      code: 'INVALID_RESPONSE',
      message: 'Сервер не вернул ссылку сброса. Повторите действие.',
      status: 200,
    })
  }
  return { resetToken, expiresAt: asString(record?.['expiresAt']), user, emailDelivery: normalizeEmailDelivery(record?.['emailDelivery']) }
}

/** POST /auth/invite/accept — публичный: имя + пароль, одноразовый токен. */
export async function acceptInvite(token: string, name: string, password: string): Promise<void> {
  await apiFetch<unknown>('/auth/invite/accept', {
    method: 'POST',
    json: { token, name, password },
  })
}

/** POST /auth/password-reset — публичный: новый пароль по одноразовому токену. */
export async function resetPassword(token: string, newPassword: string): Promise<void> {
  await apiFetch<unknown>('/auth/password-reset', {
    method: 'POST',
    json: { token, newPassword },
  })
}

// ── ошибки ─────────────────────────────────────────────────────────────────

/** Недействительный/использованный/истёкший токен приглашения (400 INVITE_INVALID). */
export function isInviteInvalid(error: unknown): boolean {
  return error instanceof ApiError && (error.code === 'INVITE_INVALID' || error.status === 400)
}

/** Недействительный/использованный/истёкший токен сброса (400 RESET_INVALID). */
export function isResetInvalid(error: unknown): boolean {
  return error instanceof ApiError && (error.code === 'RESET_INVALID' || error.status === 400)
}

const STAFF_ERROR_HINTS: Record<string, string> = {
  INVITE_INVALID: 'Приглашение недействительно: ссылка истекла или уже использована.',
  RESET_INVALID: 'Ссылка сброса недействительна: истекла или уже использована.',
  CONFLICT: 'Сотрудник с таким email уже существует.',
  FORBIDDEN: 'Недостаточно прав: управлять сотрудниками может только владелец.',
  NOT_FOUND: 'Сотрудник не найден или относится к другой компании.',
  VALIDATION_ERROR: 'Действие отклонено: проверьте данные.',
}

/** Ошибки сотрудников и публичных форм; серверный текст сохраняется, если он человеческий. */
export function describeStaffError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code && STAFF_ERROR_HINTS[error.code]) {
      // Для VALIDATION_ERROR показываем серверное объяснение (например, «последний владелец»).
      return error.code === 'VALIDATION_ERROR' ? error.message : (STAFF_ERROR_HINTS[error.code] ?? error.message)
    }
    if (error.status === 409) {
      return STAFF_ERROR_HINTS['CONFLICT'] ?? describeApiError(error)
    }
    if (error.status === 403) {
      return STAFF_ERROR_HINTS['FORBIDDEN'] ?? describeApiError(error)
    }
    if (error.status === 404) {
      return STAFF_ERROR_HINTS['NOT_FOUND'] ?? describeApiError(error)
    }
    return error.message
  }
  if (error instanceof ApiUnavailableError) {
    return 'Нет связи с сервером: действие не выполнено. Проверьте, что API запущен, и повторите.'
  }
  return describeApiError(error)
}
