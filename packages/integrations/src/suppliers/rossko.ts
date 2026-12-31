/**
 * РОССКО: поиск по SOAP v2.1 (`GetSearch`).
 *
 * Живой контракт подтверждён официальной документацией ROSSKO; разбор ответа
 * выполняется минимальным встроенным XML-читателем без внешних зависимостей.
 * Без KEY1/KEY2 — blocked_external. Отправка закупки (`GetCheckout`) в срез 1
 * не выполняется: метод объявлен, но возвращает явную ошибку, чтобы отсутствие
 * операции никогда не принималось за успех.
 */

import type {
  IntegrationError,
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
  escapeXml,
  failedOrder,
  failedSearch,
  fetchText,
  integrationError,
  invalidResponse,
  makeOffer,
  missingTransportError,
  normalizeIdentity,
  parseInteger,
  parseKopecks,
  readText,
  readySearch,
  type SupplierAdapterOptions,
} from './shared';
import { childText, findChild, findChildren, parseXml, XmlShapeError } from './xml';

export interface RosskoConfig {
  readonly key1: string;
  readonly key2: string;
  /** ID способа получения (delivery_id), выбранный в настройках подключения. */
  readonly deliveryId: string;
  readonly addressId?: string;
}

export const ROSSKO_ORIGIN = 'https://api.rossko.ru';
export const ROSSKO_SEARCH_ENDPOINT = `${ROSSKO_ORIGIN}/service/v2.1/GetSearch`;
export const ROSSKO_CHECKOUT_ENDPOINT = `${ROSSKO_ORIGIN}/service/v2.1/GetCheckout`;
export const ROSSKO_CHECKOUT_DETAILS_ENDPOINT = `${ROSSKO_ORIGIN}/service/v2.1/GetCheckoutDetails`;
const ROSSKO_NAMESPACE = 'https://api.rossko.ru/';
const SOAP_NAMESPACE = 'http://schemas.xmlsoap.org/soap/envelope/';
const SUPPLIER_ID = 'rossko' as const;
const TITLE = 'РОССКО';
const CAPABILITIES: SupplierCapabilities = {
  articleSearch: true,
  analogSearch: true,
  // Возможность подтверждена контрактом поставщика, но реализуется отдельным срезом.
  submitOrder: true,
};
const TIMEOUT_MS = 12_000;
const EMPTY_SEARCH_MESSAGE = /^ничего не найдено[.!]?$/iu;

/**
 * Срок ROSSKO → целые сутки. API 2.1 отдаёт `delivery` как целое число дней
 * без единицы измерения (`8`), более старые ответы — текстом (`1-2 дня`,
 * `24 часа`). Диапазон берётся по верхней границе: контракт не должен обещать
 * более ранний срок, чем сообщил источник. Неподтверждённый текст → null.
 */
function parseDeliveryDays(raw: string | null): number | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  // Канонический формат ROSSKO 2.1: «8» = 8 дней.
  if (/^\d{1,3}$/u.test(trimmed)) {
    const days = Number.parseInt(trimmed, 10);
    return Number.isSafeInteger(days) ? days : null;
  }
  const match = /(\d+)(?:\s*[-–—]\s*(\d+))?/u.exec(trimmed);
  if (match === null) return null;
  const upper = Number.parseInt(match[2] ?? match[1] ?? '', 10);
  if (!Number.isSafeInteger(upper) || upper < 0) return null;
  if (/час/iu.test(trimmed)) return Math.ceil(upper / 24);
  if (/(дн|день|дня|дней|сут)/iu.test(trimmed)) return upper;
  return null;
}

function successful(flag: string | null): boolean {
  return flag === 'true' || flag === '1';
}

interface SearchContext {
  readonly article: string;
  readonly brand: string | null;
  readonly includeCrosses: boolean;
}

function parseSearchResponse(body: string, context: SearchContext): Offer[] | IntegrationError {
  const root = parseXml(body);
  if (root === null) {
    return invalidResponse(SUPPLIER_ID, 'РОССКО вернул некорректный XML-ответ.');
  }
  const envelopeBody = findChild(root, 'Body');
  if (envelopeBody === undefined) {
    return invalidResponse(SUPPLIER_ID, 'РОССКО вернул ответ без SOAP Body.');
  }
  if (findChild(envelopeBody, 'Fault') !== undefined) {
    return integrationError(
      'upstream_error',
      'РОССКО вернул SOAP Fault. Проверьте настройки подключения или обратитесь к менеджеру ROSSKO.',
      false,
      SUPPLIER_ID,
    );
  }

  const response = findChild(envelopeBody, 'GetSearchResponse');
  const result = findChild(response, 'SearchResult');
  if (result === undefined) {
    return invalidResponse(SUPPLIER_ID, 'РОССКО вернул ответ без SearchResult.');
  }

  let flag: string | null;
  try {
    flag = childText(result, 'success', 5, true);
  } catch (error) {
    if (error instanceof XmlShapeError) {
      return invalidResponse(SUPPLIER_ID, 'РОССКО не подтвердил признак успеха поиска.');
    }
    throw error;
  }
  if (flag === 'false' || flag === '0') {
    let message: string | null = null;
    try {
      message = childText(result, 'message', 512);
    } catch (error) {
      if (!(error instanceof XmlShapeError)) throw error;
    }
    if (message !== null && EMPTY_SEARCH_MESSAGE.test(message.trim())) return [];
    return integrationError(
      'upstream_error',
      'РОССКО сообщил об ошибке поиска. Проверьте артикул, бренд и настройки доставки.',
      false,
      SUPPLIER_ID,
    );
  }
  if (!successful(flag)) {
    return invalidResponse(SUPPLIER_ID, 'РОССКО вернул неподдерживаемый признак успеха.');
  }

  const partsList = findChild(result, 'PartsList');
  const parts = findChildren(partsList, 'Part');
  const offers: Offer[] = [];

  const visitPart = (part: (typeof parts)[number], requested: boolean): void => {
    let rowBrand: string | null = null;
    let rowArticle: string | null = null;
    let name: string | null = null;
    try {
      rowBrand = childText(part, 'brand', 128, true);
      rowArticle = childText(part, 'partnumber', 256, true);
      name = childText(part, 'name', 2_000);
    } catch (error) {
      if (!(error instanceof XmlShapeError)) throw error;
    }
    if (rowBrand === null || rowArticle === null) return;

    const isOriginal =
      requested &&
      articleIdentity(rowArticle) === articleIdentity(context.article) &&
      (context.brand === null || normalizeIdentity(rowBrand) === normalizeIdentity(context.brand));

    for (const stock of findChildren(findChild(part, 'stocks'), 'stock')) {
      let price: string | null = null;
      let count: string | null = null;
      let delivery: string | null = null;
      let stockId: string | null = null;
      try {
        price = childText(stock, 'price', 96);
        count = childText(stock, 'count', 64);
        delivery = childText(stock, 'delivery', 128);
        stockId = childText(stock, 'id', 64);
      } catch (error) {
        if (!(error instanceof XmlShapeError)) throw error;
      }
      const offer = makeOffer({
        supplierId: SUPPLIER_ID,
        brand: rowBrand,
        article: rowArticle,
        name: name ?? '',
        purchasePriceKopecks: parseKopecks(price),
        quantity: parseInteger(count),
        deliveryDays: parseDeliveryDays(delivery),
        isOriginal,
      });
      if (offer !== null) {
        offers.push(stockId === null ? offer : { ...offer, warehouseId: stockId });
      }
    }
  };

  for (const part of parts) visitPart(part, true);
  if (context.includeCrosses) {
    for (const part of parts) {
      for (const cross of findChildren(findChild(part, 'crosses'), 'Part')) {
        visitPart(cross, false);
      }
    }
  }

  if (!context.includeCrosses) return offers.filter((offer) => offer.isOriginal);
  return offers;
}

export function createRosskoAdapter(
  options: SupplierAdapterOptions<RosskoConfig> = {},
): SupplierAdapter {
  const key1 = options.config?.key1.trim() ?? '';
  const key2 = options.config?.key2.trim() ?? '';
  const deliveryId = options.config?.deliveryId.trim() ?? '';
  const addressId = options.config?.addressId?.trim() ?? '';
  const credentialsReady = key1.length > 0 && key2.length > 0;
  const configured = credentialsReady && deliveryId.length > 0;
  const missing: string[] = [];
  if (key1.length === 0) missing.push('ROSSKO_KEY1');
  if (key2.length === 0) missing.push('ROSSKO_KEY2');
  const transport = options.transport;
  const now = options.now ?? defaultNow;
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;

  function soapEnvelope(fields: string): string {
    return soapCall('GetSearch', fields);
  }

  function soapCall(method: string, fields: string): string {
    return `<?xml version="1.0" encoding="UTF-8"?><soap:Envelope xmlns:soap="${SOAP_NAMESPACE}" xmlns:r="${ROSSKO_NAMESPACE}"><soap:Body><r:${method}><r:KEY1>${escapeXml(key1)}</r:KEY1><r:KEY2>${escapeXml(key2)}</r:KEY2>${fields}</r:${method}></soap:Body></soap:Envelope>`;
  }

  async function soapRequest(
    url: string,
    body: string,
  ): Promise<
    | { readonly ok: true; readonly xml: string; readonly httpStatus: number }
    | { readonly ok: false; readonly error: IntegrationError }
  > {
    if (transport === undefined) {
      return { ok: false, error: missingTransportError(SUPPLIER_ID) };
    }
    const outcome = await fetchText(transport, {
      url,
      method: 'POST',
      headers: {
        'Content-Type': 'text/xml; charset=utf-8',
        SOAPAction: `"${url}"`,
        Accept: 'text/xml',
      },
      body,
      timeoutMs,
      idempotent: false,
      supplierId: SUPPLIER_ID,
    });
    if (!outcome.ok) return { ok: false, error: outcome.error };
    return { ok: true, xml: outcome.body, httpStatus: outcome.httpStatus };
  }

  return {
    id: SUPPLIER_ID,
    title: TITLE,
    capabilities: CAPABILITIES,
    status() {
      if (!credentialsReady) return 'blocked_external';
      return transport === undefined || !configured ? 'error' : 'ready';
    },
    async searchByArticle(input) {
      if (!credentialsReady) {
        return blockedSearch(SUPPLIER_ID, missing, 'Ключи ROSSKO KEY1/KEY2 не заданы.');
      }
      if (!configured) {
        return failedSearch(
          SUPPLIER_ID,
          integrationError(
            'not_configured',
            'Не выбран способ получения (delivery_id) ROSSKO; поиск без контекста доставки не выполняется.',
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
      const brand = readText(input.brand, 128);
      const includeCrosses = input.exactOnly === false;

      const fields = [
        `<r:text>${escapeXml(brand === null ? article : `${brand} ${article}`)}</r:text>`,
        `<r:delivery_id>${escapeXml(deliveryId)}</r:delivery_id>`,
        ...(addressId.length === 0 ? [] : [`<r:address_id>${escapeXml(addressId)}</r:address_id>`]),
      ].join('');

      const outcome = await fetchText(transport, {
        url: ROSSKO_SEARCH_ENDPOINT,
        method: 'POST',
        headers: {
          'Content-Type': 'text/xml; charset=utf-8',
          SOAPAction: `"${ROSSKO_SEARCH_ENDPOINT}"`,
          Accept: 'text/xml',
        },
        body: soapEnvelope(fields),
        timeoutMs,
        // Поиск — чтение, повтор безопасен.
        idempotent: true,
        supplierId: SUPPLIER_ID,
      });
      if (!outcome.ok) return failedSearch(SUPPLIER_ID, outcome.error);

      let parsed: Offer[] | IntegrationError;
      try {
        parsed = parseSearchResponse(outcome.body, { article, brand, includeCrosses });
      } catch {
        return failedSearch(
          SUPPLIER_ID,
          invalidResponse(SUPPLIER_ID, 'РОССКО вернул неподдерживаемый ответ.', outcome.httpStatus),
        );
      }
      if (!Array.isArray(parsed)) return failedSearch(SUPPLIER_ID, parsed);

      const warnings: string[] = [];
      if (includeCrosses) {
        warnings.push('Кроссы ROSSKO читаются только на первом уровне вложенности.');
      }
      if (parsed.length > 0) {
        warnings.push('Текст срока ROSSKO переведён в сутки по верхней границе диапазона.');
      }
      return readySearch(SUPPLIER_ID, parsed, now, { warnings });
    },
    async loadOrderContext(): Promise<SupplierOrderContext> {
      const base = {
        supplierId: SUPPLIER_ID,
        title: TITLE,
        currency: 'RUB',
        capabilities: {
          submitOrder: true,
          checkOrder: false,
          partialDelivery: true,
          lineComments: true,
          paymentMethods: true,
        },
        paymentMethods: [] as SupplierOrderContext['paymentMethods'],
        deliveryMethods: [] as SupplierOrderContext['deliveryMethods'],
        addresses: [] as SupplierOrderContext['addresses'],
        organizations: [] as SupplierOrderContext['organizations'],
        warnings: [] as readonly string[],
      };

      if (!credentialsReady) {
        return { ...base, status: 'blocked_external', reason: 'Ключи ROSSKO KEY1/KEY2 не заданы.', missing };
      }

      const response = await soapRequest(
        ROSSKO_CHECKOUT_DETAILS_ENDPOINT,
        soapCall('GetCheckoutDetails', ''),
      );

      if (!response.ok) {
        return { ...base, status: 'error', reason: response.error.message };
      }

      try {
        const root = parseXml(response.xml) ?? undefined;
        const body = findChild(root, 'Body') ?? undefined;
        const details = findChild(findChild(body, 'GetCheckoutDetailsResponse') ?? undefined, 'CheckoutDetailsResult');

        if (details === undefined) {
          return { ...base, status: 'error', reason: 'РОССКО вернул ответ без CheckoutDetailsResult.' };
        }

        const success = childText(details, 'success', 5, true);
        if (success !== 'true' && success !== '1') {
          let message = '';
          try {
            message = childText(details, 'message', 512) ?? '';
          } catch {
            message = '';
          }
          return {
            ...base,
            status: 'error',
            reason: message.length > 0 ? `РОССКО: ${message}` : 'РОССКО не подтвердил условия заказа.',
          };
        }

        const paymentMethods = findChildren(findChild(details, 'PaymentType'), 'payment').flatMap((item) => {
          try {
            const id = childText(item, 'id', 32);
            const name = childText(item, 'name', 256);
            return id === null ? [] : [{ id, title: name ?? id }];
          } catch {
            return [];
          }
        });

        const deliveryMethods = findChildren(findChild(details, 'DeliveryType'), 'delivery').flatMap((item) => {
          try {
            const id = childText(item, 'id', 32);
            const name = childText(item, 'name', 256);
            return id === null ? [] : [{ id, title: name ?? id }];
          } catch {
            return [];
          }
        });

        const addresses = findChildren(findChild(details, 'DeliveryAddress'), 'address').flatMap((item) => {
          try {
            const id = childText(item, 'id', 64);
            if (id === null) return [];
            const where = [
              childText(item, 'city', 128) ?? '',
              childText(item, 'street', 128) ?? '',
              childText(item, 'house', 32) ?? '',
              childText(item, 'office', 32) ?? '',
            ]
              .filter((part) => part.length > 0)
              .join(', ');
            const deliveryIds = findChildren(findChild(item, 'Delivery'), 'ids').flatMap((ids) =>
              findChildren(ids, 'id').flatMap((node) => {
                try {
                  const value = childText(node, 'id', 32);
                  return value === null ? [] : [value];
                } catch {
                  return [];
                }
              }),
            );
            return [{ id, title: where.length > 0 ? where : id, deliveryIds }];
          } catch {
            return [];
          }
        });

        const organizations = findChildren(findChild(details, 'CompanyList'), 'company').flatMap((item) => {
          try {
            const id = childText(item, 'id', 64);
            const name = childText(item, 'name', 256);
            const requisite = childText(item, 'requisite', 256);
            return id === null
              ? []
              : [{ id, title: name ?? id, ...(requisite === null ? {} : { requisite }) }];
          } catch {
            return [];
          }
        });

        return {
          ...base,
          status: 'ready',
          paymentMethods,
          deliveryMethods,
          addresses,
          organizations,
        };
      } catch {
        return { ...base, status: 'error', reason: 'РОССКО вернул неподдерживаемый ответ условий заказа.' };
      }
    },
    async submitOrder(input: SupplierOrderRequest): Promise<SupplierOrderResult> {
      if (!credentialsReady) {
        return blockedOrder(SUPPLIER_ID, missing, 'Ключи ROSSKO KEY1/KEY2 не заданы.');
      }
      if (transport === undefined) {
        return failedOrder(SUPPLIER_ID, missingTransportError(SUPPLIER_ID));
      }

      const effectiveDelivery = (input.deliveryId ?? deliveryId).trim();
      const effectiveAddress = (input.addressId ?? addressId).trim();
      const paymentId = input.paymentId?.trim() ?? '';
      const contactName = readText(input.contact.name, 256);
      const contactPhone = readText(input.contact.phone, 32);

      if (effectiveDelivery.length === 0) {
        return failedOrder(
          SUPPLIER_ID,
          integrationError('invalid_input', 'Не выбран способ доставки ROSSKO.', false, SUPPLIER_ID),
        );
      }
      if (effectiveAddress.length === 0) {
        return failedOrder(
          SUPPLIER_ID,
          integrationError('invalid_input', 'Не выбран адрес доставки ROSSKO.', false, SUPPLIER_ID),
        );
      }
      if (paymentId.length === 0) {
        return failedOrder(
          SUPPLIER_ID,
          integrationError('invalid_input', 'Не выбран способ оплаты ROSSKO.', false, SUPPLIER_ID),
        );
      }
      if (contactName === null || contactPhone === null) {
        return failedOrder(
          SUPPLIER_ID,
          integrationError('invalid_input', 'Укажите имя и телефон контактного лица.', false, SUPPLIER_ID),
        );
      }
      if (input.lines.length === 0) {
        return failedOrder(
          SUPPLIER_ID,
          integrationError('invalid_input', 'Нет позиций для заказа у ROSSKO.', false, SUPPLIER_ID),
        );
      }

      const parts: string[] = [];
      for (const line of input.lines) {
        const warehouse = readText(line.warehouseId, 64);
        if (line.quantity <= 0 || warehouse === null) {
          return failedOrder(
            SUPPLIER_ID,
            integrationError(
              'invalid_input',
              `Для позиции «${line.offer.brand} ${line.offer.article}» не подтверждён склад или количество.`,
              false,
              SUPPLIER_ID,
            ),
          );
        }
        const comment = readText(line.comment, 50);
        parts.push(
          `<r:Part><r:partnumber>${escapeXml(line.offer.article)}</r:partnumber><r:brand>${escapeXml(line.offer.brand)}</r:brand><r:stock>${escapeXml(warehouse)}</r:stock><r:count>${line.quantity}</r:count>${comment === null ? '' : `<r:comment>${escapeXml(comment)}</r:comment>`}</r:Part>`,
        );
      }

      const requisiteId = input.requisiteId?.trim() ?? '';
      const comment = readText(input.comment, 500);
      const fields = [
        `<r:delivery><r:delivery_id>${escapeXml(effectiveDelivery)}</r:delivery_id><r:address_id>${escapeXml(effectiveAddress)}</r:address_id></r:delivery>`,
        `<r:payment><r:payment_id>${escapeXml(paymentId)}</r:payment_id>${requisiteId.length === 0 ? '' : `<r:requisite_id>${escapeXml(requisiteId)}</r:requisite_id>`}</r:payment>`,
        `<r:contact><r:name>${escapeXml(contactName)}</r:name><r:phone>${escapeXml(contactPhone)}</r:phone>${comment === null ? '' : `<r:comment>${escapeXml(comment)}</r:comment>`}</r:contact>`,
        `<r:delivery_parts>${input.deliveryParts === true ? 'true' : 'false'}</r:delivery_parts>`,
        `<r:PARTS>${parts.join('')}</r:PARTS>`,
      ].join('');

      const response = await soapRequest(ROSSKO_CHECKOUT_ENDPOINT, soapCall('GetCheckout', fields));
      if (!response.ok) return failedOrder(SUPPLIER_ID, response.error);

      try {
        const root = parseXml(response.xml) ?? undefined;
        const body = findChild(root, 'Body') ?? undefined;
        const checkout = findChild(findChild(body, 'GetCheckoutResponse') ?? undefined, 'CheckoutResult');

        if (checkout === undefined) {
          return failedOrder(
            SUPPLIER_ID,
            invalidResponse(SUPPLIER_ID, 'РОССКО вернул ответ без CheckoutResult.', response.httpStatus),
          );
        }

        const success = childText(checkout, 'success', 5, true);
        const orderIds = findChildren(findChild(checkout, 'OrderIDS'), 'id').flatMap((node) => {
          try {
            const value = childText(node, 'id', 64);
            return value === null ? [] : [value];
          } catch {
            return [];
          }
        });

        if (success === 'true' || success === '1') {
          if (orderIds.length === 0) {
            return failedOrder(
              SUPPLIER_ID,
              integrationError(
                'upstream_error',
                'РОССКО подтвердил заказ, но не вернул номеров заказов. Статус не подменяется.',
                false,
                SUPPLIER_ID,
              ),
            );
          }
          return { status: 'ready', supplierId: SUPPLIER_ID, externalOrderIds: orderIds };
        }

        let message = '';
        try {
          message = childText(checkout, 'message', 512) ?? '';
        } catch {
          message = '';
        }
        return failedOrder(
          SUPPLIER_ID,
          integrationError(
            'upstream_error',
            message.length > 0 ? `РОССКО: ${message}` : 'РОССКО не подтвердил оформление заказа.',
            false,
            SUPPLIER_ID,
          ),
        );
      } catch {
        return failedOrder(
          SUPPLIER_ID,
          invalidResponse(SUPPLIER_ID, 'РОССКО вернул неподдерживаемый ответ оформления заказа.', response.httpStatus),
        );
      }
    },
  };
}
