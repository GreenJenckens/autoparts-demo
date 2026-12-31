import { describe, expect, it, vi } from 'vitest';

import { CSRF_COOKIE_NAME } from '../lib/cookies.js';
import { generateTotp } from '../lib/totp.js';
import { cookiesOf, login, requestSecurity, setupCompany, useTestApp } from '../test/helpers.js';

process.env.AUTOPARTS_DEMO_SECRETS_KEY = Buffer.alloc(32, 7).toString('base64');

interface TotpSetupBody {
  secret: string;
  otpauthUrl: string;
}

interface TotpEnableBody {
  recoveryCodes: string[];
}

interface ChallengeBody {
  twoFactorRequired: boolean;
  challengeToken: string;
}

describe('2FA TOTP: настройка, вход, recovery, отключение', () => {
  const ctx = useTestApp();

  it('полный цикл: setup → enable → login challenge → код → disable', async () => {
    await setupCompany(ctx.app);
    const logged = await login(ctx.app);
    const security = requestSecurity(logged.cookies);

    const setup = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/totp/setup',
      ...security,
    });
    expect(setup.statusCode).toBe(201);
    const setupBody = setup.json() as TotpSetupBody;
    expect(setupBody.secret.length).toBeGreaterThan(16);
    expect(setupBody.otpauthUrl).toMatch(/^otpauth:\/\/totp\//u);

    const code = generateTotp(setupBody.secret);
    const enable = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/totp/enable',
      payload: { code },
      ...security,
    });
    expect(enable.statusCode).toBe(200);
    const enableBody = enable.json() as TotpEnableBody;
    expect(enableBody.recoveryCodes).toHaveLength(8);

    const status = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/totp',
      cookies: logged.cookies,
    });
    expect(status.statusCode).toBe(200);
    expect(status.json()).toMatchObject({ enabled: true, recoveryCodesLeft: 8 });

    const passwordLogin = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'owner@example.test', password: 'OwnerPassword!123' },
    });
    expect(passwordLogin.statusCode).toBe(202);
    const challenge = passwordLogin.json() as ChallengeBody;
    expect(challenge.twoFactorRequired).toBe(true);
    expect(passwordLogin.cookies.find((cookie) => cookie.name.includes('session'))).toBeUndefined();

    const wrong = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login/totp',
      payload: { challengeToken: challenge.challengeToken, code: '000000' },
    });
    expect(wrong.statusCode).toBe(401);

    const loginCode = generateTotp(setupBody.secret);
    const twoFactorLogin = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login/totp',
      payload: { challengeToken: challenge.challengeToken, code: loginCode },
    });
    expect(twoFactorLogin.statusCode).toBe(200);
    const sessionCookies = cookiesOf(twoFactorLogin);
    expect(sessionCookies[CSRF_COOKIE_NAME]?.length).toBeGreaterThan(0);

    const disable = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/totp/disable',
      payload: { password: 'OwnerPassword!123', code: loginCode },
      ...requestSecurity(sessionCookies),
    });
    expect(disable.statusCode).toBe(204);

    const after = await login(ctx.app);
    expect(after.user.email).toBe('owner@example.test');
  });

  it('recovery-код одноразовый', async () => {
    await setupCompany(ctx.app);
    const logged = await login(ctx.app);
    const security = requestSecurity(logged.cookies);

    const setup = await ctx.app.inject({ method: 'POST', url: '/api/v1/auth/totp/setup', ...security });
    const setupBody = setup.json() as TotpSetupBody;
    const code = generateTotp(setupBody.secret);
    const enable = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/totp/enable',
      payload: { code },
      ...security,
    });
    const recovery = (enable.json() as TotpEnableBody).recoveryCodes[0];

    const passwordLogin = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'owner@example.test', password: 'OwnerPassword!123' },
    });
    const challenge = passwordLogin.json() as ChallengeBody;

    const first = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login/totp',
      payload: { challengeToken: challenge.challengeToken, code: recovery },
    });
    expect(first.statusCode).toBe(200);

    const passwordLogin2 = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'owner@example.test', password: 'OwnerPassword!123' },
    });
    const challenge2 = passwordLogin2.json() as ChallengeBody;
    const second = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login/totp',
      payload: { challengeToken: challenge2.challengeToken, code: recovery },
    });
    expect(second.statusCode).toBe(401);
  });

  it('recovery-код нельзя использовать двумя параллельными запросами', async () => {
    await setupCompany(ctx.app);
    const logged = await login(ctx.app);
    const security = requestSecurity(logged.cookies);

    const setup = await ctx.app.inject({ method: 'POST', url: '/api/v1/auth/totp/setup', ...security });
    const setupBody = setup.json() as TotpSetupBody;
    const enable = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/totp/enable',
      payload: { code: generateTotp(setupBody.secret) },
      ...security,
    });
    const recovery = (enable.json() as TotpEnableBody).recoveryCodes[0];

    const challenge = async (): Promise<string> => {
      const response = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { email: 'owner@example.test', password: 'OwnerPassword!123' },
      });
      expect(response.statusCode).toBe(202);
      return (response.json() as ChallengeBody).challengeToken;
    };

    const [firstToken, secondToken] = await Promise.all([challenge(), challenge()]);
    const submit = (challengeToken: string) =>
      ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/login/totp',
        payload: { challengeToken, code: recovery },
      });

    const results = await Promise.all([submit(firstToken), submit(secondToken)]);
    expect(results.map((result) => result.statusCode).sort()).toEqual([200, 401]);
  });

  it('код из соседнего окна нельзя повторно принять в следующем шаге', async () => {
    await setupCompany(ctx.app);
    const logged = await login(ctx.app);
    const security = requestSecurity(logged.cookies);

    const setup = await ctx.app.inject({ method: 'POST', url: '/api/v1/auth/totp/setup', ...security });
    const setupBody = setup.json() as TotpSetupBody;
    const enable = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/totp/enable',
      payload: { code: generateTotp(setupBody.secret) },
      ...security,
    });
    expect(enable.statusCode).toBe(200);

    const nowSpy = vi.spyOn(Date, 'now');
    try {
      const base = Date.now();
      nowSpy.mockReturnValue(base);

      // Код следующего 30-секундного шага принимается окном ±1.
      const futureCode = generateTotp(setupBody.secret, { now: base + 30_000 });
      const firstLogin = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { email: 'owner@example.test', password: 'OwnerPassword!123' },
      });
      const firstChallenge = firstLogin.json() as ChallengeBody;
      const accepted = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/login/totp',
        payload: { challengeToken: firstChallenge.challengeToken, code: futureCode },
      });
      expect(accepted.statusCode).toBe(200);

      // В следующем шаге тот же код повторно приниматься не должен.
      nowSpy.mockReturnValue(base + 30_000);
      const secondLogin = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { email: 'owner@example.test', password: 'OwnerPassword!123' },
      });
      const secondChallenge = secondLogin.json() as ChallengeBody;
      const replayed = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/login/totp',
        payload: { challengeToken: secondChallenge.challengeToken, code: futureCode },
      });
      expect(replayed.statusCode).toBe(401);
    } finally {
      nowSpy.mockRestore();
    }
  });
});
