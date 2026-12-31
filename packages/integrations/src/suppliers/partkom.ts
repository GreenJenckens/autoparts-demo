/**
 * ПартКом: REST v3, Basic-авторизация логином и паролем.
 * Поиск: GET /engine/api/v3/search/parts?number=...
 * Две учётки: магазин и СТО — разные id и подписи, данные не смешиваются.
 */

import type { Offer, SupplierAdapter, SupplierCapabilities, SupplierId } from '../types';
import {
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
  parseInteger,
  parseKopecks,
  readText,
  readySearch,
  type SupplierAdapterOptions,
} from './shared';

export interface PartkomConfig {
  readonly login: string;
  readonly password: string;
}

export const PARTKOM_ORIGIN = 'https://b2b.part-kom.ru';
const CAPABILITIES: SupplierCapabilities = {
  articleSearch: true,
  analogSearch: true,
  submitOrder: true,
};
const TIMEOUT_MS = 15_000;

function basicAuth(login: string, password: string): string {
  return `Basic ${Buffer.from(`${login}:${password}`, 'utf8').toString('base64')}`;
}

function isOriginalGroup(value: unknown): boolean {
  const group = readText(value, 64);
  return group === null || group.toLowerCase() === 'original';
}

function responseRows(value: unknown): readonly unknown[] | null {
  if (Array.isArray(value)) return value;
  if (isRecord(value) && Object.keys(value).length > 0) return Object.values(value);
  return null;
}

export interface PartkomIdentity {
  readonly id: SupplierId;
  readonly title: string;
}

export function createPartkomAdapter(
  options: SupplierAdapterOptions<PartkomConfig> = {},
  identity: PartkomIdentity = { id: 'partkom', title: 'ПартКом (пример A)' },
): SupplierAdapter {
  const login = options.config?.login.trim() ?? '';
  const password = options.config?.password ?? '';
  const missing: string[] = [];
  if (login.length === 0) missing.push('PARTKOM_LOGIN');
  if (password.length === 0) missing.push('PARTKOM_PASSWORD');
  const transport = options.transport;
  const now = options.now ?? defaultNow;
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;

  return {
    id: identity.id,
    title: identity.title,
    capabilities: CAPABILITIES,

    status() {
      if (missing.length > 0) return 'blocked_external';
      return transport === undefined ? 'error' : 'ready';
    },

    async searchByArticle(input) {
      if (missing.length > 0) {
        return blockedSearch(identity.id, missing, `${identity.title}: не указаны логин и пароль REST API.`);
      }
      if (transport === undefined) {
        return failedSearch(identity.id, missingTransportError(identity.id));
      }

      const article = readText(input.article, 128);
      if (article === null) {
        return failedSearch(
          identity.id,
          integrationError('invalid_input', 'Укажите артикул длиной до 128 символов.', false, identity.id),
        );
      }

      const url = buildUrl(PARTKOM_ORIGIN, '/engine/api/v3/search/parts', {
        number: article,
        find_substitutes: '1',
      });

      const outcome = await fetchJson(transport, {
        url,
        method: 'GET',
        headers: {
          Authorization: basicAuth(login, password),
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        timeoutMs,
        idempotent: true,
        supplierId: identity.id,
      });

      if (!outcome.ok) return failedSearch(identity.id, outcome.error);

      const rows = responseRows(outcome.value);
      if (rows === null) {
        return failedSearch(
          identity.id,
          invalidResponse(identity.id, 'ПартКом вернул ответ без списка предложений.', outcome.httpStatus),
        );
      }

      const offers: Offer[] = [];
      for (const raw of rows) {
        if (!isRecord(raw)) continue;
        const warehouseId = readText(raw['placementId'], 120) ?? readText(raw['placement'], 120);
        const offer = makeOffer({
          supplierId: identity.id,
          brand: raw['maker'],
          article: raw['number'],
          name: raw['description'],
          purchasePriceKopecks: parseKopecks(raw['price']),
          quantity: parseInteger(raw['quantity']) ?? 0,
          deliveryDays: parseInteger(raw['expectedDays']) ?? 0,
          isOriginal: isOriginalGroup(raw['detailGroup']),
        });
        if (offer === null) continue;
        const makerId = raw['makerId'];
        const providerId = raw['providerId'];
        const minOrder = raw['minQuantity'];
        offers.push({
          ...offer,
          ...(warehouseId === null ? {} : { warehouseId }),
          supplierMeta: { makerId, providerId, minOrder, priceRub: raw['price'], placementId: warehouseId },
        });
      }

      return readySearch(identity.id, offers, now);
    },

    async submitOrder(input) {
      if (missing.length > 0) {
        return blockedOrder(identity.id, missing, `${identity.title}: не указаны логин и пароль REST API.`);
      }
      if (transport === undefined) {
        return failedOrder(identity.id, missingTransportError(identity.id));
      }

      const orderItems: Record<string, unknown>[] = [];
      for (const line of input.lines) {
        const meta = line.offer.supplierMeta ?? {};
        const makerId = meta['makerId'];
        const providerId = meta['providerId'];
        if (typeof makerId !== 'number' || typeof providerId !== 'number' || line.quantity <= 0) {
          return failedOrder(
            identity.id,
            integrationError(
              'invalid_input',
              `Для позиции «${line.offer.brand} ${line.offer.article}» нет makerId/providerId ПартКома.`,
              false,
              identity.id,
            ),
          );
        }
        orderItems.push({
          detailNum: line.offer.article,
          makerId,
          description: line.offer.name,
          price: line.offer.purchasePriceKopecks / 100,
          providerId,
          quantity: line.quantity,
          comment: line.comment ?? '',
          reference: input.requestId,
          customerPickup: true,
          reorderAgreement: false,
          ...(typeof meta['minOrder'] === 'number' ? { minOrder: meta['minOrder'] } : {}),
        });
      }

      const outcome = await fetchJson(transport, {
        url: `${PARTKOM_ORIGIN}/engine/api/v3/order`,
        method: 'POST',
        headers: {
          Authorization: basicAuth(login, password),
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          flagTest: false,
          returnOnSuccess: true,
          generateReference: false,
          orderItems,
        }),
        timeoutMs,
        idempotent: false,
        supplierId: identity.id,
      });

      if (!outcome.ok) return failedOrder(identity.id, outcome.error);

      const rows = Array.isArray(outcome.value) ? outcome.value : [];
      if (rows.length > 0) {
        return failedOrder(
          identity.id,
          integrationError(
            'invalid_input',
            'ПартКом вернул ошибки по позициям заказа — проверьте цены и наличие.',
            false,
            identity.id,
          ),
        );
      }

      return { status: 'ready', supplierId: identity.id, externalOrderIds: [input.requestId] };
    },
  };
}
