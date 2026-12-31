/**
 * Модель обмена с 1С (10H1): настройки, период (Etc/GMT-6), пакеты и honest-ограничения.
 * 1С не подключена: adapter=null, taxRegisterStatus=not_confirmed, importedIntoOneC=false.
 */

import {
  ACCOUNTING_SOURCES,
  ACCOUNTING_TIME_ZONE,
  type AccountingContextDto,
  type AccountingDraftDto,
  type AccountingPackageDto,
  type AccountingSource,
  type AccountingSettingsDto,
} from './accounting-api'
import { can, type Role } from './rbac'

export type BadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info' | 'outline'

export const ACCOUNTING_SOURCE_LABELS: Record<AccountingSource, string> = {
  unselected: 'Не выбрано',
  crm: 'CRM',
  one_c: '1С',
}

export const ACCOUNTING_STATUS_LABEL = '1С не подключена'
export const ACCOUNTING_STATUS_NOTE =
  'Реального обмена с 1С нет: compatibleOneCAdapter=null, importedIntoOneC=false. Пакет — внутренний JSON AutoPartsDemo для подготовки, не EnterpriseData и не «загружено в 1С».'

/** Типовые конфигурации — подсказки; поле остаётся свободным вводом. */
export const ACCOUNTING_CONFIGURATION_HINTS = [
  'Бухгалтерия предприятия 3.0',
  'Управление торговлей 11',
  'Розница 2.3',
  'Комплексная автоматизация 2',
  'ERP 2',
] as const

export const ACCOUNTING_LIMITATION_FALLBACKS = [
  'Налоговые регистры, НДС и КУДиР не подтверждены: taxRegisterStatus=not_confirmed. Требуется проверка бухгалтером.',
  'Закупочные факты (комиссии, профили, распределения) не включены — 10J ещё не перенесён.',
  'Оригиналы файлов первички не входят в пакет: только метаданные и documentaryStatus.',
  'Банковская выписка, зарплата, основные средства и операции вне CRM в пакет не входят.',
] as const

export interface AccountingForm {
  configuration: string
  targetName: string
  startDate: string
  bankSource: AccountingSource
  cashSource: AccountingSource
}

export function emptyAccountingForm(): AccountingForm {
  return {
    configuration: '',
    targetName: '',
    startDate: '',
    bankSource: 'unselected',
    cashSource: 'unselected',
  }
}

export function settingsToForm(settings: AccountingSettingsDto): AccountingForm {
  return {
    configuration: settings.configuration,
    targetName: settings.targetName,
    startDate: settings.startDate,
    bankSource: settings.bankSource,
    cashSource: settings.cashSource,
  }
}

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

export interface AccountingValidation {
  ok: boolean
  errors: Partial<Record<keyof AccountingForm, string>>
  draft?: AccountingDraftDto
}

/** Валидация настроек: configuration/targetName обязательны, startDate пустая или валидная. */
export function validateAccountingForm(form: AccountingForm): AccountingValidation {
  const errors: Partial<Record<keyof AccountingForm, string>> = {}
  const configuration = form.configuration.trim()
  const targetName = form.targetName.trim()
  if (configuration.length === 0) errors.configuration = 'Укажите конфигурацию 1С'
  else if (configuration.length > 200) errors.configuration = 'Конфигурация — не длиннее 200 символов'
  if (targetName.length === 0) errors.targetName = 'Укажите имя базы/цели'
  else if (targetName.length > 200) errors.targetName = 'Имя цели — не длиннее 200 символов'
  if (form.startDate.length > 0 && !isCalendarDate(form.startDate)) {
    errors.startDate = 'Дата начала: существующая дата ГГГГ-ММ-ДД или пусто'
  }
  const ok = Object.keys(errors).length === 0
  return {
    ok,
    errors,
    ...(ok
      ? {
          draft: {
            configuration,
            targetName,
            startDate: form.startDate,
            bankSource: form.bankSource,
            cashSource: form.cashSource,
          },
        }
      : {}),
  }
}

export function sourceLabel(source: AccountingSource): string {
  return ACCOUNTING_SOURCE_LABELS[source]
}

// ── период DemoCity ────────────────────────────────────────────────────────────

function datePartsInDemoCity(date: Date): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: ACCOUNTING_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const get = (type: string): number => Number(parts.find((part) => part.type === type)?.value ?? '0')
  return { year: get('year'), month: get('month'), day: get('day') }
}

/** Текущая дата Etc/GMT-6 в ГГГГ-ММ-ДД. */
export function todayInDemoCity(now: Date = new Date()): string {
  const { year, month, day } = datePartsInDemoCity(now)
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/** Период по умолчанию: с 1-го числа текущего месяца DemoCity по сегодня (включительно). */
export function defaultPeriodDemoCity(now: Date = new Date()): { from: string; to: string } {
  const { year, month } = datePartsInDemoCity(now)
  return { from: `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`, to: todayInDemoCity(now) }
}

export interface PeriodValidation {
  ok: boolean
  errors: { from?: string; to?: string }
}

/** Период включительно; to ≥ from; from не раньше startDate настроек. */
export function validateAccountingPeriod(period: { from: string; to: string }, startDate: string): PeriodValidation {
  const errors: { from?: string; to?: string } = {}
  if (!isCalendarDate(period.from)) errors.from = 'Начало периода: дата ГГГГ-ММ-ДД'
  if (!isCalendarDate(period.to)) errors.to = 'Конец периода: дата ГГГГ-ММ-ДД'
  if (!errors.from && !errors.to && period.to < period.from) errors.to = 'Конец периода не раньше начала'
  if (!errors.from && startDate.length > 0 && isCalendarDate(startDate) && period.from < startDate) {
    errors.from = `Начало периода раньше настроенной даты начала обмена (${startDate})`
  }
  return { ok: Object.keys(errors).length === 0, errors }
}

// ── пакеты/статусы ─────────────────────────────────────────────────────────

export function packageStateMeta(state: AccountingPackageDto['state']): { label: string; tone: BadgeTone; description: string } {
  switch (state) {
    case 'prepared':
      return {
        label: 'подготовлен',
        tone: 'success',
        description: 'Иммутабельный пакет фактов подготовлен. Это не «выгружено в 1С»: импорт не выполнялся.',
      }
  }
}

export function shortHash(hash: string, length = 16): string {
  return hash.length <= length ? hash : `${hash.slice(0, length)}…`
}

/** Пустой период — честный warning, а не ошибка. */
export function emptyPeriodWarning(packageDto: Pick<AccountingPackageDto, 'eventCount'>): string | null {
  if (packageDto.eventCount > 0) return null
  return 'За выбранный период событий нет: пакет подготовлен пустым (eventCount=0). Это не ошибка, но и не «успешная выгрузка в 1С».'
}

export function limitationsOf(context: AccountingContextDto | null): readonly string[] {
  return context && context.limitations.length > 0 ? context.limitations : ACCOUNTING_LIMITATION_FALLBACKS
}

export function canManageAccounting(role: Role): boolean {
  return can(role, 'settings:manage')
}

export function canSeeAccountingTab(role: Role): boolean {
  return role === 'owner'
}

export function accountingStatusView(settings: Pick<AccountingSettingsDto, 'status' | 'sourceInstanceId'> | null): {
  label: string
  tone: BadgeTone
  description: string
} {
  return {
    label: ACCOUNTING_STATUS_LABEL,
    tone: 'warning',
    description: settings
      ? `${ACCOUNTING_STATUS_NOTE} sourceInstanceId=${settings.sourceInstanceId}.`
      : ACCOUNTING_STATUS_NOTE,
  }
}

export interface PendingRequest {
  requestId: string
  from: string
  to: string
  revision: number
}

/**
 * Возвращает requestId для действия: повтор того же периода/revision после ошибки
 * переиспользует UUID (сервер идемпотентен), новый период — новый UUID.
 */
export function requestIdForPeriod(pending: PendingRequest | null, from: string, to: string, revision: number, newId: () => string): string {
  if (pending && pending.from === from && pending.to === to && pending.revision === revision) return pending.requestId
  return newId()
}

void ACCOUNTING_SOURCES
