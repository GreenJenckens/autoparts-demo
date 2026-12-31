/**
 * Нормализованный контракт интеграций AutoPartsDemo CRM Next (срез 1, foundation).
 *
 * Жёсткие правила контракта:
 * - Внешняя интеграция без доступа = `blocked_external`; фиктивный успех запрещён.
 * - Деньги — целые копейки, без float.
 * - Неподтверждённые поставщиком цена, остаток или срок не превращаются в ноль:
 *   такое предложение в нормализованную выдачу не попадает (см. `Offer`).
 * - Сетевые вызовы выполняются только через инжектированный транспорт; в тестах
 *   реальная сеть не используется.
 *
 * Источник требований: ТЗ v1.0, раздел 9 (базовые 7 API-поставщиков),
 * docs/contracts/foundation-contract.md, docs/implementation-matrix.json (SUPCAT-*).
 */

/**
 * Активные API-поставщики: семь из ТЗ v1.0, АРМТЕК (добавлен владельцем
 * 2026-11-06), ПартКом (пример A) и ПартКом (пример B) — всего десять.
 * Порядок — ТЗ, затем новые подключения; реестр и UI сохраняют его.
 */
export const SUPPLIER_IDS = [
  'rossko',
  'voskhod',
  'unicon',
  'forum',
  'atrust',
  'tiss',
  'megaros',
  'armtek',
  'partkom',
  'partkom_alt',
] as const;

export type SupplierId = (typeof SUPPLIER_IDS)[number];

/** Отложенных поставщиков нет: PartKom (магазин и СТО) включены в SUPPLIER_IDS. */
export const DEFERRED_SUPPLIER_IDS = [] as const;

export type DeferredSupplierId = (typeof DEFERRED_SUPPLIER_IDS)[number];

/**
 * Явный статус результата интеграции. `ready` — источник ответил и данные
 * разобраны; `blocked_external` — нет доступа/ключей; `error` — попытка была,
 * но результат не подтверждён. Пустой ответ никогда не маскируется под `ready`.
 */
export type IntegrationStatus = 'ready' | 'blocked_external' | 'error';

export type IntegrationErrorCode =
  | 'not_configured'
  | 'invalid_input'
  | 'timeout'
  | 'network'
  | 'auth'
  | 'access_denied'
  | 'rate_limited'
  | 'payment_required'
  | 'http_error'
  | 'invalid_response'
  | 'upstream_error'
  | 'unknown_outcome'
  | 'unsupported_operation';

export interface IntegrationError {
  readonly code: IntegrationErrorCode;
  readonly message: string;
  /** Повтор того же запроса может дать другой результат (но не автоматически). */
  readonly retryable: boolean;
  readonly httpStatus?: number;
  /** Из заголовка `Retry-After`, только целые секунды. */
  readonly retryAfterSeconds?: number;
  readonly supplierId?: SupplierId;
}

/**
 * Возможности адаптера, подтверждённые контрактом поставщика.
 * Это описание источника, а не признак того, что текущий срез умеет выполнять
 * операцию: отправка закупок в срез 1 не входит.
 */
export interface SupplierCapabilities {
  readonly articleSearch: boolean;
  readonly analogSearch: boolean;
  readonly submitOrder: boolean;
}

/**
 * Нормализованное предложение поставщика.
 *
 * `purchasePriceKopecks` — закупочная цена в целых копейках (RUB).
 * `deliveryDays` — целые сутки ожидания; дробные часы округляются вверх
 * (консервативно, чтобы не обещать более ранний срок), 0 = «на складе/сегодня».
 * `isOriginal` — предложение по запрошенному артикулу, а не кросс/аналог.
 *
 * Предложение создаётся только при подтверждённых цене, остатке и сроке.
 * Неизвестное значение не подменяется нулём — строка исключается из выдачи.
 */
export interface Offer {
  readonly brand: string;
  readonly article: string;
  readonly name: string;
  readonly purchasePriceKopecks: number;
  readonly quantity: number;
  readonly deliveryDays: number;
  readonly supplierId: SupplierId;
  readonly isOriginal: boolean;
  /**
   * Код склада поставщика, с которого предложение (нужен для оформления
   * заказа: ROSSKO `stock`, TISS `warehouseId` и т. п.). Если источник его
   * не передал — поле отсутствует, и заказ через API для этой строки
   * потребует уточнения склада.
   */
  readonly warehouseId?: string;
  /** Внутренний id товара поставщика (TISS productId) — нужен для заказа. */
  readonly supplierProductId?: string;
  /** Доп. идентификаторы поставщика для заказа (не показываются клиенту). */
  readonly supplierMeta?: Readonly<Record<string, unknown>>;
}

export interface SupplierSearchInput {
  readonly article: string;
  readonly brand?: string;
  /**
   * Подсказки брендов от вызывающей стороны (например, бренды из корзины/заказа).
   * Используются адаптером только если поставщик вернул несколько брендов для
   * артикула: выбирается единственный бренд, совпадающий по нормализованному
   * имени (регистр/пробелы/дефисы не значимы). Без однозначного совпадения
   * адаптер возвращает предупреждение, а не угадывает бренд.
   */
  readonly brandHints?: readonly string[];
  /**
   * true — запрашивать только точный артикул (без кроссов поставщика).
   * false — разрешить кроссы, если источник их поддерживает.
   * По умолчанию адаптер ведёт себя как `exactOnly: true`.
   */
  readonly exactOnly?: boolean;
  readonly limit?: number;
}

export interface SupplierSearchReady {
  readonly status: 'ready';
  readonly supplierId: SupplierId;
  readonly offers: readonly Offer[];
  readonly fetchedAt: string;
  /** true — источник ответил, но выдача неполная (пагинация/частичные связи). */
  readonly partial: boolean;
  readonly warnings: readonly string[];
}

export interface SupplierSearchBlocked {
  readonly status: 'blocked_external';
  readonly supplierId: SupplierId;
  readonly reason: string;
  /** Какие именно внешние данные отсутствуют (имена env-переменных/полей). */
  readonly missing: readonly string[];
}

export interface SupplierSearchFailed {
  readonly status: 'error';
  readonly supplierId: SupplierId;
  readonly error: IntegrationError;
}

export type SupplierSearchResult =
  | SupplierSearchReady
  | SupplierSearchBlocked
  | SupplierSearchFailed;

export interface SupplierOrderLine {
  readonly offer: Offer;
  readonly quantity: number;
  readonly comment?: string;
  /** Код склада поставщика; если не задан, адаптер вправе уточнить его поиском. */
  readonly warehouseId?: string;
  /** Внутренний id товара поставщика (TISS productId) — нужен для заказа. */
  readonly supplierProductId?: string;
}

/** Internal verified CRM business identity. Neither HTTP query nor browser order DTO accepts this field. */
export interface MegarosLocalLine {
  readonly companyId:string; readonly orderId:string; readonly orderItemId:string; readonly quoteOfferId:string;
  readonly warehouseId:string; readonly brand:string; readonly article:string; readonly quantity:number;
  readonly unitPriceKopecks:number; readonly deliveryDays:number;
}
export interface MegarosObservedReceipt {
  readonly supplierOrderNumber:string; readonly unitPriceKopecks:number; readonly quantity:number;
  readonly accountOrderSumKopecks:number; readonly deliveryCostKopecks:number; readonly checkoutQuoteKopecks:number;
  readonly commercialTerms:'one_time_risk_accepted'|'fixed_verified';
}
export interface MegarosContextQuery {
  readonly megarosLocalLine?: MegarosLocalLine;
  readonly addressId?: string;
  readonly minDeadlineHours?: number;
  readonly maxDeadlineHours?: number;
}
export interface MegarosHistoryQuery {
  readonly since: string;
  readonly clientOrderNumber: string;
  readonly brand: string;
  readonly article: string;
}
export interface MegarosHistoryCheck {
  readonly complete: boolean;
  readonly matches: readonly string[];
  readonly reason?: string;
}
export interface SupplierOrderRequest {
  readonly megarosLocalLine?: MegarosLocalLine;
  readonly shipmentOfficeId?: string;
  readonly shipmentDate?: string;
  readonly historySince?: string;
  /** Opaque credential-scope snapshot, not a bearer token. */
  readonly accountScope?: string;
  readonly requestId: string;
  readonly deliveryId?: string;
  readonly addressId?: string;
  readonly paymentId?: string;
  /** Реквизиты/организация (РОССКО `requisite_id`). */
  readonly requisiteId?: string;
  readonly comment?: string;
  readonly deliveryParts?: boolean;
  readonly contact: {
    readonly name: string;
    readonly phone: string;
  };
  readonly lines: readonly SupplierOrderLine[];
}

/** Возможности окна заказа поставщику: рисуем только то, что заявлено API. */
export interface SupplierOrderCapabilities {
  readonly submitOrder: boolean;
  /** Есть метод проверки условий без создания заказа. */
  readonly checkOrder: boolean;
  readonly partialDelivery: boolean;
  readonly lineComments: boolean;
  /** У поставщика есть справочник способов оплаты. */
  readonly paymentMethods: boolean;
}

export interface SupplierOrderOption {
  readonly id: string;
  readonly title: string;
}

export interface SupplierOrderAddress extends SupplierOrderOption {
  /** Способы доставки, доступные этому адресу (коды). */
  readonly deliveryIds: readonly string[];
}

/** Дескриптор окна заказа: справочники из кабинета поставщика, без наших догадок. */
export interface SupplierOrderContext {
  readonly code?: string;
  readonly orderVersion?: 1 | 2;
  readonly accountScope?: string;
  readonly shipmentOffices?: readonly SupplierOrderOption[];
  readonly shipmentDates?: readonly SupplierOrderOption[];
  readonly supplierId: SupplierId;
  readonly title: string;
  readonly status: 'ready' | 'blocked_external' | 'error';
  readonly reason?: string;
  readonly missing?: readonly string[];
  readonly currency: string;
  readonly capabilities: SupplierOrderCapabilities;
  readonly paymentMethods: readonly SupplierOrderOption[];
  readonly deliveryMethods: readonly SupplierOrderOption[];
  readonly addresses: readonly SupplierOrderAddress[];
  readonly organizations: readonly SupplierOrderOption[];
  readonly warnings: readonly string[];
}

export interface SupplierOrderReady {
  readonly megarosReceipt?: MegarosObservedReceipt;
  readonly status: 'ready';
  readonly supplierId: SupplierId;
  readonly externalOrderIds: readonly string[];
}

export interface SupplierOrderBlocked {
  readonly status: 'blocked_external';
  readonly supplierId: SupplierId;
  readonly reason: string;
  readonly missing: readonly string[];
}

export interface SupplierOrderFailed {
  readonly megarosReceipt?: MegarosObservedReceipt;
  readonly reconciliationRequired?: boolean;
  readonly observedExternalOrderIds?: readonly string[];
  readonly status: 'error';
  readonly supplierId: SupplierId;
  readonly error: IntegrationError;
}

export type SupplierOrderResult =
  | SupplierOrderReady
  | SupplierOrderBlocked
  | SupplierOrderFailed;

/**
 * Адаптер одного поставщика. Конфигурация и транспорт инжектируются при
 * создании; адаптер не читает env сам и не хранит секреты вне конфига.
 */
export interface SupplierAdapter {
  readonly id: SupplierId;
  /** Название для пользователя (русский). */
  readonly title: string;
  readonly capabilities: SupplierCapabilities;
  /**
   * Статус конфигурации подключения:
   * `ready` — ключи и транспорт переданы;
   * `blocked_external` — нет ключей/доступа;
   * `error` — ключи есть, но транспорт не передан (сетевой вызов невозможен).
   */
  status(): IntegrationStatus;
  searchByArticle(input: SupplierSearchInput): Promise<SupplierSearchResult>;
  /** Есть только у поставщиков, где контракт допускает отправку закупки. */
  submitOrder?(input: SupplierOrderRequest): Promise<SupplierOrderResult>;
  /** Справочники кабинета для окна заказа (доставка/оплата/адреса/реквизиты). */
  loadOrderContext?(input?: MegarosContextQuery): Promise<SupplierOrderContext>;
  orderAccountScope?(): string | null;
  checkMegarosHistory?(input: MegarosHistoryQuery): Promise<MegarosHistoryCheck>;
}
