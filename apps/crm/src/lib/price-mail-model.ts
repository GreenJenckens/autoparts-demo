/**
 * Модель почты прайсов (10F2): форма, валидация литеральных фильтров и `*`,
 * статусы check/poll, journal. Реальный IMAP честно blocked_external.
 */

import {
  MAIL_EVENT_STATUSES,
  MAIL_PROVIDERS,
  MAX_MAIL_POLL_LIMIT,
  MAX_MAIL_SENDER_FILTERS,
  type MailCheckResponseDto,
  type MailEventStatus,
  type MailPollSummaryDto,
  type MailProvider,
  type MailboxSettingsDto,
  type SaveMailboxSettingsInput,
} from './price-mail-api'
import { can, type Role } from './rbac'

export type BadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info' | 'outline'

export const MAIL_PROVIDER_LABELS: Record<MailProvider, string> = {
  mail_ru: 'Mail.ru',
  yandex: 'Яндекс',
  gmail: 'Gmail',
}

export const MAIL_EVENT_STATUS_META: Record<MailEventStatus, { label: string; tone: BadgeTone; description: string }> = {
  matched: {
    label: 'принято',
    tone: 'success',
    description: 'Письмо прошло фильтры, вложение сохранено как файл прайса. Версия автоматически не создаётся.',
  },
  ignored: {
    label: 'пропущено',
    tone: 'neutral',
    description: 'Письмо не прошло фильтры отправителя/темы/вложения или не подошло как прайс.',
  },
  error: {
    label: 'ошибка',
    tone: 'danger',
    description: 'Письмо/вложение не удалось обработать: активная версия и проценка не меняются.',
  },
  duplicate: {
    label: 'дубликат',
    tone: 'warning',
    description: 'Письмо уже обрабатывалось (UIDVALIDITY/UID): повторно не импортируется.',
  },
}

export function mailEventStatusMeta(status: MailEventStatus): { label: string; tone: BadgeTone; description: string } {
  return MAIL_EVENT_STATUS_META[status]
}

export const MAIL_CHECK_META: Record<MailCheckResponseDto['status'], { label: string; tone: BadgeTone }> = {
  connected: { label: 'подключено', tone: 'success' },
  blocked_external: { label: 'blocked_external', tone: 'warning' },
  error: { label: 'ошибка проверки', tone: 'danger' },
}

export const MAIL_POLL_META: Record<MailPollSummaryDto['status'], { label: string; tone: BadgeTone }> = {
  connected: { label: 'poll выполнен', tone: 'success' },
  blocked_external: { label: 'poll заблокирован внешне', tone: 'warning' },
  error: { label: 'ошибка poll', tone: 'danger' },
}

export interface PriceMailForm {
  provider: MailProvider
  email: string
  enabled: boolean
  senderFilters: string
  subjectFilter: string
  filenameFilter: string
  sourceId: string
  password: string
}

export function emptyPriceMailForm(): PriceMailForm {
  return {
    provider: 'mail_ru',
    email: '',
    enabled: false,
    senderFilters: '',
    subjectFilter: '',
    filenameFilter: '',
    sourceId: '',
    password: '',
  }
}

export function mailboxToForm(mailbox: MailboxSettingsDto): PriceMailForm {
  return {
    provider: mailbox.provider,
    email: mailbox.email,
    enabled: mailbox.enabled,
    senderFilters: mailbox.senderFilters.join('\n'),
    subjectFilter: mailbox.subjectFilter,
    filenameFilter: mailbox.filenameFilter,
    sourceId: mailbox.sourceId ?? '',
    password: '',
  }
}

export function splitSenderFilters(value: string): string[] {
  return value
    .split(/[\n,;]+/u)
    .map((item) => item.normalize('NFC').trim())
    .filter((item) => item.length > 0)
}

export interface PriceMailValidation {
  ok: boolean
  errors: Partial<Record<keyof PriceMailForm, string>>
  payload?: SaveMailboxSettingsInput
}

const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/u
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/u
const LITERAL_WITH_STAR = /^[\p{L}\p{N}\d\s.,;:!?@_%+\-*/'"()&№#]+$/u

export function validatePriceMailForm(form: PriceMailForm): PriceMailValidation {
  const errors: Partial<Record<keyof PriceMailForm, string>> = {}
  const email = form.email.trim().toLowerCase()
  if (!EMAIL_PATTERN.test(email) || email.length > 254) errors.email = 'Некорректный email ящика'
  const senders = splitSenderFilters(form.senderFilters)
  if (senders.length === 0) errors.senderFilters = 'Укажите хотя бы одного отправителя'
  else if (senders.length > MAX_MAIL_SENDER_FILTERS) errors.senderFilters = `Не более ${MAX_MAIL_SENDER_FILTERS} отправителей`
  else if (senders.some((sender) => sender.length > 254 || CONTROL_CHARS.test(sender))) {
    errors.senderFilters = 'Отправитель: непустая строка до 254 символов без control-символов'
  }
  const subjectFilter = form.subjectFilter.trim()
  if (subjectFilter.length === 0 || subjectFilter.length > 500 || CONTROL_CHARS.test(subjectFilter)) {
    errors.subjectFilter = 'Фильтр темы: непустая строка до 500 символов'
  }
  const filenameFilter = form.filenameFilter.trim()
  if (filenameFilter.length === 0 || filenameFilter.length > 500 || CONTROL_CHARS.test(filenameFilter)) {
    errors.filenameFilter = 'Фильтр имени вложения: непустая строка до 500 символов'
  }
  if (form.password.length > 500) errors.password = 'Пароль приложения: до 500 символов'

  const ok = Object.keys(errors).length === 0
  return {
    ok,
    errors,
    ...(ok
      ? {
          payload: {
            provider: form.provider,
            email,
            enabled: form.enabled,
            senderFilters: senders,
            subjectFilter,
            filenameFilter,
            ...(form.sourceId.trim() ? { sourceId: form.sourceId.trim() } : {}),
            // Пароль write-only: пустая строка = не менять; в DOM после сохранения не остаётся.
            ...(form.password.length > 0 ? { password: form.password } : {}),
          },
        }
      : {}),
  }
}

/** Подсказка про литеральные фильтры: `*` — единственный wildcard, regex не поддерживается. */
export const MAIL_FILTER_HELP =
  'Фильтры литеральные (регистр не важен), поддерживается только `*` как wildcard; regex не используется.'

export function isLiteralFilterValue(value: string): boolean {
  return value.length > 0 && value.length <= 500 && !CONTROL_CHARS.test(value) && LITERAL_WITH_STAR.test(value)
}

export function driverStatusView(mailbox: MailboxSettingsDto | null): {
  label: string
  tone: BadgeTone
  available: boolean
  reason: string | null
} {
  if (!mailbox) return { label: 'ящик не настроен', tone: 'neutral', available: false, reason: null }
  if (!mailbox.driver.available) {
    return {
      label: 'blocked_external',
      tone: 'warning',
      available: false,
      reason: mailbox.driver.reason ?? 'IMAP-драйвер не установлен',
    }
  }
  return { label: 'драйвер доступен', tone: 'success', available: true, reason: null }
}

export function pollSummaryText(summary: MailPollSummaryDto): string {
  return `обработано ${summary.processed} · принято ${summary.matched} · пропущено ${summary.ignored} · ошибок ${summary.errors} · дубликатов ${summary.duplicates} · .eml ${summary.emlStored}`
}

export function eventsTotalPages(total: number, limit: number): number {
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(limit) || limit <= 0) return 0
  return Math.ceil(total / limit)
}

export function clampPollLimit(value: string): number | null {
  const trimmed = value.trim()
  if (trimmed.length === 0) return null
  if (!/^\d+$/u.test(trimmed)) return null
  const parsed = Number(trimmed)
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_MAIL_POLL_LIMIT) return null
  return parsed
}

export function canManagePriceMail(role: Role): boolean {
  return can(role, 'settings:manage')
}

export function canDownloadEml(role: Role): boolean {
  return can(role, 'settings:manage')
}

/** Почта прайсов не активирует версии автоматически — обязательная подпись в UI. */
export const MAIL_NO_AUTO_APPLY_NOTE =
  'Письма не активируют версии прайсов автоматически: принятое вложение становится файлом источника, версия/активация — отдельные действия.'

void MAIL_PROVIDERS
void MAIL_EVENT_STATUSES

export { MAIL_EVENT_STATUSES, MAIL_PROVIDERS, MAX_MAIL_POLL_LIMIT }
