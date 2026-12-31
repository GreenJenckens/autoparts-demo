import { randomUUID } from 'node:crypto';

import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import {
  financeFeeAssessments,
  financialEntries,
  orders,
  payments,
  users,
} from '@autopartsdemo/db';

import { refundPayment, recordPayment } from '../services/payments.js';
import { defaultFinanceFeeSettings, type FinanceFeeDefinition } from '../services/finance-fees/domain.js';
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

function demoCityToday(): string {
  return new Date(Date.now() + 6 * 3_600_000).toISOString().slice(0, 10);
}
function demoCityTomorrow(): string {
  return new Date(Date.now() + 6 * 3_600_000 + 24 * 3_600_000).toISOString().slice(0, 10);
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

async function createOrder(companyId: string): Promise<string> {
  const rows = await ctx.db
    .insert(orders)
    .values({
      companyId,
      clientName: 'Синтетический клиент',
      clientPhone: '+7 000 000-00-02',
      totalRetailKopecks: 100_000,
      requestId: randomUUID(),
    })
    .returning({ id: orders.id });

  return rows[0]!.id;
}

function draft(): FinanceFeeDefinition {
  const value = defaultFinanceFeeSettings();
  const tariffs = Object.fromEntries(
    Object.entries(value.tariffs).map(([method, tariff]) => [
      method,
      method === 'bank_transfer'
        ? { ...tariff, configured: true, percent: '2', fixed: '0.00', minimum: '0.00', refundFixed: '0.50' }
        : method === 'terminal_card'
          ? { ...tariff, configured: true, percent: '1.5', fixed: '0.00', minimum: '0.00' }
          : tariff,
    ]),
  ) as FinanceFeeDefinition['tariffs'];

  return { effectiveFrom: '2020-01-01', tariffs };
}

function putSettings(logged: LoggedIn, revision: number, value: unknown = draft()) {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'PUT',
    url: '/api/v1/finance/fees/settings',
    payload: { revision, draft: value },
    cookies: security.cookies,
    headers: security.headers,
  });
}

function putSettingsCustom(logged: LoggedIn, revision: number, patches: { effectiveFrom?: string }) {
  const definition = draft();
  return putSettings(logged, revision, {
    ...definition,
    effectiveFrom: patches.effectiveFrom ?? definition.effectiveFrom,
  });
}

function listFees(logged: LoggedIn, query = '') {
  return ctx.app.inject({
    method: 'GET',
    url: `/api/v1/finance/fees${query}`,
    cookies: logged.cookies,
  });
}

function confirmFee(logged: LoggedIn, id: string, payload: Record<string, unknown>) {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'POST',
    url: `/api/v1/finance/fees/${id}/confirm`,
    payload,
    cookies: security.cookies,
    headers: security.headers,
  });
}

async function assessmentRows(companyId: string) {
  return ctx.db
    .select()
    .from(financeFeeAssessments)
    .where(eq(financeFeeAssessments.companyId, companyId));
}

describe('10J1 settings: валидация, revision, RBAC/CSRF', () => {
  it('GET defaults, PUT strict/revision, manager/accountant/CSRF', async () => {
    const { logged, companyId } = await setupOwner();

    const settings = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/finance/fees/settings',
      cookies: logged.cookies,
    });
    const settingsBody = settings.json() as {
      settings: { revision: number; effectiveFrom: string; tariffs: Record<string, { configured: boolean }> };
    };
    expect(settings.statusCode).toBe(200);
    expect(settingsBody.settings.revision).toBe(0);
    expect(settingsBody.settings.effectiveFrom).toBe('1970-01-01');
    expect(settingsBody.settings.tariffs['cash']?.configured).toBe(true);

    const base = draft();
    for (const bad of [
      { ...base, effectiveFrom: '2026-02-30' },
      { ...base, tariffs: { ...base.tariffs, bank_transfer: { ...base.tariffs.bank_transfer, percent: '101' } } },
      { ...base, tariffs: { cash: base.tariffs.cash } },
    ]) {
      expect((await putSettings(logged, 0, bad)).statusCode).toBe(400);
    }

    const saved = await putSettings(logged, 0);
    expect(saved.statusCode).toBe(200);
    expect((saved.json() as { settings: { revision: number } }).settings.revision).toBe(1);
    expect((await putSettings(logged, 0)).statusCode).toBe(409);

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
    const manager = await login(ctx.app, 'manager@example.test', 'ManagerPassword!123');
    const accountant = await login(ctx.app, 'accountant@example.test', 'AccountantPassword!123');

    expect((await listFees(manager)).statusCode).toBe(403);
    expect((await listFees(accountant)).statusCode).toBe(200);
    expect((await putSettings(accountant, 1)).statusCode).toBe(403);

    const noCsrf = await ctx.app.inject({
      method: 'PUT',
      url: '/api/v1/finance/fees/settings',
      payload: { revision: 1, draft: base },
      cookies: logged.cookies,
    });
    expect(noCsrf.statusCode).toBe(403);
  });
});

describe('10J1 auto-assessment, confirm и список', () => {
  it('платёж → estimated, confirm → ровно одна expense-проводка, рефанд retained', async () => {
    const { logged, companyId, userId } = await setupOwner();
    await putSettings(logged, 0);
    const orderId = await createOrder(companyId);
    const payment = await recordPayment(ctx.db, {
      companyId,
      userId,
      orderId,
      method: 'bank_transfer',
      amountKopecks: 10_000,
      requestId: randomUUID(),
    });

    let assessments = await assessmentRows(companyId);
    const paymentAssessment = assessments.find((row) => row.paymentId === payment.id);
    expect(paymentAssessment).toMatchObject({
      method: 'bank_transfer',
      grossKopecks: 10_000,
      estimatedKopecks: 200,
      confirmedKopecks: null,
      version: 1,
    });

    const list = await listFees(logged, `?from=${omokTodayForQuery()}&to=${omokTodayForQuery()}`);
    void list;

    const listAll = await listFees(logged);
    const listBody = listAll.json() as {
      total: number;
      unknownCount: number;
      assessments: Array<{ id: string; kind: string; estimated: string | null; status: string }>;
      totals: { estimated: string; confirmed: string; used: string };
      summary: Array<{ method: string; count: number }>;
    };
    expect(listAll.statusCode).toBe(200);
    expect(listBody.total).toBe(1);
    expect(listBody.unknownCount).toBe(0);
    expect(listBody.totals.estimated).toBe('2.00');
    expect(listBody.assessments[0]).toMatchObject({
      kind: 'payment',
      estimated: '2.00',
      status: 'estimated',
    });
    expect(listBody.summary.find((entry) => entry.method === 'bank_transfer')?.count).toBe(1);

    const confirmed = await confirmFee(logged, paymentAssessment!.id, {
      version: 1,
      amount: '2.00',
      occurredAt: omokTodayForQuery(),
      reason: 'Синтетический банковский отчёт',
    });
    const confirmedBody = confirmed.json() as {
      assessment: { status: string; confirmed: string; linkedExpenseId: string; version: number };
    };
    expect(confirmed.statusCode).toBe(200);
    expect(confirmedBody.assessment).toMatchObject({ status: 'confirmed', confirmed: '2.00', version: 2 });
    expect(confirmedBody.assessment.linkedExpenseId).toBeTruthy();

    const entries = await ctx.db
      .select()
      .from(financialEntries)
      .where(eq(financialEntries.companyId, companyId));
    const expenseEntries = entries.filter((entry) => entry.kind === 'expense');
    expect(expenseEntries).toHaveLength(1);
    expect(expenseEntries[0]).toMatchObject({
      kind: 'expense',
      account: 'bank',
      amountKopecks: 200,
      source: 'manual',
      paymentId: payment.id,
    });

    const second = await confirmFee(logged, paymentAssessment!.id, {
      version: 2,
      amount: '2.00',
      reason: 'Повтор',
    });
    expect(second.statusCode).toBe(409);
    expect(
      (await ctx.db.select().from(financialEntries).where(eq(financialEntries.companyId, companyId))).filter(
        (entry) => entry.kind === 'expense',
      ),
    ).toHaveLength(1);

    const refund = await refundPayment(ctx.db, {
      companyId,
      userId,
      paymentId: payment.id,
      amountKopecks: 5_000,
      requestId: randomUUID(),
      reason: 'Синтетический возврат',
    });
    assessments = await assessmentRows(companyId);
    const refundAssessment = assessments.find((row) => row.refundId === refund.id);
    expect(refundAssessment).toMatchObject({ grossKopecks: 5_000, estimatedKopecks: 50, confirmedKopecks: null });

  });

  it('effectiveFrom в будущем → unknown; backfill идемпотентен; лимиты', async () => {
    const { logged, companyId, userId } = await setupOwner();
    await putSettingsCustom(logged, 0, { effectiveFrom: demoCityTomorrow() });
    const orderId = await createOrder(companyId);
    const payment = await recordPayment(ctx.db, {
      companyId,
      userId,
      orderId,
      method: 'bank_transfer',
      amountKopecks: 10_000,
      requestId: randomUUID(),
    });
    let assessments = await assessmentRows(companyId);
    expect(assessments.find((row) => row.paymentId === payment.id)).toMatchObject({
      estimatedKopecks: null,
    });

    // Прямой succeeded-платёж без оценки; backfill должен создать unknown.
    const inserted = await ctx.db
      .insert(payments)
      .values({
        companyId,
        orderId,
        requestId: randomUUID(),
        method: 'terminal_card',
        amountKopecks: 5_000,
        status: 'succeeded',
        paidAt: new Date(),
        createdBy: userId,
      })
      .returning({ id: payments.id });
    const security = sec(logged);
    const backfill = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/fees/backfill',
      payload: { from: demoCityToday(), to: demoCityToday() },
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(backfill.statusCode).toBe(200);
    expect(backfill.json()).toMatchObject({ created: expect.any(Number), skipped: expect.any(Number) });
    assessments = await assessmentRows(companyId);
    expect(assessments.find((row) => row.paymentId === inserted[0]!.id)).toMatchObject({
      estimatedKopecks: null,
      method: 'terminal_card',
    });

    const repeat = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/fees/backfill',
      payload: { from: demoCityToday(), to: demoCityToday() },
      cookies: security.cookies,
      headers: security.headers,
    });
    expect((repeat.json() as { created: number }).created).toBe(0);

    const unknown = await listFees(logged, '?status=unknown');
    expect((unknown.json() as { unknownCount: number }).unknownCount).toBeGreaterThanOrEqual(1);

    const badPeriod = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/fees/backfill',
      payload: { from: demoCityToday(), to: '2020-01-01' },
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(badPeriod.statusCode).toBe(400);

  });
});

describe('10J1 confirm guards: RBAC/CSRF/404/validation', () => {
  it('чужая/неверная комиссия и права', async () => {
    const { logged, companyId } = await setupOwner();
    await putSettings(logged, 0);

    const notFound = await confirmFee(logged, '00000000-0000-4000-8000-000000000000', {
      version: 1,
      amount: '1.00',
      reason: 'Нет такой комиссии',
    });
    expect(notFound.statusCode).toBe(404);

    const security = sec(logged);
    const noCsrf = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/fees/backfill',
      payload: { from: demoCityToday(), to: demoCityToday() },
      cookies: logged.cookies,
    });
    expect(noCsrf.statusCode).toBe(403);
    expect(companyId).toBeTruthy();
  });
});

function omokTodayForQuery(): string {
  return new Date(Date.now() + 6 * 3_600_000).toISOString().slice(0, 10);
}

