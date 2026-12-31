/**
 * Модель журнала аудита (контракт среза 5 §3.5, §4.4).
 *
 * Аудит append-only и доступен только владельцу (`audit:read`). UI показывает
 * время/действие/объект/автора, раскрывает `metadata` без секретов и грузит
 * следующую страницу по непрозрачному курсору («Показать ещё»).
 */

import type { Permission, Role } from './rbac'
import { can } from './rbac'

export interface AuditActorDto {
  id: string
  name: string
  email: string
}

export interface AuditItemDto {
  id: string
  createdAt: string | null
  action: string
  entity: string
  entityId: string | null
  actor: AuditActorDto | null
  metadata: Record<string, unknown> | null
}

export interface AuditFilters {
  action: string
  entity: string
  actorUserId: string
  from: string
  to: string
}

export const EMPTY_AUDIT_FILTERS: AuditFilters = {
  action: '',
  entity: '',
  actorUserId: '',
  from: '',
  to: '',
}

/** Известные события среза: подписи на русском; неизвестное событие показываем как есть. */
export const AUDIT_ACTION_OPTIONS: readonly { value: string; label: string }[] = [
  { value: 'company.updated', label: 'Реквизиты компании изменены' },
  { value: 'user.profile_updated', label: 'Профиль обновлён' },
  { value: 'auth.session_revoked', label: 'Сессия отозвана' },
  { value: 'auth.sessions_revoked_others', label: 'Завершены остальные сессии' },
  { value: 'staff.invited', label: 'Сотрудник приглашён' },
  { value: 'staff.invite_accepted', label: 'Приглашение принято' },
  { value: 'staff.role_changed', label: 'Роль сотрудника изменена' },
  { value: 'staff.deactivated', label: 'Сотрудник деактивирован' },
  { value: 'staff.password_reset_issued', label: 'Выдана ссылка сброса пароля' },
  { value: 'auth.password_reset', label: 'Пароль сброшен по ссылке' },
  { value: 'auth.password_changed', label: 'Пароль изменён' },
  { value: 'auth.login', label: 'Вход' },
  { value: 'auth.logout', label: 'Выход' },
  { value: 'api_key.created', label: 'API-ключ создан' },
  { value: 'api_key.revoked', label: 'API-ключ отозван' },
  { value: 'report.exported', label: 'Отчёт выгружен' },
  { value: 'order.created', label: 'Заказ создан' },
  { value: 'order.status_changed', label: 'Статус заказа изменён' },
  { value: 'issue.created', label: 'Выдача оформлена' },
  { value: 'return.created', label: 'Возврат оформлен' },
  { value: 'payment.succeeded', label: 'Платёж принят' },
  { value: 'payment.blocked', label: 'Платёж заблокирован (нет адаптера)' },
  { value: 'payment.cancelled', label: 'Платёж отменён' },
  { value: 'receipt.received', label: 'Приёмка выполнена' },
  { value: 'client.created', label: 'Клиент создан' },
  { value: 'client.updated', label: 'Клиент изменён' },
  { value: 'finance.entry_created', label: 'Финансовая запись создана' },
  { value: 'finance.entry_reversed', label: 'Финансовая запись сторнирована' },
  { value: 'catalog.supplier_updated', label: 'Подключение поставщика изменено' },
  { value: 'catalog.profile_created', label: 'Ценовой профиль создан' },
  { value: 'catalog.profile_updated', label: 'Ценовой профиль изменён' },
  { value: 'catalog.profile_deleted', label: 'Ценовой профиль удалён' },
  { value: 'catalog.route_created', label: 'Маршрут создан' },
  { value: 'catalog.route_updated', label: 'Маршрут изменён' },
  { value: 'catalog.route_deleted', label: 'Маршрут удалён' },
  { value: 'supplier_order.created', label: 'Закупка создана' },
  { value: 'supplier_order.sent', label: 'Закупка отправлена' },
  { value: 'supplier_order.failed', label: 'Закупка с ошибкой' },
  { value: 'supplier_order.blocked', label: 'Закупка заблокирована' },
  { value: 'supplier_return.created', label: 'Возврат поставщику создан' },
  { value: 'setup.company_created', label: 'Компания создана при первичной настройке' },
  { value: 'authz.denied', label: 'Отказ в доступе' },
]

const AUDIT_ACTION_LABELS = new Map(AUDIT_ACTION_OPTIONS.map((option) => [option.value, option.label]))

export function auditActionLabel(action: string): string {
  return AUDIT_ACTION_LABELS.get(action) ?? action
}

/** Сущности аудита и подписи. */
export const AUDIT_ENTITY_OPTIONS: readonly { value: string; label: string }[] = [
  { value: 'company', label: 'Компания' },
  { value: 'user', label: 'Сотрудник' },
  { value: 'session', label: 'Сессия' },
  { value: 'api_key', label: 'API-ключ' },
  { value: 'order', label: 'Заказ' },
  { value: 'client', label: 'Клиент' },
  { value: 'issue', label: 'Выдача' },
  { value: 'return', label: 'Возврат' },
  { value: 'receipt', label: 'Приёмка' },
  { value: 'payment', label: 'Платёж' },
  { value: 'finance_entry', label: 'Финансовая запись' },
  { value: 'report', label: 'Отчёт' },
  { value: 'supplier_connection', label: 'Подключение поставщика' },
]

const AUDIT_ENTITY_LABELS = new Map(AUDIT_ENTITY_OPTIONS.map((option) => [option.value, option.label]))

export function auditEntityLabel(entity: string): string {
  return AUDIT_ENTITY_LABELS.get(entity) ?? entity
}

/** Подписи ключей metadata: сырые английские ключи не выводим без перевода, где он известен. */
export const AUDIT_METADATA_LABELS: Record<string, string> = {
  changed: 'Изменённые поля',
  emailFrom: 'Прежний email',
  emailTo: 'Новый email',
  from: 'Было',
  to: 'Стало',
  role: 'Роль',
  email: 'Email',
  report: 'Отчёт',
  reason: 'Причина',
  name: 'Название',
  prefix: 'Префикс ключа',
  revoked: 'Отозвано сессий',
  legalForm: 'Форма',
  action: 'Действие',
  entity: 'Сущность',
  amountKopecks: 'Сумма, коп.',
  method: 'Метод',
  account: 'Счёт',
  orderId: 'Заказ',
  paymentId: 'Платёж',
  refundId: 'Возврат',
  status: 'Статус',
  provider: 'Провайдер',
  supplierId: 'Поставщик',
  fromStatus: 'Прежний статус',
  toStatus: 'Новый статус',
  qty: 'Количество',
  requestId: 'ID запроса',
  source: 'Источник',
}

export function metadataLabel(key: string): string {
  return AUDIT_METADATA_LABELS[key] ?? key
}

/** Значение metadata → строка без секретов (объекты/массивы — компактный JSON). */
export function metadataValueText(value: unknown): string {
  if (value === null || value === undefined) {
    return '—'
  }
  if (typeof value === 'string') {
    return value.length > 0 ? value : '—'
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  try {
    return JSON.stringify(value)
  } catch {
    return '—'
  }
}

export function metadataEntries(metadata: Record<string, unknown> | null): { key: string; label: string; value: string }[] {
  if (!metadata) {
    return []
  }
  return Object.entries(metadata).map(([key, value]) => ({
    key,
    label: metadataLabel(key),
    value: metadataValueText(value),
  }))
}

export function isAuditReader(role: Role): boolean {
  return can(role, 'audit:read')
}

/** Право, по которому скрывается раздел (для экрана «нет доступа»). */
export const AUDIT_PERMISSION: Permission = 'audit:read'

// ── фильтры и URL ──────────────────────────────────────────────────────────

function readSearchString(search: Record<string, unknown>, key: string): string {
  const value = search[key]
  return typeof value === 'string' ? value.trim() : ''
}

/** Search-параметры → фильтры аудита (неизвестные значения не выдумываются). */
export function parseAuditFilters(search: Record<string, unknown>): AuditFilters {
  return {
    action: readSearchString(search, 'action'),
    entity: readSearchString(search, 'entity'),
    actorUserId: readSearchString(search, 'actor'),
    from: readSearchString(search, 'from'),
    to: readSearchString(search, 'to'),
  }
}

/** Фильтры → search-параметры маршрута (пустые не попадают в URL). */
export function toAuditSearch(filters: AuditFilters): Record<string, string> {
  const search: Record<string, string> = {}
  if (filters.action) search['action'] = filters.action
  if (filters.entity) search['entity'] = filters.entity
  if (filters.actorUserId) search['actor'] = filters.actorUserId
  if (filters.from) search['from'] = filters.from
  if (filters.to) search['to'] = filters.to
  return search
}

/** Проверка периода: `from <= to`; возвращает текст ошибки или null. */
export function validateAuditPeriod(from: string, to: string): string | null {
  if (from && to && from > to) {
    return 'Дата «с» не может быть позже даты «по»'
  }
  return null
}

/** Сколько фильтров активно — для бейджа и «Сбросить фильтры». */
export function activeAuditFilterCount(filters: AuditFilters): number {
  return [filters.action, filters.entity, filters.actorUserId, filters.from, filters.to].filter(Boolean).length
}

/** Время события «06.11.2026, 14:05:09»; некорректная дата → «—». */
export function formatAuditDateTime(value: string | null | undefined): string {
  if (!value) {
    return '—'
  }
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return '—'
  }
  try {
    return new Intl.DateTimeFormat('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).format(date)
  } catch {
    return '—'
  }
}

/** Строка объекта аудита: «заказ · 12» или «—» для системных событий. */
export function auditTargetLabel(item: AuditItemDto): string {
  const entity = auditEntityLabel(item.entity)
  if (!item.entityId) {
    return entity
  }
  const short = item.entityId.length > 12 ? `${item.entityId.slice(0, 8)}…` : item.entityId
  return `${entity} · ${short}`
}
