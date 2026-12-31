import { ForbiddenError } from './errors.js';

/** Роли сотрудников CRM (ТЗ, раздел 3; контракт среза 1). */
export const ROLES = ['owner', 'manager', 'accountant'] as const;

export type Role = (typeof ROLES)[number];

/** 21 право (19 из контракта среза 1 + orders:payment среза 4a + reports:profit среза 5). */
export const PERMISSIONS = [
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
] as const;

export type Permission = (typeof PERMISSIONS)[number];

/**
 * Матрица прав. Источник истины — `docs/contracts/foundation-contract.md`
 * (21 право, включая `orders:payment` плана 4a и `reports:profit` плана 5 —
 * управленческий отчёт прибыли доступен только владельцу).
 */
export const ROLE_PERMISSIONS: Readonly<Record<Role, ReadonlySet<Permission>>> = Object.freeze({
  owner: new Set<Permission>(PERMISSIONS),
  manager: new Set<Permission>([
    'catalog:read',
    'catalog:price_purchase',
    'orders:read',
    'orders:write',
    'orders:payment',
    'purchases:write',
    'warehouse:write',
    'documents:read',
    'reports:read',
  ]),
  accountant: new Set<Permission>([
    'company:read',
    'orders:read',
    'finance:read',
    'finance:write',
    'documents:read',
    'documents:write',
    'reports:read',
    'export:1c',
  ]),
} satisfies Record<Role, ReadonlySet<Permission>>);

/** Проверяет, что значение — известная роль (для данных из БД/HTTP). */
export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}

/** Проверяет, что значение — известное право. */
export function isPermission(value: unknown): value is Permission {
  return typeof value === 'string' && (PERMISSIONS as readonly string[]).includes(value);
}

/** Проверяет право роли. Неизвестная роль в рантайме — «нет права». */
export function can(role: Role, permission: Permission): boolean {
  const permissions = (ROLE_PERMISSIONS as Record<string, ReadonlySet<Permission> | undefined>)[role];

  return permissions !== undefined && permissions.has(permission);
}

/**
 * Бросает `ForbiddenError`, если у роли нет права.
 * Используется серверными preHandler-проверками (UI не является защитой).
 */
export function assertCan(role: Role, permission: Permission): void {
  if (!can(role, permission)) {
    throw new ForbiddenError(`Роль «${role}» не имеет права «${permission}»`);
  }
}

/** Список прав роли — для `/auth/me` и скрытия пунктов навигации в UI. */
export function permissionsFor(role: Role): readonly Permission[] {
  const permissions = (ROLE_PERMISSIONS as Record<string, ReadonlySet<Permission> | undefined>)[role];

  return permissions === undefined ? [] : PERMISSIONS.filter((permission) => permissions.has(permission));
}
