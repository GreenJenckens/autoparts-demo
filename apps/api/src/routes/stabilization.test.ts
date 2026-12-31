/**
 * Срез 7 — сквозной маршрут продавца без внешних ключей (стабилизация).
 *
 * Ручная позиция → корзина → клиент → заказ → закупка → частичная приёмка → оплата →
 * частичная выдача → товарный возврат → денежный возврат → отчёты продаж/прибыли.
 *
 * Внешние интеграции без ключей остаются blocked_external; реальных операций нет.
 */
import { describe, expect, it } from 'vitest';

import { todayDemoCity } from '../lib/local-date.js';
import { getCompany, login, requestSecurity, setupCompany, useTestApp, type ErrorBody } from '../test/helpers.js';

const ctx = useTestApp();

function sec(logged: Awaited<ReturnType<typeof login>>) {
  return requestSecurity(logged.cookies);
}

describe('срез 7: ручная позиция и полный маршрут продажи', () => {
  it('ручная позиция проходит путь до выдачи, возврата товара/денег и отчётов', async () => {
    await setupCompany(ctx.app);
    await getCompany(ctx.db);
    const owner = await login(ctx.app);

    // 1. Клиент.
    const clientResponse = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/clients',
      payload: { name: 'Клиент Сквозного Маршрута', phone: '+7 000 000-00-25' },
      cookies: sec(owner).cookies,
      headers: sec(owner).headers,
    });
    expect(clientResponse.statusCode).toBe(201);
    const clientId = (clientResponse.json() as { client: { id: string } }).client.id;

    // 2. Ручная позиция (без предложения поставщика) — существующий POST /cart/items.
    const cartResponse = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/cart/items',
      payload: {
        qty: 2,
        snapshot: {
          supplierId: 'rossko',
          brand: 'MANN-FILTER',
          article: 'W-914/2',
          name: 'Фильтр масляный',
          retailPriceKopecks: 12_500,
          purchasePriceKopecks: 10_000,
          deliveryDays: 2,
        },
      },
      cookies: sec(owner).cookies,
      headers: sec(owner).headers,
    });
    expect(cartResponse.statusCode).toBe(201);
    const cart = cartResponse.json() as { items: Array<{ origin: string; lineRetailKopecks: number }> };
    expect(cart.items[0]?.origin, 'ручная позиция помечена manual').toBe('manual');
    expect(cart.items[0]?.lineRetailKopecks).toBe(25_000);

    // 3. Заказ.
    const orderResponse = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/orders',
      payload: { clientId, requestId: crypto.randomUUID() },
      cookies: sec(owner).cookies,
      headers: sec(owner).headers,
    });
    expect(orderResponse.statusCode).toBe(201);
    const order = orderResponse.json() as { id: string; items: Array<{ id: string; origin: string }> };
    expect(order.items[0]?.origin, 'в заказе ручная позиция тоже manual').toBe('manual');
    const orderItemId = order.items[0]?.id ?? '';

    // 4. Подтверждение и закупка.
    const confirmed = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/orders/${order.id}/status`,
      payload: { to: 'confirmed', expectedVersion: 1 },
      cookies: sec(owner).cookies,
      headers: sec(owner).headers,
    });
    expect(confirmed.statusCode).toBe(200);

    const supplierOrder = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/orders/${order.id}/supplier-orders`,
      payload: { supplierId: 'rossko' },
      cookies: sec(owner).cookies,
      headers: sec(owner).headers,
    });
    expect(supplierOrder.statusCode).toBe(201);
    const supplierOrderId = (supplierOrder.json() as { supplierOrder: { id: string } }).supplierOrder.id;
    const sent = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/supplier-orders/${supplierOrderId}/mark-sent`,
      payload: { method: 'manual', note: 'Отправлено вручную', purchaseNumber: 'ЗК-777' },
      cookies: sec(owner).cookies,
      headers: sec(owner).headers,
    });
    expect(sent.statusCode).toBe(200);

    // 5. Частичная приёмка: 1 из 2.
    const receipts = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/warehouse/receipts',
      cookies: owner.cookies,
    });
    const receipt = (receipts.json() as { items: Array<{ id: string }> }).items[0];
    expect(receipt).toBeDefined();
    const receiptDetail = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/warehouse/receipts/${receipt?.id}`,
      cookies: owner.cookies,
    });
    const receiptItem = (receiptDetail.json() as { items: Array<{ id: string; qtyExpected: number }> }).items[0];
    expect(receiptItem?.qtyExpected).toBe(2);

    const received = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/warehouse/receipts/${receipt?.id}/receive`,
      payload: { items: [{ receiptItemId: receiptItem?.id, qty: 1 }], expectedVersion: 1 },
      cookies: sec(owner).cookies,
      headers: sec(owner).headers,
    });
    expect(received.statusCode).toBe(200);

    // 6. Оплата всей суммы: 2 × 12 500.
    const payment = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/orders/${order.id}/payments`,
      payload: { method: 'cash', amountKopecks: 25_000, requestId: crypto.randomUUID() },
      cookies: sec(owner).cookies,
      headers: sec(owner).headers,
    });
    expect(payment.statusCode).toBe(201);
    const paymentId = (payment.json() as { payment: { id: string } }).payment.id;

    // 7. Частичная выдача 1 из 2.
    const issue = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/orders/${order.id}/issue`,
      payload: { items: [{ orderItemId, qty: 1 }] },
      cookies: sec(owner).cookies,
      headers: sec(owner).headers,
    });
    expect(issue.statusCode).toBe(200);

    // 8. Товарный возврат 1 — отдельное событие от денег.
    const customerReturn = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/orders/${order.id}/returns`,
      payload: { items: [{ orderItemId, qty: 1 }], reason: 'Не подошла деталь' },
      cookies: sec(owner).cookies,
      headers: sec(owner).headers,
    });
    expect(customerReturn.statusCode).toBe(200);

    // 9. Денежный возврат 12 500 по оплате.
    const refund = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/payments/${paymentId}/refunds`,
      payload: { amountKopecks: 12_500, requestId: crypto.randomUUID(), reason: 'Возврат покупателю' },
      cookies: sec(owner).cookies,
      headers: sec(owner).headers,
    });
    expect(refund.statusCode).toBe(201);

    const orderDetail = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/orders/${order.id}`,
      cookies: owner.cookies,
    });
    const detail = orderDetail.json() as {
      items: Array<{ issuedQty: number; returnedQty: number }>;
      payments: Array<{ balanceKopecks?: number; paymentStatus?: string }>;
      supplierOrders: Array<{ supplierId: string; externalOrderId: string | null }>;
    };
    expect(detail.items[0]?.issuedQty).toBe(1);
    expect(detail.items[0]?.returnedQty).toBe(1);
    expect(detail.supplierOrders[0]?.supplierId).toBe('rossko');
    expect(detail.supplierOrders[0]?.externalOrderId, 'номер закупки из ручной отметки').toBe('ЗК-777');

    // 10. Отчёты: продажа по выдаче, возврат отдельной строкой, маржа после возвратов.
    const today = todayDemoCity();
    const query = `from=${today}&to=${today}`;

    const sales = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/reports/sales?${query}&groupBy=day`,
      cookies: owner.cookies,
    });
    const salesBody = sales.json() as {
      totals: { salesQty: number; returnsQty: number; salesKopecks: number; returnsKopecks: number; netKopecks: number };
    };
    expect(salesBody.totals.salesQty).toBe(1);
    expect(salesBody.totals.returnsQty).toBe(1);
    expect(salesBody.totals.salesKopecks).toBe(12_500);
    expect(salesBody.totals.returnsKopecks).toBe(12_500);
    expect(salesBody.totals.netKopecks).toBe(0);

    const profit = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/reports/profit?${query}`,
      cookies: owner.cookies,
    });
    expect(profit.statusCode).toBe(200);
    const profitBody = profit.json() as {
      salesKopecks: number;
      returnsKopecks: number;
      revenueKopecks: number;
      costKopecks: number;
      grossMarginKopecks: number;
      partial: boolean;
    };
    expect(profitBody.salesKopecks).toBe(12_500);
    expect(profitBody.returnsKopecks).toBe(12_500);
    expect(profitBody.revenueKopecks).toBe(0);
    expect(profitBody.costKopecks).toBe(0);
    expect(profitBody.grossMarginKopecks).toBe(0);
    expect(profitBody.partial).toBe(false);

    // 11. Менеджер не видит журнал компании, но оплата заказа ему доступна.
    const company = await getCompany(ctx.db);
    const { createStaffUser } = await import('../test/helpers.js');
    await createStaffUser(ctx.db, company.id, {
      email: 'route.accountant@example.test',
      role: 'accountant',
      password: 'AccountantPassword!123',
    });
    const accountant = await login(ctx.app, 'route.accountant@example.test', 'AccountantPassword!123');
    const accountantOrder = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/orders/${order.id}`,
      cookies: accountant.cookies,
    });
    const accountantDetail = accountantOrder.json() as {
      items: Array<{ supplierId: string | null; purchasePriceKopecks?: number; marginKopecks?: number; origin: string }>;
      supplierOrders: Array<{ supplierId: string; externalOrderId: string | null }>;
    };
    expect(accountantDetail.items[0]?.supplierId).toBe('rossko');
    expect(accountantDetail.items[0]?.purchasePriceKopecks).toBeUndefined();
    expect(accountantDetail.items[0]?.marginKopecks).toBeUndefined();
    expect(accountantDetail.supplierOrders[0]?.externalOrderId).toBe('ЗК-777');

    await createStaffUser(ctx.db, company.id, {
      email: 'route.manager@example.test',
      role: 'manager',
      password: 'ManagerPassword!123',
    });
    const manager = await login(ctx.app, 'route.manager@example.test', 'ManagerPassword!123');

    const journal = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/finance/entries',
      cookies: manager.cookies,
    });
    expect(journal.statusCode).toBe(403);
    expect((journal.json() as ErrorBody).error.code).toBe('FORBIDDEN');

    const managerPayment = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/orders/${order.id}/payments`,
      payload: { method: 'cash', amountKopecks: 100, requestId: crypto.randomUUID() },
      cookies: sec(manager).cookies,
      headers: sec(manager).headers,
    });
    expect(managerPayment.statusCode).toBe(201);
  });
});
