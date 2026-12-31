/**
 * Тесты выбора предложения для отправки заказа поставщику: остаток покрывает
 * количество, сохранённый склад в приоритете, иначе — самый короткий срок.
 * Предложения без склада (Форум-Авто) тоже допустимы.
 */

import { describe, expect, it } from 'vitest';

import type { Offer } from '@autopartsdemo/integrations';

import { pickSupplyOffer } from './supplier-orders.js';

function offer(overrides: Partial<Offer> = {}): Offer {
  return {
    brand: 'MANN',
    article: 'W71275',
    name: 'Фильтр масляный',
    purchasePriceKopecks: 43140,
    quantity: 8,
    deliveryDays: 2,
    supplierId: 'atrust',
    isOriginal: true,
    ...overrides,
  };
}

describe('pickSupplyOffer', () => {
  it('не выбирает предложение с недостаточным остатком', () => {
    const offers = [offer({ quantity: 1 }), offer({ quantity: 3, warehouseId: '18' })];

    expect(pickSupplyOffer(offers, 5, null)).toBeUndefined();
  });

  it('сохранённый склад в приоритете, даже если срок больше', () => {
    const stored = offer({ warehouseId: '78', deliveryDays: 5 });
    const faster = offer({ warehouseId: '18', deliveryDays: 1 });

    expect(pickSupplyOffer([faster, stored], 2, '78')).toBe(stored);
  });

  it('среди предложений с остатком выбирает самый короткий срок', () => {
    const slow = offer({ warehouseId: '55', deliveryDays: 7 });
    const fast = offer({ warehouseId: '18', deliveryDays: 2 });

    expect(pickSupplyOffer([slow, fast], 2, null)).toBe(fast);
  });

  it('предпочитает предложение со складом предложению без склада', () => {
    const withStock = offer({ warehouseId: '18', deliveryDays: 4 });
    const withoutStock = offer({ deliveryDays: 1 });

    expect(pickSupplyOffer([withoutStock, withStock], 2, null)).toBe(withStock);
  });

  it('работает без склада: Форум-Авто заказывает по внутреннему коду', () => {
    const forum = offer({ supplierId: 'forum', supplierProductId: 'tid-1', deliveryDays: 3 });

    expect(pickSupplyOffer([forum], 2, null)).toBe(forum);
  });

  it('склад, которого больше нет в выдаче, не блокирует отправку', () => {
    const fresh = offer({ warehouseId: '18' });

    expect(pickSupplyOffer([fresh], 2, 'gone')).toBe(fresh);
  });
});
