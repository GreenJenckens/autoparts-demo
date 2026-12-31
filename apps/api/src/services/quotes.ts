import { randomUUID } from 'node:crypto';

import { compareQuoteOffers, ConflictError, ValidationError } from '@autopartsdemo/core';
import type {
  Database,
  PriceProfile,
  QuoteOffer,
  QuoteSearch,
  RoundingMode,
} from '@autopartsdemo/db';
import {
  QUOTE_STATUSES,
  fapiCache,
  fapiCreditLedger,
  priceProfiles,
  quoteOffers,
  quoteSearches,
  quoteSources,
} from '@autopartsdemo/db';
import { classifyFapiAnalogRating } from '@autopartsdemo/integrations';
import type {
  FapiAnalogRating,
  FapiClient,
  FapiLookupResult,
  Offer,
  SupplierAdapter,
  SupplierRegistry,
  SupplierSearchResult,
} from '@autopartsdemo/integrations';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';

import { isUniqueViolation } from '../lib/db.js';
import { supplierRegistryFor } from '../lib/supplier-runtime.js';
import {
  applySupplierRoutesToOffer,
  loadActiveSupplierRoutes,
  type OfferRoutePresentation,
} from './supplier-routes.js';
import { DEFAULT_PROFILE, listSupplierConnections, resolveProfile } from './catalog-settings.js';
import { calculateRetail } from './price.js';

/** Таймаут опроса одного источника (контракт каталога). */
export const QUOTE_SOURCE_TIMEOUT_MS = 8_000;

/** Ограничение истории поисков. */
export const QUOTE_HISTORY_LIMIT_MAX = 50;
export const QUOTE_HISTORY_LIMIT_DEFAULT = 20;

export type QuoteStatus = (typeof QUOTE_STATUSES)[number];
export type QuoteSourceStatus = 'ready' | 'blocked_external' | 'error';
export type QuoteSort = 'price_asc' | 'price_desc' | 'delivery_asc' | 'delivery_desc' | 'brand_asc';
export type OfferKind = 'original' | 'analog';

export interface QuoteFilters {
  readonly brands?: readonly string[];
  readonly minDeliveryDays?: number;
  readonly maxDeliveryDays?: number;
  readonly inStock?: boolean;
  readonly minPriceKopecks?: number;
  readonly maxPriceKopecks?: number;
  readonly kind?: OfferKind;
  readonly sort?: QuoteSort;
}

export interface QuoteSourceDto {
  readonly supplierId: string;
  readonly title: string;
  readonly status: QuoteSourceStatus;
  readonly errorCode?: string;
  readonly errorMessage?: string;
  readonly offerCount: number;
  readonly durationMs: number;
}

export interface OfferDto {
  readonly id: string;
  readonly supplierId: string;
  readonly supplierTitle: string;
  readonly brand: string;
  readonly article: string;
  readonly name: string;
  readonly quantity: number;
  readonly deliveryDays: number;
  readonly isOriginal: boolean;
  /** Исходный склад поставщика из Offer (null — источник его не сообщил). */
  readonly warehouseId: string | null;
  /** Для аналога: кто подтвердил кросс — каталог FAPI или сам поставщик. */
  readonly crossSource: 'fapi' | 'supplier' | null;
  /** Рейтинг FAPI для совпавшего аналога; null для оригинала/без FAPI. */
  readonly crossRating: FapiAnalogRating | null;
  /**
   * Представление маршрута поставщика (название/цвет/срок). Исходные поля
   * предложения (id/цена/остаток/срок) не меняются; `null` — маршрут не применён.
   */
  readonly presentation: OfferRoutePresentation | null;
  readonly retailPriceKopecks: number;
  readonly purchasePriceKopecks?: number;
  readonly marginKopecks?: number;
  readonly marginPercentBp?: number;
}

/** Итог автозапроса аналогов FAPI в рамках поиска. */
export interface FapiSummaryDto {
  readonly status: 'ready' | 'blocked_external' | 'error';
  readonly analogCount: number;
  readonly matchedCount: number;
}

export interface QuoteProfileDto {
  readonly id: string;
  readonly name: string;
  readonly markupBp: number;
  readonly fixedKopecks: number;
  readonly rounding: RoundingMode;
}

export interface AppliedFiltersDto {
  readonly brands: readonly string[];
  readonly minDeliveryDays?: number;
  readonly maxDeliveryDays?: number;
  readonly inStock?: boolean;
  readonly minPriceKopecks?: number;
  readonly maxPriceKopecks?: number;
  readonly kind?: OfferKind;
  readonly sort?: QuoteSort;
}

export interface QuoteSearchDto {
  readonly id: string;
  readonly article: string;
  readonly brand: string | null;
  readonly exactOnly: boolean;
  readonly status: QuoteStatus;
  readonly requestId: string;
  readonly createdAt: string;
  readonly completedAt: string | null;
  readonly profile: QuoteProfileDto | null;
  readonly sources: readonly QuoteSourceDto[];
  readonly offers: readonly OfferDto[];
  readonly totalOffers: number;
  readonly appliedFilters: AppliedFiltersDto;
  /** Автозапрос аналогов FAPI: статус и счётчики (null — поиск без FAPI). */
  readonly fapi: FapiSummaryDto | null;
}

export interface SearchSummaryDto {
  readonly id: string;
  readonly article: string;
  readonly brand: string | null;
  readonly exactOnly: boolean;
  readonly status: QuoteStatus;
  readonly requestId: string;
  readonly createdAt: string;
  readonly completedAt: string | null;
  readonly profile: QuoteProfileDto | null;
  readonly totalOffers: number;
  readonly sourcesReady: number;
  readonly sourcesBlocked: number;
  readonly sourcesError: number;
}

export type FapiAnalogRatingDto = FapiAnalogRating;

export interface AnalogsItemDto {
  readonly brand: string;
  readonly article: string;
  readonly articleOriginal: string;
  readonly articleNormalized: string;
  readonly name: string;
  readonly isOriginal: boolean;
  /** DBI производителя FAPI (для imageList mfi); null, если неизвестен. */
  readonly manufacturerDbi?: string | null;
  /** Рейтинг кросса FAPI; для исходных записей/старых кэшей — consultation. */
  readonly rating: FapiAnalogRatingDto;
}

export type AnalogsResult =
  | { readonly status: 'ready'; readonly article: string; readonly items: readonly AnalogsItemDto[] }
  | {
      readonly status: 'blocked_external';
      readonly article: string;
      readonly reason: string;
      readonly missing: readonly string[];
    }
  | {
      readonly status: 'error';
      readonly article: string;
      readonly error: { readonly code: string; readonly message: string; readonly retryable: boolean };
    };

export interface QuoteDeps {
  readonly db: Database;
  readonly suppliers: SupplierRegistry;
  /**
   * Per-company FAPI-клиент (ключ из `integration_secrets`, kind=fapi):
   * маршрут резолвит его через `lib/fapi-runtime`; без ключа — blocked_external.
   * В тестах/сервисных вызовах допускается fake-клиент.
   */
  readonly fapi?: FapiClient;
  /** Только для тестов: переопределить таймаут источника (по умолчанию 8 с). */
  readonly sourceTimeoutMs?: number;
}

export interface RunQuoteSearchInput {
  readonly article: string;
  readonly brand?: string;
  readonly exactOnly?: boolean;
  readonly profileId?: string;
  readonly requestId?: string;
}

export interface RunQuoteSearchParams {
  readonly companyId: string;
  readonly userId: string;
  readonly input: RunQuoteSearchInput;
  readonly canSeePurchasePrice: boolean;
}

interface SourceOutcome {
  readonly adapter: SupplierAdapter;
  readonly status: QuoteSourceStatus;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly offers: readonly Offer[];
  readonly durationMs: number;
  readonly fetchedAt: Date | null;
}

class QuoteSourceTimeoutError extends Error {
  constructor(supplierId: string, timeoutMs: number) {
    super(`Источник ${supplierId} не ответил за ${timeoutMs} мс`);
    this.name = 'QuoteSourceTimeoutError';
  }
}

function withTimeout<T>(promise: Promise<T>, supplierId: string, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new QuoteSourceTimeoutError(supplierId, timeoutMs));
    }, timeoutMs);
  });

  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  });
}

function toOutcome(
  adapter: SupplierAdapter,
  result: SupplierSearchResult,
  durationMs: number,
): SourceOutcome {
  if (result.status === 'ready') {
    const fetched = Date.parse(result.fetchedAt);

    return {
      adapter,
      status: 'ready',
      errorCode: null,
      errorMessage: null,
      offers: result.offers,
      durationMs,
      fetchedAt: Number.isFinite(fetched) ? new Date(fetched) : new Date(),
    };
  }

  if (result.status === 'blocked_external') {
    return {
      adapter,
      status: 'blocked_external',
      errorCode: 'not_configured',
      errorMessage: result.reason,
      offers: [],
      durationMs,
      fetchedAt: null,
    };
  }

  return {
    adapter,
    status: 'error',
    errorCode: result.error.code,
    errorMessage: result.error.message,
    offers: [],
    durationMs,
    fetchedAt: null,
  };
}

async function pollAdapter(
  adapter: SupplierAdapter,
  input: { readonly article: string; readonly brand?: string; readonly exactOnly?: boolean },
  timeoutMs: number,
): Promise<SourceOutcome> {
  const startedAt = Date.now();

  try {
    const result = await withTimeout(
      adapter.searchByArticle({
        article: input.article,
        brand: input.brand,
        exactOnly: input.exactOnly,
      }),
      adapter.id,
      timeoutMs,
    );

    return toOutcome(adapter, result, Date.now() - startedAt);
  } catch (error) {
    const durationMs = Date.now() - startedAt;
    const timedOut = error instanceof QuoteSourceTimeoutError;

    return {
      adapter,
      status: 'error',
      errorCode: timedOut ? 'timeout' : 'unknown_outcome',
      errorMessage: timedOut
        ? `Источник не ответил за ${Math.round(timeoutMs / 1000)} секунд; результат не подтверждён.`
        : 'Источник вернул неподтверждённый результат.',
      offers: [],
      durationMs,
      fetchedAt: null,
    };
  }
}

/** Параллельный опрос всех адаптеров реестра; каждый — со своим таймаутом. */
async function pollAllSuppliers(
  suppliers: SupplierRegistry,
  input: { readonly article: string; readonly brand?: string; readonly exactOnly?: boolean },
  timeoutMs: number,
  enabledBySupplier: ReadonlyMap<string, boolean>,
): Promise<readonly SourceOutcome[]> {
  const adapters = suppliers.list();
  const settled = await Promise.allSettled(
    adapters.map((adapter) => {
      const enabled = enabledBySupplier.get(adapter.id) ?? true;

      if (!enabled) {
        // Источник отключён в настройках компании: не опрашиваем внешний API.
        return Promise.resolve<SourceOutcome>({
          adapter,
          status: 'blocked_external',
          errorCode: 'not_configured',
          errorMessage: 'Поставщик отключён в настройках.',
          offers: [],
          durationMs: 0,
          fetchedAt: null,
        });
      }

      return pollAdapter(adapter, input, timeoutMs);
    }),
  );

  return settled.map((entry, index) => {
    const adapter = adapters[index];

    if (adapter === undefined) {
      throw new Error('Реестр поставщиков вернул несогласованный список адаптеров');
    }

    if (entry.status === 'fulfilled') {
      return entry.value;
    }

    return {
      adapter,
      status: 'error',
      errorCode: 'unknown_outcome',
      errorMessage: 'Источник вернул неподтверждённый результат.',
      offers: [],
      durationMs: 0,
      fetchedAt: null,
    };
  });
}

function statusOf(outcomes: readonly SourceOutcome[]): QuoteStatus {
  const ready = outcomes.filter((outcome) => outcome.status === 'ready').length;

  if (ready === outcomes.length) {
    return 'completed';
  }

  return ready > 0 ? 'partial' : 'failed';
}

async function findSearchByRequestId(
  db: Database,
  companyId: string,
  requestId: string,
): Promise<QuoteSearch | undefined> {
  const rows = await db
    .select()
    .from(quoteSearches)
    .where(and(eq(quoteSearches.companyId, companyId), eq(quoteSearches.requestId, requestId)))
    .limit(1);

  return rows[0];
}

async function insertSearch(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly article: string;
    readonly brand: string | undefined;
    readonly exactOnly: boolean;
    readonly requestId: string;
    readonly profileId: string;
  },
): Promise<{ readonly search: QuoteSearch; readonly created: boolean }> {
  try {
    const rows = await db
      .insert(quoteSearches)
      .values({
        companyId: params.companyId,
        userId: params.userId,
        article: params.article,
        brand: params.brand ?? null,
        exactOnly: params.exactOnly,
        status: 'failed',
        requestId: params.requestId,
        profileId: params.profileId,
      })
      .returning();
    const search = rows[0];

    if (search === undefined) {
      throw new ValidationError('Не удалось сохранить поиск');
    }

    return { search, created: true };
  } catch (error) {
    if (isUniqueViolation(error)) {
      const existing = await findSearchByRequestId(db, params.companyId, params.requestId);

      if (existing !== undefined) {
        return { search: existing, created: false };
      }
    }

    throw error;
  }
}

interface FapiCrossInfo {
  readonly rating: FapiAnalogRating;
  readonly manufacturerDbi: string | null;
}

/** Ключ brand+article для сопоставления оффера с аналогом FAPI. */
function fapiCrossKey(brand: string, article: string): string {
  return `${normalizeKeyPart(brand)}|${identityOf(article)}`;
}

/** Карта рейтингов из уже полученного analogList (без новых платных запросов). */
function buildFapiCrossMap(
  items: readonly AnalogsItemDto[],
): Map<string, FapiCrossInfo> {
  const map = new Map<string, FapiCrossInfo>();
  for (const item of items) {
    const rating = item.rating;
    if (rating === undefined) continue;
    const articleKey = identityOf(item.articleNormalized);
    const brandKey = normalizeKeyPart(item.brand);
    const key = brandKey.length > 0 ? `${brandKey}|${articleKey}` : `|${articleKey}`;
    map.set(key, {
      rating,
      manufacturerDbi:
        typeof item['manufacturerDbi'] === 'string' ? item['manufacturerDbi'] : null,
    });
  }

  return map;
}

function crossInfoForOffer(
  offer: { readonly brand: string; readonly article: string; readonly isOriginal: boolean },
  crossMap: ReadonlyMap<string, FapiCrossInfo>,
): FapiCrossInfo | null {
  if (offer.isOriginal) return null;
  const exact = crossMap.get(fapiCrossKey(offer.brand, offer.article));
  if (exact !== undefined) return exact;
  // Fallback только для FAPI-строк с пустым брендом.
  return crossMap.get(`|${identityOf(offer.article)}`) ?? null;
}

function crossRatingFromRaw(raw: Record<string, unknown> | null): FapiAnalogRating | null {
  if (raw === null) return null;
  const value = raw['crossRating'];
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const positive = record['positive'];
  const negative = record['negative'];
  const manufacturerConfirmed = record['manufacturerConfirmed'];
  if (
    typeof positive !== 'number' ||
    !Number.isSafeInteger(positive) ||
    positive < 0 ||
    typeof negative !== 'number' ||
    !Number.isSafeInteger(negative) ||
    negative < 0 ||
    typeof manufacturerConfirmed !== 'boolean'
  ) {
    return null;
  }

  return {
    positive,
    negative,
    manufacturerConfirmed,
    level: classifyFapiAnalogRating(positive, negative, manufacturerConfirmed),
  };
}

async function persistOutcomes(
  db: Database,
  searchId: string,
  outcomes: readonly SourceOutcome[],
  status: QuoteStatus,
  fapi: {
    readonly status: FapiSummaryDto['status'];
    readonly analogCount: number;
    readonly matchedCount: number;
    readonly analogIdentities: ReadonlySet<string>;
    readonly crossMap: ReadonlyMap<string, FapiCrossInfo>;
  },
): Promise<void> {
  const offerRows = outcomes.flatMap((outcome) =>
    outcome.offers.map((offer) => ({
      searchId,
      supplierId: offer.supplierId,
      brand: offer.brand,
      article: offer.article,
      name: offer.name,
      purchasePriceKopecks: offer.purchasePriceKopecks,
      quantity: offer.quantity,
      deliveryDays: offer.deliveryDays,
      isOriginal: offer.isOriginal,
      warehouseId:
        typeof offer.warehouseId === 'string' && offer.warehouseId.trim().length > 0
          ? offer.warehouseId.trim()
          : null,
      crossSource: offer.isOriginal
        ? null
        : fapi.analogIdentities.has(identityOf(offer.article))
          ? 'fapi'
          : 'supplier',
      raw: (() => {
        const cross = crossInfoForOffer(offer, fapi.crossMap);
        return cross === null
          ? null
          : {
              crossRating: cross.rating,
              manufacturerDbi: cross.manufacturerDbi,
            };
      })(),
    })),
  );

  await db.transaction(async (tx) => {
    for (const outcome of outcomes) {
      await tx.insert(quoteSources).values({
        searchId,
        supplierId: outcome.adapter.id,
        status: outcome.status,
        errorCode: outcome.errorCode,
        errorMessage: outcome.errorMessage,
        offerCount: outcome.offers.length,
        durationMs: outcome.durationMs,
        fetchedAt: outcome.fetchedAt,
      });
    }

    // Пакетная вставка офферов: параметров PostgreSQL хватает, но режем на части.
    const CHUNK = 500;

    for (let index = 0; index < offerRows.length; index += CHUNK) {
      const chunk = offerRows.slice(index, index + CHUNK);

      if (chunk.length > 0) {
        await tx.insert(quoteOffers).values(chunk);
      }
    }

    await tx
      .update(quoteSearches)
      .set({
        status,
        completedAt: new Date(),
        fapiStatus: fapi.status,
        fapiAnalogCount: fapi.analogCount,
        fapiMatchedCount: fapi.matchedCount,
      })
      .where(eq(quoteSearches.id, searchId));
  });
}

function toProfileDto(row: PriceProfile): QuoteProfileDto {
  return {
    id: row.id,
    name: row.name,
    markupBp: row.markupBp,
    fixedKopecks: row.fixedKopecks,
    rounding: row.rounding as RoundingMode,
  };
}

function toSourceDto(outcome: SourceOutcome): QuoteSourceDto {
  return {
    supplierId: outcome.adapter.id,
    title: outcome.adapter.title,
    status: outcome.status,
    ...(outcome.errorCode === null ? {} : { errorCode: outcome.errorCode }),
    ...(outcome.errorMessage === null ? {} : { errorMessage: outcome.errorMessage }),
    offerCount: outcome.offers.length,
    durationMs: outcome.durationMs,
  };
}

function masks(offer: QuoteOffer, profile: PriceProfile | null, canSeePurchasePrice: boolean): OfferDto {
  const markupBp = profile?.markupBp ?? DEFAULT_PROFILE.markupBp;
  const fixedKopecks = profile?.fixedKopecks ?? DEFAULT_PROFILE.fixedKopecks;
  const rounding = (profile?.rounding ?? DEFAULT_PROFILE.rounding) as RoundingMode;
  const calculation = calculateRetail({
    purchasePriceKopecks: offer.purchasePriceKopecks,
    markupBp,
    fixedKopecks,
    rounding,
  });

  const base = {
    id: offer.id,
    supplierId: offer.supplierId,
    supplierTitle: offer.supplierId,
    brand: offer.brand,
    article: offer.article,
    name: offer.name,
    quantity: offer.quantity,
    deliveryDays: offer.deliveryDays,
    isOriginal: offer.isOriginal,
    warehouseId: offer.warehouseId ?? null,
    crossSource: null,
    crossRating: crossRatingFromRaw(offer.raw),
    presentation: null,
    retailPriceKopecks: calculation.retailPriceKopecks,
  };

  if (!canSeePurchasePrice) {
    return base;
  }

  return {
    ...base,
    purchasePriceKopecks: offer.purchasePriceKopecks,
    marginKopecks: calculation.marginKopecks,
    marginPercentBp: calculation.marginPercentBp,
  };
}

function applyFilters(
  offers: readonly OfferDto[],
  filters: QuoteFilters,
): { readonly filtered: readonly OfferDto[]; readonly applied: AppliedFiltersDto } {
  const brands = (filters.brands ?? [])
    .map((brand) => brand.trim().toLowerCase())
    .filter((brand) => brand.length > 0);

  const matches = offers.filter((offer) => {
    if (brands.length > 0 && !brands.includes(offer.brand.trim().toLowerCase())) {
      return false;
    }

    if (filters.minDeliveryDays !== undefined && offer.deliveryDays < filters.minDeliveryDays) {
      return false;
    }

    if (filters.maxDeliveryDays !== undefined && offer.deliveryDays > filters.maxDeliveryDays) {
      return false;
    }

    if (filters.inStock === true && offer.quantity <= 0) {
      return false;
    }

    if (filters.minPriceKopecks !== undefined && offer.retailPriceKopecks < filters.minPriceKopecks) {
      return false;
    }

    if (filters.maxPriceKopecks !== undefined && offer.retailPriceKopecks > filters.maxPriceKopecks) {
      return false;
    }

    if (filters.kind !== undefined && (filters.kind === 'original') !== offer.isOriginal) {
      return false;
    }

    return true;
  });

  const sort = filters.sort ?? 'delivery_asc';
  const result = matches.sort((a, b) => compareQuoteOffers(a, b, sort));

  return {
    filtered: result,
    applied: {
      brands: filters.brands ?? [],
      ...(filters.minDeliveryDays === undefined ? {} : { minDeliveryDays: filters.minDeliveryDays }),
      ...(filters.maxDeliveryDays === undefined ? {} : { maxDeliveryDays: filters.maxDeliveryDays }),
      ...(filters.inStock === undefined ? {} : { inStock: filters.inStock }),
      ...(filters.minPriceKopecks === undefined ? {} : { minPriceKopecks: filters.minPriceKopecks }),
      ...(filters.maxPriceKopecks === undefined ? {} : { maxPriceKopecks: filters.maxPriceKopecks }),
      ...(filters.kind === undefined ? {} : { kind: filters.kind }),
      ...(filters.sort === undefined ? {} : { sort: filters.sort }),
    },
  };
}

/** Состав поиска для проверки идемпотентности requestId. */
function sameComposition(
  search: QuoteSearch,
  input: { readonly article: string; readonly brand: string | null; readonly exactOnly: boolean; readonly profileId: string },
): boolean {
  const normalize = (value: string | null): string | null =>
    value === null ? null : value.trim().toLowerCase();

  return (
    normalize(search.article) === normalize(input.article) &&
    normalize(search.brand) === normalize(input.brand) &&
    search.exactOnly === input.exactOnly &&
    search.profileId === input.profileId
  );
}

/** Запускает поиск: параллельный опрос, снимок в БД, идемпотентность по requestId. */
export async function runQuoteSearch(
  deps: QuoteDeps,
  params: RunQuoteSearchParams,
): Promise<QuoteSearchDto> {
  const article = params.input.article.trim();
  const brand = params.input.brand?.trim();
  const brandValue = brand === undefined || brand.length === 0 ? null : brand;
  // Кроссы и аналоги поставщиков нужны всегда: иначе третий блок «Аналоги»
  // остаётся пустым. «Только точный артикул» — явный opt-in.
  const exactOnly = params.input.exactOnly ?? false;
  const requestId = params.input.requestId ?? randomUUID();

  const profile = await resolveProfile(deps.db, params.companyId, params.input.profileId);

  if (profile === null) {
    throw new ValidationError('Ценовой профиль не найден');
  }

  const inserted = await insertSearch(deps.db, {
    companyId: params.companyId,
    userId: params.userId,
    article,
    brand: brandValue ?? undefined,
    exactOnly,
    requestId,
    profileId: profile.id,
  });

  if (!inserted.created) {
    // Повтор с тем же requestId допустим только для того же состава поиска.
    if (
      !sameComposition(inserted.search, {
        article,
        brand: brandValue,
        exactOnly,
        profileId: profile.id,
      })
    ) {
      throw new ConflictError(
        'requestId уже использован для другого поиска (article/brand/exactOnly/profileId не совпали)',
      );
    }

    return requireQuote(
      await getQuote(deps, {
        companyId: params.companyId,
        searchId: inserted.search.id,
        filters: {},
        canSeePurchasePrice: params.canSeePurchasePrice,
      }),
    );
  }

  const connections = await listSupplierConnections(deps.db, params.companyId);
  const enabledBySupplier = new Map(
    [...connections.entries()].map(([supplierId, connection]) => [supplierId, connection.enabled]),
  );

  // Per-company реестр: секреты из зашифрованного хранилища (10A2), fallback на
  // env/live-реестр — без рестарта после сохранения/удаления секрета.
  const registry = await supplierRegistryFor(deps, params.companyId);

  const [outcomes, fapiOutcome] = await Promise.all([
    pollAllSuppliers(
      registry,
      {
        article,
        brand: brandValue ?? undefined,
        exactOnly,
      },
      deps.sourceTimeoutMs ?? QUOTE_SOURCE_TIMEOUT_MS,
      enabledBySupplier,
    ),
    // FAPI — основной источник достоверных кроссов: запрашиваем всегда, даже
    // если поставщики ответили. Повтор того же артикула берётся из кэша.
    loadFapiForSearch(deps, {
      companyId: params.companyId,
      requestId,
      article,
      brand: brandValue,
    }).catch(() => ({ status: 'error' as const, items: [] })),
  ]);
  const status = statusOf(outcomes);

  const analogIdentities = new Set(
    fapiOutcome.items.map((item) => identityOf(item.articleNormalized)),
  );
  const crossMap = buildFapiCrossMap(fapiOutcome.items);

  const matchedCount = outcomes.reduce(
    (total, outcome) =>
      total +
      outcome.offers.filter(
        (offer) => !offer.isOriginal && analogIdentities.has(identityOf(offer.article)),
      ).length,
    0,
  );

  await persistOutcomes(deps.db, inserted.search.id, outcomes, status, {
    status: fapiOutcome.status,
    analogCount: fapiOutcome.items.length,
    matchedCount,
    analogIdentities,
    crossMap,
  });

  return requireQuote(
    await getQuote(deps, {
      companyId: params.companyId,
      searchId: inserted.search.id,
      filters: {},
      canSeePurchasePrice: params.canSeePurchasePrice,
    }),
  );
}

function requireQuote(quote: QuoteSearchDto | null): QuoteSearchDto {
  if (quote === null) {
    throw new ValidationError('Поиск сохранён, но не может быть прочитан');
  }

  return quote;
}

/** Читает сохранённый поиск, считает retail при чтении и применяет фильтры. */
export async function getQuote(
  deps: QuoteDeps,
  params: {
    readonly companyId: string;
    readonly searchId: string;
    readonly filters: QuoteFilters;
    readonly canSeePurchasePrice: boolean;
  },
): Promise<QuoteSearchDto | null> {
  const searchRows = await deps.db
    .select()
    .from(quoteSearches)
    .where(and(eq(quoteSearches.companyId, params.companyId), eq(quoteSearches.id, params.searchId)))
    .limit(1);
  const search = searchRows[0];

  if (search === undefined) {
    return null;
  }

  const sourceRows = await deps.db.select().from(quoteSources).where(eq(quoteSources.searchId, search.id));
  const offerRows = await deps.db.select().from(quoteOffers).where(eq(quoteOffers.searchId, search.id));

  let profile: PriceProfile | null = null;

  if (search.profileId !== null) {
    const profileRows = await deps.db
      .select()
      .from(priceProfiles)
      .where(and(eq(priceProfiles.id, search.profileId), eq(priceProfiles.companyId, params.companyId)))
      .limit(1);
    profile = profileRows[0] ?? null;
  }

  // Заголовки/порядок источников — из актуального per-company реестра.
  const registry = await supplierRegistryFor(deps, params.companyId);
  const titles = new Map<string, string>(
    registry.list().map((adapter) => [adapter.id as string, adapter.title] as const),
  );
  const order = new Map<string, number>(
    registry.list().map((adapter, index) => [adapter.id as string, index] as const),
  );

  const sources: QuoteSourceDto[] = sourceRows
    .map((row) => ({
      supplierId: row.supplierId,
      title: titles.get(row.supplierId) ?? row.supplierId,
      status: row.status as QuoteSourceStatus,
      ...(row.errorCode === null ? {} : { errorCode: row.errorCode }),
      ...(row.errorMessage === null ? {} : { errorMessage: row.errorMessage }),
      offerCount: row.offerCount,
      durationMs: row.durationMs,
    }))
    .sort(
      (left, right) =>
        (order.get(left.supplierId) ?? Number.MAX_SAFE_INTEGER) -
        (order.get(right.supplierId) ?? Number.MAX_SAFE_INTEGER),
    );

  // Маршруты поставщика применяются при чтении выдачи, а не к снимку:
  // правило выбирается по приоритету, исходные поля предложения не меняются.
  const routeSupplierIds = [...new Set(offerRows.map((row) => row.supplierId))];
  const routeRules =
    routeSupplierIds.length === 0
      ? []
      : await loadActiveSupplierRoutes(deps.db, params.companyId, routeSupplierIds);

  const allOffers: OfferDto[] = offerRows.map((row) => {
    const dto = masks(row, profile, params.canSeePurchasePrice);
    const presentation = applySupplierRoutesToOffer(
      {
        supplierId: row.supplierId,
        brand: row.brand,
        article: row.article,
        name: row.name,
        purchasePriceKopecks: row.purchasePriceKopecks,
        deliveryDays: row.deliveryDays,
        warehouseId: row.warehouseId,
      },
      routeRules,
    );

    return {
      ...dto,
      supplierTitle: titles.get(row.supplierId) ?? row.supplierId,
      crossSource:
        row.crossSource === 'fapi' || row.crossSource === 'supplier' ? row.crossSource : null,
      presentation,
    };
  });

  const { filtered, applied } = applyFilters(allOffers, params.filters);

  const fapi: FapiSummaryDto | null =
    search.fapiStatus === 'ready' ||
    search.fapiStatus === 'blocked_external' ||
    search.fapiStatus === 'error'
      ? {
          status: search.fapiStatus,
          analogCount: search.fapiAnalogCount,
          matchedCount: search.fapiMatchedCount,
        }
      : null;

  return {
    id: search.id,
    article: search.article,
    brand: search.brand,
    exactOnly: search.exactOnly,
    status: search.status as QuoteStatus,
    requestId: search.requestId,
    createdAt: search.createdAt.toISOString(),
    completedAt: search.completedAt?.toISOString() ?? null,
    profile: profile === null ? null : toProfileDto(profile),
    sources,
    offers: filtered,
    totalOffers: allOffers.length,
    appliedFilters: applied,
    fapi,
  };
}

/** История поисков компании (новые сверху). */
export async function listQuotes(
  db: Database,
  companyId: string,
  limit: number,
): Promise<readonly SearchSummaryDto[]> {
  const searchRows = await db
    .select()
    .from(quoteSearches)
    .where(eq(quoteSearches.companyId, companyId))
    .orderBy(desc(quoteSearches.createdAt))
    .limit(limit);

  if (searchRows.length === 0) {
    return [];
  }

  const ids = searchRows.map((row) => row.id);
  const sourceRows = await db
    .select({
      searchId: quoteSources.searchId,
      status: quoteSources.status,
    })
    .from(quoteSources)
    .where(inArray(quoteSources.searchId, ids));

  const offerCountRows = await db
    .select({ searchId: quoteOffers.searchId, total: sql<number>`count(*)::int` })
    .from(quoteOffers)
    .where(inArray(quoteOffers.searchId, ids))
    .groupBy(quoteOffers.searchId);

  const offerCounts = new Map(offerCountRows.map((row) => [row.searchId, row.total]));

  const profileIds = [...new Set(searchRows.map((row) => row.profileId).filter((id): id is string => id !== null))];
  const profileRows =
    profileIds.length === 0
      ? []
      : await db.select().from(priceProfiles).where(inArray(priceProfiles.id, profileIds));
  const profiles = new Map(profileRows.map((row) => [row.id, row]));

  return searchRows.map((search) => {
    const sources = sourceRows.filter((source) => source.searchId === search.id);
    const profile = search.profileId === null ? null : profiles.get(search.profileId) ?? null;

    return {
      id: search.id,
      article: search.article,
      brand: search.brand,
      exactOnly: search.exactOnly,
      status: search.status as QuoteStatus,
      requestId: search.requestId,
      createdAt: search.createdAt.toISOString(),
      completedAt: search.completedAt?.toISOString() ?? null,
      profile: profile === null ? null : toProfileDto(profile),
      totalOffers: offerCounts.get(search.id) ?? 0,
      sourcesReady: sources.filter((source) => source.status === 'ready').length,
      sourcesBlocked: sources.filter((source) => source.status === 'blocked_external').length,
      sourcesError: sources.filter((source) => source.status === 'error').length,
    };
  });
}

/** Нормализованный ключ артикула для кэша/учёта FAPI: normalize(brand)|normalize(article). */
export function normalizeArticleKey(brand: string | null | undefined, article: string): string {
  return `${normalizeKeyPart(brand)}|${normalizeKeyPart(article)}`;
}

function normalizeKeyPart(value: string | null | undefined): string {
  return (value ?? '').trim().toUpperCase().replace(/[^0-9A-ZА-ЯЁ]/gu, '');
}

function cachePayload(result: FapiLookupResult): Record<string, unknown> {
  if (result.status !== 'ready') {
    return {};
  }

  return {
    sourceProducts: result.sourceProducts.map((part) => ({ ...part })),
    analogs: result.analogs.map((part) => ({ ...part })),
  };
}

/** Идентичность артикула для сверки кроссов (регистр/разделители не значимы). */
function identityOf(value: string): string {
  return value.normalize('NFC').toUpperCase().replace(/[^\p{L}\p{N}]/gu, '');
}

const DEFAULT_ANALOG_RATING: FapiAnalogRating = {
  positive: 0,
  negative: 0,
  manufacturerConfirmed: false,
  level: 'consultation',
};

function ratingFor(part: { readonly rating?: FapiAnalogRating }): FapiAnalogRating {
  const rating = part.rating;
  if (rating === undefined) return DEFAULT_ANALOG_RATING;

  return {
    positive: rating.positive,
    negative: rating.negative,
    manufacturerConfirmed: rating.manufacturerConfirmed,
    level: classifyFapiAnalogRating(
      rating.positive,
      rating.negative,
      rating.manufacturerConfirmed,
    ),
  };
}

function cachedRating(value: unknown): FapiAnalogRating {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return DEFAULT_ANALOG_RATING;
  }
  const record = value as Record<string, unknown>;
  const positive = record['positive'];
  const negative = record['negative'];
  const manufacturerConfirmed = record['manufacturerConfirmed'];
  if (
    typeof positive !== 'number' ||
    !Number.isSafeInteger(positive) ||
    positive < 0 ||
    typeof negative !== 'number' ||
    !Number.isSafeInteger(negative) ||
    negative < 0 ||
    typeof manufacturerConfirmed !== 'boolean'
  ) {
    return DEFAULT_ANALOG_RATING;
  }

  return {
    positive,
    negative,
    manufacturerConfirmed,
    level: classifyFapiAnalogRating(positive, negative, manufacturerConfirmed),
  };
}

function fapiItemsFromPayload(
  payload: Record<string, unknown>,
  field: 'analogs' | 'sourceProducts' = 'analogs',
): AnalogsItemDto[] {
  const raw = payload[field];

  if (!Array.isArray(raw)) {
    return [];
  }

  const items: AnalogsItemDto[] = [];

  for (const value of raw) {
    if (typeof value !== 'object' || value === null) continue;
    const part = value as Record<string, unknown>;
    const brand = typeof part.brand === 'string' ? part.brand : null;
    const articleOriginal = typeof part.articleOriginal === 'string' ? part.articleOriginal : null;
    const articleNormalized = typeof part.articleNormalized === 'string' ? part.articleNormalized : null;

    if (brand === null || articleOriginal === null || articleNormalized === null) continue;

    items.push({
      brand,
      article: articleOriginal,
      articleOriginal,
      articleNormalized,
      name: typeof part.name === 'string' ? part.name : '',
      isOriginal: part.isOriginal === true,
      manufacturerDbi:
        typeof part.manufacturerDbi === 'string' && part.manufacturerDbi.length > 0
          ? part.manufacturerDbi
          : null,
      rating: cachedRating(part.rating),
    });
  }

  return items;
}

/** Кэш FAPI по (компания, артикул+бренд): повторный поиск не тратит кредит. */
interface CachedFapiItems {
  readonly items: readonly AnalogsItemDto[];
  readonly sourceItems: readonly AnalogsItemDto[];
}

async function cachedFapiItems(
  db: Database,
  companyId: string,
  articleKey: string,
): Promise<CachedFapiItems | null> {
  const rows = await db
    .select()
    .from(fapiCache)
    .where(and(eq(fapiCache.companyId, companyId), eq(fapiCache.articleKey, articleKey)))
    .limit(1);
  const row = rows[0];

  if (row === undefined) return null;
  if (row.expiresAt.getTime() <= Date.now()) return null;

  return {
    items: fapiItemsFromPayload(row.payload),
    sourceItems: fapiItemsFromPayload(row.payload, 'sourceProducts'),
  };
}

export interface FapiSearchOutcome {
  readonly status: FapiSummaryDto['status'];
  readonly items: readonly AnalogsItemDto[];
  /** Исходные детали FAPI (для агентного ИИ-подбора); в старых кэшах может быть []. */
  readonly sourceItems?: readonly AnalogsItemDto[];
  readonly fromCache?: boolean;
  /** Сколько кредитов списал именно этот вызов (0 при кэше/ошибке). */
  readonly creditsDelta?: number;
  readonly partial?: boolean;
  readonly warnings?: readonly string[];
  readonly article?: string;
  readonly reason?: string;
  readonly missing?: readonly string[];
  readonly error?: { readonly code: string; readonly message: string; readonly retryable: boolean };
  readonly billableOutcomeUnknown?: boolean;
}

/**
 * Автозапрос аналогов FAPI в рамках поиска: сначала приватный кэш БД (бесплатно),
 * иначе — платный запрос с записью кэша и ledger. Ошибки не ломают поиск:
 * поставщики уже опрошены, FAPI получает честный статус.
 */
export async function loadFapiForSearch(
  deps: Pick<QuoteDeps, 'db' | 'fapi'>,
  params: {
    readonly companyId: string;
    readonly requestId: string;
    readonly article: string;
    readonly brand: string | null;
    /**
     * false — только подтверждённые кроссы (inferred=0), отдельный ключ кэша.
     * По умолчанию true — прежнее поведение CRM-поиска.
     */
    readonly inferred?: boolean;
  },
): Promise<FapiSearchOutcome> {
  // Ответ FAPI не зависит от бренда: он отдаёт весь граф аналогов по артикулу.
  // Кэш и ledger ключуются артикулом, иначе поиск «MANN» и «MANN-FILTER»
  // оплачивал бы один и тот же ответ дважды.
  const inferred = params.inferred !== false;
  const baseArticleKey = normalizeArticleKey(null, params.article);
  const articleKey = inferred ? baseArticleKey : `${baseArticleKey}#INFERRED0`;
  const cached = await cachedFapiItems(deps.db, params.companyId, articleKey);

  if (cached !== null) {
    return {
      status: 'ready',
      items: cached.items,
      sourceItems: cached.sourceItems,
      fromCache: true,
      creditsDelta: 0,
      article: params.article,
    };
  }

  const fapi = deps.fapi;

  if (fapi === undefined) {
    return { status: 'blocked_external', items: [], article: params.article, reason: 'FAPI не настроен' };
  }

  const creditsBefore = fapi.stats().creditsSpent;
  let result: FapiLookupResult;

  try {
    result = await fapi.lookupAnalogs({
      article: params.article,
      ...(inferred ? {} : { inferred: false }),
    });
  } catch {
    return {
      status: 'error',
      items: [],
      article: params.article,
      error: { code: 'upstream_error', message: 'FAPI временно недоступен', retryable: true },
      billableOutcomeUnknown: true,
    };
  }

  const creditsDelta = Math.max(0, fapi.stats().creditsSpent - creditsBefore);

  await persistFapiUsage(deps.db, {
    companyId: params.companyId,
    requestId: params.requestId,
    article: params.article,
    brand: null,
    result,
    creditsDelta,
    inferred,
  });

  if (result.status === 'blocked_external') {
    return {
      status: 'blocked_external',
      items: [],
      article: result.article,
      reason: result.reason,
      missing: result.missing,
    };
  }

  if (result.status === 'error') {
    return {
      status: 'error',
      items: [],
      article: result.article,
      error: {
        code: result.error.code,
        message: result.error.message,
        retryable: result.error.retryable,
      },
      billableOutcomeUnknown: result.billableOutcomeUnknown,
    };
  }

  const toItem = (part: (typeof result.analogs)[number]): AnalogsItemDto => ({
    brand: part.brand,
    article: part.articleOriginal,
    articleOriginal: part.articleOriginal,
    articleNormalized: part.articleNormalized,
    name: part.name,
    isOriginal: part.isOriginal,
    manufacturerDbi: part.manufacturerDbi ?? null,
    rating: ratingFor(part),
  });

  return {
    status: 'ready',
    items: result.analogs.map(toItem),
    sourceItems: result.sourceProducts.map(toItem),
    fromCache: result.fromCache,
    creditsDelta,
    partial: result.partial,
    warnings: result.warnings,
    article: result.article,
  };
}

/** Аналоги FAPI: без ключа — честный blocked_external, без выдуманных цен. */
export async function getAnalogs(
  deps: QuoteDeps,
  params: { readonly companyId: string; readonly searchId: string },
): Promise<AnalogsResult | null> {
  const searchRows = await deps.db
    .select()
    .from(quoteSearches)
    .where(and(eq(quoteSearches.companyId, params.companyId), eq(quoteSearches.id, params.searchId)))
    .limit(1);
  const search = searchRows[0];

  if (search === undefined) {
    return null;
  }

  // Кэш приватный и уже оплачен поиском: повторный просмотр аналогов бесплатен.
  const cachedItems = await cachedFapiItems(
    deps.db,
    params.companyId,
    normalizeArticleKey(null, search.article),
  );

  if (cachedItems !== null) {
    return { status: 'ready', article: search.article, items: cachedItems.items };
  }

  const fapi = deps.fapi;

  if (fapi === undefined) {
    return {
      status: 'error',
      article: search.article,
      error: { code: 'not_configured', message: 'Клиент FAPI не сконфигурирован', retryable: false },
    };
  }

  const creditsBefore = fapi.stats().creditsSpent;
  const result = await fapi.lookupAnalogs({ article: search.article });
  const creditsAfter = fapi.stats().creditsSpent;
  const creditsDelta = Math.max(0, creditsAfter - creditsBefore);

  await persistFapiUsage(deps.db, {
    companyId: params.companyId,
    requestId: search.requestId,
    article: search.article,
    brand: null,
    result,
    creditsDelta,
  });

  if (result.status === 'blocked_external') {
    return {
      status: 'blocked_external',
      article: result.article,
      reason: result.reason,
      missing: result.missing,
    };
  }

  if (result.status === 'error') {
    return {
      status: 'error',
      article: result.article,
      error: {
        code: result.error.code,
        message: result.error.message,
        retryable: result.error.retryable,
      },
    };
  }

  return {
    status: 'ready',
    article: result.article,
    items: result.analogs.map((part) => ({
      brand: part.brand,
      article: part.articleOriginal,
      articleOriginal: part.articleOriginal,
      articleNormalized: part.articleNormalized,
      name: part.name,
      isOriginal: part.isOriginal,
      manufacturerDbi: part.manufacturerDbi ?? null,
      rating: ratingFor(part),
    })),
  };
}

export async function persistFapiUsage(
  db: Database,
  input: {
    readonly companyId: string;
    readonly requestId: string;
    readonly article: string;
    readonly brand: string | null;
    readonly result: FapiLookupResult;
    readonly creditsDelta: number;
    /** false — ответ без слабых кроссов (inferred=0), отдельный ключ кэша. */
    readonly inferred?: boolean;
  },
): Promise<void> {
  const articleKey =
    input.inferred === false
      ? `${normalizeArticleKey(null, input.article)}#INFERRED0`
      : normalizeArticleKey(input.brand, input.article);

  if (input.result.status === 'ready') {
    const fetchedAt = new Date(input.result.fetchedAt);
    const expiresAt = new Date(input.result.expiresAt);
    const payload = cachePayload(input.result);

    await db
      .insert(fapiCache)
      .values({
        companyId: input.companyId,
        articleKey,
        brand: input.brand,
        payload,
        creditsSpent: input.creditsDelta,
        fetchedAt,
        expiresAt,
      })
      .onConflictDoUpdate({
        target: [fapiCache.companyId, fapiCache.articleKey],
        set: {
          brand: input.brand,
          payload,
          creditsSpent: input.creditsDelta,
          fetchedAt,
          expiresAt,
        },
      });
  }

  if (input.creditsDelta > 0) {
    await db
      .insert(fapiCreditLedger)
      .values({
        companyId: input.companyId,
        requestId: input.requestId,
        articleKey,
        credits: input.creditsDelta,
        balanceAfter: null,
      })
      // Повтор того же оплачиваемого запроса не создаёт вторую запись в ledger.
      .onConflictDoNothing({
        target: [fapiCreditLedger.companyId, fapiCreditLedger.requestId],
      });
  }
}
