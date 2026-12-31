import { randomUUID } from 'node:crypto';

import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import {
  financialEntries,
  lots,
  orderItems,
  orders,
  receiptItems,
  receipts,
  stockMovements,
  users,
} from '@autopartsdemo/db';

import { assertPurchaseRowLimit } from '../services/purchases/index.js';
import {
  createStaffUser,
  getCompany,
  login,
  requestSecurity,
  setupCompany,
  useTestApp,
  type LoggedIn,
} from '../test/helpers.js';

const ctx = useTestApp();

function today(): string {
  return new Date(Date.now() + 6 * 3_600_000).toISOString().slice(0, 10);
}

function sec(logged: LoggedIn) {
  return requestSecurity(logged.cookies);
}

async function setupOwner() {
  await setupCompany(ctx.app);
  const company = await getCompany(ctx.db);
  const logged = await login(ctx.app);
  const userRows = await ctx.db
    .select()
    .from(users)
    .where(eq(users.companyId, company.id))
    .limit(1);
  const user = userRows[0];

  if (user === undefined) throw new Error('owner не найден');

  return { logged, companyId: company.id, userId: user.id };
}

interface Fixture {
  readonly orderId: string;
  readonly receiptId: string;
  readonly lotId: string;
  readonly expenseId: string;
}

async function createFixture(
  companyId: string,
  userId: string,
  options: { qty?: number; unit?: number; sold?: number; expenseAmount?: number } = {},
): Promise<Fixture> {
  const qty = options.qty ?? 2;
  const unit = options.unit ?? 10_000;
  const sold = options.sold ?? 1;
  const orderRows = await ctx.db
    .insert(orders)
    .values({
      companyId,
      clientName: 'Синтетический клиент',
      clientPhone: '+7 000 000-00-02',
      totalRetailKopecks: unit * 2 * qty,
      totalPurchaseKopecks: unit * qty,
      requestId: randomUUID(),
    })
    .returning({ id: orders.id });
  const orderId = orderRows[0]!.id;
  const itemRows = await ctx.db
    .insert(orderItems)
    .values({
      orderId,
      position: 1,
      supplierId: 'rossko',
      brand: 'BOSCH',
      article: `P-${randomUUID().slice(0, 6)}`,
      name: 'Синтетическая партия',
      qty,
      purchasePriceKopecks: unit,
      retailPriceKopecks: unit * 2,
    })
    .returning({ id: orderItems.id });
  const orderItemId = itemRows[0]!.id;
  const receiptRows = await ctx.db
    .insert(receipts)
    .values({ companyId, orderId, status: 'received' })
    .returning({ id: receipts.id });
  const receiptId = receiptRows[0]!.id;
  const receiptItemRows = await ctx.db
    .insert(receiptItems)
    .values({
      receiptId,
      orderItemId,
      qtyExpected: qty,
      qtyReceived: qty,
      purchasePriceKopecks: unit,
    })
    .returning({ id: receiptItems.id });
  const lotRows = await ctx.db
    .insert(lots)
    .values({
      companyId,
      receiptItemId: receiptItemRows[0]!.id,
      orderItemId,
      warehouseCode: 'main',
      qtyReceived: qty,
      qtyRemaining: qty - sold,
      purchasePriceKopecks: unit,
    })
    .returning({ id: lots.id });
  const lotId = lotRows[0]!.id;

  if (sold > 0) {
    await ctx.db.insert(stockMovements).values({
      companyId,
      kind: 'issue_out',
      lotId,
      orderId,
      orderItemId,
      qty: -sold,
      warehouseCode: 'main',
      actorUserId: userId,
    });
  }

  const expenseRows = await ctx.db
    .insert(financialEntries)
    .values({
      companyId,
      kind: 'expense',
      account: 'bank',
      amountKopecks: options.expenseAmount ?? unit * qty,
      occurredAt: today(),
      comment: 'Синтетическая оплата поставщику',
      source: 'manual',
      createdBy: userId,
    })
    .returning({ id: financialEntries.id });

  return {
    orderId,
    receiptId,
    lotId,
    expenseId: expenseRows[0]!.id,
  };
}

function putProfile(logged: LoggedIn, version: number, draft: Record<string, unknown>) {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'PUT',
    url: '/api/v1/finance/purchases/profile',
    payload: { version, draft },
    cookies: security.cookies,
    headers: security.headers,
  });
}

const USN = {
  regime: 'usn_income_expenses',
  method: 'unit_cost',
  vatCostBasis: 'included_nonrecoverable',
  effectiveFrom: today(),
  confirmed: true,
};

function contextRequest(logged: LoggedIn, query = '') {
  return ctx.app.inject({
    method: 'GET',
    url: `/api/v1/finance/purchases${query}`,
    cookies: logged.cookies,
  });
}

function verify(logged: LoggedIn, fixture: Fixture, version: number, confirmed: boolean) {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'POST',
    url: '/api/v1/finance/purchases/verifications',
    payload: {
      receiptId: fixture.receiptId,
      version,
      confirmed,
      reason: confirmed ? 'Сверено с первичкой поставщика' : 'Документ не подтверждён',
      supplierDocumentNumber: confirmed ? 'СФ-001' : null,
      supplierDocumentDate: confirmed ? today() : null,
    },
    cookies: security.cookies,
    headers: security.headers,
  });
}

function allocate(logged: LoggedIn, fixture: Fixture, amount: string, requestId = randomUUID()) {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'POST',
    url: '/api/v1/finance/purchases/allocations',
    payload: {
      requestId,
      expenseEntryId: fixture.expenseId,
      lotId: fixture.lotId,
      amount,
      occurredAt: today(),
      reason: 'Оплата поставщику по первичке',
    },
    cookies: security.cookies,
    headers: security.headers,
  });
}

describe('10J2 профиль и проверки первички', () => {
  it('контекст/профиль append-only/transition, RBAC/CSRF', async () => {
    const { logged, companyId } = await setupOwner();

    const empty = await contextRequest(logged);
    const emptyBody = empty.json() as {
      profile: unknown;
      profileVersion: number;
      summary: { profileConfigured: boolean };
      warnings: string[];
    };
    expect(empty.statusCode).toBe(200);
    expect(emptyBody.profile).toBeNull();
    expect(emptyBody.profileVersion).toBe(0);
    expect(emptyBody.summary.profileConfigured).toBe(false);
    expect(emptyBody.warnings.join(' ')).toContain('Налоговый профиль не подтверждён');

    expect((await putProfile(logged, 0, { ...USN, regime: 'ausn_income', vatCostBasis: 'excluded_recoverable' })).statusCode).toBe(400);
    expect((await putProfile(logged, 0, { ...USN, confirmed: false })).statusCode).toBe(400);
    expect((await putProfile(logged, 0, { ...USN, effectiveFrom: '2026-02-30' })).statusCode).toBe(400);

    const created = await putProfile(logged, 0, USN);
    expect(created.statusCode).toBe(200);
    expect((created.json() as { profile: { version: number } }).profile.version).toBe(1);
    expect((await putProfile(logged, 0, USN)).statusCode).toBe(409);

    const ausn = await putProfile(logged, 1, { ...USN, regime: 'ausn_income' });
    expect(ausn.statusCode).toBe(200);
    const context = (await contextRequest(logged)).json() as {
      profileVersion: number;
      summary: { taxDoesNotReduce: boolean; transitionReview: boolean; taxRegime: string };
      warnings: string[];
    };
    expect(context.profileVersion).toBe(2);
    expect(context.summary.taxDoesNotReduce).toBe(true);
    expect(context.summary.transitionReview).toBe(true);
    expect(context.summary.taxRegime).toBe('ausn_income');
    expect(context.warnings.join(' ')).toContain('менялся объект налогообложения');

    await createStaffUser(ctx.db, companyId, {
      email: 'manager@example.test',
      role: 'manager',
      password: 'ManagerPassword!123',
    });
    const manager = await login(ctx.app, 'manager@example.test', 'ManagerPassword!123');
    expect((await contextRequest(manager)).statusCode).toBe(403);
    expect((await putProfile(manager, 2, USN)).statusCode).toBe(403);

    const noCsrf = await ctx.app.inject({
      method: 'PUT',
      url: '/api/v1/finance/purchases/profile',
      payload: { version: 2, draft: USN },
      cookies: logged.cookies,
    });
    expect(noCsrf.statusCode).toBe(403);
  });

  it('verification version semantics и подтверждение', async () => {
    const { logged, companyId, userId } = await setupOwner();
    await putProfile(logged, 0, USN);
    const fixture = await createFixture(companyId, userId);

    const security = sec(logged);
    const missing = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/purchases/verifications',
      payload: { receiptId: fixture.receiptId, version: 0, confirmed: true, reason: 'Подтверждаю первичку' },
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(missing.statusCode).toBe(400);

    const first = await verify(logged, fixture, 0, true);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ verification: { version: 1, confirmed: true, supplierDocumentNumber: 'СФ-001' } });
    expect((await verify(logged, fixture, 0, true)).statusCode).toBe(409);

    const second = await verify(logged, fixture, 1, false);
    expect(second.statusCode).toBe(200);
    const lines = (await contextRequest(logged)).json() as {
      lines: Array<{ verification: { version: number; confirmed: boolean } }>;
    };
    expect(lines.lines[0]?.verification).toMatchObject({ version: 2, confirmed: false });
  });
});

describe('10J2 распределения: лимиты, идемпотентность, сторно и recognition', () => {
  it('allocation/reversal и summary для УСН', async () => {
    const { logged, companyId, userId } = await setupOwner();
    await putProfile(logged, 0, USN);
    const fixture = await createFixture(companyId, userId);
    expect((await verify(logged, fixture, 0, true)).statusCode).toBe(200);

    const requestId = randomUUID();
    const allocation = await allocate(logged, fixture, '100.00', requestId);
    const allocationBody = allocation.json() as {
      replayed: boolean;
      allocation: { id: string; amount: string; reversed: boolean };
    };
    expect(allocation.statusCode).toBe(201);
    expect(allocationBody.replayed).toBe(false);
    expect(allocationBody.allocation).toMatchObject({ amount: '100.00', reversed: false });

    const context = (await contextRequest(logged)).json() as {
      summary: { supplierPaid: string; recognizedGoodsExpense: string; pendingGoodsExpense: string };
      lines: Array<{ supplierPaid: string; recognizedGoodsExpense: string; pendingGoodsExpense: string }>;
    };
    expect(context.summary.supplierPaid).toBe('100.00');
    expect(context.summary.recognizedGoodsExpense).toBe('100.00');
    expect(context.lines[0]).toMatchObject({
      supplierPaid: '100.00',
      recognizedGoodsExpense: '100.00',
      pendingGoodsExpense: '100.00',
    });

    const replay = await allocate(logged, fixture, '100.00', requestId);
    expect(replay.statusCode).toBe(200);
    expect((replay.json() as { replayed: boolean }).replayed).toBe(true);
    expect((await allocate(logged, fixture, '100.01', requestId)).statusCode).toBe(409);
    expect((await allocate(logged, fixture, '100.01')).statusCode).toBe(409);

    const security = sec(logged);
    const reversed = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/finance/purchases/allocations/${allocationBody.allocation.id}/reverse`,
      payload: { requestId: randomUUID(), reason: 'Сторно синтетического распределения' },
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(reversed.statusCode).toBe(201);
    const afterReverse = (await contextRequest(logged)).json() as {
      summary: { supplierPaid: string; recognizedGoodsExpense: string };
      lines: Array<{ supplierPaid: string; recognizedGoodsExpense: string }>;
    };
    expect(afterReverse.summary.supplierPaid).toBe('0.00');
    expect(afterReverse.summary.recognizedGoodsExpense).toBe('0.00');
    expect(afterReverse.lines[0]?.supplierPaid).toBe('0.00');

    const reverseAgain = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/finance/purchases/allocations/${allocationBody.allocation.id}/reverse`,
      payload: { requestId: randomUUID(), reason: 'Повторное сторно запрещено' },
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(reverseAgain.statusCode).toBe(409);

    const expenses = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/finance/purchases/expenses',
      cookies: logged.cookies,
    });
    expect(expenses.statusCode).toBe(200);
    expect((expenses.json() as { expenses: Array<{ id: string; available: string }> }).expenses[0]).toMatchObject({
      id: fixture.expenseId,
      available: '200.00',
    });

    // УСН: снятие подтверждения первички обнуляет признание.
    expect((await verify(logged, fixture, 1, false)).statusCode).toBe(200);
    const unverified = (await contextRequest(logged)).json() as {
      lines: Array<{ recognizedGoodsExpense: string }>;
    };
    expect(unverified.lines[0]?.recognizedGoodsExpense).toBe('0.00');
  });

  it('АУСН: taxDoesNotReduce и сессионные ограничения', async () => {
    const { logged, companyId, userId } = await setupOwner();
    await putProfile(logged, 0, { ...USN, regime: 'ausn_income' });
    const fixture = await createFixture(companyId, userId);
    expect((await allocate(logged, fixture, '100.00')).statusCode).toBe(201);

    const context = (await contextRequest(logged)).json() as {
      summary: { taxDoesNotReduce: boolean; recognizedGoodsExpense: string; pendingGoodsExpense: string };
      lines: Array<{ taxDoesNotReduce: boolean; recognizedGoodsExpense: string; pendingGoodsExpense: string }>;
    };
    expect(context.summary.taxDoesNotReduce).toBe(true);
    expect(context.summary.recognizedGoodsExpense).toBe('0.00');
    expect(context.summary.pendingGoodsExpense).toBe('0.00');
    expect(context.lines[0]).toMatchObject({
      taxDoesNotReduce: true,
      recognizedGoodsExpense: '0.00',
      pendingGoodsExpense: '0.00',
    });

    await createStaffUser(ctx.db, companyId, {
      email: 'accountant@example.test',
      role: 'accountant',
      password: 'AccountantPassword!123',
    });
    const accountant = await login(ctx.app, 'accountant@example.test', 'AccountantPassword!123');
    expect((await contextRequest(accountant)).statusCode).toBe(403);
    expect((await allocate(accountant, fixture, '1.00')).statusCode).toBe(403);

    const noCsrf = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/purchases/allocations',
      payload: {
        requestId: randomUUID(),
        expenseEntryId: fixture.expenseId,
        lotId: fixture.lotId,
        amount: '1.00',
        reason: 'Без CSRF',
      },
      cookies: logged.cookies,
    });
    expect(noCsrf.statusCode).toBe(403);
  });

  it('лимит 10 000 партий/расходов → 422', () => {
    expect(() => assertPurchaseRowLimit(10_000, 10_000)).not.toThrow();

    for (const call of [() => assertPurchaseRowLimit(10_001, 0), () => assertPurchaseRowLimit(0, 10_001)]) {
      try {
        call();
        throw new Error('Ожидался лимит');
      } catch (error) {
        expect(error).toMatchObject({ statusCode: 422, code: 'PURCHASE_LIMIT_EXCEEDED' });
      }
    }
  });
});
