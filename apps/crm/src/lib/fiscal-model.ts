/**
 * Модель КОМТЕТ: подписи СНО/НДС/ответственности, валидация формы настроек,
 * предпросмотр чека, статусы проверки доступа. Никакого «подключено» без
 * подтверждённого `ready` от `POST /settings/fiscal/check`.
 */

import {
  FISCAL_RESPONSIBILITIES,
  KOMTET_PURPOSES,
  KOMTET_RECEIPT_PAYMENT_METHODS,
  KOMTET_SNO_VALUES,
  KOMTET_VAT_RATES,
  type FiscalCheckResultDto,
  type FiscalReceiptStatus,
  type FiscalResponsibility,
  type FiscalSettingsDto,
  type FiscalSettingsSaveInput,
  type KomtetPurpose,
  type KomtetReceiptPaymentMethod,
  type KomtetSno,
  type KomtetVat,
} from './fiscal-api'
import { can, type Role } from './rbac'

export type BadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info' | 'outline'
/** Тона статусов проверки КОМТЕТ — подмножество, поддерживаемое Badge. */
export type FiscalCheckTone = 'success' | 'warning' | 'danger' | 'neutral'

// ── подписи ────────────────────────────────────────────────────────────────

export const KOMTET_SNO_LABELS: Record<KomtetSno, string> = {
  0: 'ОСН',
  1: 'УСН (доходы)',
  2: 'УСН (доходы − расходы)',
  4: 'ЕСХН',
  5: 'Патент',
}

export const KOMTET_VAT_LABELS: Record<KomtetVat, string> = {
  no: 'Без НДС',
  '0': 'НДС 0%',
  '5': 'НДС 5%',
  '7': 'НДС 7%',
  '10': 'НДС 10%',
  '20': 'НДС 20%',
  '22': 'НДС 22%',
  '105': 'НДС 5/105',
  '107': 'НДС 7/107',
  '110': 'НДС 10/110',
  '120': 'НДС 20/120',
  '122': 'НДС 22/122',
}

export const FISCAL_RESPONSIBILITY_LABELS: Record<FiscalResponsibility, string> = {
  unset: 'Не задано',
  crm: 'Считает CRM',
  external: 'Внешний контур',
}

export const KOMTET_PURPOSE_LABELS: Record<KomtetPurpose, string> = {
  payment: 'Оплата (зачёт)',
  settlement: 'Расчёт',
}

export const KOMTET_RECEIPT_METHOD_LABELS: Record<KomtetReceiptPaymentMethod, string> = {
  full_payment: 'Полный расчёт',
  pre_payment_full: 'Аванс 100%',
  pre_payment_part: 'Часть аванса',
}

export const FISCAL_CHECK_META: Record<
  FiscalCheckResultDto['status'],
  { label: string; tone: FiscalCheckTone; description: string }
> = {
  ready: {
    label: 'доступ есть',
    tone: 'success',
    description: 'Очередь КОМТЕТ ответила на read-only проверку. Чек не отправлялся.',
  },
  blocked_external: {
    label: 'проверка не выполнялась',
    tone: 'warning',
    description: 'Настройки/секрет не готовы — чеки не отправляются, фиктивного успеха нет.',
  },
  error: {
    label: 'ошибка проверки',
    tone: 'danger',
    description: 'КОМТЕТ вернул ошибку. Проверьте ключи, queueId и доступность API.',
  },
}

export function checkStatusMeta(status: FiscalCheckResultDto['status']): {
  label: string
  tone: FiscalCheckTone
  description: string
} {
  return FISCAL_CHECK_META[status]
}

// ── форма настроек ─────────────────────────────────────────────────────────

export interface FiscalSettingsForm {
  enabled: boolean
  paymentAddress: string
  companyInn: string
  sno: string
  defaultVat: string
  fiscalResponsibility: FiscalResponsibility
}

export const EMPTY_FISCAL_FORM: FiscalSettingsForm = {
  enabled: false,
  paymentAddress: '',
  companyInn: '',
  sno: '',
  defaultVat: '',
  fiscalResponsibility: 'unset',
}

export function settingsToForm(settings: FiscalSettingsDto): FiscalSettingsForm {
  return {
    enabled: settings.enabled,
    paymentAddress: settings.paymentAddress ?? '',
    companyInn: settings.companyInn ?? '',
    sno: settings.sno === null ? '' : String(settings.sno),
    defaultVat: settings.defaultVat ?? '',
    fiscalResponsibility: settings.fiscalResponsibility,
  }
}

export interface FiscalSettingsValidation {
  ok: boolean
  errors: Partial<Record<keyof FiscalSettingsForm, string>>
  values: {
    enabled: boolean
    paymentAddress: string | null
    companyInn: string | null
    sno: KomtetSno | null
    defaultVat: KomtetVat | null
    fiscalResponsibility: FiscalResponsibility
  }
}

const INN_PATTERN = /^(?:\d{10}|\d{12})$/u

/** Валидация формы: ИНН 10/12 цифр (если задан), СНО/НДС из допустимых тегов КОМТЕТ. */
export function validateFiscalSettingsForm(form: FiscalSettingsForm): FiscalSettingsValidation {
  const errors: Partial<Record<keyof FiscalSettingsForm, string>> = {}
  const paymentAddress = form.paymentAddress.trim()
  const companyInn = form.companyInn.trim()

  if (paymentAddress.length > 500) {
    errors.paymentAddress = 'Адрес расчётов — не длиннее 500 символов'
  }
  if (companyInn.length > 0 && !INN_PATTERN.test(companyInn)) {
    errors.companyInn = 'ИНН — 10 или 12 цифр'
  }

  let sno: KomtetSno | null = null
  if (form.sno.length > 0) {
    const parsed = Number(form.sno)
    if ((KOMTET_SNO_VALUES as readonly number[]).includes(parsed)) {
      sno = parsed as KomtetSno
    } else {
      errors.sno = 'СНО: только 0, 1, 2, 4 или 5'
    }
  }

  let defaultVat: KomtetVat | null = null
  if (form.defaultVat.length > 0) {
    if ((KOMTET_VAT_RATES as readonly string[]).includes(form.defaultVat)) {
      defaultVat = form.defaultVat as KomtetVat
    } else {
      errors.defaultVat = 'НДС — тег КОМТЕТ'
    }
  }

  if (!(FISCAL_RESPONSIBILITIES as readonly string[]).includes(form.fiscalResponsibility)) {
    errors.fiscalResponsibility = 'Ответственность: unset, crm или external'
  }

  const ok = Object.keys(errors).length === 0
  return {
    ok,
    errors,
    values: {
      enabled: form.enabled,
      paymentAddress: paymentAddress.length > 0 ? paymentAddress : null,
      companyInn: companyInn.length > 0 ? companyInn : null,
      sno,
      defaultVat,
      fiscalResponsibility: form.fiscalResponsibility,
    },
  }
}

/** Тело PUT: все редактируемые поля + expectedVersion (optimistic lock). */
export function buildFiscalSettingsPayload(
  form: FiscalSettingsForm,
  expectedVersion: number,
): FiscalSettingsSaveInput {
  const validation = validateFiscalSettingsForm(form)
  return { expectedVersion, ...validation.values }
}

// ── предпросмотр чека ──────────────────────────────────────────────────────

export interface FiscalPreviewForm {
  purpose: KomtetPurpose
  paymentMethod: KomtetReceiptPaymentMethod
  vat: string
  print: boolean
  recipientEmail: string
  recipientPhone: string
}

export const DEFAULT_PREVIEW_FORM: FiscalPreviewForm = {
  purpose: 'payment',
  paymentMethod: 'full_payment',
  vat: '',
  print: false,
  recipientEmail: '',
  recipientPhone: '',
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/u
const PHONE_PATTERN = /^\+?\d{7,15}$/u

export interface FiscalPreviewValidation {
  ok: boolean
  errors: Partial<Record<keyof FiscalPreviewForm, string>>
  recipient?: { email: string | null; phone: string | null }
  vat?: KomtetVat
}

/**
 * Валидация диалога предпросмотра. Авансовые способы расчёта требуют
 * распределения по позициям — в этой волне UI их не предлагает.
 */
export function validateFiscalPreviewForm(form: FiscalPreviewForm): FiscalPreviewValidation {
  const errors: Partial<Record<keyof FiscalPreviewForm, string>> = {}
  if (!(KOMTET_PURPOSES as readonly string[]).includes(form.purpose)) {
    errors.purpose = 'Назначение: payment или settlement'
  }
  if (!(KOMTET_RECEIPT_PAYMENT_METHODS as readonly string[]).includes(form.paymentMethod)) {
    errors.paymentMethod = 'Способ расчёта не поддерживается'
  } else if (form.paymentMethod !== 'full_payment') {
    errors.paymentMethod = 'Авансовые расчёты требуют распределения по позициям — появятся в 10B2b'
  }

  const email = form.recipientEmail.trim().toLowerCase()
  if (email.length > 0 && !EMAIL_PATTERN.test(email)) {
    errors.recipientEmail = 'Похоже, это не email'
  }
  const phoneRaw = form.recipientPhone.trim()
  let phone: string | null = null
  if (phoneRaw.length > 0) {
    const digits = phoneRaw.replace(/\D/gu, '')
    const normalized = `${phoneRaw.startsWith('+') ? '+' : ''}${digits}`
    if (!PHONE_PATTERN.test(normalized)) {
      errors.recipientPhone = 'Телефон — от 7 до 15 цифр'
    } else {
      phone = normalized
    }
  }

  let vat: KomtetVat | undefined
  if (form.vat.length > 0) {
    if ((KOMTET_VAT_RATES as readonly string[]).includes(form.vat)) {
      vat = form.vat as KomtetVat
    } else {
      errors.vat = 'НДС — тег КОМТЕТ'
    }
  }

  const ok = Object.keys(errors).length === 0
  return {
    ok,
    errors,
    ...(ok
      ? {
          recipient: { email: email.length > 0 ? email : null, phone },
          ...(vat ? { vat } : {}),
        }
      : {}),
  }
}

// ── фискальные чеки: статусы и действия ────────────────────────────────────

export const FISCAL_RECEIPT_STATUS_META: Record<
  FiscalReceiptStatus,
  { label: string; tone: FiscalCheckTone; description: string }
> = {
  pending: {
    label: 'ожидает отправки',
    tone: 'neutral',
    description: 'Чек создан по подтверждённому предпросмотру, но ещё не отправлен в КОМТЕТ.',
  },
  queued: {
    label: 'в очереди',
    tone: 'warning',
    description: 'КОМТЕТ принял задачу. Фискальный признак появится после сверки (succeeded).',
  },
  succeeded: {
    label: 'фискализирован',
    tone: 'success',
    description: 'Получены номер фискального документа и данные КОМТЕТ. Чек не подтверждает оплату.',
  },
  failed: {
    label: 'ошибка',
    tone: 'danger',
    description: 'КОМТЕТ вернул ошибку. Чек не фискализирован; проверьте errorMessage.',
  },
  unknown: {
    label: 'результат неизвестен',
    tone: 'warning',
    description: 'Исход отправки неизвестен: автоматический повтор запрещён — сверьте по исходному чеку.',
  },
  blocked_external: {
    label: 'нет доступа',
    tone: 'warning',
    description: 'Внешний контур недоступен/не настроен: чек не отправлен, фискализации нет.',
  },
}

export function receiptStatusMeta(status: FiscalReceiptStatus): {
  label: string
  tone: FiscalCheckTone
  description: string
} {
  return FISCAL_RECEIPT_STATUS_META[status]
}

/** Отправка разрешена только для pending: unknown/queued/succeeded не повторяем. */
export function canSendReceipt(receipt: Pick<FiscalReceipt, 'status'>): boolean {
  return receipt.status === 'pending'
}

/** Сверка — только queued/unknown и только если КОМТЕТ уже выдал taskId. */
export function canSyncReceipt(receipt: Pick<FiscalReceipt, 'status' | 'taskId'>): boolean {
  return (receipt.status === 'queued' || receipt.status === 'unknown') && receipt.taskId !== null
}

/** unknown нельзя повторять: UI показывает причину и предлагает сверку. */
export function isReceiptUnknownNoRetry(status: FiscalReceiptStatus): boolean {
  return status === 'unknown'
}

export function receiptsTotalPages(total: number, limit: number): number {
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(limit) || limit <= 0) {
    return 0
  }
  return Math.ceil(total / limit)
}

export function formatReceiptStatusDescription(status: FiscalReceiptStatus): string {
  return FISCAL_RECEIPT_STATUS_META[status].description
}

export interface FiscalReceipt {
  status: FiscalReceiptStatus
  taskId: string | null
}

/** Права: настройки — владелец; предпросмотр/создание/отправка — orders:payment. */
export function canManageFiscalSettings(role: Role): boolean {
  return can(role, 'settings:manage')
}

export function canPreviewFiscalReceipt(role: Role): boolean {
  return can(role, 'orders:payment')
}

export function canCreateFiscalReceipt(role: Role): boolean {
  return can(role, 'orders:payment')
}

/** Журнал чеков доступен по finance:read (бухгалтер видит, но не отправляет). */
export function canReadFiscalReceipts(role: Role): boolean {
  return can(role, 'finance:read')
}

/** Сумма строк чека в копейках для отображения итога (из предпросмотра). */
export function sumPreviewLines(lines: readonly { totalKopecks: number }[]): number {
  return lines.reduce((sum, line) => sum + line.totalKopecks, 0)
}
