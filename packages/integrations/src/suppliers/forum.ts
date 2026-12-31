/**
 * Форум-Авто: поиск по логину и паролю API.
 * Контракт источника: GET /v2/listgoods (art, cross, br), ответ — массив строк
 * либо объект ошибок `errors`/`FaultCode`. Документированный `FaultCode=27`
 * означает отсутствие результатов; `FaultCode=0` — недоступность сервиса и
 * НЕ считается успешным нулевым результатом. Без ключей — blocked_external.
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
  parseDays,
  parseDaysFromHours,
  parseInteger,
  parseKopecks,
  readArray,
  readText,
  readySearch,
  type SupplierAdapterOptions,
} from './shared';

export interface ForumConfig {
  readonly login: string;
  readonly password: string;
}

export const FORUM_ORIGIN = 'https://api.forum-auto.ru';
const SUPPLIER_ID = 'forum' as const;
const TITLE = 'Форум-Авто';
const CAPABILITIES: SupplierCapabilities = {
  articleSearch: true,
  analogSearch: true,
  submitOrder: true,
};
const TIMEOUT_MS = 10_000;

interface FaultSet {
  readonly codes: string[];
  readonly complete: boolean;
}

function faultCodes(root: unknown): FaultSet {
  const result: { codes: string[]; complete: boolean } = { codes: [], complete: true };
  if (!isRecord(root)) return result;

  const readError = (value: unknown): boolean => {
    const item = isRecord(value) ? value : null;
    let found = false;
    for (const field of ['FaultCode', 'faultcode', 'errorCode'] as const) {
      const code = item?.[field];
      if (code === undefined || code === null) continue;
      found = true;
      if (typeof code === 'string' || typeof code === 'number') {
        result.codes.push(String(code));
      } else {
        result.complete = false;
      }
    }
    return found;
  };

  readError(root);
  if (Array.isArray(root.errors)) {
    for (const item of root.errors) {
      if (!readError(item)) result.complete = false;
    }
  } else if (root.errors !== undefined && root.errors !== null && root.errors !== false && root.errors !== 0) {
    if (!readError(root.errors)) result.complete = false;
  }
  if (root.error !== undefined && root.error !== null && root.error !== false && root.error !== 0) {
    result.complete = false;
  }
  return result;
}

function faultFailure(faults: FaultSet): ReturnType<typeof integrationError> | null {
  const first =
    faults.codes.find((code) => code === '10') ??
    faults.codes.find((code) => code === '11' || code === '12') ??
    faults.codes.find((code) => code === '5' || code === '6') ??
    faults.codes.find((code) => code !== '27');

  if (first !== undefined) {
    if (first === '0') {
      return integrationError(
        'upstream_error',
        'Веб-сервис Форум-Авто временно недоступен (FaultCode 0).',
        true,
        SUPPLIER_ID,
      );
    }
    if (first === '10') {
      return integrationError('auth', 'Форум-Авто отклонил логин или пароль API.', false, SUPPLIER_ID);
    }
    if (first === '11' || first === '12') {
      return integrationError(
        'access_denied',
        'Аккаунту Форум-Авто не разрешена операция или он заблокирован. Обратитесь к менеджеру поставщика.',
        false,
        SUPPLIER_ID,
      );
    }
    if (first === '5' || first === '6') {
      return integrationError('rate_limited', 'Достигнут лимит API Форум-Авто. Повторите позже.', false, SUPPLIER_ID);
    }
    return integrationError(
      'upstream_error',
      'Форум-Авто сообщил об ошибке операции API. Данные не использованы.',
      false,
      SUPPLIER_ID,
    );
  }
  if (!faults.complete) {
    return integrationError(
      'upstream_error',
      'Форум-Авто вернул неподтверждённую ошибку операции. Данные не использованы.',
      false,
      SUPPLIER_ID,
    );
  }
  return null;
}

export function createForumAdapter(
  options: SupplierAdapterOptions<ForumConfig> = {},
): SupplierAdapter {
  const login = options.config?.login.trim() ?? '';
  const password = options.config?.password ?? '';
  const configured = login.length > 0 && password.length > 0;
  const transport = options.transport;
  const now = options.now ?? defaultNow;
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;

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
          ['FORUM_AUTO_LOGIN', 'FORUM_AUTO_PASSWORD'],
          'Логин и пароль API Форум-Авто не заданы.',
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

      const url = buildUrl(FORUM_ORIGIN, '/v2/listgoods', {
        art: article,
        cross: includeCrosses ? '1' : '0',
        ...(brand === null ? {} : { br: brand }),
        login,
        pass: password,
      });
      const outcome = await fetchJson(transport, {
        url,
        method: 'GET',
        headers: { Accept: 'application/json' },
        timeoutMs,
        idempotent: true,
        supplierId: SUPPLIER_ID,
      });
      if (!outcome.ok) return failedSearch(SUPPLIER_ID, outcome.error);

      const faults = faultCodes(outcome.value);
      const rows = Array.isArray(outcome.value) ? outcome.value : null;
      if (rows === null) {
        const onlyNoResults =
          faults.complete && faults.codes.length > 0 && faults.codes.every((code) => code === '27');
        if (onlyNoResults) return readySearch(SUPPLIER_ID, [], now);
        const failure = faultFailure(faults);
        if (failure !== null) return failedSearch(SUPPLIER_ID, failure);
        return failedSearch(
          SUPPLIER_ID,
          invalidResponse(
            SUPPLIER_ID,
            'Форум-Авто вернул ответ без массива товаров и без понятного набора ошибок.',
            outcome.httpStatus,
          ),
        );
      }

      const offers: Offer[] = [];
      let skipped = 0;
      for (const value of rows) {
        if (!isRecord(value)) {
          return failedSearch(
            SUPPLIER_ID,
            invalidResponse(SUPPLIER_ID, 'Форум-Авто вернул некорректную товарную строку.', outcome.httpStatus),
          );
        }
        const rowArticle = readText(value.art, 512);
        const rowBrand = readText(value.brand, 256);
        if (rowArticle === null || rowBrand === null) {
          return failedSearch(
            SUPPLIER_ID,
            invalidResponse(
              SUPPLIER_ID,
              'Форум-Авто вернул строку без подтверждённых артикула или бренда.',
              outcome.httpStatus,
            ),
          );
        }
        const isOriginal =
          articleIdentity(rowArticle) === articleIdentity(article) &&
          (brand === null || normalizeIdentity(rowBrand) === normalizeIdentity(brand));
        if (!includeCrosses && !isOriginal) continue;

        const hours = parseDaysFromHours(value.h_deliv);
        const days = hours !== null ? hours : parseDays(value.d_deliv);
        const offer = makeOffer({
          supplierId: SUPPLIER_ID,
          brand: rowBrand,
          article: rowArticle,
          name: value.name,
          purchasePriceKopecks: parseKopecks(value.price),
          quantity: parseInteger(value.num),
          deliveryDays: days,
          isOriginal,
        });
        if (offer === null) {
          skipped += 1;
        } else {
          const tid = value.tid === undefined || value.tid === null ? null : String(value.tid);
          offers.push(tid === null ? offer : { ...offer, supplierProductId: tid });
        }
      }

      const candidates = includeCrosses ? rows.length : rows.filter((value) => {
        if (!isRecord(value)) return true;
        const rowArticle = readText(value.art, 512);
        const rowBrand = readText(value.brand, 256);
        if (rowArticle === null || rowBrand === null) return true;
        return (
          articleIdentity(rowArticle) === articleIdentity(article) &&
          (brand === null || normalizeIdentity(rowBrand) === normalizeIdentity(brand))
        );
      }).length;
      if (candidates > 0 && offers.length === 0) {
        return failedSearch(
          SUPPLIER_ID,
          integrationError(
            'invalid_response',
            'Форум-Авто вернул строки без подтверждённых цены, остатка или срока; пустой успех не выдаётся.',
            false,
            SUPPLIER_ID,
          ),
        );
      }
      const warnings = skipped > 0
        ? ['Часть строк Форум-Авто исключена: неподтверждённые цена, остаток или срок.']
        : [];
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
          lineComments: false,
          paymentMethods: false,
        },
        paymentMethods: [] as SupplierOrderContext['paymentMethods'],
        deliveryMethods: [] as SupplierOrderContext['deliveryMethods'],
        addresses: [] as SupplierOrderContext['addresses'],
        organizations: [] as SupplierOrderContext['organizations'],
        warnings: [] as readonly string[],
      };
      if (!configured) {
        return { ...base, status: 'blocked_external', reason: 'Логин и пароль API Форум-Авто не заданы.', missing: ['FORUM_AUTO_LOGIN', 'FORUM_AUTO_PASSWORD'] };
      }
      // Контракт Форум-Авто не отдаёт справочники доставки/оплаты: поля в окне не показываются.
      return { ...base, status: 'ready' };
    },
    async submitOrder(input: SupplierOrderRequest): Promise<SupplierOrderResult> {
      if (!configured) {
        return blockedOrder(SUPPLIER_ID, ['FORUM_AUTO_LOGIN', 'FORUM_AUTO_PASSWORD'], 'Логин и пароль API Форум-Авто не заданы.');
      }
      if (transport === undefined) return failedOrder(SUPPLIER_ID, missingTransportError(SUPPLIER_ID));

      const externalOrderId = String(Date.now());
      const orderIds = new Set<string>();
      for (const line of input.lines) {
        const tid = line.offer.supplierProductId?.trim() ?? '';
        if (tid.length === 0 || line.quantity <= 0) {
          return failedOrder(
            SUPPLIER_ID,
            integrationError(
              'invalid_input',
              `Для позиции «${line.offer.brand} ${line.offer.article}» не подтверждён код товара Форум-Авто.`,
              false,
              SUPPLIER_ID,
            ),
          );
        }
        const url = buildUrl(FORUM_ORIGIN, '/v2/addgoodstoorder', {
          login,
          pass: password,
          tid,
          num: String(line.quantity),
          eid: `${externalOrderId}-${tid}`,
          eoid: externalOrderId,
        });
        const result = await fetchJson(transport, {
          url,
          method: 'GET',
          headers: { Accept: 'application/json' },
          timeoutMs,
          idempotent: false,
          supplierId: SUPPLIER_ID,
        });
        if (!result.ok) return failedOrder(SUPPLIER_ID, result.error);
        const faults = faultCodes(result.value);
        const failure = faultFailure(faults);
        if (failure !== null) return failedOrder(SUPPLIER_ID, failure);

        const record = isRecord(result.value) ? result.value : null;
        const order = record !== null && isRecord(record.order) ? record.order : record;
        const number =
          order === null
            ? null
            : readText(order.id, 64) ?? readText(order.uid, 64) ?? readText(order.number, 64);
        if (number !== null) orderIds.add(number);
      }

      if (orderIds.size === 0) {
        return failedOrder(
          SUPPLIER_ID,
          invalidResponse(SUPPLIER_ID, 'Форум-Авто не подтвердил номер заказа.', 200),
        );
      }

      return { status: 'ready', supplierId: SUPPLIER_ID, externalOrderIds: [...orderIds] };
    },
  };
}