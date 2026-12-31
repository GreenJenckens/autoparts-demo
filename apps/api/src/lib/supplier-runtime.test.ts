import { randomUUID } from 'node:crypto';

import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Database } from '@autopartsdemo/db';
import { integrationSecrets, supplierConnections } from '@autopartsdemo/db';
import type { HttpTransport } from '@autopartsdemo/integrations';
import { SUPPLIER_IDS } from '@autopartsdemo/integrations';

import {
  buildSupplierConfigs,
  initSupplierRuntime,
  invalidateSupplierRuntime,
  resetSupplierRuntime,
  supplierRegistryFor,
} from './supplier-runtime.js';
import { SECRETS_KEY_ENV } from './secrets.js';
import { createFakeFapi, createFakeRegistry } from '../test/fakes.js';
import {
  getCompany,
  login,
  requestSecurity,
  setupCompany,
  useTestApp,
  type LoggedIn,
} from '../test/helpers.js';
import { runQuoteSearch, type QuoteDeps } from '../services/quotes.js';
import { deleteSecret, saveSecret } from '../services/integration-secrets.js';

const ctx = useTestApp();

const ENCRYPTION_KEY = Buffer.alloc(32, 21).toString('base64');
const OTHER_ENCRYPTION_KEY = Buffer.alloc(32, 22).toString('base64');

const ROSSKO_SECRET = {
  key1: 'QA_ROSSKO_KEY_ONE_VALUE',
  key2: 'QA_ROSSKO_KEY_TWO_VALUE',
  deliveryId: '12345',
};

/** Транспорт без сети: успешный JSON-ответ (для статуса адаптера не нужен). */
const emptyTransport: HttpTransport = {
  async request() {
    return { status: 'ok', httpStatus: 200, body: '{}' };
  },
};

const ROSS_KO_SOAP = `<?xml version="1.0" encoding="UTF-8"?>
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:r="https://api.rossko.ru/">
  <soap:Body>
    <r:GetSearchResponse>
      <r:SearchResult>
        <r:success>true</r:success>
        <r:PartsList>
          <r:Part>
            <r:guid>G-1</r:guid>
            <r:brand>MANN</r:brand>
            <r:partnumber>OC47</r:partnumber>
            <r:name>Фильтр масляный</r:name>
            <r:stocks>
              <r:stock>
                <r:id>10</r:id>
                <r:price>987.50</r:price>
                <r:count>3</r:count>
                <r:delivery>1-2 дня</r:delivery>
              </r:stock>
            </r:stocks>
          </r:Part>
        </r:PartsList>
      </r:SearchResult>
    </r:GetSearchResponse>
  </soap:Body>
</soap:Envelope>`;

const rosskoSoapTransport: HttpTransport = {
  async request() {
    return { status: 'ok', httpStatus: 200, body: ROSS_KO_SOAP };
  },
};

let previousKey: string | undefined;

beforeEach(() => {
  previousKey = process.env[SECRETS_KEY_ENV];
  process.env[SECRETS_KEY_ENV] = ENCRYPTION_KEY;
  resetSupplierRuntime();
  initSupplierRuntime({ transport: emptyTransport });
});

afterEach(() => {
  resetSupplierRuntime();
  if (previousKey === undefined) {
    delete process.env[SECRETS_KEY_ENV];
  } else {
    process.env[SECRETS_KEY_ENV] = previousKey;
  }
});

function security(logged: LoggedIn) {
  return requestSecurity(logged.cookies);
}

function putSupplierSecret(logged: LoggedIn, id: string, secret: unknown) {
  const sec = security(logged);
  return ctx.app.inject({
    method: 'PUT',
    url: `/api/v1/settings/integrations/supplier/${id}/secret`,
    payload: { secret },
    cookies: sec.cookies,
    headers: sec.headers,
  });
}

function deleteSupplierSecret(logged: LoggedIn, id: string) {
  const sec = security(logged);
  return ctx.app.inject({
    method: 'DELETE',
    url: `/api/v1/settings/integrations/supplier/${id}/secret`,
    cookies: sec.cookies,
    headers: sec.headers,
  });
}

function patchSupplier(logged: LoggedIn, id: string, payload: Record<string, unknown>) {
  const sec = security(logged);
  return ctx.app.inject({
    method: 'PATCH',
    url: `/api/v1/catalog/suppliers/${id}`,
    payload,
    cookies: sec.cookies,
    headers: sec.headers,
  });
}

interface SupplierItem {
  readonly id: string;
  readonly title: string;
  readonly status: 'ready' | 'blocked_external' | 'error';
  readonly enabled: boolean;
  readonly settings: Record<string, unknown>;
  readonly secretConfigured: boolean;
}

async function getSuppliers(logged: LoggedIn): Promise<SupplierItem[]> {
  const response = await ctx.app.inject({
    method: 'GET',
    url: '/api/v1/catalog/suppliers',
    cookies: logged.cookies,
  });
  expect(response.statusCode).toBe(200);
  return (response.json() as { items: SupplierItem[] }).items;
}

async function setupOwner(): Promise<{ companyId: string; logged: LoggedIn }> {
  await setupCompany(ctx.app);
  const company = await getCompany(ctx.db);
  const logged = await login(ctx.app);
  return { companyId: company.id, logged };
}

function depsFor(db: Database, suppliers = createFakeRegistry()): QuoteDeps {
  return { db, suppliers, fapi: createFakeFapi() };
}

/** Сохраняет секрет напрямую в сервис (без HTTP-инвалидации). */
async function saveSecretDirect(
  db: Database,
  companyId: string,
  userId: string,
  id: string,
  secret: Record<string, unknown>,
): Promise<void> {
  await saveSecret(db, {
    companyId,
    userId,
    kind: 'supplier',
    integrationId: id,
    secret,
  });
}

describe('маппинг секретов в конфиги адаптеров', () => {
  it('валидные секреты 8 API-поставщиков (без PartKom) → конфиги без причин', () => {
    const secrets = new Map<string, Record<string, unknown>>([
      ['rossko', { ...ROSSKO_SECRET, addressId: '999' }],
      ['voskhod', { apiKey: 'VOSHOD_KEY' }],
      ['unicon', { apiKey: 'UNICON_KEY' }],
      ['forum', { login: 'forum-login', password: ' forum-pass ' }],
      ['atrust', { token: 'ATRUST_TOKEN' }],
      ['tiss', { apiKey: 'TISS_KEY', contractId: 'C-1', outletId: 'O-1', legalOrganizationId: 'L-1' }],
      ['megaros', { endpoint: 'shop.public.api.abcp.ru', login: 'meg-login', passwordMd5: 'A'.repeat(32) }],
      [
        'armtek',
        {
          login: 'armtek-login',
          password: 'armtek-pass',
          vkorg: '1000',
          kunnrRg: '2000',
          kunnrZa: '3000',
          incoterms: '1',
          vbeln: '4000',
          program: 'LP',
        },
      ],
    ]);

    const result = buildSupplierConfigs({ secrets });
    expect(result.reasons.size).toBe(0);
    expect(result.configs).toMatchObject({
      rossko: { key1: 'QA_ROSSKO_KEY_ONE_VALUE', key2: 'QA_ROSSKO_KEY_TWO_VALUE', deliveryId: '12345', addressId: '999' },
      voskhod: { apiKey: 'VOSHOD_KEY' },
      unicon: { apiKey: 'UNICON_KEY' },
      forum: { login: 'forum-login', password: ' forum-pass ' },
      atrust: { token: 'ATRUST_TOKEN' },
      tiss: { apiKey: 'TISS_KEY', contractId: 'C-1', outletId: 'O-1', legalOrganizationId: 'L-1' },
      megaros: { endpoint: 'shop.public.api.abcp.ru', login: 'meg-login', passwordMd5: 'a'.repeat(32) },
      armtek: { login: 'armtek-login', password: 'armtek-pass', vkorg: '1000', kunnrRg: '2000', kunnrZa: '3000', incoterms: '1', vbeln: '4000', program: 'LP' },
    });
  });

  it('РОССКО без deliveryId — причина, fallback не собирается', () => {
    const result = buildSupplierConfigs({
      secrets: new Map([['rossko', { key1: 'k1', key2: 'k2' }]]),
    });
    expect(result.configs.rossko).toBeUndefined();
    expect(result.reasons.get('rossko')).toContain('deliveryId');
  });

  it('Юником: режим API-ключа и режим логин/пароль', () => {
    const byKey = buildSupplierConfigs({
      secrets: new Map([['unicon', { apiKey: 'API-KEY', login: 'ignored' }]]),
    });
    expect(byKey.configs.unicon).toEqual({ apiKey: 'API-KEY' });

    const byLogin = buildSupplierConfigs({
      secrets: new Map([['unicon', { login: 'login', password: 'password' }]]),
    });
    expect(byLogin.configs.unicon).toEqual({ login: 'login', password: 'password' });

    const incomplete = buildSupplierConfigs({
      secrets: new Map([['unicon', { login: 'login' }]]),
    });
    expect(incomplete.configs.unicon).toBeUndefined();
    expect(incomplete.reasons.get('unicon')).toContain('password');
  });

  it('пароли не trim-ятся (пробелы значимы), логины — trim', () => {
    const result = buildSupplierConfigs({
      secrets: new Map([['forum', { login: '  forum  ', password: '  pass with spaces  ' }]]),
    });
    expect(result.configs.forum).toEqual({ login: 'forum', password: '  pass with spaces  ' });
  });

  it('TISS: договор и точка обязательны, организация опциональна', () => {
    const withoutContext = buildSupplierConfigs({
      secrets: new Map([['tiss', { apiKey: 'k' }]]),
    });
    expect(withoutContext.reasons.get('tiss')).toContain('contractId');
    expect(withoutContext.reasons.get('tiss')).toContain('outletId');

    const minimal = buildSupplierConfigs({
      secrets: new Map([['tiss', { apiKey: 'k', contractId: 'c', outletId: 'o' }]]),
    });
    expect(minimal.configs.tiss).toEqual({ apiKey: 'k', contractId: 'c', outletId: 'o' });
  });

  it('Мегарос: endpoint берётся из несекретных настроек, если его нет в секрете', () => {
    const result = buildSupplierConfigs({
      secrets: new Map([['megaros', { login: 'l', passwordMd5: 'b'.repeat(32) }]]),
      settings: new Map([['megaros', { endpoint: 'firm.public.api.abcp.ru', account: 'l' }]]),
    });
    expect(result.reasons.size).toBe(0);
    expect(result.configs.megaros).toEqual({
      endpoint: 'firm.public.api.abcp.ru',
      login: 'l',
      passwordMd5: 'b'.repeat(32),
    });
  });

  it('Мегарос: невалидный MD5 — причина без значений', () => {
    const result = buildSupplierConfigs({
      secrets: new Map([
        ['megaros', { endpoint: 'shop.public.api.abcp.ru', login: 'l', passwordMd5: 'NOT_MD5' }],
      ]),
    });
    expect(result.configs.megaros).toBeUndefined();
    expect(result.reasons.get('megaros')).toContain('32 hex');
    expect(result.reasons.get('megaros')).not.toContain('NOT_MD5');
  });

  it('АРМТЕК: обязательные и опциональные поля', () => {
    const minimal = buildSupplierConfigs({
      secrets: new Map([['armtek', { login: 'l', password: 'p', vkorg: '1', kunnrRg: '2' }]]),
    });
    expect(minimal.configs.armtek).toEqual({ login: 'l', password: 'p', vkorg: '1', kunnrRg: '2' });

    const missing = buildSupplierConfigs({
      secrets: new Map([['armtek', { login: 'l', password: 'p' }]]),
    });
    expect(missing.configs.armtek).toBeUndefined();
    expect(missing.reasons.get('armtek')).toContain('vkorg');
  });

  it('PartKom (магазин и СТО) читает логин/пароль, неизвестные id игнорируются', () => {
    const result = buildSupplierConfigs({
      secrets: new Map([
        ['partkom', { login: 'shop', password: 'y' }],
        ['partkom_alt', { login: 'sto', password: 'y' }],
        ['unknown', { apiKey: 'z' }],
      ]),
    });
    expect(result.reasons.size).toBe(0);
    expect(Object.keys(result.configs)).toHaveLength(2);
    expect(SUPPLIER_IDS).toContain('partkom' as never);
  });

  it('пустые/контрольные значения не принимаются, причина не раскрывает секрет', () => {
    const result = buildSupplierConfigs({
      secrets: new Map([
        ['rossko', { key1: '   ', key2: 'SECRET_SENTINEL_VALUE', deliveryId: '1' }],
      ]),
    });
    expect(result.configs.rossko).toBeUndefined();
    expect(result.reasons.get('rossko')).toContain('key1');
    expect(result.reasons.get('rossko')).not.toContain('SECRET_SENTINEL_VALUE');
  });
});

describe('реестр компании из хранилища секретов', () => {
  it('без секретов — fallback на env/live-реестр (прежнее поведение)', async () => {
    const { companyId } = await setupOwner();
    const fallback = createFakeRegistry({ rossko: { blocked: true } });
    const registry = await supplierRegistryFor({ db: ctx.db, suppliers: fallback }, companyId);

    expect(registry.list()).toHaveLength(SUPPLIER_IDS.length);
    for (const id of SUPPLIER_IDS) {
      expect(registry.get(id).status()).toBe(fallback.get(id).status());
    }
  });

  it('сохранение секрета РОССКО делает источник ready без рестарта', async () => {
    const { companyId, logged } = await setupOwner();
    const fallback = createFakeRegistry();
    const before = await supplierRegistryFor({ db: ctx.db, suppliers: fallback }, companyId);
    expect(before.get('rossko').status()).toBe('blocked_external');

    const saved = await putSupplierSecret(logged, 'rossko', ROSSKO_SECRET);
    expect(saved.statusCode).toBe(204);

    const items = await getSuppliers(logged);
    const rossko = items.find((item) => item.id === 'rossko');
    expect(rossko?.status).toBe('ready');
    expect(rossko?.secretConfigured).toBe(true);

    const after = await supplierRegistryFor({ db: ctx.db, suppliers: fallback }, companyId);
    expect(after.get('rossko').status()).toBe('ready');
    expect(after.get('voskhod').status()).toBe('blocked_external');
  });

  it('ответ /catalog/suppliers не содержит значений секретов', async () => {
    const { logged } = await setupOwner();
    await putSupplierSecret(logged, 'rossko', ROSSKO_SECRET);

    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/catalog/suppliers',
      cookies: logged.cookies,
    });
    const body = response.body;
    expect(body).not.toContain(ROSSKO_SECRET.key1);
    expect(body).not.toContain(ROSSKO_SECRET.key2);
    expect(body).not.toContain(ROSSKO_SECRET.deliveryId);
    expect(body).toContain('secretConfigured');
  });

  it('удаление секрета возвращает blocked_external без рестарта', async () => {
    const { companyId, logged } = await setupOwner();
    const fallback = createFakeRegistry();
    await putSupplierSecret(logged, 'rossko', ROSSKO_SECRET);

    const deleted = await deleteSupplierSecret(logged, 'rossko');
    expect(deleted.statusCode).toBe(204);

    const items = await getSuppliers(logged);
    const rossko = items.find((item) => item.id === 'rossko');
    expect(rossko?.status).toBe('blocked_external');
    expect(rossko?.secretConfigured).toBe(false);

    const registry = await supplierRegistryFor({ db: ctx.db, suppliers: fallback }, companyId);
    expect(registry.get('rossko').status()).toBe('blocked_external');
  });

  it('неполный секрет — blocked_external, а не подмена env/fallback', async () => {
    const { companyId, logged } = await setupOwner();
    // Fallback мог бы быть ready, но сохранённый битый секрет приоритетнее.
    const fallback = createFakeRegistry({ rossko: { offers: [] } });
    await putSupplierSecret(logged, 'rossko', { key1: 'only-key1' });

    const items = await getSuppliers(logged);
    expect(items.find((item) => item.id === 'rossko')?.status).toBe('blocked_external');

    const registry = await supplierRegistryFor({ db: ctx.db, suppliers: fallback }, companyId);
    const rossko = registry.get('rossko');
    expect(rossko.status()).toBe('blocked_external');
    const search = await rossko.searchByArticle({ article: 'OC47' });
    expect(search.status).toBe('blocked_external');
    if (search.status === 'blocked_external') {
      expect(search.reason).toContain('key2');
      expect(search.reason).not.toContain('only-key1');
    }
  });

  it('нерасшифровываемый секрет (повреждённый ciphertext) — fail closed blocked', async () => {
    const { companyId, logged } = await setupOwner();
    await putSupplierSecret(logged, 'rossko', ROSSKO_SECRET);

    await ctx.db
      .update(integrationSecrets)
      .set({ ciphertext: 'v1.broken.broken.broken' })
      .where(eq(integrationSecrets.integrationId, 'rossko'));

    invalidateSupplierRuntime(companyId);
    const items = await getSuppliers(logged);
    expect(items.find((item) => item.id === 'rossko')?.status).toBe('blocked_external');

    const registry = await supplierRegistryFor({ db: ctx.db, suppliers: createFakeRegistry() }, companyId);
    expect(registry.get('rossko').status()).toBe('blocked_external');
  });

  it('чужой ключ шифрования — fail closed blocked, без исключения', async () => {
    const { companyId, logged } = await setupOwner();
    await putSupplierSecret(logged, 'rossko', ROSSKO_SECRET);

    process.env[SECRETS_KEY_ENV] = OTHER_ENCRYPTION_KEY;
    invalidateSupplierRuntime(companyId);

    const registry = await supplierRegistryFor({ db: ctx.db, suppliers: createFakeRegistry() }, companyId);
    expect(registry.get('rossko').status()).toBe('blocked_external');
    const items = await getSuppliers(logged);
    expect(items.find((item) => item.id === 'rossko')?.status).toBe('blocked_external');
  });

  it('секрет Юником в режиме логин/пароль становится ready', async () => {
    const { logged } = await setupOwner();
    await putSupplierSecret(logged, 'unicon', { login: 'login', password: 'secret-pass' });
    const items = await getSuppliers(logged);
    expect(items.find((item) => item.id === 'unicon')?.status).toBe('ready');
  });

  it('секрет АРМТЕК становится ready', async () => {
    const { logged } = await setupOwner();
    await putSupplierSecret(logged, 'armtek', {
      login: 'login',
      password: 'password',
      vkorg: '1000',
      kunnrRg: '2000',
    });
    const items = await getSuppliers(logged);
    expect(items.find((item) => item.id === 'armtek')?.status).toBe('ready');
  });
});

describe('кэш, отпечаток и инвалидация', () => {
  it('повторный вызов возвращает тот же реестр, инвалидация — новый', async () => {
    const { companyId } = await setupOwner();
    const deps = { db: ctx.db, suppliers: createFakeRegistry() };
    const first = await supplierRegistryFor(deps, companyId);
    const second = await supplierRegistryFor(deps, companyId);
    expect(second).toBe(first);

    invalidateSupplierRuntime(companyId);
    const third = await supplierRegistryFor(deps, companyId);
    expect(third).not.toBe(first);
  });

  it('изменение настроек подключения из другого процесса обнаруживается отпечатком', async () => {
    const { companyId, logged } = await setupOwner();
    const deps = { db: ctx.db, suppliers: createFakeRegistry() };
    const first = await supplierRegistryFor(deps, companyId);

    await saveSecretDirect(ctx.db, companyId, logged.user.id, 'rossko', ROSSKO_SECRET);
    // Правка «из другого процесса»: меняем enabled напрямую в БД (без invalidate).
    await ctx.db.insert(supplierConnections).values({
      companyId,
      supplierId: 'rossko',
      enabled: false,
      settings: {},
      updatedAt: new Date(Date.now() + 60_000),
    });

    const second = await supplierRegistryFor(deps, companyId);
    expect(second).not.toBe(first);
    expect(second.get('rossko').status()).toBe('blocked_external');
  });

  it('PATCH поставщика сбрасывает кэш: enabled=false → blocked, enabled=true → ready', async () => {
    const { logged } = await setupOwner();
    await putSupplierSecret(logged, 'rossko', ROSSKO_SECRET);
    expect((await getSuppliers(logged)).find((item) => item.id === 'rossko')?.status).toBe('ready');

    const disabled = await patchSupplier(logged, 'rossko', { enabled: false });
    expect(disabled.statusCode).toBe(200);
    expect((await getSuppliers(logged)).find((item) => item.id === 'rossko')?.status).toBe('blocked_external');

    const enabled = await patchSupplier(logged, 'rossko', { enabled: true });
    expect(enabled.statusCode).toBe(200);
    expect((await getSuppliers(logged)).find((item) => item.id === 'rossko')?.status).toBe('ready');
  });
});

describe('wiring: quotes и overview используют реестр компании', () => {
  it('runQuoteSearch видит РОССКО из сохранённого секрета и сохраняет оффер', async () => {
    const { companyId, logged } = await setupOwner();
    await saveSecretDirect(ctx.db, companyId, logged.user.id, 'rossko', ROSSKO_SECRET);
    initSupplierRuntime({ transport: rosskoSoapTransport });

    const result = await runQuoteSearch(depsFor(ctx.db), {
      companyId,
      userId: logged.user.id,
      input: { article: 'OC47', brand: 'MANN', requestId: randomUUID() },
      canSeePurchasePrice: true,
    });

    const rosskoSource = result.sources.find((source) => source.supplierId === 'rossko');
    expect(rosskoSource?.status).toBe('ready');
    expect(rosskoSource?.offerCount).toBeGreaterThan(0);
    expect(result.offers.some((offer) => offer.supplierId === 'rossko')).toBe(true);
    expect(
      result.offers.some(
        (offer) => offer.supplierId === 'rossko' && offer.article === 'OC47',
      ),
    ).toBe(true);
    // Остальные источники без секретов — честные blocked_external.
    expect(result.status).toBe('partial');
    expect(logged.cookies[`autopartsdemo_session`]).toBeDefined();
  });

  it('overview считает ready-источник из секретов компании', async () => {
    const { logged } = await setupOwner();
    await putSupplierSecret(logged, 'rossko', ROSSKO_SECRET);

    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/overview',
      cookies: logged.cookies,
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { suppliers: { ready: number; blockedExternal: number; error: number } };
    expect(body.suppliers.ready).toBe(1);
    expect(body.suppliers.blockedExternal).toBe(SUPPLIER_IDS.length - 1);
    expect(body.suppliers.error).toBe(0);
  });
});

describe('секреты в реестре', () => {
  it('locked: сохранённый секрет не появляется в результатах поиска/справочнике', async () => {
    const { companyId, logged } = await setupOwner();
    await saveSecretDirect(ctx.db, companyId, logged.user.id, 'rossko', ROSSKO_SECRET);

    const registry = await supplierRegistryFor({ db: ctx.db, suppliers: createFakeRegistry() }, companyId);
    const serialized = JSON.stringify(registry.statuses());
    expect(serialized).not.toContain(ROSSKO_SECRET.key1);
    expect(serialized).not.toContain(ROSSKO_SECRET.key2);
    const items = await getSuppliers(logged);
    expect(JSON.stringify(items)).not.toContain(ROSSKO_SECRET.key2);
  });
});
