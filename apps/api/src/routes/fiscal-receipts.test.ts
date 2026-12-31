import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { auditLog, fiscalReceipts, payments, refunds } from '@autopartsdemo/db';
import type { HttpTransport } from '@autopartsdemo/integrations';
import { and, eq, sql } from 'drizzle-orm';

import { SECRETS_KEY_ENV } from '../lib/secrets.js';
import {
  JOB_KIND_FISCAL_OUTBOX,
  createDefaultJobHandlers,
} from '../services/job-handlers.js';
import { claimJob, enqueueJob } from '../services/jobs.js';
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

type HttpRequest = Parameters<HttpTransport['request']>[0];
type HttpOutcome = Awaited<ReturnType<HttpTransport['request']>>;

const KOMTET_SECRET = { shopId: 'shop-qa', secretKey: 'TEST_KOMTET_SECRET_KEY', queueId: 'queue-qa' };
const VALID_KEY = Buffer.alloc(32, 19).toString('base64');

function jsonOk(value: unknown): HttpOutcome {
  return { status: 'ok', httpStatus: 200, body: JSON.stringify(value) };
}

function transportError(code: 'timeout' | 'auth', httpStatus?: number): HttpOutcome {
  return {
    status: 'error',
    error: {
      code,
      message: code === 'timeout' ? 'Истекло время ожидания ответа.' : 'Сервис отклонил авторизацию (HTTP 401).',
      retryable: code === 'timeout',
      ...(httpStatus === undefined ? {} : { httpStatus }),
    },
  };
}

let handler: (request: HttpRequest) => HttpOutcome | Promise<HttpOutcome> = () =>
  transportError('timeout');
let calls: HttpRequest[] = [];

const transport: HttpTransport = {
  request: async (request) => {
    calls.push(request);
    return handler(request);
  },
};

const ctx = useTestApp({ fiscalTransport: transport });

let previousKey: string | undefined;

beforeEach(() => {
  previousKey = process.env[SECRETS_KEY_ENV];
  process.env[SECRETS_KEY_ENV] = VALID_KEY;
  calls = [];
  handler = () => transportError('timeout');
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
): Promise<{ orderId: string; orderItemId: string; total: number; paymentId: string }> {
  await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/cart/items',
    payload: {
      qty: 1,
      snapshot: {
        supplierId: 'rossko',
        brand: 'BOSCH',
        article: 'FISC-2',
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

  const payment = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/orders/${orderBody.id}/payments`,
    payload: {
      method: 'cash',
      amountKopecks: orderBody.totalRetailKopecks,
      requestId: crypto.randomUUID(),
    },
    cookies: sec(logged).cookies,
    headers: sec(logged).headers,
  });
  const paymentId = (payment.json() as { payment: { id: string } }).payment.id;

  return {
    orderId: orderBody.id,
    orderItemId: orderBody.items[0]?.id ?? '',
    total: orderBody.totalRetailKopecks,
    paymentId,
  };
}

function saveSettings(logged: LoggedIn) {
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
    },
    cookies: sec(logged).cookies,
    headers: sec(logged).headers,
  });
}

const PREVIEW_BODY = {
  purpose: 'payment',
  paymentMethod: 'full_payment',
  print: true,
  recipient: { email: 'client@example.test', phone: '+70000000018' },
  vat: '20',
} as const;

async function getPreviewHash(logged: LoggedIn, orderId: string): Promise<string> {
  const response = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/fiscal/preview',
    payload: { ...PREVIEW_BODY, orderId },
    cookies: sec(logged).cookies,
    headers: sec(logged).headers,
  });

  if (response.statusCode !== 200) throw new Error(`preview: ${response.statusCode} ${response.body}`);

  return (response.json() as { previewHash: string }).previewHash;
}

function createReceiptRequest(logged: LoggedIn, payload: Record<string, unknown>) {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'POST',
    url: '/api/v1/fiscal/receipts',
    payload,
    cookies: security.cookies,
    headers: security.headers,
  });
}

function receiptAction(logged: LoggedIn, receiptId: string, action: 'send' | 'sync') {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'POST',
    url: `/api/v1/fiscal/receipts/${receiptId}/${action}`,
    cookies: security.cookies,
    headers: security.headers,
  });
}

interface CreatedReceipt {
  id: string;
  requestId: string;
  amountKopecks: number;
}

async function createReceipt(
  logged: LoggedIn,
  order: { orderId: string; paymentId: string },
): Promise<CreatedReceipt> {
  const previewHash = await getPreviewHash(logged, order.orderId);
  const requestId = crypto.randomUUID();
  const response = await createReceiptRequest(logged, {
    ...PREVIEW_BODY,
    orderId: order.orderId,
    requestId,
    previewHash,
    paymentId: order.paymentId,
  });
  const body = response.json() as {
    receipt: { id: string; amountKopecks: number };
  };

  if (response.statusCode !== 201) throw new Error(`create: ${response.statusCode} ${response.body}`);

  return { id: body.receipt.id, requestId, amountKopecks: body.receipt.amountKopecks };
}

async function fiscalizeSaleReceipt(
  logged: LoggedIn,
  receipt: CreatedReceipt,
  fiscalDocNo = 'FD-SALE-1',
): Promise<void> {
  handler = queuedTaskHandler(receipt.requestId);
  expect((await receiptAction(logged, receipt.id, 'send')).statusCode).toBe(200);
  handler = (request) => {
    if (request.method === 'POST') {
      return jsonOk({ id: 'task-sale-1', external_id: receipt.requestId, state: 'queued' });
    }

    return jsonOk({
      id: 'task-sale-1',
      external_id: receipt.requestId,
      state: 'done',
      fiscal_data: { n: fiscalDocNo, s: '125.00', fn: 'FN-1', fp: 'FP-1' },
    });
  };
  const synced = await receiptAction(logged, receipt.id, 'sync');
  expect(synced.statusCode).toBe(200);
  expect((synced.json() as { receipt: { status: string } }).receipt.status).toBe('succeeded');
}

function refundPaymentRequest(
  logged: LoggedIn,
  paymentId: string,
  amountKopecks: number,
  requestId = crypto.randomUUID(),
) {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'POST',
    url: `/api/v1/payments/${paymentId}/refunds`,
    payload: { amountKopecks, requestId, reason: 'Возврат для фискального теста' },
    cookies: security.cookies,
    headers: security.headers,
  });
}

function queuedTaskHandler(requestId: string) {
  return (request: HttpRequest): HttpOutcome => {
    if (request.method === 'POST') {
      return jsonOk({ id: 'task-1', external_id: requestId, state: 'queued' });
    }

    return jsonOk({ id: 'task-1', external_id: requestId, state: 'processing' });
  };
}

describe('POST /fiscal/receipts: создание, сверка previewHash, идемпотентность', () => {
  it('без настроек → 409; с настройками → 201 pending; повтор requestId — тот же; чужой hash → 409 PREVIEW_CHANGED', async () => {
    const { logged, clientId } = await setupOwner();
    const order = await createPaidOrder(logged, clientId);

    const unconfigured = await createReceiptRequest(logged, {
      ...PREVIEW_BODY,
      orderId: order.orderId,
      requestId: crypto.randomUUID(),
      previewHash: 'a'.repeat(64),
    });
    expect(unconfigured.statusCode).toBe(409);
    expect((unconfigured.json() as ErrorBody).error.code).toBe('FISCAL_NOT_CONFIGURED');

    expect((await saveSettings(logged)).statusCode).toBe(200);
    const receipt = await createReceipt(logged, order);
    expect(receipt.amountKopecks).toBe(order.total);

    const repeat = await createReceiptRequest(logged, {
      ...PREVIEW_BODY,
      orderId: order.orderId,
      requestId: receipt.requestId,
      previewHash: receipt.requestId === '' ? '' : (await getPreviewHash(logged, order.orderId)),
      paymentId: order.paymentId,
    });
    expect(repeat.statusCode).toBe(201);
    expect((repeat.json() as { receipt: { id: string } }).receipt.id).toBe(receipt.id);

    const mismatch = await createReceiptRequest(logged, {
      ...PREVIEW_BODY,
      orderId: order.orderId,
      requestId: crypto.randomUUID(),
      previewHash: '0'.repeat(64),
    });
    expect(mismatch.statusCode).toBe(409);
    expect((mismatch.json() as ErrorBody).error.code).toBe('PREVIEW_CHANGED');

    const rows = (await ctx.db.select().from(fiscalReceipts)).filter(
      (row) => row.requestId !== null,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toBe(receipt.id);
    expect(rows[0]?.status).toBe('pending');
    expect(rows[0]?.amountKopecks).toBe(order.total);
    expect((rows[0]?.preview as Record<string, unknown> | null)?.['orderId']).toBe(order.orderId);
  });

  it('404 чужой/несуществующий заказ, 400 невалидное тело', async () => {
    const { logged, clientId } = await setupOwner();
    const order = await createPaidOrder(logged, clientId);
    expect((await saveSettings(logged)).statusCode).toBe(200);
    const previewHash = await getPreviewHash(logged, order.orderId);

    const notFound = await createReceiptRequest(logged, {
      ...PREVIEW_BODY,
      orderId: '00000000-0000-4000-8000-000000000000',
      requestId: crypto.randomUUID(),
      previewHash,
    });
    expect(notFound.statusCode).toBe(404);

    const bad = await createReceiptRequest(logged, {
      ...PREVIEW_BODY,
      orderId: order.orderId,
      requestId: 'not-a-uuid',
      previewHash,
    });
    expect(bad.statusCode).toBe(400);
  });
});

describe('send: dispatched_at, queued/unknown/failed без автоповтора', () => {
  it('send: dispatched_at выставлен до POST, статус queued + task_id; повторный send → 409', async () => {
    const { logged, clientId } = await setupOwner();
    const order = await createPaidOrder(logged, clientId);
    expect((await saveSettings(logged)).statusCode).toBe(200);
    const receipt = await createReceipt(logged, order);

    let dispatchedAtDuringPost: Date | null = null;
    let sentBody: Record<string, unknown> | null = null;

    handler = async (request) => {
      if (request.method !== 'POST') return jsonOk({ id: 'task-1', state: 'processing' });
      const rows = await ctx.db.select().from(fiscalReceipts);
      dispatchedAtDuringPost = rows.find((row) => row.id === receipt.id)?.dispatchedAt ?? null;
      sentBody = JSON.parse(request.body ?? '{}') as Record<string, unknown>;

      return jsonOk({ id: 'task-1', external_id: receipt.requestId, state: 'queued' });
    };

    const sent = await receiptAction(logged, receipt.id, 'send');
    const sentBodyJson = sent.json() as {
      receipt: { status: string; taskId: string; providerState: string; dispatchedAt: string };
    };
    expect(sent.statusCode).toBe(200);
    expect(sentBodyJson.receipt.status).toBe('queued');
    expect(sentBodyJson.receipt.taskId).toBe('task-1');
    expect(sentBodyJson.receipt.dispatchedAt).not.toBeNull();
    expect(dispatchedAtDuringPost).not.toBeNull();

    const body = sentBody as Record<string, unknown> | null;
    expect(body).not.toBeNull();
    expect(body?.['external_id']).toBe(receipt.requestId);
    expect(body?.['intent']).toBe('sell');
    expect((body?.['positions'] as Array<Record<string, unknown>>)[0]).toMatchObject({
      quantity: 1,
      vat: '20',
      price: 125,
      total: 125,
    });
    expect((body?.['positions'] as Array<Record<string, unknown>>)[0]?.['name']).toContain(
      'Фильтр масляный',
    );
    expect((body?.['payments'] as Array<Record<string, unknown>>)[0]).toMatchObject({
      type: 'cash',
      sum: 125,
    });
    expect(body?.['company']).toMatchObject({
      payment_address: 'г. Примероград, ул. Демонстрационная, 1',
      inn: '5501012345',
      sno: 5,
    });

    const again = await receiptAction(logged, receipt.id, 'send');
    expect(again.statusCode).toBe(409);
  });

  it('timeout → unknown (не failed) и повтор запрещён', async () => {
    const { logged, clientId } = await setupOwner();
    const order = await createPaidOrder(logged, clientId);
    expect((await saveSettings(logged)).statusCode).toBe(200);
    const receipt = await createReceipt(logged, order);

    handler = () => transportError('timeout');

    const sent = await receiptAction(logged, receipt.id, 'send');
    const body = sent.json() as { receipt: { status: string; dispatchedAt: string | null } };
    expect(sent.statusCode).toBe(200);
    expect(body.receipt.status).toBe('unknown');

    const retry = await receiptAction(logged, receipt.id, 'send');
    expect(retry.statusCode).toBe(409);
    expect((retry.json() as ErrorBody).error.code).toBe('RECEIPT_UNKNOWN_NO_RETRY');
  });

  it('известная ошибка (401) → failed', async () => {
    const { logged, clientId } = await setupOwner();
    const order = await createPaidOrder(logged, clientId);
    expect((await saveSettings(logged)).statusCode).toBe(200);
    const receipt = await createReceipt(logged, order);

    handler = () => transportError('auth', 401);

    const sent = await receiptAction(logged, receipt.id, 'send');
    const body = sent.json() as { receipt: { status: string; errorMessage: string | null } };
    expect(sent.statusCode).toBe(200);
    expect(body.receipt.status).toBe('failed');
    expect(body.receipt.errorMessage).toContain('авторизацию');

    const retry = await receiptAction(logged, receipt.id, 'send');
    expect(retry.statusCode).toBe(409);
  });
});

describe('sync: done+fiscal_data+sum, error, pending', () => {
  it('sync done с fiscal_data и суммой → succeeded; вне БД чеков не плодит', async () => {
    const { logged, clientId } = await setupOwner();
    const order = await createPaidOrder(logged, clientId);
    expect((await saveSettings(logged)).statusCode).toBe(200);
    const receipt = await createReceipt(logged, order);
    handler = queuedTaskHandler(receipt.requestId);
    expect((await receiptAction(logged, receipt.id, 'send')).statusCode).toBe(200);

    const paymentsBefore = await ctx.db.select().from(payments);
    handler = (request) => {
      if (request.method === 'POST') return jsonOk({ id: 'task-1', external_id: receipt.requestId, state: 'queued' });

      return jsonOk({
        id: 'task-1',
        external_id: receipt.requestId,
        state: 'done',
        fiscal_data: { n: 'FD-1', s: '125.00', fn: 'FN-1', fp: 'FP-1' },
      });
    };

    const synced = await receiptAction(logged, receipt.id, 'sync');
    const body = synced.json() as {
      receipt: {
        status: string;
        fiscalDocNo: string;
        fiscalData: Record<string, unknown>;
        lastSyncedAt: string;
      };
    };
    expect(synced.statusCode).toBe(200);
    expect(body.receipt.status).toBe('succeeded');
    expect(body.receipt.fiscalDocNo).toBe('FD-1');
    expect(body.receipt.fiscalData['s']).toBe('125.00');
    expect(body.receipt.lastSyncedAt).not.toBeNull();

    const paymentsAfter = await ctx.db.select().from(payments);
    expect(paymentsAfter).toHaveLength(paymentsBefore.length);
  });

  it('sync: расхождение суммы → failed/502, не succeeded; pending → остаётся queued', async () => {
    const { logged, clientId } = await setupOwner();
    const order = await createPaidOrder(logged, clientId);
    expect((await saveSettings(logged)).statusCode).toBe(200);
    const receipt = await createReceipt(logged, order);
    handler = queuedTaskHandler(receipt.requestId);
    expect((await receiptAction(logged, receipt.id, 'send')).statusCode).toBe(200);

    handler = () =>
      jsonOk({ id: 'task-1', state: 'done', fiscal_data: { n: 'FD-2', s: '100.00' } });
    const mismatch = await receiptAction(logged, receipt.id, 'sync');
    expect(mismatch.statusCode).toBe(502);
    expect((mismatch.json() as ErrorBody).error.code).toBe('FISCAL_AMOUNT_MISMATCH');

    const rows = await ctx.db.select().from(fiscalReceipts);
    expect(rows.find((row) => row.id === receipt.id)?.status).toBe('failed');

    // pending-состояние: статус остаётся queued, фиксируется provider_state.
    const second = await createReceipt(logged, order);
    handler = queuedTaskHandler(second.requestId);
    expect((await receiptAction(logged, second.id, 'send')).statusCode).toBe(200);
    const pending = await receiptAction(logged, second.id, 'sync');
    const secondBody = pending.json() as { receipt: { status: string; providerState: string } };
    expect(pending.statusCode).toBe(200);
    expect(secondBody.receipt.status).toBe('queued');
    expect(secondBody.receipt.providerState).toBe('processing');
  });
});

describe('список, RBAC/CSRF и outbox', () => {
  it('GET /fiscal/receipts: фильтры orderId/status, пагинация, 404 чужой id; RBAC/CSRF', async () => {
    const { logged, clientId, companyId } = await setupOwner();
    const order = await createPaidOrder(logged, clientId);
    expect((await saveSettings(logged)).statusCode).toBe(200);
    const receipt = await createReceipt(logged, order);
    handler = queuedTaskHandler(receipt.requestId);
    expect((await receiptAction(logged, receipt.id, 'send')).statusCode).toBe(200);

    const list = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/fiscal/receipts?orderId=${order.orderId}&status=queued&limit=1&offset=0`,
      cookies: logged.cookies,
    });
    const listBody = list.json() as { items: Array<{ id: string }>; total: number };
    expect(list.statusCode).toBe(200);
    expect(listBody.total).toBe(1);
    expect(listBody.items[0]?.id).toBe(receipt.id);

    const single = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/fiscal/receipts/${receipt.id}`,
      cookies: logged.cookies,
    });
    expect(single.statusCode).toBe(200);

    const missing = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/fiscal/receipts/00000000-0000-4000-8000-000000000000',
      cookies: logged.cookies,
    });
    expect(missing.statusCode).toBe(404);

    await createStaffUser(ctx.db, companyId, {
      email: 'accountant@example.test',
      role: 'accountant',
      password: 'AccountantPassword!123',
    });
    const accountant = await login(ctx.app, 'accountant@example.test', 'AccountantPassword!123');
    const accountantList = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/fiscal/receipts',
      cookies: accountant.cookies,
    });
    expect(accountantList.statusCode).toBe(200);

    const accountantCreate = await createReceiptRequest(accountant, {
      ...PREVIEW_BODY,
      orderId: order.orderId,
      requestId: crypto.randomUUID(),
      previewHash: '0'.repeat(64),
    });
    expect(accountantCreate.statusCode).toBe(403);

    const withoutCsrf = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/fiscal/preview',
      payload: { ...PREVIEW_BODY, orderId: order.orderId },
      cookies: logged.cookies,
    });
    expect(withoutCsrf.statusCode).toBe(403);
  });

  it('outbox: pending старше N отправляется, unknown не трогает; аудит job.fiscal_outbox_processed', async () => {
    const { logged, clientId, companyId } = await setupOwner();
    const order = await createPaidOrder(logged, clientId);
    expect((await saveSettings(logged)).statusCode).toBe(200);

    const pendingReceipt = await createReceipt(logged, order);
    const unknownReceipt = await createReceipt(logged, order);
    handler = () => transportError('timeout');
    expect((await receiptAction(logged, unknownReceipt.id, 'send')).statusCode).toBe(200);

    // Состариваем оба чека, чтобы outbox их видел.
    await ctx.db.execute(
      sql`update fiscal_receipts set created_at = now() - interval '10 minutes'`,
    );

    handler = queuedTaskHandler(pendingReceipt.requestId);

    await enqueueJob(ctx.db, {
      kind: JOB_KIND_FISCAL_OUTBOX,
      companyId,
      payload: {},
      idempotencyKey: `fiscal.outbox:${crypto.randomUUID()}`,
    });
    const job = await claimJob(ctx.db, { workerId: 'outbox-test' });

    if (job === undefined) throw new Error('job not claimed');

    const handlers = createDefaultJobHandlers({
      fiscalTransport: transport,
      fiscalOutboxMinAgeSeconds: 0,
    });
    const outboxHandler = handlers.get(JOB_KIND_FISCAL_OUTBOX);

    if (outboxHandler === undefined) throw new Error('handler not registered');

    await outboxHandler({
      db: ctx.db,
      job,
      logger: () => {},
      workerId: 'outbox-test',
      now: new Date(),
    } as Parameters<typeof outboxHandler>[0]);

    const rows = await ctx.db.select().from(fiscalReceipts);
    const pendingRow = rows.find((row) => row.id === pendingReceipt.id);
    const unknownRow = rows.find((row) => row.id === unknownReceipt.id);
    expect(pendingRow?.status).toBe('queued');
    expect(unknownRow?.status).toBe('unknown');

    const audit = await ctx.db.select().from(auditLog);
    expect(audit.some((row) => row.action === 'job.fiscal_outbox_processed')).toBe(true);
  });
});


describe('P0-2: чек возврата sellReturn из фискализированной sale', () => {
  it('manual refund: pending preview sellReturn с sourceReceiptId, outbox отправляет intent sellReturn', async () => {
    const { logged, clientId } = await setupOwner();
    const order = await createPaidOrder(logged, clientId);
    expect((await saveSettings(logged)).statusCode).toBe(200);

    const sale = await createReceipt(logged, order);
    await fiscalizeSaleReceipt(logged, sale);

    const refundResponse = await refundPaymentRequest(logged, order.paymentId, 5_000);
    expect(refundResponse.statusCode).toBe(201);
    const refund = (refundResponse.json() as { refund: { id: string } }).refund;

    const rows = await ctx.db
      .select()
      .from(fiscalReceipts)
      .where(and(eq(fiscalReceipts.kind, 'refund'), eq(fiscalReceipts.refundId, refund.id)));
    expect(rows).toHaveLength(1);
    const receipt = rows[0]!;
    expect(receipt.status).toBe('pending');
    expect(receipt.amountKopecks).toBe(5_000);
    const preview = receipt.preview as Record<string, unknown>;
    expect(preview['intent']).toBe('sellReturn');
    expect(preview['sourceReceiptId']).toBe(sale.id);
    expect(preview['paymentMethod']).toBe('full_payment');
    expect(receipt.previewHash).toMatch(/^[0-9a-f]{64}$/u);

    // Локальный API-предпросмотр возврата видит тот же source и intent.
    const refundPreview = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/fiscal/preview',
      payload: { orderId: order.orderId, kind: 'refund', refundId: refund.id, print: true },
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(refundPreview.statusCode).toBe(200);
    const refundPreviewBody = refundPreview.json() as {
      preview: { intent: string; sourceReceiptId: string | null; totalKopecks: number };
      previewHash: string;
    };
    expect(refundPreviewBody.preview).toMatchObject({
      intent: 'sellReturn',
      sourceReceiptId: sale.id,
      totalKopecks: 5_000,
    });

    // createReceipt(kind=refund) идемпотентен по refundId и не плодит второй чек.
    const createRefund = await createReceiptRequest(logged, {
      orderId: order.orderId,
      requestId: crypto.randomUUID(),
      previewHash: refundPreviewBody.previewHash,
      kind: 'refund',
      refundId: refund.id,
      print: true,
    });
    expect(createRefund.statusCode).toBe(201);
    expect((createRefund.json() as { receipt: { id: string; kind: string } }).receipt).toMatchObject({
      id: receipt.id,
      kind: 'refund',
    });

    // Outbox отправляет именно refund-чек с intent sellReturn.
    await ctx.db.execute(
      sql`update fiscal_receipts set created_at = now() - interval '10 minutes' where id = ${receipt.id}`,
    );
    let refundBody: Record<string, unknown> | null = null;
    handler = (request) => {
      if (request.method !== 'POST') return jsonOk({ id: 'task-refund-1', state: 'done' });
      refundBody = JSON.parse(request.body ?? '{}') as Record<string, unknown>;

      return jsonOk({ id: 'task-refund-1', external_id: receipt.requestId, state: 'queued' });
    };

    await enqueueJob(ctx.db, {
      kind: JOB_KIND_FISCAL_OUTBOX,
      companyId: (await getCompany(ctx.db)).id,
      payload: {},
      idempotencyKey: `fiscal.outbox:${crypto.randomUUID()}`,
    });
    const job = await claimJob(ctx.db, { workerId: 'refund-outbox-test' });
    if (job === undefined) throw new Error('job not claimed');
    const handlers = createDefaultJobHandlers({
      fiscalTransport: transport,
      fiscalOutboxMinAgeSeconds: 0,
    });
    const outboxHandler = handlers.get(JOB_KIND_FISCAL_OUTBOX);
    if (outboxHandler === undefined) throw new Error('handler not registered');
    await outboxHandler({
      db: ctx.db,
      job,
      logger: () => {},
      workerId: 'refund-outbox-test',
      now: new Date(),
    } as Parameters<typeof outboxHandler>[0]);

    expect(refundBody).not.toBeNull();
    expect(refundBody?.['intent']).toBe('sellReturn');
    expect(refundBody?.['payments']).toEqual([{ type: 'cash', sum: 50 }]);
    const afterOutbox = await ctx.db
      .select()
      .from(fiscalReceipts)
      .where(eq(fiscalReceipts.id, receipt.id));
    expect(afterOutbox[0]?.status).toBe('queued');
  });

  it('refund без фискализированной sale → blocked_external с причиной, не pending без preview', async () => {
    const { logged, clientId } = await setupOwner();
    const order = await createPaidOrder(logged, clientId);
    expect((await saveSettings(logged)).statusCode).toBe(200);

    // Sale-чек создан, но не отправлен/не фискализирован.
    await createReceipt(logged, order);
    const refundResponse = await refundPaymentRequest(logged, order.paymentId, 5_000);
    expect(refundResponse.statusCode).toBe(201);
    const refund = (refundResponse.json() as { refund: { id: string } }).refund;

    const rows = await ctx.db
      .select()
      .from(fiscalReceipts)
      .where(and(eq(fiscalReceipts.kind, 'refund'), eq(fiscalReceipts.refundId, refund.id)));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe('blocked_external');
    expect(rows[0]?.errorCode).toBe('FISCAL_SOURCE_NOT_FISCALIZED');
    expect(rows[0]?.preview).toBeNull();

    // Возврат денег при этом успешен; fiscal receipt не отправляется.
    expect(await ctx.db.select().from(refunds)).toHaveLength(1);
    const pendingRefundRows = rows.filter((row) => row.status === 'pending');
    expect(pendingRefundRows).toHaveLength(0);
  });

  it('preview возврата без source/refundId → 400/409, без выдуманного чека', async () => {
    const { logged, clientId } = await setupOwner();
    const order = await createPaidOrder(logged, clientId);
    expect((await saveSettings(logged)).statusCode).toBe(200);

    const noRefund = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/fiscal/preview',
      payload: { orderId: order.orderId, kind: 'refund', print: true },
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(noRefund.statusCode).toBe(400);

    const missingRefund = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/fiscal/preview',
      payload: {
        orderId: order.orderId,
        kind: 'refund',
        refundId: '00000000-0000-4000-8000-000000000000',
        print: true,
      },
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(missingRefund.statusCode).toBe(404);
  });
});
