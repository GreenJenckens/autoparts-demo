import {
  BarChart3,
  FileOutput,
  FileText,
  HelpCircle,
  Images,
  Inbox,
  LayoutDashboard,
  Search,
  Settings,
  ShieldCheck,
  ShoppingBasket,
  ShoppingCart,
  Sparkles,
  Users,
  Wallet,
  Warehouse,
  type LucideIcon,
} from 'lucide-react'

import { can, type Permission, type Role } from './rbac'

/** Маршруты оболочки (срез 1 + 2 + 3 + 4a + 4b + 5). */
export type AppPath =
  | '/'
  | '/cart'
  | '/procenka'
  | '/ai-selection'
  | '/photo-library'
  | '/avito'
  | '/orders'
  | '/site-orders'
  | '/requests'
  | '/warehouse'
  | '/finance'
  | '/documents'
  | '/settings'
  | '/staff'
  | '/reports'
  | '/audit'
  | '/help'

export interface NavItem {
  to: AppPath
  label: string
  icon: LucideIcon
  /** ID строки матрицы реализации — показывается в заглушке и подсказке. */
  matrixId: string
  permission?: Permission
  /** Раздел реально работает (не заглушка) — влияет на бейдж в обзоре. */
  ready?: boolean
}

export interface NavGroup {
  id: string
  label: string
  items: NavItem[]
}

/**
 * Группировка навигации: ежедневная работа отделена от денег и компании,
 * будущие группы (каталог, подключения) не сваливаются в один список.
 */
export const NAV_GROUPS: readonly NavGroup[] = [
  {
    id: 'work',
    label: 'Рабочий день',
    items: [
      { to: '/', label: 'Смена', icon: LayoutDashboard, matrixId: 'CORE-11', ready: true },
      {
        to: '/cart',
        label: 'Корзина',
        icon: ShoppingBasket,
        matrixId: 'SWD-001',
        permission: 'orders:write',
        ready: true,
      },
      { to: '/orders', label: 'Заказы', icon: ShoppingCart, matrixId: 'SWD-008', permission: 'orders:read', ready: true },
      { to: '/site-orders', label: 'Заказы с сайта', icon: Inbox, matrixId: 'SITE-ORD', permission: 'orders:read', ready: true },
      { to: '/requests', label: 'Запросы подбора', icon: Inbox, matrixId: 'SWD-014', permission: 'orders:read', ready: true },
      {
        to: '/warehouse',
        label: 'Склад',
        icon: Warehouse,
        matrixId: 'SWD-020',
        permission: 'warehouse:write',
        ready: true,
      },
    ],
  },
  {
    id: 'catalog',
    label: 'Каталог и закупки',
    items: [
      {
        to: '/procenka',
        label: 'Проценка',
        icon: Search,
        matrixId: 'SUPCAT-001',
        permission: 'catalog:read',
        ready: true,
      },
      {
        to: '/ai-selection',
        label: 'ИИ-подбор',
        icon: Sparkles,
        matrixId: 'NEW-AI-01',
        permission: 'catalog:read',
        ready: true,
      },
      {
        to: '/photo-library',
        label: 'Фотобиблиотека',
        icon: Images,
        matrixId: 'PHOTO-LIB',
        permission: 'catalog:read',
        ready: true,
      },
      {
        to: '/avito',
        label: 'Авито',
        icon: FileOutput,
        matrixId: 'AVITO-10G',
        permission: 'settings:manage',
        ready: true,
      },
    ],
  },
  {
    id: 'money',
    label: 'Деньги',
    items: [
      {
        to: '/finance',
        label: 'Финансы',
        icon: Wallet,
        matrixId: 'FIN-001',
        permission: 'finance:read',
        ready: true,
      },
      {
        to: '/reports',
        label: 'Отчёты',
        icon: BarChart3,
        matrixId: 'SWD-037',
        permission: 'reports:read',
        ready: true,
      },
    ],
  },
  {
    id: 'company',
    label: 'Компания',
    items: [
      { to: '/staff', label: 'Сотрудники', icon: Users, matrixId: 'NEW-STAFF-01', permission: 'staff:read', ready: true },
      {
        to: '/documents',
        label: 'Документы',
        icon: FileText,
        matrixId: 'SWD-033',
        permission: 'documents:read',
        ready: true,
      },
      { to: '/settings', label: 'Настройки', icon: Settings, matrixId: 'CORE-07', ready: true },
      {
        to: '/audit',
        label: 'Аудит',
        icon: ShieldCheck,
        matrixId: 'CORE-12',
        permission: 'audit:read',
        ready: true,
      },
      { to: '/help', label: 'Справка', icon: HelpCircle, matrixId: 'CORE-13', ready: true },
    ],
  },
]

export interface PlannedItem {
  label: string
  matrixId: string
  permission?: Permission
}

export interface PlannedGroup {
  id: string
  label: string
  items: PlannedItem[]
}

/** Ещё не реализованные разделы: честно помечены «скоро» и не кликабельны. */
export const PLANNED_GROUPS: readonly PlannedGroup[] = [
  {
    id: 'sales',
    label: 'Продажи и документы',
    items: [{ label: 'Клиенты', matrixId: 'SWD-014', permission: 'orders:read' }],
  },
  {
    id: 'catalog-more',
    label: 'Каталог: дополнительные разделы',
    items: [
      { label: 'Ценовые профили', matrixId: 'SUPCAT-013', permission: 'catalog:read' },
    ],
  },
]

/** Видимость пункта для роли: без права пункт не показывается (сервер всё равно проверит). */
export function canSeeNavItem(role: Role, item: { permission?: Permission }): boolean {
  return item.permission === undefined || can(role, item.permission)
}

export function visibleNavGroups(role: Role): NavGroup[] {
  return NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) => canSeeNavItem(role, item)),
  })).filter((group) => group.items.length > 0)
}

export function visiblePlannedGroups(role: Role): PlannedGroup[] {
  return PLANNED_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) => canSeeNavItem(role, item)),
  })).filter((group) => group.items.length > 0)
}

export interface PageMeta {
  title: string
  description: string
  /** Группа навигации для подсказки в шапке. */
  group?: string
}

export const PAGE_META: Record<string, PageMeta> = {
  '/': {
    title: 'Смена',
    description: 'Что происходит в магазине сейчас: очереди, счётчики компании и быстрые действия.',
    group: 'Рабочий день',
  },
  '/procenka': {
    title: 'Проценка',
    description: 'Поиск по артикулу в 10 источниках поставщиков: розничная цена, срок и наличие.',
    group: 'Каталог и закупки',
  },
  '/ai-selection': {
    title: 'ИИ-подбор',
    description: 'Предварительный подбор запчастей по VIN или фото СТС с проверкой подтверждённых офферов поставщиков.',
    group: 'Продажи',
  },
  '/photo-library': {
    title: 'Фотобиблиотека',
    description: 'Поиск фото по бренду/артикулу в локальном каталоге; приватные миниатюры и превью.',
    group: 'Каталог и закупки',
  },
  '/avito': {
    title: 'Авито',
    description: 'Профили XML-выгрузки, генерации с отчётом и guards, активация и feed по токену.',
    group: 'Каталог и закупки',
  },
  '/cart': {
    title: 'Корзина',
    description: 'Позиции из проценки и ручного ввода, количества, итоги и оформление заказа.',
    group: 'Рабочий день',
  },
  '/site-orders': { title: 'Заказы с сайта', description: 'Входящие заказы покупателей: состав и условия получения.', group: 'Продажи' },
  '/orders': {
    title: 'Заказы',
    description: 'Реестр и поиск заказов, карточка заказа с действиями по статусу.',
    group: 'Рабочий день',
  },
  '/warehouse': {
    title: 'Склад',
    description: 'Очередь приёмки, партии и движения: рабочее место склада.',
    group: 'Рабочий день',
  },
  '/finance': {
    title: 'Финансы',
    description: 'Финансовый журнал, ручные записи и сторно. Оплаты — в карточке заказа.',
    group: 'Деньги',
  },
  '/reports': {
    title: 'Отчёты',
    description: 'Фактические продажи/возвраты и управленческий отчёт прибыли.',
    group: 'Деньги',
  },
  '/documents': {
    title: 'Документы',
    description: 'Каталог 56 печатных форм, выпуск документов и повторная печать.',
    group: 'Компания',
  },
  '/staff': {
    title: 'Сотрудники',
    description: 'Приглашения по ссылке, роли и деактивация сотрудников.',
    group: 'Компания',
  },
  '/settings': {
    title: 'Настройки',
    description: 'Реквизиты компании, профиль, сессии, API-ключи и интеграции.',
    group: 'Компания',
  },
  '/audit': {
    title: 'Аудит',
    description: 'Журнал действий компании: только чтение и только владелец.',
    group: 'Компания',
  },
  '/help': {
    title: 'Справка',
    description: 'Как устроена CRM и какие ограничения действуют сейчас.',
    group: 'Компания',
  },
}

export function pageMetaFor(pathname: string): PageMeta {
  if (pathname.startsWith('/orders/')) {
    return {
      title: 'Карточка заказа',
      description: 'Статус, позиции, закупки, приёмка, выдача и история заказа.',
      group: 'Рабочий день',
    }
  }
  return PAGE_META[pathname] ?? { title: 'Раздел', description: 'Раздел CRM «AutoParts Demo».' }
}
