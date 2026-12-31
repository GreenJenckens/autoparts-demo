/**
 * Синтетические реестры поставщиков для тестов и демо.
 *
 * ВАЖНО: только для тестов/демо, НЕ для production. Ни один адаптер здесь не
 * выполняет сетевых вызовов и не читает секретов: ответы детерминированы.
 * Production-код собирает реестр через `createSupplierRegistry` /
 * `createSupplierRegistryFromEnv`.
 *
 * Назначение: backend-тесты проценки (task C3) инжектируют готовый реестр
 * в `AppDeps.suppliers`, не изобретая собственные fake-адаптеры.
 */

import type {
  IntegrationStatus,
  Offer,
  SupplierAdapter,
  SupplierId,
  SupplierSearchResult,
} from '../types';
import { SUPPLIER_IDS } from '../types';
import type { SupplierRegistry } from '../suppliers/registry';
import {
  SUPPLIERS,
  createSupplierRegistryFromAdapters,
} from '../suppliers/registry';

/** Фиксированная метка ответа: фикстуры детерминированы. */
export const FIXTURE_FETCHED_AT = '2026-11-06T00:00:00.000Z';

export const FIXTURE_BLOCKED_REASON =
  'Синтетический источник недоступен (fixture): внешнего доступа нет.';

export const FIXTURE_ERROR_MESSAGE = 'Синтетическая ошибка источника (fixture).';

/**
 * Статусы `createMixedRegistry()`: 6 ready, 3 blocked_external (tiss, partkom,
 * partkom_alt), 1 error (megaros).
 * Порядок и назначение фиксированы, чтобы тесты backend опирались на них.
 */
export const MIXED_REGISTRY_STATUSES: Readonly<Record<SupplierId, IntegrationStatus>> = {
  rossko: 'ready',
  voskhod: 'ready',
  unicon: 'ready',
  forum: 'ready',
  atrust: 'ready',
  tiss: 'blocked_external',
  megaros: 'error',
  armtek: 'ready',
  partkom: 'blocked_external',
  partkom_alt: 'blocked_external',
};

/**
 * Синтетические офферы `createMixedRegistry()`: по одному на ready-источник,
 * разные бренды/цены/сроки/наличие/оригинальность — пригодны для проверки
 * фильтров и сортировки backend.
 */
export const MIXED_REGISTRY_OFFERS: Readonly<Record<SupplierId, readonly Offer[]>> = {
  rossko: [
    {
      brand: 'MANN',
      article: 'OC47',
      name: 'Фильтр масляный',
      purchasePriceKopecks: 10_000,
      quantity: 5,
      deliveryDays: 1,
      supplierId: 'rossko',
      isOriginal: true,
    },
  ],
  voskhod: [
    {
      brand: 'MANN',
      article: 'OC47',
      name: 'Фильтр масляный (кросс)',
      purchasePriceKopecks: 12_000,
      quantity: 0,
      deliveryDays: 2,
      supplierId: 'voskhod',
      isOriginal: true,
    },
  ],
  unicon: [
    {
      brand: 'BOSCH',
      article: 'W712',
      name: 'Фильтр масляный BOSCH',
      purchasePriceKopecks: 9_000,
      quantity: 3,
      deliveryDays: 3,
      supplierId: 'unicon',
      isOriginal: false,
    },
  ],
  forum: [
    {
      brand: 'BOSCH',
      article: 'W712',
      name: 'Фильтр масляный BOSCH (аналог)',
      purchasePriceKopecks: 11_000,
      quantity: 1,
      deliveryDays: 1,
      supplierId: 'forum',
      isOriginal: false,
    },
  ],
  atrust: [
    {
      brand: 'TOYOTA',
      article: '21214100505811',
      name: 'Колодки тормозные',
      purchasePriceKopecks: 150_000,
      quantity: 2,
      deliveryDays: 4,
      supplierId: 'atrust',
      isOriginal: true,
    },
  ],
  tiss: [],
  megaros: [],
  partkom: [],
  partkom_alt: [],
  armtek: [
    {
      brand: 'MANN',
      article: 'OC47',
      name: 'Фильтр масляный (АРМТЕК)',
      purchasePriceKopecks: 9_500,
      quantity: 4,
      deliveryDays: 2,
      supplierId: 'armtek',
      isOriginal: true,
    },
  ],
};

function allStatuses(status: IntegrationStatus): Record<SupplierId, IntegrationStatus> {
  const result = {} as Record<SupplierId, IntegrationStatus>;
  for (const id of SUPPLIER_IDS) result[id] = status;
  return result;
}

function fixtureAdapter(
  id: SupplierId,
  status: IntegrationStatus,
  offers: readonly Offer[],
): SupplierAdapter {
  // Название и возможности берём у реального адаптера, чтобы fixture не
  // расходилась с реестром; сетевой транспорт при этом не создаётся.
  const base = SUPPLIERS[id];
  return {
    id,
    title: base.title,
    capabilities: base.capabilities,
    status(): IntegrationStatus {
      return status;
    },
    async searchByArticle(): Promise<SupplierSearchResult> {
      if (status === 'blocked_external') {
        return {
          status: 'blocked_external',
          supplierId: id,
          reason: FIXTURE_BLOCKED_REASON,
          missing: ['FIXTURE_CREDENTIALS'],
        };
      }
      if (status === 'error') {
        return {
          status: 'error',
          supplierId: id,
          error: {
            code: 'upstream_error',
            message: FIXTURE_ERROR_MESSAGE,
            retryable: true,
            supplierId: id,
          },
        };
      }
      // Копии защищают фикстуру от мутации в тестах.
      return {
        status: 'ready',
        supplierId: id,
        offers: offers.map((offer) => ({ ...offer })),
        fetchedAt: FIXTURE_FETCHED_AT,
        partial: false,
        warnings: [],
      };
    },
  };
}

function buildRegistry(
  statuses: Readonly<Record<SupplierId, IntegrationStatus>>,
  offersBySupplier: Readonly<Partial<Record<SupplierId, readonly Offer[]>>>,
): SupplierRegistry {
  const adapters = {} as Record<SupplierId, SupplierAdapter>;
  for (const id of SUPPLIER_IDS) {
    const offers = offersBySupplier[id] ?? [];
    for (const offer of offers) {
      if (offer.supplierId !== id) {
        throw new Error(
          `Fixture offer для «${id}» помечен supplierId «${offer.supplierId}»; используйте ${id}.`,
        );
      }
    }
    adapters[id] = fixtureAdapter(id, statuses[id], offers);
  }
  return createSupplierRegistryFromAdapters(adapters);
}

/**
 * Реестр, где все десять источников `ready` и отдают заданные офферы.
 * Источники без офферов тоже `ready` и возвращают пустой массив — это
 * подтверждённый ответ, а не фиктивный успех недоступного источника.
 */
export function createReadyRegistry(
  offersBySupplier: Partial<Record<SupplierId, readonly Offer[]>> = {},
): SupplierRegistry {
  return buildRegistry(allStatuses('ready'), offersBySupplier);
}

/** Реестр, где все десять источников `blocked_external` (без внешнего доступа). */
export function createBlockedRegistry(): SupplierRegistry {
  return buildRegistry(allStatuses('blocked_external'), {});
}

/**
 * Реестр со смешанными статусами: 6 `ready` (с офферами из
 * `MIXED_REGISTRY_OFFERS`), 3 `blocked_external` (tiss, partkom, partkom_alt),
 * 1 `error` (megaros).
 */
export function createMixedRegistry(): SupplierRegistry {
  return buildRegistry(MIXED_REGISTRY_STATUSES, MIXED_REGISTRY_OFFERS);
}
