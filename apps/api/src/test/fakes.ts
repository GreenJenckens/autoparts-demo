import type {
  FapiClient,
  FapiClientStats,
  FapiImageResult,
  FapiLookupResult,
  FapiPart,
  IntegrationError,
  IntegrationStatus,
  Offer,
  SupplierAdapter,
  SupplierId,
  SupplierOrderResult,
  SupplierRegistry,
  SupplierSearchInput,
  SupplierSearchResult,
} from '@autopartsdemo/integrations';
import { SUPPLIER_IDS } from '@autopartsdemo/integrations';

/**
 * Фейковые адаптеры/реестр/FAPI только для тестов API каталога.
 * Сеть не используется: ready-ответы задаются явно, без ключей — blocked.
 */

const SUPPLIER_TITLES: Readonly<Record<SupplierId, string>> = {
  rossko: 'РОССКО',
  voskhod: 'Восход-Авто',
  unicon: 'Юником',
  forum: 'Форум-Авто',
  atrust: 'А-Траст',
  tiss: 'TISS',
  partkom: 'ПартКом (пример A)',
  partkom_alt: 'ПартКом (пример B)',
  megaros: 'Мегарос',
  armtek: 'АРМТЕК',
};

export interface FakeAdapterSpec {
  /** Готовые офферы → источник `ready`. */
  readonly offers?: readonly Offer[];
  /** Задержка ответа (для проверки параллельности/таймаута). */
  readonly delayMs?: number;
  /** Промис не завершится — проверка таймаута. */
  readonly hang?: boolean;
  /** Источник без доступа. */
  readonly blocked?: boolean;
  /** Техническая ошибка источника. */
  readonly error?: IntegrationError;
  /** Если задан — у адаптера появляется submitOrder с этим результатом. */
  readonly submitOrderResult?: SupplierOrderResult;
}

function readySearch(supplierId: SupplierId, offers: readonly Offer[]): SupplierSearchResult {
  return {
    status: 'ready',
    supplierId,
    offers,
    fetchedAt: new Date().toISOString(),
    partial: false,
    warnings: [],
  };
}

function blockedSearch(supplierId: SupplierId): SupplierSearchResult {
  return {
    status: 'blocked_external',
    supplierId,
    reason: 'Серверные ключи поставщика не настроены.',
    missing: [`${supplierId.toUpperCase()}_API_KEY`],
  };
}

function failedSearch(supplierId: SupplierId, error?: IntegrationError): SupplierSearchResult {
  return {
    status: 'error',
    supplierId,
    error:
      error ?? {
        code: 'http_error',
        message: 'Источник вернул ошибку HTTP.',
        retryable: false,
        supplierId,
      },
  };
}

export function createFakeAdapter(id: SupplierId, spec: FakeAdapterSpec = {}): SupplierAdapter {
  const adapter: SupplierAdapter = {
    id,
    title: SUPPLIER_TITLES[id],
    capabilities: {
      articleSearch: true,
      analogSearch: true,
      submitOrder: spec.submitOrderResult !== undefined,
    },
    status(): IntegrationStatus {
      if (spec.blocked === true) return 'blocked_external';
      if (spec.error !== undefined) return 'error';
      return 'ready';
    },
    async searchByArticle(_input: SupplierSearchInput): Promise<SupplierSearchResult> {
      if (spec.hang === true) {
        return new Promise<SupplierSearchResult>(() => {
          // Намеренно никогда не завершается: тест проверяет таймаут.
        });
      }

      if (spec.delayMs !== undefined && spec.delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, spec.delayMs));
      }

      if (spec.blocked === true) return blockedSearch(id);
      if (spec.error !== undefined) return failedSearch(id, spec.error);
      return readySearch(id, spec.offers ?? []);
    },
    ...(spec.submitOrderResult === undefined
      ? {}
      : {
          async submitOrder(): Promise<SupplierOrderResult> {
            return spec.submitOrderResult as SupplierOrderResult;
          },
        }),
  };

  return adapter;
}

export function readyOrderResult(
  supplierId: SupplierId,
  externalOrderIds: string[] = ['EXT-1'],
): SupplierOrderResult {
  return { status: 'ready', supplierId, externalOrderIds };
}

export function createFakeRegistry(
  specs: Partial<Record<SupplierId, FakeAdapterSpec>> = {},
): SupplierRegistry {
  const adapters = {} as Record<SupplierId, SupplierAdapter>;

  for (const id of SUPPLIER_IDS) {
    adapters[id] = createFakeAdapter(id, specs[id] ?? { blocked: true });
  }

  return {
    ids: SUPPLIER_IDS,
    adapters,
    has(id: string): boolean {
      return (SUPPLIER_IDS as readonly string[]).includes(id);
    },
    get(id: string): SupplierAdapter {
      if (!(SUPPLIER_IDS as readonly string[]).includes(id)) {
        throw new Error(`Неизвестный поставщик: ${id}`);
      }
      return adapters[id as SupplierId];
    },
    list(): readonly SupplierAdapter[] {
      return SUPPLIER_IDS.map((id) => adapters[id]);
    },
    statuses(): Readonly<Record<SupplierId, IntegrationStatus>> {
      const result = {} as Record<SupplierId, IntegrationStatus>;
      for (const id of SUPPLIER_IDS) result[id] = adapters[id].status();
      return result;
    },
  };
}

/**
 * Смешанный реестр: 6 ready (включая АРМТЕК) + 3 blocked (tiss, partkom, partkom_alt)
 * + 1 error (megaros).
 */
export function createMixedRegistry(offersPerReadySupplier = 2): SupplierRegistry {
  const specs: Partial<Record<SupplierId, FakeAdapterSpec>> = {
    rossko: { offers: buildOffers('rossko', offersPerReadySupplier) },
    voskhod: { offers: buildOffers('voskhod', offersPerReadySupplier) },
    unicon: { offers: buildOffers('unicon', offersPerReadySupplier) },
    forum: { offers: buildOffers('forum', offersPerReadySupplier) },
    atrust: { offers: buildOffers('atrust', offersPerReadySupplier) },
    armtek: { offers: buildOffers('armtek', offersPerReadySupplier) },
    tiss: { blocked: true },
    partkom: { blocked: true },
    partkom_alt: { blocked: true },
    megaros: { error: { code: 'timeout', message: 'Мегарос не ответил', retryable: true } },
  };

  return createFakeRegistry(specs);
}

/** Все источники (10) `ready` с предсказуемыми офферами. */
export function createAllReadyRegistry(offersPerSupplier = 1): SupplierRegistry {
  const specs: Partial<Record<SupplierId, FakeAdapterSpec>> = {};

  for (const id of SUPPLIER_IDS) {
    specs[id] = { offers: buildOffers(id, offersPerSupplier) };
  }

  return createFakeRegistry(specs);
}

/** Офферы с предсказуемыми полями для проверки фильтров/сортировки. */
export function buildOffers(supplierId: SupplierId, count = 1): Offer[] {
  return Array.from({ length: count }, (_value, index) => ({
    brand: index % 2 === 0 ? 'BOSCH' : 'MANN-FILTER',
    article: `ART-${supplierId}-${index + 1}`,
    name: `Деталь ${supplierId} ${index + 1}`,
    purchasePriceKopecks: 10_000 + index * 1_000 + (SUPPLIER_IDS.indexOf(supplierId) * 100),
    quantity: index === 0 ? 5 : 0,
    deliveryDays: index + 1,
    supplierId,
    isOriginal: index % 2 === 0,
  }));
}

export interface FakeFapiOptions {
  readonly result?: FapiLookupResult;
  readonly creditsPerCall?: number;
  readonly status?: IntegrationStatus;
  /** Результат платного imageList; по умолчанию blocked_external. */
  readonly imageResult?: FapiImageResult;
}

export function createFakeFapi(options: FakeFapiOptions = {}): FapiClient {
  let creditsSpent = 0;

  const fapi: FapiClient = {
    async fetchImage(): Promise<FapiImageResult> {
      return (
        options.imageResult ?? {
          status: 'blocked_external',
          reason: 'FAPI не настроен: нет ключа компании',
          creditsSpent,
          billableOutcomeUnknown: false,
        }
      );
    },
    async lookupAnalogs(): Promise<FapiLookupResult> {
      if (options.result !== undefined) {
        creditsSpent += options.creditsPerCall ?? 0;
        return options.result;
      }

      creditsSpent += options.creditsPerCall ?? 0;
      return {
        status: 'blocked_external',
        article: 'ART-1',
        reason: 'Серверный ключ FAPI не настроен.',
        missing: ['FAPI_API_KEY'],
        creditsSpent,
      };
    },
    status(): IntegrationStatus {
      return options.status ?? 'blocked_external';
    },
    stats(): FapiClientStats {
      return { creditsSpent, cacheHits: 0, cacheEntries: 0 };
    },
  };

  return fapi;
}

export function fapiPart(brand: string, article: string, name: string, isOriginal = false): FapiPart {
  return { brand, articleOriginal: article, articleNormalized: article, name, isOriginal };
}

/** FAPI-клиент со счётчиком вызовов: проверяем автозапрос и кэш без двойного кредита. */
export function createCountingFapi(result: FapiLookupResult): {
  readonly fapi: FapiClient;
  readonly calls: () => number;
} {
  let calls = 0;
  let credits = 0;

  const fapi: FapiClient = {
    async fetchImage(): Promise<FapiImageResult> {
      return {
        status: 'blocked_external',
        reason: 'fake FAPI без imageList',
        creditsSpent: credits,
        billableOutcomeUnknown: false,
      };
    },
    async lookupAnalogs(): Promise<FapiLookupResult> {
      calls += 1;
      credits += 1;
      return result;
    },
    status(): IntegrationStatus {
      return result.status === 'ready' ? 'ready' : result.status;
    },
    stats(): FapiClientStats {
      return { creditsSpent: credits, cacheHits: 0, cacheEntries: 0 };
    },
  };

  return { fapi, calls: () => calls };
}

export function readyFapiResult(input: {
  readonly article: string;
  readonly analogs: readonly FapiPart[];
  readonly sourceProducts?: readonly FapiPart[];
}): FapiLookupResult {
  const now = Date.now();

  return {
    status: 'ready',
    article: input.article,
    sourceProducts: input.sourceProducts ?? [fapiPart('BOSCH', input.article, 'Исходная деталь', true)],
    analogs: input.analogs,
    fromCache: false,
    creditsSpent: 1,
    fetchedAt: now,
    expiresAt: now + 24 * 60 * 60 * 1000,
    partial: false,
    warnings: [],
  };
}
