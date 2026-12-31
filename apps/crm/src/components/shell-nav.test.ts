import { describe, expect, it } from 'vitest'

import { NAV_GROUPS, type AppPath } from '../lib/nav'
import { ROLES } from '../lib/rbac'
import {
  buildDockItems,
  buildPaletteEntries,
  buildShellStations,
  filterPaletteEntries,
  findActiveStation,
  isDockItemActive,
  type PaletteEntry,
  type ShellStation,
} from './shell-nav'
import { dayPeriodForHour, formatShellClock, formatUtcOffset } from './shell-clock'

const REAL_PATHS = new Set<string>(NAV_GROUPS.flatMap((group) => group.items.map((item) => item.to)))

function pathsOf(stations: readonly ShellStation[]): string[] {
  return stations.flatMap((station) => (station.subs.length > 0 ? station.subs.map((sub) => sub.to) : [station.href]))
}

function station(stations: readonly ShellStation[], id: string): ShellStation {
  const found = stations.find((candidate) => candidate.id === id)
  if (found === undefined) {
    throw new Error(`Нет станции ${id}`)
  }
  return found
}

describe('станции оболочки v2: шесть станций на реальных маршрутах', () => {
  it('владелец видит все шесть станций и полный набор реальных разделов', () => {
    const stations = buildShellStations('owner')
    expect(stations.map((s) => s.id)).toEqual(['shift', 'sales', 'supply', 'money', 'showcase', 'system'])
    expect(stations.map((s) => s.label)).toEqual(['Смена', 'Продажи', 'Поставки', 'Деньги', 'Витрина', 'Система'])

    expect(pathsOf(stations)).toEqual([
      '/',
      '/procenka',
      '/ai-selection',
      '/orders',
      '/site-orders',
      '/requests',
      '/cart',
      '/warehouse',
      '/finance',
      '/reports',
      '/documents',
      '/photo-library',
      '/avito',
      '/staff',
      '/settings',
      '/audit',
      '/help',
    ])
  })

  it('каждая ссылка станции ведёт на существующий маршрут из nav.ts, без выдуманных экранов', () => {
    for (const role of ROLES) {
      for (const s of buildShellStations(role)) {
        expect(REAL_PATHS.has(s.href), `${role}: ${s.id} → ${s.href}`).toBe(true)
        for (const sub of s.subs) {
          expect(REAL_PATHS.has(sub.to), `${role}: ${s.id}/${sub.id} → ${sub.to}`).toBe(true)
        }
        if (s.subs.length > 0) {
          expect(s.href).toBe(s.subs[0]?.to)
        }
      }
      const all = pathsOf(buildShellStations(role))
      for (const invented of ['/suppliers', '/pricing', '/clients', '/photo', '/sklad']) {
        expect(all).not.toContain(invented)
      }
    }
  })

  it('права ролей: бухгалтер не видит склад/подбор/витрину/сотрудников/аудит', () => {
    const stations = buildShellStations('accountant')
    expect(stations.map((s) => s.id)).toEqual(['shift', 'sales', 'money', 'system'])
    expect(station(stations, 'sales').subs.map((s) => s.to)).toEqual(['/orders', '/site-orders', '/requests'])
    expect(station(stations, 'sales').href).toBe('/orders')
    expect(station(stations, 'money').subs.map((s) => s.to)).toEqual(['/finance', '/reports', '/documents'])
    expect(station(stations, 'money').href).toBe('/finance')
    expect(station(stations, 'system').subs.map((s) => s.to)).toEqual(['/settings', '/help'])

    const all = pathsOf(stations)
    for (const hidden of ['/procenka', '/ai-selection', '/cart', '/warehouse', '/photo-library', '/avito', '/staff', '/audit']) {
      expect(all).not.toContain(hidden)
    }
  })

  it('менеджер: без финансов, Авито, сотрудников и аудита; «Деньги» ведут на отчёты', () => {
    const stations = buildShellStations('manager')
    expect(stations.map((s) => s.id)).toEqual(['shift', 'sales', 'supply', 'money', 'showcase', 'system'])
    expect(station(stations, 'money').subs.map((s) => s.to)).toEqual(['/reports', '/documents'])
    expect(station(stations, 'money').href).toBe('/reports')
    expect(station(stations, 'showcase').subs.map((s) => s.to)).toEqual(['/photo-library'])
    expect(station(stations, 'system').subs.map((s) => s.to)).toEqual(['/settings', '/help'])

    const sales = station(stations, 'sales')
    expect(sales.subs.map((s) => s.to)).toEqual(['/procenka', '/ai-selection', '/orders', '/site-orders', '/requests', '/cart'])

    const all = pathsOf(stations)
    for (const hidden of ['/finance', '/avito', '/staff', '/audit']) {
      expect(all).not.toContain(hidden)
    }
  })

  it('станция без доступных подразделов не показывается', () => {
    // Бухгалтер не имеет ни catalog:read, ни settings:manage → «Витрина» недоступна.
    expect(buildShellStations('accountant').some((s) => s.id === 'showcase')).toBe(false)
  })
})

describe('активная станция и подраздел по pathname', () => {
  const owner = buildShellStations('owner')

  it('корень — «Смена» без подраздела', () => {
    const active = findActiveStation(owner, '/')
    expect(active?.station.id).toBe('shift')
    expect(active?.sub).toBeNull()
  })

  it('«Заказы» активны и в карточке заказа /orders/:id (префикс)', () => {
    const active = findActiveStation(owner, '/orders/3-1040')
    expect(active?.station.id).toBe('sales')
    expect(active?.sub?.to).toBe('/orders')
  })

  it('документы относятся к станции «Деньги»', () => {
    const active = findActiveStation(owner, '/documents')
    expect(active?.station.id).toBe('money')
    expect(active?.sub?.to).toBe('/documents')
  })

  it('ИИ-подбор — подраздел станции «Продажи» сразу после «Подбора»', () => {
    const active = findActiveStation(owner, '/ai-selection')
    expect(active?.station.id).toBe('sales')
    expect(active?.sub?.to).toBe('/ai-selection')
    expect(active?.sub?.label).toBe('ИИ-подбор')
  })

  it('склад — «Поставки», настройки — «Система»', () => {
    expect(findActiveStation(owner, '/warehouse')?.station.id).toBe('supply')
    expect(findActiveStation(owner, '/settings')?.station.id).toBe('system')
    expect(findActiveStation(owner, '/settings')?.sub?.to).toBe('/settings')
  })

  it('неизвестный адрес не активирует ни одну станцию', () => {
    expect(findActiveStation(owner, '/no-such-page')).toBeNull()
  })
})

describe('мобильный док (до 4 основных пунктов + «Ещё»)', () => {
  it('владелец: Смена, Подбор, Заказы, Деньги', () => {
    const stations = buildShellStations('owner')
    const dock = buildDockItems(stations)
    expect(dock.map((item) => item.id)).toEqual(['shift', 'sourcing', 'orders', 'money'])
    expect(dock.map((item) => item.to)).toEqual(['/', '/procenka', '/orders', '/finance'])
  })

  it('бухгалтер: только доступные пункты, добор из «Системы»', () => {
    const stations = buildShellStations('accountant')
    const dock = buildDockItems(stations)
    expect(dock.map((item) => item.id)).toEqual(['shift', 'orders', 'money', 'system'])
    expect(dock.map((item) => item.to)).toEqual(['/', '/orders', '/finance', '/settings'])
  })

  it('менеджер: «Деньги» ведут на доступные отчёты, без дублей и не больше четырёх', () => {
    const stations = buildShellStations('manager')
    const dock = buildDockItems(stations)
    expect(dock.map((item) => item.id)).toEqual(['shift', 'sourcing', 'orders', 'money'])
    expect(dock.map((item) => item.to)).toEqual(['/', '/procenka', '/orders', '/reports'])
    expect(new Set(dock.map((item) => item.to)).size).toBe(dock.length)
    expect(dock.length).toBeLessThanOrEqual(4)
  })

  it('активность: «Заказы» в карточке заказа, «Деньги» на всех своих подразделах', () => {
    const stations = buildShellStations('owner')
    const dock = buildDockItems(stations)
    const item = (id: string) => {
      const found = dock.find((candidate) => candidate.id === id)
      if (found === undefined) {
        throw new Error(`Нет пункта дока ${id}`)
      }
      return found
    }

    const ordersCard = findActiveStation(stations, '/orders/3-1040')
    expect(isDockItemActive(item('orders'), ordersCard)).toBe(true)
    expect(isDockItemActive(item('sourcing'), ordersCard)).toBe(false)

    const documents = findActiveStation(stations, '/documents')
    expect(isDockItemActive(item('money'), documents)).toBe(true)

    const cart = findActiveStation(stations, '/cart')
    expect(dock.some((candidate) => isDockItemActive(candidate, cart))).toBe(false)

    expect(isDockItemActive(item('shift'), findActiveStation(stations, '/'))).toBe(true)
    expect(isDockItemActive(item('shift'), null)).toBe(false)
  })
})

describe('командная палитра: только реальные разделы и действия', () => {
  const ownerEntries = buildPaletteEntries(buildShellStations('owner'))
  const accountantEntries = buildPaletteEntries(buildShellStations('accountant'))

  it('включает все доступные подразделы и действия, без «скоро»', () => {
    const navTo = ownerEntries.flatMap((entry) => (entry.kind === 'nav' ? [entry.to] : []))
    expect(navTo).toEqual([
      '/',
      '/procenka',
      '/ai-selection',
      '/orders',
      '/site-orders',
      '/requests',
      '/cart',
      '/warehouse',
      '/finance',
      '/reports',
      '/documents',
      '/photo-library',
      '/avito',
      '/staff',
      '/settings',
      '/audit',
      '/help',
    ])
    const actions = ownerEntries.flatMap((entry) => (entry.kind === 'action' ? [entry.action] : []))
    expect(actions).toEqual(['profile', 'theme-light', 'theme-dark', 'theme-auto'])
    expect(ownerEntries.some((entry) => /клиент/i.test(entry.label))).toBe(false)
  })

  it('роль ограничивает палитру: бухгалтер не находит склад, подбор, витрину, сотрудников', () => {
    const found = (query: string) => filterPaletteEntries(accountantEntries, query)
    expect(found('склад')).toEqual([])
    // «Подбор» (Проценка) бухгалтеру недоступен: по слову находятся только доступные разделы «Продаж».
    const podbor = found('подбор').flatMap((entry) => (entry.kind === 'nav' ? [entry.to] : []))
    expect(podbor).not.toContain('/procenka')
    expect(podbor).not.toContain('/ai-selection')
    expect(podbor).toContain('/requests')
    expect(found('фотобиблиотека')).toEqual([])
    expect(found('сотрудники')).toEqual([])
    expect(found('заказ').map((entry) => entry.kind === 'nav' && entry.to)).toContain('/orders')
    expect(found('документы').some((entry) => entry.kind === 'nav' && entry.to === '/documents')).toBe(true)
  })

  it('фильтрует по названию, контексту станции и ключевым словам (включая ё/е)', () => {
    const navTo = (entries: readonly PaletteEntry[]) =>
      entries.flatMap((entry) => (entry.kind === 'nav' ? [entry.to] : []))

    expect(navTo(filterPaletteEntries(ownerEntries, 'заказ'))).toContain('/orders')
    expect(navTo(filterPaletteEntries(ownerEntries, 'заказы'))[0]).toBe('/orders')
    expect(navTo(filterPaletteEntries(ownerEntries, 'проценка'))).toContain('/procenka')
    expect(navTo(filterPaletteEntries(ownerEntries, 'ии-подбор'))).toContain('/ai-selection')
    expect(navTo(filterPaletteEntries(ownerEntries, 'фото стс'))).toContain('/ai-selection')
    expect(navTo(filterPaletteEntries(ownerEntries, 'deepseek'))).toContain('/ai-selection')
    expect(navTo(filterPaletteEntries(ownerEntries, 'деньги'))).toEqual(
      expect.arrayContaining(['/finance', '/reports', '/documents']),
    )
    expect(navTo(filterPaletteEntries(ownerEntries, 'авито'))).toContain('/avito')
    expect(navTo(filterPaletteEntries(ownerEntries, 'журнал'))).toEqual(
      expect.arrayContaining(['/finance', '/audit']),
    )

    const dark = filterPaletteEntries(ownerEntries, 'темная')
    expect(dark.some((entry) => entry.kind === 'action' && entry.action === 'theme-dark')).toBe(true)
    expect(filterPaletteEntries(ownerEntries, 'тёмная').some((entry) => entry.kind === 'action' && entry.action === 'theme-dark')).toBe(true)

    const profile = filterPaletteEntries(ownerEntries, 'профиль')
    expect(profile.some((entry) => entry.kind === 'action' && entry.action === 'profile')).toBe(true)
  })

  it('пустой запрос показывает всё, отсутствующее — пустой список', () => {
    expect(filterPaletteEntries(ownerEntries, '')).toHaveLength(ownerEntries.length)
    expect(filterPaletteEntries(ownerEntries, '   ')).toHaveLength(ownerEntries.length)
    expect(filterPaletteEntries(ownerEntries, 'рыбкин')).toEqual([])
    expect(filterPaletteEntries(ownerEntries, 'З-1040')).toEqual([])
    expect(filterPaletteEntries(ownerEntries, 'qwertyuiop')).toEqual([])
  })

  it('точное совпадение названия идёт выше совпадения по ключевому слову', () => {
    const results = filterPaletteEntries(ownerEntries, 'аудит')
    expect(results[0]?.kind).toBe('nav')
    expect(results[0]?.kind === 'nav' && results[0].to).toBe('/audit')
  })
})

describe('часы оболочки: реальные местные значения без выдуманных смен', () => {
  it('форматирует дату/время и часть суток', () => {
    const date = new Date(2026, 11, 16, 20, 5)
    const clock = formatShellClock(date)
    expect(clock.date).toBe('16.12')
    expect(clock.time).toBe('20:05')
    expect(clock.fullDate).toBe('16.12.2026')
    expect(clock.period).toBe('вечер')
    expect(formatUtcOffset(date)).toMatch(/^UTC[+-]\d{1,2}(:\d{2})?$/)
  })

  it('границы частей суток', () => {
    expect(dayPeriodForHour(4)).toBe('ночь')
    expect(dayPeriodForHour(5)).toBe('утро')
    expect(dayPeriodForHour(12)).toBe('день')
    expect(dayPeriodForHour(17)).toBe('вечер')
    expect(dayPeriodForHour(23)).toBe('ночь')
  })
})

// Защита от случайного импорта несуществующих типов при рефакторинге.
const _pathTypeCheck: AppPath = '/'
void _pathTypeCheck
