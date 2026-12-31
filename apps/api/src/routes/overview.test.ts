import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { orders, receipts } from '@autopartsdemo/db';

import { todayDemoCity } from '../lib/local-date.js';
import { getSummary, reverseEntry } from '../services/finance.js';
import {
  createStaffUser,
  getCompany,
  login,
  setupCompany,
  useTestApp,
  type ErrorBody,
} from '../test/helpers.js';
import { createMixedRegistry } from '../test/fakes.js';
import {
  seedFinancialEntry,
  seedOrder,
  seedPrintDocument,
} from '../test/fixtures.js';

const MANAGER_EMAIL = 'overview.manager@example.test';
const MANAGER_PASSWORD = 'ManagerPassword!123';
const ACCOUNTANT_EMAIL = 'overview.accountant@example.test';
const ACCOUNTANT_PASSWORD = 'AccountantPassword!123';

interface OverviewBody {
  generatedAt: string;
  timezone: string;
  orders: { total: number; byStatus: Record<string, number>; active: number };
  clients: { total: number };
  warehouse: { lotsWithStock: number; remainingQty: number };
  receipts: { awaiting: number };
  documents: { last7Days: number };
  finance: {
    todayIncomeKopecks: number;
    todayExpenseKopecks: number;
    todayRefundKopecks: number;
    todayReversalKopecks: number;
    ordersWithDebt: number;
  } | null;
  suppliers: { ready: number; blockedExternal: number; error: number };
}

async function insertOrder(
  ctx: ReturnType<typeof useTestApp>,
  companyId: string,
  status: string,
  totalRetailKopecks: number,
): Promise<string> {
  const rows = await ctx.db
    .insert(orders)
    .values({
      companyId,
      clientId: null,
      clientName: 'Без клиента',
      clientPhone: '+7 000 000-00-01',
      status,
      totalRetailKopecks,
      totalPurchaseKopecks: null,
      requestId: randomUUID(),
    })
    .returning({ id: orders.id });
  const order = rows[0];

  if (order === undefined) {
    throw new Error('Не удалось создать заказ');
  }

  return order.id;
}

describe('GET /api/v1/overview', () => {
  const ctx = useTestApp();

  it('пустая компания: честные нули, 7 blocked_external, timezone Etc/GMT-6', async () => {
    await setupCompany(ctx.app);
    const logged = await login(ctx.app);

    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/overview',
      cookies: logged.cookies,
    });
    const body = response.json() as OverviewBody;

    expect(response.statusCode).toBe(200);
    expect(body.timezone).toBe('Etc/GMT-6');
    expect(Number.isNaN(new Date(body.generatedAt).getTime())).toBe(false);
    expect(body.orders).toEqual({ total: 0, byStatus: {}, active: 0 });
    expect(body.clients).toEqual({ total: 0 });
    expect(body.warehouse).toEqual({ lotsWithStock: 0, remainingQty: 0 });
    expect(body.receipts).toEqual({ awaiting: 0 });
    expect(body.documents).toEqual({ last7Days: 0 });
    expect(body.finance).toEqual({
      todayIncomeKopecks: 0,
      todayExpenseKopecks: 0,
      todayRefundKopecks: 0,
      todayReversalKopecks: 0,
      ordersWithDebt: 0,
    });
    // Без ключей поставщиков — честные 10 blocked_external, не «подключено».
    expect(body.suppliers).toEqual({ ready: 0, blockedExternal: 10, error: 0 });
  });

  it('реальные счётчики компании: заказы, клиенты, склад, приёмки, документы, финансы, долг', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const logged = await login(ctx.app);

    const draftOrder = await seedOrder(ctx.db, {
      companyId: company.id,
      userId: logged.user.id,
      clientName: 'Клиент А',
      qty: 3,
      retailPriceKopecks: 25_000,
      purchasePriceKopecks: 15_000,
      status: 'draft',
    });
    expect(draftOrder.totalRetailKopecks).toBe(75_000);

    await seedOrder(ctx.db, {
      companyId: company.id,
      userId: logged.user.id,
      clientName: 'Клиент Б',
      qty: 2,
      retailPriceKopecks: 25_000,
      purchasePriceKopecks: 15_000,
      status: 'ready',
    });

    const issuedOrderId = await insertOrder(ctx, company.id, 'issued', 12_500);
    await insertOrder(ctx, company.id, 'cancelled', 10_000);

    // Приёмка в работе — awaiting.
    await ctx.db.insert(receipts).values({
      companyId: company.id,
      orderId: issuedOrderId,
      status: 'draft',
    });

    // Документ за последние 7 дней и старый документ (не считается).
    await seedPrintDocument(ctx.db, { companyId: company.id, userId: logged.user.id });
    await seedPrintDocument(ctx.db, {
      companyId: company.id,
      userId: logged.user.id,
      createdAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000),
    });

    const today = todayDemoCity();
    await seedFinancialEntry(ctx.db, {
      companyId: company.id,
      userId: logged.user.id,
      kind: 'income',
      amountKopecks: 500_000,
      occurredAt: today,
    });
    await seedFinancialEntry(ctx.db, {
      companyId: company.id,
      userId: logged.user.id,
      kind: 'expense',
      amountKopecks: 100_000,
      occurredAt: today,
    });
    await seedFinancialEntry(ctx.db, {
      companyId: company.id,
      userId: logged.user.id,
      kind: 'refund',
      amountKopecks: 50_000,
      occurredAt: today,
    });

    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/overview',
      cookies: logged.cookies,
    });
    const body = response.json() as OverviewBody;

    expect(response.statusCode).toBe(200);
    expect(body.orders.total).toBe(4);
    expect(body.orders.byStatus).toEqual({ draft: 1, ready: 1, issued: 1, cancelled: 1 });
    expect(body.orders.active).toBe(2);
    expect(body.clients.total).toBe(2);
    expect(body.warehouse).toEqual({ lotsWithStock: 2, remainingQty: 5 });
    expect(body.receipts.awaiting).toBe(1);
    expect(body.documents.last7Days).toBe(1);
    expect(body.finance).toEqual({
      todayIncomeKopecks: 500_000,
      todayExpenseKopecks: 100_000,
      todayRefundKopecks: 50_000,
      todayReversalKopecks: 0,
      ordersWithDebt: 3,
    });
    expect(body.suppliers).toEqual({ ready: 0, blockedExternal: 10, error: 0 });
  });

  it('сторно дохода сегодня обнуляет его вклад, а сторно прошлого периода уменьшает итог дня', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const logged = await login(ctx.app);
    const today = todayDemoCity();

    const todayIncomeId = await seedFinancialEntry(ctx.db, {
      companyId: company.id,
      userId: logged.user.id,
      kind: 'income',
      amountKopecks: 10_000,
      occurredAt: today,
    });
    const priorIncomeId = await seedFinancialEntry(ctx.db, {
      companyId: company.id,
      userId: logged.user.id,
      kind: 'income',
      amountKopecks: 50_000,
      occurredAt: '2000-01-01',
    });

    await reverseEntry(ctx.db, {
      companyId: company.id,
      userId: logged.user.id,
      entryId: todayIncomeId,
      reason: 'Ошибочная сегодняшняя запись',
    });
    await reverseEntry(ctx.db, {
      companyId: company.id,
      userId: logged.user.id,
      entryId: priorIncomeId,
      reason: 'Ошибочная запись прошлого периода',
    });

    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/overview',
      cookies: logged.cookies,
    });
    const body = response.json() as OverviewBody;
    const finance = body.finance;

    expect(response.statusCode).toBe(200);
    expect(finance).toEqual({
      todayIncomeKopecks: 10_000,
      todayExpenseKopecks: 0,
      todayRefundKopecks: 0,
      // −10 000 (сторно сегодняшнего дохода) + −50 000 (сторно дохода прошлого периода).
      todayReversalKopecks: -60_000,
      ordersWithDebt: 0,
    });
    if (finance === null) {
      return;
    }

    const todaySummary = await getSummary(ctx.db, company.id, { from: today, to: today });
    expect(todaySummary.net).toBe(-50_000);
    expect(
      finance.todayIncomeKopecks -
        finance.todayExpenseKopecks -
        finance.todayRefundKopecks +
        finance.todayReversalKopecks,
    ).toBe(todaySummary.net);
  });

  it('счётчики меняются после появления данных', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const logged = await login(ctx.app);

    const read = async (): Promise<OverviewBody> => {
      const response = await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/overview',
        cookies: logged.cookies,
      });

      return response.json() as OverviewBody;
    };

    expect((await read()).orders.total).toBe(0);

    await seedOrder(ctx.db, {
      companyId: company.id,
      userId: logged.user.id,
      qty: 2,
      status: 'ready',
    });

    const after = await read();
    expect(after.orders.total).toBe(1);
    expect(after.orders.byStatus).toEqual({ ready: 1 });
    expect(after.warehouse).toEqual({ lotsWithStock: 1, remainingQty: 2 });
  });

  it('manager и accountant видят обзор; finance присутствует у ролей с finance:read; без сессии 401', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    await createStaffUser(ctx.db, company.id, {
      email: MANAGER_EMAIL,
      role: 'manager',
      password: MANAGER_PASSWORD,
    });
    await createStaffUser(ctx.db, company.id, {
      email: ACCOUNTANT_EMAIL,
      role: 'accountant',
      password: ACCOUNTANT_PASSWORD,
    });

    for (const [email, password, canReadFinance] of [
      [MANAGER_EMAIL, MANAGER_PASSWORD, false],
      [ACCOUNTANT_EMAIL, ACCOUNTANT_PASSWORD, true],
    ] as const) {
      const logged = await login(ctx.app, email, password);
      const response = await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/overview',
        cookies: logged.cookies,
      });
      const body = response.json() as OverviewBody;

      expect(response.statusCode).toBe(200);
      // finance отдаётся только ролям с finance:read (срез 7: у менеджера этого права больше нет).
      if (canReadFinance) {
        expect(body.finance, `${email}: finance должен быть объектом`).not.toBeNull();
      } else {
        expect(body.finance, `${email}: finance должен быть null`).toBeNull();
      }
    }

    const anonymous = await ctx.app.inject({ method: 'GET', url: '/api/v1/overview' });
    expect(anonymous.statusCode).toBe(401);
    expect((anonymous.json() as ErrorBody).error.code).toBe('UNAUTHORIZED');
  });
});

describe('GET /api/v1/overview — статусы поставщиков по реестру', () => {
  const mixedCtx = useTestApp({ suppliers: createMixedRegistry() });

  it('ready/blockedExternal/error считаются по реестру, а не выдумываются', async () => {
    await setupCompany(mixedCtx.app);
    const logged = await login(mixedCtx.app);

    const response = await mixedCtx.app.inject({
      method: 'GET',
      url: '/api/v1/overview',
      cookies: logged.cookies,
    });
    const body = response.json() as OverviewBody;

    expect(response.statusCode).toBe(200);
    expect(body.suppliers).toEqual({ ready: 6, blockedExternal: 3, error: 1 });
  });
});
