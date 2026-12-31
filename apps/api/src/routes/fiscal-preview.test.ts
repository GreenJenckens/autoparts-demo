import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { fiscalReceipts } from '@autopartsdemo/db';

import { SECRETS_KEY_ENV } from '../lib/secrets.js';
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
const VALID_KEY = Buffer.alloc(32, 17).toString('base64');
const KOMTET_SECRET = {
  shopId: 'shop-qa',
  secretKey: 'TEST_KOMTET_SECRET_KEY',
  queueId: 'queue-qa',
};

let previousKey: string | undefined;

beforeEach(() => {
  previousKey = process.env[SECRETS_KEY_ENV];
  process.env[SECRETS_KEY_ENV] = VALID_KEY;
});

afterEach(() => {
  if (previousKey === undefined) {
    delete process.env[SECRETS_KEY_ENV];
  } else {
    process.env[SECRETS_KEY_ENV] = previousKey;
  }
});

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
    payload: { name: 'Фискальный Покупатель', phone: '+7 000 000-00-18' },
    cookies: sec(logged).cookies,
    headers: sec(logged).headers,
  });
  const clientId = (client.json() as { client: { id: string } }).client.id;

  return { logged, clientId, companyId: company.id };
}

async function createPaidOrder(
  logged: LoggedIn,
  clientId: string,
  paidKopecks = 12_500,
): Promise<{ orderId: string; orderItemId: string; total: number }> {
  const cart = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/cart/items',
    payload: {
      qty: 1,
      snapshot: {
        supplierId: 'rossko',
        brand: 'BOSCH',
        article: 'FISC-1',
        name: 'Фильтр масляный',
        retailPriceKopecks: 12_500,
        purchasePriceKopecks: 10_000,
        deliveryDays: 1,
        isOriginal: true,
      },
    },
    cookies: sec(logged).cookies,
    headers: sec(logged).headers,
  });

  if (cart.statusCode !== 201) throw new Error(`cart: ${cart.statusCode} ${cart.body}`);

  const order = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/orders',
    payload: { clientId, requestId: crypto.randomUUID() },
    cookies: sec(logged).cookies,
    headers: sec(logged).headers,
  });
  const orderBody = order.json() as {
    id: string;
    items: Array<{ id: string }>;
    totalRetailKopecks: number;
  };

  if (order.statusCode !== 201) throw new Error(`order: ${order.statusCode} ${order.body}`);

  if (paidKopecks > 0) {
    const payment = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/orders/${orderBody.id}/payments`,
      payload: { method: 'cash', amountKopecks: paidKopecks, requestId: crypto.randomUUID() },
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });

    if (payment.statusCode !== 201) throw new Error(`pay: ${payment.statusCode} ${payment.body}`);
  }

  return {
    orderId: orderBody.id,
    orderItemId: orderBody.items[0]?.id ?? '',
    total: orderBody.totalRetailKopecks,
  };
}

function saveSettings(logged: LoggedIn, overrides: Record<string, unknown> = {}) {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'PUT',
    url: '/api/v1/settings/fiscal/komtet',
    payload: {
      expectedVersion: 0,
      enabled: true,
      paymentAddress: 'г. Примероград, ул. Демонстрационная, 1',
      companyInn: '5501012345',
      sno: 5,
      defaultVat: '20',
      fiscalResponsibility: 'crm',
      secret: KOMTET_SECRET,
      ...overrides,
    },
    cookies: security.cookies,
    headers: security.headers,
  });
}

function preview(logged: LoggedIn, payload: Record<string, unknown>) {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'POST',
    url: '/api/v1/fiscal/preview',
    payload,
    cookies: security.cookies,
    headers: security.headers,
  });
}

const PREVIEW_BODY = {
  purpose: 'payment',
  paymentMethod: 'full_payment',
  print: true,
  recipient: { email: 'client@example.test', phone: '+70000000018' },
  vat: '20',
};

describe('POST /fiscal/preview: предпросмотр чека КОМТЕТ', () => {
  it('без настроек → 409 FISCAL_NOT_CONFIGURED, чек не создаётся', async () => {
    const { logged, clientId } = await setupOwner();
    const order = await createPaidOrder(logged, clientId);
    // Успешная оплата сама создаёт blocked-чек среза 4a; предпросмотр его не меняет.
    const receiptsBefore = await ctx.db.select().from(fiscalReceipts);

    const response = await preview(logged, { ...PREVIEW_BODY, orderId: order.orderId });
    const body = response.json() as ErrorBody;

    expect(response.statusCode).toBe(409);
    expect(body.error.code).toBe('FISCAL_NOT_CONFIGURED');
    expect(body.error.message).toContain('фискальный контур не включён');
    expect(body.error.message).toContain('секрет КОМТЕТ не настроен');
    expect(await ctx.db.select().from(fiscalReceipts)).toHaveLength(receiptsBefore.length);
  });

  it('настроенный контур: preview по заказу и succeeded-оплате, без записи чеков', async () => {
    const { logged, clientId } = await setupOwner();
    const order = await createPaidOrder(logged, clientId);
    expect((await saveSettings(logged)).statusCode).toBe(200);

    // Ожидающий терминальный платёж не должен попасть в предпросмотр.
    await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/orders/${order.orderId}/payments`,
      payload: { method: 'terminal_card', amountKopecks: 1_000, requestId: crypto.randomUUID() },
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    const receiptsBefore = await ctx.db.select().from(fiscalReceipts);

    const response = await preview(logged, { ...PREVIEW_BODY, orderId: order.orderId });
    const body = response.json() as {
      preview: {
        previewHash: string;
        totalKopecks: number;
        lines: Array<{ orderLineId: string; qty: number; priceKopecks: number; vat: string }>;
        payments: Array<{ type: string; amountKopecks: number; sourceMethod: string }>;
        company: { paymentAddress: string; inn: string; sno: number | null };
        recipient: { email: string | null; phone: string | null };
        canSend: boolean;
        issues: string[];
      };
      previewHash: string;
      canSend: boolean;
      issues: string[];
    };

    expect(response.statusCode).toBe(200);
    expect(body.previewHash).toMatch(/^[0-9a-f]{64}$/u);
    expect(body.preview.previewHash).toBe(body.previewHash);
    expect(body.preview.totalKopecks).toBe(order.total);
    expect(body.preview.lines).toHaveLength(1);
    expect(body.preview.lines[0]?.orderLineId).toBe(order.orderItemId);
    expect(body.preview.lines[0]?.qty).toBe(1);
    expect(body.preview.lines[0]?.priceKopecks).toBe(12_500);
    expect(body.preview.lines[0]?.vat).toBe('20');
    expect(body.preview.payments).toEqual([
      { type: 'cash', amountKopecks: order.total, sourceMethod: 'cash' },
    ]);
    expect(body.preview.company).toMatchObject({
      paymentAddress: 'г. Примероград, ул. Демонстрационная, 1',
      inn: '5501012345',
      sno: 5,
    });
    expect(body.preview.recipient).toEqual({
      email: 'client@example.test',
      phone: '+70000000018',
    });
    expect(body.canSend).toBe(true);
    expect(body.issues).toEqual([]);

    // Предпросмотр не создаёт новых фискальных чеков (отправка — 10B2b):
    // после оплаты уже есть blocked-чек среза 4a, его количество не меняется.
    expect(await ctx.db.select().from(fiscalReceipts)).toHaveLength(receiptsBefore.length);
  });

  it('выключенные настройки → 409; частичная оплата → canSend=false с issues', async () => {
    const { logged, clientId } = await setupOwner();
    const partialOrder = await createPaidOrder(logged, clientId, 5_000);
    const receiptsBefore = await ctx.db.select().from(fiscalReceipts);

    expect((await saveSettings(logged)).statusCode).toBe(200);
    const partial = await preview(logged, { ...PREVIEW_BODY, orderId: partialOrder.orderId });
    const partialBody = partial.json() as {
      canSend: boolean;
      issues: string[];
      preview: { payments: Array<{ amountKopecks: number }>; lines: unknown[] };
    };
    expect(partial.statusCode).toBe(200);
    expect(partialBody.canSend).toBe(false);
    expect(partialBody.issues.length).toBeGreaterThan(0);
    expect(partialBody.preview.payments[0]?.amountKopecks).toBe(5_000);

    const disabled = await saveSettings(logged, { expectedVersion: 1, enabled: false });
    expect(disabled.statusCode).toBe(200);

    const response = await preview(logged, { ...PREVIEW_BODY, orderId: partialOrder.orderId });
    expect(response.statusCode).toBe(409);
    expect((response.json() as ErrorBody).error.code).toBe('FISCAL_NOT_CONFIGURED');
    expect(await ctx.db.select().from(fiscalReceipts)).toHaveLength(receiptsBefore.length);
  });

  it('ошибки: чужой заказ 404, невалидное тело 400, явные allocations проверяются', async () => {
    const { logged, clientId } = await setupOwner();
    const order = await createPaidOrder(logged, clientId);
    expect((await saveSettings(logged)).statusCode).toBe(200);

    const notFound = await preview(logged, {
      ...PREVIEW_BODY,
      orderId: '00000000-0000-4000-8000-000000000000',
    });
    expect(notFound.statusCode).toBe(404);

    for (const payload of [
      { ...PREVIEW_BODY, orderId: order.orderId, purpose: 'refund' },
      { ...PREVIEW_BODY, orderId: order.orderId, paymentMethod: 'card' },
      { ...PREVIEW_BODY, orderId: order.orderId, vat: '18' },
      {
        ...PREVIEW_BODY,
        orderId: order.orderId,
        allocations: [{ orderLineId: order.orderItemId, amountKopecks: -5 }],
      },
    ]) {
      const bad = await preview(logged, payload);
      expect(bad.statusCode).toBe(400);
    }

    const wrongAllocations = await preview(logged, {
      ...PREVIEW_BODY,
      orderId: order.orderId,
      paymentMethod: 'pre_payment_part',
      allocations: [{ orderLineId: order.orderItemId, amountKopecks: 1_000 }],
    });
    const wrongBody = wrongAllocations.json() as { canSend: boolean; issues: string[] };
    expect(wrongAllocations.statusCode).toBe(200);
    expect(wrongBody.canSend).toBe(false);
    expect(wrongBody.issues.length).toBeGreaterThan(0);
  });

  it('RBAC: manager (orders:payment) — 200, accountant — 403, без CSRF — 403', async () => {
    const { logged, clientId, companyId } = await setupOwner();
    const order = await createPaidOrder(logged, clientId);
    expect((await saveSettings(logged)).statusCode).toBe(200);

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

    expect((await preview(manager, { ...PREVIEW_BODY, orderId: order.orderId })).statusCode).toBe(200);
    expect((await preview(accountant, { ...PREVIEW_BODY, orderId: order.orderId })).statusCode).toBe(
      403,
    );

    const withoutCsrf = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/fiscal/preview',
      payload: { ...PREVIEW_BODY, orderId: order.orderId },
      cookies: logged.cookies,
    });
    expect(withoutCsrf.statusCode).toBe(403);
  });
});
