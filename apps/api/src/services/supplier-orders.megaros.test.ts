import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { auditLog, orderItems, orders, quoteOffers, quoteSearches, supplierOrders } from '@autopartsdemo/db';
import { createSupplierRegistry, createSupplierRegistryFromAdapters, type Offer, type SupplierAdapter,
  type SupplierOrderRequest, type SupplierOrderResult } from '@autopartsdemo/integrations';
import { getCompany, login, requestSecurity, setupCompany, useTestApp } from '../test/helpers.js';
import { markSupplierOrderSent, preflightSupplierOrder, sendSupplierOrder, toSupplierOrderQueueItem } from './supplier-orders.js';

const scope='9'.repeat(64);
const hit:Offer={brand:'DEMOX',article:'DEMOP001',name:'Тест',supplierId:'megaros',purchasePriceKopecks:14300,
  deliveryDays:2,isOriginal:true,warehouseId:'0731',supplierProductId:'KEY',quantity:24,
  supplierMeta:{packing:1,minDeadlineHours:24,maxDeadlineHours:48}};
const base=createSupplierRegistry();
let offers:Offer[]=[];
let contextLine:SupplierOrderRequest['megarosLocalLine'];
const observed={supplierOrderNumber:'731',unitPriceKopecks:27750,quantity:8,accountOrderSumKopecks:338000,
  deliveryCostKopecks:5000,checkoutQuoteKopecks:114400,commercialTerms:'one_time_risk_accepted' as const};
let submit:(input:SupplierOrderRequest)=>Promise<SupplierOrderResult>;
const adapter:SupplierAdapter={...base.adapters.megaros,status:()=> 'ready',orderAccountScope:()=>scope,
  async searchByArticle(){return {status:'ready',supplierId:'megaros',offers,partial:false,warnings:[],fetchedAt:new Date().toISOString()};},
  async loadOrderContext(input){contextLine=input?.megarosLocalLine;return {supplierId:'megaros',title:'Мегарос',status:'ready',
    capabilities:{partialDelivery:false,paymentMethods:false,submitOrder:true,lineComments:false,checkOrder:false},
    paymentMethods:[],deliveryMethods:[],addresses:[],organizations:[],warnings:[],currency:'RUB'};},
  submitOrder:(input)=>submit(input)};
const suppliers=createSupplierRegistryFromAdapters({...base.adapters,megaros:adapter});
const ctx=useTestApp({suppliers});
let calls:SupplierOrderRequest[]=[];
beforeEach(()=>{contextLine=undefined;calls=[];offers=[hit];submit=async input=>{
  calls.push(input);return {status:'ready',supplierId:'megaros',externalOrderIds:['731']};
};});
async function fixture(){
  const owner=await setupCompany(ctx.app),auth=await login(ctx.app),company=await getCompany(ctx.db);
  const [search]=await ctx.db.insert(quoteSearches).values({companyId:company.id,userId:owner.id,article:hit.article,
    requestId:randomUUID(),status:'completed'}).returning();
  const [quote]=await ctx.db.insert(quoteOffers).values({searchId:search!.id,supplierId:'megaros',brand:hit.brand,
    article:hit.article,name:'Тест',quantity:24,purchasePriceKopecks:14300,deliveryDays:2,isOriginal:true,
    warehouseId:'0731'}).returning();
  const [order]=await ctx.db.insert(orders).values({companyId:company.id,clientName:'Синтетическое имя',
    clientPhone:'+70000000001',requestId:randomUUID(),status:'confirmed',totalRetailKopecks:450000,
    totalPurchaseKopecks:114400}).returning();
  const [item]=await ctx.db.insert(orderItems).values({orderId:order!.id,position:1,supplierId:'megaros',
    brand:'DEMOX',article:hit.article,name:'Тест',qty:8,deliveryDays:2,purchasePriceKopecks:14300,
    retailPriceKopecks:37500,isOriginal:true,quoteOfferId:quote!.id}).returning();
  const route='/api/v1/orders/'+order!.id+'/supplier-orders';
  const sec=requestSecurity(auth.cookies);
  const params={accountScope:scope,paymentMethodId:'18',deliveryMethodId:'0',shipmentOfficeId:'42',
    shipmentDate:'2030-12-29',contactName:'',contactPhone:''};
  const payload={supplierId:'megaros',items:[{orderItemId:item!.id,qty:8}],params};
  const create=()=>ctx.app.inject({method:'POST',url:route,...sec,payload});
  const resp=await create(); expect(resp.statusCode,resp.body).toBe(201);
  const id:string=resp.json().supplierOrder.id;
  const send=(body?:Record<string,unknown>)=>ctx.app.inject({method:'POST',url:'/api/v1/supplier-orders/'+id+'/send',...sec,
    ...(body?{payload:body}:{})});
  const row=async()=> (await ctx.db.select().from(supplierOrders).where(eq(supplierOrders.id,id)))[0]!;
  const status=async()=> (await ctx.db.select().from(orders).where(eq(orders.id,order!.id)))[0]!.status;
  return {id,item:item!,order:order!,owner,company,row,create,send,status,params,payload,
    preflight:()=>ctx.app.inject({method:'GET',url:route+'/preflight?supplierId=megaros',...sec})};
}
describe('Мегарос: ровно одна durable attempt без контактов клиента',()=>{
  it('черновик не двигает заказ, согласованный send передаёт точную строку и подтверждает статус',async()=>{
    const f=await fixture();
    expect(await f.status()).toBe('confirmed');
    const pre=(await f.preflight()).json();
    expect(pre.existingDraft).toEqual({id:f.id,items:[{orderItemId:f.item.id,qty:8}]});
    expect(pre.positions[0].verifiedOffer).toEqual({unitPriceKopecks:14300,availableQty:24,deliveryDays:2});
    const expectedScope={companyId:f.company.id,orderId:f.order.id,orderItemId:f.item.id,quoteOfferId:f.item.quoteOfferId,
      brand:'DEMOX',article:'DEMOP001',quantity:8,warehouseId:'0731',unitPriceKopecks:14300,deliveryDays:2};
    expect(contextLine).toEqual(expectedScope);expect(pre).not.toHaveProperty('megarosLocalLine');
    expect(pre.accountScope).toBe(scope);expect(pre.contact).toBeNull();
    const r=await f.send();expect(r.json(),r.body).toMatchObject({status:'sent',externalOrderId:'731'});
    expect(calls).toHaveLength(1);expect(calls[0]).toMatchObject({requestId:f.id,accountScope:scope,historySince:f.order.createdAt.toISOString(),
      contact:{name:'',phone:''},paymentId:'18',deliveryId:'0',shipmentOfficeId:'42',shipmentDate:'2030-12-29',
      lines:[{offer:hit,quantity:8}]});
    expect(calls[0]?.megarosLocalLine).toEqual(expectedScope);
    expect((await f.row()).params?.attempt).toMatchObject({clientOrderNumber:f.id,megarosLocalLine:expectedScope});
    expect(await f.status()).toBe('supplier_ordered');
    expect((await f.preflight()).json().code).toBe('megaros_already_ordered');
    expect((await f.send()).json().externalOrderId).toBe('731');expect(calls).toHaveLength(1);
  });
  it('точная квитанция после допуска переменной цены остаётся наблюдением, не меняет оплату клиента',async()=>{
    const f=await fixture();
    submit=async input=>{calls.push(input);return {status:'ready',supplierId:'megaros',externalOrderIds:['731'],megarosReceipt:observed};};
    expect((await f.send()).json()).toMatchObject({status:'sent',externalOrderId:'731'});
    expect((await f.row()).params?.megarosReceipt).toEqual(observed);
    const [audit]= (await ctx.db.select().from(auditLog).where(eq(auditLog.entityId,f.id))).filter(a=>a.action==='supplier_order.sent');
    expect(audit?.metadata).toMatchObject({method:'api',megarosReceipt:observed});
    const [order]=await ctx.db.select().from(orders).where(eq(orders.id,f.order.id));
    const [item]=await ctx.db.select().from(orderItems).where(eq(orderItems.id,f.item.id));
    expect(order).toMatchObject({totalRetailKopecks:450000,totalPurchaseKopecks:114400,status:'supplier_ordered'});
    expect(item).toMatchObject({retailPriceKopecks:37500,purchasePriceKopecks:14300});
    await f.send();expect(calls).toHaveLength(1);
  });
  it.each(['partial','id','qty','quote','invalid'])('наблюдение %s не подтверждает заказ и не разрешает повтор',async mode=>{
    const f=await fixture();
    const receipt={...observed,...(mode==='id'?{supplierOrderNumber:'732'}:mode==='qty'?{quantity:11}:
      mode==='quote'?{checkoutQuoteKopecks:33}:mode==='invalid'?{deliveryCostKopecks:-1}:{})};
    submit=async input=>{calls.push(input);return mode==='partial'
      ? {status:'error',supplierId:'megaros',reconciliationRequired:true,observedExternalOrderIds:['731'],megarosReceipt:receipt,
         error:{code:'invalid_response',message:'Demo part',supplierId:'megaros',retryable:false}}
      : {status:'ready',supplierId:'megaros',externalOrderIds:['731'],megarosReceipt:receipt};};
    expect((await f.send()).json().errorCode).toBe('megaros_reconcile');
    const row=await f.row();expect(row.externalOrderId).toBeNull();expect(await f.status()).toBe('confirmed');
    const ev=(await ctx.db.select().from(auditLog).where(eq(auditLog.entityId,f.id))).filter(x=>x.action==='supplier_order.reconciliation_required');
    expect(ev).toHaveLength(1);
    if(mode==='invalid'){expect(row.params?.megarosReceipt).toBeUndefined();expect(ev[0]?.metadata).not.toHaveProperty('megarosReceipt');}
    else {expect(row.params?.megarosReceipt).toEqual(receipt);expect(ev[0]?.metadata).toMatchObject({megarosReceipt:receipt});}
    expect((await f.send()).json().errorCode).toBe('megaros_reconcile');expect(calls).toHaveLength(1);
  });
  it.each(['different_order','tenant_scope','partial_qty','different_item','not_confirmed','multiple_lines'])(
    'нельзя выдать допуск для несоответствующей области %s',async mode=>{
    const f=await fixture();
    if(mode==='different_order'){
      const [other]=await ctx.db.insert(orders).values({companyId:f.company.id,clientName:'QA other order',clientPhone:'+70000000001',
        requestId:randomUUID(),status:'confirmed',totalRetailKopecks:1000}).returning();
      await ctx.db.update(orderItems).set({orderId:other!.id}).where(eq(orderItems.id,f.item.id));
    }
    if(mode==='tenant_scope'){
      const foreignId=randomUUID(); // Schema permits only one company; wrong caller identity must not see this row.
      await expect(preflightSupplierOrder(ctx.db,{companyId:foreignId,userId:f.owner.id,userName:'QA',orderId:f.order.id,
        supplierId:'megaros',suppliers})).rejects.toThrow('Заказ не найден');
      await expect(sendSupplierOrder(ctx.db,{companyId:foreignId,userId:f.owner.id,supplierOrderId:f.id,suppliers})).rejects.toThrow('не найден');
      expect(contextLine).toBeUndefined();expect(calls).toHaveLength(0);expect((await f.row()).params?.attempt).toBeUndefined();
      return;
    }
    if(mode==='partial_qty')await ctx.db.update(orderItems).set({qty:13}).where(eq(orderItems.id,f.item.id));
    if(mode==='different_item')await ctx.db.update(orderItems).set({isOriginal:false}).where(eq(orderItems.id,f.item.id));
    if(mode==='not_confirmed')await ctx.db.update(orders).set({status:'supplier_ordered'}).where(eq(orders.id,f.order.id));
    if(mode==='multiple_lines')await ctx.db.insert(orderItems).values({orderId:f.order.id,position:2,supplierId:'megaros',brand:'QA',
      article:'OTHER',name:'QA',qty:1,deliveryDays:2,purchasePriceKopecks:10,retailPriceKopecks:20,isOriginal:true});
    await f.preflight();expect(contextLine).toBeUndefined();
    const sent=await f.send();expect(sent.statusCode>=400 || sent.json().status==='blocked_external').toBe(true);
    expect(calls).toHaveLength(0);expect((await f.row()).params?.attempt).toBeUndefined();
  });
  it('клиент не может передать область разрешения при отправке',async()=>{
    const f=await fixture();
    const fake={...f.params,megarosLocalLine:{companyId:randomUUID(),orderId:randomUUID(),article:'SPOOF'}};
    const r=await f.send({items:f.payload.items,params:fake});
    expect(r.statusCode).toBe(400);expect(calls).toHaveLength(0);expect((await f.row()).params?.attempt).toBeUndefined();
  });
  it('ручная отметка сохраняет комментарий в аудите, без вызова Мегароса или выдуманного номера',async()=>{
    const f=await fixture(), note='Тест: сотрудник отметил вручную';
    const result=await markSupplierOrderSent(ctx.db,{companyId:f.company.id,userId:f.owner.id,supplierOrderId:f.id,note});
    expect(result).toMatchObject({status:'sent',sendMethod:'manual',externalOrderId:null});
    const entries=await ctx.db.select().from(auditLog).where(eq(auditLog.entityId,f.id));
    const sent=entries.filter(x=>x.action==='supplier_order.sent');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({companyId:f.company.id,actorUserId:f.owner.id,metadata:{method:'manual',note,supplierId:'megaros'}});
    expect(calls).toHaveLength(0);
  });
  it('до POST claim уже сохранён: parallel HTTP/send/mark/draft не создают вторую отправку',async()=>{
    const f=await fixture();let release!:()=>void; const pause=new Promise<void>(r=>{release=r;});
    submit=async input=>{calls.push(input);await pause;return {status:'ready',supplierId:'megaros',externalOrderIds:['731']};};
    const first=Promise.resolve(f.send());
    try {
      await vi.waitFor(()=>expect(calls.length).toBe(1));
      const row=await f.row();expect(row.params?.attempt).toMatchObject({clientOrderNumber:f.id,accountScope:scope});
      expect((await f.send()).json().errorCode).toBe('megaros_reconcile');
      expect((await f.preflight()).json().code).toBe('megaros_reconcile');
      expect(await toSupplierOrderQueueItem(ctx.db,row)).toMatchObject({availableActions:[]});
      expect((await f.create()).statusCode).toBe(409);
      await expect(markSupplierOrderSent(ctx.db,{companyId:f.company.id,userId:f.owner.id,
        supplierOrderId:f.id,note:'сверить'})).rejects.toThrow();
    } finally {release();}
    expect((await first).json().status).toBe('sent');expect(calls).toHaveLength(1);
  });
  it.each(['lost','partial'])('неопределённый %s ответ никогда не отправляется повторно',async mode=>{
    const f=await fixture();
    submit=async input=>{calls.push(input);if(mode==='lost')throw Error('disconnect');
      return {status:'error',supplierId:'megaros',reconciliationRequired:true,observedExternalOrderIds:['992'],
        error:{code:'invalid_response',message:'сверить',retryable:false,supplierId:'megaros'}};};
    expect((await f.send()).json().errorCode).toBe('megaros_reconcile');
    const row=await f.row();
    expect(row.sentAt).toBeNull();expect(row.externalOrderId).toBeNull();expect(await f.status()).toBe('confirmed');
    if(mode==='partial'){expect(row.params?.observedExternalOrderIds).toEqual(['992']);expect((await f.preflight()).json().observedExternalOrderIds).toEqual(['992']);}
    // A new service invocation (no in-memory cache/lock dependency).
    const resumed=await sendSupplierOrder(ctx.db,{companyId:f.company.id,userId:f.owner.id,supplierOrderId:f.id,suppliers});
    expect(resumed).toMatchObject({errorCode:'megaros_reconcile'});expect(calls).toHaveLength(1);
  });
  it('только доказанная блокировка до POST допускает явный повтор того же черновика',async()=>{
    const f=await fixture();
    const reject='Поставщик не подтвердил исходные бренд и артикул.';
    submit=async()=>({status:'blocked_external',supplierId:'megaros',reason:reject,missing:[]});
    expect((await f.send()).json().errorCode).toBe('megaros_preflight');
    expect(await f.row()).toMatchObject({status:'blocked_external',errorCode:'megaros_preflight',externalOrderId:null,sentAt:null,errorMessage:reject});
    expect(await f.status()).toBe('confirmed');expect(calls).toHaveLength(0);
    expect((await f.preflight()).json().existingDraft).toEqual({id:f.id,items:[{orderItemId:f.item.id,qty:8}]});
    // Never mint another purchase or clear the previous proof-of-precheck row.
    expect((await f.create()).statusCode).toBe(409);
    expect(calls).toHaveLength(0);
    submit=async input=>{calls.push(input);return {status:'ready',supplierId:'megaros',externalOrderIds:['731'],megarosReceipt:observed};};
    // Explicit retry of SAME row (synthetic, freshly confirmed terms only).
    expect((await f.send({items:f.payload.items,params:{...f.params,shipmentOfficeId:'2'}})).json().status).toBe('sent');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({requestId:f.id,shipmentOfficeId:'2'});
    expect(await f.row()).toMatchObject({id:f.id,status:'sent',externalOrderId:'731',params:{megarosReceipt:observed}});
    expect(await f.status()).toBe('supplier_ordered');
    expect((await f.send()).json().externalOrderId).toBe('731');expect(calls).toHaveLength(1);
  });
  it('старые failed, в том числе без внешнего номера, не дают создать новый документ или повторить',async()=>{
    const f=await fixture();
    await ctx.db.update(supplierOrders).set({status:'failed',errorCode:'timeout',params:null}).where(eq(supplierOrders.id,f.id));
    expect((await f.create()).statusCode).toBe(409);expect((await f.send()).json().errorCode).toBe('megaros_reconcile');
    expect(calls).toHaveLength(0);
  });
  it('нельзя перепривязать существующий черновик к новому аккаунту свежими параметрами',async()=>{
    const f=await fixture();
    await ctx.db.update(supplierOrders).set({params:{protocol:'megaros-instant-v1',accountScope:'b'.repeat(64)}})
      .where(eq(supplierOrders.id,f.id));
    expect((await f.send({items:f.payload.items,params:f.params})).json().status).toBe('blocked_external');
    expect(calls).toHaveLength(0);expect(await f.status()).toBe('confirmed');
  });
  it.each(['price','days','qty','warehouse','brand','article','ambiguous','no_quote','contact_scope'])(
    'нет POST при несовпадении %s',async kind=>{
    const f=await fixture();
    if(kind==='price')offers=[{...hit,purchasePriceKopecks:27599}];
    if(kind==='days')offers=[{...hit,deliveryDays:1}];
    if(kind==='qty')offers=[{...hit,quantity:7}];
    if(kind==='warehouse')offers=[{...hit,warehouseId:'731'}];
    if(kind==='brand')offers=[{...hit,brand:'NGK'}];
    if(kind==='article')offers=[{...hit,article:'LDK-7RTCU'}];
    if(kind==='ambiguous')offers=[hit,{...hit,supplierProductId:'OTHER'}];
    if(kind==='no_quote')await ctx.db.update(orderItems).set({quoteOfferId:null}).where(eq(orderItems.id,f.item.id));
    if(kind==='contact_scope')await ctx.db.update(supplierOrders).set({params:{protocol:'megaros-instant-v1',accountScope:'a'.repeat(64)}})
      .where(eq(supplierOrders.id,f.id));
    expect((await f.send()).json().status).toBe('blocked_external');expect(calls).toHaveLength(0);
    expect(await f.status()).toBe('confirmed');
  });
});
