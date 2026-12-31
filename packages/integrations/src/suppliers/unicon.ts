/**
 * Юником: поиск по API-ключу либо логину/паролю личного кабинета.
 * Контракт источника: GET /api/v2.1/search.json (term), ответ `goods[]`,
 * складские предложения — `deposit_storages[]`. Валюта контракта — RUB.
 * Без ключей/логина — blocked_external; фиктивный успех запрещён.
 */

import type { Offer, SupplierAdapter, SupplierCapabilities } from '../types';
import {
  articleIdentity,
  blockedSearch,
  buildUrl,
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
  parseInteger,
  parseKopecks,
  readArray,
  readText,
  readySearch,
  type SupplierAdapterOptions,
} from './shared';

export interface UniconConfig {
  readonly apiKey?: string;
  readonly login?: string;
  readonly password?: string;
}

export const UNICOM_ORIGIN = 'https://uniqom.ru';
const SUPPLIER_ID = 'unicon' as const;
const TITLE = 'Юником';
const CAPABILITIES: SupplierCapabilities = {
  articleSearch: true,
  // У Юником нет поддерживаемого режима кроссов поставщика.
  analogSearch: false,
  submitOrder: false,
};
const TIMEOUT_MS = 10_000;

export function createUniconAdapter(
  options: SupplierAdapterOptions<UniconConfig> = {},
): SupplierAdapter {
  const apiKey = options.config?.apiKey?.trim() ?? '';
  const login = options.config?.login?.trim() ?? '';
  const password = options.config?.password ?? '';
  const hasLogin = login.length > 0 && password.length > 0;
  const configured = apiKey.length > 0 || hasLogin;
  const missing: string[] = [];
  if (apiKey.length === 0) {
    if (login.length === 0 && password.length === 0) missing.push('UNICOM_API_KEY');
    if (login.length === 0) missing.push('UNICOM_LOGIN');
    if (password.length === 0) missing.push('UNICOM_PASSWORD');
  }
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
          missing,
          'Нет ни ключа API, ни логина с паролем личного кабинета Юником.',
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

      const url = buildUrl(UNICOM_ORIGIN, '/api/v2.1/search.json', {
        term: article,
        ...(apiKey.length > 0
          ? { api_key: apiKey }
          : { login, password }),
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

      const root = isRecord(outcome.value) ? outcome.value : null;
      const goods = root === null ? null : readArray(root.goods);
      if (root === null || goods === null) {
        return failedSearch(
          SUPPLIER_ID,
          invalidResponse(SUPPLIER_ID, 'Юником вернул ответ без ожидаемого массива goods.', outcome.httpStatus),
        );
      }
      if (root.error !== undefined && root.error !== null && root.error !== false) {
        return failedSearch(
          SUPPLIER_ID,
          integrationError(
            'upstream_error',
            'Юником сообщил об ошибке операции. Проверьте доступ и разрешённый исходящий IP.',
            true,
            SUPPLIER_ID,
            { httpStatus: outcome.httpStatus },
          ),
        );
      }

      const offers: Offer[] = [];
      let skipped = 0;
      for (const value of goods) {
        if (!isRecord(value)) {
          return failedSearch(
            SUPPLIER_ID,
            invalidResponse(SUPPLIER_ID, 'Юником вернул некорректную товарную строку.', outcome.httpStatus),
          );
        }
        const rowArticle = readText(value.article_code, 512);
        const rowBrand = readText(value.brand, 256);
        const storages = readArray(value.deposit_storages);
        if (rowArticle === null || rowBrand === null || storages === null) {
          return failedSearch(
            SUPPLIER_ID,
            invalidResponse(
              SUPPLIER_ID,
              'Юником вернул товар без подтверждённых артикула, бренда или складских предложений.',
              outcome.httpStatus,
            ),
          );
        }
        if (brand !== null && normalizeIdentity(rowBrand) !== normalizeIdentity(brand)) continue;
        const isOriginal = articleIdentity(rowArticle) === articleIdentity(article);
        for (const storageValue of storages) {
          if (!isRecord(storageValue)) {
            return failedSearch(
              SUPPLIER_ID,
              invalidResponse(SUPPLIER_ID, 'Юником вернул склад без исходных данных.', outcome.httpStatus),
            );
          }
          const name = readText(storageValue.header) ?? readText(storageValue.name) ?? readText(value.header) ?? '';
          const offer = makeOffer({
            supplierId: SUPPLIER_ID,
            brand: rowBrand,
            article: rowArticle,
            name,
            purchasePriceKopecks: parseKopecks(storageValue.price),
            quantity: parseInteger(storageValue.deposit),
            deliveryDays: parseDays(storageValue.days),
            isOriginal,
          });
          if (offer === null) {
            skipped += 1;
          } else {
            offers.push(offer);
          }
        }
      }

      if (goods.length > 0 && offers.length === 0) {
        return failedSearch(
          SUPPLIER_ID,
          integrationError(
            'invalid_response',
            'Юником вернул товары без подтверждённых цены, остатка или срока; пустой успех не выдаётся.',
            false,
            SUPPLIER_ID,
          ),
        );
      }
      const warnings = skipped > 0
        ? ['Часть складских предложений Юником исключена: неподтверждённые цена, остаток или срок.']
        : [];
      return readySearch(SUPPLIER_ID, offers, now, { warnings });
    },
  };
}
