/**
 * Восход-Авто: точный поиск по API-ключу.
 * Контракт источника: GET /v1/search/name.json (ключ `X-Voshod-API-KEY`),
 * ответ `response.items[]`; цена — RUB за единицу, остаток — общий по складам,
 * срок — часы. Живой доступ не проверялся: без ключа статус blocked_external.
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
  failedOrder,
  defaultNow,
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
  readText,
  readySearch,
  type SupplierAdapterOptions,
} from './shared';

export interface VoskhodConfig {
  readonly apiKey: string;
}

export const VOSKHOD_ORIGIN = 'https://api.v-avto.ru';
const SUPPLIER_ID = 'voskhod' as const;
const TITLE = 'Восход-Авто';
const CAPABILITIES: SupplierCapabilities = {
  articleSearch: true,
  analogSearch: true,
  submitOrder: true,
};
const TIMEOUT_MS = 10_000;

function requestedOffer(
  rowArticle: string,
  rowBrand: string,
  article: string,
  brand: string | undefined,
): boolean {
  if (articleIdentity(rowArticle) !== articleIdentity(article)) return false;
  return brand === undefined || normalizeIdentity(rowBrand) === normalizeIdentity(brand);
}

export function createVoskhodAdapter(
  options: SupplierAdapterOptions<VoskhodConfig> = {},
): SupplierAdapter {
  const apiKey = options.config?.apiKey.trim() ?? '';
  const transport = options.transport;
  const now = options.now ?? defaultNow;
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;

  return {
    id: SUPPLIER_ID,
    title: TITLE,
    capabilities: CAPABILITIES,
    status() {
      if (!apiKey) return 'blocked_external';
      return transport === undefined ? 'error' : 'ready';
    },
    async searchByArticle(input) {
      if (!apiKey) {
        return blockedSearch(
          SUPPLIER_ID,
          ['VOSKHOD_API_KEY'],
          'Ключ API Восход-Авто не задан; поиск и заказы не выполняются.',
        );
      }
      if (transport === undefined) {
        return failedSearch(SUPPLIER_ID, missingTransportError(SUPPLIER_ID));
      }
      const article = readText(input.article, 128);
      if (article === null) {
        return failedSearch(
          SUPPLIER_ID,
          integrationError(
            'invalid_input',
            'Укажите артикул длиной до 128 символов.',
            false,
            SUPPLIER_ID,
          ),
        );
      }
      const brand = readText(input.brand, 128);

      const url = buildUrl(VOSKHOD_ORIGIN, '/v1/search/name.json', {
        q: article,
        j: '3',
        page: '1',
        ...(brand === null ? {} : { b: brand }),
      });
      const outcome = await fetchJson(transport, {
        url,
        method: 'GET',
        headers: { Accept: 'application/json', 'X-Voshod-API-KEY': apiKey },
        timeoutMs,
        idempotent: true,
        supplierId: SUPPLIER_ID,
      });
      if (!outcome.ok) return failedSearch(SUPPLIER_ID, outcome.error);

      const root = isRecord(outcome.value) ? outcome.value : null;
      const body = root !== null && isRecord(root.response) ? root.response : null;
      const items = body === null ? null : readArray(body.items);
      if (body === null || items === null) {
        return failedSearch(
          SUPPLIER_ID,
          invalidResponse(
            SUPPLIER_ID,
            'Восход-Авто вернул ответ без ожидаемого объекта response.items.',
            outcome.httpStatus,
          ),
        );
      }

      const offers: Offer[] = [];
      for (const item of items) {
        if (!isRecord(item)) {
          return failedSearch(
            SUPPLIER_ID,
            invalidResponse(
              SUPPLIER_ID,
              'Восход-Авто вернул некорректную товарную строку.',
              outcome.httpStatus,
            ),
          );
        }
        const rowArticle = readText(item.oem_num, 512);
        const rowBrand = readText(item.oem_brand, 256);
        if (rowArticle === null || rowBrand === null) {
          return failedSearch(
            SUPPLIER_ID,
            invalidResponse(
              SUPPLIER_ID,
              'Восход-Авто вернул строку без подтверждённых артикула или бренда.',
              outcome.httpStatus,
            ),
          );
        }
        const offer = makeOffer({
          supplierId: SUPPLIER_ID,
          brand: rowBrand,
          article: rowArticle,
          name: item.name,
          purchasePriceKopecks: parseKopecks(item.price),
          quantity: parseInteger(item.count),
          deliveryDays: parseDaysFromHours(item.delivery),
          isOriginal: requestedOffer(rowArticle, rowBrand, article, brand ?? undefined),
        });
        if (offer !== null) {
          const mog = readText(item.mog, 64);
          offers.push(mog === null ? offer : { ...offer, supplierProductId: mog });
        }
      }

      if (items.length > 0 && offers.length === 0) {
        return failedSearch(
          SUPPLIER_ID,
          integrationError(
            'invalid_response',
            'Восход-Авто вернул строки без подтверждённых цены, остатка или срока; пустой успех не выдаётся.',
            false,
            SUPPLIER_ID,
          ),
        );
      }

      const page = body.page;
      const next = isRecord(page) ? parseInteger(page.next) : null;
      const partial = next !== null && next > 0;
      const warnings: string[] = [];
      if (partial) {
        warnings.push('Восход-Авто вернул несколько страниц: контрактный слой читает только первую.');
      }
      if (offers.length < items.length) {
        warnings.push('Часть строк Восход-Авто исключена: неподтверждённые цена, остаток или срок.');
      }
      return readySearch(SUPPLIER_ID, offers, now, { partial, warnings });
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
          paymentMethods: false,
        },
        paymentMethods: [] as SupplierOrderContext['paymentMethods'],
        deliveryMethods: [] as SupplierOrderContext['deliveryMethods'],
        addresses: [] as SupplierOrderContext['addresses'],
        organizations: [] as SupplierOrderContext['organizations'],
        warnings: [] as readonly string[],
      };
      if (!apiKey) {
        return { ...base, status: 'blocked_external', reason: 'Ключ API Восход-Авто не задан.', missing: ['VOSKHOD_API_KEY'] };
      }
      if (transport === undefined) return { ...base, status: 'error', reason: 'Транспорт не передан.' };

      const result = await fetchJson(transport, {
        url: `${VOSKHOD_ORIGIN}/v1/orders/deliveries.json`,
        method: 'GET',
        headers: { Accept: 'application/json', 'X-Voshod-API-KEY': apiKey },
        timeoutMs,
        idempotent: true,
        supplierId: SUPPLIER_ID,
      });
      if (!result.ok) return { ...base, status: 'error', reason: result.error.message };
      const body = isRecord(result.value) && isRecord(result.value.response) ? result.value.response : null;
      const rows = body === null ? null : readArray(body.deliveries);
      if (rows === null) return { ...base, status: 'error', reason: 'Восход не вернул адреса доставки.' };

      const addresses = rows.flatMap((row) => {
        if (!isRecord(row)) return [];
        const name = readText(row.name, 256);
        return name === null ? [] : [{ id: name, title: name, deliveryIds: ['1'] }];
      });

      return {
        ...base,
        status: 'ready',
        addresses,
        deliveryMethods: [
          { id: '0', title: 'Самовывоз' },
          { id: '1', title: 'Доставка' },
        ],
      };
    },
    async submitOrder(input: SupplierOrderRequest): Promise<SupplierOrderResult> {
      if (!apiKey) return blockedOrder(SUPPLIER_ID, ['VOSKHOD_API_KEY'], 'Ключ API Восход-Авто не задан.');
      if (transport === undefined) return failedOrder(SUPPLIER_ID, missingTransportError(SUPPLIER_ID));

      const deliveryType = input.deliveryId === '1' ? 1 : 0;
      const items: Record<string, unknown>[] = [];
      for (const line of input.lines) {
        const mog = line.offer.supplierProductId?.trim() ?? '';
        if (mog.length === 0 || line.quantity <= 0) {
          return failedOrder(
            SUPPLIER_ID,
            integrationError(
              'invalid_input',
              `Для позиции «${line.offer.brand} ${line.offer.article}» не подтверждён код Восход-Авто.`,
              false,
              SUPPLIER_ID,
            ),
          );
        }
        items.push({
          p_code: 'VNY6',
          oem_num: line.offer.article,
          oem_brand: line.offer.brand,
          mog,
          count: line.quantity,
        });
      }

      const result = await fetchJson(transport, {
        url: `${VOSKHOD_ORIGIN}/v1/orders.json`,
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'X-Voshod-API-KEY': apiKey,
        },
        body: JSON.stringify({
          order: {
            delivery_type: String(deliveryType),
            delivery_address: input.addressId ?? '',
            comment: input.comment ?? '',
            items,
          },
        }),
        timeoutMs,
        idempotent: false,
        supplierId: SUPPLIER_ID,
      });
      if (!result.ok) return failedOrder(SUPPLIER_ID, result.error);

      const body = isRecord(result.value) && isRecord(result.value.response) ? result.value.response : null;
      const order = body !== null && isRecord(body.order) ? body.order : null;
      const uid = order === null ? null : readText(order.uid, 64);
      if (uid === null) {
        return failedOrder(
          SUPPLIER_ID,
          invalidResponse(SUPPLIER_ID, 'Восход-Авто не вернул номер заказа.', result.httpStatus),
        );
      }

      return { status: 'ready', supplierId: SUPPLIER_ID, externalOrderIds: [uid] };
    },
  };
}