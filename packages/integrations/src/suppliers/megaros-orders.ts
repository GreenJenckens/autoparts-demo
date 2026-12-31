// Official client contract: https://www.abcp.ru/d/docs/api/abcp1/api-abcp-client
// The only write is isolated orders/instant. A transport failure is NOT a rejection.
import type { MegarosContextQuery, MegarosHistoryCheck, MegarosHistoryQuery, SupplierOrderContext, SupplierOrderOption, SupplierOrderRequest, SupplierOrderResult } from '../types';
import { blockedOrder, integrationError, isRecord, normalizeIdentity, parseInteger, parseKopecks, readText, type TransportOutcome } from './shared';

export type MegarosGetPath = '/search/brands' | '/search/articles' | '/orders/version' | '/basket/options' | '/basket/paymentMethods' | '/basket/shipmentMethods' | '/basket/shipmentOffices' | '/basket/shipmentAddresses' | '/basket/shipmentDates' | '/orders' | '/orders/list';
export type MegarosGet = (path: MegarosGetPath, params?: Readonly<Record<string,string>>) => Promise<TransportOutcome>;
const id = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? String(v) : readText(v, 160);
/** Opaque source key (one observed account returns 820 characters). A defensive local
 * bound, not an ABCP contract limit; never trim, truncate or print the value. */
export const opaqueOfferKey=(v:unknown)=>typeof v==='string' && readText(v,8192)===v ? v : null;
function group(v: unknown): unknown[] | null {
  if (Array.isArray(v)) return v;
  if (isRecord(v) && Object.keys(v).length > 0 && Object.keys(v).every(k => /^\d+$/.test(k))) return Object.values(v);
  return null;
}
/** ABCP documents search/brands as rows with brand + number (and
 * optionally numberFix). A live cabinet serializes the PHP result as
 * an object indexed by the concatenated brand and article. This is
 * endpoint-specific: do not relax the numeric-map parser used for
 * order history, shipping dictionaries or line-level fresh offers.
 * Keys are only a shape check, never a product identity by themselves.
 */
function confirmsBrandArticle(value:unknown, brand:string, article:string):boolean {
  const ordinary=group(value);
  const keyed=ordinary===null && isRecord(value) ? Object.entries(value) : null;
  const rows=ordinary??keyed?.map(([,row])=>row)??null;
  if(!rows?.length || rows.length>1024) return false;
  const identities=new Set<string>();
  const wanted=JSON.stringify([normalizeIdentity(brand),normalizeIdentity(article)]);
  let exact=0;
  for(let i=0;i<rows.length;i++){
    const row=rows[i];
    if(!isRecord(row)) return false;
    const b=readText(row.brand,128), n=readText(row.number,128);
    if(!b||!n) return false;
    const bn=normalizeIdentity(b), nn=normalizeIdentity(n);
    if(keyed){
      const k=readText(keyed[i]?.[0],256);
      // Some article codes contain display punctuation; numberFix is
      // allowed only for the container key, not for matching the row.
      const fix=readText(row.numberFix,128);
      if(!k || (normalizeIdentity(k)!==bn+nn &&
        (!fix || normalizeIdentity(k)!==bn+normalizeIdentity(fix)))) return false;
    }
    const identity=JSON.stringify([bn,nn]);
    if(identities.has(identity))return false;
    identities.add(identity);
    if(identity===wanted)exact++;
  }
  return exact===1;
}
function options(v: unknown, key='id'): SupplierOrderOption[] | null {
  const entries=group(v);
  if (!entries) return null;
  const out: SupplierOrderOption[]=[];
  for(const row of entries) {
    if (!isRecord(row)) return null;
    // Real shipmentDates may prepend a labelled placeholder with an empty date.
    // It is not an option and cannot be selected or posted.
    if(key==='date' && row.date==='')continue;
    const value=id(row[key]), title=readText(row.name,512);
    if (!value || !title || out.some(x=>x.id===value)) return null;
    if (key==='date' && !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    out.push({id:value,title});
  }
  return out;
}
const emptyCapabilities={submitOrder:false,checkOrder:false,partialDelivery:false,lineComments:false,paymentMethods:false};
export function contextFailure(code:string, reason:string): SupplierOrderContext {
  return {supplierId:'megaros',title:'Мегарос',currency:'RUB',status:['access_denied','not_configured','auth','contract_unsupported'].includes(code)?'blocked_external':'error',code,reason,capabilities:emptyCapabilities,paymentMethods:[],deliveryMethods:[],addresses:[],organizations:[],warnings:[]};
}
type PriceGuard = (accountScope:string, warehouseId:string, addressId:string | undefined, methodId:string | undefined, paymentId:string | undefined, officeId:string | undefined) => boolean;
/** Account terms are never inferred from the existence of an itemKey or a successful search.
 * Production has no verified pre-order price/fee guard until an account contract can bind both. */
export interface MegarosWire {
  readonly get: MegarosGet;
  readonly instant:(form:URLSearchParams)=>Promise<TransportOutcome>;
  readonly scope:string;
  readonly priceGuard?:PriceGuard;
}
export async function accountContext(w:MegarosWire, q:MegarosContextQuery={}):Promise<SupplierOrderContext>{
  const ver=await w.get('/orders/version');
  if(!ver.ok)return contextFailure(ver.error.code,ver.error.message);
  const version=parseInteger(isRecord(ver.value)?ver.value.version:ver.value);
  if(version!==1 && version!==2) return contextFailure('invalid_response','ABCP не подтвердил версию системы заказов.');
  if(version!==1) return {...contextFailure('contract_unsupported','Мегарос работает по API заказов версии 2; условия этого контракта для кабинета не подтверждены.'),orderVersion:2};
  const [opts,pay,delivery,addresses,offices]=await Promise.all([w.get('/basket/options'),w.get('/basket/paymentMethods'),w.get('/basket/shipmentMethods'),w.get('/basket/shipmentAddresses'),w.get('/basket/shipmentOffices')]);
  for(const r of [opts,pay,delivery,addresses,offices]) if(!r.ok) return contextFailure(r.error.code,r.error.message);
  if(!opts.ok || !pay.ok || !delivery.ok || !addresses.ok || !offices.ok) throw new Error('unreachable');
  const o=isRecord(opts.value)&&isRecord(opts.value.options)?opts.value.options:null;
  const methods=options(pay.value), shipments=options(delivery.value), destinations=options(addresses.value), pickup=options(offices.value);
  if(!o || !methods || !shipments || !destinations || !pickup) return contextFailure('invalid_response','Справочники кабинета Мегароса не распознаны. Заказ не отправлен.');
  const explicitPickup=o.self_shipment===true || o.self_shipment===1 || o.self_shipment==='1';
  if(!explicitPickup && ![0,'0',false].includes(o.self_shipment as number)) return contextFailure('invalid_response','Кабинет не подтвердил доступность самовывоза.');
  if(destinations.some(x=>x.id==='0')&&!explicitPickup) return contextFailure('invalid_response','Кабинет вернул противоречивые условия самовывоза.');
  if(explicitPickup&&!destinations.some(x=>x.id==='0'))destinations.push({id:'0',title:'Самовывоз'});
  let dates: SupplierOrderOption[]=[];
  if(q.minDeadlineHours!==undefined || q.maxDeadlineHours!==undefined) {
    if(!Number.isSafeInteger(q.minDeadlineHours) || !Number.isSafeInteger(q.maxDeadlineHours) || q.minDeadlineHours!<0 || q.maxDeadlineHours!<q.minDeadlineHours!) return contextFailure('invalid_input','Некорректный срок для запроса дат отгрузки.');
    if(q.addressId!==undefined&&!destinations.some(x=>x.id===q.addressId)) return contextFailure('invalid_input','Выбранный адрес больше не доступен.');
    const d=await w.get('/basket/shipmentDates',{minDeadlineTime:String(q.minDeadlineHours),maxDeadlineTime:String(q.maxDeadlineHours),...(q.addressId!==undefined&&q.addressId!=='0'?{shipmentAddress:q.addressId}:{})});
    if(!d.ok)return contextFailure(d.error.code,d.error.message);
    const result=options(d.value,'date');if(!result)return contextFailure('invalid_response','Кабинет не подтвердил список дат отгрузки.');
    dates=result;
  }
  if(!destinations.length) return {supplierId:'megaros',title:'Мегарос',status:'ready',code:'fulfilment_unverified',reason:'Кабинет не подтвердил ни адрес доставки, ни самовывоз. Сначала согласуйте получение.',orderVersion:1,accountScope:w.scope,currency:'RUB',capabilities:emptyCapabilities,paymentMethods:methods,deliveryMethods:shipments,addresses:[],organizations:[],shipmentOffices:pickup,shipmentDates:dates,warnings:[]};
  const warning='Цена в поиске не фиксирует сумму закупки. Не подтверждены защита цены и стоимость доставки до отправки.';
  return {supplierId:'megaros',title:'Мегарос',status:'ready',orderVersion:1,accountScope:w.scope,currency:'RUB',
    ...(w.priceGuard?{}:{code:'price_terms_unverified',reason:warning}),capabilities:{...emptyCapabilities,submitOrder:w.priceGuard!==undefined,paymentMethods:methods.length>0},
    paymentMethods:methods,deliveryMethods:shipments,addresses:destinations.map(x=>({...x,deliveryIds:[]})),organizations:[],shipmentOffices:pickup,shipmentDates:dates,warnings:w.priceGuard?[]:[warning]};
}
// Use the provider's descending order-number pagination, not a local-clock guess. Retain only
// matching external IDs; unreadable rows, unstable pagination or excessive volume fail closed.
export async function checkHistory(get:MegarosGet,q:MegarosHistoryQuery):Promise<MegarosHistoryCheck>{
  const start=Date.parse(q.since), blocked=(reason:string):MegarosHistoryCheck=>({complete:false,matches:[],reason});
  if(!Number.isFinite(start)||!readText(q.clientOrderNumber,80)||!readText(q.brand,128)||!readText(q.article,128))return blocked('Недостаточные данные для проверки истории заказов.');
  const limit=25, matches=new Set<string>(), seen=new Set<string>(); let count:number|null=null;
  const pages:string[][]=[];
  // Server date lacks TZ; retain two surrounding UTC calendar days to avoid false negatives.
  const cutoff=new Date(start-2*86_400_000).toISOString().slice(0,10);
  for(let page=0;page<10;page++){
    const r=await get('/orders',{format:'p',skip:String(page*limit),limit:String(limit)});
    if(!r.ok)return blocked(r.error.message);
    const data=r.value;
    if(!isRecord(data))return blocked('Формат истории заказов не подтверждён.');
    const n=parseInteger(data.count),rows=group(data.items);
    if(n===null||n<0||!rows||rows.length!==Math.min(limit,n-page*limit)||(count!==null&&n!==count))return blocked('История заказов неполная или изменилась.');
    count=n;
    const pageNumbers:string[]=[];
    for(const row of rows){
      if(!isRecord(row))return blocked('Не удалось проверить запись истории.');
      const number=id(row.number);
      if(!number||seen.has(number))return blocked('История изменилась во время проверки.');
      seen.add(number);pageNumbers.push(number);
      if(String(row.clientOrderNumber??'')===q.clientOrderNumber){matches.add(number);continue;}
      const date=readText(row.date,64)?.match(/^(\d{4}-\d\d-\d\d)(?:[ T]|$)/);
      if(date && date[1]!<cutoff)continue;
      const positions=group(row.positions);if(!positions)return blocked('Не удалось сверить состав предыдущего заказа.');
      for(const p of positions){
        if(!isRecord(p)||typeof p.brand!=='string'||typeof p.number!=='string')return blocked('Состав предыдущего заказа не распознан.');
        if(normalizeIdentity(p.brand)===normalizeIdentity(q.brand)&&normalizeIdentity(p.number)===normalizeIdentity(q.article))matches.add(number);
      }
    }
    pages.push(pageNumbers.sort());
    if(seen.size===count) {
      // Detect insertion/deletion during multi-page traversal.
      if(page>0){
        // PHP maps keyed by order number may enumerate ascending, independent of the
        // provider's page order. Compare complete membership at the same boundaries.
        for(let i=0;i<pages.length;i++){
          const last=await get('/orders',{skip:String(i*limit),limit:String(limit)});
          if(!last.ok||!isRecord(last.value)||parseInteger(last.value.count)!==count)return blocked('История изменилась во время проверки.');
          const ids=group(last.value.items)?.map(o=>isRecord(o)?id(o.number):null);
          if(!ids||ids.some(v=>v===null)||JSON.stringify(ids.sort())!==JSON.stringify(pages[i]))return blocked('История изменилась во время проверки.');
        }
      }
      return {complete:true,matches:[...matches]};
    }
    if(matches.size) return {complete:false,matches:[...matches],reason:'В истории уже есть возможный заказ. Сверьте его в кабинете.'};
  }
  return blocked('История слишком велика для однозначной автоматической сверки.');
}
const block=(why:string,code='megaros_preflight'):SupplierOrderResult=>blockedOrder('megaros',[code],why);
const unknown=(ids:readonly string[]):SupplierOrderResult=>({status:'error',supplierId:'megaros',reconciliationRequired:true,observedExternalOrderIds:ids,error:integrationError('unknown_outcome','Результат отправки не подтверждён. Не повторяйте заказ; сверьте его в кабинете Мегароса.',false,'megaros')});
const matches=(list:readonly SupplierOrderOption[],selected:string|undefined)=>list.length?list.some(x=>x.id===selected):selected===undefined;
// Status labels are supplier-defined. Do not infer acceptance from arbitrary nonempty text.
const acceptedLabels=new Set(['ПРИНЯТ','ПРИНЯТА','ПРИНЯТО','ПРИНЯТ В РАБОТУ','НОВЫЙ','НОВАЯ','НОВЫЙ ЗАКАЗ','В РАБОТЕ','ЗАКАЗАНО','ЗАКАЗАН','ЗАРЕГИСТРИРОВАН','ACCEPTED','NEW','CONFIRMED']);
const hasBadStatus=(v:unknown)=>typeof v!=='string'||!acceptedLabels.has(normalizeIdentity(v));
export async function instantOrder(w:MegarosWire,r:SupplierOrderRequest):Promise<SupplierOrderResult>{
  if(r.lines.length!==1 || r.deliveryParts || !r.accountScope || r.accountScope!==w.scope || !r.historySince || !/^[a-zA-Z0-9_-]{1,80}$/.test(r.requestId)) return block('Подтвердите одну позицию и тот же кабинет Мегароса, без частичной отправки.');
  const line=r.lines[0]!, off=line.offer, stock=off.warehouseId, key=off.supplierProductId;
  const min=parseInteger(off.supplierMeta?.minDeadlineHours),max=parseInteger(off.supplierMeta?.maxDeadlineHours),pack=parseInteger(off.supplierMeta?.packing);
  const qty=line.quantity,price=off.purchasePriceKopecks,total=price*qty;
  if(off.supplierId!=='megaros'||!off.isOriginal||!stock||!opaqueOfferKey(key)||!key||line.warehouseId!==stock||!Number.isSafeInteger(qty)||qty<1||off.quantity<qty||!Number.isSafeInteger(price)||price<=0||!Number.isSafeInteger(total)||pack===null||pack<1||qty%pack!==0||min===null||max===null||min<0||max<min||Math.ceil(max/24)!==off.deliveryDays)return block('Цена, склад, количество, кратность или срок точного предложения не подтверждены.');
  const maySend=()=>Boolean(w.priceGuard?.(w.scope,stock,r.addressId,r.deliveryId,r.paymentId,r.shipmentOfficeId));
  if(!maySend())return block('Не подтверждена фиксация цены и доставки на выбранном маршруте. Отправки не было.','price_terms_unverified');
  const ctx=await accountContext(w,{...(r.addressId!==undefined?{addressId:r.addressId}:{}),minDeadlineHours:min,maxDeadlineHours:max});
  if(ctx.status!=='ready'||!ctx.capabilities.submitOrder)return block(ctx.reason??'Кабинет не подтвердил условия.');
  if(!r.addressId||!ctx.addresses.length||!matches(ctx.paymentMethods,r.paymentId)||!matches(ctx.deliveryMethods,r.deliveryId)||!matches(ctx.addresses,r.addressId)||!matches(r.addressId==='0'?(ctx.shipmentOffices??[]):[],r.shipmentOfficeId)||!r.shipmentDate||!ctx.shipmentDates?.length||!matches(ctx.shipmentDates,r.shipmentDate))return block('Выберите актуальные условия из справочников кабинета.');
  const previous=await checkHistory(w.get,{since:r.historySince,clientOrderNumber:r.requestId,brand:off.brand,article:off.article});
  if(previous.matches.length) return {status:'error',supplierId:'megaros',reconciliationRequired:true,observedExternalOrderIds:previous.matches,error:integrationError('unknown_outcome','До отправки обнаружен возможный предыдущий заказ. Новая отправка не выполнялась. Нужна сверка.',false,'megaros')};
  if(!previous.complete)return block(previous.reason??'Не удалось проверить историю кабинета.','history_unverified');
  // Fresh read immediately before the irreversible wire call; key alone is not an offer ID.
  const brands=await w.get('/search/brands',{number:off.article,useOnlineStocks:'1'});
  if(!brands.ok||!confirmsBrandArticle(brands.value,off.brand,off.article))return block('Поставщик не подтвердил исходные бренд и артикул.','offer_changed');
  const offers=await w.get('/search/articles',{number:off.article,brand:off.brand,useOnlineStocks:'1',withOutAnalogs:'1',disableFiltering:'1'});
  const rows=offers.ok?group(offers.value):null;
  const relevant=rows?.filter(b=>isRecord(b)&&typeof b.brand==='string'&&typeof b.number==='string'&&normalizeIdentity(b.brand)===normalizeIdentity(off.brand)&&normalizeIdentity(b.number)===normalizeIdentity(off.article)&&id(b.supplierCode)===stock);
  if(!relevant||relevant.length!==1||!isRecord(relevant[0]))return block('Точный маршрут предложения изменился или неоднозначен.','offer_changed');
  const fresh=relevant[0];const availability=parseInteger(fresh.availability);
  if(opaqueOfferKey(fresh.itemKey)!==key||availability===null||availability<qty||parseKopecks(fresh.price)!==price||parseInteger(fresh.packing)!==pack||parseInteger(fresh.deliveryPeriod)!==min||parseInteger(fresh.deliveryPeriodMax??fresh.deadlineReplace??fresh.deliveryPeriod)!==max||fresh.isUsed!==undefined&&![false,0,'0'].includes(fresh.isUsed as number)||fresh.additionalPrice!==undefined&&parseKopecks(fresh.additionalPrice)!==0)return block('Изменились цена, партия, наличие, состояние детали или срок. Отправки не было.','offer_changed');
  if(!maySend())return block('Условия цены или доставки больше не подтверждены.','price_terms_unverified');
  const form=new URLSearchParams({wholeOrderOnly:'1',clientOrderNumber:r.requestId,'positions[0][brand]':off.brand,'positions[0][number]':off.article,'positions[0][itemKey]':key,'positions[0][supplierCode]':stock,'positions[0][quantity]':String(qty)});
  for(const [k,v] of Object.entries({paymentMethod:r.paymentId,shipmentMethod:r.deliveryId,shipmentAddress:r.addressId,shipmentOffice:r.shipmentOfficeId,shipmentDate:r.shipmentDate}))if(v!==undefined)form.set(k,v);
  const ids:string[]=[];
  const uncertain=():SupplierOrderResult=>unknown(ids);
  const verify=(order:Record<string,unknown>, detail:boolean, actualPrice=price, actualSum=total)=>{
    const p=group(order.positions);
    if(!p||p.length!==1||!isRecord(p[0])||hasBadStatus(order.status)||parseInteger(order.positionsQuantity)!==1||parseKopecks(order.sum)!==actualSum)return false;
    const a=p[0];
    return normalizeIdentity(String(a.brand??''))===normalizeIdentity(off.brand)&&normalizeIdentity(String(a.number??''))===normalizeIdentity(off.article)&&opaqueOfferKey(a.itemKey)===key&&id(a.supplierCode)===stock&&parseInteger(a.quantity)===qty&&parseKopecks(a.price)===actualPrice&&parseInteger(a.deadlineMax)===max&&!hasBadStatus(a.status)&&(!detail||parseInteger(a.quantityOrdered)===qty);
  };
  try{
    const response=await w.instant(form);
    if(!response.ok||!isRecord(response.value))return unknown(ids);
    const body=response.value,created=group(body.orders);
    for(const row of created??[]){if(isRecord(row)){const n=id(row.number);if(n&&/^[\w-]{1,64}$/.test(n)&&!ids.includes(n))ids.push(n);}}
    const order=created?.[0];
    if(ids.length!==1||created?.length!==1||!isRecord(order))return uncertain();
    const check=await w.get('/orders/list',{'orders[0]':ids[0]!});if(!check.ok)return uncertain();
    const confirmed=group(check.value),same=confirmed?.[0];
    if(confirmed?.length!==1||!isRecord(same)||id(same.number)!==ids[0]||String(same.clientOrderNumber)!==r.requestId)return uncertain();
    const rows=group(same.positions);const found=rows?.[0];
    const actualUnit=isRecord(found)?parseKopecks(found.priceInSiteCurrency):null, actualSum=parseKopecks(same.sum),fee=parseKopecks(same.deliveryCost);
    if(!isRecord(found)||rows?.length!==1||actualUnit===null||actualUnit<=0||actualSum===null||actualSum<0||fee===null||fee<0)return uncertain();
    if(parseInteger(body.status)!==1||(body.errorCode!==undefined&&parseInteger(body.errorCode)!==0)||body.errorMessage||(body.clientOrderNumber!==undefined&&String(body.clientOrderNumber)!==r.requestId))return uncertain();
    const p=price, amount=total, merchandise=p*qty;
    // Account output may list merchandise separately from shipping. Preserve the returned sum and fee separately rather than billing by assumption.
    if(!Number.isSafeInteger(merchandise)||!Number.isSafeInteger(merchandise+fee)||(amount!==merchandise&&amount!==merchandise+fee)||!verify(order,false,p,amount)||!verify(same,true,p,amount)||fee!==0||actualUnit!==p)return uncertain();
    for(const [actual,wanted] of [[same.deliveryAddressId,r.addressId],[same.deliveryOfficeId,r.shipmentOfficeId],[same.deliveryTypeId,r.deliveryId],[same.paymentTypeId,r.paymentId],[same.shipmentDate,r.shipmentDate]])if(wanted!==undefined&&id(actual)!==wanted)return uncertain();
    return {status:'ready',supplierId:'megaros',externalOrderIds:ids};
  }catch{return uncertain();}
}
