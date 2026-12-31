import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { auditLog, orderItems, orderStatusHistory, orders, receiptItems, receipts, supplierOrders } from '@autopartsdemo/db';

import { buildOffers, createFakeRegistry, readyOrderResult } from '../test/fakes.js';
import {
  createStaffUser,
  createTestApp,
  getCompany,
  login,
  requestSecurity,
  setupCompany,
  useTestApp,
  type ErrorBody,
  type LoggedIn,
} from '../test/helpers.js';
import { getOrderDetail } from '../services/orders.js';

const ctx = useTestApp();

function sec(logged: LoggedIn) {
  return requestSecurity(logged.cookies);
}

interface Ctx {
  readonly logged: LoggedIn;
  readonly companyId: string;
  readonly clientId: string;
}

async function setupOrderCtx(): Promise<Ctx> {
  await setupCompany(ctx.app);
  const company = await getCompany(ctx.db);
  const logged = await login(ctx.app);

  const client = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/clients',
    payload: { name: 'Покупатель Тестов', phone: '+7 000 000-00-25' },
    cookies: sec(logged).cookies,
    headers: sec(logged).headers,
  });
  const clientId = (client.json() as { client: { id: string } }).client.id;

  return { logged, companyId: company.id, clientId };
}

async function addItem(
  app = ctx.app,
  logged: LoggedIn,
  options: { supplierId?: string; qty?: number; retail?: number; purchase?: number } = {},
): Promise<void> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/cart/items',
    payload: {
      qty: options.qty ?? 1,
      snapshot: {
        ...(options.supplierId === undefined ? {} : { supplierId: options.supplierId }),
        brand: 'BOSCH',
        article: 'F-1',
        name: 'Фильтр масляный',
        retailPriceKopecks: options.retail ?? 12_500,
        purchasePriceKopecks: options.purchase ?? 10_000,
        deliveryDays: 2,
        isOriginal: true,
      },
    },
    cookies: sec(logged).cookies,
    headers: sec(logged).headers,
  });

  if (response.statusCode !== 201) {
    throw new Error(`cart item не добавлен: ${response.statusCode} ${response.body}`);
  }
}

async function createOrderResponse(
  app: ReturnType<typeof useTestApp>['app'],
  logged: LoggedIn,
  clientId: string,
  requestId: string = crypto.randomUUID(),
) {
  return app.inject({
    method: 'POST',
    url: '/api/v1/orders',
    payload: { clientId, requestId },
    cookies: sec(logged).cookies,
    headers: sec(logged).headers,
  });
}

interface OrderBody {
  id: string;
  number: number;
  status: string;
  version: number;
  totalRetailKopecks: number;
  totalPurchaseKopecks?: number;
  availableActions: string[];
  items: Array<{
    id: string;
    position: number;
    qty: number;
    article: string;
    retailPriceKopecks: number;
    purchasePriceKopecks?: number;
    marginKopecks?: number;
  }>;
  receipt: { status: string; items: Array<{ orderItemId: string; qtyExpected: number }> } | null;
  history: Array<{ fromStatus: string | null; toStatus: string }>;
  supplierOrders: Array<{ id: string; status: string }>;
}

async function patchStatus(
  app: ReturnType<typeof useTestApp>['app'],
  logged: LoggedIn,
  orderId: string,
  to: string,
  expectedVersion: number,
  reason?: string,
) {
  return app.inject({
    method: 'PATCH',
    url: `/api/v1/orders/${orderId}/status`,
    payload: { to, expectedVersion, ...(reason === undefined ? {} : { reason }) },
    cookies: sec(logged).cookies,
    headers: sec(logged).headers,
  });
}

async function postCancel(
  app: ReturnType<typeof useTestApp>['app'],
  logged: LoggedIn,
  orderId: string,
  payload: Record<string, unknown>,
) {
  return app.inject({
    method: 'POST',
    url: `/api/v1/orders/${orderId}/cancel`,
    payload,
    cookies: sec(logged).cookies,
    headers: sec(logged).headers,
  });
}

interface PricedItem {
  id: string
  position: number
  qty: number
  retailPriceKopecks: number
  marginKopecks?: number
  purchasePriceKopecks?: number
}

async function patchItem(
  app: ReturnType<typeof useTestApp>['app'],
  logged: LoggedIn,
  orderId: string,
  itemId: string,
  payload: { qty?: number; retailPriceKopecks?: number; expectedVersion: number; reason?: string },
) {
  return app.inject({
    method: 'PATCH',
    url: `/api/v1/orders/${orderId}/items/${itemId}`,
    payload: { ...payload, ...(payload.reason === undefined ? {} : { reason: payload.reason }) },
    cookies: sec(logged).cookies,
    headers: sec(logged).headers,
  })
}

async function addItemToOrder(
  app: ReturnType<typeof useTestApp>['app'],
  logged: LoggedIn,
  orderId: string,
  item: {
    brand: string
    article: string
    name: string
    qty: number
    retailPriceKopecks: number
    purchasePriceKopecks?: number
    deliveryDays?: number
  },
  expectedVersion: number,
) {
  return app.inject({
    method: 'POST',
    url: `/api/v1/orders/${orderId}/items`,
    payload: { item, expectedVersion },
    cookies: sec(logged).cookies,
    headers: sec(logged).headers,
  })
}

async function deleteItem(
  app: ReturnType<typeof useTestApp>['app'],
  logged: LoggedIn,
  orderId: string,
  itemId: string,
  expectedVersion: number,
) {
  return app.inject({
    method: 'DELETE',
    url: `/api/v1/orders/${orderId}/items/${itemId}?expectedVersion=${expectedVersion}`,
    cookies: sec(logged).cookies,
    headers: sec(logged).headers,
  })
}

describe('редактирование состава заказа', () => {
  it('оформляет только выбранные позиции, остальные остаются в корзине', async () => {
    const { logged, clientId } = await setupOrderCtx();
    await addItem(ctx.app, logged, { qty: 1, retail: 12_500, purchase: 10_000 });
    await addItem(ctx.app, logged, { qty: 2, retail: 20_000, purchase: 15_000 });

    const cart = await ctx.app.inject({ method: 'GET', url: '/api/v1/cart', cookies: logged.cookies });
    const cartItems = (cart.json() as { items: Array<{ id: string }> }).items;
    expect(cartItems).toHaveLength(2);

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/orders',
      payload: { clientId, requestId: crypto.randomUUID(), cartItemIds: [cartItems[1]?.id] },
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(response.statusCode).toBe(201);
    const order = response.json() as OrderBody;
    expect(order.items).toHaveLength(1);
    expect(order.totalRetailKopecks).toBe(40_000);

    const left = await ctx.app.inject({ method: 'GET', url: '/api/v1/cart', cookies: logged.cookies });
    const leftItems = (left.json() as { items: Array<{ id: string }> }).items;
    expect(leftItems).toHaveLength(1);
    expect(leftItems[0]?.id).toBe(cartItems[0]?.id);
  });

  it('меняет количество и цену, пересчитывает суммы, приёмку и пишет аудит', async () => {
    const { logged, clientId } = await setupOrderCtx();
    await addItem(ctx.app, logged, { qty: 2, retail: 12_500, purchase: 10_000 });
    const created = await createOrderResponse(ctx.app, logged, clientId);
    const order = created.json() as OrderBody & { items: PricedItem[] };
    expect(order.totalRetailKopecks).toBe(25_000);

    const item = order.items[0];
    expect(item).toBeDefined();
    const response = await patchItem(ctx.app, logged, order.id, item?.id ?? '', {
      qty: 3,
      retailPriceKopecks: 12_000,
      expectedVersion: 1,
      reason: 'Клиент попросил ещё одну штуку',
    });

    expect(response.statusCode).toBe(200);
    const body = response.json() as OrderBody & { items: PricedItem[]; receipt: { items: Array<{ qtyExpected: number }> } }
    expect(body.version).toBe(2);
    expect(body.totalRetailKopecks).toBe(36_000);
    expect(body.totalPurchaseKopecks).toBe(30_000);
    expect(body.items[0]).toMatchObject({ qty: 3, retailPriceKopecks: 12_000, marginKopecks: 2_000 });
    expect(body.receipt.items[0]?.qtyExpected).toBe(3);

    const auditRows = await ctx.db.select().from(auditLog);
    const entry = auditRows.find((row) => row.action === 'order.item_changed');
    expect(entry?.entityId).toBe(order.id);
    expect(entry?.metadata).toMatchObject({
      itemId: item?.id,
      fromQty: 2,
      toQty: 3,
      fromPriceKopecks: 12_500,
      toPriceKopecks: 12_000,
      fromTotalKopecks: 25_000,
      toTotalKopecks: 36_000,
    });
  });

  it('добавляет ручную позицию и удаляет её, синхронизируя приёмку', async () => {
    const { logged, clientId } = await setupOrderCtx();
    await addItem(ctx.app, logged, { qty: 1, retail: 12_500, purchase: 10_000 });
    const created = await createOrderResponse(ctx.app, logged, clientId);
    const order = created.json() as OrderBody & { items: PricedItem[] };

    const added = await addItemToOrder(
      ctx.app,
      logged,
      order.id,
      {
        brand: 'Masuma',
        article: 'MIP-U500',
        name: 'Натяжитель ремня',
        qty: 1,
        retailPriceKopecks: 308_400,
        purchasePriceKopecks: 246_700,
        deliveryDays: 0,
      },
      1,
    );
    expect(added.statusCode).toBe(201);
    const addedBody = added.json() as OrderBody & { items: PricedItem[]; receipt: { items: Array<{ orderItemId: string; qtyExpected: number }> } }
    expect(addedBody.version).toBe(2);
    expect(addedBody.totalRetailKopecks).toBe(320_900);
    expect(addedBody.items).toHaveLength(2);
    const newItem = addedBody.items.find((row) => row.article === 'MIP-U500')
    expect(newItem).toBeDefined()
    expect(addedBody.receipt.items.some((row) => row.orderItemId === newItem?.id && row.qtyExpected === 1)).toBe(true)

    const auditRows = await ctx.db.select().from(auditLog);
    expect(auditRows.some((row) => row.action === 'order.item_added')).toBe(true);

    const removed = await deleteItem(ctx.app, logged, order.id, newItem?.id ?? '', 2);
    expect(removed.statusCode).toBe(200);
    const removedBody = removed.json() as OrderBody & { items: PricedItem[]; receipt: { items: Array<{ orderItemId: string }> } }
    expect(removedBody.version).toBe(3);
    expect(removedBody.items).toHaveLength(1);
    expect(removedBody.totalRetailKopecks).toBe(12_500);
    expect(removedBody.receipt.items.some((row) => row.orderItemId === newItem?.id)).toBe(false);
    expect((await ctx.db.select().from(auditLog)).some((row) => row.action === 'order.item_removed')).toBe(true);

    const last = await deleteItem(ctx.app, logged, order.id, removedBody.items[0]?.id ?? '', 3);
    expect(last.statusCode).toBe(400);
    expect((last.json() as ErrorBody).error.code).toBe('VALIDATION_ERROR');
  });

  it('после приёмки состав зафиксирован, но розницу менять можно до выдачи', async () => {
    const { logged, clientId } = await setupOrderCtx();
    await addItem(ctx.app, logged, { qty: 1, retail: 12_500, purchase: 10_000 });
    const created = await createOrderResponse(ctx.app, logged, clientId);
    const order = created.json() as OrderBody;
    const itemId = order.items[0]?.id ?? '';
    const confirm = await patchStatus(ctx.app, logged, order.id, 'confirmed', 1);
    expect(confirm.statusCode).toBe(200);

    const detail = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/orders/${order.id}`,
      cookies: logged.cookies,
    });
    const receipt = (detail.json() as { receipt: { id: string; items: Array<{ id: string }> } | null }).receipt;
    expect(receipt).not.toBeNull();

    const received = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/warehouse/receipts/${receipt?.id}/receive`,
      payload: { items: [{ receiptItemId: receipt?.items[0]?.id, qty: 1 }], expectedVersion: 1 },
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(received.statusCode).toBe(200);

    // Полная приёмка: заказ ready, количество и удаление запрещены.
    const [afterReceipt] = await ctx.db.select().from(orders).where(eq(orders.id, order.id));
    expect(afterReceipt?.status).toBe('ready');

    const qtyChange = await patchItem(ctx.app, logged, order.id, itemId, {
      qty: 1,
      expectedVersion: afterReceipt?.version ?? 1,
    });
    expect(qtyChange.statusCode).toBe(409);
    expect((qtyChange.json() as ErrorBody).error.code).toBe('INVALID_TRANSITION');

    const priceChange = await patchItem(ctx.app, logged, order.id, itemId, {
      retailPriceKopecks: 12_000,
      expectedVersion: afterReceipt?.version ?? 1,
    });
    expect(priceChange.statusCode).toBe(200);
    const priceBody = priceChange.json() as OrderBody & { items: PricedItem[] };
    expect(priceBody.items[0]?.retailPriceKopecks).toBe(12_000);
    expect(priceBody.totalRetailKopecks).toBe(12_000);

    const remove = await deleteItem(ctx.app, logged, order.id, itemId, priceBody.version);
    expect(remove.statusCode).toBe(409);

    // Легаси-состояние: приёмка received, статус отстал — состав всё равно заблокирован.
    await ctx.db
      .update(orders)
      .set({ status: 'confirmed' })
      .where(eq(orders.id, order.id));
    const attempt = await patchItem(ctx.app, logged, order.id, itemId, {
      qty: 1,
      expectedVersion: priceBody.version,
    });
    expect(attempt.statusCode).toBe(409);
    expect((attempt.json() as ErrorBody).error.message).toContain('принят на склад');
  });

  it('разрешает менеджеру и запрещает бухгалтеру (RBAC orders:write)', async () => {
    const { logged, clientId, companyId } = await setupOrderCtx();
    await createStaffUser(ctx.db, companyId, {
      email: 'manager-price@example.test',
      role: 'manager',
      password: 'ManagerPassword!123',
    });
    await createStaffUser(ctx.db, companyId, {
      email: 'accountant-price@example.test',
      role: 'accountant',
      password: 'AccountantPassword!123',
    });

    await addItem(ctx.app, logged);
    const created = await createOrderResponse(ctx.app, logged, clientId);
    const order = created.json() as OrderBody;
    const itemId = order.items[0]?.id ?? '';

    const accountant = await login(ctx.app, 'accountant-price@example.test', 'AccountantPassword!123');
    const forbidden = await patchItem(ctx.app, accountant, order.id, itemId, {
      retailPriceKopecks: 11_000,
      expectedVersion: 1,
    });
    expect(forbidden.statusCode).toBe(403);

    const manager = await login(ctx.app, 'manager-price@example.test', 'ManagerPassword!123');
    const allowed = await patchItem(ctx.app, manager, order.id, itemId, {
      retailPriceKopecks: 11_000,
      expectedVersion: 1,
    });
    expect(allowed.statusCode).toBe(200);
    expect((allowed.json() as OrderBody).totalRetailKopecks).toBe(11_000);
  });

  it('защищает инварианты: устаревшая версия, пустое изменение, чужая позиция, оплата и отмена', async () => {
    const { logged, clientId } = await setupOrderCtx();
    await addItem(ctx.app, logged, { qty: 1, retail: 12_500, purchase: 10_000 });
    const created = await createOrderResponse(ctx.app, logged, clientId);
    const order = created.json() as OrderBody;
    const itemId = order.items[0]?.id ?? '';

    const fresh = await patchItem(ctx.app, logged, order.id, itemId, {
      retailPriceKopecks: 12_000,
      expectedVersion: 1,
    });
    expect(fresh.statusCode).toBe(200);

    const stale = await patchItem(ctx.app, logged, order.id, itemId, {
      retailPriceKopecks: 11_500,
      expectedVersion: 1,
    });
    expect(stale.statusCode).toBe(409);
    expect((stale.json() as ErrorBody).error.code).toBe('VERSION_CONFLICT');

    const empty = await patchItem(ctx.app, logged, order.id, itemId, { expectedVersion: 2 });
    expect(empty.statusCode).toBe(400);

    const negative = await patchItem(ctx.app, logged, order.id, itemId, {
      retailPriceKopecks: -1,
      expectedVersion: 2,
    });
    expect(negative.statusCode).toBe(400);

    const fractional = await patchItem(ctx.app, logged, order.id, itemId, {
      retailPriceKopecks: 11_500.5,
      expectedVersion: 2,
    });
    expect(fractional.statusCode).toBe(400);

    const zeroQty = await patchItem(ctx.app, logged, order.id, itemId, { qty: 0, expectedVersion: 2 });
    expect(zeroQty.statusCode).toBe(400);

    const foreignItem = await patchItem(ctx.app, logged, order.id, crypto.randomUUID(), {
      retailPriceKopecks: 11_500,
      expectedVersion: 2,
    });
    expect(foreignItem.statusCode).toBe(404);

    await addItem(ctx.app, logged);
    const other = await createOrderResponse(ctx.app, logged, clientId);
    const otherItemId = (other.json() as OrderBody).items[0]?.id ?? '';
    const crossOrder = await patchItem(ctx.app, logged, order.id, otherItemId, {
      retailPriceKopecks: 11_500,
      expectedVersion: 2,
    });
    expect(crossOrder.statusCode).toBe(404);

    // Оплаченный заказ: состав зафиксирован платежом.
    const confirm = await patchStatus(ctx.app, logged, order.id, 'confirmed', 2);
    expect(confirm.statusCode).toBe(200);
    const payment = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/orders/${order.id}/payments`,
      payload: { method: 'cash', amountKopecks: 1_000, requestId: crypto.randomUUID() },
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(payment.statusCode).toBe(201);
    const paid = await patchItem(ctx.app, logged, order.id, itemId, {
      retailPriceKopecks: 11_000,
      expectedVersion: 3,
    });
    expect(paid.statusCode).toBe(409);
    expect((paid.json() as ErrorBody).error.code).toBe('INVALID_TRANSITION');

    // Отменённый заказ: менять нечего.
    const cancelled = await patchStatus(ctx.app, logged, order.id, 'cancelled', 3, 'Клиент отказался');
    expect(cancelled.statusCode).toBe(200);
    const afterCancel = await patchItem(ctx.app, logged, order.id, itemId, {
      retailPriceKopecks: 11_000,
      expectedVersion: 4,
    });
    expect(afterCancel.statusCode).toBe(409);
    expect((afterCancel.json() as ErrorBody).error.code).toBe('INVALID_TRANSITION');
  });
});

describe('заказы поставщику и отправка', () => {
  async function confirmedOrderWithRosskoItem(logged: LoggedIn, clientId: string): Promise<string> {
    await addItem(ctx.app, logged, { supplierId: 'rossko', qty: 2 });
    const created = await createOrderResponse(ctx.app, logged, clientId);
    const orderId = (created.json() as OrderBody).id;
    const confirmed = await patchStatus(ctx.app, logged, orderId, 'confirmed', 1);
    expect(confirmed.statusCode).toBe(200);
    return orderId;
  }

  it('создание заказа поставщику → supplier_ordered, дубль 409, отправка без ключей blocked_external', async () => {
    const { logged, clientId } = await setupOrderCtx();
    const orderId = await confirmedOrderWithRosskoItem(logged, clientId);

    const created = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/orders/${orderId}/supplier-orders`,
      payload: { supplierId: 'rossko' },
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    const supplierOrder = (created.json() as { supplierOrder: { id: string; status: string; itemCount: number } }).supplierOrder;

    expect(created.statusCode).toBe(201);
    expect(supplierOrder.status).toBe('draft');
    expect(supplierOrder.itemCount).toBe(1);

    const orderAfter = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/orders/${orderId}`,
      cookies: logged.cookies,
    });
    const orderBody = orderAfter.json() as OrderBody;
    expect(orderBody.status).toBe('supplier_ordered');
    expect(orderBody.history.map((entry) => entry.toStatus)).toEqual([
      'draft',
      'confirmed',
      'supplier_ordered',
    ]);

    const duplicate = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/orders/${orderId}/supplier-orders`,
      payload: { supplierId: 'rossko' },
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(duplicate.statusCode).toBe(409);
    expect((duplicate.json() as ErrorBody).error.code).toBe('DUPLICATE_SUPPLIER_ORDER');

    const wrongSupplier = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/orders/${orderId}/supplier-orders`,
      payload: { supplierId: 'voskhod' },
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(wrongSupplier.statusCode).toBe(400);

    const queue = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/supplier-orders',
      cookies: logged.cookies,
    });
    const queueBody = queue.json() as { items: Array<{ id: string; orderNumber: number; status: string; supplierTitle?: string }> };
    expect(queueBody.items).toHaveLength(1);
    expect(queueBody.items[0]?.orderNumber).toBeGreaterThan(0);
    expect(queueBody.items[0]?.supplierTitle).toBe('РОССКО');

    const send = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/supplier-orders/${supplierOrder.id}/send`,
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    const sendBody = send.json() as {
      status: string;
      errorCode?: string;
      errorMessage?: string;
      missing?: string[];
    };

    expect(send.statusCode).toBe(200);
    expect(sendBody.status).toBe('blocked_external');
    expect(sendBody.errorCode).toBe('not_configured');
    expect((sendBody.missing ?? []).length).toBeGreaterThan(0);

    const stored = await ctx.db.select().from(supplierOrders);
    expect(stored[0]?.status).toBe('blocked_external');

    // Ручная отправка после blocked_external → sent/manual; повторный send → 409.
    const marked = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/supplier-orders/${supplierOrder.id}/mark-sent`,
      payload: { method: 'manual', note: 'Отправлено по телефону' },
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    const markedBody = marked.json() as { supplierOrder: { status: string; sendMethod: string } };
    expect(marked.statusCode).toBe(200);
    expect(markedBody.supplierOrder.status).toBe('sent');
    expect(markedBody.supplierOrder.sendMethod).toBe('manual');

    const sendAgain = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/supplier-orders/${supplierOrder.id}/send`,
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(sendAgain.statusCode).toBe(409);
    expect((sendAgain.json() as ErrorBody).error.code).toBe('INVALID_TRANSITION');
  });

  it('адаптер без submitOrder → 400 NOT_SUPPORTED', async () => {
    const app = await createTestApp(ctx.db, { suppliers: createFakeRegistry({ rossko: { offers: [] } }) });

    try {
      await setupCompany(app);
      const db = ctx.db;
      const company = await getCompany(db);
      void company;
      const logged = await login(app);
      const client = await app.inject({
        method: 'POST',
        url: '/api/v1/clients',
        payload: { name: 'Клиент NOT_SUPPORTED', phone: '+7 000 000-00-16' },
        cookies: sec(logged).cookies,
        headers: sec(logged).headers,
      });
      const clientId = (client.json() as { client: { id: string } }).client.id;

      await addItem(app, logged, { supplierId: 'rossko' });
      const created = await createOrderResponse(app, logged, clientId);
      const orderId = (created.json() as OrderBody).id;
      await patchStatus(app, logged, orderId, 'confirmed', 1);

      const supplierOrderResponse = await app.inject({
        method: 'POST',
        url: `/api/v1/orders/${orderId}/supplier-orders`,
        payload: { supplierId: 'rossko' },
        cookies: sec(logged).cookies,
        headers: sec(logged).headers,
      });
      const supplierOrderId = (supplierOrderResponse.json() as { supplierOrder: { id: string } }).supplierOrder.id;

      const send = await app.inject({
        method: 'POST',
        url: `/api/v1/supplier-orders/${supplierOrderId}/send`,
        cookies: sec(logged).cookies,
        headers: sec(logged).headers,
      });
      expect(send.statusCode).toBe(400);
      expect((send.json() as ErrorBody).error.code).toBe('NOT_SUPPORTED');
    } finally {
      await app.close();
    }
  });

  it('успешная отправка через адаптер → sent c externalOrderId', async () => {
    const app = await createTestApp(ctx.db, {
      suppliers: createFakeRegistry({
        rossko: {
          offers: [{ ...buildOffers('rossko', 1)[0]!, warehouseId: 'HST-1' }],
          submitOrderResult: readyOrderResult('rossko', ['EXT-77']),
        },
      }),
    });

    try {
      await setupCompany(app);
      const logged = await login(app);
      const client = await app.inject({
        method: 'POST',
        url: '/api/v1/clients',
        payload: { name: 'Клиент API-отправки', phone: '+7 000 000-00-19' },
        cookies: sec(logged).cookies,
        headers: sec(logged).headers,
      });
      const clientId = (client.json() as { client: { id: string } }).client.id;

      await addItem(app, logged, { supplierId: 'rossko' });
      const created = await createOrderResponse(app, logged, clientId);
      const orderId = (created.json() as OrderBody).id;
      await patchStatus(app, logged, orderId, 'confirmed', 1);

      const supplierOrderResponse = await app.inject({
        method: 'POST',
        url: `/api/v1/orders/${orderId}/supplier-orders`,
        payload: { supplierId: 'rossko' },
        cookies: sec(logged).cookies,
        headers: sec(logged).headers,
      });
      const supplierOrderId = (supplierOrderResponse.json() as { supplierOrder: { id: string } }).supplierOrder.id;

      const send = await app.inject({
        method: 'POST',
        url: `/api/v1/supplier-orders/${supplierOrderId}/send`,
        cookies: sec(logged).cookies,
        headers: sec(logged).headers,
      });
      const body = send.json() as { status: string; externalOrderId?: string };

      expect(send.statusCode).toBe(200);
      expect(body.status).toBe('sent');
      expect(body.externalOrderId).toBe('EXT-77');

      const stored = await ctx.db.select().from(supplierOrders);
      expect(stored[0]?.status).toBe('sent');
      expect(stored[0]?.sendMethod).toBe('api');
    } finally {
      await app.close();
    }
  });

  it('RBAC: accountant → 403 на заказы/закупки; manager создаёт заказ поставщику', async () => {
    const { logged, clientId, companyId } = await setupOrderCtx();
    await createStaffUser(ctx.db, companyId, {
      email: 'manager@example.test',
      role: 'manager',
      password: 'ManagerPassword!123',
    });
    await createStaffUser(ctx.db, companyId, {
      email: 'accountant@example.test',
      role: 'accountant',
      password: 'AccountantPassword!123',
    });

    const accountant = await login(ctx.app, 'accountant@example.test', 'AccountantPassword!123');
    // Матрица RBAC: orders:read есть (только чтение для сверки), purchases:write — нет.
    const accountantOrders = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/orders',
      cookies: accountant.cookies,
    });
    expect(accountantOrders.statusCode).toBe(200);

    const accountantCreate = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/orders',
      payload: { clientId, requestId: crypto.randomUUID() },
      cookies: accountant.cookies,
      headers: sec(accountant).headers,
    });
    expect(accountantCreate.statusCode).toBe(403);

    const accountantQueue = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/supplier-orders',
      cookies: accountant.cookies,
    });
    expect(accountantQueue.statusCode).toBe(403);

    const orderId = await confirmedOrderWithRosskoItem(logged, clientId);

    const manager = await login(ctx.app, 'manager@example.test', 'ManagerPassword!123');
    const managerSupplierOrder = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/orders/${orderId}/supplier-orders`,
      payload: { supplierId: 'rossko' },
      cookies: manager.cookies,
      headers: requestSecurity(manager.cookies).headers,
    });
    expect(managerSupplierOrder.statusCode).toBe(201);
  });
});

describe('отмена заказа (POST /orders/:id/cancel)', () => {
  it('отменяет заказ с reason и expectedVersion, пишет историю и аудит', async () => {
    const { logged, clientId } = await setupOrderCtx();
    await addItem(ctx.app, logged, { qty: 1, retail: 12_500, purchase: 10_000 });
    const created = await createOrderResponse(ctx.app, logged, clientId);
    const order = created.json() as OrderBody;
    expect(order.status).toBe('draft');
    expect(order.version).toBe(1);

    const response = await postCancel(ctx.app, logged, order.id, {
      reason: '  Клиент передумал  ',
      expectedVersion: 1,
    });

    expect(response.statusCode).toBe(200);
    const body = response.json() as OrderBody & { cancelReason: string | null };
    expect(body.status).toBe('cancelled');
    expect(body.cancelReason).toBe('Клиент передумал');
    expect(body.version).toBe(2);
    // Первая запись истории — создание заказа (draft), вторая — отмена.
    expect(body.history.map((entry) => entry.toStatus)).toEqual(['draft', 'cancelled']);
    expect(body.history.find((entry) => entry.toStatus === 'cancelled')).toMatchObject({
      fromStatus: 'draft',
      toStatus: 'cancelled',
      reason: 'Клиент передумал',
    });

    const historyRows = await ctx.db
      .select()
      .from(orderStatusHistory)
      .where(eq(orderStatusHistory.orderId, order.id));
    expect(historyRows).toHaveLength(2);
    expect(historyRows.find((row) => row.toStatus === 'cancelled')).toMatchObject({
      fromStatus: 'draft',
      toStatus: 'cancelled',
      reason: 'Клиент передумал',
    });

    const auditRows = await ctx.db.select().from(auditLog);
    const entry = auditRows.find((row) => row.action === 'order.cancelled');
    expect(entry?.entityId).toBe(order.id);
    expect(entry?.metadata).toMatchObject({ from: 'draft', to: 'cancelled', reason: 'Клиент передумал' });

    const detail = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/orders/${order.id}`,
      cookies: logged.cookies,
    });
    const detailBody = detail.json() as OrderBody & { cancelReason: string | null };
    expect(detailBody.status).toBe('cancelled');
    expect(detailBody.cancelReason).toBe('Клиент передумал');
  });

  it('без expectedVersion (старый закэшированный фронт) отмена тоже работает', async () => {
    const { logged, clientId } = await setupOrderCtx();
    await addItem(ctx.app, logged);
    const created = await createOrderResponse(ctx.app, logged, clientId);
    const order = created.json() as OrderBody;

    const response = await postCancel(ctx.app, logged, order.id, { reason: 'Клиент передумал' });

    expect(response.statusCode).toBe(200);
    const body = response.json() as OrderBody & { cancelReason: string | null };
    expect(body.status).toBe('cancelled');
    expect(body.cancelReason).toBe('Клиент передумал');
    expect(body.version).toBe(2);
  });

  it('устаревшая expectedVersion → 409 VERSION_CONFLICT, заказ не меняется', async () => {
    const { logged, clientId } = await setupOrderCtx();
    await addItem(ctx.app, logged, { qty: 1, retail: 12_500, purchase: 10_000 });
    const created = await createOrderResponse(ctx.app, logged, clientId);
    const order = created.json() as OrderBody;

    // Карточку уже изменили другим действием: версия стала 2.
    const changed = await patchItem(ctx.app, logged, order.id, order.items[0]?.id ?? '', {
      retailPriceKopecks: 12_000,
      expectedVersion: 1,
    });
    expect(changed.statusCode).toBe(200);

    const stale = await postCancel(ctx.app, logged, order.id, {
      reason: 'Клиент передумал',
      expectedVersion: 1,
    });

    expect(stale.statusCode).toBe(409);
    expect((stale.json() as ErrorBody).error.code).toBe('VERSION_CONFLICT');

    const [row] = await ctx.db.select().from(orders).where(eq(orders.id, order.id));
    expect(row?.status).toBe('draft');
    expect(row?.version).toBe(2);
    expect(row?.cancelReason).toBeNull();
    const historyRows = await ctx.db
      .select()
      .from(orderStatusHistory)
      .where(eq(orderStatusHistory.orderId, order.id));
    expect(historyRows).toHaveLength(1);
    expect(historyRows.some((item) => item.toStatus === 'cancelled')).toBe(false);
    expect((await ctx.db.select().from(auditLog)).some((item) => item.action === 'order.cancelled')).toBe(false);
  });

  it('валидация: strict-контракт, пустая причина и неверная версия → 400 VALIDATION_ERROR', async () => {
    const { logged, clientId } = await setupOrderCtx();
    await addItem(ctx.app, logged);
    const created = await createOrderResponse(ctx.app, logged, clientId);
    const order = created.json() as OrderBody;

    const invalidPayloads: Array<Record<string, unknown>> = [
      { reason: 'Клиент передумал', expectedVersion: 1, extra: 'лишнее поле' },
      { reason: '   ', expectedVersion: 1 },
      { expectedVersion: 1 },
      { reason: 'Клиент передумал', expectedVersion: 0 },
      { reason: 'Клиент передумал', expectedVersion: -1 },
      { reason: 'Клиент передумал', expectedVersion: 1.5 },
      { reason: 'Клиент передумал', expectedVersion: '1' },
      { reason: 'а'.repeat(1_001), expectedVersion: 1 },
    ];

    for (const payload of invalidPayloads) {
      const response = await postCancel(ctx.app, logged, order.id, payload);
      expect(response.statusCode, JSON.stringify(payload)).toBe(400);
      expect((response.json() as ErrorBody).error.code).toBe('VALIDATION_ERROR');
    }

    const emptyReason = await postCancel(ctx.app, logged, order.id, { reason: '   ', expectedVersion: 1 });
    expect(emptyReason.statusCode).toBe(400);
    expect((emptyReason.json() as ErrorBody).error.message).toBe('Укажите причину отмены');

    const [row] = await ctx.db.select().from(orders).where(eq(orders.id, order.id));
    expect(row?.status).toBe('draft');
    expect(row?.version).toBe(1);
    expect((await ctx.db.select().from(auditLog)).some((item) => item.action === 'order.cancelled')).toBe(false);
  });

  it('повторная отмена → 409 INVALID_TRANSITION', async () => {
    const { logged, clientId } = await setupOrderCtx();
    await addItem(ctx.app, logged);
    const created = await createOrderResponse(ctx.app, logged, clientId);
    const order = created.json() as OrderBody;

    const first = await postCancel(ctx.app, logged, order.id, { reason: 'Клиент передумал', expectedVersion: 1 });
    expect(first.statusCode).toBe(200);

    const again = await postCancel(ctx.app, logged, order.id, { reason: 'Клиент передумал', expectedVersion: 2 });
    expect(again.statusCode).toBe(409);
    expect((again.json() as ErrorBody).error.code).toBe('INVALID_TRANSITION');
  });

  it('RBAC: бухгалтер (нет orders:write) → 403, менеджер отменяет', async () => {
    const { logged, clientId, companyId } = await setupOrderCtx();
    await createStaffUser(ctx.db, companyId, {
      email: 'manager-cancel@example.test',
      role: 'manager',
      password: 'ManagerPassword!123',
    });
    await createStaffUser(ctx.db, companyId, {
      email: 'accountant-cancel@example.test',
      role: 'accountant',
      password: 'AccountantPassword!123',
    });
    await addItem(ctx.app, logged);
    const created = await createOrderResponse(ctx.app, logged, clientId);
    const order = created.json() as OrderBody;

    const accountant = await login(ctx.app, 'accountant-cancel@example.test', 'AccountantPassword!123');
    const forbidden = await postCancel(ctx.app, accountant, order.id, {
      reason: 'Бухгалтер передумал',
      expectedVersion: 1,
    });
    expect(forbidden.statusCode).toBe(403);

    const [stillDraft] = await ctx.db.select().from(orders).where(eq(orders.id, order.id));
    expect(stillDraft?.status).toBe('draft');

    const manager = await login(ctx.app, 'manager-cancel@example.test', 'ManagerPassword!123');
    const allowed = await postCancel(ctx.app, manager, order.id, {
      reason: 'Клиент передумал',
      expectedVersion: 1,
    });
    expect(allowed.statusCode).toBe(200);
    expect((allowed.json() as OrderBody).status).toBe('cancelled');
  });
});
