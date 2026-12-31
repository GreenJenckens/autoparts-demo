/**
 * Модель секретов интеграций: карта полей по поставщикам, режимы ввода,
 * валидация формы и безопасные подписи.
 *
 * Значения секретов никогда не показываются после сохранения: сервер отдаёт
 * только факт `secretConfigured`. В этой волне «Проверить соединение» нет —
 * кнопка disabled с пояснением, без фиктивного запроса.
 */

import { SUPPLIER_FALLBACK_TITLES, SUPPLIER_IDS, type SupplierId } from './catalog-api'
import { can, type Role } from './rbac'

export interface IntegrationSecretField {
  key: string
  label: string
  placeholder?: string
  help?: string
  required: boolean
  /** Ключи/пароли/токены — type=password, текст в UI не подсвечивается. */
  secret: boolean
}

export interface IntegrationSecretMode {
  id: string
  label: string
  fields: IntegrationSecretField[]
}

export interface IntegrationSecretDefinition {
  /** `supplier` — один из 8 поставщиков; `fapi` — аналоги; `fiscal` — КОМТЕТ. */
  kind: 'supplier' | 'fapi' | 'fiscal'
  integrationId: string
  title: string
  modes: IntegrationSecretMode[]
}

function field(
  key: string,
  label: string,
  required: boolean,
  options: { placeholder?: string; help?: string; secret?: boolean } = {},
): IntegrationSecretField {
  return {
    key,
    label,
    required,
    secret: options.secret ?? true,
    ...(options.placeholder ? { placeholder: options.placeholder } : {}),
    ...(options.help ? { help: options.help } : {}),
  }
}

function singleMode(def: Omit<IntegrationSecretDefinition, 'modes'>, fields: IntegrationSecretField[]): IntegrationSecretDefinition {
  return { ...def, modes: [{ id: 'default', label: 'Реквизиты', fields }] }
}

const supplierDefinition = (id: SupplierId, fields: IntegrationSecretField[]): IntegrationSecretDefinition =>
  singleMode({ kind: 'supplier', integrationId: id, title: SUPPLIER_FALLBACK_TITLES[id] }, fields)

/** Карта полей 8 поставщиков + FAPI (по контракту 10D и старым настройкам CRM). */
export const INTEGRATION_SECRET_DEFINITIONS: readonly IntegrationSecretDefinition[] = [
  supplierDefinition('rossko', [
    field('key1', 'KEY1 (ключ доступа)', true, { placeholder: 'Ключ РОССКО', help: 'Первая часть пары ключей РОССКО.' }),
    field('key2', 'KEY2 (секрет)', true, { placeholder: 'Секретная часть', help: 'Вторая часть пары ключей РОССКО.' }),
    field('deliveryId', 'ID доставки', false, { secret: false, placeholder: 'Например, 12345', help: 'Необязательный параметр доставки.' }),
    field('addressId', 'ID адреса', false, { secret: false, placeholder: 'Например, 67890', help: 'Необязательный адрес самовывоза/доставки.' }),
  ]),
  supplierDefinition('voskhod', [field('apiKey', 'API-ключ', true, { placeholder: 'Ключ Восход-Авто' })]),
  {
    kind: 'supplier',
    integrationId: 'unicon',
    title: SUPPLIER_FALLBACK_TITLES.unicon,
    modes: [
      { id: 'apiKey', label: 'API-ключ', fields: [field('apiKey', 'API-ключ', true, { placeholder: 'Ключ Юником' })] },
      {
        id: 'login',
        label: 'Логин и пароль',
        fields: [
          field('login', 'Логин', true, { secret: false, placeholder: 'Логин Юником' }),
          field('password', 'Пароль', true, { placeholder: 'Пароль Юником' }),
        ],
      },
    ],
  },
  supplierDefinition('forum', [
    field('login', 'Логин', true, { secret: false, placeholder: 'Логин Форум-Авто' }),
    field('password', 'Пароль', true, { placeholder: 'Пароль Форум-Авто' }),
  ]),
  supplierDefinition('atrust', [field('token', 'Токен', true, { placeholder: 'Токен А-Траст' })]),
  supplierDefinition('tiss', [
    field('apiKey', 'API-ключ', true, { placeholder: 'Ключ TISS' }),
    field('contractId', 'ID договора', true, { secret: false, placeholder: 'Номер договора TISS' }),
    field('outletId', 'ID точки', true, { secret: false, placeholder: 'Код организации/точки TISS' }),
  ]),
  supplierDefinition('partkom', [
    field('login', 'Логин', true, { secret: false, placeholder: 'Логин ПартКом' }),
    field('password', 'Пароль', true, { placeholder: 'Пароль API ПартКом' }),
  ]),
  supplierDefinition('partkom_alt', [
    field('login', 'Логин', true, { secret: false, placeholder: 'Логин ПартКом пример B' }),
    field('password', 'Пароль', true, { placeholder: 'Пароль API ПартКом пример B' }),
  ]),
  supplierDefinition('megaros', [
    field('endpoint', 'Адрес API', true, { secret: false, placeholder: 'https://api.megaros.ru/...' }),
    field('login', 'Логин', true, { secret: false, placeholder: 'Логин Мегарос' }),
    field('password', 'Пароль', true, { placeholder: 'Пароль API ABCP' }),
  ]),
  supplierDefinition('armtek', [
    field('login', 'Логин', true, { secret: false, placeholder: 'Логин АРМТЕК' }),
    field('password', 'Пароль', true, { placeholder: 'Пароль АРМТЕК' }),
    field('vkorg', 'Сбытовая организация (VKORG)', true, { secret: false, placeholder: 'Например, 1000' }),
    field('kunnrRg', 'Код клиента (KUNNR_RG)', true, { secret: false, placeholder: 'Код клиента' }),
    field('kunnrZa', 'Код клиента (KUNNR_ZA)', false, { secret: false, placeholder: 'Необязательно' }),
    field('incoterms', 'Incoterms', false, { secret: false, placeholder: 'Необязательно' }),
    field('vbeln', 'Номер договора (VBELN)', false, { secret: false, placeholder: 'Необязательно' }),
    field('program', 'Программа', false, { secret: false, placeholder: 'Необязательно' }),
  ]),
  singleMode(
    { kind: 'fapi', integrationId: 'fapi', title: 'FAPI (аналоги)' },
    [
      field('apiKey', 'API-ключ', true, { placeholder: 'Ключ FAPI' }),
      field('licenseExpiresAt', 'Лицензия действует до', false, {
        secret: false,
        placeholder: 'ГГГГ-ММ-ДД',
        help: 'Необязательная дата окончания лицензии.',
      }),
    ],
  ),
  singleMode(
    { kind: 'fiscal', integrationId: 'komtet', title: 'КОМТЕТ Касса' },
    [
      field('shopId', 'shopId', true, { placeholder: 'Идентификатор магазина КОМТЕТ' }),
      field('secretKey', 'Секретный ключ', true, { placeholder: 'Секретный ключ КОМТЕТ' }),
      field('queueId', 'queueId (очередь)', true, { placeholder: 'Идентификатор очереди кассы' }),
    ],
  ),
]

export function integrationSecretDefinition(id: string): IntegrationSecretDefinition | null {
  return INTEGRATION_SECRET_DEFINITIONS.find((definition) => definition.integrationId === id) ?? null
}

export function supplierSecretDefinitions(): IntegrationSecretDefinition[] {
  return INTEGRATION_SECRET_DEFINITIONS.filter((definition) => definition.kind === 'supplier')
}

export function fapiSecretDefinition(): IntegrationSecretDefinition {
  const definition = integrationSecretDefinition('fapi')
  if (!definition) {
    throw new Error('Определение секрета FAPI отсутствует')
  }
  return definition
}

/** Секрет КОМТЕТ: shopId/secretKey/queueId (kind='fiscal', integration_id='komtet'). */
export function komtetSecretDefinition(): IntegrationSecretDefinition {
  const definition = integrationSecretDefinition('komtet')
  if (!definition) {
    throw new Error('Определение секрета КОМТЕТ отсутствует')
  }
  return definition
}

export function secretModeFor(definition: IntegrationSecretDefinition, modeId?: string): IntegrationSecretMode {
  return definition.modes.find((mode) => mode.id === modeId) ?? definition.modes[0]!
}

export interface SecretFormValidation {
  ok: boolean
  errors: Record<string, string>
  /** Только непустые значения; лишние/пустые поля не отправляются. */
  payload: Record<string, string>
}

const MAX_FIELD_LENGTH = 512
const MAX_PAYLOAD_BYTES = 7_000

/** Валидирует обязательные поля выбранного режима и собирает объект для PUT. */
export function validateSecretForm(
  definition: IntegrationSecretDefinition,
  modeId: string | undefined,
  values: Readonly<Record<string, string>>,
): SecretFormValidation {
  const mode = secretModeFor(definition, modeId)
  const errors: Record<string, string> = {}
  const payload: Record<string, string> = {}

  for (const spec of mode.fields) {
    const raw = values[spec.key] ?? ''
    const value = raw.trim()
    if (value.length === 0) {
      if (spec.required) {
        errors[spec.key] = `Укажите: ${spec.label}`
      }
      continue
    }
    if (value.length > MAX_FIELD_LENGTH) {
      errors[spec.key] = `${spec.label} — не длиннее ${MAX_FIELD_LENGTH} символов`
      continue
    }
    payload[spec.key] = value
  }

  const ok = Object.keys(errors).length === 0
  if (ok && Object.keys(payload).length === 0) {
    return { ok: false, errors: { [mode.fields[0]?.key ?? 'secret']: 'Заполните хотя бы одно поле' }, payload: {} }
  }
  if (ok && new TextEncoder().encode(JSON.stringify(payload)).length > MAX_PAYLOAD_BYTES) {
    return { ok: false, errors: { [mode.fields[0]?.key ?? 'secret']: 'Слишком большой объём секрета' }, payload: {} }
  }

  return { ok, errors, payload }
}

/** Секреты может записывать только роль с settings:manage (владелец). */
export function canManageIntegrationSecrets(role: Role): boolean {
  return can(role, 'settings:manage')
}

export function secretStatusLabel(configured: boolean | undefined): string {
  return configured === true ? 'секрет настроен' : 'секрет не настроен'
}

/** Режимы с переключателем (сейчас — Юником: API-ключ или логин/пароль). */
export function hasModeSwitch(definition: IntegrationSecretDefinition): boolean {
  return definition.modes.length > 1
}

export { SUPPLIER_IDS }
