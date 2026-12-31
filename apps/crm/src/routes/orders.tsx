import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { Plus, ShoppingCart } from 'lucide-react'
import { useEffect, useState } from 'react'

import { RequirePermission } from '../components/RequirePermission'
import { OrderList, type OrderRegistryFilters } from '../features/orders/OrderList'
import { IncomingSiteOrders } from '../features/orders/IncomingSiteOrders'
import { useOrdersQuery } from '../features/orders/queries'
import { can } from '../lib/rbac'
import { useSession } from '../lib/session'

function OrdersScreen() {
  const session = useSession()
  const search = useSearch({ from: '/app/orders' })
  const navigate = useNavigate({ from: '/orders' })
  const role = session.status === 'authenticated' ? session.user.role : null

  const [searchInput, setSearchInput] = useState(search.search ?? '')
  const [limit, setLimit] = useState(20)
  const filters: OrderRegistryFilters = { status: search.status, search: searchInput }
  const ordersQuery = useOrdersQuery({ status: search.status, search: search.search, limit })

  // Синхронизация с URL (назад/вперёд), не затирая пробелы во время набора:
  // если необработанный ввод уже соответствует URL после trim, оставляем его.
  useEffect(() => {
    setSearchInput((current) => (current.trim() === (search.search ?? '') ? current : (search.search ?? '')))
  }, [search.search])

  // Смена фильтров начинает список заново.
  useEffect(() => {
    setLimit(20)
  }, [search.status, search.search])

  useEffect(() => {
    const normalized = searchInput.trim()
    if (normalized === (search.search ?? '')) {
      return
    }
    const timer = window.setTimeout(() => {
      void navigate({
        to: '/orders',
        search: {
          ...(search.status ? { status: search.status } : {}),
          ...(normalized ? { search: normalized } : {}),
        },
        replace: true,
      })
    }, 300)
    return () => window.clearTimeout(timer)
  }, [searchInput, search.search, search.status, navigate])

  function changeFilters(next: OrderRegistryFilters): void {
    setSearchInput(next.search)

    // Текстовый ввод навигируется отложенно (debounce), иначе trim() в URL
    // съедает пробелы прямо во время набора. Статус применяем сразу.
    if (next.status !== search.status) {
      void navigate({
        to: '/orders',
        search: {
          ...(next.status ? { status: next.status } : {}),
          ...(next.search.trim() ? { search: next.search.trim() } : {}),
        },
        replace: true,
      })
    }
  }

  if (role === null) {
    return null
  }

  const canWrite = can(role, 'orders:write')

  return (
    <OrderList
      orders={ordersQuery.data ?? []}
      filters={filters}
      isPending={ordersQuery.isPending}
      isFetching={ordersQuery.isFetching}
      error={ordersQuery.error}
      headerActions={
        <>
          <Link to="/site-orders" className="ov-btn ov-btn--secondary">Заказы с сайта</Link>
          {canWrite && <>
            <Link to="/procenka" className="ov-btn ov-btn--primary">
              <Plus aria-hidden="true" />
              Подобрать запчасть
            </Link>
            <Link to="/cart" className="ov-btn ov-btn--secondary">
              <ShoppingCart aria-hidden="true" />
              Корзина
            </Link>
          </>}
        </>
      }
      emptyHint={
        canWrite
          ? undefined
          : 'Список обновляется, когда менеджер или владелец оформляет заказ. Создание заказа вашей роли недоступно.'
      }
      emptyAction={
        canWrite ? (
          <Link to="/procenka" className="ov-btn ov-btn--secondary ov-btn--sm">
            Подобрать запчасть
          </Link>
        ) : (
          <button
            type="button"
            className="ov-btn ov-btn--secondary ov-btn--sm"
            onClick={() => void ordersQuery.refetch()}
          >
            Обновить список
          </button>
        )
      }
      onChangeFilters={changeFilters}
      onRetry={() => void ordersQuery.refetch()}
      canLoadMore={(ordersQuery.data?.length ?? 0) >= limit && limit < 50}
      onLoadMore={() => setLimit((current) => Math.min(50, current + 20))}
    />
  )
}

/** /orders — реестр заказов v2 (чтение доступно и бухгалтеру, действия — по правам). */
export function OrdersPage() {
  return <RequirePermission permission="orders:read"><OrdersScreen /></RequirePermission>
}

export function IncomingOrdersPage() {
  const session = useSession()
  return <RequirePermission permission="orders:read">
    {session.status === 'authenticated' && <IncomingSiteOrders key={session.company.id + session.user.id} companyId={session.company.id} userId={session.user.id} />}
  </RequirePermission>
}
