/**
 * TISS: проценка по ключу API и выбранному договорному контексту.
 * Контракт источника: POST /v1/product-offers/by-brand-and-product-code,
 * заголовок `X-External-Api-Key`; ответ — объект по договорам с `items[].offers[]`.
 * Срок TISS приходит рабочими днями и датами: переводить его в календарные часы
 * без подтверждения нельзя, поэтому в `deliveryDays` попадают рабочие дни.
 * Без ключа — blocked_external.
 */

import type {
  Offer,
  SupplierAdapter,
  SupplierCapabilities,
  SupplierOrderContext,
  SupplierOrderRequest,
  SupplierOrderResult,
} from '../types';
import {
  articleIdentity,
  blockedOrder,
  blockedSearch,
  defaultNow,
  failedOrder,
  failedSearch,
  fetchJson,
  integrationError,
  invalidResponse,
  isRecord,
  makeOffer,
  missingTransportError,
  parseInteger,
  parseKopecks,
  readArray,
  readText,
  readySearch,
  type SupplierAdapterOptions,
} from './shared';

export interface TissConfig {
  readonly apiKey: string;
  /** UUID договора, выбранного в кабинете TISS. */
  readonly contractId?: string;
  /** UUID торговой точки. */
  readonly outletId?: string;
  readonly legalOrganizationId?: string;
}

export const TISS_ORIGIN = 'https://api.tiss.ru';
const SUPPLIER_ID = 'tiss' as const;
const TITLE = 'TISS';
const CAPABILITIES: SupplierCapabilities = {
  articleSearch: true,
  analogSearch: true,
  submitOrder: true,
};
const TIMEOUT_MS = 15_000;

/** Нормализация имени бренда для дедупликации и подсказок: регистр/пробелы/дефисы не значимы. */
function brandIdentity(value: string): string {
  return value.normalize('NFC').toLowerCase().replace(/[\s-]+/gu, '');
}

/**
 * Разбор `GET /v1/brands`: обязателен массив `item`; строки неверной формы или
 * без безопасного непустого `name` (≤256) отбрасываются; дубли (с точностью до
 * регистра/пробелов/дефисов) схлопываются. `null` — ответ не по контракту.
 */
function parseTissBrandNames(value: unknown): string[] | null {
  if (!isRecord(value) || !Object.hasOwn(value, 'item') || !Array.isArray(value.item)) return null;

  const names: string[] = [];
  const seen = new Set<string>();

  for (const row of value.item) {
    if (!isRecord(row)) continue;
    const text = readText(row.name, 256);
    if (text === null) continue;
    const name = text.normalize('NFC').trim();
    if (name.length === 0 || name.length > 256) continue;
    const identity = brandIdentity(name);
    if (identity.length === 0 || seen.has(identity)) continue;
    seen.add(identity);
    names.push(name);
  }

  return names;
}

/** Нормализованные подсказки брендов; некорректные значения игнорируются. */
function parseBrandHints(value: readonly string[] | undefined): Set<string> {
  const hints = new Set<string>();
  if (value === undefined || !Array.isArray(value)) return hints;
  for (const raw of value) {
    const text = readText(raw, 256);
    if (text === null) continue;
    const identity = brandIdentity(text);
    if (identity.length > 0) hints.add(identity);
  }
  return hints;
}

/** Предупреждение с перечнем брендов (не более 10) для уточнения в UI. */
function ambiguousBrandWarning(brands: readonly string[]): string {
  const visible = brands.slice(0, 10).join(', ');
  const suffix = brands.length > 10 ? `, ещё ${brands.length - 10}` : '';
  return `Уточните бренд TISS: по артикулу найдено несколько брендов — ${visible}${suffix}.`;
}

export function createTissAdapter(
  options: SupplierAdapterOptions<TissConfig> = {},
): SupplierAdapter {
  const apiKey = options.config?.apiKey.trim() ?? '';
  const contractId = options.config?.contractId?.trim() ?? '';
  const outletId = options.config?.outletId?.trim() ?? '';
  const configured = apiKey.length > 0;
  const contextReady = contractId.length > 0 && outletId.length > 0;
  const transport = options.transport;
  const now = options.now ?? defaultNow;
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;

  return {
    id: SUPPLIER_ID,
    title: TITLE,
    capabilities: CAPABILITIES,
    status() {
      if (!configured) return 'blocked_external';
      return transport === undefined || !contextReady ? 'error' : 'ready';
    },
    async searchByArticle(input) {
      if (!configured) {
        return blockedSearch(SUPPLIER_ID, ['TISS_API_KEY'], 'Ключ API TISS не задан.');
      }
      if (!contextReady) {
        return failedSearch(
          SUPPLIER_ID,
          integrationError(
            'not_configured',
            'Не выбраны договор и торговая точка TISS; поиск без договорного контекста не выполняется.',
            false,
            SUPPLIER_ID,
          ),
        );
      }
      if (transport === undefined) {
        return failedSearch(SUPPLIER_ID, missingTransportError(SUPPLIER_ID));
      }
      const article = readText(input.article, 128);
      if (article === null) {
        return failedSearch(
          SUPPLIER_ID,
          integrationError('invalid_input', 'Укажите артикул длиной до 128 символов.', false, SUPPLIER_ID),
        );
      }
      const rawBrand = input.brand?.trim() ?? '';
      let brand = rawBrand.length === 0 ? null : readText(input.brand, 128);
      if (rawBrand.length > 0 && brand === null) {
        return failedSearch(
          SUPPLIER_ID,
          integrationError('invalid_input', 'Некорректный бренд TISS (до 128 символов).', false, SUPPLIER_ID),
        );
      }
      const requestHeaders = {
        'X-External-Api-Key': apiKey,
        Accept: 'application/json',
        'Accept-Language': 'ru-RU',
      };
      if (brand === null) {
        const brandsOutcome = await fetchJson(transport, {
          url: `${TISS_ORIGIN}/v1/brands?productCode=${encodeURIComponent(article)}&withoutAlternativeNames=false`,
          method: 'GET',
          headers: requestHeaders,
          timeoutMs,
          // Чтение справочника идемпотентно; повтор GET не создаёт побочных эффектов.
          idempotent: true,
          supplierId: SUPPLIER_ID,
        });
        if (!brandsOutcome.ok) return failedSearch(SUPPLIER_ID, brandsOutcome.error);
        const brands = parseTissBrandNames(brandsOutcome.value);
        if (brands === null) {
          return failedSearch(
            SUPPLIER_ID,
            invalidResponse(
              SUPPLIER_ID,
              'TISS вернул некорректный справочник брендов для артикула.',
              brandsOutcome.httpStatus,
            ),
          );
        }
        if (brands.length === 0) {
          return readySearch(SUPPLIER_ID, [], now, { warnings: [] });
        }
        if (brands.length === 1) {
          brand = brands[0]!;
        } else {
          const hints = parseBrandHints(input.brandHints);
          const matched = brands.filter((candidate) => hints.has(brandIdentity(candidate)));
          if (hints.size > 0 && matched.length === 1) {
            brand = matched[0]!;
          } else {
            return readySearch(SUPPLIER_ID, [], now, {
              warnings: [ambiguousBrandWarning(brands)],
            });
          }
        }
      }
      if (brand === null) {
        return failedSearch(
          SUPPLIER_ID,
          invalidResponse(SUPPLIER_ID, 'TISS не вернул бренд для артикула.'),
        );
      }
      const includeAnalog = input.exactOnly === false;

      const body = JSON.stringify({
        products: [{ productCode: article, brandName: brand }],
        contractId,
        outletId,
        priceFrom: null,
        priceTo: null,
        deliveryMinDays: null,
        deliveryMaxDays: null,
        offersMaxNum: null,
        orderByPrice: null,
        enableAnalog: includeAnalog,
        warehouses: [],
        isInStockInHomeWarehousesOnly: false,
      });
      const outcome = await fetchJson(transport, {
        url: `${TISS_ORIGIN}/v1/product-offers/by-brand-and-product-code`,
        method: 'POST',
        headers: {
          'X-External-Api-Key': apiKey,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'Accept-Language': 'ru-RU',
        },
        body,
        timeoutMs,
        // Повтор POST не идемпотентен по контракту; поиск не должен повторяться слепо.
        idempotent: false,
        supplierId: SUPPLIER_ID,
      });
      if (!outcome.ok) return failedSearch(SUPPLIER_ID, outcome.error);

      const root = isRecord(outcome.value) ? outcome.value : null;
      if (root === null) {
        return failedSearch(
          SUPPLIER_ID,
          invalidResponse(SUPPLIER_ID, 'TISS вернул ответ без объекта договоров.', outcome.httpStatus),
        );
      }

      const offers: Offer[] = [];
      let candidates = 0;
      let skipped = 0;
      for (const bucketValue of Object.values(root)) {
        if (!isRecord(bucketValue)) {
          return failedSearch(
            SUPPLIER_ID,
            invalidResponse(SUPPLIER_ID, 'TISS вернул некорректный блок договора.', outcome.httpStatus),
          );
        }
        const bucketContract = readText(bucketValue.contractId, 64);
        if (bucketContract !== null && bucketContract.toLowerCase() !== contractId.toLowerCase()) {
          return failedSearch(
            SUPPLIER_ID,
            invalidResponse(SUPPLIER_ID, 'TISS вернул предложения другого договора.', outcome.httpStatus),
          );
        }
        const items = readArray(bucketValue.items);
        if (items === null) {
          if (bucketValue.items === null) continue;
          return failedSearch(
            SUPPLIER_ID,
            invalidResponse(SUPPLIER_ID, 'TISS вернул блок без массива items.', outcome.httpStatus),
          );
        }
        for (const itemValue of items) {
          if (!isRecord(itemValue)) {
            return failedSearch(
              SUPPLIER_ID,
              invalidResponse(SUPPLIER_ID, 'TISS вернул некорректную товарную строку.', outcome.httpStatus),
            );
          }
          const itemArticle = readText(itemValue.productCode, 512) ?? readText(itemValue.displayProductCode, 512);
          const itemBrand = readText(itemValue.brandName, 256);
          if (itemArticle === null || itemBrand === null) {
            return failedSearch(
              SUPPLIER_ID,
              invalidResponse(
                SUPPLIER_ID,
                'TISS вернул товар без подтверждённых артикула или бренда.',
                outcome.httpStatus,
              ),
            );
          }
          const blockType = readText(itemValue.offeringBlockType, 64) ?? '';
          const isOriginal =
            blockType === 'RequestedProduct' ||
            articleIdentity(itemArticle) === articleIdentity(article);
          if (!includeAnalog && !isOriginal) continue;

          const offerRows = readArray(itemValue.offers);
          if (offerRows === null) {
            if (itemValue.offers === null || itemValue.offers === undefined) continue;
            return failedSearch(
              SUPPLIER_ID,
              invalidResponse(SUPPLIER_ID, 'TISS вернул предложения некорректной структуры.', outcome.httpStatus),
              );
          }
          for (const offerValue of offerRows) {
            if (!isRecord(offerValue)) {
              return failedSearch(
                SUPPLIER_ID,
                invalidResponse(SUPPLIER_ID, 'TISS вернул некорректное предложение.', outcome.httpStatus),
              );
            }
            const delivery = isRecord(offerValue.deliveryInfo) ? offerValue.deliveryInfo : null;
            const workDays = delivery === null ? null : parseInteger(delivery.workDays);
            candidates += 1;
            const offer = makeOffer({
              supplierId: SUPPLIER_ID,
              brand: itemBrand,
              article: itemArticle,
              name: itemValue.productName,
              purchasePriceKopecks: parseKopecks(offerValue.price),
              quantity: parseInteger(offerValue.amount),
              deliveryDays: workDays,
              isOriginal,
            });
            const productId = readText(itemValue.productId, 64);
            const warehouseId = readText(offerValue.warehouseId, 64);
            if (offer === null) {
              skipped += 1;
            } else {
              offers.push({
                ...offer,
                ...(warehouseId === null ? {} : { warehouseId }),
                ...(productId === null ? {} : { supplierProductId: productId }),
              });
            }
          }
        }
      }

      if (candidates > 0 && offers.length === 0) {
        return failedSearch(
          SUPPLIER_ID,
          integrationError(
            'invalid_response',
            'TISS вернул предложения без подтверждённых цены, остатка или срока; пустой успех не выдаётся.',
            false,
            SUPPLIER_ID,
          ),
        );
      }
      const warnings: string[] = [];
      if (skipped > 0) {
        warnings.push('Часть предложений TISS исключена: неподтверждённые цена, остаток или рабочие дни.');
      }
      if (offers.length > 0) {
        warnings.push('TISS передаёт рабочие дни: срок сохранён без пересчёта в календарные сутки.');
      }
      return readySearch(SUPPLIER_ID, offers, now, { warnings });
    },
    async loadOrderContext(): Promise<SupplierOrderContext> {
      const base = {
        supplierId: SUPPLIER_ID,
        title: TITLE,
        currency: 'RUB',
        capabilities: {
          submitOrder: true,
          checkOrder: false,
          partialDelivery: false,
          lineComments: true,
          paymentMethods: false,
        },
        paymentMethods: [] as SupplierOrderContext['paymentMethods'],
        deliveryMethods: [] as SupplierOrderContext['deliveryMethods'],
        addresses: [] as SupplierOrderContext['addresses'],
        organizations: [] as SupplierOrderContext['organizations'],
        warnings: [] as readonly string[],
      };

      if (!configured) {
        return { ...base, status: 'blocked_external', reason: 'Ключ API TISS не задан.', missing: ['TISS_API_KEY'] };
      }
      if (transport === undefined) {
        return { ...base, status: 'error', reason: 'Транспорт не передан.' };
      }

      const headers = {
        'X-External-Api-Key': apiKey,
        Accept: 'application/json',
        'Accept-Language': 'ru-RU',
      };
      const get = (path: string) =>
        fetchJson(transport, {
          url: `${TISS_ORIGIN}${path}`,
          method: 'GET',
          headers,
          timeoutMs,
          idempotent: true,
          supplierId: SUPPLIER_ID,
        });

      const organizationsResult = await get('/v1/legal-organizations');
      if (!organizationsResult.ok) {
        return { ...base, status: 'error', reason: organizationsResult.error.message };
      }
      const organizationRows = isRecord(organizationsResult.value)
        ? readArray(organizationsResult.value.items) ?? []
        : [];
      const organizations = organizationRows.flatMap((row) => {
        if (!isRecord(row)) return [];
        const id = readText(row.id, 64);
        const name = readText(row.name, 256);
        return id === null ? [] : [{ id, title: name ?? id }];
      });

      const contracts: Record<string, unknown>[] = [];
      for (const organization of organizationRows) {
        if (!isRecord(organization)) continue;
        const id = readText(organization.id, 64);
        if (id === null) continue;
        const result = await get(`/v1/contracts?legalOrganizationId=${encodeURIComponent(id)}`);
        if (!result.ok) return { ...base, status: 'error', reason: result.error.message };
        for (const contract of readArray(result.value) ?? []) {
          if (isRecord(contract)) contracts.push(contract);
        }
      }

      const addresses: Array<SupplierOrderContext['addresses'][number]> = [];
      for (const contract of contracts) {
        const contractId = readText(contract.id, 64);
        if (contractId === null) continue;
        const result = await get(`/v1/outlets?contractId=${encodeURIComponent(contractId)}`);
        if (!result.ok) return { ...base, status: 'error', reason: result.error.message };
        for (const outlet of readArray(result.value) ?? []) {
          if (!isRecord(outlet)) continue;
          const id = readText(outlet.id, 64);
          if (id === null) continue;
          addresses.push({ id, title: readText(outlet.address, 256) ?? id, deliveryIds: [] });
        }
      }

      return {
        ...base,
        status: 'ready',
        organizations,
        addresses,
        deliveryMethods: [
          { id: 'PickUp', title: 'Самовывоз' },
          { id: 'ToCity', title: 'Доставка по городу' },
          { id: 'ToOutlet', title: 'Доставка в точку' },
          { id: 'ExpressDelivery', title: 'Экспресс-доставка' },
          { id: 'ToClient', title: 'Доставка клиенту' },
        ],
      };
    },
    async submitOrder(input: SupplierOrderRequest): Promise<SupplierOrderResult> {
      if (!configured) {
        return blockedOrder(SUPPLIER_ID, ['TISS_API_KEY'], 'Ключ API TISS не задан.');
      }
      if (transport === undefined) {
        return failedOrder(SUPPLIER_ID, missingTransportError(SUPPLIER_ID));
      }

      const contractId = (options.config?.contractId ?? '').trim();
      if (contractId.length === 0) {
        return failedOrder(
          SUPPLIER_ID,
          integrationError('invalid_input', 'Не выбран договор TISS.', false, SUPPLIER_ID),
        );
      }
      const outletId = input.addressId?.trim() ?? '';
      if (outletId.length === 0) {
        return failedOrder(
          SUPPLIER_ID,
          integrationError('invalid_input', 'Не выбрана торговая точка TISS.', false, SUPPLIER_ID),
        );
      }
      const deliveryType = input.deliveryId ?? 'PickUp';
      const allowed = new Set(['ToCity', 'PickUp', 'ToOutlet', 'ExpressDelivery', 'ToClient']);
      if (!allowed.has(deliveryType)) {
        return failedOrder(
          SUPPLIER_ID,
          integrationError('invalid_input', 'Неподдерживаемый способ доставки TISS.', false, SUPPLIER_ID),
        );
      }

      const items: Record<string, unknown>[] = [];
      for (const line of input.lines) {
        const productId = line.offer.supplierProductId?.trim() ?? '';
        const sourceId = line.warehouseId?.trim() ?? '';
        if (productId.length === 0 || sourceId.length === 0 || line.quantity <= 0) {
          return failedOrder(
            SUPPLIER_ID,
            integrationError(
              'invalid_input',
              `Для позиции «${line.offer.brand} ${line.offer.article}» не подтверждены товар или склад TISS.`,
              false,
              SUPPLIER_ID,
            ),
          );
        }
        items.push({
          productId,
          sourceId,
          actualPrice: line.offer.purchasePriceKopecks / 100,
          amountInCart: line.quantity,
          usedBonuses: null,
          // TISS требует поле comment в каждой позиции: без него 400 при десериализации.
          comment: line.comment ?? null,
        });
      }

      const outcome = await fetchJson(transport, {
        url: `${TISS_ORIGIN}/v1/ordering/orders`,
        method: 'POST',
        headers: {
          'X-External-Api-Key': apiKey,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'Accept-Language': 'ru-RU',
        },
        body: JSON.stringify({
          contractId,
          outletId,
          deliveryType,
          expressDelivery: false,
          oneTimeDelivery: input.deliveryParts !== true,
          phoneNumber: input.contact.phone,
          comment: input.comment ?? null,
          notGroupReserves: false,
          items,
        }),
        timeoutMs,
        idempotent: false,
        supplierId: SUPPLIER_ID,
      });
      if (!outcome.ok) return failedOrder(SUPPLIER_ID, outcome.error);

      const orderId =
        readText(outcome.value, 64) ??
        (isRecord(outcome.value) ? readText(outcome.value.id, 64) : null);
      if (orderId === null) {
        return failedOrder(
          SUPPLIER_ID,
          invalidResponse(SUPPLIER_ID, 'TISS не вернул номер заказа.', outcome.httpStatus),
        );
      }

      return { status: 'ready', supplierId: SUPPLIER_ID, externalOrderIds: [orderId] };
    },
  };
}