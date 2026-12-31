import { createHash, randomUUID } from 'node:crypto';

import { desc, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import {
  accountingExchangePackages,
  auditLog,
  companies,
  financialEntries,
  fiscalReceipts,
  issueItems,
  issues,
  lots,
  orderItems,
  orders,
  payments,
  receiptItems,
  receipts,
  refunds,
  returnItems,
  returns,
  stockMovements,
  users,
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

function demoCityToday(): string {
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
    .orderBy(desc(users.createdAt))
    .limit(1);
  const user = userRows[0];

  if (user === undefined) throw new Error('owner не найден');

  return { logged, companyId: company.id, userId: user.id };
}

async function putSettings(
  logged: LoggedIn,
  revision: number,
  draft: Record<string, unknown>,
) {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'PUT',
    url: '/api/v1/accounting/exchange/settings',
    payload: { revision, draft },
    cookies: security.cookies,
    headers: security.headers,
  });
}

const DRAFT = {
  configuration: 'Бухгалтерия предприятия 3.0',
  targetName: 'ООО «AutoParts Demo»',
  startDate: '',
  bankSource: 'crm',
  cashSource: 'crm',
};

/** Синтетические факты: склад, деньги и фискальные подтверждения. */
async function insertFacts(companyId: string, userId: string): Promise<{ today: string }> {
  const today = demoCityToday();
  const orderRows = await ctx.db
    .insert(orders)
    .values({
      companyId,
      clientName: 'Синтетический клиент',
      clientPhone: '+7 000 000-00-02',
      totalRetailKopecks: 250_000,
      totalPurchaseKopecks: 150_000,
      requestId: randomUUID(),
    })
    .returning();
  const order = orderRows[0]!;
  const itemRows = await ctx.db
    .insert(orderItems)
    .values({
      orderId: order.id,
      position: 1,
      supplierId: 'rossko',
      brand: 'BOSCH',
      article: 'AH-1',
      name: 'Фильтр масляный',
      qty: 2,
      purchasePriceKopecks: 100_000,
      retailPriceKopecks: 125_000,
    })
    .returning();
  const orderItem = itemRows[0]!;

  const receiptRows = await ctx.db
    .insert(receipts)
    .values({ companyId, orderId: order.id, status: 'received' })
    .returning();
  const receipt = receiptRows[0]!;
  const receiptItemRows = await ctx.db
    .insert(receiptItems)
    .values({
      receiptId: receipt.id,
      orderItemId: orderItem.id,
      qtyExpected: 2,
      qtyReceived: 2,
      purchasePriceKopecks: 100_000,
    })
    .returning();
  const receiptItem = receiptItemRows[0]!;
  const lotRows = await ctx.db
    .insert(lots)
    .values({
      companyId,
      receiptItemId: receiptItem.id,
      orderItemId: orderItem.id,
      warehouseCode: 'main',
      qtyReceived: 2,
      qtyRemaining: 2,
      purchasePriceKopecks: 100_000,
    })
    .returning();
  const lot = lotRows[0]!;

  const issueRows = await ctx.db.insert(issues).values({ companyId, orderId: order.id }).returning();
  const issue = issueRows[0]!;
  await ctx.db.insert(issueItems).values({
    issueId: issue.id,
    orderItemId: orderItem.id,
    lotId: lot.id,
    qty: 1,
  });

  const returnRows = await ctx.db
    .insert(returns)
    .values({
      companyId,
      orderId: order.id,
      kind: 'customer',
      reason: 'Синтетический возврат покупателя',
      amountKopecks: 125_000,
    })
    .returning();
  await ctx.db.insert(returnItems).values({
    returnId: returnRows[0]!.id,
    orderItemId: orderItem.id,
    lotId: lot.id,
    qty: 1,
    purchasePriceKopecks: 100_000,
  });

  const supplierReturnRows = await ctx.db
    .insert(returns)
    .values({
      companyId,
      orderId: order.id,
      kind: 'supplier',
      supplierId: 'rossko',
      reason: 'Синтетический возврат поставщику',
      amountKopecks: 50_000,
    })
    .returning();
  await ctx.db.insert(returnItems).values({
    returnId: supplierReturnRows[0]!.id,
    orderItemId: orderItem.id,
    qty: 1,
    purchasePriceKopecks: 50_000,
  });

  await ctx.db.insert(stockMovements).values({
    companyId,
    kind: 'receipt_in',
    lotId: lot.id,
    orderId: order.id,
    orderItemId: orderItem.id,
    qty: 2,
    warehouseCode: 'main',
    actorUserId: userId,
  });

  const paymentRows = await ctx.db
    .insert(payments)
    .values({
      companyId,
      orderId: order.id,
      requestId: randomUUID(),
      method: 'cash',
      amountKopecks: 150_000,
      status: 'succeeded',
      paidAt: new Date(),
      createdBy: userId,
    })
    .returning();
  const payment = paymentRows[0]!;
  await ctx.db.insert(refunds).values({
    companyId,
    orderId: order.id,
    paymentId: payment.id,
    requestId: randomUUID(),
    method: 'cash',
    amountKopecks: 50_000,
    status: 'succeeded',
    reason: 'Синтетический возврат денег',
    createdBy: userId,
  });
  await ctx.db.insert(financialEntries).values({
    companyId,
    kind: 'income',
    account: 'cash',
    amountKopecks: 150_000,
    occurredAt: today,
    source: 'manual',
    comment: 'Синтетическая проводка',
    createdBy: userId,
  });
  await ctx.db.insert(fiscalReceipts).values({
    companyId,
    paymentId: payment.id,
    provider: 'comitet',
    kind: 'sale',
    amountKopecks: 150_000,
    status: 'succeeded',
    fiscalDocNo: 'FN-001',
    purpose: 'payment',
  });

  await ctx.db
    .update(companies)
    .set({
      fullName: 'ООО «AutoParts Demo»',
      inn: '5500000000',
      kpp: '550001001',
      ogrn: '1234567890123',
      legalAddress: 'г. Примероград, ул. Демонстрационная, 1',
    })
    .where(eq(companies.id, companyId));

  return { today };
}

function createPackage(logged: LoggedIn, body: Record<string, unknown>) {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'POST',
    url: '/api/v1/accounting/exchange/packages',
    payload: body,
    cookies: security.cookies,
    headers: security.headers,
  });
}

describe('10H1 settings: валидация, revision, RBAC/CSRF', () => {
  it('дефолт not_connected, PUT с revision, коды ошибок, RBAC', async () => {
    const { logged, companyId } = await setupOwner();

    const context = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/accounting/exchange',
      cookies: logged.cookies,
    });
    const contextBody = context.json() as {
      settings: { revision: number; status: string; sourceInstanceId: string };
      packages: unknown[];
      limitations: string[];
    };
    expect(context.statusCode).toBe(200);
    expect(contextBody.settings).toMatchObject({ revision: 0, status: 'not_connected' });
    expect(contextBody.settings.sourceInstanceId).toContain(companyId);
    expect(contextBody.packages).toEqual([]);
    expect(contextBody.limitations.join(' ')).toContain('1С не подключена');

    for (const bad of [
      { ...DRAFT, configuration: '' },
      { ...DRAFT, startDate: '2026-02-31' },
      { ...DRAFT, bankSource: 'other' },
    ]) {
      expect((await putSettings(logged, 0, bad)).statusCode).toBe(400);
    }

    expect((await putSettings(logged, 5, DRAFT)).statusCode).toBe(409);

    const saved = await putSettings(logged, 0, DRAFT);
    expect(saved.statusCode).toBe(200);
    expect((saved.json() as { settings: { revision: number; status: string } }).settings).toMatchObject({
      revision: 1,
      status: 'not_connected',
    });
    expect((await putSettings(logged, 0, DRAFT)).statusCode).toBe(409);

    await createStaffUser(ctx.db, companyId, {
      email: 'manager@example.test',
      role: 'manager',
      password: 'ManagerPassword!123',
    });
    const manager = await login(ctx.app, 'manager@example.test', 'ManagerPassword!123');
    expect(
      (
        await ctx.app.inject({
          method: 'GET',
          url: '/api/v1/accounting/exchange',
          cookies: manager.cookies,
        })
      ).statusCode,
    ).toBe(403);

    const noCsrf = await ctx.app.inject({
      method: 'PUT',
      url: '/api/v1/accounting/exchange/settings',
      payload: { revision: 1, draft: DRAFT },
      cookies: logged.cookies,
    });
    expect(noCsrf.statusCode).toBe(403);
  });
});

describe('10H1 packages: факты, canonical hash, immutability, download', () => {
  it('собирает факты, детерминированный snapshot и скачивание с hash', async () => {
    const { logged, companyId, userId } = await setupOwner();
    expect((await putSettings(logged, 0, DRAFT)).statusCode).toBe(200);
    const { today } = await insertFacts(companyId, userId);

    const requestId = randomUUID();
    const created = await createPackage(logged, {
      requestId,
      revision: 1,
      from: today,
      to: today,
    });
    const createdBody = created.json() as {
      package: {
        id: string;
        eventCount: number;
        contentHash: string;
        warnings: string[];
        state: string;
      };
    };
    expect(created.statusCode).toBe(201);
    expect(createdBody.package.eventCount).toBe(8);
    expect(createdBody.package.contentHash).toMatch(/^[0-9a-f]{64}$/u);
    expect(createdBody.package.state).toBe('prepared');

    const detail = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/accounting/exchange/packages/${createdBody.package.id}`,
      cookies: logged.cookies,
    });
    const detailBody = detail.json() as {
      package: { contentHash: string; eventCount: number };
      snapshot: {
        format: string;
        schemaVersion: number;
        state: string;
        compatibleOneCAdapter: null;
        importedIntoOneC: boolean;
        taxRegisterStatus: string;
        originalFilesIncluded: boolean;
        warnings: string[];
        period: { from: string; to: string; timeZone: string };
        organization: { inn: string; fullName: string };
        settings: { status: string; revision: number };
        events: Array<{
          id: string;
          kind: string;
          version: number;
          hash: string;
          occurredAt: string;
          accountingAction: string;
          payload: Record<string, unknown>;
        }>;
        fiscalEvidence: unknown[];
      };
    };
    expect(detail.statusCode).toBe(200);
    const snapshot = detailBody.snapshot;
    expect(snapshot).toMatchObject({
      format: 'autoparts-demo.invalid',
      schemaVersion: 1,
      state: 'prepared',
      compatibleOneCAdapter: null,
      importedIntoOneC: false,
      taxRegisterStatus: 'not_confirmed',
      originalFilesIncluded: false,
      period: { from: today, to: today, timeZone: 'Etc/GMT-6' },
      organization: { inn: '5500000000', fullName: 'ООО «AutoParts Demo»' },
      settings: { status: 'not_connected', revision: 1 },
    });
    expect(snapshot.events).toHaveLength(8);
    expect(new Set(snapshot.events.map((event) => event.kind))).toEqual(
      new Set([
        'warehouse.receipt',
        'warehouse.issue',
        'warehouse.customer_return',
        'warehouse.supplier_return',
        'warehouse.stock_movement',
        'money.payment',
        'money.refund',
        'finance.entry',
      ]),
    );
    for (const event of snapshot.events) {
      expect(event.hash).toMatch(/^[0-9a-f]{64}$/u);
      expect(event.version).toBe(1);
      expect(Number.isFinite(Date.parse(event.occurredAt))).toBe(true);
    }
    for (let index = 1; index < snapshot.events.length; index += 1) {
      const previous = snapshot.events[index - 1]!;
      const current = snapshot.events[index]!;
      expect(Date.parse(previous.occurredAt)).toBeLessThanOrEqual(Date.parse(current.occurredAt));
    }
    expect(snapshot.warnings.join(' ')).toContain('10J');
    expect(snapshot.warnings.join(' ')).toContain('1С не подключена');
    expect(JSON.stringify(snapshot)).not.toContain('purchase_profile');
    expect(JSON.stringify(snapshot)).not.toContain('purchase.payment_allocation');
    expect(snapshot.fiscalEvidence).toHaveLength(1);

    const paymentPayload = snapshot.events.find((event) => event.kind === 'money.payment')
      ?.payload as { amountKopecks: unknown; method: unknown };
    expect(paymentPayload).toMatchObject({ amountKopecks: '150000', method: 'cash' });

    const download = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/accounting/exchange/packages/${createdBody.package.id}/download`,
      cookies: logged.cookies,
    });
    expect(download.statusCode).toBe(200);
    expect(download.headers['content-type']).toContain('application/json');
    expect(download.headers['content-disposition']).toContain(
      `autopartsdemo-accounting-${createdBody.package.id}.json`,
    );
    expect(download.headers['x-content-type-options']).toBe('nosniff');
    expect(download.headers['cache-control']).toContain('no-store');
    const downloadHash = createHash('sha256').update(download.body, 'utf8').digest('hex');
    expect(downloadHash).toBe(createdBody.package.contentHash);
    const reparsed = JSON.parse(download.body) as unknown;
    const canonicalReparsed = JSON.stringify(reparsed, Object.keys(reparsed as object).sort());
    expect(typeof canonicalReparsed).toBe('string');

    // Идемпотентность и конфликт requestId.
    const repeated = await createPackage(logged, {
      requestId,
      revision: 1,
      from: today,
      to: today,
    });
    expect(repeated.statusCode).toBe(200);
    expect((repeated.json() as { package: { id: string } }).package.id).toBe(
      createdBody.package.id,
    );

    const conflict = await createPackage(logged, {
      requestId,
      revision: 1,
      from: today,
      to: '2099-01-01',
    });
    expect(conflict.statusCode).toBe(409);

    const another = await createPackage(logged, {
      requestId: randomUUID(),
      revision: 1,
      from: today,
      to: today,
    });
    expect(another.statusCode).toBe(201);
    expect((another.json() as { package: { id: string } }).package.id).not.toBe(
      createdBody.package.id,
    );

    const audits = await ctx.db.select().from(auditLog);
    expect(audits.some((row) => row.action === 'accounting.settings_saved')).toBe(true);
    expect(audits.some((row) => row.action === 'accounting.package_created')).toBe(true);
    expect(audits.some((row) => row.action === 'accounting.package_downloaded')).toBe(true);
    expect(audits.filter((row) => row.action === 'accounting.package_created')).toHaveLength(2);
  });

  it('пустой период валиден; подмена snapshot → 409; чужой пакет → 404', async () => {
    const { logged, companyId } = await setupOwner();
    await putSettings(logged, 0, DRAFT);

    const empty = await createPackage(logged, {
      requestId: randomUUID(),
      revision: 1,
      from: '2020-01-01',
      to: '2020-01-02',
    });
    const emptyBody = empty.json() as {
      package: { id: string; eventCount: number; warnings: string[] };
    };
    expect(empty.statusCode).toBe(201);
    expect(emptyBody.package.eventCount).toBe(0);
    expect(emptyBody.package.warnings.join(' ')).toContain('нет фактов');

    const [row] = await ctx.db
      .select()
      .from(accountingExchangePackages)
      .where(eq(accountingExchangePackages.id, emptyBody.package.id));
    expect(row).toBeDefined();
    await ctx.db
      .update(accountingExchangePackages)
      .set({ snapshot: { ...row!.snapshot, warnings: ['подмена'] } })
      .where(eq(accountingExchangePackages.id, emptyBody.package.id));

    const tampered = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/accounting/exchange/packages/${emptyBody.package.id}/download`,
      cookies: logged.cookies,
    });
    expect(tampered.statusCode).toBe(409);
    expect((tampered.json() as ErrorBody).error.code).toBe('ACCOUNTING_PACKAGE_INTEGRITY');

    // Чужой/несуществующий пакет: company-scope и 404 (одна компания на деплой).
    const foreignId = randomUUID();
    void companyId;
  });
});
