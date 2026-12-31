import { describe, expect, it } from 'vitest';

import { ForbiddenError } from './errors.js';
import {
  PERMISSIONS,
  ROLES,
  ROLE_PERMISSIONS,
  assertCan,
  can,
  isPermission,
  isRole,
  permissionsFor,
  type Permission,
  type Role,
} from './rbac.js';

const EXPECTED_PERMISSIONS = [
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

function sorted(permissions: readonly Permission[]): string[] {
  return [...permissions].sort();
}

describe('права и роли', () => {
  it('содержит ровно 21 уникальное право (19 среза 1 + orders:payment 4a + reports:profit 5)', () => {
    expect(PERMISSIONS).toHaveLength(21);
    expect(new Set(PERMISSIONS).size).toBe(21);
    expect(sorted(PERMISSIONS)).toEqual(sorted(EXPECTED_PERMISSIONS));
    expect(ROLES).toEqual(['owner', 'manager', 'accountant']);
  });
});

describe('can', () => {
  it('owner имеет все права, включая reports:profit', () => {
    for (const permission of PERMISSIONS) {
      expect(can('owner', permission)).toBe(true);
    }
    expect(permissionsFor('owner')).toHaveLength(21);
    expect(can('owner', 'reports:profit')).toBe(true);
  });

  it('manager имеет операционные права, но не административные', () => {
    for (const permission of [
      'catalog:read',
      'catalog:price_purchase',
      'orders:read',
      'orders:write',
      'orders:payment',
      'purchases:write',
      'warehouse:write',
      'documents:read',
      'reports:read',
    ] satisfies Permission[]) {
      expect(can('manager', permission)).toBe(true);
    }

    for (const permission of [
      'settings:manage',
      'staff:read',
      'staff:invite',
      'staff:manage',
      'company:manage',
      'audit:read',
      'export:1c',
      'finance:read',
      'finance:write',
      'documents:write',
      'reports:profit',
    ] satisfies Permission[]) {
      expect(can('manager', permission)).toBe(false);
    }

    expect(sorted(permissionsFor('manager'))).toEqual(
      sorted([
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
    );
  });

  it('accountant имеет финансы/документы/1С, но не склад и не закупки', () => {
    for (const permission of [
      'company:read',
      'orders:read',
      'finance:read',
      'finance:write',
      'documents:read',
      'documents:write',
      'reports:read',
      'export:1c',
    ] satisfies Permission[]) {
      expect(can('accountant', permission)).toBe(true);
    }

    for (const permission of [
      'warehouse:write',
      'purchases:write',
      'catalog:read',
      'catalog:price_purchase',
      'orders:write',
      'orders:payment',
      'settings:manage',
      'staff:read',
      'staff:invite',
      'staff:manage',
      'company:manage',
      'audit:read',
      'reports:profit',
    ] satisfies Permission[]) {
      expect(can('accountant', permission)).toBe(false);
    }

    expect(sorted(permissionsFor('accountant'))).toEqual(
      sorted([
        'company:read',
        'orders:read',
        'finance:read',
        'finance:write',
        'documents:read',
        'documents:write',
        'reports:read',
        'export:1c',
      ]),
    );
  });

  it('неизвестная роль в рантайме не получает прав и не роняет процесс', () => {
    expect(can('admin' as Role, 'staff:read')).toBe(false);
    expect(permissionsFor('admin' as Role)).toEqual([]);
    expect(() => assertCan('admin' as Role, 'staff:read')).toThrowError(ForbiddenError);
  });

  it('матрица прав заморожена на уровне реестра ролей', () => {
    expect(Object.isFrozen(ROLE_PERMISSIONS)).toBe(true);
    expect(Object.keys(ROLE_PERMISSIONS)).toEqual(['owner', 'manager', 'accountant']);
  });
});

describe('assertCan', () => {
  it('не бросает, если право есть', () => {
    expect(() => assertCan('owner', 'settings:manage')).not.toThrow();
    expect(() => assertCan('manager', 'catalog:price_purchase')).not.toThrow();
    expect(() => assertCan('accountant', 'finance:write')).not.toThrow();
  });

  it('бросает ForbiddenError с кодом FORBIDDEN и статусом 403', () => {
    try {
      assertCan('manager', 'settings:manage');
      expect.unreachable('assertCan должен был бросить');
    } catch (error) {
      expect(error).toBeInstanceOf(ForbiddenError);
      const forbidden = error as ForbiddenError;
      expect(forbidden.code).toBe('FORBIDDEN');
      expect(forbidden.statusCode).toBe(403);
      expect(forbidden.message).toContain('settings:manage');
    }

    expect(() => assertCan('accountant', 'warehouse:write')).toThrowError(ForbiddenError);
    expect(() => assertCan('manager', 'staff:manage')).toThrowError(ForbiddenError);
  });
});

describe('isRole / isPermission', () => {
  it('распознаёт известные роли и права', () => {
    expect(isRole('owner')).toBe(true);
    expect(isRole('manager')).toBe(true);
    expect(isRole('accountant')).toBe(true);
    expect(isRole('admin')).toBe(false);
    expect(isRole(null)).toBe(false);
    expect(isRole(42)).toBe(false);

    expect(isPermission('staff:read')).toBe(true);
    expect(isPermission('staff:destroy')).toBe(false);
    expect(isPermission(undefined)).toBe(false);
  });
});
