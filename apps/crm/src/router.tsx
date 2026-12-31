import type { QueryClient } from '@tanstack/react-query'
import {
  Outlet,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  isRedirect,
  redirect,
} from '@tanstack/react-router'
import { Button, Status } from '@autopartsdemo/ui'
import { lazy, Suspense, useState } from 'react'

import { ApiUnavailableScreen, FullPageLoading, NotFoundScreen } from './components/StateScreens'
import { queryClient, setupStatusQueryOptions } from './lib/query-client'
import { parseSearchParams, stringifySearchParams } from './lib/search-serializer'
import { saveReturnTo } from './lib/return-to'
import { ensureSession, refreshSession, useSession } from './lib/session'
import { parseProcenkaSearch, type ProcenkaSearch } from './features/catalog/filters'
import { parseOrderRegistrySearch, parseWarehouseSearch } from './features/orders/registry-search'
import { parseJournalSearch } from './lib/finance-model'
import { parseDocumentCatalogSearch } from './lib/documents-model'
import { lazyPage } from './lib/lazy-page'
import { DashboardPage } from './routes/dashboard'
import { LoginPage } from './routes/login'

/**
 * Code-splitting по маршрутам: тяжёлые разделы (заказы, склад, проценка,
 * финансы, документы, настройки, сотрудники, аудит, отчёты, справка) грузятся
 * отдельными чанками. Eager остаётся обычный вход; оболочка и другие формы загружаются отдельно —
 * первый экран не тянет код всех разделов.
 */
const AppShell = lazy(() => import('./components/AppShell').then(({ AppShell }) => ({ default: AppShell })))
const InvitePage = lazyPage(() => import('./routes/invite'), 'InvitePage')
const ResetPage = lazyPage(() => import('./routes/reset'), 'ResetPage')
const SetupPage = lazyPage(() => import('./routes/setup'), 'SetupPage')
const LazyIncomingPage = lazyPage(() => import('./routes/orders'), 'IncomingOrdersPage')
const LazyOrdersPage = lazyPage(() => import('./routes/orders'), 'OrdersPage')
const LazyRequestsPage = lazyPage(() => import('./routes/requests'), 'RequestsPage')
const LazyOrderCardPage = lazyPage(() => import('./routes/order-card'), 'OrderCardPage')
const LazyCartPage = lazyPage(() => import('./routes/cart'), 'CartPage')
const LazyWarehousePage = lazyPage(() => import('./routes/warehouse'), 'WarehousePage')
const LazyProcenkaPage = lazyPage(() => import('./routes/procenka'), 'ProcenkaPage')
const LazyAiSelectionPage = lazyPage(() => import('./routes/ai-selection'), 'AiSelectionPage')
const LazyPhotosPage = lazyPage(() => import('./routes/photos'), 'PhotoLibraryPage')
const LazyAvitoPage = lazyPage(() => import('./routes/avito'), 'AvitoPage')
const LazyFinancePage = lazyPage(() => import('./routes/finance'), 'FinancePage')
const LazyDocumentsPage = lazyPage(() => import('./routes/documents'), 'DocumentsPage')
const LazySettingsPage = lazyPage(() => import('./routes/settings'), 'SettingsPage')
const LazyStaffPage = lazyPage(() => import('./routes/staff'), 'StaffPage')
const LazyAuditPage = lazyPage(() => import('./routes/audit'), 'AuditPage')
const LazyReportsPage = lazyPage(() => import('./routes/reports'), 'ReportsPage')
const LazyHelpPage = lazyPage(() => import('./routes/help'), 'HelpPage')

/** Search-объекты простых экранов: только строки, без вложенных структур. */
function readStringParam(search: Record<string, unknown>, key: string): string | undefined {
  const value = search[key]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

export interface SettingsSearch {
  tab?: string
}

export interface AuditSearch {
  action?: string
  entity?: string
  actor?: string
  from?: string
  to?: string
}

export interface ReportsSearch {
  tab?: string
  preset?: string
  from?: string
  to?: string
  groupBy?: string
}

function parseSettingsSearch(search: Record<string, unknown>): SettingsSearch {
  const tab = readStringParam(search, 'tab')
  return tab === undefined ? {} : { tab }
}

function parseAuditSearchParams(search: Record<string, unknown>): AuditSearch {
  const result: AuditSearch = {}
  const action = readStringParam(search, 'action')
  const entity = readStringParam(search, 'entity')
  const actor = readStringParam(search, 'actor')
  const from = readStringParam(search, 'from')
  const to = readStringParam(search, 'to')
  if (action !== undefined) result.action = action
  if (entity !== undefined) result.entity = entity
  if (actor !== undefined) result.actor = actor
  if (from !== undefined) result.from = from
  if (to !== undefined) result.to = to
  return result
}

function parseReportsSearchParams(search: Record<string, unknown>): ReportsSearch {
  const result: ReportsSearch = {}
  for (const key of ['tab', 'preset', 'from', 'to', 'groupBy'] as const) {
    const value = readStringParam(search, key)
    if (value !== undefined) {
      result[key] = value
    }
  }
  return result
}

export interface RouterContext {
  queryClient: QueryClient
}

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: () => <Outlet />,
  notFoundComponent: NotFoundScreen,
  errorComponent: ({ error, reset }) => (
    <div className="mx-auto flex min-h-dvh w-full max-w-lg items-center px-4">
      <Status
        kind="error"
        className="w-full"
        title="Ошибка интерфейса"
        description={error instanceof Error ? error.message : 'Неизвестная ошибка. Обновите страницу.'}
        actions={
          <Button variant="secondary" onClick={reset}>
            Повторить
          </Button>
        }
      />
    </div>
  ),
})

/** Вход. Если сессия уже есть — сразу в CRM, без мигания формы. */
const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  component: LoginPage,
  beforeLoad: async () => {
    const session = await ensureSession()
    if (session.status === 'authenticated') {
      throw redirect({ to: '/' })
    }
  },
})

/** Первичная настройка: только пока компании нет и пользователь не вошёл. */
const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/setup',
  component: SetupPage,
  beforeLoad: async ({ context }) => {
    const session = await ensureSession()
    if (session.status === 'authenticated') {
      throw redirect({ to: '/' })
    }
    try {
      const status = await context.queryClient.ensureQueryData(setupStatusQueryOptions())
      if (status.companyExists) {
        throw redirect({ to: '/login' })
      }
    } catch (error) {
      if (isRedirect(error)) {
        throw error
      }
      // API недоступен — страница покажет честное состояние, а не «форму-пустышку».
    }
  },
})

/** Публичный экран принятия приглашения: без сессии, токен одноразовый. */
const inviteRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/invite/$token',
  component: InvitePage,
})

/** Публичный экран сброса пароля по одноразовой ссылке. */
const resetRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/reset/$token',
  component: ResetPage,
})

/** Защищённый layout: без сессии — на вход. */
const appLayoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'app',
  component: AppLayout,
  beforeLoad: async ({ location, preload }) => {
    const session = await ensureSession()
    if (session.status === 'anonymous') {
      if (!preload) saveReturnTo(location.href)
      throw redirect({ to: '/login', replace: true })
    }
  },
})

function AppLayout() {
  const session = useSession()
  const [retrying, setRetrying] = useState(false)

  async function handleRetry(): Promise<void> {
    setRetrying(true)
    try {
      const next = await refreshSession()
      if (next.status === 'anonymous') {
        saveReturnTo(window.location.pathname + window.location.search + window.location.hash)
        await router.navigate({ to: '/login', replace: true })
      }
    } finally {
      setRetrying(false)
    }
  }

  if (session.status === 'unavailable') {
    return (
      <ApiUnavailableScreen
        title="Сервер CRM недоступен"
        message={session.message}
        code={session.code}
        onRetry={() => void handleRetry()}
        busy={retrying}
      />
    )
  }

  if (session.status !== 'authenticated') {
    return <FullPageLoading />
  }

  return (
    <Suspense fallback={<FullPageLoading />}>
      <AppShell>
        <Outlet />
      </AppShell>
    </Suspense>
  )
}

const dashboardRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/',
  component: DashboardPage,
})

const incomingRoute = createRoute({
  getParentRoute: () => appLayoutRoute, path: '/site-orders', component: LazyIncomingPage,
})

const ordersRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/orders',
  validateSearch: (search: Record<string, unknown>) => parseOrderRegistrySearch(search),
  component: LazyOrdersPage,
})

/** Карточка заказа: /orders/:orderId. */
const requestsRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/requests',
  component: LazyRequestsPage,
})

/** Карточка заказа: /orders/:orderId. */
const orderCardRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/orders/$orderId',
  component: LazyOrderCardPage,
})

const cartRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/cart',
  component: LazyCartPage,
})

const warehouseRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/warehouse',
  validateSearch: (search: Record<string, unknown>) => parseWarehouseSearch(search),
  component: LazyWarehousePage,
})

/** Проценка: фильтры и активный поиск живут в URL (ссылку можно сохранить). */
const procenkaRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/procenka',
  validateSearch: (search: Record<string, unknown>): ProcenkaSearch => parseProcenkaSearch(search),
  component: LazyProcenkaPage,
})

const aiSelectionRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/ai-selection',
  component: LazyAiSelectionPage,
})

const photosRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/photo-library',
  component: LazyPhotosPage,
})

const avitoRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/avito',
  component: LazyAvitoPage,
})

const financeRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/finance',
  validateSearch: (search: Record<string, unknown>) => parseJournalSearch(search),
  component: LazyFinancePage,
})

const documentsRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/documents',
  validateSearch: (search: Record<string, unknown>) => parseDocumentCatalogSearch(search),
  component: LazyDocumentsPage,
})

const settingsRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/settings',
  validateSearch: (search: Record<string, unknown>): SettingsSearch => parseSettingsSearch(search),
  component: LazySettingsPage,
})

const staffRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/staff',
  component: LazyStaffPage,
})

const auditRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/audit',
  validateSearch: (search: Record<string, unknown>): AuditSearch => parseAuditSearchParams(search),
  component: LazyAuditPage,
})

const reportsRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/reports',
  validateSearch: (search: Record<string, unknown>): ReportsSearch => parseReportsSearchParams(search),
  component: LazyReportsPage,
})

const helpRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/help',
  component: LazyHelpPage,
})

const routeTree = rootRoute.addChildren([
  loginRoute,
  setupRoute,
  inviteRoute,
  resetRoute,
  appLayoutRoute.addChildren([
    dashboardRoute,
    cartRoute,
    ordersRoute,
    incomingRoute,
    requestsRoute,
    orderCardRoute,
    warehouseRoute,
    procenkaRoute,
    aiSelectionRoute,
    photosRoute,
    avitoRoute,
    financeRoute,
    documentsRoute,
    settingsRoute,
    staffRoute,
    auditRoute,
    reportsRoute,
    helpRoute,
  ]),
])

/** Роутер на code-based конфигурации (без кодогенерации плагина). */
export const router = createRouter({
  routeTree,
  context: { queryClient },
  defaultPreload: 'intent',
  scrollRestoration: true,
  // Свои сериализаторы: числовой артикул в URL не оборачивается в кавычки (см. lib/search-serializer.ts).
  parseSearch: parseSearchParams,
  stringifySearch: stringifySearchParams,
})

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
