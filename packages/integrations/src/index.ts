/**
 * @autopartsdemo/integrations — контрактный слой внешних интеграций среза 1.
 *
 * Публичный API пакета:
 * - нормализованные типы поставщиков и результатов (`types.ts`);
 * - HTTP-транспорт с таймаутами и честными ошибками (`http.ts`);
 * - семь адаптеров поставщиков и реестр (`suppliers/*`);
 * - клиент каталога аналогов FAPI с кэшем и учётом кредитов (`fapi/client.ts`).
 *
 * Реальная сеть в тестах не используется: транспорт инжектируется.
 */

export { DEFERRED_SUPPLIER_IDS, SUPPLIER_IDS } from './types';
export type {
  DeferredSupplierId,
  IntegrationError,
  IntegrationErrorCode,
  IntegrationStatus,
  MegarosContextQuery,
  MegarosLocalLine,
  MegarosObservedReceipt,
  MegarosHistoryQuery,
  MegarosHistoryCheck,
  Offer,
  SupplierAdapter,
  SupplierCapabilities,
  SupplierId,
  SupplierOrderBlocked,
  SupplierOrderFailed,
  SupplierOrderReady,
  SupplierOrderRequest,
  SupplierOrderResult,
  SupplierOrderCapabilities,
  SupplierOrderContext,
  SupplierOrderOption,
  SupplierOrderAddress,
  SupplierSearchBlocked,
  SupplierSearchFailed,
  SupplierSearchInput,
  SupplierSearchReady,
  SupplierSearchResult,
} from './types';

export {
  DEFAULT_HTTP_TIMEOUT_MS,
  DEFAULT_MAX_RESPONSE_BYTES,
  DEFAULT_MAX_RETRIES,
  DEFAULT_RETRY_DELAY_MS,
  MAX_HTTP_TIMEOUT_MS,
  createHttpTransport,
} from './http';
export type {
  FetchInitLike,
  FetchLike,
  HttpFailure,
  HttpOutcome,
  HttpRequest,
  HttpResponseHeaders,
  HttpResponseLike,
  HttpSuccess,
  HttpTransport,
  HttpTransportOptions,
} from './http';

export {
  SUPPLIERS,
  createSupplierRegistry,
  createSupplierRegistryFromAdapters,
} from './suppliers/registry';
export type {
  SupplierConfigs,
  SupplierRegistry,
  SupplierRegistryOptions,
} from './suppliers/registry';

export {
  ENV_MEGAROS_ENDPOINT,
  ENV_ROSSKO_ADDRESS_ID,
  ENV_ROSSKO_DELIVERY_ID,
  ENV_TISS_CONTRACT_ID,
  ENV_TISS_LEGAL_ORGANIZATION_ID,
  ENV_TISS_OUTLET_ID,
  SUPPLIER_ENV_KEYS,
  createSupplierRegistryFromEnv,
  supplierEnabledEnvKey,
} from './supplier-registry-env';

export {
  LIVE_ALLOW_ORDERS_ENV,
  LIVE_ENV_NAMES,
  LIVE_MODE_ENV,
  liveModeEnabled,
  readLiveCredentials,
  readOnlyRegistry,
} from './live-credentials';
export type { LiveCredentials } from './live-credentials';

export { ROSSKO_ORIGIN, ROSSKO_SEARCH_ENDPOINT, createRosskoAdapter } from './suppliers/rossko';
export type { RosskoConfig } from './suppliers/rossko';
export { VOSKHOD_ORIGIN, createVoskhodAdapter } from './suppliers/voskhod';
export type { VoskhodConfig } from './suppliers/voskhod';
export { UNICOM_ORIGIN, createUniconAdapter } from './suppliers/unicon';
export type { UniconConfig } from './suppliers/unicon';
export { FORUM_ORIGIN, createForumAdapter } from './suppliers/forum';
export type { ForumConfig } from './suppliers/forum';
export { A_TRUST_ORIGIN, createATrustAdapter } from './suppliers/atrust';
export type { ATrustConfig } from './suppliers/atrust';
export { TISS_ORIGIN, createTissAdapter } from './suppliers/tiss';
export type { TissConfig } from './suppliers/tiss';
export { createMegarosAdapter } from './suppliers/megaros';
export type { MegarosConfig } from './suppliers/megaros';
export {
  ARMTEK_ORIGIN,
  ARMTEK_SEARCH_ENDPOINT,
  armtekDeliveryDays,
  createArmtekAdapter,
  parseArmtekDateTime,
} from './suppliers/armtek';
export type { ArmtekConfig } from './suppliers/armtek';

export {
  FAPI_BASE_URL,
  FAPI_CACHE_TTL_MS,
  FAPI_CREDIT_COST_CROSSES,
  FAPI_IMAGE_CREDIT_COST,
  FAPI_IMAGE_MAX_BYTES,
  classifyFapiAnalogRating,
  createFapiClient,
} from './fapi/client';
export type {
  FapiAnalogRating,
  FapiImageFetch,
  FapiImageFailure,
  FapiImageInput,
  FapiImageOk,
  FapiImageResponse,
  FapiImageResult,
  FapiAnalogRatingLevel,
  FapiClient,
  FapiClientOptions,
  FapiClientStats,
  FapiConfig,
  FapiLookupBlocked,
  FapiLookupFailed,
  FapiLookupInput,
  FapiLookupReady,
  FapiLookupResult,
  FapiPart,
} from './fapi/client';
// FAPI Catalog API (catalogList/dt): справочники для каталога сайта.
export {
  FAPI_CATALOG_BASE_URL,
  FAPI_CATALOG_CREDITS,
  createFapiCatalogClient,
} from './fapi/catalog';
export type {
  FapiCatalogClient,
  FapiCatalogOptions,
  FapiCatalogResult,
} from './fapi/catalog';

// ─────────────────────────────────────────────────────────────────────────────
// Терминал Альфа-Банка и фискальные чеки КОМТЕТ (срез 4a, plan P5, task-25).
// ─────────────────────────────────────────────────────────────────────────────
export { ALFA_PROVIDER, ALFA_TERMINAL_TITLE, createAlfaTerminalAdapter } from './payments/alfa';
export type { AlfaTerminalAdapterOptions, AlfaTerminalConfig } from './payments/alfa';
export { createPartkomAdapter, PARTKOM_ORIGIN } from './suppliers/partkom';
export type { PartkomConfig, PartkomIdentity } from './suppliers/partkom';
export { AlfaAcquiringError, createAlfaAcquiringClient } from './payments/alfa-acquiring';
export type { AlfaAcquiringConfig, AlfaRegisterInput, AlfaRegisterResult, AlfaStatusResult } from './payments/alfa-acquiring';
export { TERMINAL_PROVIDER_IDS } from './payments/terminal';
export type {
  TerminalAdapter,
  TerminalCancelInput,
  TerminalChargeInput,
  TerminalOperationKind,
  TerminalPaymentMethod,
  TerminalProviderId,
  TerminalRefundInput,
  TerminalResult,
  TerminalResultBlocked,
  TerminalResultFailed,
  TerminalResultReady,
  TerminalResultUnknown,
} from './payments/terminal';

export {
  COMITET_ORIGIN,
  COMITET_PROVIDER,
  COMITET_TITLE,
  comitetSignature,
  createComitetFiscalAdapter,
} from './fiscal/comitet';
export type { ComitetAdapterOptions, ComitetConfig } from './fiscal/comitet';
export { FISCAL_PROVIDER_IDS } from './fiscal/fiscal';
export type {
  FiscalAdapter,
  FiscalOperationKind,
  FiscalProviderId,
  FiscalRefundInput,
  FiscalResult,
  FiscalResultBlocked,
  FiscalResultFailed,
  FiscalResultReady,
  FiscalSaleInput,
} from './fiscal/fiscal';

// Чистый построитель предпросмотра чека КОМТЕТ (срез 10B1, task-42):
// без сети/БД/секретов; issues вместо исключений; stable sha256 previewHash.
export {
  KOMTET_SNO_VALUES,
  KOMTET_VAT_RATES,
  buildKomtetReceiptPreview,
  canonicalizeKomtetPreview,
  computeKomtetPreviewHash,
  komtetPreviewHash,
  sha256Hex,
} from './fiscal/comitet-preview';
export type {
  KomtetPaymentSourceMethod,
  KomtetPreview,
  KomtetPreviewCompany,
  KomtetPreviewHashBody,
  KomtetPreviewInput,
  KomtetPreviewInputAllocation,
  KomtetPreviewInputCompany,
  KomtetPreviewInputLine,
  KomtetPreviewInputPayment,
  KomtetPreviewInputRecipient,
  KomtetPreviewLine,
  KomtetPreviewPayment,
  KomtetPreviewRecipient,
  KomtetPurpose,
  KomtetReceiptIntent,
  KomtetReceiptPaymentMethod,
  KomtetSno,
  KomtetVat,
} from './fiscal/comitet-preview';

// ─────────────────────────────────────────────────────────────────────────────
// Avito photo fallback (task-128): поставщики → Google/Yandex, валидация фото.
// ─────────────────────────────────────────────────────────────────────────────
export * from './avito-photos';

// ─────────────────────────────────────────────────────────────────────────────
// ТОЛЬКО ДЛЯ ТЕСТОВ И ДЕМО. Не использовать в production: фикстуры отдают
// синтетические офферы и статусы без внешних вызовов (plan C5, task-13).
// ─────────────────────────────────────────────────────────────────────────────
export {
  FIXTURE_BLOCKED_REASON,
  FIXTURE_ERROR_MESSAGE,
  FIXTURE_FETCHED_AT,
  MIXED_REGISTRY_OFFERS,
  MIXED_REGISTRY_STATUSES,
  createBlockedRegistry,
  createMixedRegistry,
  createReadyRegistry,
} from './test-support/registry-fixtures';
