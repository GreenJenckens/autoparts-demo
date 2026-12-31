import { Link } from '@tanstack/react-router'
import './incoming-site-orders.css'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { apiFetch, describeApiError } from '../../lib/api'

interface IncomingOrder {
  id: string
  number: string
  status: string
  createdAt: string
  totalKopecks: number
  customerName: string
  phone: string
  email: string
  deliveryMethod: 'pickup' | 'delivery'
  address: string | null
  comment: string | null
  items: Array<{ id: string; brand: string; article: string; name: string; priceKopecks: number; quantity: number; deliveryDays: number }>
}
const money = (n: number) => new Intl.NumberFormat('ru-RU', {style:'currency', currency:'RUB'}).format(n/100)
const statuses: Record<string,string> = {new:'Новый',confirmed:'Подтверждён',processing:'В работе',ready:'Готов',completed:'Завершён',cancelled:'Отменён'}

export function IncomingSiteOrders({companyId, userId}: {companyId: string; userId: string}) {
  const [offset, setOffset] = useState(0)
  const limit = 20
  const data = useQuery({
    queryKey: ['incoming-site-orders',companyId,userId,offset],
    queryFn: ({signal}) => apiFetch<{items: IncomingOrder[]; hasMore: boolean}>(`/incoming-site-orders?offset=${offset}&limit=${limit}`, {signal}),
    staleTime: 0,
  })
  return <section className="site-inbox" aria-labelledby="incoming-site-orders-title">
    <div className="site-inbox__head"><div>
      <Link to="/orders">← Реестр заказов CRM</Link>
      <h1 id="incoming-site-orders-title">Заказы с сайта</h1>
      <p>Здесь можно посмотреть состав заказа и способ получения. Просмотр не отправляет заказ поставщику.</p>
    </div>
    <button type="button" className="ov-btn ov-btn--secondary" disabled={data.isFetching} onClick={() => void data.refetch()}>Обновить список</button></div>
    {data.isPending && <p role="status">Загружаем заказы с сайта…</p>}
    {data.isError && <p role="alert">{describeApiError(data.error)}</p>}
    {data.isSuccess && !data.data.items.length && <p>Заказов с сайта на этой странице нет.</p>}
    {data.data?.items.map(order => <details key={order.id}>
      <summary><span><strong>{order.number}</strong><span className="site-inbox__status">{statuses[order.status] ?? order.status}</span></span><b>{money(order.totalKopecks)}</b></summary>
      <div className="site-inbox__detail">
      <p>{new Date(order.createdAt).toLocaleString('ru-RU', { timeZone:'Etc/GMT-6' })} (Примероград)</p>
      <p>{order.customerName} · {order.phone} · {order.email}</p>
      <p>{order.deliveryMethod === 'pickup' ? 'Самовывоз' : 'Доставка: ' + (order.address ?? 'уточнить адрес')}</p>
      {order.comment && <p>Комментарий: {order.comment}</p>}
      <ul>{order.items.map(line => <li key={line.id}><strong>{line.brand} {line.article}</strong> · {line.name} · {line.quantity} × {money(line.priceKopecks)} · срок {line.deliveryDays} дн.</li>)}</ul>
      </div>
    </details>)}
    {(offset > 0 || data.data?.hasMore) && <nav aria-label="Страницы заказов с сайта">
      <button type="button" disabled={data.isFetching || offset === 0} onClick={() => setOffset(Math.max(0,offset-limit))}>Назад</button>
      <button type="button" disabled={data.isFetching || !data.data?.hasMore} onClick={() => setOffset(offset + limit)}>Дальше</button>
    </nav>}
  </section>
}
