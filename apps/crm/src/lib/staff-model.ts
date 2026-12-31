/**
 * Модель сотрудников: статусы, приглашения, ссылки, валидация публичных форм
 * принятия приглашения и сброса пароля (контракт среза 5 §3.3, §3.4, §4.2–4.3).
 *
 * Ссылки строятся из origin приложения: `/invite/<token>` и `/reset/<token>`.
 * Токен показывается один раз; повторно сервер его не выдаёт.
 */

import type { Role } from './rbac'
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from './settings-model'

export const STAFF_STATUSES = ['active', 'invited', 'deactivated'] as const
export type StaffStatus = (typeof STAFF_STATUSES)[number]

export const STAFF_STATUS_META: Record<StaffStatus, { label: string; tone: 'success' | 'warning' | 'neutral' }> = {
  active: { label: 'активен', tone: 'success' },
  invited: { label: 'приглашён', tone: 'warning' },
  deactivated: { label: 'деактивирован', tone: 'neutral' },
}

export function isStaffStatus(value: unknown): value is StaffStatus {
  return typeof value === 'string' && (STAFF_STATUSES as readonly string[]).includes(value)
}

export interface StaffMemberDto {
  id: string
  email: string
  name: string
  role: Role
  status: StaffStatus
  createdAt: string | null
  inviteExpiresAt: string | null
}

/** Роли, которые можно назначить при приглашении/смене роли. */
export const ASSIGNABLE_ROLES: readonly Role[] = ['manager', 'accountant', 'owner']

export function isAssignableRole(value: unknown): value is Role {
  return typeof value === 'string' && (ASSIGNABLE_ROLES as readonly string[]).includes(value)
}

export function inviteLink(origin: string, token: string): string {
  return `${origin.replace(/\/$/, '')}/invite/${encodeURIComponent(token)}`
}

export function resetLink(origin: string, token: string): string {
  return `${origin.replace(/\/$/, '')}/reset/${encodeURIComponent(token)}`
}

export interface InviteForm {
  email: string
  role: Role
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

export interface InviteFormValidation {
  ok: boolean
  errors: Partial<Record<'email' | 'role', string>>
  values: { email: string; role: Role }
}

export function validateInviteForm(form: InviteForm): InviteFormValidation {
  const errors: Partial<Record<'email' | 'role', string>> = {}
  const email = form.email.trim().toLowerCase()
  if (email.length === 0) {
    errors.email = 'Укажите email сотрудника'
  } else if (!EMAIL_PATTERN.test(email) || email.length > 254) {
    errors.email = 'Похоже, это не email'
  }
  if (!isAssignableRole(form.role)) {
    errors.role = 'Выберите роль'
  }
  return { ok: Object.keys(errors).length === 0, errors, values: { email, role: form.role } }
}

// ── публичные формы: приглашение и сброс ───────────────────────────────────

export interface InviteAcceptForm {
  name: string
  password: string
  confirmPassword: string
}

export interface InviteAcceptValidation {
  ok: boolean
  errors: Partial<Record<keyof InviteAcceptForm, string>>
  values: { name: string; password: string }
}

/** Имя 1..200, пароль по серверной схеме, повтор совпадает. */
export function validateInviteAcceptForm(form: InviteAcceptForm): InviteAcceptValidation {
  const errors: Partial<Record<keyof InviteAcceptForm, string>> = {}
  const name = form.name.trim()
  const values = { name, password: form.password }

  if (name.length === 0) {
    errors.name = 'Укажите имя'
  } else if (name.length > 200) {
    errors.name = 'Имя — не длиннее 200 символов'
  }
  if (form.password.length < PASSWORD_MIN_LENGTH) {
    errors.password = `Пароль должен быть не короче ${PASSWORD_MIN_LENGTH} символов`
  } else if (form.password.length > PASSWORD_MAX_LENGTH) {
    errors.password = `Пароль — не длиннее ${PASSWORD_MAX_LENGTH} символов`
  }
  if (form.confirmPassword !== form.password) {
    errors.confirmPassword = 'Пароли не совпадают'
  }

  return { ok: Object.keys(errors).length === 0, errors, values }
}

export interface ResetPasswordForm {
  newPassword: string
  confirmPassword: string
}

export interface ResetPasswordValidation {
  ok: boolean
  errors: Partial<Record<keyof ResetPasswordForm, string>>
  values: { newPassword: string }
}

export function validateResetPasswordForm(form: ResetPasswordForm): ResetPasswordValidation {
  const errors: Partial<Record<keyof ResetPasswordForm, string>> = {}
  if (form.newPassword.length < PASSWORD_MIN_LENGTH) {
    errors.newPassword = `Пароль должен быть не короче ${PASSWORD_MIN_LENGTH} символов`
  } else if (form.newPassword.length > PASSWORD_MAX_LENGTH) {
    errors.newPassword = `Пароль — не длиннее ${PASSWORD_MAX_LENGTH} символов`
  }
  if (form.confirmPassword !== form.newPassword) {
    errors.confirmPassword = 'Пароли не совпадают'
  }
  return { ok: Object.keys(errors).length === 0, errors, values: { newPassword: form.newPassword } }
}

/** «Приглашение истекает 13.11.2026, 14:05»; без даты — null (сервер не прислал). */
export function inviteExpiryLabel(value: string | null | undefined): string | null {
  if (!value) {
    return null
  }
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return null
  }
  try {
    const formatted = new Intl.DateTimeFormat('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date)
    return `Приглашение действует до ${formatted}`
  } catch {
    return null
  }
}

/** Истекло ли приглашение (для честной метки в списке). */
export function isInviteExpired(value: string | null | undefined, now: number = Date.now()): boolean {
  if (!value) {
    return false
  }
  const date = new Date(value)
  return !Number.isNaN(date.getTime()) && date.getTime() <= now
}

/** task-136: результат email-доставки для notice/фолбэка. */
export interface DeliveryOutcome {
  sent: boolean
  notice: string
  fallbackReason: string | null
}

export function deliveryOutcome(status: 'sent' | 'failed' | 'not_configured' | null | undefined, email: string, error?: string): DeliveryOutcome {
  if (status === 'sent') {
    return { sent: true, notice: `Письмо отправлено на ${email}.`, fallbackReason: null }
  }
  if (status === 'not_configured') {
    return {
      sent: false,
      notice: 'Почта не настроена: приглашение создано, но письмо не отправлено.',
      fallbackReason: 'Почта не настроена — передайте ссылку сотруднику вручную или попросите владельца заполнить Настройки → Интеграции → Почта.',
    }
  }
  if (status === 'failed') {
    return {
      sent: false,
      notice: 'Письмо не отправлено: ссылку нужно передать вручную.',
      fallbackReason: `Почта не отправила письмо: ${error || 'неизвестная ошибка SMTP'}. Передайте ссылку сотруднику вручную.`,
    }
  }
  return {
    sent: false,
    notice: 'Приглашение создано, но автоматическая отправка недоступна.',
    fallbackReason: 'Сервер не сообщил о доставке письма — передайте ссылку сотруднику вручную.',
  }
}
