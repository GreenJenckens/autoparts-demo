import { Badge, Button, Input } from '@autopartsdemo/ui'
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'

import { safeFormatRub } from '../../lib/money'
import { describeOrderError, type SupplierOrderOption, type SupplierOrderPreflight } from '../../lib/orders-api'
import type { SupplierOrderDialogProps } from './OrderDialogs'
import { useCreateSupplierOrderMutation, useSendSupplierOrderRawMutation, useSupplierOrderPreflightQuery } from './queries'

type Props = SupplierOrderDialogProps & {
  suppliers: Array<{ supplierId: string; qty: number }>
  selected: string
  setSelected: (id: string) => void
  Shell: ComponentType<{ open: boolean; onOpenChange: (next: boolean) => void; title: string; description?: string; footer?: ReactNode; dismissible?: boolean; aboveShell?: boolean; children: ReactNode }>
}

const stateLabels: Record<string, string> = {
  access_denied: 'Доступ отклонён поставщиком',
  auth: 'Проверьте авторизацию аккаунта',
  contract_unsupported: 'Требуется другой контракт API',
  megaros_offer_unverified: 'Предложение не подтверждено',
  context_unavailable: 'Условия временно недоступны',
  not_configured: 'Аккаунт не настроен',
  local_adapter_missing: 'Обновите интеграцию CRM',
  price_terms_unverified: 'Отправка приостановлена',
  one_time_risk_accepted: 'Разовая отправка согласована',
  one_time_terms_pending: 'Уточните условия разовой отправки',
  fulfilment_unverified: 'Получение не согласовано',
  megaros_reconcile: 'Нужна сверка закупки',
  megaros_already_ordered: 'Закупка уже оформлена',
}

function stateTitle(d: SupplierOrderPreflight) {
  return (d.code && stateLabels[d.code]) || (d.status === 'ready' ? 'Условия получены' : 'Условия не подтверждены')
}

function Field({ label, options, value, onChange, disabled }: {
  label: string; options: SupplierOrderOption[]; value: string; onChange: (id: string) => void; disabled: boolean
}) {
  if (!options.length) return null
  return <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-muted">
    {label}
    <select className="h-10 w-full min-w-0 rounded-md border border-border bg-surface px-3 text-sm text-text"
      disabled={disabled} value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">Выберите вариант</option>
      {options.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}
    </select>
  </label>
}

function validOption(options: SupplierOrderOption[], value: string) {
  return options.length === 0 ? value === '' : options.some((o) => o.id === value)
}

// Mount a fresh form on every open, avoiding stale terms, stale acknowledgements
// and accidental carry-over between orders or suppliers.
export function MegarosOrderDialog(props: Props) {
  return props.open ? <MegarosForm {...props} /> : null
}

function MegarosForm({ Shell, open, onOpenChange, order, onDone, suppliers, selected, setSelected }: Props) {
  const [payment, pay] = useState(''), [delivery, deliver] = useState('')
  const [address, addr] = useState(''), [office, setOffice] = useState(''), [date, setDate] = useState('')
  const [quantities, setQuantities] = useState<Record<string, string>>({})
  const [notice, setNotice] = useState(''), [locked, setLocked] = useState(false)
  const mutex = useRef(false)
  const [working, setWorking] = useState(false)
  const query = useSupplierOrderPreflightQuery(order.id, selected, open, address || undefined)
  const create = useCreateSupplierOrderMutation(), send = useSendSupplierOrderRawMutation()
  const d = query.data?.supplierId === selected ? query.data : undefined
  const [firstScope, setFirstScope] = useState<string | null>(null)
  useEffect(() => { if (!firstScope && d?.accountScope) setFirstScope(d.accountScope) }, [d?.accountScope, firstScope])
  const scopeChanged = !!firstScope && !!d?.accountScope && firstScope !== d.accountScope
  const draft = d?.existingDraft
  const lines = draft ? d?.positions.filter(p => draft.items.some(i => i.orderItemId === p.orderItemId)) ?? [] : d?.positions ?? []
  const singleConsent = d?.code === 'one_time_risk_accepted' || d?.code === 'one_time_terms_pending'
  const units = (id: string, max: number) => {
    const fixed = draft?.items.find(i => i.orderItemId === id)?.qty
    const val = fixed ?? (singleConsent ? max : Number(quantities[id] ?? max))
    return Number.isSafeInteger(val) && val >= 1 && val <= max ? val : 0
  }
  const amount = lines.reduce((s, p) => s + units(p.orderItemId, p.qty) * (p.purchasePriceKopecks ?? 0), 0)
  const validRows = lines.length > 0 && lines.every(p => units(p.orderItemId, p.qty) > 0) &&
    (!draft || (lines.length === draft.items.length && draft.items.length === new Set(draft.items.map(i => i.orderItemId)).size))
  const payable = validRows && Number.isSafeInteger(amount) && amount > 0 && lines.every(p => p.purchasePriceKopecks !== null && Number.isSafeInteger(p.purchasePriceKopecks) && p.purchasePriceKopecks > 0)
  const reconciles = d?.code === 'megaros_reconcile' || d?.code === 'megaros_already_ordered'
  const busy = working || create.isPending || send.isPending
  const stable = !!d && !query.isError && !query.isFetching && !busy && !locked && !reconciles && !scopeChanged
  const offices = address === '0' ? d?.shipmentOffices ?? [] : []
  const dates = d?.shipmentDates ?? []
  const currencyOk = d?.currency === 'RUB'
  const canSend = stable && d.status === 'ready' && d.capabilities.submitOrder && /^[0-9a-f]{64}$/i.test(d.accountScope ?? '') && currencyOk && payable && lines.length === 1 &&
    (!singleConsent || lines.every(p => units(p.orderItemId, p.qty) === p.qty && p.verifiedOffer?.unitPriceKopecks === p.purchasePriceKopecks && p.verifiedOffer.availableQty >= p.qty)) &&
    validOption(d.paymentMethods, payment) && validOption(d.deliveryMethods, delivery) &&
    d.addresses.length > 0 && !!address && validOption(d.addresses, address) && validOption(offices, office) && dates.length > 0 && !!date && validOption(dates, date)
  const canDraft = stable && validRows && !draft

  async function submit(sendNow: boolean) {
    if (!d || mutex.current || (sendNow ? !canSend : !canDraft)) return
    mutex.current = true
    setWorking(true)
    setNotice('')
    const items = lines.map(p => ({ orderItemId: p.orderItemId, qty: units(p.orderItemId, p.qty) }))
    const params = { ...(payment ? { paymentMethodId: payment } : {}), ...(delivery ? { deliveryMethodId: delivery } : {}),
      ...(address ? { addressId: address } : {}), ...(office && address === '0' ? { shipmentOfficeId: office } : {}),
      ...(date ? { shipmentDate: date } : {}), ...(d.accountScope ? { accountScope: d.accountScope } : {}),
      partialDelivery: false, contactName: '', contactPhone: '' }
    let sending = false
    try {
      const saved = draft ?? await create.mutateAsync({ orderId: order.id, supplierId: selected, items, ...(sendNow ? { params } : {}) })
      if (sendNow) {
        sending = true
        const result = await send.mutateAsync(draft ? { id: saved.id, override: { items, params } } : saved.id)
        if (result.status !== 'sent') {
          // Even if locally safe, only fresh server preflight can distinguish pre-POST failure from an uncertain outcome.
          setLocked(true)
          setNotice(result.errorCode === 'megaros_reconcile' || !result.errorCode
            ? 'Результат требует сверки. Проверьте закупку в карточке заказа и у поставщика. Не отправляйте повторно.'
            : (result.errorMessage || 'Мегарос не подтвердил заказ. Проверьте причину в карточке закупки.'))
          return
        }
      }
      onDone()
      onOpenChange(false)
    } catch (err) {
      setLocked(true)
      setNotice(sending
        ? 'Связь прервалась или ответ не подтверждён. Перед любыми действиями сверьте закупку в CRM и у Мегароса. Не отправляйте повторно.'
        : 'Не удалось подтвердить состояние черновика. Проверьте закупки в карточке заказа. ' + describeOrderError(err))
    } finally {
      mutex.current = false
      setWorking(false)
    }
  }

  return <Shell aboveShell open={open} onOpenChange={onOpenChange} dismissible={!busy} title="Отправка заказа поставщику"
    description="Мегарос · отдельный заказ по API, без оформления общей корзины."
    footer={<>
      <Button variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>{locked ? 'Закрыть' : 'Отмена'}</Button>
      {!draft && <Button variant="secondary" disabled={!canDraft} onClick={() => void submit(false)}>Создать черновик</Button>}
      <Button disabled={!canSend} onClick={() => void submit(true)}>{busy ? 'Обрабатываем…' : 'Отправить'}</Button>
    </>}>
    <div className="flex min-w-0 flex-col gap-4">
      {suppliers.length > 1 && <Field label="Поставщик" options={suppliers.map(s => ({ id: s.supplierId, title: s.supplierId === 'megaros' ? 'Мегарос' : s.supplierId }))} value={selected} onChange={setSelected} disabled={busy} />}
      {scopeChanged && <p role="alert" className="text-sm text-text">Учётная запись Мегароса изменилась. Закройте окно и заново проверьте условия.</p>}
      {notice && <p role="alert" className="rounded-md border border-border p-3 text-sm text-text">{notice}</p>}
      <section aria-label="Условия Мегароса" className="rounded-md border border-border bg-surface px-3 py-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <strong className="text-sm text-text">Мегарос</strong>
          <Badge className="min-w-0 max-w-full whitespace-normal break-words" tone={d?.status === 'ready' && d.capabilities.submitOrder && !query.isError && !query.isFetching ? 'success' : 'warning'} dot>
            {query.isError ? 'Не удалось получить условия' : query.isFetching || !d ? 'Проверяем условия…' : stateTitle(d)}
          </Badge>
        </div>
        {query.isError ? <p className="mt-2 text-xs text-muted">Не удалось прочитать условия. Заказ не отправлялся.</p> : null}
        {!query.isError && d?.reason && <p className="mt-2 text-xs text-muted">{d.code ? d.reason : 'Сервер CRM не подтвердил условия. Права поставщика не проверены.'}</p>}
        {!query.isError && d?.warnings.filter(w => w !== d.reason).map((w, i) => <p key={i} className="mt-1 text-xs text-muted">{w}</p>)}
        {!query.isError && d?.status === 'ready' && <p className="mt-2 text-xs text-muted">Ответ на чтение условий не подтверждает право отправки. Черновик не оформляет заказ у поставщика.</p>}
        {reconciles && d?.observedExternalOrderIds?.length ? <p className="mt-2 break-words text-xs text-text">Номера для сверки: {d.observedExternalOrderIds.join(', ')}. Сами номера не подтверждают состав закупки.</p> : null}
        {!reconciles && !locked && !busy && (query.isError || d?.status === 'error') &&
          <button type="button" className="mt-2 text-sm underline" onClick={() => void query.refetch()}>Повторить проверку условий</button>}
      </section>
      {lines.length > 0 && <section><h4 className="text-sm font-semibold text-text">Позиции закупки</h4>
        <ul className="mt-2 flex flex-col gap-2">{lines.map(p => <li key={p.orderItemId} className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border p-3">
          <div className="min-w-0"><p className="break-words text-sm font-medium text-text">{p.brand} {p.article}</p>
            <p className="break-words text-xs text-muted">{p.name}</p>
            <p className="text-xs text-muted">{p.purchasePriceKopecks === null ? 'Закупочная цена не указана' : safeFormatRub(p.purchasePriceKopecks) + ' / шт. по заказу CRM'}</p>
            {p.verifiedOffer && <p className="mt-1 text-xs text-muted">По ответу Мегароса: {safeFormatRub(p.verifiedOffer.unitPriceKopecks)} / шт. · доступно {p.verifiedOffer.availableQty} шт. · срок {p.verifiedOffer.deliveryDays} дн. Это предложение, не фиксация суммы.</p>}
          </div>
          <Input aria-label={`Количество ${p.brand} ${p.article}`} type="number" min={1} max={p.qty} step={1}
            className="w-20" disabled={busy || !!draft || locked || reconciles || singleConsent}
            value={draft?.items.find(i => i.orderItemId === p.orderItemId)?.qty ?? (singleConsent ? p.qty : quantities[p.orderItemId] ?? p.qty)}
            onChange={e => setQuantities(v => ({ ...v, [p.orderItemId]: e.target.value }))} />
        </li>)}</ul>
        <p className="mt-2 text-right text-sm font-semibold text-text">{payable ? 'Сумма по заказу CRM: ' + safeFormatRub(amount) : 'Сумма по заказу CRM не подтверждена'}</p>
      </section>}
      {d && !reconciles && <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <Field label="Способ оплаты" options={d.paymentMethods} value={payment} onChange={pay} disabled={busy || locked} />
        <Field label="Способ доставки" options={d.deliveryMethods} value={delivery} onChange={id => { deliver(id); addr(''); setDate(''); setOffice('') }} disabled={busy || locked} />
        <Field label="Адрес или самовывоз" options={d.addresses} value={address} onChange={id => { addr(id); setDate(''); setOffice('') }} disabled={busy || locked} />
        <Field label="Офис самовывоза" options={offices} value={office} onChange={setOffice} disabled={busy || locked} />
        <Field label="Дата отгрузки" options={dates} value={date} onChange={setDate} disabled={busy || locked || query.isFetching} />
      </div>}
      {lines.length > 1 && <p className="text-xs text-muted">Для отправки по этому сценарию требуется ровно одна позиция Мегароса.</p>}
      {draft && <p className="text-xs text-muted">Используется существующий черновик. Новая закупка в CRM не создаётся.</p>}
      <p className="text-xs text-muted">Проверка читает условия и не оформляет закупку. «Отправить» создаёт настоящий заказ. Контакты покупателя не передаются.</p>
    </div>
  </Shell>
}
