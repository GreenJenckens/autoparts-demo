import { describe, expect, it } from 'vitest';

import { cancelSchema } from './orders.js';

/**
 * Контракт тела POST /orders/:id/cancel без БД: регрессия P1, когда фронт слал
 * `{ reason, expectedVersion }`, а strict-схема принимала только `{ reason }`.
 */
describe('cancelSchema: тело POST /orders/:id/cancel', () => {
  it('принимает reason и необязательный expectedVersion, обрезая пробелы причины', () => {
    expect(cancelSchema.parse({ reason: '  Клиент передумал  ' })).toEqual({ reason: 'Клиент передумал' });
    expect(cancelSchema.parse({ reason: 'Клиент передумал', expectedVersion: 3 })).toEqual({
      reason: 'Клиент передумал',
      expectedVersion: 3,
    });
  });

  it('отклоняет отсутствующую и пустую причину', () => {
    expect(cancelSchema.safeParse({}).success).toBe(false);
    expect(cancelSchema.safeParse({ expectedVersion: 1 }).success).toBe(false);

    for (const reason of ['', '   ', '\t\n']) {
      expect(cancelSchema.safeParse({ reason }).success, JSON.stringify(reason)).toBe(false);
      expect(cancelSchema.safeParse({ reason, expectedVersion: 1 }).success, JSON.stringify(reason)).toBe(false);
    }
  });

  it('отклоняет причину длиннее 1000 символов и принимает ровно 1000', () => {
    expect(cancelSchema.safeParse({ reason: 'а'.repeat(1_000), expectedVersion: 1 }).success).toBe(true);
    expect(cancelSchema.safeParse({ reason: 'а'.repeat(1_001), expectedVersion: 1 }).success).toBe(false);
  });

  it('строгий контракт: неизвестные поля отклоняются', () => {
    const unknownTopLevel = cancelSchema.safeParse({ reason: 'Клиент передумал', extra: true });
    expect(unknownTopLevel.success).toBe(false);

    const unknownTopLevelWithVersion = cancelSchema.safeParse({
      reason: 'Клиент передумал',
      expectedVersion: 1,
      extra: true,
    });
    expect(unknownTopLevelWithVersion.success).toBe(false);
  });

  it('expectedVersion — только целое число ≥ 1', () => {
    for (const expectedVersion of [0, -1, 1.5, Number.NaN, '1', null, true]) {
      expect(
        cancelSchema.safeParse({ reason: 'Клиент передумал', expectedVersion }).success,
        String(expectedVersion),
      ).toBe(false);
    }

    expect(cancelSchema.safeParse({ reason: 'Клиент передумал', expectedVersion: 1 }).success).toBe(true);
    expect(cancelSchema.safeParse({ reason: 'Клиент передумал', expectedVersion: 42 }).success).toBe(true);
  });

  it('expectedVersion можно не передавать (совместимость со старым закэшированным фронтом)', () => {
    const result = cancelSchema.safeParse({ reason: 'Клиент передумал' });
    expect(result.success).toBe(true);
    expect(result.success ? result.data : null).toEqual({ reason: 'Клиент передумал' });
  });
});
