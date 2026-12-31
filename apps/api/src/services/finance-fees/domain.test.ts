import { describe, expect, it } from 'vitest';

import {
  FEE_MAX,
  assertFeeDate,
  calculateFinanceFee,
  calculateRefundFee,
  defaultFinanceFeeSettings,
  feeMinor,
  feeMoney,
  feeRate,
  normalizeFinanceFeeSettings,
  type FinanceFeeTariff,
} from './domain.js';

const free: FinanceFeeTariff = {
  configured: true,
  percent: '0',
  fixed: '0.00',
  minimum: '0.00',
  refundFixed: '0.00',
  refundPolicy: 'retained',
};

describe('10J1 fee arithmetic (BigInt, без float)', () => {
  it('half-up и точность до копейки/4 знаков процента', () => {
    expect(calculateFinanceFee(1n, { ...free, percent: '50' })).toBe(1n);
    expect(calculateFinanceFee(10_000n, { ...free, percent: '2', fixed: '1.00', minimum: '5.00' })).toBe(500n);
    expect(calculateFinanceFee(FEE_MAX, { ...free, percent: '100' })).toBe(FEE_MAX);
    expect(calculateFinanceFee(999n, { ...free, configured: false })).toBeNull();
    expect(() => feeRate('100.0001')).toThrow();
    expect(() => feeMinor('1.001')).toThrow();
    expect(feeMoney(123_456n)).toBe('1234.56');
    expect(feeMinor('1234,56')).toBe(123_456n);
  });

  it('refund retained/proportional, сумма частей rebate сходится', () => {
    const proportional: FinanceFeeTariff = { ...free, refundPolicy: 'proportional' };
    const parts = [
      calculateRefundFee(1n, 3n, 0n, 1n, proportional),
      calculateRefundFee(1n, 3n, 1n, 1n, proportional),
      calculateRefundFee(1n, 3n, 2n, 1n, proportional),
    ];
    expect(parts).toEqual([0n, -1n, 0n]);
    expect(parts.reduce<bigint>((sum, value) => sum + (value ?? 0n), 0n)).toBe(-1n);
    expect(calculateRefundFee(500n, 1000n, 0n, 500n, { ...free, refundFixed: '0.25' })).toBe(25n);
    expect(calculateRefundFee(null, 1000n, 0n, 500n, free)).toBeNull();
    expect(() => calculateRefundFee(500n, 1000n, 600n, 500n, free)).toThrow();
  });

  it('даты, нормализация и default', () => {
    expect(assertFeeDate('2026-11-08')).toBe('2026-11-08');
    expect(() => assertFeeDate('2026-02-30')).toThrow();

    const defaults = defaultFinanceFeeSettings();
    expect(defaults.effectiveFrom).toBe('1970-01-01');
    expect(defaults.tariffs.cash.configured).toBe(true);
    expect(defaults.tariffs.terminal_card.configured).toBe(false);

    const normalized = normalizeFinanceFeeSettings({
      effectiveFrom: '2026-01-01',
      tariffs: Object.fromEntries(
        Object.entries(defaults.tariffs).map(([method, tariff]) => [
          method,
          method === 'bank_transfer'
            ? { ...tariff, configured: true, percent: '2,5', fixed: '1', minimum: '0' }
            : tariff,
        ]),
      ),
    });
    expect(normalized.tariffs.bank_transfer.percent).toBe('2.5');
    expect(normalized.tariffs.bank_transfer.fixed).toBe('1.00');
    expect(() =>
      normalizeFinanceFeeSettings({ effectiveFrom: '2026-01-01', tariffs: { cash: free } }),
    ).toThrow();
  });
});
