/**
 * А-Траст: поиск и заказ по Bearer-токену.
 *
 * Контракт источника (документация a-trast.ru «Начало работы» + живая
 * проверка):
 * - `GET /v1/search/products` — предложения; в строке приходят `id`
 *   (product_id для заказа), `product_code`, `supplier_id` (код поставщика
 *   IDs and route identifiers are supplied by the configured customer account.
 *   `warehouse_delivery_time` (часы до РЦ, 0 — товар на складе);
 * - `POST /v1/user/info` — договоры (`contracts[].guid`), разрешённые способы
 *   оплаты (`payment_types`), адреса доставки и склады самовывоза — если
 *   аккаунту они выданы;
 * - `POST /v1/order/create` — заказ без корзины: `items[]` с `product_id`,
 *   `supplier_id`, `count` и необязательным `price` (проверка цены: при
 *   расхождении заказ не создаётся), плюс `contract_guid`,
 *   `delivery_address_guid`, `payment_type`. Успех — массив `[{ orders }]`,
 *   отказ — `{ status: 'error', message }`.
 *
 * При сопоставлении артикулов игнорируются дефисы и пробелы; сам артикул
 * сохраняется как передал поставщик. `quantity_in_pack` — упаковка, а не
 * наличие. Без токена — blocked_external; если А-Траст не подтвердил номер
 * заказа, результат остаётся ошибкой (пустой успех не выдаётся).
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
  buildUrl,
  defaultNow,
  failedOrder,
  failedSearch,
  fetchJson,
  integrationError,
  invalidResponse,
  isRecord,
  makeOffer,
  missingTransportError,
  normalizeIdentity,
  parseDaysFromHours,
  parseInteger,
  parseKopecks,
  readArray,
  readId,
  readText,
  readySearch,
  type SupplierAdapterOptions,
} from './shared';

export interface ATrustConfig {
  readonly token: string;
}

export const A_TRUST_ORIGIN = 'https://ws.a-trast.ru';
const SUPPLIER_ID = 'atrust' as const;
const TITLE = 'А-Траст';
const CAPABILITIES: SupplierCapabilities = {
  articleSearch: true,
  analogSearch: true,
  submitOrder: true,
};
const TIMEOUT_MS = 10_000;
const PAGE_LIMIT = 200;

/** Коды `payment_types` из кабинета → подписи окна заказа. */
const PAYMENT_TITLES: Readonly<Record<string, string>> = {
  CASH: 'Наличные',
  NON_CASH: 'Безналичный расчёт',
};

function requestedOffer(
  rowArticle: string,
  rowBrand: string,
  article: string,
  brand: string | undefined,
): boolean {
  if (articleIdentity(rowArticle) !== articleIdentity(article)) return false;
  return brand === undefined || normalizeIdentity(rowBrand) === normalizeIdentity(brand);
}

/**
 * Разбор ответа `POST /v1/order/create`: успех — массив объектов с `orders[]`,
 * отказ — `{ status: 'error', message }`. Возвращает подтверждённые номера и
 * текст ошибки, если поставщик её прислал.
 */
function parseOrderResponse(value: unknown): { ids: string[]; error: string | null } {
  const ids: string[] = [];
  let error: string | null = null;

  const readContainer = (container: unknown): void => {
    if (!isRecord(container)) return;

    if (typeof container.status === 'string' && container.status.toLowerCase() === 'error') {
      error = error ?? (readText(container.message, 512) ?? 'А-Траст отклонил заказ без текста ошибки.');
    }

    const orders = readArray(container.orders);
    if (orders === null) return;

    for (const order of orders) {
      if (!isRecord(order)) continue;
      const id = readId(order.id, 32);
      if (id !== null) ids.push(id);
    }
  };

  if (Array.isArray(value)) {
    for (const item of value) readContainer(item);
  } else {
    readContainer(value);
  }

  return { ids, error };
}

export function createATrustAdapter(
  options: SupplierAdapterOptions<ATrustConfig> = {},
): SupplierAdapter {
  const token = options.config?.token.trim() ?? '';
  const configured = token.length > 0;
  const transport = options.transport;
  const now = options.now ?? defaultNow;
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json' };

  return {
    id: SUPPLIER_ID,
    title: TITLE,
    capabilities: CAPABILITIES,
    status() {
      if (!configured) return 'blocked_external';
      return transport === undefined ? 'error' : 'ready';
    },
    async searchByArticle(input) {
      if (!configured) {
        return blockedSearch(
          SUPPLIER_ID,
          ['A_TRUST_TOKEN'],
          'Bearer-токен А-Траст не задан.',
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
      const brand = readText(input.brand, 128);
      const includeCrosses = input.exactOnly === false;

      const url = buildUrl(A_TRUST_ORIGIN, '/v1/search/products', {
        article,
        ...(brand === null ? {} : { brand }),
        expand: includeCrosses ? 'partner_stocks,analogs' : 'partner_stocks',
        page: '1',
        page_limit: String(PAGE_LIMIT),
      });
      const outcome = await fetchJson(transport, {
        url,
        method: 'GET',
        headers,
        timeoutMs,
        idempotent: true,
        supplierId: SUPPLIER_ID,
      });
      if (!outcome.ok) return failedSearch(SUPPLIER_ID, outcome.error);

      const root = isRecord(outcome.value) ? outcome.value : null;
      const products = root === null ? null : readArray(root.products);
      if (root === null || products === null) {
        return failedSearch(
          SUPPLIER_ID,
          invalidResponse(
            SUPPLIER_ID,
            'А-Траст вернул ответ без ожидаемого массива products.',
            outcome.httpStatus,
          ),
        );
      }
      if (root.error !== undefined && root.error !== null && root.error !== false) {
        return failedSearch(
          SUPPLIER_ID,
          integrationError(
            'upstream_error',
            'А-Траст сообщил об ошибке операции. Проверьте токен и доступ аккаунта.',
            true,
            SUPPLIER_ID,
            { httpStatus: outcome.httpStatus },
          ),
        );
      }

      const page = parseInteger(root.page);
      const totalPages = parseInteger(root.total_pages);
      if (page !== null && page !== 1) {
        return failedSearch(
          SUPPLIER_ID,
          invalidResponse(SUPPLIER_ID, 'А-Траст вернул неожиданный номер страницы.', outcome.httpStatus),
        );
      }

      const offers: Offer[] = [];
      let candidates = 0;
      let skipped = 0;
      let withoutProductId = 0;
      for (const value of products) {
        if (!isRecord(value)) {
          return failedSearch(
            SUPPLIER_ID,
            invalidResponse(SUPPLIER_ID, 'А-Траст вернул некорректную товарную строку.', outcome.httpStatus),
          );
        }
        const rowArticle = readText(value.article, 512);
        const rowBrand = readText(value.brand, 256);
        if (rowArticle === null || rowBrand === null) {
          return failedSearch(
            SUPPLIER_ID,
            invalidResponse(
              SUPPLIER_ID,
              'А-Траст вернул строку без подтверждённых артикула или бренда.',
              outcome.httpStatus,
            ),
          );
        }
        const isOriginal = requestedOffer(rowArticle, rowBrand, article, brand ?? undefined);
        if (!includeCrosses && !isOriginal) continue;
        candidates += 1;
        const offer = makeOffer({
          supplierId: SUPPLIER_ID,
          brand: rowBrand,
          article: rowArticle,
          name: value.title,
          purchasePriceKopecks: parseKopecks(value.price),
          quantity: parseInteger(value.count),
          deliveryDays: parseDaysFromHours(value.warehouse_delivery_time),
          isOriginal,
        });
        if (offer === null) {
          skipped += 1;
          continue;
        }
        const productId = readId(value.id, 40);
        const stockId = readId(value.supplier_id, 12);
        if (productId === null) withoutProductId += 1;
        offers.push({
          ...offer,
          ...(productId === null ? {} : { supplierProductId: productId }),
          ...(stockId === null ? {} : { warehouseId: stockId }),
        });
      }

      if (candidates > 0 && offers.length === 0) {
        return failedSearch(
          SUPPLIER_ID,
          integrationError(
            'invalid_response',
            'А-Траст вернул строки без подтверждённых цены, остатка или срока; пустой успех не выдаётся.',
            false,
            SUPPLIER_ID,
          ),
        );
      }

      const warnings: string[] = [];
      if (totalPages !== null && totalPages > 1) {
        warnings.push('А-Траст вернул несколько страниц: контрактный слой читает только первую.');
      }
      if (skipped > 0) {
        warnings.push('Часть строк А-Траст исключена: неподтверждённые цена, остаток или срок.');
      }
      if (withoutProductId > 0) {
        warnings.push(
          'Часть строк А-Траст без product_id: такие позиции нельзя заказать через API.',
        );
      }
      return readySearch(SUPPLIER_ID, offers, now, {
        partial: totalPages !== null && totalPages > 1,
        warnings,
      });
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
          lineComments: false,
          paymentMethods: true,
        },
        paymentMethods: [] as SupplierOrderContext['paymentMethods'],
        deliveryMethods: [] as SupplierOrderContext['deliveryMethods'],
        addresses: [] as SupplierOrderContext['addresses'],
        organizations: [] as SupplierOrderContext['organizations'],
        warnings: [] as readonly string[],
      };

      if (!configured) {
        return {
          ...base,
          status: 'blocked_external',
          reason: 'Bearer-токен А-Траст не задан.',
          missing: ['A_TRUST_TOKEN'],
        };
      }
      if (transport === undefined) {
        return { ...base, status: 'error', reason: 'Транспорт А-Траст не подключён.' };
      }

      const outcome = await fetchJson(transport, {
        url: buildUrl(A_TRUST_ORIGIN, '/v1/user/info'),
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: '{}',
        timeoutMs,
        idempotent: true,
        supplierId: SUPPLIER_ID,
      });
      if (!outcome.ok) {
        return { ...base, status: 'error', reason: outcome.error.message };
      }

      const root = isRecord(outcome.value) ? outcome.value : null;
      if (root === null) {
        return {
          ...base,
          status: 'error',
          reason: 'А-Траст вернул ответ без данных пользователя.',
        };
      }

      const organizations = (readArray(root.contracts) ?? []).flatMap((value) => {
        if (!isRecord(value)) return [];
        const guid = readText(value.guid, 64);
        if (guid === null) return [];
        const inactive = parseInteger(value.is_active) === 0;
        if (inactive) return [];
        const title = readText(value.title, 256) ?? guid;
        return [{ id: guid, title }];
      });

      const paymentCodes = (readArray(root.payment_types) ?? []).flatMap((value) => {
        const code = readText(value, 32);
        return code === null ? [] : [code];
      });
      const paymentMethods = paymentCodes.map((code) => ({
        id: code,
        title: PAYMENT_TITLES[code] ?? code,
      }));

      const addresses = (readArray(root.delivery_addresses) ?? []).flatMap((value) => {
        if (!isRecord(value)) return [];
        const id = readText(value.guid, 64) ?? readId(value.guid, 64);
        if (id === null) return [];
        const title =
          readText(value.title, 256) ?? readText(value.address, 256) ?? readText(value.name, 256) ?? id;
        return [{ id, title, deliveryIds: [] as string[] }];
      });

      const warnings: string[] = [];
      if (paymentMethods.length === 0) {
        warnings.push('А-Траст не вернул способы оплаты: поле скрыто, оплата — по договору.');
      }
      if (organizations.length === 0) {
        warnings.push(
          'А-Траст не вернул активных договоров: заказ будет оформлен на основной договор аккаунта.',
        );
      }
      if (addresses.length === 0) {
        warnings.push(
          'А-Траст не вернул адресов доставки: заказ оформляется самовывозом, как предусмотрено контрактом API.',
        );
      }

      return {
        ...base,
        status: 'ready',
        capabilities: {
          ...base.capabilities,
          paymentMethods: paymentMethods.length > 0,
        },
        paymentMethods,
        addresses,
        organizations,
        warnings,
      };
    },
    async submitOrder(input: SupplierOrderRequest): Promise<SupplierOrderResult> {
      if (!configured) {
        return blockedOrder(SUPPLIER_ID, ['A_TRUST_TOKEN'], 'Bearer-токен А-Траст не задан.');
      }
      if (transport === undefined) return failedOrder(SUPPLIER_ID, missingTransportError(SUPPLIER_ID));
      if (input.lines.length === 0) {
        return failedOrder(
          SUPPLIER_ID,
          integrationError('invalid_input', 'В заказе нет позиций для отправки.', false, SUPPLIER_ID),
        );
      }

      const items: Array<Record<string, unknown>> = [];
      for (const line of input.lines) {
        const productId = line.offer.supplierProductId?.trim() || line.supplierProductId?.trim() || '';
        if (productId.length === 0) {
          return failedOrder(
            SUPPLIER_ID,
            integrationError(
              'invalid_input',
              `Для позиции «${line.offer.brand} ${line.offer.article}» не подтверждён product_id А-Траст.`,
              false,
              SUPPLIER_ID,
            ),
          );
        }
        if (!Number.isInteger(line.quantity) || line.quantity <= 0) {
          return failedOrder(
            SUPPLIER_ID,
            integrationError(
              'invalid_input',
              `Некорректное количество для позиции «${line.offer.brand} ${line.offer.article}».`,
              false,
              SUPPLIER_ID,
            ),
          );
        }

        const stockId = line.warehouseId?.trim() || line.offer.warehouseId?.trim() || '';
        const supplierId = readId(stockId, 12);

        items.push({
          product_id: productId,
          count: line.quantity,
          ...(supplierId === null ? {} : { supplier_id: Number.parseInt(supplierId, 10) }),
          ...(line.offer.purchasePriceKopecks > 0
            ? { price: line.offer.purchasePriceKopecks / 100 }
            : {}),
        });
      }

      const payload: Record<string, unknown> = { items };
      const contractGuid = input.requisiteId?.trim() ?? '';
      if (contractGuid.length > 0) payload.contract_guid = contractGuid;
      const addressGuid = input.addressId?.trim() ?? '';
      if (addressGuid.length > 0) payload.delivery_address_guid = addressGuid;
      const paymentType = input.paymentId?.trim() ?? '';
      if (paymentType.length > 0) payload.payment_type = paymentType;

      const outcome = await fetchJson(transport, {
        url: buildUrl(A_TRUST_ORIGIN, '/v1/order/create'),
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        timeoutMs,
        idempotent: false,
        supplierId: SUPPLIER_ID,
      });
      if (!outcome.ok) return failedOrder(SUPPLIER_ID, outcome.error);

      const parsed = parseOrderResponse(outcome.value);
      if (parsed.error !== null) {
        return failedOrder(
          SUPPLIER_ID,
          integrationError('upstream_error', `А-Траст: ${parsed.error}`, false, SUPPLIER_ID),
        );
      }
      if (parsed.ids.length === 0) {
        return failedOrder(
          SUPPLIER_ID,
          invalidResponse(
            SUPPLIER_ID,
            'А-Траст не подтвердил номер заказа: ответ без orders[].id.',
            outcome.httpStatus,
          ),
        );
      }

      return { status: 'ready', supplierId: SUPPLIER_ID, externalOrderIds: parsed.ids };
    },
  };
}
