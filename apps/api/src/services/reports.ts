import { ValidationError } from '@autopartsdemo/core';
import type { Database } from '@autopartsdemo/db';
import {
  clients,
  financialEntries,
  issueItems,
  issues,
  orderItems,
  orders,
  returnItems,
  returns,
} from '@autopartsdemo/db';
import { and, eq, gte, inArray, lt, lte, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

import {
  inclusiveDays,
  isRealIsoDate,
  demoCityDateLabel,
  demoCityDayEndExclusive,
  demoCityDayStart,
} from '../lib/local-date.js';

export const SALES_GROUP_BY = ['day', 'brand', 'client'] as const;

export type SalesGroupBy = (typeof SALES_GROUP_BY)[number];

/** Лимит строк отчёта: больше — `truncated: true` и явное предупреждение. */
export const MAX_REPORT_ROWS = 1_000;

/** Максимальный период отчёта — 366 дней включительно. */
export const MAX_REPORT_DAYS = 366;

/** Проверка периода: ISO-даты, from <= to, не более 366 дней. */
export function assertReportPeriod(from: string, to: string): void {
  if (!isRealIsoDate(from) || !isRealIsoDate(to)) {
    throw new ValidationError('Даты периода должны быть в формате YYYY-MM-DD');
  }

  if (from > to) {
    throw new ValidationError('Дата «с» не может быть позже даты «по»');
  }

  if (inclusiveDays(from, to) > MAX_REPORT_DAYS) {
    throw new ValidationError(`Период не может превышать ${MAX_REPORT_DAYS} дней`);
  }
}

export interface SalesRowDto {
  readonly key: string;
  readonly label: string;
  readonly salesQty: number;
  readonly salesKopecks: number;
  readonly returnsQty: number;
  readonly returnsKopecks: number;
  readonly netKopecks: number;
}

export interface SalesTotalsDto {
  readonly salesQty: number;
  readonly salesKopecks: number;
  readonly returnsQty: number;
  readonly returnsKopecks: number;
  readonly netKopecks: number;
}

export interface SalesReportDto {
  readonly from: string;
  readonly to: string;
  readonly groupBy: SalesGroupBy;
  readonly rows: SalesRowDto[];
  readonly totals: SalesTotalsDto;
  readonly ordersCount: number;
  readonly truncated: boolean;
}

interface RawGroupRow {
  readonly key: string;
  readonly qty: number;
  readonly amount: number;
}

interface MutableGroup {
  salesQty: number;
  salesKopecks: number;
  returnsQty: number;
  returnsKopecks: number;
}

function groupKeySql(groupBy: SalesGroupBy, dateColumn: AnyPgColumn): SQL<string> {
  if (groupBy === 'day') {
    return sql<string>`to_char(${dateColumn} AT TIME ZONE 'Etc/GMT-6', 'YYYY-MM-DD')`;
  }

  if (groupBy === 'brand') {
    return sql<string>`${orderItems.brand}`;
  }

  return sql<string>`coalesce(${clients.name}, 'Без клиента')`;
}

/** Фактические продажи: строки выдач на дату `issues.created_at`. */
async function loadSalesGroups(
  db: Database,
  companyId: string,
  from: string,
  to: string,
  groupBy: SalesGroupBy,
): Promise<RawGroupRow[]> {
  const fromDate = demoCityDayStart(from);
  const toDate = demoCityDayEndExclusive(to);
  const range = and(
    eq(issues.companyId, companyId),
    gte(issues.createdAt, fromDate),
    lt(issues.createdAt, toDate),
  );
  const key = groupKeySql(groupBy, issues.createdAt);
  const qty = sql<number>`coalesce(sum(${issueItems.qty}), 0)::int`;
  const amount = sql<number>`coalesce(sum(${issueItems.qty}::bigint * ${orderItems.retailPriceKopecks}), 0)::bigint`;

  const rows =
    groupBy === 'client'
      ? await db
          .select({ key, qty, amount })
          .from(issueItems)
          .innerJoin(issues, eq(issueItems.issueId, issues.id))
          .innerJoin(orderItems, eq(issueItems.orderItemId, orderItems.id))
          .innerJoin(orders, eq(issues.orderId, orders.id))
          .leftJoin(clients, eq(orders.clientId, clients.id))
          .where(range)
          .groupBy(key)
      : await db
          .select({ key, qty, amount })
          .from(issueItems)
          .innerJoin(issues, eq(issueItems.issueId, issues.id))
          .innerJoin(orderItems, eq(issueItems.orderItemId, orderItems.id))
          .where(range)
          .groupBy(key);

  return rows.map((row) => ({ key: row.key, qty: Number(row.qty), amount: Number(row.amount) }));
}

/** Возвраты покупателя: строки на дату `returns.created_at` при `kind='customer'`. */
async function loadReturnGroups(
  db: Database,
  companyId: string,
  from: string,
  to: string,
  groupBy: SalesGroupBy,
): Promise<RawGroupRow[]> {
  const fromDate = demoCityDayStart(from);
  const toDate = demoCityDayEndExclusive(to);
  const range = and(
    eq(returns.companyId, companyId),
    eq(returns.kind, 'customer'),
    gte(returns.createdAt, fromDate),
    lt(returns.createdAt, toDate),
  );
  const key = groupKeySql(groupBy, returns.createdAt);
  const qty = sql<number>`coalesce(sum(${returnItems.qty}), 0)::int`;
  const amount = sql<number>`coalesce(sum(${returnItems.qty}::bigint * ${orderItems.retailPriceKopecks}), 0)::bigint`;

  const rows =
    groupBy === 'client'
      ? await db
          .select({ key, qty, amount })
          .from(returnItems)
          .innerJoin(returns, eq(returnItems.returnId, returns.id))
          .innerJoin(orderItems, eq(returnItems.orderItemId, orderItems.id))
          .innerJoin(orders, eq(returns.orderId, orders.id))
          .leftJoin(clients, eq(orders.clientId, clients.id))
          .where(range)
          .groupBy(key)
      : await db
          .select({ key, qty, amount })
          .from(returnItems)
          .innerJoin(returns, eq(returnItems.returnId, returns.id))
          .innerJoin(orderItems, eq(returnItems.orderItemId, orderItems.id))
          .where(range)
          .groupBy(key);

  return rows.map((row) => ({ key: row.key, qty: Number(row.qty), amount: Number(row.amount) }));
}

async function loadSalesOrdersCount(
  db: Database,
  companyId: string,
  from: string,
  to: string,
): Promise<number> {
  const rows = await db
    .select({ count: sql<number>`count(distinct ${issues.orderId})::int` })
    .from(issues)
    .where(
      and(
        eq(issues.companyId, companyId),
        gte(issues.createdAt, demoCityDayStart(from)),
        lt(issues.createdAt, demoCityDayEndExclusive(to)),
      ),
    );

  return rows[0]?.count ?? 0;
}

/**
 * Отчёт продаж: фактические события, а не текущий статус заказа.
 * Закупочные цены в ответ не попадают никогда.
 */
export async function buildSalesReport(
  db: Database,
  params: {
    readonly companyId: string;
    readonly from: string;
    readonly to: string;
    readonly groupBy: SalesGroupBy;
  },
): Promise<SalesReportDto> {
  const { companyId, from, to, groupBy } = params;

  assertReportPeriod(from, to);

  const [salesGroups, returnGroups, ordersCount] = await Promise.all([
    loadSalesGroups(db, companyId, from, to, groupBy),
    loadReturnGroups(db, companyId, from, to, groupBy),
    loadSalesOrdersCount(db, companyId, from, to),
  ]);

  const groups = new Map<string, MutableGroup>();
  const ensure = (key: string): MutableGroup => {
    const existing = groups.get(key);

    if (existing !== undefined) {
      return existing;
    }

    const created: MutableGroup = {
      salesQty: 0,
      salesKopecks: 0,
      returnsQty: 0,
      returnsKopecks: 0,
    };
    groups.set(key, created);

    return created;
  };

  for (const row of salesGroups) {
    const group = ensure(row.key);
    group.salesQty += row.qty;
    group.salesKopecks += row.amount;
  }

  for (const row of returnGroups) {
    const group = ensure(row.key);
    group.returnsQty += row.qty;
    group.returnsKopecks += row.amount;
  }

  const keys = [...groups.keys()].sort((left, right) =>
    groupBy === 'day' ? left.localeCompare(right) : left.localeCompare(right, 'ru'),
  );

  const allRows: SalesRowDto[] = keys.map((key) => {
    const group = groups.get(key) as MutableGroup;

    return {
      key,
      label: groupBy === 'day' ? demoCityDateLabel(key) : key,
      salesQty: group.salesQty,
      salesKopecks: group.salesKopecks,
      returnsQty: group.returnsQty,
      returnsKopecks: group.returnsKopecks,
      netKopecks: group.salesKopecks - group.returnsKopecks,
    };
  });

  const totals = allRows.reduce<SalesTotalsDto>(
    (accumulator, row) => ({
      salesQty: accumulator.salesQty + row.salesQty,
      salesKopecks: accumulator.salesKopecks + row.salesKopecks,
      returnsQty: accumulator.returnsQty + row.returnsQty,
      returnsKopecks: accumulator.returnsKopecks + row.returnsKopecks,
      netKopecks: accumulator.netKopecks + row.netKopecks,
    }),
    { salesQty: 0, salesKopecks: 0, returnsQty: 0, returnsKopecks: 0, netKopecks: 0 },
  );

  return {
    from,
    to,
    groupBy,
    rows: allRows.slice(0, MAX_REPORT_ROWS),
    totals,
    ordersCount,
    truncated: allRows.length > MAX_REPORT_ROWS,
  };
}

const SALES_CSV_HEADER = [
  'Период',
  'Группа',
  'Продано, шт',
  'Продажи, ₽',
  'Возвраты, шт',
  'Возвраты, ₽',
  'Итог, ₽',
] as const;

const FORMULA_PREFIX_PATTERN = /^[=+\-@\t\r]/;
const CSV_QUOTE_PATTERN = /[;"\r\n]/;

/** Защита от CSV-инъекций: значение, начинающееся с = + - @ tab CR, префиксуется '. */
export function escapeCsvFormula(value: string): string {
  return FORMULA_PREFIX_PATTERN.test(value) ? `'${value}` : value;
}

/** Квотирование поля: ; " CR LF → в кавычки, внутренние кавычки удваиваются. */
export function quoteCsvField(value: string): string {
  return CSV_QUOTE_PATTERN.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/**
 * Текстовое поле: защита от формул (значение из пользовательских данных) + квотирование.
 * Числовые колонки не префиксуются, иначе Excel теряет числовой тип у отрицательных сумм.
 */
export function quoteCsvText(value: string): string {
  return quoteCsvField(escapeCsvFormula(value));
}

/** Копейки → рубли с двумя знаками, десятичная запятая. */
export function formatRubles(kopecks: number): string {
  const sign = kopecks < 0 ? '-' : '';
  const absolute = Math.abs(Math.trunc(kopecks));
  const rubles = Math.floor(absolute / 100);
  const cents = String(absolute % 100).padStart(2, '0');

  return `${sign}${rubles},${cents}`;
}

/** CSV-экспорт продаж: BOM, разделитель ';', русский заголовок, защита от формул в тексте. */
export function toSalesCsv(report: SalesReportDto): string {
  const period = `${report.from} — ${report.to}`;
  const lines: string[] = [SALES_CSV_HEADER.map(quoteCsvText).join(';')];

  for (const row of report.rows) {
    const textFields = [period, row.label].map(quoteCsvText);
    const numericFields = [
      String(row.salesQty),
      formatRubles(row.salesKopecks),
      String(row.returnsQty),
      formatRubles(row.returnsKopecks),
      formatRubles(row.netKopecks),
    ].map(quoteCsvField);

    lines.push([...textFields, ...numericFields].join(';'));
  }

  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export interface ProfitCashFlowDto {
  readonly incomeKopecks: number;
  readonly expenseKopecks: number;
  readonly refundKopecks: number;
  readonly netKopecks: number;
}

export interface ProfitDayDto {
  readonly date: string;
  readonly salesKopecks: number;
  readonly returnsKopecks: number;
  readonly revenueKopecks: number;
  readonly costKopecks: number;
  readonly grossMarginKopecks: number;
  readonly netCashKopecks: number;
}

export interface ProfitReportDto {
  readonly from: string;
  readonly to: string;
  readonly salesKopecks: number;
  readonly returnsKopecks: number;
  readonly returnedFromPreviousPeriodsKopecks: number;
  readonly returnsQty: number;
  readonly revenueKopecks: number;
  readonly costKopecks: number;
  readonly grossMarginKopecks: number;
  readonly unknownCostQty: number;
  readonly partial: boolean;
  readonly cashFlow: ProfitCashFlowDto;
  readonly byDay: ProfitDayDto[];
  readonly notes: string[];
}

interface ProfitDayAccumulator {
  salesKopecks: number;
  returnsKopecks: number;
  salesCostKopecks: number;
  returnsCostKopecks: number;
  netCashKopecks: number;
}

/**
 * Управленческий отчёт прибыли (только владелец, право `reports:profit`).
 * Продажи — выдачи периода; возвраты покупателя — по дате возврата (срез 7, A04).
 * `revenueKopecks` = продажи − возвраты, `costKopecks` — себестоимость с учётом возвращённых
 * позиций по снимку; возврат следующего периода не переписывает прошлый. ДДС — отдельно,
 * из `financial_entries`, без повторного вычитания себестоимости.
 */
export async function buildProfitReport(
  db: Database,
  params: { readonly companyId: string; readonly from: string; readonly to: string },
): Promise<ProfitReportDto> {
  const { companyId, from, to } = params;

  assertReportPeriod(from, to);

  const dayKey = sql<string>`to_char(${issues.createdAt} AT TIME ZONE 'Etc/GMT-6', 'YYYY-MM-DD')`;
  const returnDayKey = sql<string>`to_char(${returns.createdAt} AT TIME ZONE 'Etc/GMT-6', 'YYYY-MM-DD')`;
  const periodStart = demoCityDayStart(from);
  const periodEnd = demoCityDayEndExclusive(to);

  const [issueRows, returnRows, cashRows] = await Promise.all([
    db
      .select({
        day: dayKey,
        revenue: sql<number>`coalesce(sum(${issueItems.qty}::bigint * ${orderItems.retailPriceKopecks}), 0)::bigint`,
        cost: sql<number>`coalesce(sum(case when ${orderItems.purchasePriceKopecks} is null then 0 else ${issueItems.qty}::bigint * ${orderItems.purchasePriceKopecks} end), 0)::bigint`,
        unknownQty: sql<number>`coalesce(sum(case when ${orderItems.purchasePriceKopecks} is null then ${issueItems.qty} else 0 end), 0)::int`,
      })
      .from(issueItems)
      .innerJoin(issues, eq(issueItems.issueId, issues.id))
      .innerJoin(orderItems, eq(issueItems.orderItemId, orderItems.id))
      .where(
        and(
          eq(issues.companyId, companyId),
          gte(issues.createdAt, periodStart),
          lt(issues.createdAt, periodEnd),
        ),
      )
      .groupBy(dayKey),
    db
      .select({
        day: returnDayKey,
        orderId: returns.orderId,
        qty: sql<number>`coalesce(sum(${returnItems.qty}), 0)::int`,
        revenue: sql<number>`coalesce(sum(${returnItems.qty}::bigint * ${orderItems.retailPriceKopecks}), 0)::bigint`,
        cost: sql<number>`coalesce(sum(case when coalesce(${returnItems.purchasePriceKopecks}, ${orderItems.purchasePriceKopecks}) is null then 0 else ${returnItems.qty}::bigint * coalesce(${returnItems.purchasePriceKopecks}, ${orderItems.purchasePriceKopecks}) end), 0)::bigint`,
        unknownQty: sql<number>`coalesce(sum(case when coalesce(${returnItems.purchasePriceKopecks}, ${orderItems.purchasePriceKopecks}) is null then ${returnItems.qty} else 0 end), 0)::int`,
      })
      .from(returnItems)
      .innerJoin(returns, eq(returnItems.returnId, returns.id))
      .innerJoin(orderItems, eq(returnItems.orderItemId, orderItems.id))
      .where(
        and(
          eq(returns.companyId, companyId),
          eq(returns.kind, 'customer'),
          gte(returns.createdAt, periodStart),
          lt(returns.createdAt, periodEnd),
        ),
      )
      .groupBy(returnDayKey, returns.orderId),
    db
      .select({
        day: financialEntries.occurredAt,
        income: sql<number>`coalesce(sum(case when ${financialEntries.kind} = 'income' then ${financialEntries.amountKopecks} else 0 end), 0)::bigint`,
        expense: sql<number>`coalesce(sum(case when ${financialEntries.kind} = 'expense' then ${financialEntries.amountKopecks} else 0 end), 0)::bigint`,
        refund: sql<number>`coalesce(sum(case when ${financialEntries.kind} = 'refund' then ${financialEntries.amountKopecks} else 0 end), 0)::bigint`,
        reversal: sql<number>`coalesce(sum(case when ${financialEntries.kind} = 'reversal' then ${financialEntries.amountKopecks} else 0 end), 0)::bigint`,
      })
      .from(financialEntries)
      .where(
        and(
          eq(financialEntries.companyId, companyId),
          gte(financialEntries.occurredAt, from),
          lte(financialEntries.occurredAt, to),
        ),
      )
      .groupBy(financialEntries.occurredAt),
  ]);

  // Для строки «возврат по продажам прошлых периодов» нужна дата первой выдачи заказа.
  const orderIds = [...new Set(returnRows.map((row) => row.orderId))];
  const firstIssueByOrder = new Map<string, Date>();

  if (orderIds.length > 0) {
    const firstIssueRows = await db
      .select({ orderId: issues.orderId, firstIssue: sql<string>`min(${issues.createdAt})` })
      .from(issues)
      .where(inArray(issues.orderId, orderIds))
      .groupBy(issues.orderId);

    for (const row of firstIssueRows) {
      firstIssueByOrder.set(row.orderId, new Date(row.firstIssue));
    }
  }

  const days = new Map<string, ProfitDayAccumulator>();
  const ensureDay = (day: string): ProfitDayAccumulator => {
    const existing = days.get(day);

    if (existing !== undefined) {
      return existing;
    }

    const created: ProfitDayAccumulator = {
      salesKopecks: 0,
      returnsKopecks: 0,
      salesCostKopecks: 0,
      returnsCostKopecks: 0,
      netCashKopecks: 0,
    };
    days.set(day, created);

    return created;
  };

  let salesKopecks = 0;
  let salesCostKopecks = 0;
  let returnsKopecks = 0;
  let returnsCostKopecks = 0;
  let returnsQty = 0;
  let returnedFromPreviousPeriodsKopecks = 0;
  let unknownCostQty = 0;

  for (const row of issueRows) {
    const day = ensureDay(row.day);
    const revenue = Number(row.revenue);
    const cost = Number(row.cost);
    const unknown = Number(row.unknownQty);

    day.salesKopecks += revenue;
    day.salesCostKopecks += cost;
    salesKopecks += revenue;
    salesCostKopecks += cost;
    unknownCostQty += unknown;
  }

  for (const row of returnRows) {
    const day = ensureDay(row.day);
    const revenue = Number(row.revenue);
    const cost = Number(row.cost);
    const unknown = Number(row.unknownQty);

    day.returnsKopecks += revenue;
    day.returnsCostKopecks += cost;
    returnsKopecks += revenue;
    returnsCostKopecks += cost;
    returnsQty += Number(row.qty);
    unknownCostQty += unknown;

    const firstIssue = firstIssueByOrder.get(row.orderId);

    if (firstIssue !== undefined && firstIssue < periodStart) {
      returnedFromPreviousPeriodsKopecks += revenue;
    }
  }

  let incomeKopecks = 0;
  let expenseKopecks = 0;
  let refundKopecks = 0;
  let reversalKopecks = 0;

  for (const row of cashRows) {
    const income = Number(row.income);
    const expense = Number(row.expense);
    const refund = Number(row.refund);
    const reversal = Number(row.reversal);

    ensureDay(row.day).netCashKopecks += income - expense - refund + reversal;
    incomeKopecks += income;
    expenseKopecks += expense;
    refundKopecks += refund;
    reversalKopecks += reversal;
  }

  const byDay: ProfitDayDto[] = [...days.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([date, accumulator]) => {
      const revenue = accumulator.salesKopecks - accumulator.returnsKopecks;
      const cost = accumulator.salesCostKopecks - accumulator.returnsCostKopecks;

      return {
        date,
        salesKopecks: accumulator.salesKopecks,
        returnsKopecks: accumulator.returnsKopecks,
        revenueKopecks: revenue,
        costKopecks: cost,
        grossMarginKopecks: revenue - cost,
        netCashKopecks: accumulator.netCashKopecks,
      };
    });

  const revenueKopecks = salesKopecks - returnsKopecks;
  const costKopecks = salesCostKopecks - returnsCostKopecks;

  const notes: string[] = [];

  if (unknownCostQty > 0) {
    notes.push(`У ${unknownCostQty} ед. товара нет закупочной цены — себестоимость неполная (partial)`);
  }

  if (returnedFromPreviousPeriodsKopecks > 0) {
    notes.push(
      'Возвраты по продажам прошлых периодов учтены в текущем периоде отдельной строкой; прошлые периоды не пересчитываются',
    );
  }

  return {
    from,
    to,
    salesKopecks,
    returnsKopecks,
    returnedFromPreviousPeriodsKopecks,
    returnsQty,
    revenueKopecks,
    costKopecks,
    grossMarginKopecks: revenueKopecks - costKopecks,
    unknownCostQty,
    partial: unknownCostQty > 0,
    cashFlow: {
      incomeKopecks,
      expenseKopecks,
      refundKopecks,
      netKopecks: incomeKopecks - expenseKopecks - refundKopecks + reversalKopecks,
    },
    byDay,
    notes,
  };
}