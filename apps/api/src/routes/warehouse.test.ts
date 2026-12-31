import { describe, expect, it } from 'vitest';

import { lots } from '@autopartsdemo/db';

import {
  createStaffUser,
  getCompany,
  login,
  requestSecurity,
  setupCompany,
  useTestApp,
  type ErrorBody,
  type LoggedIn,
} from '../test/helpers.js';

const ctx = useTestApp();

async function lotCount(): Promise<number> {
  return (await ctx.db.select().from(lots)).length;
}

function sec(logged: LoggedIn) {
  return requestSecurity(logged.cookies);
}

interface ReceiptFlowCtx {
  readonly logged: LoggedIn;
  readonly orderId: string;
  readonly orderItemId: string;
  readonly receiptId: string;
  readonly receiptItemId: string;
}

async function setupSupplierOrderFlow(qty = 3, withSupplierOrder = true): Promise<ReceiptFlowCtx> {
  await setupCompany(ctx.app);
  const logged = await login(ctx.app);

  const client = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/clients',
    payload: { name: 'Клиент Склада', phone: '+7 000 000-00-29' },
    cookies: sec(logged).cookies,
    headers: sec(logged).headers,
  });
  const clientId = (client.json() as { client: { id: string } }).client.id;

  await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/cart/items',
    payload: {
      qty: qty,
      snapshot: {
        supplierId: 'rossko',
        brand: 'BOSCH',
        article: 'WH-1',
        name: 'Фильтр',
        retailPriceKopecks: 12_500,
        purchasePriceKopecks: 10_000,
      },
    },
    cookies: sec(logged).cookies,
    headers: sec(logged).headers,
  });

  const orderResponse = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/orders',
    payload: { clientId, requestId: crypto.randomUUID() },
    cookies: sec(logged).cookies,
    headers: sec(logged).headers,
  });
  const order = orderResponse.json() as { id: string; items: Array<{ id: string }> };

  await ctx.app.inject({
    method: 'PATCH',
    url: `/api/v1/orders/${order.id}/status`,
    payload: { to: 'confirmed', expectedVersion: 1 },
    cookies: sec(logged).cookies,
    headers: sec(logged).headers,
  });
  if (withSupplierOrder) {
    await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/orders/${order.id}/supplier-orders`,
      payload: { supplierId: 'rossko' },
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
  }

  const receiptsResponse = await ctx.app.inject({
    method: 'GET',
    url: '/api/v1/warehouse/receipts',
    cookies: logged.cookies,
  });
  const receipt = (receiptsResponse.json() as { items: Array<{ id: string }> }).items[0];

  if (receipt === undefined) {
    throw new Error('Приёмка не создана при оформлении заказа');
  }

  const receiptDetail = await ctx.app.inject({
    method: 'GET',
    url: `/api/v1/warehouse/receipts/${receipt.id}`,
    cookies: logged.cookies,
  });
  const receiptItem = (receiptDetail.json() as { items: Array<{ id: string }> }).items[0];

  if (receiptItem === undefined) {
    throw new Error('Позиция приёмки не найдена');
  }

  return {
    logged,
    orderId: order.id,
    orderItemId: order.items[0]?.id ?? '',
    receiptId: receipt.id,
    receiptItemId: receiptItem.id,
  };
}

function receive(
  flow: ReceiptFlowCtx,
  qty: number,
  expectedVersion: number,
  receiptItemId: string = flow.receiptItemId,
) {
  return ctx.app.inject({
    method: 'POST',
    url: `/api/v1/warehouse/receipts/${flow.receiptId}/receive`,
    payload: { items: [{ receiptItemId, qty }], expectedVersion },
    cookies: sec(flow.logged).cookies,
    headers: sec(flow.logged).headers,
  });
}

describe('приёмка, партии, резервы', () => {
  it('заказ без закупки (confirmed): полная приёмка переводит в ready и открывает выдачу', async () => {
    const flow = await setupSupplierOrderFlow(2, false);

    const received = await receive(flow, 2, 1);
    expect(received.statusCode).toBe(200);
    const body = received.json() as { receipt: { status: string }; order: { status: string } };
    expect(body.receipt.status).toBe('received');
    expect(body.order.status).toBe('ready');

    const detail = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/orders/${flow.orderId}`,
      cookies: flow.logged.cookies,
    });
    const order = detail.json() as {
      status: string;
      history: Array<{ fromStatus: string | null; toStatus: string }>;
      availableActions: string[];
    };
    expect(order.status).toBe('ready');
    expect(order.history.map((entry) => entry.toStatus)).toEqual(['draft', 'confirmed', 'received', 'ready']);
    expect(order.availableActions).toContain('issue_with_debt');
  });


  it('частичная → полная приёмка: партии, резервы, движения, статусы заказа; повтор защищён версией', async () => {
    const flow = await setupSupplierOrderFlow();

    const first = await receive(flow, 2, 1);
    const firstBody = first.json() as {
      receipt: { status: string; version: number; items: Array<{ qtyReceived: number }> };
      order: { status: string };
    };

    expect(first.statusCode).toBe(200);
    expect(firstBody.receipt.status).toBe('partially_received');
    expect(firstBody.receipt.version).toBe(2);
    expect(firstBody.receipt.items[0]?.qtyReceived).toBe(2);
    expect(firstBody.order.status).toBe('received');

    const lotsAfterFirst = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/warehouse/lots',
      cookies: flow.logged.cookies,
    });
    const lotItems = (lotsAfterFirst.json() as { items: Array<{ qtyReceived: number; qtyRemaining: number }> }).items;
    expect(lotItems).toHaveLength(1);
    expect(lotItems[0]).toMatchObject({ qtyReceived: 2, qtyRemaining: 2 });

    const movements = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/warehouse/movements',
      cookies: flow.logged.cookies,
    });
    const movementItems = (movements.json() as { items: Array<{ kind: string; qty: number }> }).items;
    expect(movementItems.filter((item) => item.kind === 'receipt_in')).toHaveLength(1);
    expect(movementItems[0]).toMatchObject({ kind: 'receipt_in', qty: 2 });

    // Повтор с той же expectedVersion не создаёт дублей партий/резервов.
    const repeat = await receive(flow, 1, 1);
    expect(repeat.statusCode).toBe(409);
    expect((repeat.json() as ErrorBody).error.code).toBe('VERSION_CONFLICT');
    expect(await lotCount()).toBe(1);

    const tooMany = await receive(flow, 2, 2);
    expect(tooMany.statusCode).toBe(409);
    expect((tooMany.json() as ErrorBody).error.code).toBe('QTY_EXCEEDS_EXPECTED');

    const second = await receive(flow, 1, 2);
    const secondBody = second.json() as { receipt: { status: string }; order: { status: string } };
    expect(second.statusCode).toBe(200);
    expect(secondBody.receipt.status).toBe('received');
    expect(secondBody.order.status).toBe('ready');

    const orderDetail = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/orders/${flow.orderId}`,
      cookies: flow.logged.cookies,
    });
    const order = orderDetail.json() as { status: string; history: Array<{ fromStatus: string | null; toStatus: string }>; availableActions: string[] };
    expect(order.status).toBe('ready');
    expect(order.history.map((entry) => entry.toStatus)).toEqual([
      'draft',
      'confirmed',
      'supplier_ordered',
      'received',
      'ready',
    ]);
    expect(order.availableActions).toContain('issue_with_debt');
  });

  it('A01: повтор receiptItemId в одном запросе приёмки отклоняется без частичных записей', async () => {
    const flow = await setupSupplierOrderFlow(1);

    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/warehouse/receipts/${flow.receiptId}/receive`,
      payload: {
        items: [
          { receiptItemId: flow.receiptItemId, qty: 1 },
          { receiptItemId: flow.receiptItemId, qty: 1 },
        ],
        expectedVersion: 1,
      },
      cookies: sec(flow.logged).cookies,
      headers: sec(flow.logged).headers,
    });

    expect(response.statusCode).toBe(400);
    expect((response.json() as ErrorBody).error.code).toBe('VALIDATION_ERROR');

    // Никаких частичных записей: ни партий, ни движений, ни изменения принятого количества.
    expect(await lotCount()).toBe(0);

    const movements = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/warehouse/movements',
      cookies: flow.logged.cookies,
    });
    expect((movements.json() as { items: unknown[] }).items).toHaveLength(0);

    const detail = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/warehouse/receipts/${flow.receiptId}`,
      cookies: flow.logged.cookies,
    });
    const receipt = detail.json() as { version: number; items: Array<{ qtyReceived: number }> };
    expect(receipt.version).toBe(1);
    expect(receipt.items[0]?.qtyReceived).toBe(0);

    // После исправления такая же приёмка одной строкой проходит.
    const valid = await receive(flow, 1, 1);
    expect(valid.statusCode).toBe(200);
    expect(await lotCount()).toBe(1);
  });

  it('невалидная позиция приёмки → 400 и никаких партий (транзакционный откат)', async () => {
    const flow = await setupSupplierOrderFlow();

    const response = await receive(flow, 1, 1, crypto.randomUUID());
    expect(response.statusCode).toBe(400);
    expect((response.json() as ErrorBody).error.code).toBe('VALIDATION_ERROR');
    expect(await lotCount()).toBe(0);
  });
});

describe('выдача и возвраты', () => {
  async function readyOrder(): Promise<ReceiptFlowCtx> {
    const flow = await setupSupplierOrderFlow();
    await receive(flow, 3, 1);
    return flow;
  }

  /** SWD-025: выдача требует оплаты (маршрут issue проверяет баланс). */
  async function payOrder(flow: ReceiptFlowCtx, amountKopecks = 37_500): Promise<void> {
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/orders/${flow.orderId}/payments`,
      payload: { method: 'cash', amountKopecks, requestId: crypto.randomUUID() },
      cookies: sec(flow.logged).cookies,
      headers: sec(flow.logged).headers,
    });

    if (response.statusCode !== 201) {
      throw new Error(`оплата не прошла: ${response.statusCode} ${response.body}`);
    }
  }

  it('availableActions: частичная выдача → return_customer; полная → issued + return_customer; после полного возврата — нет (task-22)', async () => {
    const flow = await readyOrder();
    await payOrder(flow);

    const partial = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/orders/${flow.orderId}/issue`,
      payload: { items: [{ orderItemId: flow.orderItemId, qty: 1 }] },
      cookies: sec(flow.logged).cookies,
      headers: sec(flow.logged).headers,
    });
    const partialBody = partial.json() as { status: string; availableActions: string[] };

    expect(partial.statusCode).toBe(200);
    expect(partialBody.status).toBe('ready');
    expect(partialBody.availableActions).toEqual(
      expect.arrayContaining(['issue', 'return_customer']),
    );

    const full = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/orders/${flow.orderId}/issue`,
      payload: {},
      cookies: sec(flow.logged).cookies,
      headers: sec(flow.logged).headers,
    });
    const fullBody = full.json() as { status: string; availableActions: string[] };

    expect(full.statusCode).toBe(200);
    expect(fullBody.status).toBe('issued');
    expect(fullBody.availableActions).toContain('return_customer');
    expect(fullBody.availableActions).not.toContain('issue');

    const returned = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/orders/${flow.orderId}/returns`,
      payload: { items: [{ orderItemId: flow.orderItemId, qty: 3 }], reason: 'Полный возврат' },
      cookies: sec(flow.logged).cookies,
      headers: sec(flow.logged).headers,
    });
    const returnedBody = returned.json() as { availableActions: string[] };

    expect(returned.statusCode).toBe(200);
    expect(returnedBody.availableActions).not.toContain('return_customer');
  });

  it('частичная и полная выдача, запрет выдачи больше резерва, движения и документы', async () => {
    const flow = await readyOrder();
    await payOrder(flow);

    const over = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/orders/${flow.orderId}/issue`,
      payload: { items: [{ orderItemId: flow.orderItemId, qty: 4 }] },
      cookies: sec(flow.logged).cookies,
      headers: sec(flow.logged).headers,
    });
    expect(over.statusCode).toBe(409);
    expect((over.json() as ErrorBody).error.code).toBe('QTY_EXCEEDS_RESERVED');

    const partial = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/orders/${flow.orderId}/issue`,
      payload: { items: [{ orderItemId: flow.orderItemId, qty: 2 }] },
      cookies: sec(flow.logged).cookies,
      headers: sec(flow.logged).headers,
    });
    const partialBody = partial.json() as {
      status: string;
      items: Array<{ issuedQty: number; qty: number }>;
      issues: Array<{ items: Array<{ qty: number }> }>;
    };

    expect(partial.statusCode).toBe(200);
    expect(partialBody.status).toBe('ready');
    expect(partialBody.items[0]?.issuedQty).toBe(2);
    expect(partialBody.issues).toHaveLength(1);

    const remainingAfterPartial = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/warehouse/lots',
      cookies: flow.logged.cookies,
    });
    const remainingQty = (remainingAfterPartial.json() as { items: Array<{ qtyRemaining: number }> }).items.reduce(
      (sum, lot) => sum + lot.qtyRemaining,
      0,
    );
    expect(remainingQty).toBe(1);

    // По умолчанию выдаются все активные резервы → заказ issued.
    const full = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/orders/${flow.orderId}/issue`,
      payload: {},
      cookies: sec(flow.logged).cookies,
      headers: sec(flow.logged).headers,
    });
    const fullBody = full.json() as { status: string; items: Array<{ issuedQty: number }>; issues: unknown[] };

    expect(full.statusCode).toBe(200);
    expect(fullBody.status).toBe('issued');
    expect(fullBody.items[0]?.issuedQty).toBe(3);
    expect(fullBody.issues).toHaveLength(2);

    const movements = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/warehouse/movements',
      cookies: flow.logged.cookies,
    });
    const issueMovements = (movements.json() as { items: Array<{ kind: string; qty: number }> }).items.filter(
      (item) => item.kind === 'issue_out',
    );
    expect(issueMovements).toHaveLength(2);
    expect(issueMovements.every((item) => item.qty < 0)).toBe(true);

    const issues = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/orders/${flow.orderId}/issues`,
      cookies: flow.logged.cookies,
    });
    expect((issues.json() as { items: unknown[] }).items).toHaveLength(2);
  });

  it('возврат покупателя ≤ выданного, затем возврат поставщику ≤ остатка; превышения → 409', async () => {
    const flow = await readyOrder();
    await payOrder(flow);
    await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/orders/${flow.orderId}/issue`,
      payload: {},
      cookies: sec(flow.logged).cookies,
      headers: sec(flow.logged).headers,
    });

    const tooMuch = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/orders/${flow.orderId}/returns`,
      payload: { items: [{ orderItemId: flow.orderItemId, qty: 5 }], reason: 'Брак' },
      cookies: sec(flow.logged).cookies,
      headers: sec(flow.logged).headers,
    });
    expect(tooMuch.statusCode).toBe(409);
    expect((tooMuch.json() as ErrorBody).error.code).toBe('QTY_EXCEEDS_ISSUED');

    const customerReturn = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/orders/${flow.orderId}/returns`,
      payload: { items: [{ orderItemId: flow.orderItemId, qty: 1 }], reason: 'Не подошла деталь' },
      cookies: sec(flow.logged).cookies,
      headers: sec(flow.logged).headers,
    });
    const returnBody = customerReturn.json() as {
      items: Array<{ returnedQty: number }>;
      returns: Array<{ kind: string; status: string; items: Array<{ qty: number }> }>;
    };

    expect(customerReturn.statusCode).toBe(200);
    expect(returnBody.items[0]?.returnedQty).toBe(1);
    expect(returnBody.returns[0]?.kind).toBe('customer');
    expect(returnBody.returns[0]?.status).toBe('completed');

    const tooMuchSupplier = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/orders/${flow.orderId}/supplier-returns`,
      payload: {
        supplierId: 'rossko',
        items: [{ orderItemId: flow.orderItemId, qty: 100 }],
        reason: 'Возврат излишка',
      },
      cookies: sec(flow.logged).cookies,
      headers: sec(flow.logged).headers,
    });
    expect(tooMuchSupplier.statusCode).toBe(409);
    expect((tooMuchSupplier.json() as ErrorBody).error.code).toBe('QTY_EXCEEDS_REMAINING');

    const supplierReturn = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/orders/${flow.orderId}/supplier-returns`,
      payload: {
        supplierId: 'rossko',
        items: [{ orderItemId: flow.orderItemId, qty: 1 }],
        reason: 'Возврат поставщику',
      },
      cookies: sec(flow.logged).cookies,
      headers: sec(flow.logged).headers,
    });
    const supplierBody = supplierReturn.json() as {
      returns: Array<{ kind: string; supplierId: string; items: Array<{ qty: number }> }>;
    };

    expect(supplierReturn.statusCode).toBe(200);
    const supplierDoc = supplierBody.returns.find((item) => item.kind === 'supplier');
    expect(supplierDoc?.supplierId).toBe('rossko');

    const movements = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/warehouse/movements',
      cookies: flow.logged.cookies,
    });
    const kinds = (movements.json() as { items: Array<{ kind: string }> }).items.map((item) => item.kind);
    expect(kinds).toContain('return_in');
    expect(kinds).toContain('supplier_return_out');

    const returnsList = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/orders/${flow.orderId}/returns`,
      cookies: flow.logged.cookies,
    });
    expect((returnsList.json() as { items: unknown[] }).items).toHaveLength(2);
  });

  it('A02: возврат поставщику не уменьшает доступный возврат покупателя', async () => {
    const flow = await setupSupplierOrderFlow(2);
    await receive(flow, 2, 1);
    await payOrder(flow, 25_000);

    // Выдаём покупателю 1 из 2.
    const issue = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/orders/${flow.orderId}/issue`,
      payload: { items: [{ orderItemId: flow.orderItemId, qty: 1 }] },
      cookies: sec(flow.logged).cookies,
      headers: sec(flow.logged).headers,
    });
    expect(issue.statusCode).toBe(200);

    // Оставшуюся 1 возвращаем поставщику.
    const supplierReturn = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/orders/${flow.orderId}/supplier-returns`,
      payload: {
        supplierId: 'rossko',
        items: [{ orderItemId: flow.orderItemId, qty: 1 }],
        reason: 'Излишек поставки',
      },
      cookies: sec(flow.logged).cookies,
      headers: sec(flow.logged).headers,
    });
    expect(supplierReturn.statusCode).toBe(200);

    // Законный возврат покупателя своей выданной единицы не должен зависеть от возврата поставщику.
    const customerReturn = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/orders/${flow.orderId}/returns`,
      payload: { items: [{ orderItemId: flow.orderItemId, qty: 1 }], reason: 'Не подошла деталь' },
      cookies: sec(flow.logged).cookies,
      headers: sec(flow.logged).headers,
    });
    expect(customerReturn.statusCode, customerReturn.body).toBe(200);
    expect((customerReturn.json() as { items: Array<{ returnedQty: number }> }).items[0]?.returnedQty).toBe(1);

    // Повторный возврат той же единицы покупателем → 409.
    const repeat = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/orders/${flow.orderId}/returns`,
      payload: { items: [{ orderItemId: flow.orderItemId, qty: 1 }], reason: 'Повтор' },
      cookies: sec(flow.logged).cookies,
      headers: sec(flow.logged).headers,
    });
    expect(repeat.statusCode).toBe(409);
    expect((repeat.json() as ErrorBody).error.code).toBe('QTY_EXCEEDS_ISSUED');
  });

  it('RBAC: accountant → 403 на склад; manager (warehouse:write) видит приёмки', async () => {
    const flow = await readyOrder();
    await payOrder(flow);
    const company = await getCompany(ctx.db);

    await createStaffUser(ctx.db, company.id, {
      email: 'accountant@example.test',
      role: 'accountant',
      password: 'AccountantPassword!123',
    });
    await createStaffUser(ctx.db, company.id, {
      email: 'manager@example.test',
      role: 'manager',
      password: 'ManagerPassword!123',
    });

    const accountant = await login(ctx.app, 'accountant@example.test', 'AccountantPassword!123');
    const accountantReceipts = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/warehouse/receipts',
      cookies: accountant.cookies,
    });
    expect(accountantReceipts.statusCode).toBe(403);

    const accountantIssues = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/orders/${flow.orderId}/issues`,
      cookies: accountant.cookies,
    });
    expect(accountantIssues.statusCode).toBe(200);

    const manager = await login(ctx.app, 'manager@example.test', 'ManagerPassword!123');
    const managerReceipts = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/warehouse/receipts',
      cookies: manager.cookies,
    });
    expect(managerReceipts.statusCode).toBe(200);

    const managerLots = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/warehouse/lots',
      cookies: manager.cookies,
    });
    expect(managerLots.statusCode).toBe(200);

    const unknownReceipt = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/warehouse/receipts/${crypto.randomUUID()}`,
      cookies: flow.logged.cookies,
    });
    expect(unknownReceipt.statusCode).toBe(404);
  });
});
