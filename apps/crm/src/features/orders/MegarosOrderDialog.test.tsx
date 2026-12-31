import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrderDetailDto, SupplierOrderPreflight } from '../../lib/orders-api'
import { SupplierOrderDialog } from './OrderDialogs'

const m = vi.hoisted(() => ({ create: vi.fn(), send: vi.fn(), check: vi.fn(), refetch: vi.fn(), save: vi.fn() }))
vi.mock('./queries', () => ({
  useCreateSupplierOrderMutation: () => ({ mutateAsync: m.create, isPending: false }),
  useSendSupplierOrderRawMutation: () => ({ mutateAsync: m.send, isPending: false }),
  useSaveSupplierOrderContactMutation: () => ({ mutateAsync: m.save, isPending: false }),
  useSupplierOrderPreflightQuery: (...args: unknown[]) => m.check(...args),
}))
const scope = 'a'.repeat(64)
const fixture: SupplierOrderPreflight = {
  supplierId: 'megaros', title: 'Мегарос', status: 'ready', currency: 'RUB', accountScope: scope, orderVersion: 1,
  capabilities: { submitOrder: true, checkOrder: false, partialDelivery: false, lineComments: false, paymentMethods: true },
  paymentMethods: [{id:'invoice', title:'По счёту'}],deliveryMethods:[{id:'dispatch',title:'Тестовый маршрут'}],
  addresses:[{id:'0',title:'Самовывоз',deliveryIds:[]},{id:'7',title:'Доставка в магазин',deliveryIds:[]}],
  shipmentOffices:[{id:'o',title:'Пункт получения'}],shipmentDates:[{id:'2030-12-25',title:'25 декабря'}],
  organizations:[],warnings:[],contact:null,
  positions:[{orderItemId:'item-1',brand:'DEMOX',article:'DEMOP001',name:'Свеча зажигания',qty:8,purchasePriceKopecks:14300}],
}
const order = { id:'synthetic', items:[{supplierId:'megaros',qty:8}] } as OrderDetailDto
function query(d: Partial<SupplierOrderPreflight> = {}, other: object = {}) {
  m.check.mockReturnValue({ data:{...fixture,...d}, isFetching:false, isError:false, refetch:m.refetch, ...other })
}
function mount() {
  const onDone=vi.fn()
  render(<SupplierOrderDialog order={order} onDone={onDone} open onOpenChange={()=>undefined}/>)
  return {onDone, send:()=>screen.getByRole('button',{name:'Отправить'}) as HTMLButtonElement}
}
async function choose(pickup = false) {
  const u=userEvent.setup()
  await u.selectOptions(screen.getByLabelText('Способ оплаты'), 'invoice')
  await u.selectOptions(screen.getByLabelText('Способ доставки'), 'dispatch')
  await u.selectOptions(screen.getByLabelText('Адрес или самовывоз'), pickup?'0':'7')
  if(pickup) await u.selectOptions(screen.getByLabelText('Офис самовывоза'),'o')
  await u.selectOptions(screen.getByLabelText('Дата отгрузки'),'2030-12-25')
}
beforeEach(()=>{vi.resetAllMocks();m.create.mockResolvedValue({id:'draft-qa'});m.send.mockResolvedValue({status:'sent'});query()})
afterEach(cleanup)

describe('Мегарос: настоящий диалог закупки без неявных условий',()=>{
 it.each([
  ['local_adapter_missing','Обновите интеграцию CRM'],['not_configured','Аккаунт не настроен'],['access_denied','Доступ отклонён поставщиком'],
  ['price_terms_unverified','Отправка приостановлена'],['megaros_reconcile','Нужна сверка закупки'],['megaros_already_ordered','Закупка уже оформлена']
 ])('отдельный статус %s; POST недоступен',(code,title)=>{
   query({status:'blocked_external',code,reason:'Причина для конкретного случая',warnings:[]})
   const t=mount();expect(screen.getByText(title)).toBeTruthy();expect(t.send().disabled).toBe(true)
   expect(m.create).not.toHaveBeenCalled();expect(m.send).not.toHaveBeenCalled()
   if(code==='megaros_reconcile'||code==='megaros_already_ordered') expect((screen.getByRole('button',{name:'Создать черновик'}) as HTMLButtonElement).disabled).toBe(true)
 })
 it('старый статус blocked_external без code не выдаётся за ответ Мегароса',()=>{
   query({status:'blocked_external',reason:'Поставщик не передаёт справочники для оформления заказа через API.'})
   const t=mount();expect(screen.queryByText(/не передаёт справочники/)).toBeNull();expect(screen.queryByText('Нет доступа')).toBeNull()
   expect(screen.getByText(/Права поставщика не проверены/)).toBeTruthy();expect(t.send().disabled).toBe(true)
 })
 it('ошибка GET не означает отказ, повторяет только проверку',()=>{
   query({}, {isError:true,data:undefined});const t=mount();expect(t.send().disabled).toBe(true)
   fireEvent.click(screen.getByRole('button',{name:'Повторить проверку условий'}));expect(m.refetch).toHaveBeenCalledOnce();expect(m.create).not.toHaveBeenCalled()
 })
 it('начальная загрузка: ни черновика, ни отправки',()=>{
   query({}, {isFetching:true,data:undefined});const t=mount()
   expect(screen.getByText('Проверяем условия…')).toBeTruthy();expect(t.send().disabled).toBe(true)
 })
 it('одиночные варианты не выбираются автоматически, самовывоз и офис выбирает пользователь; double click без дубля',async()=>{
   const t=mount();expect(t.send().disabled).toBe(true);expect((screen.getByLabelText('Способ оплаты') as HTMLSelectElement).value).toBe('')
   expect(screen.queryByLabelText('Офис самовывоза')).toBeNull();expect(screen.queryByLabelText(/Телефон контакта/)).toBeNull()
   await choose(true);expect(m.check).toHaveBeenLastCalledWith('synthetic','megaros',true,'0')
   const button=t.send();expect(button.disabled).toBe(false);fireEvent.click(button);fireEvent.click(button)
   await waitFor(()=>expect(m.send).toHaveBeenCalledOnce());expect(m.create).toHaveBeenCalledOnce()
   expect(m.create.mock.calls[0]?.[0]).toEqual({orderId:'synthetic',supplierId:'megaros',items:[{orderItemId:'item-1',qty:8}],params:{
      paymentMethodId:'invoice',deliveryMethodId:'dispatch',addressId:'0',shipmentOfficeId:'o',shipmentDate:'2030-12-25',accountScope:scope,
      partialDelivery:false,contactName:'',contactPhone:''}})
   expect(m.save).not.toHaveBeenCalled()
 })
 it('не отправляет даже при ready, если нет ни подтверждённого адреса, ни самовывоза',()=>{
   query({addresses:[],paymentMethods:[],deliveryMethods:[],shipmentOffices:[],shipmentDates:[]})
   const t=mount();expect(t.send().disabled).toBe(true);fireEvent.click(t.send());expect(m.send).not.toHaveBeenCalled()
 })
 it('сохранение только черновика не вызывает отправку',async()=>{
   query({code:'price_terms_unverified',capabilities:{...fixture.capabilities, submitOrder:false}})
   mount();fireEvent.click(screen.getByRole('button',{name:'Создать черновик'}));await waitFor(()=>expect(m.create).toHaveBeenCalledOnce());expect(m.send).not.toHaveBeenCalled()
 })
 it('переиспользует существующий черновик и подтверждает его состав',async()=>{
   query({existingDraft:{id:'already',items:[{orderItemId:'item-1',qty:5}]}})
   const t=mount();expect(screen.queryByRole('button',{name:'Создать черновик'})).toBeNull()
   expect((screen.getByRole('spinbutton') as HTMLInputElement).value).toBe('5');await choose()
   fireEvent.click(t.send());await waitFor(()=>expect(m.send).toHaveBeenCalledOnce());expect(m.create).not.toHaveBeenCalled()
   expect(m.send.mock.calls[0]?.[0]).toMatchObject({id:'already',override:{items:[{orderItemId:'item-1',qty:5}],params:{addressId:'7', accountScope:scope}}})
 })
 it('сверка: показывает только наблюдаемые номера, не подтверждает их',()=>{
   query({status:'blocked_external',code:'megaros_reconcile',observedExternalOrderIds:['TEST-63']}); const t=mount()
   expect(screen.getByText(/Номера для сверки: TEST-63/)).toBeTruthy();expect(t.send().disabled).toBe(true)
 })
 it('цена и доступность ответа поставщика показаны как предложение, не как фиксация суммы',()=>{
   query({positions:fixture.positions.map(p=>({...p,verifiedOffer:{unitPriceKopecks:14300,availableQty:15,deliveryDays:2}}))});mount()
   expect(screen.getByText(/доступно 15 шт.*срок 2 дн.*не фиксация суммы/)).toBeTruthy()
 })
 it('при смене аккаунта не использует старые выборы в новой сессии',async()=>{
   const t=mount();await choose();expect(t.send().disabled).toBe(false)
   query({accountScope:'b'.repeat(64)})
   fireEvent.change(screen.getByRole('spinbutton'),{target:{value:'10'}})
   expect(t.send().disabled).toBe(true);expect(screen.getByRole('alert').textContent).toMatch(/учётная запись.*изменилась/i)
 })
 it.each(['reconcile','disconnect'])('не предлагает повтор при неопределённом результате, %s',async kind=>{
   if(kind==='disconnect')m.send.mockRejectedValue(new Error('network'));else m.send.mockResolvedValue({status:'blocked_external',errorCode:'megaros_reconcile'})
   const t=mount(); await choose();fireEvent.click(t.send());await screen.findByRole('alert')
   expect(screen.getByText(/Не отправляйте повторно/i)).toBeTruthy()
   expect(t.send().disabled).toBe(true);fireEvent.click(t.send());expect(m.send).toHaveBeenCalledOnce()
 })
 it.each([undefined,'','wrong'])('не отправляет даже ready без корректной привязки к аккаунту %s',async accountScope=>{
   query(accountScope===undefined? {accountScope:undefined} as unknown as Partial<SupplierOrderPreflight>:{accountScope});const t=mount();await choose();expect(t.send().disabled).toBe(true)
 })
})
describe('Разовая авторизация руководителя',()=>{
 it('разрешено только полное подтверждённое количество; обязательны сохранённый адрес и реальная дата',async()=>{
   query({code:'one_time_risk_accepted',reason:'Итоговая сумма может измениться.',positions:fixture.positions.map(p=>({...p,verifiedOffer:{unitPriceKopecks:14300,availableQty:73,deliveryDays:2}}))});const a=mount();
   expect(screen.getByText('Разовая отправка согласована')).toBeTruthy();expect((screen.getByRole('spinbutton') as HTMLInputElement).disabled).toBe(true);
   expect(a.send().disabled).toBe(true);await choose();expect(a.send().disabled).toBe(false);fireEvent.click(a.send());await waitFor(()=>expect(m.send).toHaveBeenCalledTimes(1));expect(m.create.mock.calls[0]?.[0]).toMatchObject({items:[{orderItemId:'item-1',qty:8}]});
 });
 it('не отправляет вместо отсутствующей даты, даже при ready',async()=>{query({code:'one_time_risk_accepted',shipmentDates:[]});const a=mount();expect(screen.queryByLabelText('Дата отгрузки')).toBeNull();expect(a.send().disabled).toBe(true);fireEvent.click(a.send());expect(m.send).not.toHaveBeenCalled();});
});
