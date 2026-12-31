import {describe,it,expect} from 'vitest';
import {createMegarosAdapter, type MegarosConfig} from './megaros';
import {createFakeTransport,jsonResponse} from '../test-support/fake';
import {createSupplierRegistry,createSupplierRegistryFromAdapters} from './registry';
import {readOnlyRegistry} from '../live-credentials';
import type {SupplierOrderRequest} from '../types';

const config:MegarosConfig={endpoint:'fixture.public.api.abcp.ru',login:'fixture-account',passwordMd5:'0'.repeat(32)};
const scope=createMegarosAdapter({config}).orderAccountScope!()!;
const required={accountScope:scope,supplierCode:'4242',shipmentAddress:'7',shipmentMethod:'2',paymentMethod:'3',shipmentOffice:null,currency:'RUB',priceTerms:'fixed-search-unit-price',deliveryChargeKopecks:0,evidenceRef:'synthetic-fixed-fee-contract',expiresAt:'2040-01-01T00:00:00Z'} as const;
const now=()=>new Date('2030-12-23T12:00:00Z');
const line={offer:{brand:'DEMOX',article:'DEMOP001',name:'Demo part',purchasePriceKopecks:14300,quantity:73,deliveryDays:2,supplierId:'megaros',isOriginal:true,supplierProductId:'Q',warehouseId:'4242',supplierMeta:{packing:4,minDeadlineHours:24,maxDeadlineHours:48}},quantity:8,warehouseId:'4242'} as const;
const req:SupplierOrderRequest={requestId:'PA-fixture',accountScope:scope,historySince:'2030-12-23T11:00:00Z',lines:[line],contact:{name:'DO-NOT-SEND',phone:'DO-NOT-SEND'},addressId:'7',deliveryId:'2',paymentId:'3',shipmentDate:'2030-12-25'};
const pos={brand:'DEMOX',number:'DEMOP001',supplierCode:4242,itemKey:'Q',quantity:8,quantityOrdered:8,price:'143.00',priceInSiteCurrency:'143.00',deadlineMax:48,status:'Новый'};
const order={number:'8711',status:'Принят',positionsQuantity:1,sum:'1144.00',positions:[pos],deliveryCost:'0.00',clientOrderNumber:'PA-fixture',deliveryAddressId:7,deliveryTypeId:2,paymentTypeId:3,shipmentDate:'2030-12-25'};
function fixture(override:Record<string,unknown>={},guard=true,rule:MegarosConfig['protectedRoute']=required){
  const values:Record<string,unknown>={'/search/brands':[{brand:'DEMOX',number:'DEMOP001'}],'/search/articles':[{...pos,availability:73,packing:4,deliveryPeriod:24,deliveryPeriodMax:48}],'/orders/version':1,'/basket/options':{options:{self_shipment:0}},'/basket/paymentMethods':[{id:3,name:'Счёт'}],'/basket/shipmentMethods':[{id:2,name:'Доставка'}],'/basket/shipmentOffices':[],'/basket/shipmentAddresses':[{id:7,name:'Тестовый адрес'}],'/basket/shipmentDates':[{date:'2030-12-25',name:'25 декабря'}],'/orders':{count:0,items:[]},'/orders/instant':{status:1,clientOrderNumber:'PA-fixture',orders:[order]},'/orders/list':[order],...override};
  const {transport,calls}=createFakeTransport(({url})=>{const path=new URL(url).pathname; if(!(path in values))throw Error('undocumented path '+path); if(values[path] instanceof Error)throw values[path]; return jsonResponse(values[path]);});
  const adapter=createMegarosAdapter({config:{...config,...(guard&&rule?{protectedRoute:rule}:{})},transport,now});
  return {adapter,calls,posts:()=>calls.filter(x=>x.init.method==='POST'),paths:()=>calls.map(x=>new URL(x.url).pathname)};
}
describe('Megaros: no shared cart, no silent acceptance',()=>{
 it('real dictionaries are visible without saying access denied when commercial conditions are unverified',async()=>{
   const f=fixture({},false),ctx=await f.adapter.loadOrderContext!();expect(ctx).toMatchObject({status:'ready',code:'price_terms_unverified',capabilities:{submitOrder:false},addresses:[{id:'7'}]});expect(ctx.orderVersion).toBe(1);expect(f.paths()).not.toContain('/basket/shipmentDates');expect((await f.adapter.submitOrder!(req)).status).toBe('blocked_external');expect(f.posts()).toHaveLength(0);
 });
 it('explicit denial is distinct from missing configuration, malformed dictionaries, unsupported versions and transport',async()=>{
   expect((await fixture({'/basket/paymentMethods':{errorCode:103}}).adapter.loadOrderContext!()).code).toBe('access_denied');
   expect((await createMegarosAdapter({}).loadOrderContext!()).code).toBe('not_configured');
   expect((await fixture({'/orders/version':2}).adapter.loadOrderContext!()).code).toBe('contract_unsupported');
   expect((await fixture({'/basket/shipmentAddresses':{junk:true}}).adapter.loadOrderContext!()).code).toBe('invalid_response');
   expect((await fixture({'/orders/version':new Error('network')}).adapter.loadOrderContext!()).status).toBe('error');
 });
 it('only explicitly advertised pickup; address-dependent dates use precise offer deadlines',async()=>{
   const f=fixture({'/basket/options':{options:{self_shipment:'1'}}});const c=await f.adapter.loadOrderContext!({addressId:'7',minDeadlineHours:24,maxDeadlineHours:48});
   expect(c.addresses.map(x=>x.id)).toEqual(['7','0']);const url=new URL(f.calls.find(x=>x.url.includes('shipmentDates'))!.url);
   expect(url.searchParams.get('minDeadlineTime')).toBe('24');expect(url.searchParams.get('maxDeadlineTime')).toBe('48');expect(url.searchParams.get('shipmentAddress')).toBe('7');expect(f.posts()).toHaveLength(0);
 });
 it('round-trips a long opaque itemKey without trimming, truncation or substituting the route',async()=>{
   const key='TEST-'.padEnd(820,'x');
   const long={...pos,itemKey:key};
   const f=fixture({'/search/articles':[{...long,availability:73,packing:4,deliveryPeriod:24,deliveryPeriodMax:48}],'/orders/instant':{status:1,orders:[{...order,positions:[long]}]},'/orders/list':[{...order,positions:[long]}]});
   const pre=await f.adapter.searchByArticle({brand:'DEMOX',article:'DEMOP001',exactOnly:true});
   expect(pre.status==='ready'&&pre.offers[0]?.supplierProductId===key).toBe(true);
   expect((await f.adapter.submitOrder!({...req,lines:[{...line,offer:{...line.offer,supplierProductId:key}}]})).status).toBe('ready');
   expect(new URLSearchParams(f.posts()[0]!.init.body).get('positions[0][itemKey]')===key).toBe(true);
 });
 it('drops a calendar placeholder, never presents a fake date, keeps valid provider options',async()=>{
   const f=fixture({'/basket/shipmentDates':[{date:'',name:'Выберите дату'},{date:'2030-12-25',name:'25 декабря'}]});
   expect((await f.adapter.loadOrderContext!({minDeadlineHours:24,maxDeadlineHours:48})).shipmentDates).toEqual([{id:'2030-12-25',title:'25 декабря'}]);
 });
 it('requires explicit fulfilment even if optional address is accepted by ABCP itself',async()=>{
   const f=fixture({'/basket/shipmentAddresses':[]},true,{...required,shipmentAddress:null});
   const c=await f.adapter.loadOrderContext!();expect(c).toMatchObject({code:'fulfilment_unverified',capabilities:{submitOrder:false}});
   expect((await f.adapter.submitOrder!({...req,addressId:undefined})).status).toBe('blocked_external');expect(f.posts()).toHaveLength(0);
 });
 it('compares PHP map membership across like-sized pages, not insertion order on differently-sized pages',async()=>{
   const rows=Array.from({length:69},(_,i)=>({number:String(500-i),date:'2030-01-01',positions:[]}));
   let calls=0;const {transport}=createFakeTransport(({url})=>{
     const u=new URL(url);expect(u.pathname).toBe('/orders');const start=Number(u.searchParams.get('skip')),limit=Number(u.searchParams.get('limit'));
     calls++;return jsonResponse({count:69,items:Object.fromEntries(rows.slice(start,start+limit).map(o=>[o.number,o]))});
   });
   const adapter=createMegarosAdapter({config,transport,now});
   expect(await adapter.checkMegarosHistory!({since:req.historySince!,clientOrderNumber:req.requestId,brand:'DEMOX',article:'DEMOP001'})).toEqual({complete:true,matches:[]});
   expect(calls).toBe(6);
 });
 it('fixture of guaranteed terms: one explicitly scoped instant purchase; matching GET independently verifies every line and cost',async()=>{
   const f=fixture();const result=await f.adapter.submitOrder!(req);expect(result).toEqual({status:'ready',supplierId:'megaros',externalOrderIds:['8711']});
   expect(f.posts()).toHaveLength(1);const sent=f.posts()[0]!;expect(new URL(sent.url).pathname).toBe('/orders/instant');expect(f.paths()).not.toEqual(expect.arrayContaining(['/basket/add','/basket/order']));
   const p=new URLSearchParams(sent.init.body);expect(p.get('wholeOrderOnly')).toBe('1');expect(p.get('clientOrderNumber')).toBe(req.requestId);expect(p.get('positions[0][quantity]')).toBe('8');expect(p.get('positions[0][supplierCode]')).toBe('4242');expect(sent.init.body).not.toContain('DO-NOT-SEND');expect(p.has('maxPrice')).toBe(false);expect(f.paths().at(-1)).toBe('/orders/list');
 });
 it.each([
  ['wrong scope',{accountScope:'changed'}],['multiple lines',{lines:[line,line]}],['partial allowed',{deliveryParts:true}],['no history',{historySince:undefined}],['stale method',{deliveryId:'999'}],['unselected date',{shipmentDate:undefined}],['unknown address',{addressId:'8'}],['wrong office',{shipmentOfficeId:'99'}],['bad qty',{lines:[{...line,quantity:15}]}],['empty',{lines:[]}],['no key',{lines:[{...line,offer:{...line.offer,supplierProductId:''}}]}],['not exact',{lines:[{...line,offer:{...line.offer,isOriginal:false}}]}],['insufficient',{lines:[{...line,quantity:100}]}],
 ] as const)('prewrite rejection: %s',async(_name,patch)=>{const f=fixture();expect((await f.adapter.submitOrder!({...req,...patch} as SupplierOrderRequest)).status).toBe('blocked_external');expect(f.posts()).toHaveLength(0);});
 it.each([
  ['no brand','/search/brands',[{brand:'other',number:'DEMOP001'}]],
  ['wrong route','/search/articles',[{...pos,supplierCode:'999',packing:4,availability:73,deliveryPeriod:24,deliveryPeriodMax:48}]],
  ['changed price','/search/articles',[{...pos,price:277,packing:4,availability:73,deliveryPeriod:24,deliveryPeriodMax:48}]],
  ['multiple items at same route','/search/articles',[pos,pos]],
  ['second charge','/search/articles',[{...pos,additionalPrice:'8',packing:4,availability:73,deliveryPeriod:24,deliveryPeriodMax:48}]],
  ['replacement ETA','/search/articles',[{...pos,packing:4,availability:73,deliveryPeriod:24,deadlineReplace:96}]],
  ['used part','/search/articles',[{...pos,isUsed:1,packing:4,availability:73,deliveryPeriod:24,deliveryPeriodMax:48}]],
 ] as const)('immediate fresh search guard: %s',async(_name,path,value)=>{const f=fixture({[path]:value});expect((await f.adapter.submitOrder!(req)).status).toBe('blocked_external');expect(f.posts()).toHaveLength(0);});
 it.each([['expired',{expiresAt:'2020-01-01Z'}],['wrong route',{supplierCode:'A'}],['other account',{accountScope:'someone'}],['other method',{shipmentMethod:'9'}]])('no scope/warranty borrowing: %s',async(_name,patch)=>{const f=fixture({},true,{...required,...patch as object});expect((await f.adapter.submitOrder!(req)).status).toBe('blocked_external');expect(f.posts()).toHaveLength(0);});
 it.each([
   ['partial despite whole order',{status:0,orders:[order]}],
   ['partial in status 1',{status:1,orders:[{...order,positions:[{...pos,quantity:11}]}]}],
   ['wrong brand',{status:1,orders:[{...order,positions:[{...pos,brand:'NGK'}]}]}],
   ['wrong source',{status:1,orders:[{...order,positions:[{...pos,supplierCode:1}]}]}],
   ['wrong key',{status:1,orders:[{...order,positions:[{...pos,itemKey:'other'}]}]}],
   ['changed price',{status:1,orders:[{...order,positions:[{...pos,price:277}]}]}],
   ['changed ETA',{status:1,orders:[{...order,positions:[{...pos,deadlineMax:96}]}]}],
   ['foreign item',{status:1,orders:[{...order,positions:[pos,{...pos,brand:'other'}]}]}],
   ['wrong correlation',{status:1,clientOrderNumber:'else',orders:[order]}],
   ['bare id',{status:1,orders:[{number:'8711'}]}],
   ['unknown result',new Error('timeout')],
 ])('nonretry after POST: %s',async(_name,value)=>{const f=fixture({'/orders/instant':value});expect(await f.adapter.submitOrder!(req)).toMatchObject({status:'error',reconciliationRequired:true,error:{code:'unknown_outcome',retryable:false}});expect(f.posts()).toHaveLength(1);});
 it.each([
  ['fee',{deliveryCost:'1.03'}],['missing fee',{deliveryCost:undefined}],['wrong sum',{sum:99}],['unrelated reference',{clientOrderNumber:'other'}],['other order number',{number:'8712'}],['wrong date',{shipmentDate:'2027-01-05'}],['unrecognized status',{status:'На согласовании цены'}],['wrong received qty',{positions:[{...pos,quantityOrdered:11}]}],['foreign currency scaling',{positions:[{...pos,priceInSiteCurrency:552}]}],
 ])('readback holds reconciliation: %s',async(_name,patch)=>{const f=fixture({'/orders/list':[{...order,...patch as object}]});expect(await f.adapter.submitOrder!(req)).toMatchObject({reconciliationRequired:true,observedExternalOrderIds:['8711']});expect(f.posts()).toHaveLength(1);});
 it.each([['existing',{count:1,items:[{...order,date:'2030-12-23'}]}],['unlabelled same item',{count:1,items:[{...order,date:'2030-12-23',clientOrderNumber:null}]}],['incomplete',{count:99,items:[]}],['malformed',{count:1,items:[{number:'1',date:'2030-12-23'}]}]])('history guard: %s',async(name,history)=>{const f=fixture({'/orders':history});expect((await f.adapter.submitOrder!(req)).status).toBe(name==='existing'||name==='unlabelled same item'?'error':'blocked_external');expect(f.posts()).toHaveLength(0);});
 it('read-only live wrapper preserves options, strips submit even in fixtures with verified terms',async()=>{const f=fixture();const r=createSupplierRegistry();const wrapped=readOnlyRegistry(createSupplierRegistryFromAdapters({...r.adapters,megaros:f.adapter})).get('megaros');expect((await wrapped.loadOrderContext!({minDeadlineHours:24,maxDeadlineHours:48})).capabilities.submitOrder).toBe(false);expect(await wrapped.submitOrder!(req)).toMatchObject({status:'blocked_external'});expect(f.posts()).toHaveLength(0);});
});

describe("public adapter requires newly configured verified terms",()=>{
  it("cannot submit without a new protected route even with caller-supplied local metadata",async()=>{
    const f=fixture({},false);
    const local={companyId:"demo-company",orderId:"demo-order",orderItemId:"demo-item",
      quoteOfferId:"demo-quote",warehouseId:line.warehouseId,brand:line.offer.brand,article:line.offer.article,
      quantity:line.quantity,unitPriceKopecks:line.offer.purchasePriceKopecks,deliveryDays:line.offer.deliveryDays};
    const ctx=await f.adapter.loadOrderContext!({megarosLocalLine:local});
    expect(ctx.capabilities.submitOrder).toBe(false);
    expect((await f.adapter.submitOrder!({...req,megarosLocalLine:local})).status).toBe("blocked_external");
    expect(f.posts()).toHaveLength(0);
  });
  it("accepts a composite-key result only for the independently matched synthetic brand/article",async()=>{
    const key=pos.brand+pos.number;
    const value={ [key]:{brand:pos.brand,number:pos.number,numberFix:pos.number},
      ["OTHER"+pos.number]:{brand:"OTHER",number:pos.number,numberFix:pos.number} };
    const f=fixture({"/search/brands":value});
    const result=await f.adapter.submitOrder!(req);
    expect(result).toHaveProperty("externalOrderIds");
    expect(f.posts()).toHaveLength(1);
    const wrong=fixture({"/search/brands":{WRONG:{brand:pos.brand,number:pos.number}}});
    expect((await wrong.adapter.submitOrder!(req)).status).toBe("blocked_external");
    expect(wrong.posts()).toHaveLength(0);
  });
});
