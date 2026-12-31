import { AppError, type Role } from '@autopartsdemo/core';
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AuthContext, AppDeps } from '../types.js';

const mocks = vi.hoisted(() => ({
  addOrderItem: vi.fn(),
  cancelOrder: vi.fn(),
  changeOrderStatus: vi.fn(),
  createOrderFromCart: vi.fn(),
  getOrderDetail: vi.fn(),
  listOrders: vi.fn(),
  removeOrderItem: vi.fn(),
  updateOrderItem: vi.fn(),
}));

// Сервис подменён: тест проверяет именно маршрут (схема → сервис → HTTP), без БД.
vi.mock('../services/orders.js', () => mocks);

import { ordersRoutes } from './orders.js';

const ORDER_ID = '11111111-1111-4111-8111-111111111111';
const COMPANY_ID = '22222222-2222-4222-8222-222222222222';
const USER_ID = '33333333-3333-4333-8333-333333333333';

function authFor(role: Role): AuthContext {
  return {
    user: { id: USER_ID, role },
    company: { id: COMPANY_ID },
    permissions: [],
    tokenHash: 'hash',
  } as unknown as AuthContext;
}

function depsFor(withDb: boolean): AppDeps {
  return {
    env: {},
    ...(withDb ? { db: {} } : {}),
  } as unknown as AppDeps;
}

async function buildApp(role: Role | null, options: { withDb?: boolean } = {}) {
  const app = Fastify({ logger: false });
  app.decorateRequest('auth', null);
  app.addHook('onRequest', async (request) => {
    request.auth = role === null ? null : authFor(role);
  });
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof AppError) {
      return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message } });
    }

    return reply
      .code(500)
      .send({ error: { code: 'INTERNAL_ERROR', message: error instanceof Error ? error.message : String(error) } });
  });
  await ordersRoutes(app, depsFor(options.withDb ?? true));
  await app.ready();

  return app;
}

async function postCancel(
  app: Awaited<ReturnType<typeof buildApp>>,
  payload: Record<string, unknown>,
  orderId: string = ORDER_ID,
) {
  return app.inject({
    method: 'POST',
    url: `/orders/${orderId}/cancel`,
    payload,
  });
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) {
    mock.mockReset();
  }
  mocks.cancelOrder.mockResolvedValue({ id: ORDER_ID, status: 'cancelled', version: 6 });
});

describe('POST /orders/:id/cancel: маршрут передаёт expectedVersion в cancelOrder', () => {
  it('новый фронт: reason + expectedVersion доходят до сервиса, ответ 200', async () => {
    const app = await buildApp('owner');

    try {
      const response = await postCancel(app, { reason: '  Клиент передумал  ', expectedVersion: 5 });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ id: ORDER_ID, status: 'cancelled', version: 6 });
      expect(mocks.cancelOrder).toHaveBeenCalledTimes(1);
      expect(mocks.cancelOrder).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          companyId: COMPANY_ID,
          userId: USER_ID,
          role: 'owner',
          orderId: ORDER_ID,
          reason: 'Клиент передумал',
          expectedVersion: 5,
          canSeePurchase: true,
        }),
      );
    } finally {
      await app.close();
    }
  });

  it('старый закэшированный фронт без expectedVersion: параметр не передаётся, отмена работает', async () => {
    const app = await buildApp('owner');

    try {
      const response = await postCancel(app, { reason: 'Клиент передумал' });

      expect(response.statusCode).toBe(200);
      const params = mocks.cancelOrder.mock.calls[0]?.[1] as Record<string, unknown>;
      expect(params).toMatchObject({ reason: 'Клиент передумал' });
      expect('expectedVersion' in params).toBe(false);
    } finally {
      await app.close();
    }
  });

  it('strict-контракт: лишнее поле → 400 VALIDATION_ERROR, сервис не вызывается', async () => {
    const app = await buildApp('owner');

    try {
      const response = await postCancel(app, { reason: 'Клиент передумал', expectedVersion: 5, extra: true });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
      expect(mocks.cancelOrder).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('пустая причина → 400 с русским сообщением, сервис не вызывается', async () => {
    const app = await buildApp('owner');

    try {
      const response = await postCancel(app, { reason: '   ', expectedVersion: 5 });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({
        error: { code: 'VALIDATION_ERROR', message: 'Укажите причину отмены' },
      });
      expect(mocks.cancelOrder).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('некорректный expectedVersion (0, дробь, строка) → 400 VALIDATION_ERROR', async () => {
    const app = await buildApp('owner');

    try {
      for (const expectedVersion of [0, -1, 1.5, '5']) {
        const response = await postCancel(app, { reason: 'Клиент передумал', expectedVersion });
        expect(response.statusCode, String(expectedVersion)).toBe(400);
        expect(response.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
      }

      expect(mocks.cancelOrder).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('бухгалтер без orders:write → 403 FORBIDDEN, сервис не вызывается', async () => {
    const app = await buildApp('accountant', { withDb: false });

    try {
      const response = await postCancel(app, { reason: 'Клиент передумал', expectedVersion: 5 });

      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({ error: { code: 'FORBIDDEN' } });
      expect(mocks.cancelOrder).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('без сессии → 401 UNAUTHORIZED, сервис не вызывается', async () => {
    const app = await buildApp(null, { withDb: false });

    try {
      const response = await postCancel(app, { reason: 'Клиент передумал', expectedVersion: 5 });

      expect(response.statusCode).toBe(401);
      expect(response.json()).toMatchObject({ error: { code: 'UNAUTHORIZED' } });
      expect(mocks.cancelOrder).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});
