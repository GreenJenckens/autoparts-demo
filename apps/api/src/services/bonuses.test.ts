import { describe, expect, it } from 'vitest';

import {
  calcApplyKopecks,
  calcBonusAccrualKopecks,
  calcBonusMaxSpendKopecks,
  normalizeBonusPhone,
} from './bonuses.js';

describe('бонусы: расчёты', () => {
  it('телефон приводится к 10 цифрам', () => {
    expect(normalizeBonusPhone('+7 000 000-00-32')).toBe('0000000032');
    expect(normalizeBonusPhone('8 (000) 000-00-32')).toBe('0000000032');
    expect(normalizeBonusPhone('')).toBe('');
  });

  it('начисление 10% целыми копейками', () => {
    expect(calcBonusAccrualKopecks(55_000)).toBe(5_500);
    expect(calcBonusAccrualKopecks(999)).toBe(99);
    expect(calcBonusAccrualKopecks(9)).toBe(0);
    expect(calcBonusAccrualKopecks(0)).toBe(0);
    expect(calcBonusAccrualKopecks(-100)).toBe(0);
  });

  it('лимит списания 30% суммы заказа', () => {
    expect(calcBonusMaxSpendKopecks(55_000)).toBe(16_500);
    expect(calcBonusMaxSpendKopecks(100)).toBe(30);
    expect(calcBonusMaxSpendKopecks(0)).toBe(0);
  });

  it('списать можно не больше баланса и не больше 30%', () => {
    expect(calcApplyKopecks(20_000, 5_000, 55_000)).toBe(5_000);
    expect(calcApplyKopecks(20_000, 50_000, 55_000)).toBe(16_500);
    expect(calcApplyKopecks(1_000, 50_000, 55_000)).toBe(1_000);
    expect(calcApplyKopecks(0, 50_000, 55_000)).toBe(0);
    expect(calcApplyKopecks(1_000, 0, 55_000)).toBe(0);
  });
});
