import { AppError } from '@autopartsdemo/core';
import { describe, expect, it } from 'vitest';

import {
  ACCOUNTING_MAX_EVENTS_PER_KIND,
  ACCOUNTING_MAX_PARTS,
  assertAccountingSizeLimits,
  canonicalJson,
  sha256Hex,
} from './canonical.js';
import {
  assertCalendarDate,
  normalizeAccountingDraft,
  periodRange,
} from './definition.js';

describe('10H1 canonical JSON и лимиты', () => {
  it('сортирует ключи рекурсивно, опускает undefined, не меняет массивы', () => {
    const left = canonicalJson({ b: 1, a: { d: 2, c: 3 }, list: [{ z: 1, y: 2 }] });
    const right = canonicalJson({ list: [{ y: 2, z: 1 }], a: { c: 3, d: 2 }, b: 1 });

    expect(left).toBe(right);
    expect(left).toBe('{"a":{"c":3,"d":2},"b":1,"list":[{"y":2,"z":1}]}');
    expect(canonicalJson({ a: 1, b: undefined })).toBe('{"a":1}');
    expect(sha256Hex('abc')).toMatch(/^[0-9a-f]{64}$/u);
    expect(sha256Hex('abc')).toBe(sha256Hex('abc'));
  });

  it('лимиты: 20 000 на вид, 100 000 частей/событий', () => {
    expect(() =>
      assertAccountingSizeLimits({ 'warehouse.receipt': ACCOUNTING_MAX_EVENTS_PER_KIND }, 0, 1),
    ).not.toThrow();

    for (const call of [
      () => assertAccountingSizeLimits({ 'warehouse.receipt': ACCOUNTING_MAX_EVENTS_PER_KIND + 1 }, 0, 1),
      () => assertAccountingSizeLimits({}, ACCOUNTING_MAX_PARTS + 1, 1),
      () => assertAccountingSizeLimits({}, 0, ACCOUNTING_MAX_PARTS + 1),
    ]) {
      try {
        call();
        throw new Error('Ожидалась ошибка лимита');
      } catch (error) {
        expect(error).toBeInstanceOf(AppError);
        expect((error as AppError).statusCode).toBe(422);
      }
    }
  });
});

describe('10H1 настройки и период', () => {
  it('валидирует календарные даты и источники', () => {
    expect(assertCalendarDate('2026-11-08')).toBe('2026-11-08');
    expect(() => assertCalendarDate('2026-02-31')).toThrow();
    expect(() => assertCalendarDate('20261108')).toThrow();

    const draft = normalizeAccountingDraft({
      configuration: 'Бухгалтерия предприятия 3.0',
      targetName: 'ООО Пульс',
      startDate: '2026-01-01',
      bankSource: 'crm',
      cashSource: 'unselected',
    });
    expect(draft).toMatchObject({ configuration: 'Бухгалтерия предприятия 3.0', bankSource: 'crm' });

    expect(() =>
      normalizeAccountingDraft({
        configuration: '',
        targetName: 'x',
        startDate: '',
        bankSource: 'crm',
        cashSource: 'crm',
      }),
    ).toThrow();
  });

  it('границы периода Etc/GMT-6 (+06): включительно', () => {
    const { start, endExclusive } = periodRange('2026-11-08', '2026-11-08');

    expect(start.toISOString()).toBe('2026-11-07T18:00:00.000Z');
    expect(endExclusive.toISOString()).toBe('2026-11-08T18:00:00.000Z');
  });
});
