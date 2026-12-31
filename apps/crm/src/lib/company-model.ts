/**
 * Модель реквизитов компании (контракт среза 5, §2.1 и §4.1).
 *
 * Здесь только чистые функции: форма ООО/ИП, проверки форматов и сборка
 * частичного PATCH с обязательным `expectedVersion`. Источник истины — сервер:
 * он независимо проверяет ИНН/КПП/ОГРН и версию записи, поэтому UI-проверка
 * не «разрешает» ничего, а только не отправляет заведомо неверный запрос.
 *
 * Черновик разрешён: пустые необязательные поля допустимы. Каждое заполненное
 * проверяется по формату, а совместимость полей с формой (ООО/ИП) — тоже.
 */

import type { CompanyDto } from './company-api'

export const LEGAL_FORMS = ['ooo', 'ip'] as const
export type LegalForm = (typeof LEGAL_FORMS)[number]

export const LEGAL_FORM_LABELS: Record<LegalForm, string> = {
  ooo: 'ООО',
  ip: 'ИП',
}

/** Часовые пояса, которые реально встречаются у магазина; любое значение из API сохраняется. */
export const TIMEZONE_OPTIONS = [
  'Etc/GMT-6',
  'Asia/Novosibirsk',
  'Asia/Krasnoyarsk',
  'Asia/Yekaterinburg',
  'Europe/Moscow',
  'Asia/Irkutsk',
  'Asia/Vladivostok',
  'UTC',
] as const

export interface CompanyForm {
  legalForm: LegalForm
  name: string
  fullName: string
  inn: string
  kpp: string
  ogrn: string
  ogrnip: string
  legalAddress: string
  actualAddress: string
  phone: string
  email: string
  website: string
  bankName: string
  bankBik: string
  bankAccount: string
  bankCorrAccount: string
  signatoryName: string
  signatoryTitle: string
  timezone: string
}

export type CompanyFieldKey = keyof CompanyForm

/** Поля формы → ключи DTO/PATCH. */
export const COMPANY_FIELD_KEYS: readonly CompanyFieldKey[] = [
  'legalForm',
  'name',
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
  'timezone',
]

/** Ключи, которые нельзя очистить (сервер не примет null). */
const REQUIRED_KEYS = new Set<CompanyFieldKey>(['legalForm', 'name', 'timezone'])

export function isLegalForm(value: unknown): value is LegalForm {
  return typeof value === 'string' && (LEGAL_FORMS as readonly string[]).includes(value)
}

export function emptyCompanyForm(): CompanyForm {
  return {
    legalForm: 'ooo',
    name: '',
    fullName: '',
    inn: '',
    kpp: '',
    ogrn: '',
    ogrnip: '',
    legalAddress: '',
    actualAddress: '',
    phone: '',
    email: '',
    website: '',
    bankName: '',
    bankBik: '',
    bankAccount: '',
    bankCorrAccount: '',
    signatoryName: '',
    signatoryTitle: '',
    timezone: 'Etc/GMT-6',
  }
}

function text(value: string | null | undefined): string {
  return typeof value === 'string' ? value : ''
}

/** DTO → значения формы. Неизвестная форма сведена к ООО без выдумывания данных. */
export function companyToForm(company: CompanyDto | null | undefined): CompanyForm {
  if (!company) {
    return emptyCompanyForm()
  }
  return {
    legalForm: company.legalForm,
    name: text(company.name),
    fullName: text(company.fullName),
    inn: text(company.inn),
    kpp: text(company.kpp),
    ogrn: text(company.ogrn),
    ogrnip: text(company.ogrnip),
    legalAddress: text(company.legalAddress),
    actualAddress: text(company.actualAddress),
    phone: text(company.phone),
    email: text(company.email),
    website: text(company.website),
    bankName: text(company.bankName),
    bankBik: text(company.bankBik),
    bankAccount: text(company.bankAccount),
    bankCorrAccount: text(company.bankCorrAccount),
    signatoryName: text(company.signatoryName),
    signatoryTitle: text(company.signatoryTitle),
    timezone: text(company.timezone) || 'Etc/GMT-6',
  }
}

export interface CompanyFormValidation {
  ok: boolean
  errors: Partial<Record<CompanyFieldKey, string>>
  /** Нормализованные значения (trim, email в нижнем регистре) — их и сохраняем. */
  values: CompanyForm
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

function digitsOnly(value: string): boolean {
  return /^\d+$/.test(value)
}

function checkDigits(
  value: string,
  length: number,
  label: string,
  errors: Partial<Record<CompanyFieldKey, string>>,
  key: CompanyFieldKey,
): void {
  if (value.length > 0 && (!digitsOnly(value) || value.length !== length)) {
    errors[key] = `${label} — ${length} цифр`
  }
}

function checkMax(
  value: string,
  max: number,
  label: string,
  errors: Partial<Record<CompanyFieldKey, string>>,
  key: CompanyFieldKey,
): void {
  if (value.length > max) {
    errors[key] = `${label}: не длиннее ${max} символов`
  }
}

/**
 * Проверка формы: формат каждого заполненного поля + совместимость с ООО/ИП.
 * Возвращает и нормализованные значения, чтобы вызывающий код не сохранял «как набрали».
 */
export function validateCompanyForm(form: CompanyForm): CompanyFormValidation {
  const errors: Partial<Record<CompanyFieldKey, string>> = {}

  const values: CompanyForm = {
    legalForm: isLegalForm(form.legalForm) ? form.legalForm : 'ooo',
    name: form.name.trim(),
    fullName: form.fullName.trim(),
    inn: form.inn.trim(),
    kpp: form.kpp.trim(),
    ogrn: form.ogrn.trim(),
    ogrnip: form.ogrnip.trim(),
    legalAddress: form.legalAddress.trim(),
    actualAddress: form.actualAddress.trim(),
    phone: form.phone.trim(),
    email: form.email.trim().toLowerCase(),
    website: form.website.trim(),
    bankName: form.bankName.trim(),
    bankBik: form.bankBik.trim(),
    bankAccount: form.bankAccount.trim(),
    bankCorrAccount: form.bankCorrAccount.trim(),
    signatoryName: form.signatoryName.trim(),
    signatoryTitle: form.signatoryTitle.trim(),
    timezone: form.timezone.trim(),
  }

  if (values.name.length === 0) {
    errors.name = 'Укажите краткое название компании'
  } else {
    checkMax(values.name, 200, 'Название', errors, 'name')
  }
  checkMax(values.fullName, 300, 'Полное наименование', errors, 'fullName')

  const isIp = values.legalForm === 'ip'
  if (isIp) {
    if (values.inn.length > 0 && (!digitsOnly(values.inn) || values.inn.length !== 12)) {
      errors.inn = 'ИНН индивидуального предпринимателя — 12 цифр'
    }
    if (values.kpp.length > 0) {
      errors.kpp = 'Для ИП КПП не заполняется — очистите поле'
    }
    if (values.ogrn.length > 0) {
      errors.ogrn = 'Для ИП ОГРН не заполняется — используйте ОГРНИП'
    }
    if (values.ogrnip.length > 0 && (!digitsOnly(values.ogrnip) || values.ogrnip.length !== 15)) {
      errors.ogrnip = 'ОГРНИП — 15 цифр'
    }
  } else {
    if (values.inn.length > 0 && (!digitsOnly(values.inn) || values.inn.length !== 10)) {
      errors.inn = 'ИНН организации — 10 цифр'
    }
    checkDigits(values.kpp, 9, 'КПП', errors, 'kpp')
    checkDigits(values.ogrn, 13, 'ОГРН', errors, 'ogrn')
    if (values.ogrnip.length > 0) {
      errors.ogrnip = 'Для ООО ОГРНИП не заполняется — используйте ОГРН'
    }
  }

  checkMax(values.legalAddress, 500, 'Юридический адрес', errors, 'legalAddress')
  checkMax(values.actualAddress, 500, 'Фактический адрес', errors, 'actualAddress')
  checkMax(values.phone, 40, 'Телефон', errors, 'phone')

  if (values.email.length > 0 && (!EMAIL_PATTERN.test(values.email) || values.email.length > 200)) {
    errors.email = 'Укажите корректный email (не длиннее 200 символов)'
  }

  if (values.website.length > 0) {
    if (values.website.length > 200) {
      errors.website = 'Сайт: не длиннее 200 символов'
    } else if (!/^https?:\/\/\S+$/i.test(values.website)) {
      errors.website = 'Сайт должен начинаться с http:// или https://'
    }
  }

  checkMax(values.bankName, 200, 'Банк', errors, 'bankName')
  checkDigits(values.bankBik, 9, 'БИК', errors, 'bankBik')
  checkDigits(values.bankAccount, 20, 'Расчётный счёт', errors, 'bankAccount')
  checkDigits(values.bankCorrAccount, 20, 'Корр. счёт', errors, 'bankCorrAccount')
  checkMax(values.signatoryName, 200, 'Подписант', errors, 'signatoryName')
  checkMax(values.signatoryTitle, 200, 'Должность подписанта', errors, 'signatoryTitle')

  if (values.timezone.length === 0) {
    errors.timezone = 'Укажите часовой пояс'
  }

  return { ok: Object.keys(errors).length === 0, errors, values }
}

export interface CompanyPatch {
  /** Только изменённые поля; пустое необязательное поле отправляется как `null`. */
  fields: Partial<Record<CompanyFieldKey, string | null>>
  expectedVersion: number
  /** Человеческие названия изменённых полей (для сообщения после сохранения). */
  changed: CompanyFieldKey[]
}

/**
 * Частичный PATCH: только изменённые поля + `expectedVersion`.
 * Пустые необязательные поля отправляются `null` (очистка), обязательные — нормализованные значения.
 */
export function buildCompanyPatch(
  company: CompanyDto,
  form: CompanyForm,
): { ok: true; patch: CompanyPatch } | { ok: false; validation: CompanyFormValidation } {
  const validation = validateCompanyForm(form)
  if (!validation.ok) {
    return { ok: false, validation }
  }

  const fields: Partial<Record<CompanyFieldKey, string | null>> = {}
  const changed: CompanyFieldKey[] = []

  for (const key of COMPANY_FIELD_KEYS) {
    const next = validation.values[key]
    const previous = companyToForm(company)[key]
    if (next === previous) {
      continue
    }
    changed.push(key)
    if (REQUIRED_KEYS.has(key)) {
      fields[key] = next
    } else {
      fields[key] = next.length > 0 ? next : null
    }
  }

  return {
    ok: true,
    patch: { fields, expectedVersion: company.version, changed },
  }
}

/** Подписи изменённых полей для уведомления после сохранения. */
export const COMPANY_FIELD_LABELS: Record<CompanyFieldKey, string> = {
  legalForm: 'Форма',
  name: 'Название',
  fullName: 'Полное наименование',
  inn: 'ИНН',
  kpp: 'КПП',
  ogrn: 'ОГРН',
  ogrnip: 'ОГРНИП',
  legalAddress: 'Юридический адрес',
  actualAddress: 'Фактический адрес',
  phone: 'Телефон',
  email: 'Email',
  website: 'Сайт',
  bankName: 'Банк',
  bankBik: 'БИК',
  bankAccount: 'Расчётный счёт',
  bankCorrAccount: 'Корр. счёт',
  signatoryName: 'Подписант',
  signatoryTitle: 'Должность подписанта',
  timezone: 'Часовой пояс',
}
