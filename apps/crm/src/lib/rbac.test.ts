import { describe, expect, it } from 'vitest'

import { NAV_GROUPS, PLANNED_GROUPS, visibleNavGroups, visiblePlannedGroups, type AppPath } from './nav'
import { PERMISSIONS, ROLES, ROLE_LABELS, ROLE_PERMISSIONS, can, isRole, roleLabel, type Permission, type Role } from './rbac'

describe('матрица прав (зеркало контракта)', () => {
  it('в контракте ровно 21 право и 3 роли', () => {
    expect(PERMISSIONS).toHaveLength(21)
    expect(new Set(PERMISSIONS).size).toBe(21)
    expect(PERMISSIONS).toContain('reports:profit')
    expect(ROLES).toEqual(['owner', 'manager', 'accountant'])
  })

  it('владелец имеет все права', () => {
    for (const permission of PERMISSIONS) {
      expect(can('owner', permission)).toBe(true)
      expect(ROLE_PERMISSIONS.owner.has(permission)).toBe(true)
    }
  })

  it('менеджер: заказы, оплата, склад, закупки; без сотрудников, настроек, аудита, прибыли и 1С', () => {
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
    ] as Permission[]) {
      expect(can('manager', permission)).toBe(true)
    }
    for (const permission of [
      'settings:manage',
      'staff:read',
      'staff:invite',
      'staff:manage',
      'company:manage',
      'audit:read',
      'reports:profit',
      'export:1c',
    ] as Permission[]) {
      expect(can('manager', permission)).toBe(false)
    }
  })

  it('бухгалтер: финансы, документы и отчёты; без склада, закупочных цен, прибыли и сотрудников', () => {
    for (const permission of [
      'finance:read',
      'finance:write',
      'documents:read',
      'documents:write',
      'reports:read',
      'orders:read',
      'export:1c',
      'company:read',
    ] as Permission[]) {
      expect(can('accountant', permission)).toBe(true)
    }
    for (const permission of [
      'warehouse:write',
      'purchases:write',
      'catalog:price_purchase',
      'settings:manage',
      'staff:read',
      'staff:manage',
      'orders:payment',
      'reports:profit',
      'audit:read',
    ] as Permission[]) {
      expect(can('accountant', permission)).toBe(false)
    }
  })

  it('оплата заказа: owner и manager, но не бухгалтер', () => {
    expect(can('owner', 'orders:payment')).toBe(true)
    expect(can('manager', 'orders:payment')).toBe(true)
    expect(can('accountant', 'orders:payment')).toBe(false)
    // Журнал ведёт бухгалтер, заказы — только читает.
    expect(can('accountant', 'finance:write')).toBe(true)
    expect(can('accountant', 'orders:write')).toBe(false)
    expect(can('manager', 'finance:write')).toBe(false)
  })

  it('reports:profit и audit:read — только владелец (срез 5)', () => {
    expect(can('owner', 'reports:profit')).toBe(true)
    expect(can('manager', 'reports:profit')).toBe(false)
    expect(can('accountant', 'reports:profit')).toBe(false)
    expect(can('owner', 'audit:read')).toBe(true)
    expect(can('manager', 'audit:read')).toBe(false)
    expect(can('accountant', 'audit:read')).toBe(false)
  })

  it('распознаёт роли и даёт русские подписи', () => {
    expect(isRole('owner')).toBe(true)
    expect(isRole('admin')).toBe(false)
    expect(isRole(undefined)).toBe(false)
    expect(roleLabel('manager')).toBe(ROLE_LABELS.manager)
    expect(ROLE_LABELS.owner).toBe('Владелец')
  })
})

/** Ожидаемая видимость маршрутов оболочки по ролям (срез 5 добавил отчёты/аудит/справку). */
const EXPECTED_ROUTES: Record<Role, AppPath[]> = {
  owner: [
    '/',
    '/cart',
    '/orders',
    '/site-orders',
    '/requests',
    '/warehouse',
    '/procenka',
    '/ai-selection',
    '/photo-library',
    '/avito',
    '/finance',
    '/reports',
    '/documents',
    '/staff',
    '/settings',
    '/audit',
    '/help',
  ],
  manager: ['/', '/cart', '/orders', '/site-orders', '/requests', '/warehouse', '/procenka', '/ai-selection', '/photo-library', '/reports', '/documents', '/settings', '/help'],
  accountant: ['/', '/orders', '/site-orders', '/requests', '/finance', '/reports', '/documents', '/settings', '/help'],
}

function visiblePaths(role: Role): AppPath[] {
  return visibleNavGroups(role).flatMap((group) => group.items.map((item) => item.to))
}

describe('навигация учитывает права', () => {
  it.each(ROLES)('%s видит только доступные разделы', (role) => {
    // Порядок групп — продуктовая настройка; проверяем состав доступных маршрутов.
    expect([...visiblePaths(role)].sort()).toEqual([...EXPECTED_ROUTES[role]].sort())
  })

  it('корзина видна только ролям с правом orders:write', () => {
    expect(visiblePaths('owner')).toContain('/cart')
    expect(visiblePaths('manager')).toContain('/cart')
    expect(visiblePaths('accountant')).not.toContain('/cart')
    expect(can('accountant', 'orders:read')).toBe(true)
    expect(can('accountant', 'orders:write')).toBe(false)
  })

  it('пункты без права не попадают в навигацию (сервер всё равно проверит)', () => {
    const managerPaths = visiblePaths('manager')
    expect(managerPaths).not.toContain('/staff')
    expect(managerPaths).not.toContain('/audit')

    const accountantPaths = visiblePaths('accountant')
    expect(accountantPaths).not.toContain('/warehouse')
    expect(accountantPaths).not.toContain('/staff')
    expect(accountantPaths).not.toContain('/procenka')
    expect(accountantPaths).not.toContain('/audit')
  })

  it('отчёты видны ролям с reports:read, аудит — только владельцу, справка — всем', () => {
    for (const role of ROLES) {
      expect(visiblePaths(role)).toContain('/reports')
      expect(visiblePaths(role)).toContain('/help')
      // Настройки доступны всем: личные вкладки (профиль/сессии) не требуют settings:manage.
      expect(visiblePaths(role)).toContain('/settings')
    }
    expect(visiblePaths('owner')).toContain('/audit')
    expect(visiblePaths('manager')).not.toContain('/audit')
    expect(visiblePaths('accountant')).not.toContain('/audit')
    expect(can('manager', 'reports:read')).toBe(true)
    expect(can('accountant', 'reports:read')).toBe(true)
  })

  it('проценка видна только ролям с правом catalog:read', () => {
    expect(visiblePaths('owner')).toContain('/procenka')
    expect(visiblePaths('manager')).toContain('/procenka')
    // Бухгалтер не имеет catalog:read — раздел скрыт (сервер ответит 403).
    expect(visiblePaths('accountant')).not.toContain('/procenka')
    expect(can('accountant', 'catalog:read')).toBe(false)
    expect(can('manager', 'catalog:price_purchase')).toBe(true)
  })

  it('ИИ-подбор виден owner/manager с catalog:read и скрыт от бухгалтера', () => {
    expect(visiblePaths('owner')).toContain('/ai-selection')
    expect(visiblePaths('manager')).toContain('/ai-selection')
    expect(visiblePaths('accountant')).not.toContain('/ai-selection')
  })

  it('группы не пустые и ежедневные разделы отделены от компании', () => {
    for (const role of ROLES) {
      const groups = visibleNavGroups(role)
      expect(groups.length).toBeGreaterThan(0)
      for (const group of groups) {
        expect(group.items.length).toBeGreaterThan(0)
        expect(group.label.length).toBeGreaterThan(0)
      }
    }
    const ownerGroups = visibleNavGroups('owner')
    expect(ownerGroups.map((group) => group.id)).toEqual(['work', 'catalog', 'money', 'company'])
    expect(ownerGroups.find((group) => group.id === 'catalog')?.label).toBe('Каталог и закупки')
    expect(ownerGroups.find((group) => group.id === 'work')?.items.map((item) => item.to)).toEqual([
      '/',
      '/cart',
      '/orders',
      '/site-orders',
      '/requests',
      '/warehouse',
    ])
    expect(ownerGroups.find((group) => group.id === 'money')?.items.map((item) => item.to)).toEqual([
      '/finance',
      '/reports',
    ])
    expect(ownerGroups.find((group) => group.id === 'company')?.items.map((item) => item.to)).toEqual([
      '/staff',
      '/documents',
      '/settings',
      '/audit',
      '/help',
    ])
  })

  it('ни один реализованный маршрут не дублируется в группах', () => {
    const paths = NAV_GROUPS.flatMap((group) => group.items.map((item) => item.to))
    expect(new Set(paths).size).toBe(paths.length)
    expect(paths).toHaveLength(17)
  })

  it('будущие разделы фильтруются по правам, не пустые и не содержат реализованных', () => {
    const ownerPlanned = visiblePlannedGroups('owner')
    expect(ownerPlanned).toHaveLength(2)
    for (const group of ownerPlanned) {
      for (const item of group.items) {
        expect(item.matrixId).toMatch(/^[A-Z]+(-[A-Z]+)*-\d{2,3}$/)
        expect(item.permission).toBeDefined()
      }
    }

    const allPlannedLabels = PLANNED_GROUPS.flatMap((group) => group.items.map((item) => item.label))
    // Отчёты и аудит стали реальными разделами — в «скоро» их быть не должно.
    expect(allPlannedLabels).not.toContain('Отчёты')
    expect(allPlannedLabels).not.toContain('Аудит')
    expect(allPlannedLabels).toContain('Клиенты')

    const accountantPlanned = visiblePlannedGroups('accountant')
    const labels = accountantPlanned.flatMap((group) => group.items.map((item) => item.label))
    const activeLabels = visibleNavGroups('accountant').flatMap((group) =>
      group.items.map((item) => item.label),
    )
    // Документы стали активным разделом среза 4b и доступны бухгалтеру на чтение.
    expect(activeLabels).toContain('Документы')
    expect(activeLabels).toContain('Отчёты')
    expect(activeLabels).toContain('Справка')
    expect(labels).not.toContain('Поставщики')
    expect(labels).not.toContain('Ценовые профили')
  })
})
