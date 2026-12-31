import { randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  siteCustomerSessions,
  siteCustomers,
  vehicleFramePrefixes,
} from '@autopartsdemo/db';
import type { FapiCatalogClient, FapiCatalogResult } from '@autopartsdemo/integrations';

import { sha256Hex } from '../lib/crypto.js';
import { createTestApp, getCompany, setupCompany, TEST_ENV, useTestDatabase } from '../test/helpers.js';

const database = useTestDatabase();
const apps: FastifyInstance[] = [];

function ok<T>(items: T, creditsSpent = 1): FapiCatalogResult<T> {
  return { status: 'ok', items, creditsSpent };
}

const fapiCatalog: FapiCatalogClient = {
  async manufacturers() {
    return ok([{ id: 111, name: 'TOYOTA', indexId: 1095 }], 3);
  },
  async partManufacturers() {
    return ok([], 3);
  },
  async models() {
    return ok([], 8);
  },
  async modifications() {
    return ok([], 8);
  },
  async tree() {
    return ok([], 8);
  },
  async products() {
    return ok([], 8);
  },
};

async function bootstrap(): Promise<{
  app: FastifyInstance;
  companyId: string;
  customerId: string;
  cookies: Record<string, string>;
}> {
  const setupApp = await createTestApp(database.db);
  await setupCompany(setupApp);
  const company = await getCompany(database.db);
  await setupApp.close();

  const app = await createTestApp(database.db, {
    env: { ...TEST_ENV, SITE_COMPANY_ID: company.id },
    fapiCatalog,
  });
  apps.push(app);

  const customerId = randomUUID();
  await database.db.insert(siteCustomers).values({
    id: customerId,
    companyId: company.id,
    email: `vehicle-${customerId.slice(0, 8)}@example.test`,
    passwordHash: 'unused',
    firstName: 'V',
    lastName: 'C',
    phone: '+7 000 000-00-08',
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

  return { app, companyId: company.id, customerId, cookies: { site_session: rawToken } };
}

async function csrf(app: FastifyInstance): Promise<{ cookie: string; headers: Record<string, string> }> {
  const response = await app.inject({ method: 'GET', url: '/api/site/v1/auth/csrf' });
  expect(response.statusCode).toBe(204);
  const cookie = response.cookies.find((item) => item.name === 'site_csrf')?.value;
  if (cookie === undefined) throw new Error('site_csrf не выдан');

  return { cookie, headers: { 'x-site-csrf-token': cookie } };
}

async function post(
  app: FastifyInstance,
  url: string,
  payload: Record<string, unknown>,
  token: { cookie: string; headers: Record<string, string> },
  cookies: Record<string, string>,
): Promise<ReturnType<FastifyInstance['inject']>> {
  return app.inject({
    method: 'POST',
    url,
    payload,
    cookies: { site_csrf: token.cookie, ...cookies },
    headers: token.headers,
  });
}

beforeEach(async () => {
  await database.db.delete(vehicleFramePrefixes);
  await database.db.insert(vehicleFramePrefixes).values({
    prefix: 'NZE141',
    make: 'Toyota',
    model: 'Corolla Axio',
    generation: 'E140',
    bodyType: 'седан',
    yearsFrom: 2006,
    yearsTo: 2012,
    engine: '1.5 1NZ-FE',
    drive: 'FF',
  });
});

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
});

describe('POST /api/site/v1/vehicle/resolve', () => {
  it('требует вход и CSRF', async () => {
    const { app, cookies } = await bootstrap();
    const token = await csrf(app);

    const noSession = await app.inject({
      method: 'POST',
      url: '/api/site/v1/vehicle/resolve',
      payload: { query: 'NZE141-6051234' },
      cookies: { site_csrf: token.cookie },
      headers: token.headers,
    });
    expect(noSession.statusCode).toBe(401);

    const noCsrf = await app.inject({
      method: 'POST',
      url: '/api/site/v1/vehicle/resolve',
      payload: { query: 'NZE141-6051234' },
      cookies,
    });
    expect(noCsrf.statusCode).toBe(403);
  });

  it('распознаёт кузов и подставляет id марки FAPI', async () => {
    const { app, cookies } = await bootstrap();
    const token = await csrf(app);
    const response = await post(app, '/api/site/v1/vehicle/resolve', { query: 'CBA-NZE141-6051234' }, token, cookies);
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      candidates: Array<{ make: string; model: string; fapiMakeId: number | null; chassisCode: string | null }>;
      input: { kind: string; label: string; hash: string };
    };
    expect(body.input.kind).toBe('frame');
    expect(body.input.label).toContain('NZE141');
    expect(body.input.hash).toMatch(/^[a-f0-9]{64}$/u);
    expect(body.candidates).toHaveLength(1);
    expect(body.candidates[0]).toMatchObject({ make: 'Toyota', model: 'Corolla Axio', fapiMakeId: 111, chassisCode: 'NZE141' });
  });

  it('не подставляет марку FAPI, если каталог недоступен', async () => {
    const setupApp = await createTestApp(database.db);
    await setupCompany(setupApp);
    const company = await getCompany(database.db);
    await setupApp.close();
    const app = await createTestApp(database.db, {
      env: { ...TEST_ENV, SITE_COMPANY_ID: company.id },
      fapiCatalog: {
        ...fapiCatalog,
        async manufacturers() {
          return { status: 'error', message: 'FAPI недоступен', creditsSpent: 0 };
        },
      },
    });
    apps.push(app);
    const customerId = randomUUID();
    await database.db.insert(siteCustomers).values({
      id: customerId,
      companyId: company.id,
      email: `vehicle-${customerId.slice(0, 8)}@example.test`,
      passwordHash: 'unused',
      firstName: 'V',
      lastName: 'C',
      phone: '+7 000 000-00-09',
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
    const token = await csrf(app);
    const response = await post(app, '/api/site/v1/vehicle/resolve', { query: 'NZE141-6051234' }, token, { site_session: rawToken });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { candidates: Array<{ fapiMakeId: number | null }> };
    expect(body.candidates[0]?.fapiMakeId).toBeNull();
  });
});

describe('гараж покупателя', () => {
  it('сохраняет, возвращает и удаляет автомобиль', async () => {
    const { app, cookies } = await bootstrap();
    const token = await csrf(app);
    const car = {
      kind: 'frame',
      inputHash: sha256Hex('vehicle:frame:NZE1416051234'),
      inputLabel: 'Кузов NZE141-••••1234',
      chassisCode: 'NZE141',
      make: 'Toyota',
      model: 'Corolla Axio',
      generation: 'E140',
      bodyType: 'седан',
      yearsFrom: 2006,
      yearsTo: 2012,
      engine: '1.5 1NZ-FE',
      drive: 'FF',
      transmission: null,
      confidence: 'probable',
      fapiMakeId: 111,
      fapiModelName: null,
      fapiGenerationCode: null,
    };
    const created = await post(app, '/api/site/v1/vehicle/garage', car, token, cookies);
    expect(created.statusCode).toBe(201);
    const createdBody = created.json() as { item: { id: string; label: string; isPrimary: boolean } };
    expect(createdBody.item.label).toBe('Toyota Corolla Axio (E140)');
    expect(createdBody.item.isPrimary).toBe(true);

    const list = await app.inject({ method: 'GET', url: '/api/site/v1/vehicle/garage', cookies });
    expect(list.statusCode).toBe(200);
    expect((list.json() as { items: unknown[] }).items).toHaveLength(1);

    const deleted = await app.inject({
      method: 'DELETE',
      url: `/api/site/v1/vehicle/garage/${createdBody.item.id}`,
      cookies,
      headers: {},
    });
    expect(deleted.statusCode).toBe(403);

    const deletedWithCsrf = await app.inject({
      method: 'DELETE',
      url: `/api/site/v1/vehicle/garage/${createdBody.item.id}`,
      cookies: { site_csrf: token.cookie, ...cookies },
      headers: token.headers,
    });
    expect(deletedWithCsrf.statusCode).toBe(204);

    const after = await app.inject({ method: 'GET', url: '/api/site/v1/vehicle/garage', cookies });
    expect((after.json() as { items: unknown[] }).items).toHaveLength(0);
  });
});
