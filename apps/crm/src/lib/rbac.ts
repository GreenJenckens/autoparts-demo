/**
 * Роли и права — зеркало контракта среза 1 (docs/contracts/foundation-contract.md).
 *
 * ИСТОЧНИК ИСТИНЫ — сервер (`packages/core/src/rbac.ts`). Здесь права нужны только
 * для того, чтобы скрыть недоступные пункты навигации и показать честное состояние
 * «нет доступа»; UI не является защитой и не заменяет серверную проверку.
 *
 * Когда backend опубликует `@autopartsdemo/core`, этот файл должен быть заменён импортом
 * `Role`, `Permission`, `can` из пакета (см. отчёт по task-2, риск «дублирование RBAC»).
 */

export type Role = 'owner' | 'manager' | 'accountant'

export type Permission =
  | 'company:read'
  | 'company:manage'
  | 'staff:read'
  | 'staff:invite'
  | 'staff:manage'
  | 'catalog:read'
  | 'catalog:price_purchase'
  | 'orders:read'
  | 'orders:write'
  | 'orders:payment'
  | 'purchases:write'
  | 'warehouse:write'
  | 'finance:read'
  | 'finance:write'
  | 'documents:read'
  | 'documents:write'
  | 'reports:read'
  | 'reports:profit'
  | 'audit:read'
  | 'settings:manage'
  | 'export:1c'

/** Все права контракта — 21 строка (срез 5 добавил `reports:profit`). */
export const PERMISSIONS: readonly Permission[] = [
  'company:read',
  'company:manage',
  'staff:read',
  'staff:invite',
  'staff:manage',
  'catalog:read',
  'catalog:price_purchase',
  'orders:read',
  'orders:write',
  'orders:payment',
  'purchases:write',
  'warehouse:write',
  'finance:read',
  'finance:write',
  'documents:read',
  'documents:write',
  'reports:read',
  'reports:profit',
  'audit:read',
  'settings:manage',
  'export:1c',
]

export const ROLES: readonly Role[] = ['owner', 'manager', 'accountant']

export const ROLE_LABELS: Record<Role, string> = {
  owner: 'Владелец',
  manager: 'Менеджер',
  accountant: 'Бухгалтер',
}

const ownerPermissions = new Set<Permission>(PERMISSIONS)

const managerPermissions = new Set<Permission>([
  'catalog:read',
  'catalog:price_purchase',
  'orders:read',
  'orders:write',
  'orders:payment',
  'purchases:write',
  'warehouse:write',
  'documents:read',
  'reports:read',
])

const accountantPermissions = new Set<Permission>([
  'finance:read',
  'finance:write',
  'documents:read',
  'documents:write',
  'reports:read',
  'orders:read',
  'export:1c',
  'company:read',
])

export const ROLE_PERMISSIONS: Record<Role, ReadonlySet<Permission>> = {
  owner: ownerPermissions,
  manager: managerPermissions,
  accountant: accountantPermissions,
}

export function isRole(value: unknown): value is Role {
  return value === 'owner' || value === 'manager' || value === 'accountant'
}

/** Проверка права в UI. Сервер обязан проверить то же самое независимо. */
export function can(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].has(permission)
}

/** Подпись роли для бейджей и меню. */
export function roleLabel(role: Role): string {
  return ROLE_LABELS[role]
}
