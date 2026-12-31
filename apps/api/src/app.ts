import { randomUUID } from 'node:crypto';

import { createFapiClient, createHttpTransport, createSupplierRegistry } from '@autopartsdemo/integrations';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance } from 'fastify';

import { buildRequestLoggerOptions } from './lib/log-redaction.js';
import { registerAuth } from './plugins/auth.js';
import { registerCors } from './plugins/cors.js';
import { registerSiteAuth, registerSiteConfigGuard } from './plugins/site-auth.js';
import { registerSiteCsrfProtection } from './plugins/site-csrf.js';
import { registerCsrfProtection } from './plugins/csrf.js';
import { registerErrorHandler } from './plugins/error-handler.js';
import { registerRequestContext } from './plugins/request-context.js';
import { authRoutes } from './routes/auth.js';
import { apiKeysRoutes } from './routes/api-keys.js';
import { accountingExchangeRoutes } from './routes/accounting-exchange.js';
import { auditRoutes } from './routes/audit.js';
import { avitoExportsRoutes, avitoPublicRoutes } from './routes/avito-exports.js';
import { cartRoutes } from './routes/cart.js';
import { catalogProfilesRoutes } from './routes/catalog-profiles.js';
import { catalogQuotesRoutes } from './routes/catalog-quotes.js';
import { catalogPhotosRoutes } from './routes/catalog-photos.js';
import { catalogSuppliersRoutes } from './routes/catalog-suppliers.js';
import { clientsRoutes } from './routes/clients.js';
import { companyRoutes } from './routes/company.js';
import { crmAiSelectionRoutes } from './routes/crm-ai-selection.js';
import { documentsRoutes } from './routes/documents.js';
import { financeRoutes } from './routes/finance.js';
import { financeFeesRoutes } from './routes/finance-fees.js';
import { fiscalRoutes } from './routes/fiscal.js';
import { healthRoutes } from './routes/health.js';
import { orderDocumentsRoutes } from './routes/order-documents.js';
import { ordersRoutes } from './routes/orders.js';
import { overviewRoutes } from './routes/overview.js';
import { paymentsRoutes } from './routes/payments.js';
import { photoLibraryRoutes } from './routes/photo-library.js';
import { purchasesRoutes } from './routes/purchases.js';
import { priceMailRoutes } from './routes/price-mail.js';
import { publicCompanyRoutes } from './routes/public-company.js';
import { reportsRoutes } from './routes/reports.js';
import { settingsIntegrationsRoutes } from './routes/settings-integrations.js';
import { settingsMailRoutes } from './routes/settings-mail.js';
import { setupRoutes } from './routes/setup.js';
import { siteAuthRoutes } from './routes/site-auth.js';
import { siteCatalogRoutes } from './routes/site-catalog.js';
import { siteVehicleRoutes } from './routes/site-vehicle.js';
import { siteOrderRoutes } from './routes/site-orders.js';
import { catalogBrandsRoutes } from './routes/catalog-brands.js';
import { sitePaymentRoutes } from './routes/site-payments.js';
import { siteRequestRoutes } from './routes/site-requests.js';
import { siteAiRoutes } from './routes/site-ai.js';
import { requestRoutes } from './routes/requests.js';
import { staffRoutes } from './routes/staff.js';
import { terminalRoutes } from './routes/terminal.js';
import { terminalAgentRoutes } from './routes/terminal-agent.js';
import { supplierOrdersRoutes } from './routes/supplier-orders.js';
import { supplierPricesRoutes } from './routes/supplier-prices.js';
import { warehouseRoutes } from './routes/warehouse.js';
import type { AppDeps } from './types.js';
import { createDocumentRenderer } from './services/documents/render.js';
import { createImapMailDriver } from './services/price-mail/driver.js';
import { createFetchPhotoTransport } from './services/photo-library/transport.js';

/**
 * Собирает Fastify-приложение с зависимостями (env, БД) — без listen.
 * Тесты используют `app.inject()`, production-запуск — `server.ts`.
 *
 * Внешние интеграции по умолчанию создаются здесь: реестр поставщиков и клиент
 * FAPI без ключей честно отдают `blocked_external`, сетевых вызовов нет.
 */
export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const effectiveDeps: AppDeps = {
    ...deps,
    suppliers: deps.suppliers ?? createSupplierRegistry(),
    fapi: deps.fapi ?? createFapiClient(),
    documentsRenderer: deps.documentsRenderer ?? createDocumentRenderer(),
    fiscalTransport: deps.fiscalTransport ?? createHttpTransport(),
    mailDriver: deps.mailDriver ?? createImapMailDriver(),
    photoLibraryTransport: deps.photoLibraryTransport ?? createFetchPhotoTransport(),
  };

  const app = Fastify({
    ...(deps.https === undefined ? {} : { https: deps.https }),
    /**
     * За nginx (прод) реальный клиент приходит в X-Forwarded-For.
     * Доверяем только локальному reverse proxy, иначе лимиты запросов
     * считали бы всех посетителей одним loopback-адресом.
     */
    trustProxy: deps.env.NODE_ENV === 'production' ? '127.0.0.1' : false,
    logger: deps.logger ?? buildRequestLoggerOptions(deps.env.LOG_LEVEL),
    genReqId: (incomingRequest) => {
      const header = incomingRequest.headers['x-request-id'];

      if (typeof header === 'string' && header.length > 0 && header.length <= 128) {
        return header;
      }

      return randomUUID();
    },
  });

  registerRequestContext(app);
  registerErrorHandler(app);

  await app.register(helmet, {
    // HSTS имеет смысл только когда API реально отдаётся по HTTPS.
    // В локальной разработке/тестах сервер работает по обычному HTTP,
    // поэтому Strict-Transport-Security отключается (SEC-19b).
    hsts:
      deps.env.NODE_ENV === 'production'
        ? { maxAge: 31_536_000, includeSubDomains: true }
        : false,
  });
  await app.register(cookie);
  registerCors(app, [deps.env.CRM_ORIGIN, deps.env.SITE_ORIGIN]);
  await app.register(rateLimit, {
    global: true,
    max: deps.env.RATE_LIMIT_MAX,
    timeWindow: '1 minute',
  });
  registerCsrfProtection(app);

  // Часть POST-маршрутов не требует тела (например, POST /catalog/quotes/:id/analogs).
  // Пустое тело JSON и тела с неизвестным content-type не должны падать с 400/415
  // до валидации: пустое тело → undefined, остальное обрабатывают Zod-схемы маршрутов.
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_request, body, done) => {
    const raw = typeof body === 'string' ? body.trim() : '';

    if (raw.length === 0) {
      done(null, undefined);
      return;
    }

    try {
      done(null, JSON.parse(raw));
    } catch (error) {
      done(error instanceof Error ? error : new Error('Некорректный JSON'), undefined);
    }
  });

  app.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, body, done) => {
    done(null, body.length === 0 ? undefined : body);
  });

  await registerAuth(app, effectiveDeps);
  // Агентские маршруты монтируются вне /api/v1 (Bearer-токен, без cookie/CSRF).
  await terminalAgentRoutes(app, effectiveDeps);

  await app.register(
    async (api) => {
      await healthRoutes(api, effectiveDeps);
      await setupRoutes(api, effectiveDeps);
      await authRoutes(api, effectiveDeps);
      await staffRoutes(api, effectiveDeps);
      await terminalRoutes(api, effectiveDeps);
      await companyRoutes(api, effectiveDeps);
      await auditRoutes(api, effectiveDeps);
      await settingsIntegrationsRoutes(api, effectiveDeps);
      await settingsMailRoutes(api, effectiveDeps);
      await fiscalRoutes(api, effectiveDeps);
      await overviewRoutes(api, effectiveDeps);
      await reportsRoutes(api, effectiveDeps);
      await apiKeysRoutes(api, effectiveDeps);
      await publicCompanyRoutes(api, effectiveDeps);
      await catalogSuppliersRoutes(api, effectiveDeps);
      await catalogProfilesRoutes(api, effectiveDeps);
      await catalogQuotesRoutes(api, effectiveDeps);
      await crmAiSelectionRoutes(api, effectiveDeps);
      await catalogPhotosRoutes(api, effectiveDeps);
      await cartRoutes(api, effectiveDeps);
      await clientsRoutes(api, effectiveDeps);
      await ordersRoutes(api, effectiveDeps);
      await catalogBrandsRoutes(api, effectiveDeps);
      await requestRoutes(api, effectiveDeps);
      await supplierOrdersRoutes(api, effectiveDeps);
      await supplierPricesRoutes(api, effectiveDeps);
      await priceMailRoutes(api, effectiveDeps);
      await accountingExchangeRoutes(api, effectiveDeps);
      await avitoExportsRoutes(api, effectiveDeps);
      await warehouseRoutes(api, effectiveDeps);
      await orderDocumentsRoutes(api, effectiveDeps);
      await paymentsRoutes(api, effectiveDeps);
      await financeRoutes(api, effectiveDeps);
      await financeFeesRoutes(api, effectiveDeps);
      await purchasesRoutes(api, effectiveDeps);
      await photoLibraryRoutes(api, effectiveDeps);
      await documentsRoutes(api, effectiveDeps);
    },
    { prefix: '/api/v1' },
  );

  // Публичный API сайта — отдельный контур /api/site/v1 со своим CSRF/cookie.
  await app.register(
    async (site) => {
      registerSiteConfigGuard(site, effectiveDeps);
      registerSiteAuth(site, effectiveDeps);
      registerSiteCsrfProtection(site);
      await siteAuthRoutes(site, effectiveDeps);
      await siteCatalogRoutes(site, effectiveDeps);
      await siteVehicleRoutes(site, effectiveDeps);
      await siteOrderRoutes(site, effectiveDeps);
      await sitePaymentRoutes(site, effectiveDeps);
      await siteRequestRoutes(site, effectiveDeps);
      await siteAiRoutes(site, effectiveDeps);
    },
    { prefix: '/api/site/v1' },
  );

  // Публичный feed Авито — вне /api/v1, без cookie/CSRF.
  await avitoPublicRoutes(app, effectiveDeps);

  return app;
}
