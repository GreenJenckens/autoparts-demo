import * as catalogConstants from './schema/catalog-constants.js';
import * as ordersConstants from './schema/orders-constants.js';
import * as financeConstants from './schema/finance-constants.js';
import * as documentsConstants from './schema/documents-constants.js';
import * as companiesSchema from './schema/companies.js';
import * as usersSchema from './schema/users.js';
import * as apiKeysSchema from './schema/api-keys.js';
import * as integrationSecretsSchema from './schema/integration-secrets.js';
import * as sessionsSchema from './schema/sessions.js';
import * as auditLogSchema from './schema/audit-log.js';
import * as jobsSchema from './schema/jobs.js';
import * as supplierConnectionsSchema from './schema/supplier-connections.js';
import * as supplierRoutesSchema from './schema/supplier-routes.js';
import * as priceProfilesSchema from './schema/price-profiles.js';
import * as priceProfileHistorySchema from './schema/price-profile-history.js';
import * as quotesSchema from './schema/quotes.js';
import * as priceImportSchema from './schema/price-import.js';
import * as priceMailSchema from './schema/price-mail.js';
import * as avitoExportSchema from './schema/avito-export.js';
import * as accountingExchangeSchema from './schema/accounting-exchange.js';
import * as financeFeesSchema from './schema/finance-fees.js';
import * as purchasesSchema from './schema/purchases.js';
import * as photoLibrarySchema from './schema/photo-library.js';
import * as avitoPhotoSnapshotsSchema from './schema/avito-photo-snapshots.js';
import * as fapiSchema from './schema/fapi.js';
import * as siteCustomersSchema from './schema/site-customers.js';
import * as siteCatalogCacheSchema from './schema/site-catalog-cache.js';
import * as fapiPhotoCacheSchema from './schema/fapi-photo-cache.js';
import * as cartsSchema from './schema/carts.js';
import * as clientsSchema from './schema/clients.js';
import * as ordersSchema from './schema/orders.js';
import * as supplierOrdersSchema from './schema/supplier-orders.js';
import * as warehouseSchema from './schema/warehouse.js';
import * as returnsSchema from './schema/returns.js';
import * as paymentsSchema from './schema/payments.js';
import * as terminalAgentSchema from './schema/terminal-agent.js';
import * as terminalSchema from './schema/terminal.js';
import * as fiscalSchema from './schema/fiscal.js';
import * as financeSchema from './schema/finance.js';
import * as documentsSchema from './schema/documents.js';

/** Реестр схемы для Drizzle-клиента (таблицы срезов 1–4b). */
export const schema = {
  ...catalogConstants,
  ...ordersConstants,
  ...financeConstants,
  ...documentsConstants,
  ...companiesSchema,
  ...usersSchema,
  ...apiKeysSchema,
  ...integrationSecretsSchema,
  ...sessionsSchema,
  ...auditLogSchema,
  ...jobsSchema,
  ...supplierConnectionsSchema,
  ...supplierRoutesSchema,
  ...priceProfilesSchema,
  ...priceProfileHistorySchema,
  ...quotesSchema,
  ...priceImportSchema,
  ...priceMailSchema,
  ...avitoExportSchema,
  ...accountingExchangeSchema,
  ...financeFeesSchema,
  ...purchasesSchema,
  ...photoLibrarySchema,
  ...avitoPhotoSnapshotsSchema,
  ...fapiSchema,
  ...siteCustomersSchema,
  ...siteCatalogCacheSchema,
  ...fapiPhotoCacheSchema,
  ...cartsSchema,
  ...clientsSchema,
  ...ordersSchema,
  ...supplierOrdersSchema,
  ...warehouseSchema,
  ...returnsSchema,
  ...paymentsSchema,
  ...terminalAgentSchema,
  ...terminalSchema,
  ...fiscalSchema,
  ...financeSchema,
  ...documentsSchema,
};
