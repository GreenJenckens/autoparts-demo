import { loadEnv, type Env } from '@autopartsdemo/config';
import { createDb, runMigrations, workerHeartbeats, type Database } from '@autopartsdemo/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { buildApp } from '../app.js';
import { TEST_DATABASE_URL, TEST_ENV, type ErrorBody } from '../test/helpers.js';

const NON_PRODUCTION_ENV: Env = loadEnv({
  NODE_ENV: 'development',
  API_HOST: '127.0.0.1',
  API_PORT: '3001',
  DATABASE_URL: TEST_DATABASE_URL,
  SESSION_COOKIE_NAME: 'autopartsdemo_session',
  CRM_ORIGIN: 'http://127.0.0.1:5173',
  SITE_ORIGIN: 'http://127.0.0.1:5174',
  LOG_LEVEL: 'silent',
});

const PRODUCTION_ENV: Env = loadEnv({
  NODE_ENV: 'production',
  API_HOST: '127.0.0.1',
  API_PORT: '3001',
  DATABASE_URL: TEST_DATABASE_URL,
  SESSION_COOKIE_NAME: 'autopartsdemo_session',
  CRM_ORIGIN: 'https://autoparts-demo.invalid',
  SITE_ORIGIN: 'https://autoparts-demo.invalid',
  LOG_LEVEL: 'silent',
});

describe('GET /api/v1/health', () => {
  it('без БД отдаёт status ok и честный db: down', async () => {
    const app = await buildApp({ env: TEST_ENV, logger: false });

    try {
      const response = await app.inject({ method: 'GET', url: '/api/v1/health' });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        status: 'ok',
        db: 'down',
        version: '0.1.0',
        worker: { status: 'degraded', lastHeartbeatAt: null },
      });
      expect(response.headers['x-request-id']).toBeTruthy();
    } finally {
      await app.close();
    }
  });

  it('с доступной БД отдаёт db: ok', async () => {
    const db = createDb(TEST_DATABASE_URL, { max: 2 });
    const app = await buildApp({ env: TEST_ENV, db, logger: false });

    try {
      const response = await app.inject({ method: 'GET', url: '/api/v1/health' });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ status: 'ok', db: 'ok', version: '0.1.0' });
    } finally {
      await app.close();
      await db.$client.end();
    }
  });

  it('неизвестный маршрут → 404 в едином формате ошибки с requestId', async () => {
    const app = await buildApp({ env: TEST_ENV, logger: false });

    try {
      const response = await app.inject({ method: 'GET', url: '/api/v1/nope' });
      const body = response.json() as ErrorBody;

      expect(response.statusCode).toBe(404);
      expect(body.error.code).toBe('NOT_FOUND');
      expect(body.error.requestId).toBe(response.headers['x-request-id']);
      expect(body.error.message).toContain('/api/v1/nope');
    } finally {
      await app.close();
    }
  });

  it('прокидывает входящий x-request-id в ответ и error-конверт', async () => {
    const app = await buildApp({ env: TEST_ENV, logger: false });

    try {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/missing',
        headers: { 'x-request-id': 'test-request-123' },
      });
      const body = response.json() as ErrorBody;

      expect(response.headers['x-request-id']).toBe('test-request-123');
      expect(body.error.requestId).toBe('test-request-123');
    } finally {
      await app.close();
    }
  });

  it('CORS: разрешён только CRM_ORIGIN', async () => {
    const app = await buildApp({ env: TEST_ENV, logger: false });

    try {
      const allowed = await app.inject({
        method: 'GET',
        url: '/api/v1/health',
        headers: { origin: TEST_ENV.CRM_ORIGIN },
      });
      expect(allowed.headers['access-control-allow-origin']).toBe(TEST_ENV.CRM_ORIGIN);
      expect(allowed.headers['access-control-allow-credentials']).toBe('true');

      const denied = await app.inject({
        method: 'GET',
        url: '/api/v1/health',
        headers: { origin: 'http://evil.example' },
      });
      expect(denied.headers['access-control-allow-origin']).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it('CORS preflight OPTIONS → 204 с разрешёнными заголовками', async () => {
    const app = await buildApp({ env: TEST_ENV, logger: false });

    try {
      const response = await app.inject({
        method: 'OPTIONS',
        url: '/api/v1/auth/login',
        headers: {
          origin: TEST_ENV.CRM_ORIGIN,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type,x-csrf-token',
        },
      });

      expect(response.statusCode).toBe(204);
      expect(response.headers['access-control-allow-origin']).toBe(TEST_ENV.CRM_ORIGIN);
      expect(String(response.headers['access-control-allow-headers'])).toContain('x-csrf-token');
      expect(String(response.headers['access-control-allow-headers'])).toContain('authorization');
    } finally {
      await app.close();
    }
  });

  it('D-UI3: preflight приватного Avito feed разрешает Authorization Bearer', async () => {
    const app = await buildApp({ env: TEST_ENV, logger: false });

    try {
      const response = await app.inject({
        method: 'OPTIONS',
        url: '/api/v1/avito-exports/profiles/00000000-0000-4000-8000-000000000000/feed',
        headers: {
          origin: TEST_ENV.CRM_ORIGIN,
          'access-control-request-method': 'GET',
          'access-control-request-headers': 'authorization',
        },
      });

      expect(response.statusCode).toBe(204);
      expect(response.headers['access-control-allow-origin']).toBe(TEST_ENV.CRM_ORIGIN);
      expect(response.headers['access-control-allow-credentials']).toBe('true');
      expect(String(response.headers['access-control-allow-methods'])).toContain('GET');
      expect(String(response.headers['access-control-allow-headers']).split(',').map((value) => value.trim())).toContain('authorization');
    } finally {
      await app.close();
    }
  });

  it('helmet выставляет защитные заголовки', async () => {
    const app = await buildApp({ env: TEST_ENV, logger: false });

    try {
      const response = await app.inject({ method: 'GET', url: '/api/v1/health' });
      expect(response.headers['x-content-type-options']).toBe('nosniff');
    } finally {
      await app.close();
    }
  });
});

describe('HSTS (SEC-19b)', () => {
  it('в development (plain HTTP) Strict-Transport-Security отсутствует', async () => {
    const app = await buildApp({ env: NON_PRODUCTION_ENV, logger: false });

    try {
      const response = await app.inject({ method: 'GET', url: '/api/v1/health' });

      expect(response.statusCode).toBe(200);
      expect(response.headers['strict-transport-security']).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it('в development (NODE_ENV=test) заголовок тоже не выставляется', async () => {
    const app = await buildApp({ env: TEST_ENV, logger: false });

    try {
      const response = await app.inject({ method: 'GET', url: '/api/v1/health' });
      expect(response.headers['strict-transport-security']).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it('в production HSTS выставляется с max-age и includeSubDomains', async () => {
    const app = await buildApp({ env: PRODUCTION_ENV, logger: false });

    try {
      const response = await app.inject({ method: 'GET', url: '/api/v1/health' });
      const hsts = response.headers['strict-transport-security'];

      expect(typeof hsts).toBe('string');
      expect(String(hsts)).toContain('max-age=31536000');
      expect(String(hsts)).toContain('includeSubDomains');
    } finally {
      await app.close();
    }
  });
});

describe('GET /api/v1/health — worker status (OPS-03)', () => {
  let db: Database;

  beforeAll(async () => {
    await runMigrations(TEST_DATABASE_URL);
    db = createDb(TEST_DATABASE_URL, { max: 2 });
  });

  beforeEach(async () => {
    await db.delete(workerHeartbeats);
  });

  afterAll(async () => {
    await db.$client.end();
  });

  async function getHealth(
    overrides: Partial<Parameters<typeof buildApp>[0]> = {},
  ): Promise<{ statusCode: number; body: { worker: { status: string; lastHeartbeatAt: string | null } } }> {
    const app = await buildApp({ env: TEST_ENV, db, logger: false, ...overrides });

    try {
      const response = await app.inject({ method: 'GET', url: '/api/v1/health' });

      return {
        statusCode: response.statusCode,
        body: response.json() as { worker: { status: string; lastHeartbeatAt: string | null } },
      };
    } finally {
      await app.close();
    }
  }

  it('воркер не запускался → degraded (не «ok»)', async () => {
    const response = await getHealth();

    expect(response.statusCode).toBe(200);
    expect(response.body.worker).toEqual({ status: 'degraded', lastHeartbeatAt: null });
  });

  it('свежий heartbeat → ok и lastHeartbeatAt', async () => {
    const now = new Date();
    await db
      .insert(workerHeartbeats)
      .values({ workerId: 'test-worker-fresh', lastHeartbeatAt: now, updatedAt: now });

    const response = await getHealth();

    expect(response.body.worker.status).toBe('ok');
    expect(response.body.worker.lastHeartbeatAt).toBe(now.toISOString());
  });

  it('протухший heartbeat (> 30 с) → degraded, heartbeat честно показан', async () => {
    const stale = new Date(Date.now() - 60_000);
    await db
      .insert(workerHeartbeats)
      .values({ workerId: 'test-worker-stale', lastHeartbeatAt: stale, updatedAt: stale });

    const response = await getHealth();

    expect(response.body.worker.status).toBe('degraded');
    expect(response.body.worker.lastHeartbeatAt).toBe(stale.toISOString());
  });

  it('явно отключённый воркер → disabled', async () => {
    const response = await getHealth({ workerDisabled: true });

    expect(response.body.worker).toEqual({ status: 'disabled', lastHeartbeatAt: null });
  });
});
