import { randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { siteCustomerSessions, siteCustomers } from '@autopartsdemo/db';

import { sha256Hex } from '../lib/crypto.js';
import { createTestApp, getCompany, setupCompany, TEST_ENV, useTestDatabase } from '../test/helpers.js';
import { loadSiteOffers } from '../services/site-offers.js';

vi.mock('../services/site-offers.js', async (importOriginal) => ({ ...await importOriginal<typeof import('../services/site-offers.js')>(), loadSiteOffers: vi.fn() }));

const database = useTestDatabase();
const apps: FastifyInstance[] = [];
const COMPANY_ID = '44444444-4444-4444-8444-444444444444';

function offerResult(price = 100_000) {
  return {
    availability: 'in_stock' as const,
    offers: [{ brand: 'BOSCH', article: 'A-1', name: 'Колодки', retailPriceKopecks: price, quantity: 3, deliveryDays: 1, isOriginal: true }],
    photo: null,
    yandexUrl: 'https://yandex.ru/search/?text=test',
    fetchedAt: new Date().toISOString(),
  };
}

async function bootstrap(): Promise<{ app: FastifyInstance; cookies: Record<string, string> }> {
  const setupApp = await createTestApp(database.db);
  await setupCompany(setupApp);
  const company = await getCompany(database.db);
  await setupApp.close();

  const app = await createTestApp(database.db, {
    env: { ...TEST_ENV, SITE_COMPANY_ID: company.id },
  });
  apps.push(app);

  const customerId = randomUUID();
  await database.db.insert(siteCustomers).values({
    id: customerId,
    companyId: company.id,
    email: `order-${customerId.slice(0, 8)}@example.test`,
    passwordHash: 'unused',
    firstName: 'O',
    lastName: 'C',
    phone: '+7 000 000-00-10',
    status: 'active',
    emailVerifiedAt: new Date(),
    consentAt: new Date(),
  });
  const rawToken = `session-${randomUUID()}`;
  await database.db.insert(siteCustomerSessions).values({
    customerId,
    tokenHash: sha256Hex(rawToken),
    expiresAt: new Date(Date.now() + 60 * 60 * 1_000),
  });

  return { app, cookies: { site_session: rawToken } };
}

async function csrf(app: FastifyInstance): Promise<{ cookie: string; headers: Record<string, string> }> {
  const response = await app.inject({ method: 'GET', url: '/api/site/v1/auth/csrf' });
  expect(response.statusCode).toBe(204);
  const cookie = response.cookies.find((item) => item.name === 'site_csrf')?.value;
  if (cookie === undefined) throw new Error('site_csrf не выдан');

  return { cookie, headers: { 'x-site-csrf-token': cookie } };
}

function orderBody() {
  return {
    customerName: 'Иван Петров',
    phone: '+7 000 000 0032',
    email: 'order@example.test',
    deliveryMethod: 'pickup',
    items: [{ brand: 'BOSCH', article: 'A-1', name: 'Колодки', quantity: 2 }],
  };
}

beforeEach(() => {
  vi.mocked(loadSiteOffers).mockReset();
});

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  void COMPANY_ID;
});

describe('POST /api/site/v1/orders', () => {
  it('создаёт заказ по актуальным офферам, а не по цене клиента', async () => {
    vi.mocked(loadSiteOffers).mockResolvedValue(offerResult(123_456));
    const { app, cookies } = await bootstrap();
    const token = await csrf(app);

    const response = await app.inject({
      method: 'POST',
      url: '/api/site/v1/orders',
      payload: orderBody(),
      cookies: { site_csrf: token.cookie, ...cookies },
      headers: token.headers,
    });
    expect(response.statusCode).toBe(201);
    const body = response.json() as {
      order: { id: string; number: string; totalKopecks: number; status: string; items: Array<{ priceKopecks: number; quantity: number }> };
    };
    expect(body.order.number).toMatch(/^SA-\d{8}-[A-F0-9]{6}$/u);
    expect(body.order.status).toBe('new');
    expect(body.order.totalKopecks).toBe(246_912);
    expect(body.order.items[0]).toMatchObject({ priceKopecks: 123_456, quantity: 2 });

    const list = await app.inject({ method: 'GET', url: '/api/site/v1/orders', cookies });
    expect(list.statusCode).toBe(200);
    expect((list.json() as { items: unknown[] }).items).toHaveLength(1);

    const detail = await app.inject({ method: 'GET', url: `/api/site/v1/orders/${body.order.id}`, cookies });
    expect(detail.statusCode).toBe(200);
    expect((detail.json() as { order: { number: string } }).order.number).toBe(body.order.number);
  });

  it('rejects a cart mixing legacy and confirmed line formats before looking up offers', async () => {
    const { app, cookies } = await bootstrap();
    const token = await csrf(app);
    const b = orderBody();
    const response = await app.inject({
      method: 'POST', url: '/api/site/v1/orders',
      payload: { ...b, items: [b.items[0], {...b.items[0], expectedPriceKopecks:10000, expectedDeliveryDays:2}] },
      cookies:{ site_csrf:token.cookie, ...cookies }, headers:token.headers,
    });
    expect(response.statusCode).toBe(400);
    expect(vi.mocked(loadSiteOffers)).not.toHaveBeenCalled();
  });

  it('не подменяет заказанный артикул более дешёвым аналогом', async () => {
    vi.mocked(loadSiteOffers).mockResolvedValue({
      ...offerResult(200_000),
      offers: [
        { brand: 'MANN', article: 'W-1', name: 'Аналог', retailPriceKopecks: 50_000, quantity: 5, deliveryDays: 1, isOriginal: false },
        { brand: 'BOSCH', article: 'A-1', name: 'Колодки', retailPriceKopecks: 200_000, quantity: 1, deliveryDays: 2, isOriginal: true },
      ],
    });
    const { app, cookies } = await bootstrap();
    const token = await csrf(app);

    const response = await app.inject({
      method: 'POST',
      url: '/api/site/v1/orders',
      payload: orderBody(),
      cookies: { site_csrf: token.cookie, ...cookies },
      headers: token.headers,
    });
    expect(response.statusCode).toBe(201);
    const body = response.json() as {
      order: { totalKopecks: number; items: Array<{ priceKopecks: number; name: string }> };
    };
    expect(body.order.totalKopecks).toBe(400_000);
    expect(body.order.items[0]).toMatchObject({ priceKopecks: 200_000, name: 'Колодки' });
  });

  it('без CSRF не создаёт заказ', async () => {
    vi.mocked(loadSiteOffers).mockResolvedValue(offerResult());
    const { app, cookies } = await bootstrap();
    const response = await app.inject({
      method: 'POST',
      url: '/api/site/v1/orders',
      payload: orderBody(),
      cookies,
    });
    expect(response.statusCode).toBe(403);
  });

  it('честно отказывает, если предложение исчезло', async () => {
    vi.mocked(loadSiteOffers).mockResolvedValue({ ...offerResult(), offers: [] });
    const { app, cookies } = await bootstrap();
    const token = await csrf(app);
    const response = await app.inject({
      method: 'POST',
      url: '/api/site/v1/orders',
      payload: orderBody(),
      cookies: { site_csrf: token.cookie, ...cookies },
      headers: token.headers,
    });
    expect(response.statusCode).toBe(400);
    expect((response.json() as { error: { code: string } }).error.code).toBe('SITE_ORDER_ITEM_UNAVAILABLE');
  });
});
