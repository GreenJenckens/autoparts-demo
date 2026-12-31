/**
 * Интернет-эквайринг Альфа-Банка (контракт RBS): register.do / getOrderStatusExtended.do / refund.do.
 * Формы отправляются как application/x-www-form-urlencoded; деньги — целые копейки.
 * Валюта в тестовом контуре — 810 (643 шлюз отвергает как «неизвестная валюта»).
 */

import type { HttpTransport } from '../http';

export interface AlfaAcquiringConfig {
  readonly baseUrl: string;
  readonly userName: string;
  readonly password: string;
  /** Код валюты RBS: 810 — рубль. */
  readonly currency?: string;
  readonly timeoutMs?: number;
}

export interface AlfaRegisterInput {
  /** Наш номер заказа (уникальный). */
  readonly orderNumber: string;
  readonly amountKopecks: number;
  readonly returnUrl: string;
  readonly failUrl?: string;
  readonly description?: string;
}

export interface AlfaRegisterResult {
  readonly providerOrderId: string;
  readonly formUrl: string;
}

export type AlfaPaymentStatus = 'paid' | 'pending' | 'failed' | 'refunded';

export interface AlfaStatusResult {
  readonly status: AlfaPaymentStatus;
  /** Сырой OrderStatus RBS (0..6), null если поле не пришло. */
  readonly orderStatus: number | null;
  readonly amountKopecks: number | null;
}

export class AlfaAcquiringError extends Error {
  readonly code: string | null;

  constructor(message: string, code: string | null) {
    super(message);
    this.name = 'AlfaAcquiringError';
    this.code = code;
  }
}

export interface AlfaAcquiringClient {
  register(input: AlfaRegisterInput): Promise<AlfaRegisterResult>;
  status(providerOrderId: string): Promise<AlfaStatusResult>;
  refund(providerOrderId: string, amountKopecks: number): Promise<void>;
}

function formBody(values: Readonly<Record<string, string>>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    params.set(key, value);
  }
  return params.toString();
}

function readRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function readNumber(value: unknown): number | null {
  const numeric = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

/**
 * RBS: 0 — зарегистрирован, 1 — преавторизация, 2 — оплачен (deposited),
 * 3 — реверс, 4 — возврат, 5 — ACS, 6 — отказ.
 */
function mapOrderStatus(orderStatus: number | null): AlfaPaymentStatus {
  if (orderStatus === 2) return 'paid';
  if (orderStatus === 4) return 'refunded';
  if (orderStatus === 3 || orderStatus === 6) return 'failed';
  if (orderStatus === 0 || orderStatus === 1 || orderStatus === 5) return 'pending';
  return 'pending';
}

export function createAlfaAcquiringClient(
  config: AlfaAcquiringConfig,
  transport: HttpTransport,
): AlfaAcquiringClient {
  const base = config.baseUrl.replace(/\/+$/u, '');
  const timeoutMs = config.timeoutMs ?? 20_000;

  async function post(path: string, values: Record<string, string>): Promise<Record<string, unknown>> {
    const outcome = await transport.request({
      url: `${base}/${path}`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: formBody(values),
      timeoutMs,
      idempotent: false,
      maxResponseBytes: 64 * 1024,
    });

    if (outcome.status !== 'ok') {
      throw new AlfaAcquiringError(
        `Шлюз Альфа-Банка недоступен: ${outcome.error.code}`,
        outcome.error.code,
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(outcome.body);
    } catch {
      throw new AlfaAcquiringError('Шлюз Альфа-Банка вернул не-JSON ответ', 'INVALID_RESPONSE');
    }

    const record = readRecord(parsed);
    const errorCode = readNumber(record['errorCode']);

    if (errorCode !== null && errorCode !== 0) {
      throw new AlfaAcquiringError(
        readString(record['errorMessage']) ?? `Ошибка шлюза (${errorCode})`,
        String(errorCode),
      );
    }

    return record;
  }

  return {
    async register(input) {
      if (!Number.isSafeInteger(input.amountKopecks) || input.amountKopecks <= 0) {
        throw new AlfaAcquiringError('Сумма платежа должна быть больше нуля', 'INVALID_AMOUNT');
      }
      const record = await post('register.do', {
        userName: config.userName,
        password: config.password,
        orderNumber: input.orderNumber,
        amount: String(input.amountKopecks),
        currency: config.currency ?? '810',
        returnUrl: input.returnUrl,
        ...(input.failUrl === undefined ? {} : { failUrl: input.failUrl }),
        ...(input.description === undefined ? {} : { description: input.description }),
        language: 'ru',
      });

      const providerOrderId = readString(record['orderId']);
      const formUrl = readString(record['formUrl']);

      if (providerOrderId === null || formUrl === null) {
        throw new AlfaAcquiringError('Шлюз не вернул orderId/formUrl', 'INVALID_RESPONSE');
      }

      return { providerOrderId, formUrl };
    },

    async status(providerOrderId) {
      const record = await post('getOrderStatusExtended.do', {
        userName: config.userName,
        password: config.password,
        orderId: providerOrderId,
      });

      // Боевой шлюз отдаёт `orderStatus` строчными, старый — `OrderStatus`.
      const orderStatus = readNumber(record['orderStatus'] ?? record['OrderStatus']);
      const amount = readNumber(record['amount']);

      return {
        status: mapOrderStatus(orderStatus),
        orderStatus,
        amountKopecks: amount === null ? null : Math.round(amount),
      };
    },

    async refund(providerOrderId, amountKopecks) {
      if (!Number.isSafeInteger(amountKopecks) || amountKopecks <= 0) {
        throw new AlfaAcquiringError('Сумма возврата должна быть больше нуля', 'INVALID_AMOUNT');
      }
      await post('refund.do', {
        userName: config.userName,
        password: config.password,
        orderId: providerOrderId,
        amount: String(amountKopecks),
      });
    },
  };
}
