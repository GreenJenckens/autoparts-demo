import { describe, expect, it } from 'vitest';

import { calculateRetail, halfUpDiv, roundUpKopecks } from './price.js';
import { SITE_RETAIL_MARKUP_BP, siteRetailKopecks } from './site-offers.js';

describe('halfUpDiv', () => {
  it('округляет half-up: 2.5 → 3, -2.5 → -3, 2.4 → 2', () => {
    expect(halfUpDiv(5, 2)).toBe(3);
    expect(halfUpDiv(-5, 2)).toBe(-3);
    expect(halfUpDiv(1, 3)).toBe(0);
    expect(halfUpDiv(2, 3)).toBe(1);
    expect(halfUpDiv(10_000, 10_000)).toBe(1);
  });

  it('отклоняет нецелые и неположительный знаменатель', () => {
    expect(() => halfUpDiv(1.5, 2)).toThrowError(RangeError);
    expect(() => halfUpDiv(1, 0)).toThrowError(RangeError);
  });
});

describe('roundUpKopecks', () => {
  it('none возвращает значение как есть', () => {
    expect(roundUpKopecks(12_345, 'none')).toBe(12_345);
    expect(roundUpKopecks(0, 'none')).toBe(0);
  });

  it('up_1 округляет вверх до 1 ₽ (100 коп.)', () => {
    expect(roundUpKopecks(12_345, 'up_1')).toBe(12_400);
    expect(roundUpKopecks(12_300, 'up_1')).toBe(12_300);
    expect(roundUpKopecks(101, 'up_1')).toBe(200);
    expect(roundUpKopecks(1, 'up_1')).toBe(100);
  });

  it('up_10 округляет вверх до 10 ₽ (1 000 коп.)', () => {
    expect(roundUpKopecks(12_345, 'up_10')).toBe(13_000);
    expect(roundUpKopecks(12_000, 'up_10')).toBe(12_000);
  });

  it('up_100 округляет вверх до 100 ₽ (10 000 коп.) — границы контракта', () => {
    expect(roundUpKopecks(12_345, 'up_100')).toBe(20_000);
    expect(roundUpKopecks(10_000, 'up_100')).toBe(10_000);
    expect(roundUpKopecks(10_001, 'up_100')).toBe(20_000);
    expect(roundUpKopecks(0, 'up_100')).toBe(0);
  });

  it('отклоняет дробные копейки', () => {
    expect(() => roundUpKopecks(100.5, 'up_1')).toThrowError(RangeError);
  });
});

describe('calculateRetail', () => {
  it('нулевая наценка без надбавки и округления = закупка', () => {
    expect(
      calculateRetail({ purchasePriceKopecks: 10_000, markupBp: 0, fixedKopecks: 0, rounding: 'none' }),
    ).toEqual({ retailPriceKopecks: 10_000, marginKopecks: 0, marginPercentBp: 0 });
  });

  it('наценка 25%: marginPercentBp считается от закупки', () => {
    expect(
      calculateRetail({ purchasePriceKopecks: 10_000, markupBp: 2_500, fixedKopecks: 0, rounding: 'none' }),
    ).toEqual({ retailPriceKopecks: 12_500, marginKopecks: 2_500, marginPercentBp: 2_500 });
  });

  it('дефолтная наценка 14%: 5638,00 ₽ → 6427,32 ₽, маржа 789,32 ₽ (1400 bp)', () => {
    expect(
      calculateRetail({ purchasePriceKopecks: 563_800, markupBp: 1_400, fixedKopecks: 0, rounding: 'none' }),
    ).toEqual({ retailPriceKopecks: 642_732, marginKopecks: 78_932, marginPercentBp: 1_400 });
  });

  it('14% с up_1 (старый профиль): 5638,00 ₽ → 6428,00 ₽, маржа 790,00 ₽ (1401 bp)', () => {
    expect(
      calculateRetail({ purchasePriceKopecks: 563_800, markupBp: 1_400, fixedKopecks: 0, rounding: 'up_1' }),
    ).toEqual({ retailPriceKopecks: 642_800, marginKopecks: 79_000, marginPercentBp: 1_401 });
  });

  it('14% none совпадает с розницей публичного сайта (half-up до копейки, без float)', () => {
    expect(SITE_RETAIL_MARKUP_BP).toBe(1_400);

    for (let purchase = 1; purchase <= 10_000; purchase += 1) {
      const calculation = calculateRetail({
        purchasePriceKopecks: purchase,
        markupBp: SITE_RETAIL_MARKUP_BP,
        fixedKopecks: 0,
        rounding: 'none',
      });
      expect(calculation.retailPriceKopecks, `закупка ${purchase} коп.`).toBe(siteRetailKopecks(purchase));
    }

    for (const purchase of [55_055, 123_456, 563_800, 1_000_000_000]) {
      const calculation = calculateRetail({
        purchasePriceKopecks: purchase,
        markupBp: SITE_RETAIL_MARKUP_BP,
        fixedKopecks: 0,
        rounding: 'none',
      });
      expect(calculation.retailPriceKopecks, `закупка ${purchase} коп.`).toBe(siteRetailKopecks(purchase));
    }
  });

  it('14% на нулевой закупке и больших суммах остаётся точной', () => {
    expect(
      calculateRetail({ purchasePriceKopecks: 0, markupBp: 1_400, fixedKopecks: 0, rounding: 'none' }),
    ).toEqual({ retailPriceKopecks: 0, marginKopecks: 0, marginPercentBp: 0 });

    expect(
      calculateRetail({
        purchasePriceKopecks: 100_000_000_000,
        markupBp: 1_400,
        fixedKopecks: 0,
        rounding: 'none',
      }),
    ).toEqual({
      retailPriceKopecks: 114_000_000_000,
      marginKopecks: 14_000_000_000,
      marginPercentBp: 1_400,
    });
  });

  it('фиксированная надбавка: marginPercentBp от закупки', () => {
    expect(
      calculateRetail({ purchasePriceKopecks: 10_000, markupBp: 0, fixedKopecks: 5_000, rounding: 'none' }),
    ).toEqual({ retailPriceKopecks: 15_000, marginKopecks: 5_000, marginPercentBp: 5_000 });
  });

  it('none = half-up до копейки (дробные копейки не теряются вниз)', () => {
    // 101 * 1.25 = 126.25 коп. → half-up 126
    expect(
      calculateRetail({ purchasePriceKopecks: 101, markupBp: 2_500, fixedKopecks: 0, rounding: 'none' }),
    ).toEqual({ retailPriceKopecks: 126, marginKopecks: 25, marginPercentBp: 2_475 });

    // 1 * 1.5 = 1.5 коп. → half-up 2
    expect(
      calculateRetail({ purchasePriceKopecks: 1, markupBp: 5_000, fixedKopecks: 0, rounding: 'none' }),
    ).toEqual({ retailPriceKopecks: 2, marginKopecks: 1, marginPercentBp: 10_000 });
  });

  it('up_100 поднимает цену до 100 ₽ (10 000 коп.)', () => {
    // 101 * 1.25 = 126.25 коп. → вверх до 10 000 коп.
    const calculation = calculateRetail({
      purchasePriceKopecks: 101,
      markupBp: 2_500,
      fixedKopecks: 0,
      rounding: 'up_100',
    });

    expect(calculation.retailPriceKopecks).toBe(10_000);
    expect(calculation.marginKopecks).toBe(9_899);
    expect(calculation.marginPercentBp).toBe(980_099);
  });

  it('up_1/up_10 поднимают до 1 ₽ и 10 ₽', () => {
    expect(
      calculateRetail({ purchasePriceKopecks: 12_345, markupBp: 0, fixedKopecks: 0, rounding: 'up_1' })
        .retailPriceKopecks,
    ).toBe(12_400);
    expect(
      calculateRetail({ purchasePriceKopecks: 12_345, markupBp: 0, fixedKopecks: 0, rounding: 'up_10' })
        .retailPriceKopecks,
    ).toBe(13_000);
  });

  it('отрицательная наценка даёт отрицательную маржу', () => {
    expect(
      calculateRetail({
        purchasePriceKopecks: 10_000,
        markupBp: -2_000,
        fixedKopecks: 0,
        rounding: 'none',
      }),
    ).toEqual({ retailPriceKopecks: 8_000, marginKopecks: -2_000, marginPercentBp: -2_000 });
  });

  it('граница markupBp = -10000: цена равна fixedKopecks, retail не отрицателен', () => {
    expect(
      calculateRetail({
        purchasePriceKopecks: 10_000,
        markupBp: -10_000,
        fixedKopecks: 0,
        rounding: 'none',
      }),
    ).toEqual({ retailPriceKopecks: 0, marginKopecks: -10_000, marginPercentBp: -10_000 });

    expect(
      calculateRetail({
        purchasePriceKopecks: 10_000,
        markupBp: -10_000,
        fixedKopecks: 1_000,
        rounding: 'none',
      }),
    ).toEqual({ retailPriceKopecks: 1_000, marginKopecks: -9_000, marginPercentBp: -9_000 });
  });

  it('огромная наценка 1000% считается точно', () => {
    expect(
      calculateRetail({
        purchasePriceKopecks: 10_000,
        markupBp: 100_000,
        fixedKopecks: 0,
        rounding: 'none',
      }),
    ).toEqual({ retailPriceKopecks: 110_000, marginKopecks: 100_000, marginPercentBp: 100_000 });
  });

  it('нулевая закупка: marginPercentBp = 0 (без деления на ноль)', () => {
    expect(
      calculateRetail({ purchasePriceKopecks: 0, markupBp: 2_500, fixedKopecks: 0, rounding: 'none' }),
    ).toEqual({ retailPriceKopecks: 0, marginKopecks: 0, marginPercentBp: 0 });

    expect(
      calculateRetail({ purchasePriceKopecks: 0, markupBp: 0, fixedKopecks: 5_000, rounding: 'up_1' }),
    ).toEqual({ retailPriceKopecks: 5_000, marginKopecks: 5_000, marginPercentBp: 0 });
  });

  it('выход за границы контракта — RangeError (на маршрутах превращается в 400)', () => {
    expect(() =>
      calculateRetail({ purchasePriceKopecks: 10_000, markupBp: -10_001, fixedKopecks: 0, rounding: 'none' }),
    ).toThrowError(RangeError);
    expect(() =>
      calculateRetail({ purchasePriceKopecks: 10_000, markupBp: 0, fixedKopecks: -1, rounding: 'none' }),
    ).toThrowError(RangeError);
    expect(() =>
      calculateRetail({ purchasePriceKopecks: -1, markupBp: 0, fixedKopecks: 0, rounding: 'none' }),
    ).toThrowError(RangeError);
    expect(() =>
      calculateRetail({ purchasePriceKopecks: 10_000.5, markupBp: 0, fixedKopecks: 0, rounding: 'none' }),
    ).toThrowError(RangeError);
    expect(() =>
      calculateRetail({ purchasePriceKopecks: 10_000, markupBp: 25.5, fixedKopecks: 0, rounding: 'none' }),
    ).toThrowError(RangeError);
  });

  it('переполнение безопасного диапазона — RangeError', () => {
    expect(() =>
      calculateRetail({
        purchasePriceKopecks: 1_000_000_000_000,
        markupBp: 1_000_000,
        fixedKopecks: 0,
        rounding: 'none',
      }),
    ).toThrowError(RangeError);
  });
});
