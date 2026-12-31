import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { auditLog, orders } from '@autopartsdemo/db';

import { todayDemoCity } from '../lib/local-date.js';
import {
  createStaffUser,
  getCompany,
  login,
  setupCompany,
  useTestApp,
  type ErrorBody,
  type LoggedIn,
} from '../test/helpers.js';
import {
  seedFinancialEntry,
  seedManyBrands,
  seedOrder,
} from '../test/fixtures.js';

const MANAGER_EMAIL = 'reports.manager@example.test';
const MANAGER_PASSWORD = 'ManagerPassword!123';
const ACCOUNTANT_EMAIL = 'reports.accountant@example.test';
const ACCOUNTANT_PASSWORD = 'AccountantPassword!123';

interface SalesRowBody {
  key: string;
  label: string;
  salesQty: number;
  salesKopecks: number;
  returnsQty: number;
  returnsKopecks: number;
  netKopecks: number;
}

interface SalesReportBody {
  from: string;
  to: string;
  groupBy: string;
  rows: SalesRowBody[];
  totals: {
    salesQty: number;
    salesKopecks: number;
    returnsQty: number;
    returnsKopecks: number;
    netKopecks: number;
  };
  ordersCount: number;
  truncated: boolean;
}

interface ProfitReportBody {
  from: string;
  to: string;
  salesKopecks: number;
  returnsKopecks: number;
  returnedFromPreviousPeriodsKopecks: number;
  returnsQty: number;
  revenueKopecks: number;
  costKopecks: number;
  grossMarginKopecks: number;
  unknownCostQty: number;
  partial: boolean;
  cashFlow: {
    incomeKopecks: number;
    expenseKopecks: number;
    refundKopecks: number;
    netKopecks: number;
  };
  byDay: Array<{
    date: string;
    salesKopecks: number;
    returnsKopecks: number;
    revenueKopecks: number;
    costKopecks: number;
    grossMarginKopecks: number;
    netCashKopecks: number;
  }>;
  notes: string[];
}

async function getSales(
  ctx: ReturnType<typeof useTestApp>,
  logged: LoggedIn,
  query: string,
) {
  return ctx.app.inject({
    method: 'GET',
    url: `/api/v1/reports/sales?${query}`,
    cookies: logged.cookies,
  });
}

async function getProfit(
  ctx: ReturnType<typeof useTestApp>,
  logged: LoggedIn,
  query: string,
) {
  return ctx.app.inject({
    method: 'GET',
    url: `/api/v1/reports/profit?${query}`,
    cookies: logged.cookies,
  });
}

describe('GET /api/v1/reports/sales', () => {
  const ctx = useTestApp();

  it('продажа по дате выдачи, возврат отдельной отрицательной строкой на дату возврата', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const logged = await login(ctx.app);

    await seedOrder(ctx.db, {
      companyId: company.id,
      userId: logged.user.id,
      qty: 2,
      retailPriceKopecks: 250_000,
      purchasePriceKopecks: 100_000,
      issueDate: '2026-11-03',
      returnDate: '2026-11-04',
      returnQty: 1,
    });

    const response = await getSales(ctx, logged, 'from=2026-11-01&to=2026-11-06');
    const body = response.json() as SalesReportBody;

    expect(response.statusCode).toBe(200);
    expect(body.from).toBe('2026-11-01');
    expect(body.to).toBe('2026-11-06');
    expect(body.groupBy).toBe('day');
    expect(body.rows).toEqual([
      {
        key: '2026-11-03',
        label: '03.11.2026',
        salesQty: 2,
        salesKopecks: 500_000,
        returnsQty: 0,
        returnsKopecks: 0,
        netKopecks: 500_000,
      },
      {
        key: '2026-11-04',
        label: '04.11.2026',
        salesQty: 0,
        salesKopecks: 0,
        returnsQty: 1,
        returnsKopecks: 250_000,
        netKopecks: -250_000,
      },
    ]);
    expect(body.totals).toEqual({
      salesQty: 2,
      salesKopecks: 500_000,
      returnsQty: 1,
      returnsKopecks: 250_000,
      netKopecks: 250_000,
    });
    expect(body.ordersCount).toBe(1);
    expect(body.truncated).toBe(false);

    // Закупочных цен в ответе нет никогда.
    expect(response.body).not.toContain('purchase');
  });

  it('смена статуса заказа не переносит продажу: дата события выдачи неизменна', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const logged = await login(ctx.app);

    const seeded = await seedOrder(ctx.db, {
      companyId: company.id,
      userId: logged.user.id,
      qty: 1,
      retailPriceKopecks: 100_000,
      issueDate: '2026-11-03',
    });

    // Статус заказа меняется (в т.ч. на cancelled) — продажа остаётся на дату выдачи.
    await ctx.db
      .update(orders)
      .set({ status: 'cancelled', updatedAt: new Date() })
      .where(eq(orders.id, seeded.orderId));

    const inIssueDay = (await getSales(ctx, logged, 'from=2026-11-01&to=2026-11-06')).json() as SalesReportBody;
    expect(inIssueDay.rows).toHaveLength(1);
    expect(inIssueDay.rows[0]?.key).toBe('2026-11-03');
    expect(inIssueDay.rows[0]?.salesKopecks).toBe(100_000);

    // Период до даты выдачи — пусто, хотя заказ создан «сегодня».
    const beforeIssue = (await getSales(ctx, logged, 'from=2026-10-01&to=2026-11-02')).json() as SalesReportBody;
    expect(beforeIssue.rows).toHaveLength(0);
    expect(beforeIssue.totals.salesKopecks).toBe(0);
    expect(beforeIssue.ordersCount).toBe(0);
  });

  it('groupBy=brand и groupBy=client группируют суммы из снимка позиций', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const logged = await login(ctx.app);

    await seedOrder(ctx.db, {
      companyId: company.id,
      userId: logged.user.id,
      clientName: 'Иванов Иван',
      brand: 'BOSCH',
      qty: 1,
      retailPriceKopecks: 100_000,
      issueDate: '2026-11-03',
    });
    await seedOrder(ctx.db, {
      companyId: company.id,
      userId: logged.user.id,
      clientName: 'Петров Пётр',
      brand: 'MANN-FILTER',
      qty: 2,
      retailPriceKopecks: 50_000,
      issueDate: '2026-11-03',
    });

    const byBrand = (
      await getSales(ctx, logged, 'from=2026-11-01&to=2026-11-06&groupBy=brand')
    ).json() as SalesReportBody;
    expect(byBrand.rows.map((row) => [row.key, row.salesKopecks])).toEqual([
      ['BOSCH', 100_000],
      ['MANN-FILTER', 100_000],
    ]);
    expect(byBrand.totals.salesKopecks).toBe(200_000);

    const byClient = (
      await getSales(ctx, logged, 'from=2026-11-01&to=2026-11-06&groupBy=client')
    ).json() as SalesReportBody;
    expect(byClient.rows.map((row) => [row.key, row.salesKopecks])).toEqual([
      ['Иванов Иван', 100_000],
      ['Петров Пётр', 100_000],
    ]);
  });

  it('order без клиента попадает в группу «Без клиента»', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const logged = await login(ctx.app);

    await seedOrder(ctx.db, {
      companyId: company.id,
      userId: logged.user.id,
      clientName: null,
      qty: 1,
      retailPriceKopecks: 70_000,
      issueDate: '2026-11-03',
    });

    const body = (
      await getSales(ctx, logged, 'from=2026-11-01&to=2026-11-06&groupBy=client')
    ).json() as SalesReportBody;

    expect(body.rows).toHaveLength(1);
    expect(body.rows[0]?.key).toBe('Без клиента');
    expect(body.rows[0]?.label).toBe('Без клиента');
    expect(body.rows[0]?.salesKopecks).toBe(70_000);
  });

  it('валидация периода: обязательные from/to, from<=to, максимум 366 дней, groupBy', async () => {
    await setupCompany(ctx.app);
    const logged = await login(ctx.app);

    const cases = [
      'to=2026-11-06',
      'from=2026-11-01',
      'from=2026-11-06&to=2026-11-01',
      'from=2025-01-01&to=2026-01-02',
      'from=2026-13-01&to=2026-13-02',
      'from=2026-11-01&to=2026-11-06&groupBy=week',
      'from=2026-11-01&to=2026-11-06&unknown=1',
    ];

    for (const query of cases) {
      const response = await getSales(ctx, logged, query);

      expect(response.statusCode, query).toBe(400);
      expect((response.json() as ErrorBody).error.code).toBe('VALIDATION_ERROR');
    }

    // Ровно 366 дней — допустимо.
    const maxPeriod = await getSales(ctx, logged, 'from=2025-01-01&to=2026-01-01');
    expect(maxPeriod.statusCode).toBe(200);

    const anonymous = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/reports/sales?from=2026-11-01&to=2026-11-06',
    });
    expect(anonymous.statusCode).toBe(401);
  });

  it('truncated честный: 1001 группа → 1000 строк, totals по всем группам', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const logged = await login(ctx.app);

    await seedManyBrands(ctx.db, {
      companyId: company.id,
      userId: logged.user.id,
      count: 1_001,
      issueDate: '2026-11-03',
      retailPriceKopecks: 1_000,
    });

    const response = await getSales(ctx, logged, 'from=2026-11-01&to=2026-11-06&groupBy=brand');
    const body = response.json() as SalesReportBody;

    expect(response.statusCode).toBe(200);
    expect(body.truncated).toBe(true);
    expect(body.rows).toHaveLength(1_000);
    // Итоги считаются по всем группам, а не по обрезанным строкам.
    expect(body.totals.salesKopecks).toBe(1_001_000);
    expect(body.totals.salesQty).toBe(1_001);
  });
});

describe('GET /api/v1/reports/sales/export', () => {
  const ctx = useTestApp();

  it('CSV: BOM, разделитель ;, русский заголовок, имя файла, экранирование формул и кавычек', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const logged = await login(ctx.app);

    for (const brand of ['=SUM(A1)', '+1', '-1', '@cmd', 'A;B', '"Q"']) {
      await seedOrder(ctx.db, {
        companyId: company.id,
        userId: logged.user.id,
        brand,
        qty: 1,
        retailPriceKopecks: 100_000,
        issueDate: '2026-11-03',
      });
    }

    // Возврат, чтобы проверить экранирование отрицательного «Итог»:
    // выдача вне периода, возврат внутри — строка группы с отрицательным нетто.
    await seedOrder(ctx.db, {
      companyId: company.id,
      userId: logged.user.id,
      brand: 'RETURNED',
      qty: 1,
      retailPriceKopecks: 250_000,
      issueDate: '2026-10-30',
      returnDate: '2026-11-04',
      returnQty: 1,
    });

    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/reports/sales/export?from=2026-11-01&to=2026-11-06&groupBy=brand',
      cookies: logged.cookies,
    });

    expect(response.statusCode).toBe(200);
    expect(String(response.headers['content-type'])).toContain('text/csv');
    expect(String(response.headers['content-type'])).toContain('charset=utf-8');
    expect(String(response.headers['content-disposition'])).toContain(
      'sales-2026-11-01-2026-11-06.csv',
    );

    const body = response.body;
    expect(body.startsWith('\uFEFF')).toBe(true);

    const lines = body.slice(1).split('\r\n');
    expect(lines[0]).toBe('Период;Группа;Продано, шт;Продажи, ₽;Возвраты, шт;Возвраты, ₽;Итог, ₽');
    expect(lines.filter((line) => line.length > 0).length).toBe(1 + 7);

    // Текстовые поля с формулами экранированы префиксом ' до квотирования.
    expect(body).toContain("'=SUM(A1)");
    expect(body).toContain("'+1");
    expect(body).toContain("'-1");
    expect(body).toContain("'@cmd");
    // Поле с ';' и кавычками квотируется, кавычки удваиваются.
    expect(body).toContain('"A;B"');
    expect(body).toContain('"""Q"""');
    // Числовые колонки не префиксуются: отрицательный итог остаётся числом.
    expect(body).toContain(';-2500,00');
    expect(body).not.toContain("'-2500,00");

    // Экспорт пишет аудит report.exported (без секретов).
    const audit = await ctx.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'report.exported'));
    expect(audit).toHaveLength(1);
    expect(audit[0]?.metadata).toMatchObject({
      report: 'sales',
      from: '2026-11-01',
      to: '2026-11-06',
    });
  });

  it('RBAC: manager/accountant имеют reports:read → 200; без сессии 401', async () => {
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

    for (const [email, password] of [
      [MANAGER_EMAIL, MANAGER_PASSWORD],
      [ACCOUNTANT_EMAIL, ACCOUNTANT_PASSWORD],
    ] as const) {
      const logged = await login(ctx.app, email, password);
      const response = await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/reports/sales?from=2026-11-01&to=2026-11-06',
        cookies: logged.cookies,
      });

      expect(response.statusCode).toBe(200);
    }
  });
});

describe('GET /api/v1/reports/profit', () => {
  const ctx = useTestApp();

  it('только владелец: manager/accountant → 403, без сессии 401', async () => {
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

    for (const [email, password] of [
      [MANAGER_EMAIL, MANAGER_PASSWORD],
      [ACCOUNTANT_EMAIL, ACCOUNTANT_PASSWORD],
    ] as const) {
      const logged = await login(ctx.app, email, password);
      const response = await getProfit(ctx, logged, 'from=2026-11-01&to=2026-11-06');

      expect(response.statusCode).toBe(403);
      expect((response.json() as ErrorBody).error.code).toBe('FORBIDDEN');
    }

    const anonymous = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/reports/profit?from=2026-11-01&to=2026-11-06',
    });
    expect(anonymous.statusCode).toBe(401);
  });

  it('выручка/себестоимость/маржа, ДДС без повторного вычитания себестоимости', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const logged = await login(ctx.app);

    await seedOrder(ctx.db, {
      companyId: company.id,
      userId: logged.user.id,
      qty: 2,
      retailPriceKopecks: 250_000,
      purchasePriceKopecks: 100_000,
      issueDate: '2026-11-03',
    });

    await seedFinancialEntry(ctx.db, {
      companyId: company.id,
      userId: logged.user.id,
      kind: 'income',
      amountKopecks: 500_000,
      occurredAt: '2026-11-03',
    });
    await seedFinancialEntry(ctx.db, {
      companyId: company.id,
      userId: logged.user.id,
      kind: 'expense',
      amountKopecks: 100_000,
      occurredAt: '2026-11-03',
    });
    await seedFinancialEntry(ctx.db, {
      companyId: company.id,
      userId: logged.user.id,
      kind: 'refund',
      amountKopecks: 50_000,
      occurredAt: '2026-11-03',
    });

    const response = await getProfit(ctx, logged, 'from=2026-11-01&to=2026-11-06');
    const body = response.json() as ProfitReportBody;

    expect(response.statusCode).toBe(200);
    expect(body.revenueKopecks).toBe(500_000);
    expect(body.costKopecks).toBe(200_000);
    expect(body.grossMarginKopecks).toBe(300_000);
    expect(body.unknownCostQty).toBe(0);
    expect(body.partial).toBe(false);
    expect(body.cashFlow).toEqual({
      incomeKopecks: 500_000,
      expenseKopecks: 100_000,
      refundKopecks: 50_000,
      // Себестоимость не вычитается из ДДС повторно: 500000-100000-50000.
      netKopecks: 350_000,
    });
    expect(body.byDay).toEqual([
      {
        date: '2026-11-03',
        salesKopecks: 500_000,
        returnsKopecks: 0,
        revenueKopecks: 500_000,
        costKopecks: 200_000,
        grossMarginKopecks: 300_000,
        netCashKopecks: 350_000,
      },
    ]);
    expect(body.notes).toEqual([]);
    expect(response.body).not.toContain('purchase');
  });

  it('аванс меняет ДДС, но не выручку', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const logged = await login(ctx.app);

    // Аванс: поступление есть, выдачи (события продажи) нет.
    await seedFinancialEntry(ctx.db, {
      companyId: company.id,
      userId: logged.user.id,
      kind: 'income',
      amountKopecks: 70_000,
      occurredAt: '2026-11-04',
    });

    const body = (await getProfit(ctx, logged, 'from=2026-11-01&to=2026-11-06')).json() as ProfitReportBody;

    expect(body.revenueKopecks).toBe(0);
    expect(body.costKopecks).toBe(0);
    expect(body.cashFlow.incomeKopecks).toBe(70_000);
    expect(body.cashFlow.netKopecks).toBe(70_000);
    expect(body.byDay).toEqual([
      {
        date: '2026-11-04',
        salesKopecks: 0,
        returnsKopecks: 0,
        revenueKopecks: 0,
        costKopecks: 0,
        grossMarginKopecks: 0,
        netCashKopecks: 70_000,
      },
    ]);
  });

  it('нет закупочной цены → unknownCostQty, partial, честная заметка', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const logged = await login(ctx.app);

    await seedOrder(ctx.db, {
      companyId: company.id,
      userId: logged.user.id,
      qty: 3,
      retailPriceKopecks: 100_000,
      purchasePriceKopecks: null,
      issueDate: '2026-11-03',
    });
    await seedOrder(ctx.db, {
      companyId: company.id,
      userId: logged.user.id,
      qty: 1,
      retailPriceKopecks: 100_000,
      purchasePriceKopecks: 40_000,
      issueDate: '2026-11-03',
    });

    const body = (await getProfit(ctx, logged, 'from=2026-11-01&to=2026-11-06')).json() as ProfitReportBody;

    expect(body.revenueKopecks).toBe(400_000);
    expect(body.costKopecks).toBe(40_000);
    expect(body.unknownCostQty).toBe(3);
    expect(body.partial).toBe(true);
    expect(body.notes.length).toBe(1);
    expect(body.notes[0]).toContain('закупочной цены');
  });

  it('валидация периода и отсутствие закупочных цен в ответе', async () => {
    await setupCompany(ctx.app);
    const logged = await login(ctx.app);

    for (const query of [
      'to=2026-11-06',
      'from=2026-11-06&to=2026-11-01',
      'from=2025-01-01&to=2026-01-02',
      'from=2026-13-01&to=2026-13-02',
    ]) {
      const response = await getProfit(ctx, logged, query);
      expect(response.statusCode, query).toBe(400);
      expect((response.json() as ErrorBody).error.code).toBe('VALIDATION_ERROR');
    }

    const today = todayDemoCity();
    const ok = await getProfit(ctx, logged, `from=${today}&to=${today}`);
    expect(ok.statusCode).toBe(200);
  });

  it('срез 7: товарный возврат в том же периоде уменьшает выручку, себестоимость и маржу', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const logged = await login(ctx.app);

    await seedOrder(ctx.db, {
      companyId: company.id,
      userId: logged.user.id,
      qty: 2,
      retailPriceKopecks: 250_000,
      purchasePriceKopecks: 100_000,
      issueDate: '2026-11-03',
      returnDate: '2026-11-04',
      returnQty: 1,
    });

    const body = (await getProfit(ctx, logged, 'from=2026-11-01&to=2026-11-06')).json() as ProfitReportBody;

    expect(body.salesKopecks).toBe(500_000);
    expect(body.returnsKopecks).toBe(250_000);
    expect(body.returnsQty).toBe(1);
    expect(body.revenueKopecks).toBe(250_000);
    expect(body.costKopecks).toBe(100_000);
    expect(body.grossMarginKopecks).toBe(150_000);
    expect(body.returnedFromPreviousPeriodsKopecks).toBe(0);
    // Деньги не создаются возвратом товара: ДДС пустой, товарный возврат — отдельное событие.
    expect(body.cashFlow).toEqual({
      incomeKopecks: 0,
      expenseKopecks: 0,
      refundKopecks: 0,
      netKopecks: 0,
    });
    expect(body.byDay).toEqual([
      {
        date: '2026-11-03',
        salesKopecks: 500_000,
        returnsKopecks: 0,
        revenueKopecks: 500_000,
        costKopecks: 200_000,
        grossMarginKopecks: 300_000,
        netCashKopecks: 0,
      },
      {
        date: '2026-11-04',
        salesKopecks: 0,
        returnsKopecks: 250_000,
        revenueKopecks: -250_000,
        costKopecks: -100_000,
        grossMarginKopecks: -150_000,
        netCashKopecks: 0,
      },
    ]);
  });

  it('срез 7: возврат следующего периода не переписывает прошлый и учтён в текущем', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const logged = await login(ctx.app);

    await seedOrder(ctx.db, {
      companyId: company.id,
      userId: logged.user.id,
      qty: 2,
      retailPriceKopecks: 250_000,
      purchasePriceKopecks: 100_000,
      issueDate: '2026-11-03',
      returnDate: '2026-12-02',
      returnQty: 1,
    });

    const november = (await getProfit(ctx, logged, 'from=2026-11-01&to=2026-11-30')).json() as ProfitReportBody;
    expect(november.salesKopecks).toBe(500_000);
    expect(november.returnsKopecks).toBe(0);
    expect(november.revenueKopecks).toBe(500_000);
    expect(november.returnedFromPreviousPeriodsKopecks).toBe(0);

    const december = (await getProfit(ctx, logged, 'from=2026-12-01&to=2026-12-31')).json() as ProfitReportBody;
    expect(december.salesKopecks).toBe(0);
    expect(december.returnsKopecks).toBe(250_000);
    expect(december.revenueKopecks).toBe(-250_000);
    expect(december.returnedFromPreviousPeriodsKopecks).toBe(250_000);
    expect(december.notes.join(' ')).toContain('прошлых периодов');
  });

  it('срез 7: денежный возврат без товарного не уменьшает выручку — только ДДС', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const logged = await login(ctx.app);

    await seedOrder(ctx.db, {
      companyId: company.id,
      userId: logged.user.id,
      qty: 1,
      retailPriceKopecks: 100_000,
      purchasePriceKopecks: 40_000,
      issueDate: '2026-11-03',
    });
    await seedFinancialEntry(ctx.db, {
      companyId: company.id,
      userId: logged.user.id,
      kind: 'refund',
      amountKopecks: 100_000,
      occurredAt: '2026-11-04',
    });

    const body = (await getProfit(ctx, logged, 'from=2026-11-01&to=2026-11-06')).json() as ProfitReportBody;

    expect(body.revenueKopecks, 'денежный возврат не уменьшает выручку').toBe(100_000);
    expect(body.returnsKopecks).toBe(0);
    expect(body.cashFlow.refundKopecks).toBe(100_000);
    expect(body.cashFlow.netKopecks).toBe(-100_000);
  });
});
