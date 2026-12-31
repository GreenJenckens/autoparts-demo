import { randomUUID } from 'node:crypto';

import type { LightMyRequestResponse } from 'fastify';
import { describe, expect, it } from 'vitest';

import type { DocumentRenderer } from '../services/documents/render.js';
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

const fakeRenderer: DocumentRenderer = {
  async render(format, document) {
    const payload = JSON.stringify(document.snapshot);
    return Buffer.from(`FAKE-${format}-${document.templateCode}-${payload.length}`);
  },
};

const ctx = useTestApp({ documentsRenderer: fakeRenderer });

function sec(logged: LoggedIn) {
  return requestSecurity(logged.cookies);
}

async function setupOwner(): Promise<{ logged: LoggedIn; clientId: string }> {
  await setupCompany(ctx.app);
  const logged = await login(ctx.app);

  const client = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/clients',
    payload: { name: 'Документный Клиент', phone: '+7 000 000-00-03' },
    cookies: sec(logged).cookies,
    headers: sec(logged).headers,
  });

  if (client.statusCode !== 201) throw new Error(`client: ${client.statusCode} ${client.body}`);

  return { logged, clientId: (client.json() as { client: { id: string } }).client.id };
}

async function createOrder(logged: LoggedIn, clientId: string): Promise<string> {
  const cart = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/cart/items',
    payload: {
      qty: 1,
      snapshot: {
        supplierId: 'rossko',
        brand: 'BOSCH',
        article: 'DOC-1',
        name: 'Деталь для документа',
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
    payload: { clientId, requestId: randomUUID() },
    cookies: sec(logged).cookies,
    headers: sec(logged).headers,
  });

  if (order.statusCode !== 201) throw new Error(`order: ${order.statusCode} ${order.body}`);

  return (order.json() as { id: string }).id;
}

async function makeReady(
  logged: LoggedIn,
  orderId: string,
): Promise<{ receiptId: string; issueId: string; refundId: string }> {
  const confirmed = await ctx.app.inject({
    method: 'PATCH',
    url: `/api/v1/orders/${orderId}/status`,
    payload: { to: 'confirmed', expectedVersion: 1 },
    cookies: sec(logged).cookies,
    headers: sec(logged).headers,
  });
  if (confirmed.statusCode !== 200) throw new Error(`confirm: ${confirmed.statusCode} ${confirmed.body}`);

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
  const receipt = (queue.json() as { items: Array<{ id: string; orderId: string }> }).items.find(
    (item) => item.orderId === orderId,
  );
  if (receipt === undefined) throw new Error('receipt not found');

  const detail = await ctx.app.inject({
    method: 'GET',
    url: `/api/v1/warehouse/receipts/${receipt.id}`,
    cookies: logged.cookies,
  });
  const item = (detail.json() as { items: Array<{ id: string; qtyExpected: number }> }).items[0];
  if (item === undefined) throw new Error('receipt item not found');

  const received = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/warehouse/receipts/${receipt.id}/receive`,
    payload: { items: [{ receiptItemId: item.id, qty: item.qtyExpected }], expectedVersion: 1 },
    cookies: sec(logged).cookies,
    headers: sec(logged).headers,
  });
  if (received.statusCode !== 200) throw new Error(`receive: ${received.statusCode} ${received.body}`);

  const pay = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/orders/${orderId}/payments`,
    payload: { method: 'cash', amountKopecks: 12_500, requestId: randomUUID() },
    cookies: sec(logged).cookies,
    headers: sec(logged).headers,
  });
  if (pay.statusCode !== 201) throw new Error(`pay: ${pay.statusCode} ${pay.body}`);

  const issue = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/orders/${orderId}/issue`,
    payload: {},
    cookies: sec(logged).cookies,
    headers: sec(logged).headers,
  });
  if (issue.statusCode !== 200) throw new Error(`issue: ${issue.statusCode} ${issue.body}`);

  const issuesList = await ctx.app.inject({
    method: 'GET',
    url: `/api/v1/orders/${orderId}/issues`,
    cookies: logged.cookies,
  });
  const issueId = (issuesList.json() as { items: Array<{ id: string }> }).items[0]?.id;
  if (issueId === undefined) throw new Error(`issue id not found: ${issuesList.body}`);

  const refund = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/payments/${(pay.json() as { payment: { id: string } }).payment.id}/refunds`,
    payload: { amountKopecks: 2_500, requestId: randomUUID(), reason: 'Тестовый возврат' },
    cookies: sec(logged).cookies,
    headers: sec(logged).headers,
  });
  if (refund.statusCode !== 201) throw new Error(`refund: ${refund.statusCode} ${refund.body}`);
  const refundId = (refund.json() as { refund: { id: string } }).refund.id;

  return { receiptId: receipt.id, issueId, refundId };
}

interface DocumentDto {
  id: string;
  number: number;
  templateCode: string;
  format: string;
  status: string;
  fileSha256: string | null;
  fileSize: number | null;
}

function createDoc(
  logged: LoggedIn,
  payload: Record<string, unknown>,
  csrf = true,
): Promise<LightMyRequestResponse> {
  const security = csrf ? sec(logged) : { cookies: logged.cookies, headers: {} };
  return ctx.app.inject({
    method: 'POST',
    url: '/api/v1/documents',
    payload,
    cookies: security.cookies,
    headers: security.headers,
  });
}

describe('документы и каталог форм', () => {
  it('каталог: 56 форм, реализованные и честные статусы', async () => {
    const { logged } = await setupOwner();
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/documents/templates',
      cookies: logged.cookies,
    });
    const items = (response.json() as {
      items: Array<{ code: string; status: string; formats: string[] }>;
    }).items;

    expect(response.statusCode).toBe(200);
    expect(items).toHaveLength(56);
    expect(items.filter((item) => item.status === 'implemented').map((item) => item.code).sort()).toEqual(
      ['02', '05', '06', '07', '15', '21', '55'],
    );
    expect(items.find((item) => item.code === '25')?.status).toBe('requires_legal_review');
  });

  it('выпуск 02 в pdf/docx/xlsx, снимок без закупки, reprint совпадает, файл скачивается', async () => {
    const { logged, clientId } = await setupOwner();
    const orderId = await createOrder(logged, clientId);

    for (const format of ['pdf', 'docx', 'xlsx'] as const) {
      const response = await createDoc(logged, {
        templateCode: '02',
        entityType: 'order',
        entityId: orderId,
        format,
      });
      const body = response.json() as DocumentDto;
      expect(response.statusCode).toBe(201);
      expect(body.status).toBe('ready');
      expect(body.fileSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(body.fileSize).toBeGreaterThan(0);
    }

    const list = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/documents?entityType=order&entityId=${orderId}`,
      cookies: logged.cookies,
    });
    const items = (list.json() as { items: DocumentDto[] }).items;
    expect(items).toHaveLength(3);
    const pdf = items.find((item) => item.format === 'pdf');
    if (pdf === undefined) throw new Error('pdf not found');

    const file = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/documents/${pdf.id}/file`,
      cookies: logged.cookies,
    });
    expect(file.statusCode).toBe(200);
    expect(file.headers['content-type']).toContain('application/pdf');
    expect(file.rawPayload.length).toBeGreaterThan(0);

    const reprint = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/documents/${pdf.id}/reprint`,
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(reprint.statusCode).toBe(200);
    expect((reprint.json() as DocumentDto).fileSha256).toBe(pdf.fileSha256);

    const withoutSession = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/documents/${pdf.id}/file`,
    });
    expect(withoutSession.statusCode).toBe(401);

    const foreign = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/documents/${randomUUID()}/file`,
      cookies: logged.cookies,
    });
    expect(foreign.statusCode).toBe(404);
  });

  it('нереализованная форма и неподдерживаемый формат', async () => {
    const { logged, clientId } = await setupOwner();
    const orderId = await createOrder(logged, clientId);

    const notImplemented = await createDoc(logged, {
      templateCode: '25',
      entityType: 'order',
      entityId: orderId,
      format: 'pdf',
    });
    expect(notImplemented.statusCode).toBe(400);
    expect((notImplemented.json() as ErrorBody).error.code).toBe('TEMPLATE_NOT_IMPLEMENTED');

    const wrongFormat = await createDoc(logged, {
      templateCode: '07',
      entityType: 'issue',
      entityId: orderId,
      format: 'xlsx',
    });
    expect(wrongFormat.statusCode).toBe(400);
    expect((wrongFormat.json() as ErrorBody).error.code).toBe('FORMAT_NOT_SUPPORTED');

    const withoutCsrf = await createDoc(
      logged,
      { templateCode: '02', entityType: 'order', entityId: orderId, format: 'pdf' },
      false,
    );
    expect(withoutCsrf.statusCode).toBe(403);
  });

  it('21 после приёмки, 06/07 после выдачи, 15 после возврата, 55 по периоду', async () => {
    const { logged, clientId } = await setupOwner();
    const orderId = await createOrder(logged, clientId);
    const ids = await makeReady(logged, orderId);

    const receiptDoc = await createDoc(logged, {
      templateCode: '21',
      entityType: 'receipt',
      entityId: ids.receiptId,
      format: 'pdf',
    });
    expect(receiptDoc.statusCode).toBe(201);

    for (const code of ['06', '07']) {
      const issueDoc = await createDoc(logged, {
        templateCode: code,
        entityType: 'issue',
        entityId: ids.issueId,
        format: 'pdf',
      });
      expect(issueDoc.statusCode, issueDoc.body).toBe(201);
    }

    const refundDoc = await createDoc(logged, {
      templateCode: '15',
      entityType: 'refund',
      entityId: ids.refundId,
      format: 'pdf',
    });
    expect(refundDoc.statusCode).toBe(201);

    const report = await createDoc(logged, {
      templateCode: '55',
      entityType: 'report_sales',
      format: 'pdf',
      params: { from: '2026-01-01', to: '2027-01-01' },
    });
    expect(report.statusCode, report.body).toBe(201);
  });

  it('форма 21 с закупкой не скачивается бухгалтеру без catalog:price_purchase', async () => {
    const { logged, clientId } = await setupOwner();
    const orderId = await createOrder(logged, clientId);
    const ids = await makeReady(logged, orderId);

    const issued = await createDoc(logged, {
      templateCode: '21',
      entityType: 'receipt',
      entityId: ids.receiptId,
      format: 'pdf',
    });
    expect(issued.statusCode).toBe(201);
    const documentId = (issued.json() as { id: string }).id;

    const ownerFile = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/documents/${documentId}/file`,
      cookies: logged.cookies,
    });
    expect(ownerFile.statusCode).toBe(200);

    const company = await getCompany(ctx.db);
    await createStaffUser(ctx.db, company.id, {
      email: 'accountant.docs@example.test',
      role: 'accountant',
      password: 'AccountantDocs!123',
    });
    const accountant = await login(
      ctx.app,
      'accountant.docs@example.test',
      'AccountantDocs!123',
    );

    const accountantFile = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/documents/${documentId}/file`,
      cookies: accountant.cookies,
    });
    expect(accountantFile.statusCode).toBe(403);
    expect((accountantFile.json() as ErrorBody).error.code).toBe('FORBIDDEN');
  });
});
