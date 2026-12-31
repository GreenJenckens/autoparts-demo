import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import {
  auditLog,
  financialEntries,
  payments,
  refunds,
  terminalCommands,
} from '@autopartsdemo/db';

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

function sec(logged: LoggedIn) {
  return requestSecurity(logged.cookies);
}

async function setupOwner(): Promise<{ logged: LoggedIn; clientId: string; companyId: string }> {
  await setupCompany(ctx.app);
  const company = await getCompany(ctx.db);
  const logged = await login(ctx.app);

  const client = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/clients',
    payload: { name: 'Плательщик Тестов', phone: '+7 000 000-00-21' },
    cookies: sec(logged).cookies,
    headers: sec(logged).headers,
  });
  const clientId = (client.json() as { client: { id: string } }).client.id;

  return { logged, clientId, companyId: company.id };
}

async function addCartItem(logged: LoggedIn, qty = 1, retail = 12_500): Promise<void> {
  const response = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/cart/items',
    payload: {
      qty,
      snapshot: {
        supplierId: 'rossko',
        brand: 'BOSCH',
        article: 'PAY-1',
        name: 'Деталь',
        retailPriceKopecks: retail,
        purchasePriceKopecks: 10_000,
        deliveryDays: 1,
        isOriginal: true,
      },
    },
    cookies: sec(logged).cookies,
    headers: sec(logged).headers,
  });

  if (response.statusCode !== 201) throw new Error(`cart: ${response.statusCode} ${response.body}`);
}

async function createOrder(
  logged: LoggedIn,
  clientId: string,
  qty = 1,
  retail = 12_500,
): Promise<{ orderId: string; orderItemId: string; total: number }> {
  await addCartItem(logged, qty, retail);

  const response = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/orders',
    payload: { clientId, requestId: crypto.randomUUID() },
    cookies: sec(logged).cookies,
    headers: sec(logged).headers,
  });
  const body = response.json() as {
    id: string;
    items: Array<{ id: string }>;
    totalRetailKopecks: number;
  };

  if (response.statusCode !== 201) throw new Error(`order: ${response.statusCode} ${response.body}`);

  return { orderId: body.id, orderItemId: body.items[0]?.id ?? '', total: body.totalRetailKopecks };
}

async function makeReady(logged: LoggedIn, orderId: string, qty = 1): Promise<void> {
  const confirmed = await ctx.app.inject({
    method: 'PATCH',
    url: `/api/v1/orders/${orderId}/status`,
    payload: { to: 'confirmed', expectedVersion: 1 },
    cookies: sec(logged).cookies,
    headers: sec(logged).headers,
  });

  if (confirmed.statusCode !== 200) throw new Error(`confirm: ${confirmed.statusCode}`);

  await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/orders/${orderId}/supplier-orders`,
    payload: { supplierId: 'rossko' },
    cookies: sec(logged).cookies,
    headers: sec(logged).headers,
  });

  const queue = await ctx.app.inject({
    method: 'GET',
    url: '/api/v1/warehouse/receipts',
    cookies: logged.cookies,
  });
  const receipt = (
    queue.json() as { items: Array<{ id: string; orderId: string }> }
  ).items.find((item) => item.orderId === orderId);

  if (receipt === undefined) throw new Error('receipt not found');

  const detail = await ctx.app.inject({
    method: 'GET',
    url: `/api/v1/warehouse/receipts/${receipt.id}`,
    cookies: logged.cookies,
  });
  const receiptItemId = (detail.json() as { items: Array<{ id: string; qtyExpected: number }> }).items[0];

  if (receiptItemId === undefined) throw new Error('receipt item not found');

  const recebed = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/warehouse/receipts/${receipt.id}/receive`,
    payload: {
      items: [{ receiptItemId: receiptItemId.id, qty: receiptItemId.qtyExpected }],
      expectedVersion: 1,
    },
    cookies: sec(logged).cookies,
    headers: sec(logged).headers,
  });

  if (recebed.statusCode !== 200) throw new Error(`receive: ${recebed.statusCode} ${recebed.body}`);
  void qty;
}

function pay(
  logged: LoggedIn,
  orderId: string,
  amountKopecks: number,
  method = 'cash',
  requestId: string = crypto.randomUUID(),
) {
  return ctx.app.inject({
    method: 'POST',
    url: `/api/v1/orders/${orderId}/payments`,
    payload: { method, amountKopecks, requestId },
    cookies: sec(logged).cookies,
    headers: sec(logged).headers,
  });
}

describe('платежи и баланс заказа', () => {
  it('unpaid → partial → paid → overpaid, идемпотентность, авто-проводки', async () => {
    const { logged, clientId } = await setupOwner();
    const order = await createOrder(logged, clientId);

    const empty = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/orders/${order.orderId}/payments`,
      cookies: logged.cookies,
    });
    const emptyBody = empty.json() as {
      paymentStatus: string;
      balance: { balanceKopecks: number; paidKopecks: number };
      terminal: { status: string };
      fiscal: { status: string };
    };
    expect(empty.statusCode).toBe(200);
    expect(emptyBody.paymentStatus).toBe('unpaid');
    expect(emptyBody.balance.balanceKopecks).toBe(12_500);
    expect(emptyBody.terminal.status).toBe('blocked_external');
    expect(emptyBody.fiscal.status).toBe('blocked_external');

    const requestId = crypto.randomUUID();
    const first = await pay(logged, order.orderId, 5_000, 'cash', requestId);
    const firstBody = first.json() as { payment: { id: string; status: string } };
    expect(first.statusCode).toBe(201);
    expect(firstBody.payment.status).toBe('succeeded');

    const repeat = await pay(logged, order.orderId, 5_000, 'cash', requestId);
    expect(repeat.statusCode).toBe(201);
    expect((repeat.json() as { payment: { id: string } }).payment.id).toBe(firstBody.payment.id);
    expect((await ctx.db.select().from(payments)).length).toBe(1);
    expect((await ctx.db.select().from(financialEntries)).length).toBe(1);

    const conflict = await pay(logged, order.orderId, 6_000, 'cash', requestId);
    expect(conflict.statusCode).toBe(409);
    expect((conflict.json() as ErrorBody).error.code).toBe('REQUEST_ID_CONFLICT');

    const second = await pay(logged, order.orderId, 7_500, 'cash');
    expect(second.statusCode).toBe(201);

    const partial = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/orders/${order.orderId}/payments`,
      cookies: logged.cookies,
    });
    const partialBody = partial.json() as {
      paymentStatus: string;
      balance: { balanceKopecks: number; paidKopecks: number };
    };
    expect(partialBody.paymentStatus).toBe('paid');
    expect(partialBody.balance.paidKopecks).toBe(12_500);
    expect(partialBody.balance.balanceKopecks).toBe(0);

    await pay(logged, order.orderId, 1_000, 'bank_transfer');
    const overpaid = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/orders/${order.orderId}/payments`,
      cookies: logged.cookies,
    });
    const overpaidBody = overpaid.json() as {
      paymentStatus: string;
      balance: { balanceKopecks: number };
    };
    expect(overpaidBody.paymentStatus).toBe('overpaid');
    expect(overpaidBody.balance.balanceKopecks).toBe(-1_000);
    expect((await ctx.db.select().from(financialEntries)).length).toBe(3);
  });

  it('терминальный платёж: pending + команда blocked_external, баланс не меняется; отмена', async () => {
    const { logged, clientId } = await setupOwner();
    const order = await createOrder(logged, clientId);

    const terminal = await pay(logged, order.orderId, 12_500, 'terminal_card');
    const terminalBody = terminal.json() as { payment: { id: string; status: string } };
    expect(terminal.statusCode).toBe(201);
    expect(terminalBody.payment.status).toBe('pending');

    const after = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/orders/${order.orderId}/payments`,
      cookies: logged.cookies,
    });
    const afterBody = after.json() as {
      paymentStatus: string;
      balance: { paidKopecks: number; balanceKopecks: number };
      payments: Array<{ status: string }>;
    };
    expect(afterBody.paymentStatus).toBe('unpaid');
    expect(afterBody.balance.paidKopecks).toBe(0);
    expect(afterBody.balance.balanceKopecks).toBe(12_500);

    const commands = await ctx.db.select().from(terminalCommands);
    expect(commands).toHaveLength(1);
    expect(commands[0]?.status).toBe('blocked_external');
    expect(commands[0]?.errorCode).toBe('not_configured');

    const cancel = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/payments/${terminalBody.payment.id}/cancel`,
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(cancel.statusCode).toBe(200);
    expect((cancel.json() as { payment: { status: string } }).payment.status).toBe('cancelled');

    const cancelSucceeded = await pay(logged, order.orderId, 1_000, 'cash');
    const succeededId = (cancelSucceeded.json() as { payment: { id: string } }).payment.id;
    const secondCancel = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/payments/${succeededId}/cancel`,
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(secondCancel.statusCode).toBe(409);
  });

  it('возврат: ≤ оплаты, идемпотентность, превышение → 409, авто-проводка refund', async () => {
    const { logged, clientId } = await setupOwner();
    const order = await createOrder(logged, clientId);

    const paid = await pay(logged, order.orderId, 12_500, 'cash');
    const paymentId = (paid.json() as { payment: { id: string } }).payment.id;

    const refundBody = {
      amountKopecks: 5_000,
      requestId: crypto.randomUUID(),
      reason: 'Частичный возврат',
    };
    const refund = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/payments/${paymentId}/refunds`,
      payload: refundBody,
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    const refundId = (refund.json() as { refund: { id: string; status: string } }).refund.id;
    expect(refund.statusCode).toBe(201);
    expect((refund.json() as { refund: { status: string } }).refund.status).toBe('succeeded');

    const repeat = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/payments/${paymentId}/refunds`,
      payload: refundBody,
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect((repeat.json() as { refund: { id: string } }).refund.id).toBe(refundId);
    expect((await ctx.db.select().from(refunds)).length).toBe(1);
    expect(
      (await ctx.db.select().from(financialEntries)).filter((entry) => entry.kind === 'refund'),
    ).toHaveLength(1);

    const tooMuch = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/payments/${paymentId}/refunds`,
      payload: { amountKopecks: 8_000, requestId: crypto.randomUUID(), reason: 'Много' },
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(tooMuch.statusCode).toBe(409);
    expect((tooMuch.json() as ErrorBody).error.code).toBe('REFUND_EXCEEDS_PAID');

    const balance = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/orders/${order.orderId}/payments`,
      cookies: logged.cookies,
    });
    const balanceBody = balance.json() as {
      paymentStatus: string;
      balance: { balanceKopecks: number; refundedKopecks: number };
    };
    expect(balanceBody.balance.refundedKopecks).toBe(5_000);
    expect(balanceBody.balance.balanceKopecks).toBe(5_000);
    expect(balanceBody.paymentStatus).toBe('partial');
  });

  it('два параллельных возврата не превышают сумму оплаты', async () => {
    const { logged, clientId } = await setupOwner();
    const order = await createOrder(logged, clientId);

    const paid = await pay(logged, order.orderId, 10_000, 'cash');
    const paymentId = (paid.json() as { payment: { id: string } }).payment.id;

    const refundOnce = () =>
      ctx.app.inject({
        method: 'POST',
        url: `/api/v1/payments/${paymentId}/refunds`,
        payload: { amountKopecks: 10_000, requestId: crypto.randomUUID(), reason: 'Гонка' },
        cookies: sec(logged).cookies,
        headers: sec(logged).headers,
      });

    const responses = await Promise.all([refundOnce(), refundOnce()]);
    expect(responses.map((response) => response.statusCode).sort()).toEqual([201, 409]);
    expect(
      responses
        .filter((response) => response.statusCode === 409)
        .map((response) => (response.json() as ErrorBody).error.code),
    ).toContain('REFUND_EXCEEDS_PAID');

    const storedRefunds = await ctx.db.select().from(refunds);
    expect(storedRefunds.reduce((sum, refund) => sum + refund.amountKopecks, 0)).toBe(10_000);
  });
});

describe('правило выдачи при задолженности', () => {
  it('unpaid issue → 409 ORDER_NOT_PAID; owner allowDebt+reason → 200 и аудит; без reason → 400', async () => {
    const { logged, clientId } = await setupOwner();
    const order = await createOrder(logged, clientId);
    await makeReady(logged, order.orderId);

    const notPaid = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/orders/${order.orderId}/issue`,
      payload: {},
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(notPaid.statusCode).toBe(409);
    expect((notPaid.json() as ErrorBody).error.code).toBe('ORDER_NOT_PAID');
    expect((notPaid.json() as ErrorBody).error.message).toContain('баланс');

    const noReason = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/orders/${order.orderId}/issue`,
      payload: { allowDebt: true },
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(noReason.statusCode).toBe(400);

    const allowed = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/orders/${order.orderId}/issue`,
      payload: { allowDebt: true, reason: 'Постоянный клиент, оплатит позже' },
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(allowed.statusCode).toBe(200);
    expect((allowed.json() as { status: string }).status).toBe('issued');

    const actions = (await ctx.db.select({ action: auditLog.action }).from(auditLog)).map(
      (row) => row.action,
    );
    expect(actions).toContain('order.issued_with_debt');
  });

  it('менеджер: оплата разрешена, override долга запрещён; после оплаты issue успешен', async () => {
    const { logged, clientId, companyId } = await setupOwner();
    await createStaffUser(ctx.db, companyId, {
      email: 'manager@example.test',
      role: 'manager',
      password: 'ManagerPassword!123',
    });

    const first = await createOrder(logged, clientId);
    await makeReady(logged, first.orderId);

    const manager = await login(ctx.app, 'manager@example.test', 'ManagerPassword!123');
    const managerDebt = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/orders/${first.orderId}/issue`,
      payload: { allowDebt: true, reason: 'Хочу так' },
      cookies: sec(manager).cookies,
      headers: sec(manager).cookies ? sec(manager).headers : {},
    });
    expect([403, 409]).toContain(managerDebt.statusCode);

    const paidByManager = await pay(manager, first.orderId, 12_500, 'cash');
    expect(paidByManager.statusCode).toBe(201);

    const issue = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/orders/${first.orderId}/issue`,
      payload: {},
      cookies: sec(manager).cookies,
      headers: sec(manager).headers,
    });
    expect(issue.statusCode).toBe(200);
    expect((issue.json() as { status: string }).status).toBe('issued');
  });
});

describe('финансовый журнал', () => {
  it('категории, записи, фильтры, итоги, сторно и запрет повторного сторно', async () => {
    const { logged } = await setupOwner();

    const incomeCategory = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/categories',
      payload: { kind: 'income', name: 'Продажи' },
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    const incomeCategoryId = (incomeCategory.json() as { category: { id: string } }).category.id;
    expect(incomeCategory.statusCode).toBe(201);

    const duplicate = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/categories',
      payload: { kind: 'income', name: 'продажи' },
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(duplicate.statusCode).toBe(409);

    const incomeEntry = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/entries',
      payload: {
        kind: 'income',
        categoryId: incomeCategoryId,
        account: 'cash',
        amountKopecks: 10_000,
        occurredAt: '2026-11-06',
        comment: 'Ручная выручка',
      },
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    const incomeEntryId = (incomeEntry.json() as { entry: { id: string } }).entry.id;
    expect(incomeEntry.statusCode).toBe(201);

    const expenseEntry = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/entries',
      payload: {
        kind: 'expense',
        account: 'bank',
        amountKopecks: 3_000,
        occurredAt: '2026-11-06',
      },
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(expenseEntry.statusCode).toBe(201);

    const list = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/finance/entries?from=2026-11-06&to=2026-11-06',
      cookies: logged.cookies,
    });
    expect((list.json() as { items: unknown[] }).items).toHaveLength(2);

    const onlyIncome = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/finance/entries?kind=income',
      cookies: logged.cookies,
    });
    expect((onlyIncome.json() as { items: unknown[] }).items).toHaveLength(1);

    const summary = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/finance/summary?from=2026-11-01&to=2026-11-30',
      cookies: logged.cookies,
    });
    expect(summary.json()).toEqual({ income: 10_000, expense: 3_000, refunds: 0, net: 7_000 });

    const reversal = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/finance/entries/${incomeEntryId}/reverse`,
      payload: { reason: 'Ошибочная запись' },
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    const reversalBody = reversal.json() as { entry: { kind: string; amountKopecks: number; reversalOfId: string } };
    expect(reversal.statusCode).toBe(201);
    expect(reversalBody.entry.kind).toBe('reversal');
    expect(reversalBody.entry.amountKopecks).toBe(-10_000);
    expect(reversalBody.entry.reversalOfId).toBe(incomeEntryId);

    const repeated = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/finance/entries/${incomeEntryId}/reverse`,
      payload: { reason: 'Ещё раз' },
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(repeated.statusCode).toBe(409);

    const afterSummary = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/finance/summary?from=2026-11-01&to=${new Date(Date.now() + 86_400_000).toISOString().slice(0,10)}`,
      cookies: logged.cookies,
    });
    expect(afterSummary.json()).toEqual({ income: 10_000, expense: 3_000, refunds: 0, net: -3_000 });

    const actions = (await ctx.db.select({ action: auditLog.action }).from(auditLog)).map(
      (row) => row.action,
    );
    expect(actions).toContain('finance.entry_created');
    expect(actions).toContain('finance.entry_reversed');
  });

  it('сторно расхода обнуляет итог и не уменьшает его повторно', async () => {
    const { logged } = await setupOwner();

    const expense = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/entries',
      payload: {
        kind: 'expense',
        account: 'bank',
        amountKopecks: 3_000,
        occurredAt: '2026-11-07',
      },
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(expense.statusCode).toBe(201);
    const expenseId = (expense.json() as { entry: { id: string } }).entry.id;

    const before = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/finance/summary?from=2026-11-01&to=2026-11-30',
      cookies: logged.cookies,
    });
    expect(before.json()).toEqual({ income: 0, expense: 3_000, refunds: 0, net: -3_000 });

    const reversal = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/finance/entries/${expenseId}/reverse`,
      payload: { reason: 'Ошибочный расход' },
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(reversal.statusCode).toBe(201);
    expect((reversal.json() as { entry: { amountKopecks: number } }).entry.amountKopecks).toBe(
      3_000,
    );

    const after = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/finance/summary?from=2026-11-01&to=${new Date(Date.now() + 86_400_000).toISOString().slice(0,10)}`,
      cookies: logged.cookies,
    });
    expect(after.json()).toEqual({ income: 0, expense: 3_000, refunds: 0, net: 0 });

    const repeated = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/finance/entries/${expenseId}/reverse`,
      payload: { reason: 'Ещё раз' },
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(repeated.statusCode).toBe(409);
  });

  it('RBAC: accountant ведёт журнал, но не платит; manager платит, но не пишет журнал', async () => {
    const { logged, clientId, companyId } = await setupOwner();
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

    const order = await createOrder(logged, clientId);

    const accountant = await login(ctx.app, 'accountant@example.test', 'AccountantPassword!123');
    const manager = await login(ctx.app, 'manager@example.test', 'ManagerPassword!123');

    const accountantEntry = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/entries',
      payload: { kind: 'income', account: 'cash', amountKopecks: 1_000, occurredAt: '2026-11-06' },
      cookies: sec(accountant).cookies,
      headers: sec(accountant).headers,
    });
    expect(accountantEntry.statusCode).toBe(201);

    const accountantReadPayments = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/orders/${order.orderId}/payments`,
      cookies: accountant.cookies,
    });
    expect(accountantReadPayments.statusCode).toBe(200);

    const accountantPay = await pay(accountant, order.orderId, 1_000, 'cash');
    expect(accountantPay.statusCode).toBe(403);
    expect((accountantPay.json() as ErrorBody).error.code).toBe('FORBIDDEN');

    const managerPay = await pay(manager, order.orderId, 1_000, 'cash');
    expect(managerPay.statusCode).toBe(201);

    const managerEntry = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/entries',
      payload: { kind: 'income', account: 'cash', amountKopecks: 500, occurredAt: '2026-11-06' },
      cookies: sec(manager).cookies,
      headers: sec(manager).headers,
    });
    expect(managerEntry.statusCode).toBe(403);

    const managerReadJournal = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/finance/entries',
      cookies: manager.cookies,
    });
    // Срез 7: журнал и итоги компании — зона владельца и бухгалтера, у менеджера finance:read больше нет.
    expect(managerReadJournal.statusCode).toBe(403);
    expect((managerReadJournal.json() as ErrorBody).error.code).toBe('FORBIDDEN');

    for (const url of ['/api/v1/finance/summary', '/api/v1/finance/categories']) {
      const managerRead = await ctx.app.inject({ method: 'GET', url, cookies: manager.cookies });
      expect(managerRead.statusCode, url).toBe(403);
    }

    const terminal = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/terminal/status',
      cookies: logged.cookies,
    });
    expect(terminal.statusCode).toBe(200);
    expect((terminal.json() as { status: string }).status).toBe('blocked_external');

    const fiscal = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/fiscal/status',
      cookies: accountant.cookies,
    });
    expect(fiscal.statusCode).toBe(200);
    expect((fiscal.json() as { status: string }).status).toBe('blocked_external');
  });
});

void eq;
