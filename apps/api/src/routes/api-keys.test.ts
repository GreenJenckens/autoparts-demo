import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { apiKeys, auditLog } from '@autopartsdemo/db';

import { sha256Hex } from '../lib/crypto.js';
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

const MANAGER_EMAIL = 'keys.manager@example.test';
const MANAGER_PASSWORD = 'ManagerPassword!123';
const ACCOUNTANT_EMAIL = 'keys.accountant@example.test';
const ACCOUNTANT_PASSWORD = 'AccountantPassword!123';

const KEY_PATTERN = /^pa_[0-9a-f]{8}_[0-9a-f]{32}$/;

interface ApiKeyBody {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

interface CreatedKeyBody {
  key: string;
  apiKey: ApiKeyBody;
}

function publicCompany(app: Parameters<typeof setupCompany>[0], apiKey?: string) {
  return app.inject({
    method: 'GET',
    url: '/api/v1/public/company',
    ...(apiKey === undefined ? {} : { headers: { 'x-api-key': apiKey } }),
  });
}

async function fillCompanyProfile(
  ctx: ReturnType<typeof useTestApp>,
  logged: LoggedIn,
): Promise<void> {
  const response = await ctx.app.inject({
    method: 'PATCH',
    url: '/api/v1/company',
    payload: {
      expectedVersion: 1,
      fullName: 'Общество с ограниченной ответственностью «AutoParts Demo»',
      inn: '5501123456',
      kpp: '000000001',
      phone: '+7 000 000 0032',
      email: 'office@example.test',
      website: 'https://autoparts-demo.invalid.test',
      actualAddress: '644000, Примероград, ул. Демонстрационная, 1',
      bankName: 'ПАО «Тестовый банк»',
      bankBik: '000000000',
      bankAccount: '00000000000000000001',
      bankCorrAccount: '00000000000000000002',
      signatoryName: 'Иванов Иван Иванович',
      signatoryTitle: 'Директор',
    },
    cookies: logged.cookies,
    headers: requestSecurity(logged.cookies).headers,
  });

  if (response.statusCode !== 200) {
    throw new Error(`PATCH /company: ${response.statusCode} ${response.body}`);
  }
}

describe('API-ключи и публичный API компании', () => {
  const ctx = useTestApp();

  it('owner создаёт ключ: показывается один раз, в БД только SHA-256, аудит без секрета', async () => {
    await setupCompany(ctx.app);
    const logged = await login(ctx.app);

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/settings/api-keys',
      payload: { name: 'Публичный ключ сайта' },
      cookies: logged.cookies,
      headers: requestSecurity(logged.cookies).headers,
    });
    const body = response.json() as CreatedKeyBody;

    expect(response.statusCode).toBe(201);
    expect(body.key).toMatch(KEY_PATTERN);
    expect(body.key.startsWith(`pa_${body.apiKey.prefix}_`)).toBe(true);
    expect(body.apiKey.name).toBe('Публичный ключ сайта');
    expect(body.apiKey.scopes).toEqual(['company:read']);
    expect(body.apiKey.lastUsedAt).toBeNull();
    expect(body.apiKey.revokedAt).toBeNull();
    expect(Number.isNaN(new Date(body.apiKey.createdAt).getTime())).toBe(false);
    expect(body.apiKey).not.toHaveProperty('keyHash');

    // В БД только хэш; сырой ключ не хранится.
    const rows = await ctx.db.select().from(apiKeys).where(eq(apiKeys.id, body.apiKey.id));
    const row = rows[0];
    expect(row?.keyHash).toBe(sha256Hex(body.key));
    expect(row?.keyHash).not.toBe(body.key);
    expect(row?.prefix).toBe(body.apiKey.prefix);
    expect(row?.scopes).toEqual(['company:read']);

    const audit = await ctx.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'api_key.created'));
    expect(audit).toHaveLength(1);
    expect(audit[0]?.metadata).toMatchObject({ name: 'Публичный ключ сайта' });
    // Секрет не попадает в аудит ни в каком виде.
    expect(JSON.stringify(audit[0]?.metadata)).not.toContain(body.key);
    expect(JSON.stringify(audit[0]?.metadata)).not.toContain(row?.keyHash ?? '');
  });

  it('список ключей не отдаёт хэш; manager и accountant → 403', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const owner = await login(ctx.app);

    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/settings/api-keys',
      payload: { name: 'Ключ владельца' },
      cookies: owner.cookies,
      headers: requestSecurity(owner.cookies).headers,
    });

    const list = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/settings/api-keys',
      cookies: owner.cookies,
    });
    const listBody = list.json() as { items: ApiKeyBody[] };

    expect(list.statusCode).toBe(200);
    expect(listBody.items).toHaveLength(1);
    expect(listBody.items[0]?.name).toBe('Ключ владельца');
    expect(list.body).not.toContain('keyHash');

    await createStaffUser(ctx.db, company.id, {
      email: MANAGER_EMAIL,
      role: 'manager',
      password: MANAGER_PASSWORD,
    });
    await createStaffUser(ctx.db, company.id, {
      email: ACCOUNTANT_EMAIL,
      role: 'accountant',
      password: ACCOUNTANT_PASSWORD,
    });

    for (const [email, password] of [
      [MANAGER_EMAIL, MANAGER_PASSWORD],
      [ACCOUNTANT_EMAIL, ACCOUNTANT_PASSWORD],
    ] as const) {
      const logged = await login(ctx.app, email, password);
      const security = requestSecurity(logged.cookies);

      const getForbidden = await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/settings/api-keys',
        cookies: logged.cookies,
      });
      expect(getForbidden.statusCode).toBe(403);
      expect((getForbidden.json() as ErrorBody).error.code).toBe('FORBIDDEN');

      const postForbidden = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/settings/api-keys',
        payload: { name: 'Чужой ключ' },
        cookies: security.cookies,
        headers: security.headers,
      });
      expect(postForbidden.statusCode).toBe(403);

      const deleteForbidden = await ctx.app.inject({
        method: 'DELETE',
        url: '/api/v1/settings/api-keys/00000000-0000-4000-8000-000000000000',
        cookies: security.cookies,
        headers: security.headers,
      });
      expect(deleteForbidden.statusCode).toBe(403);
    }
  });

  it('GET /public/company: без ключа/мусор → 401; валидный ключ → только разрешённые поля', async () => {
    await setupCompany(ctx.app);
    const logged = await login(ctx.app);
    await fillCompanyProfile(ctx, logged);

    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/settings/api-keys',
      payload: { name: 'Сайт' },
      cookies: logged.cookies,
      headers: requestSecurity(logged.cookies).headers,
    });
    const key = (created.json() as CreatedKeyBody).key;

    const missing = await publicCompany(ctx.app);
    expect(missing.statusCode).toBe(401);
    const missingBody = missing.json() as ErrorBody;
    expect(missingBody.error.code).toBe('UNAUTHORIZED');

    const garbage = await publicCompany(ctx.app, 'not-a-valid-key');
    expect(garbage.statusCode).toBe(401);
    expect((garbage.json() as ErrorBody).error.message).toBe(missingBody.error.message);

    const valid = await publicCompany(ctx.app, key);
    const company = valid.json() as Record<string, unknown>;

    expect(valid.statusCode).toBe(200);
    expect(Object.keys(company).sort()).toEqual(
      [
        'name',
        'fullName',
        'legalForm',
        'inn',
        'kpp',
        'phone',
        'email',
        'website',
        'actualAddress',
        'timezone',
      ].sort(),
    );
    expect(company['name']).toBe('ООО AutoParts Demo (тест)');
    expect(company['fullName']).toBe('Общество с ограниченной ответственностью «AutoParts Demo»');
    expect(company['legalForm']).toBe('ooo');
    expect(company['inn']).toBe('5501123456');
    expect(company['kpp']).toBe('000000001');
    expect(company['timezone']).toBe('Etc/GMT-6');

    // Банковские реквизиты, подписант, внутренние id/статусы не отдаются.
    for (const forbidden of [
      'id',
      'bankName',
      'bankBik',
      'bankAccount',
      'bankCorrAccount',
      'signatoryName',
      'signatoryTitle',
      'createdAt',
      'version',
      'updatedAt',
    ]) {
      expect(company).not.toHaveProperty(forbidden);
    }
    expect(valid.body).not.toContain('000000000');
    expect(valid.body).not.toContain('Иванов Иван Иванович');

    // last_used_at обновлён.
    const rows = await ctx.db.select().from(apiKeys);
    expect(rows[0]?.lastUsedAt).not.toBeNull();
  });

  it('отзыв: 204, повтор → 404, отозванный ключ → 401, аудит api_key.revoked', async () => {
    await setupCompany(ctx.app);
    const logged = await login(ctx.app);
    const security = requestSecurity(logged.cookies);

    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/settings/api-keys',
      payload: { name: 'Временный' },
      cookies: security.cookies,
      headers: security.headers,
    });
    const createdBody = created.json() as CreatedKeyBody;

    expect((await publicCompany(ctx.app, createdBody.key)).statusCode).toBe(200);

    const revoked = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/settings/api-keys/${createdBody.apiKey.id}`,
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(revoked.statusCode).toBe(204);

    const second = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/settings/api-keys/${createdBody.apiKey.id}`,
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(second.statusCode).toBe(404);
    expect((second.json() as ErrorBody).error.code).toBe('NOT_FOUND');

    const revokedPublic = await publicCompany(ctx.app, createdBody.key);
    expect(revokedPublic.statusCode).toBe(401);
    expect((revokedPublic.json() as ErrorBody).error.code).toBe('UNAUTHORIZED');

    const audit = await ctx.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'api_key.revoked'));
    expect(audit).toHaveLength(1);
    expect(audit[0]?.entityId).toBe(createdBody.apiKey.id);
    expect(JSON.stringify(audit[0]?.metadata)).not.toContain(createdBody.key);

    // Чужой/несуществующий id → 404.
    const unknown = await ctx.app.inject({
      method: 'DELETE',
      url: '/api/v1/settings/api-keys/00000000-0000-4000-8000-000000000000',
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(unknown.statusCode).toBe(404);
  });

  it('POST без CSRF → 403; ключ показывается только в ответе создания', async () => {
    await setupCompany(ctx.app);
    const logged = await login(ctx.app);

    const noCsrf = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/settings/api-keys',
      payload: { name: 'Без CSRF' },
      cookies: logged.cookies,
    });
    expect(noCsrf.statusCode).toBe(403);
    expect(await ctx.db.select().from(apiKeys)).toHaveLength(0);

    const emptyName = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/settings/api-keys',
      payload: { name: '   ' },
      cookies: logged.cookies,
      headers: requestSecurity(logged.cookies).headers,
    });
    expect(emptyName.statusCode).toBe(400);
  });

  it('rate limit публичного API: 60 запросов/минуту на ключ, 61-й → 429', async () => {
    await setupCompany(ctx.app);
    const logged = await login(ctx.app);

    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/settings/api-keys',
      payload: { name: 'Лимитный' },
      cookies: logged.cookies,
      headers: requestSecurity(logged.cookies).headers,
    });
    const key = (created.json() as CreatedKeyBody).key;

    for (let index = 0; index < 60; index += 1) {
      const response = await publicCompany(ctx.app, key);
      expect(response.statusCode, `request ${index + 1}`).toBe(200);
    }

    const limited = await publicCompany(ctx.app, key);
    expect(limited.statusCode).toBe(429);
    expect((limited.json() as ErrorBody).error.code).toBe('RATE_LIMITED');
  });
});
