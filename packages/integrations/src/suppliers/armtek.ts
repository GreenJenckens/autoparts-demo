/**
 * АРМТЕК: REST-поиск `POST /api/ws_search/search?format=json`.
 *
 * Контракт источника (ws.armtek.ru, ver. 1.1.7):
 * - авторизация — HTTP Basic (логин и пароль API);
 * - обязательные параметры: `VKORG` (сбытовая организация) и `KUNNR_RG`
 *   (покупатель), значения выдаёт сервис структуры клиента;
 * - `QUERY_TYPE`: 1 — без аналогов, 2 — с аналогами;
 * - ответ: `{ STATUS, MESSAGES[], RESP: { ARRAY[] } }`; в строке `PIN`, `BRAND`,
 *   `NAME`, `PRICE`, `RVALUE`, `WAERS`, `DLVDT`/`WRNTDT`, `ANALOG`.
 *
 * Правила наши: цена только в рублях (курс не выдумываем), неподтверждённые
 * цена/остаток/срок не превращаются в ноль — строка исключается. Без ключей и
 * без обязательного контекста клиента источник честно `blocked_external`.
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

export interface ArmtekConfig {
  /** Логин API (Basic Authentication). */
  readonly login: string;
  /** Пароль API (Basic Authentication). */
  readonly password: string;
  /** Сбытовая организация клиента (VKORG), например `4000`. */
  readonly vkorg: string;
  /** Покупатель (KUNNR_RG) из сервиса структуры клиента. */
  readonly kunnrRg: string;
  /** Адрес доставки или пункт выдачи (KUNNR_ZA). */
  readonly kunnrZa?: string;
  /** `1` — самовывоз, `0` — доставка. */
  readonly incoterms?: string;
  /** Номер договора (VBELN). */
  readonly vbeln?: string;
  /** Легковая/грузовая программа: LP, GP или пусто. */
  readonly program?: string;
}

export const ARMTEK_ORIGIN = 'https://ws.armtek.ru';
export const ARMTEK_SEARCH_ENDPOINT = `${ARMTEK_ORIGIN}/api/ws_search/search`;
const SUPPLIER_ID = 'armtek' as const;
const TITLE = 'АРМТЕК';
const CAPABILITIES: SupplierCapabilities = {
  articleSearch: true,
  analogSearch: true,
  submitOrder: true,
};
const TIMEOUT_MS = 15_000;
const RUB = 'RUB';

/** `YYYYMMDDHHMMSS` → дата; иначе null. */
export function parseArmtekDateTime(value: unknown): Date | null {
  const text = readText(value, 20);
  if (text === null || !/^\d{14}$/u.test(text)) return null;
  const year = Number(text.slice(0, 4));
  const month = Number(text.slice(4, 6));
  const day = Number(text.slice(6, 8));
  const hour = Number(text.slice(8, 10));
  const minute = Number(text.slice(10, 12));
  const second = Number(text.slice(12, 14));
  const date = new Date(year, month - 1, day, hour, minute, second);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Срок доставки в целых сутках от `now`; прошедшая дата — 0 суток. */
export function armtekDeliveryDays(row: Record<string, unknown>, now: Date): number | null {
  const expected = parseArmtekDateTime(row.DLVDT) ?? parseArmtekDateTime(row.WRNTDT);
  if (expected === null) return null;
  const diff = expected.getTime() - now.getTime();
  if (diff <= 0) return 0;
  return Math.ceil(diff / 86_400_000);
}

function messageFailure(messages: readonly unknown[]): ReturnType<typeof integrationError> | null {
  let critical = false;
  for (const raw of messages) {
    if (!isRecord(raw)) return invalidResponse(SUPPLIER_ID, 'АРМТЕК вернул сообщение неподдерживаемой структуры.');
    const type = readText(raw.TYPE, 2);
    if (type === 'A' || type === 'E') critical = true;
  }
  if (!critical) return null;
  return integrationError(
    'upstream_error',
    'АРМТЕК сообщил об ошибке операции. Данные не использованы.',
    false,
    SUPPLIER_ID,
  );
}

export function createArmtekAdapter(
  options: SupplierAdapterOptions<ArmtekConfig> = {},
): SupplierAdapter {
  const login = options.config?.login.trim() ?? '';
  const password = options.config?.password ?? '';
  const vkorg = options.config?.vkorg.trim() ?? '';
  const kunnrRg = options.config?.kunnrRg.trim() ?? '';
  const kunnrZa = options.config?.kunnrZa?.trim() ?? '';
  const incoterms = options.config?.incoterms?.trim() ?? '';
  const vbeln = options.config?.vbeln?.trim() ?? '';
  const program = options.config?.program?.trim() ?? '';

  const credentialsReady = login.length > 0 && password.length > 0;
  const contextReady = vkorg.length > 0 && kunnrRg.length > 0;
  const configured = credentialsReady && contextReady;
  const transport = options.transport;
  const now = options.now ?? defaultNow;
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;

  const missing: string[] = [];
  if (login.length === 0 || password.length === 0) {
    missing.push('ARMTEK_LOGIN', 'ARMTEK_PASSWORD');
  }
  if (vkorg.length === 0) missing.push('ARMTEK_VKORG');
  if (kunnrRg.length === 0) missing.push('ARMTEK_KUNNR_RG');

  function authorization(): string {
    return `Basic ${Buffer.from(`${login}:${password}`, 'utf8').toString('base64')}`;
  }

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
          'Логин/пароль API АРМТЕК или контекст клиента (VKORG/KUNNR_RG) не заданы.',
        );
      }
      if (transport === undefined) {
        return failedSearch(SUPPLIER_ID, missingTransportError(SUPPLIER_ID));
      }
      const article = readText(input.article, 40);
      if (article === null) {
        return failedSearch(
          SUPPLIER_ID,
          integrationError('invalid_input', 'Укажите артикул длиной до 40 символов.', false, SUPPLIER_ID),
        );
      }
      const brand = readText(input.brand, 18);
      const includeAnalog = input.exactOnly === false;

      const form = new URLSearchParams();
      form.set('VKORG', vkorg);
      form.set('KUNNR_RG', kunnrRg);
      form.set('PIN', article);
      if (brand !== null) form.set('BRAND', brand);
      form.set('QUERY_TYPE', includeAnalog ? '2' : '1');
      if (kunnrZa.length > 0) form.set('KUNNR_ZA', kunnrZa);
      if (incoterms.length > 0) form.set('INCOTERMS', incoterms);
      if (vbeln.length > 0) form.set('VBELN', vbeln);
      if (program.length > 0) form.set('PROGRAM', program);

      const outcome = await fetchJson(transport, {
        url: `${ARMTEK_SEARCH_ENDPOINT}?format=json`,
        method: 'POST',
        headers: {
          Authorization: authorization(),
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: form.toString(),
        timeoutMs,
        // Поиск — чтение, повтор безопасен.
        idempotent: true,
        supplierId: SUPPLIER_ID,
      });
      if (!outcome.ok) return failedSearch(SUPPLIER_ID, outcome.error);

      const root = isRecord(outcome.value) ? outcome.value : null;
      if (root === null) {
        return failedSearch(
          SUPPLIER_ID,
          invalidResponse(SUPPLIER_ID, 'АРМТЕК вернул ответ, который не является объектом.', outcome.httpStatus),
        );
      }

      const messages = readArray(root.MESSAGES) ?? [];
      const failure = messageFailure(messages);
      if (failure !== null) return failedSearch(SUPPLIER_ID, failure);

      const status = parseInteger(root.STATUS);
      if (status !== null && status !== 200) {
        const code =
          status === 401
            ? 'auth'
            : status === 403
              ? 'access_denied'
              : status === 429
                ? 'rate_limited'
                : status >= 500
                  ? 'upstream_error'
                  : 'http_error';
        return failedSearch(
          SUPPLIER_ID,
          integrationError(
            code,
            `АРМТЕК вернул статус ${status}${code === 'auth' ? ': проверьте логин и пароль API' : ''}.`,
            status >= 500,
            SUPPLIER_ID,
            { httpStatus: status },
          ),
        );
      }

      const resp = isRecord(root.RESP) ? root.RESP : root;
      const rawRows = readArray(resp.ARRAY);
      if (rawRows === null) {
        // Пустая таблица не документирована как обязательная: STATUS 200 без
        // ARRAY означает «ничего не найдено», а не повреждённый ответ.
        if (root.ARRAY === undefined) return readySearch(SUPPLIER_ID, [], now);
        return failedSearch(
          SUPPLIER_ID,
          invalidResponse(SUPPLIER_ID, 'АРМТЕК вернул ARRAY неподдерживаемой структуры.', outcome.httpStatus),
        );
      }

      const fetchedAt = now().getTime();
      const offers: Offer[] = [];
      let skipped = 0;
      for (const value of rawRows) {
        if (!isRecord(value)) {
          return failedSearch(
            SUPPLIER_ID,
            invalidResponse(SUPPLIER_ID, 'АРМТЕК вернул некорректную товарную строку.', outcome.httpStatus),
          );
        }
        const currency = readText(value.WAERS, 4);
        if (currency !== null && currency.toUpperCase() !== RUB) {
          skipped += 1;
          continue;
        }
        const rowArticle = readText(value.PIN, 512);
        const rowBrand = readText(value.BRAND, 256);
        if (rowArticle === null || rowBrand === null) {
          return failedSearch(
            SUPPLIER_ID,
            invalidResponse(
              SUPPLIER_ID,
              'АРМТЕК вернул строку без подтверждённых артикула или бренда.',
              outcome.httpStatus,
            ),
          );
        }
        const deliveryDays = armtekDeliveryDays(value, new Date(fetchedAt));
        if (deliveryDays === null) {
          skipped += 1;
          continue;
        }
        const analogFlag = readText(value.ANALOG, 1) === '1';
        const isOriginal =
          !analogFlag &&
          articleIdentity(rowArticle) === articleIdentity(article) &&
          (brand === null || articleIdentity(rowBrand) === articleIdentity(brand));
        if (!includeAnalog && !isOriginal) continue;

        const offer = makeOffer({
          supplierId: SUPPLIER_ID,
          brand: rowBrand,
          article: rowArticle,
          name: value.NAME,
          purchasePriceKopecks: parseKopecks(value.PRICE),
          quantity: parseInteger(value.RVALUE),
          deliveryDays,
          isOriginal,
        });
        if (offer === null) {
          skipped += 1;
        } else {
          const keyzak = readText(value.KEYZAK, 32);
          offers.push(keyzak === null ? offer : { ...offer, warehouseId: keyzak });
        }
      }

      const warnings: string[] = [];
      if (skipped > 0) {
        warnings.push('Часть строк АРМТЕК исключена: валюта не RUB, неподтверждённые цена, остаток или срок.');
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
          partialDelivery: true,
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
        return {
          ...base,
          status: 'blocked_external',
          reason: 'Логин/пароль API АРМТЕК или VKORG/KUNNR_RG не заданы.',
          missing,
        };
      }
      if (transport === undefined) return { ...base, status: 'error', reason: 'Транспорт не передан.' };

      const result = await fetchJson(transport, {
        url: `${ARMTEK_ORIGIN}/api/ws_user/getUserInfo?format=json`,
        method: 'POST',
        headers: {
          Authorization: authorization(),
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ VKORG: vkorg, STRUCTURE: '1' }),
        timeoutMs,
        idempotent: true,
        supplierId: SUPPLIER_ID,
      });
      if (!result.ok) return { ...base, status: 'error', reason: result.error.message };

      const root = isRecord(result.value) ? result.value : null;
      const resp = root === null ? null : isRecord(root.RESP) ? root.RESP : root;
      const structure = resp === null ? null : Array.isArray(resp) ? resp : (readArray(resp.STRUCTURE) ?? readArray(resp.structure));
      if (structure === null) {
        return { ...base, status: 'error', reason: 'АРМТЕК не вернул структуру клиента.' };
      }

      const addresses: Array<SupplierOrderContext['addresses'][number]> = [];
      const organizations: Array<SupplierOrderContext['organizations'][number]> = [];
      for (const row of structure) {
        if (!isRecord(row)) continue;
        const rgRows = readArray(row.RG_TAB) ?? [];
        for (const rg of rgRows) {
          if (!isRecord(rg)) continue;
          for (const za of readArray(rg.ZA_TAB) ?? []) {
            if (!isRecord(za)) continue;
            const id = readText(za.KUNNR, 32);
            if (id === null) continue;
            addresses.push({ id, title: readText(za.ADRESS, 256) ?? readText(za.FNAME, 256) ?? id, deliveryIds: ['0'] });
          }
          for (const exw of readArray(rg.EXW_TAB) ?? []) {
            if (!isRecord(exw)) continue;
            const id = readText(exw.ID, 32);
            if (id === null) continue;
            addresses.push({ id, title: readText(exw.NAME, 256) ?? id, deliveryIds: ['1'] });
          }
          for (const contract of readArray(rg.DOGOVOR_TAB) ?? []) {
            if (!isRecord(contract)) continue;
            const id = readText(contract.VBELN, 32);
            if (id === null) continue;
            organizations.push({
              id,
              title: readText(contract.BSTKD, 256) ?? readText(contract.BSTKDT, 256) ?? id,
            });
          }
        }
      }

      return {
        ...base,
        status: 'ready',
        addresses,
        organizations,
        deliveryMethods: [
          { id: '0', title: 'Доставка' },
          { id: '1', title: 'Самовывоз' },
        ],
      };
    },
    async submitOrder(input: SupplierOrderRequest): Promise<SupplierOrderResult> {
      if (!configured) {
        return blockedOrder(SUPPLIER_ID, missing, 'Логин/пароль API АРМТЕК или VKORG/KUNNR_RG не заданы.');
      }
      if (transport === undefined) return failedOrder(SUPPLIER_ID, missingTransportError(SUPPLIER_ID));

      const items: Record<string, unknown>[] = [];
      for (const line of input.lines) {
        const warehouse = line.warehouseId?.trim() ?? '';
        if (warehouse.length === 0 || line.quantity <= 0) {
          return failedOrder(
            SUPPLIER_ID,
            integrationError(
              'invalid_input',
              `Для позиции «${line.offer.brand} ${line.offer.article}» не подтверждён склад АРМТЕК.`,
              false,
              SUPPLIER_ID,
            ),
          );
        }
        items.push({
          PIN: line.offer.article,
          BRAND: line.offer.brand,
          KWMENG: line.quantity,
          KEYZAK: warehouse,
          COMPL_DLV: input.deliveryParts === true ? '0' : '1',
          ...(line.comment === undefined ? {} : { COMMENT: line.comment }),
        });
      }

      const requisiteId = input.requisiteId?.trim() ?? '';
      const result = await fetchJson(transport, {
        url: `${ARMTEK_ORIGIN}/api/ws_order/createOrder?format=json`,
        method: 'POST',
        headers: {
          Authorization: authorization(),
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          VKORG: vkorg,
          KUNRG: kunnrRg,
          ...(input.addressId === undefined || input.addressId.length === 0 ? {} : { KUNZA: input.addressId }),
          INCOTERMS: input.deliveryId === '1' ? '1' : '0',
          ...(requisiteId.length === 0 ? {} : { VBELN: requisiteId }),
          DBTYP: '3',
          ...(input.comment === undefined ? {} : { TEXT_ORD: input.comment }),
          ITEMS: items,
        }),
        timeoutMs,
        idempotent: false,
        supplierId: SUPPLIER_ID,
      });
      if (!result.ok) return failedOrder(SUPPLIER_ID, result.error);

      const root = isRecord(result.value) ? result.value : null;
      const resp = root === null ? null : isRecord(root.RESP) ? root.RESP : root;
      const rows = resp === null ? null : readArray(resp.ITEMS) ?? readArray(resp.items);
      if (rows === null) {
        return failedOrder(
          SUPPLIER_ID,
          invalidResponse(SUPPLIER_ID, 'АРМТЕК не вернул результат заказа.', result.httpStatus),
        );
      }

      const orderIds = new Set<string>();
      for (const row of rows) {
        if (!isRecord(row)) continue;
        for (const distribution of readArray(row.RESULT) ?? []) {
          if (!isRecord(distribution)) continue;
          const number = readText(distribution.VBELN, 32);
          if (number !== null) orderIds.add(number);
        }
      }

      if (orderIds.size === 0) {
        return failedOrder(
          SUPPLIER_ID,
          integrationError(
            'upstream_error',
            'АРМТЕК не подтвердил создание заказа (нет номеров в RESULT).',
            false,
            SUPPLIER_ID,
          ),
        );
      }

      return { status: 'ready', supplierId: SUPPLIER_ID, externalOrderIds: [...orderIds] };
    },
  };
}