import {
  BarChart3,
  FileOutput,
  FileText,
  HelpCircle,
  Images,
  Inbox,
  LayoutDashboard,
  Monitor,
  Moon,
  Search,
  Settings,
  ShieldCheck,
  ShoppingBasket,
  ShoppingCart,
  Sparkles,
  Store,
  Sun,
  Truck,
  UserRound,
  Users,
  Wallet,
  type LucideIcon,
} from 'lucide-react'

import { PAGE_META, type AppPath } from '../lib/nav'
import { can, type Permission, type Role } from '../lib/rbac'

/**
 * Модель оболочки v2: шесть станций «Сигнального листа» поверх реальных
 * маршрутов и прав CRM. Никаких «скоро» и несуществующих экранов здесь нет:
 * каждая ссылка ведёт на зарегистрированный маршрут, доступный роли.
 */

export type StationId = 'shift' | 'sales' | 'supply' | 'money' | 'showcase' | 'system'

export interface ShellSub {
  id: string
  to: AppPath
  label: string
  icon: LucideIcon
  permission?: Permission
  keywords: readonly string[]
}

export interface ShellStation {
  id: StationId
  label: string
  note: string
  icon: LucideIcon
  /** Первый доступный подраздел (или сам раздел для станций без подразделов). */
  href: AppPath
  subs: readonly ShellSub[]
  keywords: readonly string[]
}

interface StationDef {
  id: StationId
  label: string
  note: string
  icon: LucideIcon
  keywords: readonly string[]
  /** Раздел без подразделов. */
  to?: AppPath
  permission?: Permission
  subs?: readonly ShellSub[]
}

const STATION_DEFS: readonly StationDef[] = [
  {
    id: 'shift',
    label: 'Смена',
    note: 'Смена: очереди, маршрут продажи и счётчики',
    icon: LayoutDashboard,
    to: '/',
    keywords: ['смена', 'главная', 'рабочий день', 'очереди', 'счётчики', 'дашборд'],
  },
  {
    id: 'sales',
    label: 'Продажи',
    note: 'Подбор, заказы, запросы и корзина',
    icon: ShoppingCart,
    keywords: ['продажи', 'подбор', 'заказы', 'корзина', 'запросы', 'смета', 'оформление'],
    subs: [
      {
        id: 'sourcing',
        to: '/procenka',
        label: 'Подбор',
        icon: Search,
        permission: 'catalog:read',
        keywords: ['подбор', 'проценка', 'поиск по артикулу', 'поставщики', 'цены', 'наличие', 'каталог'],
      },
      {
        id: 'ai-selection',
        to: '/ai-selection',
        label: 'ИИ-подбор',
        icon: Sparkles,
        permission: 'catalog:read',
        keywords: [
          'ии-подбор',
          'ии подбор',
          'искусственный интеллект',
          'подбор по vin',
          'vin',
          'фото стс',
          'стс',
          'deepseek',
          'нейросеть',
          'запчасти по фото',
        ],
      },
      {
        id: 'orders',
        to: '/orders',
        label: 'Заказы',
        icon: ShoppingCart,
        permission: 'orders:read',
        keywords: ['заказы', 'реестр заказов', 'заказ', 'карточка заказа', 'выдача', 'сделки'],
      },
      {
        id: 'incoming-site-orders', to: '/site-orders', label: 'Заказы с сайта',
        icon: Inbox, permission: 'orders:read', keywords: ['входящие', 'заказы с сайта', 'покупатели', 'витрина'],
      },
      {
        id: 'requests',
        to: '/requests',
        label: 'Запросы подбора',
        icon: Inbox,
        permission: 'orders:read',
        keywords: ['запросы', 'запросы подбора', 'подбор', 'заявки'],
      },
      {
        id: 'cart',
        to: '/cart',
        label: 'Корзина',
        icon: ShoppingBasket,
        permission: 'orders:write',
        keywords: ['корзина', 'оформление заказа', 'смета', 'позиции'],
      },
    ],
  },
  {
    id: 'supply',
    label: 'Поставки',
    note: 'Склад: приёмка, партии и движения',
    icon: Truck,
    to: '/warehouse',
    permission: 'warehouse:write',
    keywords: ['поставки', 'склад', 'приёмка', 'приемка', 'остатки', 'движения', 'партии', 'закупки', 'товар'],
  },
  {
    id: 'money',
    label: 'Деньги',
    note: 'Финансы, отчёты и документы',
    icon: Wallet,
    keywords: ['деньги', 'финансы', 'отчёты', 'документы', 'бумаги'],
    subs: [
      {
        id: 'finance',
        to: '/finance',
        label: 'Финансы',
        icon: Wallet,
        permission: 'finance:read',
        keywords: ['финансы', 'деньги', 'журнал операций', 'операции', 'оплаты', 'баланс', 'касса'],
      },
      {
        id: 'reports',
        to: '/reports',
        label: 'Отчёты',
        icon: BarChart3,
        permission: 'reports:read',
        keywords: ['отчёты', 'отчеты', 'прибыль', 'продажи', 'возвраты', 'итоги', 'выручка'],
      },
      {
        id: 'documents',
        to: '/documents',
        label: 'Документы',
        icon: FileText,
        permission: 'documents:read',
        keywords: ['документы', 'бумаги', 'печатные формы', 'печать', 'счёт', 'счет', 'накладная'],
      },
    ],
  },
  {
    id: 'showcase',
    label: 'Витрина',
    note: 'Фотобиблиотека и объявления Авито',
    icon: Store,
    keywords: ['витрина', 'фото', 'авито', 'объявления', 'каталог'],
    subs: [
      {
        id: 'photos',
        to: '/photo-library',
        label: 'Фотобиблиотека',
        icon: Images,
        permission: 'catalog:read',
        keywords: ['фотобиблиотека', 'фото', 'фотографии', 'миниатюры', 'картинки', 'витрина', 'каталог'],
      },
      {
        id: 'avito',
        to: '/avito',
        label: 'Авито',
        icon: FileOutput,
        permission: 'settings:manage',
        keywords: ['авито', 'avito', 'объявления', 'выгрузка', 'xml', 'фид', 'публикации'],
      },
    ],
  },
  {
    id: 'system',
    label: 'Система',
    note: 'Команда, настройки, журнал и помощь',
    icon: Settings,
    keywords: ['система', 'настройки', 'команда', 'аудит', 'справка'],
    subs: [
      {
        id: 'staff',
        to: '/staff',
        label: 'Сотрудники',
        icon: Users,
        permission: 'staff:read',
        keywords: ['сотрудники', 'команда', 'роли', 'приглашения', 'доступ'],
      },
      {
        id: 'settings',
        to: '/settings',
        label: 'Настройки',
        icon: Settings,
        keywords: ['настройки', 'система', 'реквизиты', 'профиль', 'интеграции', 'api'],
      },
      {
        id: 'audit',
        to: '/audit',
        label: 'Аудит',
        icon: ShieldCheck,
        permission: 'audit:read',
        keywords: ['аудит', 'журнал', 'история', 'действия', 'лог'],
      },
      {
        id: 'help',
        to: '/help',
        label: 'Справка',
        icon: HelpCircle,
        keywords: ['справка', 'помощь', 'документация', 'как'],
      },
    ],
  },
]

function allowed(role: Role, permission?: Permission): boolean {
  return permission === undefined || can(role, permission)
}

/** Доступные роли станции и их подразделы в порядке v2. */
export function buildShellStations(role: Role): ShellStation[] {
  const stations: ShellStation[] = []
  for (const def of STATION_DEFS) {
    if (def.subs !== undefined) {
      const subs = def.subs.filter((sub) => allowed(role, sub.permission))
      const first = subs[0]
      if (first === undefined) {
        continue
      }
      stations.push({
        id: def.id,
        label: def.label,
        note: def.note,
        icon: def.icon,
        href: first.to,
        subs,
        keywords: def.keywords,
      })
      continue
    }
    if (def.to !== undefined && allowed(role, def.permission)) {
      stations.push({
        id: def.id,
        label: def.label,
        note: def.note,
        icon: def.icon,
        href: def.to,
        subs: [],
        keywords: def.keywords,
      })
    }
  }
  return stations
}

/** Совпадение pathname с маршрутом раздела (учитывает вложенные /orders/:id). */
export function matchesPath(pathname: string, to: AppPath): boolean {
  if (to === '/') {
    return pathname === '/'
  }
  return pathname === to || pathname.startsWith(`${to}/`)
}

export interface ActiveStation {
  station: ShellStation
  sub: ShellSub | null
}

function trimTrailingSlash(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, '') || '/' : pathname
}

/** Активная станция и активный подраздел для текущего адреса. */
export function findActiveStation(stations: readonly ShellStation[], pathname: string): ActiveStation | null {
  const current = trimTrailingSlash(pathname)
  let best: { station: ShellStation; sub: ShellSub | null; length: number } | null = null

  for (const station of stations) {
    if (station.subs.length === 0) {
      if (matchesPath(current, station.href) && (best === null || station.href.length > best.length)) {
        best = { station, sub: null, length: station.href.length }
      }
      continue
    }
    for (const sub of station.subs) {
      if (matchesPath(current, sub.to) && (best === null || sub.to.length > best.length)) {
        best = { station, sub, length: sub.to.length }
      }
    }
  }

  return best === null ? null : { station: best.station, sub: best.sub }
}

// ── Мобильный док ────────────────────────────────────────────────────────────

export interface DockItem {
  id: string
  label: string
  icon: LucideIcon
  to: AppPath
  stationId: StationId
  /** Задан для пунктов-подразделов: активен только на своём маршруте. */
  subTo?: AppPath
}

/**
 * До четырёх основных доступных пунктов + «Ещё» (кнопка добавляется в UI).
 * Приоритет как в v2: Смена, Подбор, Заказы, Деньги, Поставки; недостающие
 * слоты добираются из остальных доступных станций (например, «Система»).
 */
export function buildDockItems(stations: readonly ShellStation[]): DockItem[] {
  const byId = new Map(stations.map((station) => [station.id, station]))
  const subByPath = new Map<AppPath, { station: ShellStation; sub: ShellSub }>()
  for (const station of stations) {
    for (const sub of station.subs) {
      subByPath.set(sub.to, { station, sub })
    }
  }

  const items: DockItem[] = []
  const push = (item: DockItem): void => {
    if (items.length >= 4 || items.some((existing) => existing.to === item.to)) {
      return
    }
    items.push(item)
  }

  const shift = byId.get('shift')
  if (shift !== undefined) {
    push({ id: 'shift', label: 'Смена', icon: shift.icon, to: shift.href, stationId: 'shift' })
  }

  const sourcing = subByPath.get('/procenka')
  if (sourcing !== undefined) {
    push({
      id: 'sourcing',
      label: sourcing.sub.label,
      icon: sourcing.sub.icon,
      to: sourcing.sub.to,
      stationId: 'sales',
      subTo: sourcing.sub.to,
    })
  }

  const orders = subByPath.get('/orders')
  if (orders !== undefined) {
    push({
      id: 'orders',
      label: orders.sub.label,
      icon: orders.sub.icon,
      to: orders.sub.to,
      stationId: 'sales',
      subTo: orders.sub.to,
    })
  }

  const money = byId.get('money')
  if (money !== undefined) {
    push({ id: 'money', label: 'Деньги', icon: money.icon, to: money.href, stationId: 'money' })
  }

  const supply = byId.get('supply')
  if (supply !== undefined) {
    push({ id: 'supply', label: supply.label, icon: supply.icon, to: supply.href, stationId: 'supply' })
  }

  for (const station of stations) {
    if (items.length >= 4) {
      break
    }
    if (station.id === 'sales') {
      // Продажи без отдельных «Подбора»/«Заказов» (нет прав) — показываем станцию целиком.
      if (!items.some((item) => item.stationId === 'sales')) {
        push({ id: 'sales', label: station.label, icon: station.icon, to: station.href, stationId: 'sales' })
      }
      continue
    }
    if (station.id === 'shift' || station.id === 'money' || station.id === 'supply') {
      continue
    }
    push({ id: station.id, label: station.label, icon: station.icon, to: station.href, stationId: station.id })
  }

  return items
}

/** Активен ли пункт дока: подраздел — по своему маршруту, станция — по станции. */
export function isDockItemActive(item: DockItem, active: ActiveStation | null): boolean {
  if (active === null) {
    return false
  }
  if (item.subTo !== undefined) {
    return active.sub?.to === item.subTo
  }
  return active.station.id === item.stationId
}

// ── Командная палитра ────────────────────────────────────────────────────────

export type PaletteAction = 'profile' | 'theme-light' | 'theme-dark' | 'theme-auto'

interface PaletteEntryBase {
  id: string
  group: string
  label: string
  description: string
  icon: LucideIcon
  keywords: readonly string[]
}

export interface NavPaletteEntry extends PaletteEntryBase {
  kind: 'nav'
  to: AppPath
}

export interface ActionPaletteEntry extends PaletteEntryBase {
  kind: 'action'
  action: PaletteAction
}

export type PaletteEntry = NavPaletteEntry | ActionPaletteEntry

const ACTION_ENTRIES: readonly ActionPaletteEntry[] = [
  {
    id: 'action-profile',
    kind: 'action',
    action: 'profile',
    group: 'Действия',
    label: 'Профиль и доступ',
    description: 'Настройки профиля, сессии и безопасность',
    icon: UserRound,
    keywords: ['профиль', 'аккаунт', 'доступ', 'пароль', 'email', 'почта', 'сессии', 'безопасность'],
  },
  {
    id: 'action-theme-light',
    kind: 'action',
    action: 'theme-light',
    group: 'Действия',
    label: 'Светлая тема',
    description: 'Включить светлое оформление',
    icon: Sun,
    keywords: ['тема', 'светлая', 'light', 'оформление'],
  },
  {
    id: 'action-theme-dark',
    kind: 'action',
    action: 'theme-dark',
    group: 'Действия',
    label: 'Тёмная тема',
    description: 'Включить тёмное оформление',
    icon: Moon,
    keywords: ['тема', 'тёмная', 'темная', 'dark', 'ночь', 'оформление'],
  },
  {
    id: 'action-theme-auto',
    kind: 'action',
    action: 'theme-auto',
    group: 'Действия',
    label: 'Тема как в системе',
    description: 'Светлая с 07:00 до 19:00, иначе тёмная',
    icon: Monitor,
    keywords: ['тема', 'авто', 'система', 'auto', 'оформление'],
  },
]

function describePath(to: AppPath): string {
  return PAGE_META[to]?.description ?? ''
}

/**
 * Реальные доступные пункты для поиска: каждая станция без подразделов —
 * одной строкой, станция с подразделами — строками подразделов (контекст —
 * название станции). Плюс действия навигации (профиль, темы).
 */
export function buildPaletteEntries(stations: readonly ShellStation[]): PaletteEntry[] {
  const entries: PaletteEntry[] = []
  for (const station of stations) {
    if (station.subs.length === 0) {
      entries.push({
        id: `nav-${station.id}`,
        kind: 'nav',
        group: station.label,
        to: station.href,
        label: station.label,
        description: describePath(station.href) || station.note,
        icon: station.icon,
        keywords: [...station.keywords, station.note],
      })
      continue
    }
    for (const sub of station.subs) {
      entries.push({
        id: `nav-${station.id}-${sub.id}`,
        kind: 'nav',
        group: station.label,
        to: sub.to,
        label: sub.label,
        description: describePath(sub.to) || station.note,
        icon: sub.icon,
        keywords: [...sub.keywords, station.label, ...station.keywords],
      })
    }
  }
  return [...entries, ...ACTION_ENTRIES]
}

export function normalizeSearch(value: string): string {
  return value.toLowerCase().replace(/ё/g, 'е').replace(/[–—]/g, '-').replace(/\s+/g, ' ').trim()
}

/** Фильтр палитры: все слова запроса должны встречаться в названии/контексте/ключевых словах. */
export function filterPaletteEntries<T extends PaletteEntry>(entries: readonly T[], query: string): T[] {
  const q = normalizeSearch(query)
  if (q.length === 0) {
    return [...entries]
  }
  const tokens = q.split(' ').filter((token) => token.length > 0)
  const scored: { entry: T; score: number; index: number }[] = []

  entries.forEach((entry, index) => {
    const label = normalizeSearch(entry.label)
    const haystack = normalizeSearch([entry.label, entry.group, entry.description, ...entry.keywords].join(' '))
    if (!tokens.every((token) => haystack.includes(token))) {
      return
    }
    let score = 0
    if (label === q) {
      score += 100
    } else if (label.startsWith(q)) {
      score += 60
    } else if (label.includes(q)) {
      score += 40
    }
    for (const token of tokens) {
      if (label.startsWith(token)) {
        score += 12
      } else if (label.includes(token)) {
        score += 8
      } else if (normalizeSearch(entry.group).includes(token)) {
        score += 4
      } else {
        score += 1
      }
    }
    scored.push({ entry, score, index })
  })

  scored.sort((a, b) => b.score - a.score || a.index - b.index)
  return scored.map((item) => item.entry)
}
