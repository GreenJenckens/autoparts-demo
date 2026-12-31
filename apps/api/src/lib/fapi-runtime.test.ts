import { randomUUID } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { HttpTransport } from '@autopartsdemo/integrations';

import { SECRETS_KEY_ENV } from './secrets.js';
import {
  fapiClientFor,
  initFapiRuntime,
  invalidateFapiRuntime,
  resetFapiRuntime,
} from './fapi-runtime.js';
import { createFakeFapi } from '../test/fakes.js';
import { getCompany, login, setupCompany, useTestApp } from '../test/helpers.js';
import { deleteSecret, saveSecret } from '../services/integration-secrets.js';

const ctx = useTestApp();
const ENCRYPTION_KEY = Buffer.alloc(32, 41).toString('base64');
const OTHER_ENCRYPTION_KEY = Buffer.alloc(32, 42).toString('base64');
const SECRET_VALUE = 'company-fapi-key';

function graphResponse(article: string): unknown {
  return {
    manufacturerList: { mf: [{ i: 1, dbi: 10, ds: 'MANN' }] },
    productList: {
      p: [
        { i: 1, mfi: 1, dbi: 100, n: article, ns: article, d: 'Фильтр масляный' },
        { i: 2, mfi: 1, dbi: 101, n: 'W712', ns: 'W712', d: 'Аналог' },
      ],
    },
    analogList: {
      a: [
        {
          i: 1,
          _int: 0,
          pi: 1,
          pai: 2,
          mfi: 1,
          mfai: 1,
          ns: article,
          nsa: 'W712',
          rp: 1,
          rm: 0,
        },
      ],
    },
    messageList: { m: [] },
  };
}

const transportRequests: Array<{ url: string; authorization: string | undefined }> = [];
const fakeTransport: HttpTransport = {
  async request(request) {
    transportRequests.push({
      url: request.url,
      authorization: request.headers?.['Authorization'],
    });
    const article = new URL(request.url).searchParams.get('n') ?? 'OC47';

    return { status: 'ok', httpStatus: 200, body: JSON.stringify(graphResponse(article)) };
  },
};

let previousKey: string | undefined;

beforeEach(() => {
  previousKey = process.env[SECRETS_KEY_ENV];
  process.env[SECRETS_KEY_ENV] = ENCRYPTION_KEY;
  resetFapiRuntime();
  initFapiRuntime({ transport: fakeTransport });
  transportRequests.length = 0;
});

afterEach(() => {
  resetFapiRuntime();
  if (previousKey === undefined) {
    delete process.env[SECRETS_KEY_ENV];
  } else {
    process.env[SECRETS_KEY_ENV] = previousKey;
  }
});

async function setupOwner(): Promise<{ companyId: string; userId: string }> {
  await setupCompany(ctx.app);
  const company = await getCompany(ctx.db);
  const logged = await login(ctx.app);

  return { companyId: company.id, userId: logged.user.id };
}

async function saveFapiSecret(companyId: string, userId: string, secret: unknown): Promise<void> {
  await saveSecret(ctx.db, {
    companyId,
    userId,
    kind: 'fapi',
    integrationId: 'fapi',
    secret: secret as Record<string, unknown>,
  });
}

describe('FAPI runtime: per-company секрет', () => {
  it('без секрета — fallback; сохранённый ключ используется и удаление блокирует', async () => {
    const { companyId, userId } = await setupOwner();
    const fallback = createFakeFapi();

    const before = await fapiClientFor({ db: ctx.db, fapi: fallback }, companyId);
    expect(before.status()).toBe('blocked_external');
    expect((await before.lookupAnalogs({ article: 'OC47' })).status).toBe('blocked_external');

    await saveFapiSecret(companyId, userId, { apiKey: SECRET_VALUE });
    invalidateFapiRuntime(companyId);

    const withKey = await fapiClientFor({ db: ctx.db, fapi: fallback }, companyId);
    expect(withKey.status()).toBe('ready');
    const ready = await withKey.lookupAnalogs({ article: 'OC47' });
    expect(ready.status).toBe('ready');
    expect(transportRequests).toHaveLength(1);
    expect(transportRequests[0]?.authorization).toBe(`Bearer ${SECRET_VALUE}`);

    await deleteSecret(ctx.db, {
      companyId,
      userId,
      kind: 'fapi',
      integrationId: 'fapi',
    });
    invalidateFapiRuntime(companyId);

    const after = await fapiClientFor({ db: ctx.db, fapi: fallback }, companyId);
    expect(after.status()).toBe('blocked_external');
    expect(transportRequests).toHaveLength(1);
  });

  it('ключ компании A не используется компанией B', async () => {
    const { companyId, userId } = await setupOwner();
    const fallback = createFakeFapi();
    await saveFapiSecret(companyId, userId, { apiKey: SECRET_VALUE });
    invalidateFapiRuntime(companyId);

    const clientA = await fapiClientFor({ db: ctx.db, fapi: fallback }, companyId);
    expect(clientA.status()).toBe('ready');
    expect((await clientA.lookupAnalogs({ article: 'OC47' })).status).toBe('ready');

    const companyB = randomUUID();
    const clientB = await fapiClientFor({ db: ctx.db, fapi: fallback }, companyB);
    expect(clientB.status()).toBe('blocked_external');
    expect((await clientB.lookupAnalogs({ article: 'OC47' })).status).toBe('blocked_external');
    // Запрос B не должен уйти в FAPI с ключом A.
    expect(transportRequests).toHaveLength(1);
  });

  it('ошибка расшифровки — blocked_external, не 500 и не env-fallback', async () => {
    const { companyId, userId } = await setupOwner();
    await saveFapiSecret(companyId, userId, { apiKey: SECRET_VALUE });
    invalidateFapiRuntime(companyId);

    process.env[SECRETS_KEY_ENV] = OTHER_ENCRYPTION_KEY;
    resetFapiRuntime();
    initFapiRuntime({ transport: fakeTransport });

    const client = await fapiClientFor(
      { db: ctx.db, fapi: createFakeFapi({ status: 'ready' }) },
      companyId,
    );
    expect(client.status()).toBe('blocked_external');
    const result = await client.lookupAnalogs({ article: 'OC47' });
    expect(result.status).toBe('blocked_external');
    expect(transportRequests).toHaveLength(0);
  });

  it('новый ключ из другого процесса подхватывается по отпечатку без invalidate', async () => {
    const { companyId, userId } = await setupOwner();
    await saveFapiSecret(companyId, userId, { apiKey: 'first-key' });
    invalidateFapiRuntime(companyId);

    const first = await fapiClientFor({ db: ctx.db, fapi: createFakeFapi() }, companyId);
    await first.lookupAnalogs({ article: 'OC47' });
    expect(transportRequests[0]?.authorization).toBe('Bearer first-key');

    await new Promise((resolve) => setTimeout(resolve, 10));
    await saveFapiSecret(companyId, userId, { apiKey: 'second-key' });

    const second = await fapiClientFor({ db: ctx.db, fapi: createFakeFapi() }, companyId);
    await second.lookupAnalogs({ article: 'OC47' });
    expect(transportRequests).toHaveLength(2);
    expect(transportRequests[1]?.authorization).toBe('Bearer second-key');
  });
});
