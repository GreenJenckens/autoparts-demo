import { describe, expect, it } from 'vitest';

import { siteCatalogCache, siteCustomerSessions, siteCustomers, siteOrders, supplierOrders } from '@autopartsdemo/db';
import type { SupplierAdapter, SupplierId, SupplierRegistry } from '@autopartsdemo/integrations';
import { createSupplierRegistryFromAdapters } from '@autopartsdemo/integrations';

import { createTestApp, getCompany, login, setupCompany, TEST_ENV, useTestApp } from '../test/helpers.js';
import { randomUUID } from 'node:crypto';
import { sha256Hex } from '../lib/crypto.js';

const ctx = useTestApp();

function offer(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    supplierId: 'rossko' as const,
    brand: 'BOSCH',
    article: 'A-1',
    name: 'Фильтр',
    purchasePriceKopecks: 10_000,
    quantity: 3,
    deliveryDays: 2,
    isOriginal: true,
    ...overrides,
  };
}

function readyAdapter(offers: readonly unknown[], onSearch?: () => void): SupplierAdapter {
  return {
    id: 'rossko' as SupplierId,
    title: 'ROSSKO',
    capabilities: { articleSearch: true, analogSearch: false, submitOrder: false },
    status: () => 'ready',
    async searchByArticle() {
      onSearch?.();
      return {
        status: 'ready',
        supplierId: 'rossko',
        offers,
        fetchedAt: '2026-11-16T00:00:00.000Z',
        partial: false,
        warnings: [],
      };
    },
  } as unknown as SupplierAdapter;
}

function registryWith(adapter: SupplierAdapter): SupplierRegistry {
  return createSupplierRegistryFromAdapters({ rossko: adapter } as never);
}

async function setup() {
  await setupCompany(ctx.app);
  return getCompany(ctx.db);
}

describe('real public search and fresh checkout with isolated adapters', () => {
  it.each(['BOSCH', undefined])('ranks all known offers before top 60, brand=%s, invalidates v2', async brand => {
    const company = await setup();
    const now = new Date();
    await ctx.db.insert(siteCatalogCache).values({ companyId: company.id, kind: 'offers',
      cacheKey: 'offers:v2:m14:' + (brand ?? '') + '|A-1', fetchedAt: now,
      expiresAt: new Date(now.getTime()+60000), creditsSpent: 0,
      payload: { availability:'in_stock', offers:[], photo:null, yandexUrl:'', fetchedAt:now.toISOString() } });
    let searches = 0;
    const rows = [
      ...Array.from({length:66}, (_,i) => offer({deliveryDays:8,purchasePriceKopecks:100+i})),
      offer({quantity:0,deliveryDays:0,purchasePriceKopecks:1}),
      offer({deliveryDays:null,purchasePriceKopecks:2}), offer({deliveryDays:-1,purchasePriceKopecks:2}),
      offer({deliveryDays:0,quantity:1.5,purchasePriceKopecks:2}),
      offer({deliveryDays:2,purchasePriceKopecks:20000}), offer({deliveryDays:0,purchasePriceKopecks:30000}),
      offer({deliveryDays:2,purchasePriceKopecks:18000}),
    ];
    const app = await createTestApp(ctx.db,{env:{...TEST_ENV,SITE_COMPANY_ID:company.id},
      suppliers:registryWith(readyAdapter(rows,()=>{ searches += 1; }))});
    try {
      const url = '/api/site/v1/catalog/search?article=A-1' + (brand ? '&brand='+brand : '');
      const response = await app.inject({method:'GET',url});
      expect(response.statusCode).toBe(200);
      const body=response.json();
      expect(body.partial).toBe(true); expect(body.offers).toHaveLength(60);
      expect(body.offers.slice(0,3).map((o:{deliveryDays:number;retailPriceKopecks:number})=>[o.deliveryDays,o.retailPriceKopecks])).toEqual([[0,34200],[2,20520],[2,22800]]);
      expect(body.offers.slice(3).every((o:{deliveryDays:number;quantity:number})=>o.deliveryDays===8 && o.quantity>0)).toBe(true);
      expect((await app.inject({method:'GET',url})).json()).toEqual(body);
      expect(searches).toBe(1);
    } finally { await app.close(); }
  });

  it('cached offer cannot create stale request; confirmed exact terms outside new top 60 accepted once', async () => {
    const company = await setup();
    const initial = offer({quantity:4,deliveryDays:2,purchasePriceKopecks:10000});
    let current=[initial], searches=0;
    const adapter=readyAdapter([],()=>{});
    const suppliers=registryWith({...adapter, async searchByArticle(input) {
      searches++;
      return {...await readyAdapter(current).searchByArticle(input)};
    }});
    const app=await createTestApp(ctx.db,{env:{...TEST_ENV,SITE_COMPANY_ID:company.id},suppliers});
    try {
      const id=randomUUID(), token=randomUUID();
      await ctx.db.insert(siteCustomers).values({id,companyId:company.id,email:'buyer@example.test',passwordHash:'unused',
        firstName:'Buyer',lastName:'Fixture',phone:'+70000000002',status:'active',emailVerifiedAt:new Date(),consentAt:new Date()});
      await ctx.db.insert(siteCustomerSessions).values({customerId:id,tokenHash:sha256Hex(token),expiresAt:new Date(Date.now()+60000)});
      const req=await app.inject({method:'GET',url:'/api/site/v1/auth/csrf'});
      const csrf=req.cookies.find(c=>c.name==='site_csrf')!.value;
      const body={ customerName:'Тестовый покупатель',phone:'+70000000002',email:'buyer@example.test',deliveryMethod:'pickup',
        items:[{brand:'BOSCH',article:'A-1',quantity:2,expectedPriceKopecks:11400,expectedDeliveryDays:2}]};
      const post=()=>app.inject({method:'POST',url:'/api/site/v1/orders',cookies:{site_session:token,site_csrf:csrf},headers:{'x-site-csrf-token':csrf},payload:body});
      const browse=()=>app.inject({method:'GET',url:'/api/site/v1/catalog/search?article=A-1&brand=BOSCH'});
      for (const change of [{purchasePriceKopecks:12000},{quantity:1},{deliveryDays:4}]) {
        current=[initial];
        expect((await browse()).json().offers[0]).toMatchObject({retailPriceKopecks:11400,quantity:4,deliveryDays:2});
        current=[offer(change)];
        const before=searches;
        const rejected=await post(); expect(rejected.statusCode).toBe(409);
        expect(rejected.json().error.code).toBe('SITE_ORDER_ITEM_UNAVAILABLE'); expect(searches).toBe(before+1);
        expect(await ctx.db.select().from(siteOrders)).toHaveLength(0);
      }
      current=[...Array.from({length:65},(_,i)=>offer({deliveryDays:0,purchasePriceKopecks:200+i})),initial];
      expect((await browse()).json().offers.every((o:{deliveryDays:number})=>o.deliveryDays===0)).toBe(true);
      const accepted=await post(); expect(accepted.statusCode).toBe(201);
      expect(accepted.json().order.items[0]).toMatchObject({quantity:2,deliveryDays:2,priceKopecks:11400});
      expect(await ctx.db.select().from(siteOrders)).toHaveLength(1);
      const inbox = await app.inject({ method:'GET', url:'/api/v1/incoming-site-orders' });
      expect(inbox.statusCode).toBe(401);
      const auth = await login(app);
      const page = await app.inject({ method:'GET', url:'/api/v1/incoming-site-orders?limit=1', cookies:auth.cookies });
      expect(page.statusCode).toBe(200);
      expect(page.json()).toMatchObject({ hasMore:false, items:[{id:accepted.json().order.id, items:[{priceKopecks:11400,deliveryDays:2,quantity:2}]}] });
      expect(await ctx.db.select().from(supplierOrders)).toHaveLength(0);
    } finally { await app.close(); }
  });
});
