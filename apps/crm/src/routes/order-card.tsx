import { useNavigate, useParams } from '@tanstack/react-router'

import { RequirePermission } from '../components/RequirePermission'
import { OrderCardV2Error, OrderCardV2Loading } from '../features/orders/OrderCardV2States'
import { OrderCardView } from '../features/orders/OrderCard'
import { useOrderQuery } from '../features/orders/queries'
import { describeOrderError } from '../lib/orders-api'
import { useSession } from '../lib/session'

function OrderCardScreen() {
  const session = useSession()
  const navigate = useNavigate()
  const { orderId } = useParams({ from: '/app/orders/$orderId' })
  const orderQuery = useOrderQuery(orderId)
  const role = session.status === 'authenticated' ? session.user.role : null

  function back(): void {
    void navigate({ to: '/orders' })
  }

  if (role === null) {
    return null
  }

  if (orderQuery.isPending) {
    return <OrderCardV2Loading onBack={back} />
  }

  if (orderQuery.error || !orderQuery.data) {
    return (
      <OrderCardV2Error
        description={
          orderQuery.error
            ? describeOrderError(orderQuery.error)
            : 'Сервер не вернул данные заказа. Возможно, он удалён или нет доступа.'
        }
        onRetry={() => void orderQuery.refetch()}
        onBack={back}
      />
    )
  }

  return <OrderCardView order={orderQuery.data} role={role} onBack={back} isFetching={orderQuery.isFetching} />
}

/** /orders/:orderId — карточка заказа v2 (чтение orders:read, действия — по правам). */
export function OrderCardPage() {
  return (
    <RequirePermission permission="orders:read">
      <OrderCardScreen />
    </RequirePermission>
  )
}
