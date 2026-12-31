import { describe, expect, it } from 'vitest';

import {
  SITE_MARKUP_PERCENT,
  SITE_OFFERS_CACHE_PREFIX,
  SITE_RETAIL_MARKUP_BP,
  siteOffersCacheKey,
  siteRetailKopecks,
} from './site-offers.js';

/**
 * DB-free проверки чистой математики розницы публичного сайта и ключа кэша
 * offers. Интеграционные сценарии loadSiteOffers (БД, поставщики, фото) —
 * в site-offers.test.ts.
 */
describe('siteRetailKopecks: наценка публичного сайта 14%', () => {
  it('константы: 14% = 1 400 базисных пунктов', () => {
    expect(SITE_MARKUP_PERCENT).toBe(14);
    expect(SITE_RETAIL_MARKUP_BP).toBe(1_400);
  });

  it.each([
    [10_000, 11_400, '100,00 ₽ → 114,00 ₽'],
    [55_055, 62_763, '550,55 ₽ → 627,63 ₽'],
    [100, 114, '1,00 ₽ → 1,14 ₽'],
    [1, 1, '0,01 ₽ → 0,0114 ₽ → 1 коп.'],
    [3, 3, '3 коп. × 1,14 = 3,42 → 3 коп.'],
    [7, 8, '7 коп. × 1,14 = 7,98 → 8 коп.'],
    [50, 57, '50 коп. × 1,14 = 57 коп.'],
    [101, 115, '101 коп. × 1,14 = 115,14 → 115 коп.'],
    [105, 120, '105 коп. × 1,14 = 119,70 → 120 коп.'],
    [9_000, 10_260, '90,00 ₽ → 102,60 ₽'],
    [12_345, 14_073, '123,45 ₽ × 1,14 = 140,733 → 140,73 ₽'],
    [123_456, 140_740, '1234,56 ₽ × 1,14 = 1407,3984 → 1407,40 ₽'],
    [999, 1_139, '999 коп. × 1,14 = 1138,86 → 1139 коп.'],
    [1_000_000_000, 1_140_000_000, '10 000 000,00 ₽ → 11 400 000,00 ₽'],
  ])('%i коп. → %i коп. (%s)', (purchase, expected) => {
    const retail = siteRetailKopecks(purchase);
    expect(retail).toBe(expected);
    expect(Number.isSafeInteger(retail)).toBe(true);
  });

  it('ровно .5 копейки округляется half-up (а не к чётному): 25 → 29, 75 → 86', () => {
    // 25 × 1,14 = 28,50; 75 × 1,14 = 85,50 — банковское округление дало бы 28 и 86.
    expect(siteRetailKopecks(25)).toBe(29);
    expect(siteRetailKopecks(75)).toBe(86);
  });

  it('для диапазона 1..100000 коп. совпадает с эталоном Math.round(закупка × 114 / 100)', () => {
    for (let purchase = 1; purchase <= 100_000; purchase += 1) {
      expect(siteRetailKopecks(purchase), `закупка ${purchase} коп.`).toBe(Math.round((purchase * 114) / 100));
    }
  });

  it('неположительная/нецелая/небезопасная закупка → 0 (отбрасывается)', () => {
    for (const invalid of [
      0,
      -1,
      -10_000,
      0.5,
      100.5,
      1.0000001,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
      Number.MIN_SAFE_INTEGER,
    ]) {
      expect(siteRetailKopecks(invalid), `закупка ${String(invalid)}`).toBe(0);
    }
  });

  it('граница безопасных целых: максимальная закупка с безопасной розницей проходит, следующая → 0', () => {
    const numerator = BigInt(100 + SITE_MARKUP_PERCENT);
    const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);
    // floor((N·p + 50) / 100) ≤ MAX_SAFE_INTEGER ⇔ N·p ≤ 100·MAX_SAFE_INTEGER + 49.
    const maxPurchase = Number((maxSafe * 100n + 49n) / numerator);
    expect(Number.isSafeInteger(maxPurchase)).toBe(true);

    const expected = Number((BigInt(maxPurchase) * numerator + 50n) / 100n);
    expect(Number.isSafeInteger(expected)).toBe(true);
    expect(siteRetailKopecks(maxPurchase)).toBe(expected);
    expect(siteRetailKopecks(maxPurchase + 1)).toBe(0);
    expect(siteRetailKopecks(Number.MAX_SAFE_INTEGER)).toBe(0);
  });
});

describe('siteOffersCacheKey: инвалидация старого кэша offers', () => {
  it('новый ключ версионирован, содержит наценку и не совпадает со старым BRAND|ARTICLE', () => {
    const legacyKey = 'BOSCH|A-1';
    const key = siteOffersCacheKey('BOSCH', 'A-1');

    expect(key).not.toBe(legacyKey);
    expect(key.startsWith(SITE_OFFERS_CACHE_PREFIX)).toBe(true);
    expect(SITE_OFFERS_CACHE_PREFIX).toContain('offers:v2:');
    expect(SITE_OFFERS_CACHE_PREFIX).toContain(`m${SITE_MARKUP_PERCENT}:`);
    expect(key).toBe('offers:v2:m14:BOSCH|A-1');
  });

  it('нормализует бренд/артикул как раньше: NFC, trim, upper; регистр не влияет', () => {
    expect(siteOffersCacheKey('  bosch ', ' a-1 ')).toBe(siteOffersCacheKey('BOSCH', 'A-1'));
    expect(siteOffersCacheKey('Bosch', 'A-1')).toBe(`${SITE_OFFERS_CACHE_PREFIX}BOSCH|A-1`);
    expect(siteOffersCacheKey('', 'A-1')).toBe(`${SITE_OFFERS_CACHE_PREFIX}|A-1`);
  });

  it('ключ при максимальных brand/article (240+240) укладывается в CHECK длины 1..500', () => {
    const key = siteOffersCacheKey('B'.repeat(240), 'A'.repeat(240));
    expect(key.length).toBe(SITE_OFFERS_CACHE_PREFIX.length + 240 + 1 + 240);
    expect(key.length).toBeLessThanOrEqual(500);
  });

  it('старый ключ с брендом, похожим на префикс, не может совпасть с новым (регистр префикса)', () => {
    // v1-ключ всегда верхнерегистровый; префикс v2 — строчными буквами.
    expect(siteOffersCacheKey('OFFERS:V2:M14', 'X')).not.toBe('OFFERS:V2:M14|X');
  });
});
