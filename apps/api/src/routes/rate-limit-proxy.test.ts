import { describe, expect, it } from 'vitest';

import { createTestApp, TEST_ENV, useTestApp } from '../test/helpers.js';

const ctx = useTestApp();

describe('лимиты запросов за reverse proxy', () => {
  it('в production разные X-Forwarded-For считаются разными клиентами', async () => {
    const app = await createTestApp(ctx.db, {
      env: { ...TEST_ENV, NODE_ENV: 'production', RATE_LIMIT_MAX: 1000 },
    });

    const loginFrom = (ip: string) =>
      app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { email: 'nobody@example.test', password: 'wrong-password' },
        headers: { 'x-forwarded-for': ip },
      });

    try {
      for (let attempt = 0; attempt < 10; attempt += 1) {
        expect((await loginFrom('203.0.113.10')).statusCode).toBe(401);
      }

      // Одиннадцатая попытка с того же адреса упирается в лимит логина.
      expect((await loginFrom('203.0.113.10')).statusCode).toBe(429);

      // Другой клиент не должен делить этот лимит.
      expect((await loginFrom('198.51.100.7')).statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });
});
