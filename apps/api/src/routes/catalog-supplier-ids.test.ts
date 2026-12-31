import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { CATALOG_SUPPLIER_IDS } from '@autopartsdemo/db';
import { SUPPLIER_IDS } from '@autopartsdemo/integrations';

import { assertSupplierId } from '../services/price-import/index.js';
import { addItemSchema, manualSnapshotSchema } from './cart.js';
import { supplierReturnSchema } from './order-documents.js';
import { createSupplierOrderSchema, preflightQuerySchema } from './supplier-orders.js';

const PARTKOM_SUPPLIER_IDS = ['partkom', 'partkom_alt'];

function snapshot(supplierId: string) {
  return {
    supplierId,
    brand: 'BOSCH',
    article: 'ART-1',
    name: 'Фильтр масляный',
    retailPriceKopecks: 10_000,
  };
}

/**
 * Регрессия расхождения 8→10: CATALOG_SUPPLIER_IDS использовался в zod-enum
 * маршрутов и allowlist импорта прайсов, поэтому PartKom мог отклоняться валидацией.
 * Проверки чистые (без БД): только parse схем и allowlist.
 */
describe('allowlist поставщиков каталога (10 ID, включая PartKom)', () => {
  it('CATALOG_SUPPLIER_IDS совпадает с SUPPLIER_IDS реестра по составу и порядку', () => {
    expect(CATALOG_SUPPLIER_IDS).toEqual(SUPPLIER_IDS);
  });

  it.each(PARTKOM_SUPPLIER_IDS)(
    'cart: supplierId=%s принимается zod-схемой ручной позиции и сохраняется после parse',
    (supplierId) => {
      const manual = manualSnapshotSchema.safeParse(snapshot(supplierId));
      expect(manual.success).toBe(true);
      if (manual.success) expect(manual.data.supplierId).toBe(supplierId);

      const added = addItemSchema.safeParse({ qty: 2, snapshot: snapshot(supplierId) });
      expect(added.success).toBe(true);
      if (added.success) expect(added.data).toMatchObject({ snapshot: { supplierId } });
    },
  );

  it.each(PARTKOM_SUPPLIER_IDS)(
    'supplier-orders: supplierId=%s принимается preflight и созданием заказа',
    (supplierId) => {
      const preflight = preflightQuerySchema.safeParse({ supplierId });
      expect(preflight.success).toBe(true);
      if (preflight.success) expect(preflight.data.supplierId).toBe(supplierId);

      const created = createSupplierOrderSchema.safeParse({ supplierId });
      expect(created.success).toBe(true);
      if (created.success) expect(created.data.supplierId).toBe(supplierId);
    },
  );

  it.each(PARTKOM_SUPPLIER_IDS)(
    'order-documents: supplierId=%s принимается схемой возврата поставщику',
    (supplierId) => {
      const parsed = supplierReturnSchema.safeParse({
        supplierId,
        items: [{ orderItemId: randomUUID(), qty: 1 }],
        reason: 'Возврат поставщику',
      });
      expect(parsed.success).toBe(true);
      if (parsed.success) expect(parsed.data.supplierId).toBe(supplierId);
    },
  );

  it.each(PARTKOM_SUPPLIER_IDS)(
    'price-import: allowlist пропускает supplierId=%s без изменений',
    (supplierId) => {
      expect(assertSupplierId(supplierId)).toBe(supplierId);
    },
  );

  it('неизвестный поставщик по-прежнему отклоняется схемами и allowlist', () => {
    const unknown = 'partkom_unknown';
    expect(manualSnapshotSchema.safeParse(snapshot(unknown)).success).toBe(false);
    expect(addItemSchema.safeParse({ qty: 1, snapshot: snapshot(unknown) }).success).toBe(false);
    expect(preflightQuerySchema.safeParse({ supplierId: unknown }).success).toBe(false);
    expect(createSupplierOrderSchema.safeParse({ supplierId: unknown }).success).toBe(false);
    expect(
      supplierReturnSchema.safeParse({
        supplierId: unknown,
        items: [{ orderItemId: randomUUID(), qty: 1 }],
        reason: 'Возврат поставщику',
      }).success,
    ).toBe(false);
    expect(() => assertSupplierId(unknown)).toThrow('Неизвестный поставщик для импорта прайса');
  });
});
