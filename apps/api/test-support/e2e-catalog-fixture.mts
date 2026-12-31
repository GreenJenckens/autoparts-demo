// Test-only entrypoint, never imported or registered by the production server.
import { loadEnv } from '@autopartsdemo/config';
import { createDb, companies } from '@autopartsdemo/db';
import { createSupplierRegistry, createSupplierRegistryFromAdapters } from '@autopartsdemo/integrations';
import { buildApp } from '../src/app.js';
const url = new URL(process.env.DATABASE_URL ?? 'http://invalid');
const article = process.argv[2] ?? '';
if (!process.send || process.env.NODE_ENV !== 'test' || url.hostname !== '127.0.0.1' ||
    !/^postgres(?:ql)?:$/.test(url.protocol) || url.pathname !== "/autoparts_demo_test" || Number(url.port)!==Number(process.env.AUTOPARTS_DEMO_DB_PORT || "55492") || url.username!=="demo_user" || !!url.search || !!url.hash ||
    !/^AUDIT-[A-F0-9]{12}$/.test(article)) throw new Error('Expected the isolated local Playwright fixture');
const db = createDb(url.toString());
const [company] = await db.select({ id: companies.id }).from(companies).limit(1);
if (!company) throw new Error('Missing synthetic E2E company');
const suppliers = createSupplierRegistryFromAdapters({
  ...createSupplierRegistry().adapters,
  rossko: { id: 'rossko', title: 'Fixture', capabilities: { articleSearch: true, analogSearch: false, submitOrder: false },
    status: () => 'ready',
    async searchByArticle(query) {
      const match = query.article === article && query.brand === 'QA';
      return {status:'ready',supplierId:'rossko',fetchedAt:new Date().toISOString(),partial:false,warnings:[],
        offers:match?[{supplierId:'rossko',brand:'QA',article,name:'Тестовый фильтр',purchasePriceKopecks:105263,quantity:3,deliveryDays:2,isOriginal:true}]:[]};
    },
  },
});
const app = await buildApp({db,suppliers,logger:false,env:loadEnv({
  NODE_ENV:'test', DATABASE_URL:url.toString(), SITE_COMPANY_ID:company.id, SESSION_COOKIE_NAME:'autopartsdemo_session',
  API_HOST:'127.0.0.1',API_PORT:'3001',CRM_ORIGIN:'http://127.0.0.1:5173',SITE_ORIGIN:'http://127.0.0.1:5174',LOG_LEVEL:'silent',
})});
const address = await app.listen({port:0,host:'127.0.0.1'});
process.once('disconnect', async()=>{await app.close(); await db.$client.end();});
process.send({address});
