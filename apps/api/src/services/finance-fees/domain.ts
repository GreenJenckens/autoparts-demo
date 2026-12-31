import { PAYMENT_METHODS, type PaymentMethod } from '@autopartsdemo/db';

export const FEE_MAX = BigInt(999_999_999_999);

export type FinanceFeeRefundPolicy = 'retained' | 'proportional';

export interface FinanceFeeTariff {
  readonly configured: boolean;
  /** Процент 0..100, до 4 знаков после запятой; каноническая строка. */
  readonly percent: string;
  /** Фиксированная комиссия за операцию, рубли 2 знака. */
  readonly fixed: string;
  readonly minimum: string;
  /** Комиссия за возврат, рубли 2 знака. */
  readonly refundFixed: string;
  readonly refundPolicy: FinanceFeeRefundPolicy;
}

export interface FinanceFeeDefinition {
  readonly effectiveFrom: string;
  readonly tariffs: Readonly<Record<PaymentMethod, FinanceFeeTariff>>;
}

export function feeMoney(value: bigint | number | string): string {
  const n = BigInt(value);
  const absolute = n < BigInt(0) ? -n : n;

  return `${n < BigInt(0) ? '-' : ''}${absolute / BigInt(100)}.${String(absolute % BigInt(100)).padStart(2, '0')}`;
}

/** Рубли с точностью до копеек → копейки (BigInt), без float. */
export function feeMinor(value: unknown, signed = false): bigint {
  if (
    typeof value !== 'string' ||
    !(signed ? /^-?\d{1,12}(?:[.,]\d{1,2})?$/u : /^\d{1,12}(?:[.,]\d{1,2})?$/u).test(value.trim())
  ) {
    throw new Error('Укажите сумму в рублях с точностью до копеек.');
  }
  const text = value.trim().replace(',', '.');
  const negative = text.startsWith('-');
  const [whole, fraction = ''] = text.replace('-', '').split('.');
  const minor = BigInt(whole ?? '0') * BigInt(100) + BigInt(fraction.padEnd(2, '0'));
  if (minor > FEE_MAX) throw new Error('Сумма комиссии превышает допустимый предел.');

  return negative ? -minor : minor;
}

/** Процент 0..100 до 4 знаков → единицы 1/10000 процента (rate units). */
export function feeRate(value: unknown): bigint {
  if (
    typeof value !== 'string' ||
    !/^(?:100(?:[.,]0{1,4})?|\d{1,2}(?:[.,]\d{1,4})?)$/u.test(value.trim())
  ) {
    throw new Error('Укажите процент от 0 до 100, не более четырёх знаков после запятой.');
  }
  const [whole, fraction = ''] = value.trim().replace(',', '.').split('.');
  const units = BigInt(whole ?? '0') * BigInt(10_000) + BigInt(fraction.padEnd(4, '0'));
  if (units > BigInt(1_000_000)) throw new Error('Процент комиссии не может превышать 100.');

  return units;
}

function assertFeeGross(grossKopecks: bigint): void {
  if (grossKopecks < BigInt(0) || grossKopecks > FEE_MAX) {
    throw new Error('Проверьте сумму расчёта.');
  }
}

/** Комиссия платежа: percent (half-up) + fixed, не меньше minimum; null если тариф выключен. */
export function calculateFinanceFee(grossKopecks: bigint, tariff: FinanceFeeTariff): bigint | null {
  if (!tariff.configured) return null;
  assertFeeGross(grossKopecks);
  const variable = (grossKopecks * feeRate(tariff.percent) + BigInt(500_000)) / BigInt(1_000_000);
  const value = variable + feeMinor(tariff.fixed);
  const minimum = feeMinor(tariff.minimum);
  const fee = value > minimum ? value : minimum;
  if (fee > FEE_MAX) throw new Error('Рассчитанная комиссия превышает допустимый предел.');

  return fee;
}

/**
 * Комиссия возврата: refundFixed − пропорциональный возврат части исходной комиссии.
 * retained — rebate 0 (комиссия удержана); proportional — rebate по доле возвращённой суммы.
 * Возвращается signed BigInt (отрицательное значение = банк возвращает часть комиссии).
 */
export function calculateRefundFee(
  originalFee: bigint | null,
  gross: bigint,
  alreadyRefunded: bigint,
  refund: bigint,
  tariff: FinanceFeeTariff | null,
): bigint | null {
  if (originalFee === null || tariff === null || !tariff.configured) return null;
  if (gross <= BigInt(0) || alreadyRefunded < BigInt(0) || refund <= BigInt(0) || alreadyRefunded + refund > gross) {
    throw new Error('Проверьте сумму возврата комиссии.');
  }
  const rebate =
    tariff.refundPolicy === 'proportional'
      ? (originalFee * (alreadyRefunded + refund) + gross / BigInt(2)) / gross -
        (originalFee * alreadyRefunded + gross / BigInt(2)) / gross
      : BigInt(0);

  return feeMinor(tariff.refundFixed) - rebate;
}

export function defaultFinanceFeeSettings(): FinanceFeeDefinition {
  const tariffs = Object.fromEntries(
    PAYMENT_METHODS.map((method) => [
      method,
      {
        configured: method === 'cash',
        percent: '0',
        fixed: '0.00',
        minimum: '0.00',
        refundPolicy: 'retained' as const,
        refundFixed: '0.00',
      },
    ]),
  ) as Record<PaymentMethod, FinanceFeeTariff>;

  return { effectiveFrom: '1970-01-01', tariffs };
}

/** Строгая дата ГГГГ-ММ-ДД; дата «в Примероград» для occurredAt. */
export function assertFeeDate(value: unknown, field = 'Дата'): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) {
    throw new Error(`${field}: ожидается ГГГГ-ММ-ДД.`);
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new Error(`${field}: указана несуществующая дата.`);
  }

  return value;
}

export function demoCityDate(value: Date): string {
  return new Date(value.getTime() + 6 * 3_600_000).toISOString().slice(0, 10);
}

export function tariffEffectiveAt(occurredAt: Date, effectiveFrom: string): boolean {
  return demoCityDate(occurredAt) >= effectiveFrom;
}

const TARIFF_KEYS = ['configured', 'percent', 'fixed', 'minimum', 'refundPolicy', 'refundFixed'] as const;
const DEFINITION_KEYS = ['effectiveFrom', 'tariffs'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Нормализация definition: все методы обязательны, лишние поля запрещены. */
export function normalizeFinanceFeeSettings(value: unknown): FinanceFeeDefinition {
  if (!isRecord(value) || Object.keys(value).some((key) => !(DEFINITION_KEYS as readonly string[]).includes(key))) {
    throw new Error('Проверьте настройки комиссий.');
  }
  const effectiveFrom = assertFeeDate(value['effectiveFrom'], 'Дата начала действия');
  const rawTariffs = value['tariffs'];

  if (
    !isRecord(rawTariffs) ||
    Object.keys(rawTariffs).length !== PAYMENT_METHODS.length ||
    Object.keys(rawTariffs).some((key) => !(PAYMENT_METHODS as readonly string[]).includes(key))
  ) {
    throw new Error('Укажите тариф для каждого способа оплаты.');
  }

  const tariffs = Object.fromEntries(
    PAYMENT_METHODS.map((method) => {
      const source = rawTariffs[method];

      if (!isRecord(source) || Object.keys(source).some((key) => !(TARIFF_KEYS as readonly string[]).includes(key))) {
        throw new Error('Проверьте состав тарифа.');
      }
      if (
        typeof source['configured'] !== 'boolean' ||
        !['retained', 'proportional'].includes(String(source['refundPolicy']))
      ) {
        throw new Error('Проверьте включение тарифа и правило возврата комиссии.');
      }
      const units = feeRate(source['percent']);
      const whole = units / BigInt(10_000);
      const fraction = String(units % BigInt(10_000)).padStart(4, '0').replace(/0+$/u, '');

      return [
        method,
        {
          configured: source['configured'],
          percent: `${whole}${fraction ? `.${fraction}` : ''}`,
          fixed: feeMoney(feeMinor(source['fixed'])),
          minimum: feeMoney(feeMinor(source['minimum'])),
          refundFixed: feeMoney(feeMinor(source['refundFixed'])),
          refundPolicy: source['refundPolicy'] as FinanceFeeRefundPolicy,
        },
      ];
    }),
  ) as Record<PaymentMethod, FinanceFeeTariff>;

  return { effectiveFrom, tariffs };
}
