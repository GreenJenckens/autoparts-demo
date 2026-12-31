import { describe, expect, it } from 'vitest';

import { formatRub, parseRubToKopecks, sumKopecks } from './money.js';

describe('formatRub', () => {
  it('форматирует копейки в рубли с разделителями разрядов', () => {
    expect(formatRub(123_456)).toBe('1 234,56 ₽');
    expect(formatRub(0)).toBe('0,00 ₽');
    expect(formatRub(5)).toBe('0,05 ₽');
    expect(formatRub(550)).toBe('5,50 ₽');
    expect(formatRub(1_234_567)).toBe('12 345,67 ₽');
    expect(formatRub(12_345_678_900)).toBe('123 456 789,00 ₽');
  });

  it('сохраняет знак для отрицательных сумм (возвраты, скидки)', () => {
    expect(formatRub(-123_456)).toBe('-1 234,56 ₽');
    expect(formatRub(-5)).toBe('-0,05 ₽');
  });

  it('не принимает дробные копейки и NaN', () => {
    expect(() => formatRub(1.5)).toThrowError(RangeError);
    expect(() => formatRub(Number.NaN)).toThrowError(RangeError);
    expect(() => formatRub(Number.POSITIVE_INFINITY)).toThrowError(RangeError);
    expect(() => formatRub(Number.MAX_SAFE_INTEGER + 1)).toThrowError(RangeError);
  });
});

describe('parseRubToKopecks', () => {
  it('разбирает суммы с пробелом, запятой и точкой', () => {
    expect(parseRubToKopecks('1 234,56')).toBe(123_456);
    expect(parseRubToKopecks('1234.56')).toBe(123_456);
    expect(parseRubToKopecks('1234')).toBe(123_400);
    expect(parseRubToKopecks('0,05')).toBe(5);
    expect(parseRubToKopecks('0.5')).toBe(50);
    expect(parseRubToKopecks(' 12,30 ')).toBe(1_230);
    expect(parseRubToKopecks('12 ₽')).toBe(1_200);
    expect(parseRubToKopecks('1 234,56 ₽')).toBe(123_456);
  });

  it('поддерживает неразрывные пробелы как разделители разрядов', () => {
    expect(parseRubToKopecks('1\u00A0234,56')).toBe(123_456);
    expect(parseRubToKopecks('1\u202F234,56')).toBe(123_456);
  });

  it('разбирает отрицательные суммы', () => {
    expect(parseRubToKopecks('-1 234,56')).toBe(-123_456);
    expect(parseRubToKopecks('-0,00')).toBe(0);
  });

  it('бросает на сумме с более чем двумя знаками после запятой', () => {
    expect(() => parseRubToKopecks('12.345')).toThrowError(/двух знаков/);
    expect(() => parseRubToKopecks('1,2345')).toThrowError(RangeError);
  });

  it('бросает на нечисле, пустой строке и кривых разделителях', () => {
    expect(() => parseRubToKopecks('')).toThrowError(RangeError);
    expect(() => parseRubToKopecks('   ')).toThrowError(RangeError);
    expect(() => parseRubToKopecks('abc')).toThrowError(RangeError);
    expect(() => parseRubToKopecks('12 руб')).toThrowError(RangeError);
    expect(() => parseRubToKopecks('1 23,45')).toThrowError(RangeError);
    expect(() => parseRubToKopecks('1.234,56')).toThrowError(RangeError);
    expect(() => parseRubToKopecks('1,2,3')).toThrowError(RangeError);
  });

  it('округляет формат обратно в копейки без потерь (roundtrip)', () => {
    for (const kopecks of [0, 5, 99, 100, 123_456, 999_999, -123_456]) {
      expect(parseRubToKopecks(formatRub(kopecks))).toBe(kopecks);
    }
  });
});

describe('sumKopecks', () => {
  it('складывает целые копейки', () => {
    expect(sumKopecks([100, 250])).toBe(350);
    expect(sumKopecks([])).toBe(0);
    expect(sumKopecks([-100, 250])).toBe(150);
  });

  it('не складывает дробные копейки', () => {
    expect(() => sumKopecks([100, 1.5])).toThrowError(RangeError);
    expect(() => sumKopecks([100, Number.NaN])).toThrowError(RangeError);
    expect(() => sumKopecks([100, Number.MAX_SAFE_INTEGER])).toThrowError(RangeError);
  });
});
