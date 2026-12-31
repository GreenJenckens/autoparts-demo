import { ApiError } from '../../lib/api'
import { sourceMailFromDto, type PriceSourceDto, type PriceSourceMailDto, type UpdatePriceSourceInput } from '../../lib/price-import-api'

export const SOURCE_MAIL_HELP =
  'Отправители и тема/файл сравниваются без учёта регистра; * — любая часть строки. Импорт запускается автоматически после получения подходящего файла и используется только для выгрузки Авито — закупочные и розничные цены в CRM он не меняет.'

export const SOURCE_MAIL_UNSUPPORTED =
  'Сервер не поддерживает настройку приёма прайсов по почте. Обновите backend CRM, чтобы включить этот блок.'

export interface SourceMailForm {
  enabled: boolean
  automaticImport: boolean
  senders: string
  subjectFilter: string
  filenameFilter: string
}

export function sourceMailToForm(source: PriceSourceDto): SourceMailForm {
  const mail = sourceMailFromDto(source)
  return {
    enabled: source.channel === 'mail',
    automaticImport: source.automaticImport ?? source.channel === 'mail',
    senders: (mail?.senders ?? []).join(', '),
    subjectFilter: mail?.subjectFilter ?? '',
    filenameFilter: mail?.filenameFilter ?? '',
  }
}

/** Отправители: запятая/перенос строки, без пустых, уникальные, wildcard * сохраняется. */
export function splitSourceSenders(value: string): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of value.split(/[,;\n\r]+/u)) {
    const item = raw.trim()
    if (item.length === 0) continue
    const key = item.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(item)
  }
  return result
}

export function validateSourceMailForm(form: SourceMailForm): {
  ok: boolean
  errors: Partial<Record<'senders' | 'subjectFilter' | 'filenameFilter', string>>
  mail?: PriceSourceMailDto
} {
  const errors: Partial<Record<'senders' | 'subjectFilter' | 'filenameFilter', string>> = {}
  const senders = splitSourceSenders(form.senders)
  if (senders.length === 0) errors.senders = 'Укажите хотя бы одного отправителя'
  if (form.subjectFilter.trim().length === 0) errors.subjectFilter = 'Укажите фильтр темы письма'
  if (form.filenameFilter.trim().length === 0) errors.filenameFilter = 'Укажите фильтр имени вложения'
  if (senders.length > 50) errors.senders = 'Не больше 50 отправителей'
  if (form.subjectFilter.trim().length > 500) errors.subjectFilter = 'Тема: не длиннее 500 символов'
  if (form.filenameFilter.trim().length > 500) errors.filenameFilter = 'Имя вложения: не длиннее 500 символов'
  if (senders.some((sender) => sender.length > 254)) errors.senders = 'Каждый отправитель — не длиннее 254 символов'
  if (Object.keys(errors).length > 0) return { ok: false, errors }
  return {
    ok: true,
    errors,
    mail: {
      senders,
      subjectFilter: form.subjectFilter.trim(),
      filenameFilter: form.filenameFilter.trim(),
    },
  }
}

export function sourceMailPayload(source: PriceSourceDto, form: SourceMailForm): UpdatePriceSourceInput {
  const flat = 'mailSenders' in source || 'mailSubjectFilter' in source || 'mailFilenameFilter' in source
  if (!form.enabled) {
    return flat
      ? {
          channel: source.kind === 'url' ? 'url' : 'manual',
          automaticImport: false,
          mailSenders: [],
          mailSubjectFilter: null,
          mailFilenameFilter: null,
        }
      : {
          channel: source.kind === 'url' ? 'url' : 'manual',
          automaticImport: false,
          mail: null,
        }
  }
  const validation = validateSourceMailForm(form)
  if (!validation.mail) return { channel: 'mail', automaticImport: form.automaticImport }
  return flat
    ? {
        channel: 'mail',
        automaticImport: form.automaticImport,
        mailSenders: validation.mail.senders,
        mailSubjectFilter: validation.mail.subjectFilter,
        mailFilenameFilter: validation.mail.filenameFilter,
      }
    : {
        channel: 'mail',
        automaticImport: form.automaticImport,
        mail: validation.mail,
      }
}

/** 404/405/501 — старый API без маршрута приёма по почте. */
export function isSourceMailUnsupported(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 404 || error.status === 405 || error.status === 501)
}
