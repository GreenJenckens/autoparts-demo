import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { auditLog, integrationSecrets } from '@autopartsdemo/db';

import { SECRETS_KEY_ENV, decryptSecret } from '../lib/secrets.js';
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
import {
  deleteSecret,
  getSecret,
  hasSecret,
  saveSecret,
} from '../services/integration-secrets.js';

const ctx = useTestApp();
const VALID_KEY = Buffer.alloc(32, 11).toString('base64');
const SECRET_VALUE = 'TEST_SECRET_VALUE';
const ROAD_SECRET = { apiKey: SECRET_VALUE, login: 'qa-user', shopId: 'qa-smoke' };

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

function putSecret(
  logged: LoggedIn,
  kind: string,
  id: string,
  secret: unknown,
  withCsrf = true,
) {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'PUT',
    url: `/api/v1/settings/integrations/${kind}/${id}/secret`,
    payload: { secret },
    cookies: security.cookies,
    headers: withCsrf ? security.headers : {},
  });
}

function deleteSecretRequest(logged: LoggedIn, kind: string, id: string) {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'DELETE',
    url: `/api/v1/settings/integrations/${kind}/${id}/secret`,
    cookies: security.cookies,
    headers: security.headers,
  });
}

function getSuppliers(logged: LoggedIn) {
  return ctx.app.inject({
    method: 'GET',
    url: '/api/v1/catalog/suppliers',
    cookies: logged.cookies,
  });
}

async function setupOwner(): Promise<{ logged: LoggedIn; companyId: string }> {
  await setupCompany(ctx.app);
  const company = await getCompany(ctx.db);
  const logged = await login(ctx.app);

  return { logged, companyId: company.id };
}

describe('PUT/DELETE секретов интеграций + secretConfigured', () => {
  it('PUT 204: секрет не отдаётся, в БД только шифртекст, suppliers.secretConfigured=true', async () => {
    const { logged } = await setupOwner();

    const before = await getSuppliers(logged);
    const beforeBody = before.json() as {
      items: Array<{ id: string; secretConfigured: boolean }>;
    };
    expect(before.statusCode).toBe(200);
    expect(beforeBody.items.length).toBeGreaterThan(0);

    for (const item of beforeBody.items) {
      expect(typeof item.secretConfigured).toBe('boolean');
      expect(item.secretConfigured).toBe(false);
      expect(Object.keys(item)).not.toContain('secret');
      expect(Object.keys(item)).not.toContain('ciphertext');
    }

    const put = await putSecret(logged, 'supplier', 'rossko', ROAD_SECRET);
    expect(put.statusCode).toBe(204);
    expect(put.body).toBe('');

    const rows = await ctx.db.select().from(integrationSecrets);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.kind).toBe('supplier');
    expect(rows[0]?.integrationId).toBe('rossko');
    expect(rows[0]?.keyVersion).toBe(1);
    expect(rows[0]?.ciphertext.startsWith('v1.')).toBe(true);
    expect(rows[0]?.ciphertext.split('.')).toHaveLength(4);
    expect(rows[0]?.ciphertext).not.toContain(SECRET_VALUE);
    expect(rows[0]?.ciphertext).not.toContain('apiKey');

    const secret = await getSecret(ctx.db, {
      companyId: (await getCompany(ctx.db)).id,
      kind: 'supplier',
      integrationId: 'rossko',
    });
    expect(secret).toEqual(ROAD_SECRET);

    const after = await getSuppliers(logged);
    const afterBody = after.json() as {
      items: Array<{ id: string; secretConfigured: boolean }>;
    };
    expect(afterBody.items.find((item) => item.id === 'rossko')?.secretConfigured).toBe(true);
    expect(afterBody.items.filter((item) => item.secretConfigured)).toHaveLength(1);
    expect(after.body).not.toContain(SECRET_VALUE);
    expect(after.body.toLowerCase()).not.toContain('ciphertext');
  });

  it('повторный PUT — документированный upsert: одна строка, новый ciphertext, старый секрет не остаётся', async () => {
    const { logged, companyId } = await setupOwner();

    expect((await putSecret(logged, 'fiscal', 'komtet', { secretKey: 'old-value' })).statusCode).toBe(204);
    const firstRows = await ctx.db.select().from(integrationSecrets);
    const firstCiphertext = firstRows[0]?.ciphertext ?? '';

    expect((await putSecret(logged, 'fiscal', 'komtet', ROAD_SECRET)).statusCode).toBe(204);
    const rows = await ctx.db.select().from(integrationSecrets);

    expect(rows).toHaveLength(1);
    expect(rows[0]?.ciphertext).not.toBe(firstCiphertext);
    expect(rows[0]?.ciphertext).not.toContain('old-value');
    expect(rows[0]?.ciphertext).not.toContain(SECRET_VALUE);
    expect(rows[0]?.keyVersion).toBe(1);
    expect(
      await getSecret(ctx.db, { companyId, kind: 'fiscal', integrationId: 'komtet' }),
    ).toEqual(ROAD_SECRET);
  });

  it('AAD/соседняя интеграция: getSecret чужого id → null, секрет не «переезжает»', async () => {
    const { logged, companyId } = await setupOwner();
    expect((await putSecret(logged, 'supplier', 'rossko', ROAD_SECRET)).statusCode).toBe(204);

    expect(
      await getSecret(ctx.db, { companyId, kind: 'supplier', integrationId: 'tiss' }),
    ).toBeNull();
    expect(await hasSecret(ctx.db, companyId, 'supplier', 'tiss')).toBe(false);

    const row = (await ctx.db.select().from(integrationSecrets))[0];
    expect(() =>
      decryptSecret(
        { companyId, kind: 'supplier', integrationId: 'tiss' },
        row?.ciphertext ?? '',
      ),
    ).toThrowError(expect.objectContaining({ code: 'SECRET_DECRYPT_FAILED' }));

    expect(
      await deleteSecret(ctx.db, {
        companyId,
        userId: '00000000-0000-4000-8000-000000000000',
        kind: 'supplier',
        integrationId: 'tiss',
      }),
    ).toBe(false);
    expect(await ctx.db.select().from(integrationSecrets)).toHaveLength(1);
  });

  it('изоляция компании: чужой companyId не читает и не удаляет секрет', async () => {
    const { logged, companyId } = await setupOwner();
    expect((await putSecret(logged, 'supplier', 'rossko', ROAD_SECRET)).statusCode).toBe(204);
    const foreignCompanyId = '99999999-9999-4999-8999-999999999999';

    expect(
      await getSecret(ctx.db, { companyId: foreignCompanyId, kind: 'supplier', integrationId: 'rossko' }),
    ).toBeNull();
    expect(await hasSecret(ctx.db, foreignCompanyId, 'supplier', 'rossko')).toBe(false);
    expect(
      await deleteSecret(ctx.db, {
        companyId: foreignCompanyId,
        userId: '00000000-0000-4000-8000-000000000000',
        kind: 'supplier',
        integrationId: 'rossko',
      }),
    ).toBe(false);

    expect(
      await getSecret(ctx.db, { companyId, kind: 'supplier', integrationId: 'rossko' }),
    ).toEqual(ROAD_SECRET);
    expect(await ctx.db.select().from(integrationSecrets)).toHaveLength(1);
  });

  it('DELETE: 204 → suppliers false → повторный DELETE 404, БД пуста', async () => {
    const { logged } = await setupOwner();
    expect((await putSecret(logged, 'supplier', 'rossko', ROAD_SECRET)).statusCode).toBe(204);

    const deleted = await deleteSecretRequest(logged, 'supplier', 'rossko');
    expect(deleted.statusCode).toBe(204);
    expect(await ctx.db.select().from(integrationSecrets)).toHaveLength(0);

    const after = (await getSuppliers(logged)).json() as {
      items: Array<{ id: string; secretConfigured: boolean }>;
    };
    expect(after.items.find((item) => item.id === 'rossko')?.secretConfigured).toBe(false);

    const again = await deleteSecretRequest(logged, 'supplier', 'rossko');
    expect(again.statusCode).toBe(404);
    expect((again.json() as ErrorBody).error.code).toBe('NOT_FOUND');
  });

  it('ключ отсутствует/слабый → 503 SECRETS_KEY_MISSING, запись не создаётся', async () => {
    const { logged } = await setupOwner();

    delete process.env[SECRETS_KEY_ENV];
    const missing = await putSecret(logged, 'fiscal', 'komtet', ROAD_SECRET);
    expect(missing.statusCode).toBe(503);
    expect((missing.json() as ErrorBody).error.code).toBe('SECRETS_KEY_MISSING');
    expect(await ctx.db.select().from(integrationSecrets)).toHaveLength(0);

    process.env[SECRETS_KEY_ENV] = Buffer.alloc(16, 3).toString('base64');
    const weak = await putSecret(logged, 'fiscal', 'komtet', ROAD_SECRET);
    expect(weak.statusCode).toBe(503);
    expect((weak.json() as ErrorBody).error.code).toBe('SECRETS_KEY_MISSING');
    expect(await ctx.db.select().from(integrationSecrets)).toHaveLength(0);
  });

  it('RBAC: owner 204; manager/accountant 403; manager читает suppliers, accountant — нет', async () => {
    const { logged, companyId } = await setupOwner();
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

    const managerPut = await putSecret(manager, 'supplier', 'rossko', ROAD_SECRET);
    expect(managerPut.statusCode).toBe(403);
    expect((managerPut.json() as ErrorBody).error.code).toBe('FORBIDDEN');

    const accountantPut = await putSecret(accountant, 'supplier', 'rossko', ROAD_SECRET);
    expect(accountantPut.statusCode).toBe(403);

    expect((await getSuppliers(manager)).statusCode).toBe(200);
    expect((await getSuppliers(accountant)).statusCode).toBe(403);

    expect((await putSecret(logged, 'supplier', 'rossko', ROAD_SECRET)).statusCode).toBe(204);
    expect(await ctx.db.select().from(integrationSecrets)).toHaveLength(1);
  });

  it('CSRF: PUT без x-csrf-token → 403, состояние БД не меняется', async () => {
    const { logged } = await setupOwner();

    const response = await putSecret(logged, 'supplier', 'rossko', ROAD_SECRET, false);
    expect(response.statusCode).toBe(403);
    expect(await ctx.db.select().from(integrationSecrets)).toHaveLength(0);
  });

  it('валидация: unknown kind, плохой id, массив/null/огромный секрет → 400 без записи', async () => {
    const { logged } = await setupOwner();

    const cases: Array<[string, string, unknown]> = [
      ['email', 'rossko', ROAD_SECRET],
      ['supplier', 'Bad_ID!', ROAD_SECRET],
      ['supplier', '..%2f..%2fetc%2fpasswd', ROAD_SECRET],
      ['supplier', 'rossko', [1, 2, 3]],
      ['supplier', 'rossko', { nested: null }],
      ['supplier', 'rossko', { blob: 'x'.repeat(9_000) }],
      ['supplier', 'rossko', 'plain-string'],
    ];

    for (const [kind, id, secret] of cases) {
      const response = await putSecret(logged, kind, id, secret);
      expect(response.statusCode).toBe(400);
    }

    expect(await ctx.db.select().from(integrationSecrets)).toHaveLength(0);
  });

  it('аудит: integration.secret_saved/deleted, metadata без значения секрета', async () => {
    const { logged } = await setupOwner();
    expect((await putSecret(logged, 'supplier', 'rossko', ROAD_SECRET)).statusCode).toBe(204);
    expect((await deleteSecretRequest(logged, 'supplier', 'rossko')).statusCode).toBe(204);

    const auditRows = await ctx.db.select().from(auditLog);
    const secretAudit = auditRows.filter((row) => row.action.startsWith('integration.secret_'));

    expect(secretAudit.map((row) => row.action)).toEqual([
      'integration.secret_saved',
      'integration.secret_deleted',
    ]);

    for (const row of secretAudit) {
      expect(row.entity).toBe('integration_secret');
      expect(row.entityId).toBe('supplier:rossko');
      expect(row.metadata).toMatchObject({ kind: 'supplier', integrationId: 'rossko' });
      expect(JSON.stringify(row.metadata)).not.toContain(SECRET_VALUE);
      expect(JSON.stringify(row.metadata)).not.toContain('apiKey');
    }

    expect(secretAudit[0]?.metadata).toHaveProperty('keyVersion', 1);
    expect(JSON.stringify(auditRows)).not.toContain(SECRET_VALUE);
  });

  it('сервис: saveSecret не принимает невалидный kind/id и не пишет строку', async () => {
    const { companyId } = await setupOwner();

    await expect(
      saveSecret(ctx.db, {
        companyId,
        userId: '00000000-0000-4000-8000-000000000000',
        kind: 'email',
        integrationId: 'x',
        secret: ROAD_SECRET,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR', statusCode: 400 });

    await expect(
      saveSecret(ctx.db, {
        companyId,
        userId: '00000000-0000-4000-8000-000000000000',
        kind: 'supplier',
        integrationId: 'UPPER',
        secret: ROAD_SECRET,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR', statusCode: 400 });

    expect(await ctx.db.select().from(integrationSecrets)).toHaveLength(0);
  });
});
