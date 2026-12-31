/**
 * Тесты env-сборки реестра (plan C5, task-13).
 * Модуль обязан читать только несекретные переменные, не логировать секреты и
 * оставлять все источники blocked_external без учётных данных.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SupplierId, SupplierSearchResult } from './types';
import { SUPPLIER_IDS } from './types';
import type { SupplierRegistry } from './suppliers/registry';
import { createFakeTransport } from './test-support/fake';
import {
  ENV_MEGAROS_ENDPOINT,
  ENV_ROSSKO_DELIVERY_ID,
  SUPPLIER_ENV_KEYS,
  createSupplierRegistryFromEnv,
  supplierEnabledEnvKey,
} from './supplier-registry-env';

type Env = Record<string, string | undefined>;

const SECRETS: Env = {
  SUPPLIER_ROSSKO_KEY1: 'super-secret-key1-value',
  SUPPLIER_ROSSKO_KEY2: 'super-secret-key2-value',
  SUPPLIER_VOSKHOD_API_KEY: 'super-secret-voskhod',
  SUPPLIER_UNICOM_PASSWORD: 'super-secret-unicom-password',
  SUPPLIER_FORUM_AUTO_PASSWORD: 'super-secret-forum-password',
  SUPPLIER_A_TRUST_TOKEN: 'super-secret-atrust-token',
  SUPPLIER_TISS_API_KEY: 'super-secret-tiss',
  SUPPLIER_MEGAROS_PASSWORD_MD5: 'super-secret-megaros-md5',
  FAPI_API_KEY: 'super-secret-fapi',
  SUPPLIER_CREDENTIALS_KEY: 'super-secret-credentials-key',
};

function allSecretValues(): string[] {
  return Object.values(SECRETS).filter((value): value is string => value !== undefined);
}

async function search(
  registry: SupplierRegistry,
  id: SupplierId,
): Promise<SupplierSearchResult> {
  return registry.get(id).searchByArticle({ article: 'OC47', brand: 'MANN' });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('createSupplierRegistryFromEnv: базовое поведение', () => {
  it('без переменных окружения все десять источников blocked_external', async () => {
    const registry = createSupplierRegistryFromEnv({});
    expect(registry.ids).toEqual(SUPPLIER_IDS);
    for (const id of SUPPLIER_IDS) {
      expect(registry.get(id).status()).toBe('blocked_external');
      const result = await search(registry, id);
      expect(result.status).toBe('blocked_external');
      if (result.status === 'blocked_external') {
        expect(result.missing.length).toBeGreaterThan(0);
        expect(result.reason.length).toBeGreaterThan(0);
      }
      expect(result).not.toHaveProperty('offers');
    }
  });

  it('PartKom (магазин и СТО) в реестре; флаг без учётных данных не делает ready', async () => {
    const registry = createSupplierRegistryFromEnv({
      SUPPLIER_PARTKOM_ENABLED: 'true',
      SUPPLIER_PARTKOM_ALT_ENABLED: 'true',
    });
    expect(registry.ids).toHaveLength(10);
    expect(registry.ids).toEqual(expect.arrayContaining(['partkom', 'partkom_alt']));
    expect(registry.has('partkom')).toBe(true);
    expect(registry.has('partkom_alt')).toBe(true);
    for (const id of ['partkom', 'partkom_alt'] as const) {
      expect(registry.get(id).status()).toBe('blocked_external');
      const result = await search(registry, id);
      expect(result.status).toBe('blocked_external');
      if (result.status === 'blocked_external') {
        expect(result.missing.length).toBeGreaterThan(0);
        expect(result.reason.length).toBeGreaterThan(0);
      }
      expect(result).not.toHaveProperty('offers');
    }
  });

  it('неизвестные переменные игнорируются и не расширяют реестр', () => {
    const registry = createSupplierRegistryFromEnv({
      SUPPLIER_UNKNOWN_ENABLED: 'true',
      UNRELATED: 'x',
    });
    expect(Object.keys(registry.adapters)).toEqual([...SUPPLIER_IDS]);
    expect(Object.values(registry.statuses()).every((status) => status === 'blocked_external')).toBe(true);
  });

  it('транспорт можно передать заранее: без ключей источник всё равно blocked и сеть не вызывается', async () => {
    const { transport, calls } = createFakeTransport(() => {
      throw new Error('сеть не должна вызываться без учётных данных');
    });
    const registry = createSupplierRegistryFromEnv({}, transport);
    for (const id of SUPPLIER_IDS) {
      expect(registry.get(id).status()).toBe('blocked_external');
      const result = await search(registry, id);
      expect(result.status).toBe('blocked_external');
    }
    expect(calls).toHaveLength(0);
  });
});

describe('createSupplierRegistryFromEnv: секреты', () => {
  it('секретные переменные не читаются вообще (allowlist обращений)', () => {
    const accessed: string[] = [];
    const env = new Proxy<Env>(
      { ...SECRETS },
      {
        get(target, property): string | undefined {
          if (typeof property === 'string') accessed.push(property);
          return Reflect.get(target, property) as string | undefined;
        },
      },
    );

    createSupplierRegistryFromEnv(env);

    const allowed = new Set(SUPPLIER_ENV_KEYS);
    expect(accessed.length).toBeGreaterThan(0);
    for (const key of accessed) {
      expect(allowed.has(key)).toBe(true);
      expect(key).not.toMatch(/KEY|SECRET|PASSWORD|TOKEN|LOGIN/u);
    }
    for (const key of Object.keys(SECRETS)) expect(accessed).not.toContain(key);
  });

  it('секреты не попадают в статусы и результаты поиска', async () => {
    const registry = createSupplierRegistryFromEnv({ ...SECRETS });
    const statuses = JSON.stringify(registry.statuses());
    const results: unknown[] = [];
    for (const id of SUPPLIER_IDS) results.push(await search(registry, id));
    const serialized = `${statuses}${JSON.stringify(results)}`;
    for (const secret of allSecretValues()) expect(serialized).not.toContain(secret);
    for (const id of SUPPLIER_IDS) expect(registry.get(id).status()).toBe('blocked_external');
  });

  it('секреты не логируются', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    const registry = createSupplierRegistryFromEnv({ ...SECRETS });
    for (const id of SUPPLIER_IDS) await search(registry, id);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});

describe('createSupplierRegistryFromEnv: несекретные флаги', () => {
  it('SUPPLIER_<ID>_ENABLED=false явно выключает источник с причиной «отключён»', async () => {
    const registry = createSupplierRegistryFromEnv({ [supplierEnabledEnvKey('rossko')]: 'false' });
    expect(supplierEnabledEnvKey('rossko')).toBe('SUPPLIER_ROSSKO_ENABLED');

    const rossko = await search(registry, 'rossko');
    expect(rossko.status).toBe('blocked_external');
    if (rossko.status === 'blocked_external') {
      expect(rossko.reason).toContain('отключён');
      expect(rossko.missing).toEqual(['SUPPLIER_DISABLED']);
    }

    // Остальные источники блокируются отсутствием учётных данных, а не флагом.
    const voskhod = await search(registry, 'voskhod');
    expect(voskhod.status).toBe('blocked_external');
    if (voskhod.status === 'blocked_external') {
      expect(voskhod.reason).not.toContain('отключён');
      expect(voskhod.missing).not.toEqual(['SUPPLIER_DISABLED']);
    }
  });

  it('false-подобные значения флага (0/no/off) тоже выключают источник', async () => {
    for (const value of ['0', 'no', 'off', 'FALSE']) {
      const registry = createSupplierRegistryFromEnv({ SUPPLIER_VOSKHOD_ENABLED: value });
      const result = await search(registry, 'voskhod');
      expect(result.status).toBe('blocked_external');
      if (result.status === 'blocked_external') {
        expect(result.missing).toEqual(['SUPPLIER_DISABLED']);
      }
    }
  });

  it('включённый флаг без учётных данных не делает источник ready', async () => {
    const registry = createSupplierRegistryFromEnv({
      SUPPLIER_ROSSKO_ENABLED: 'true',
      SUPPLIER_VOSKHOD_ENABLED: '1',
      SUPPLIER_TISS_ENABLED: 'yes',
    });
    for (const id of ['rossko', 'voskhod', 'tiss'] as const) {
      expect(registry.get(id).status()).toBe('blocked_external');
    }
  });

  it('несекретный адрес Мегарос читается и попадает в missing без ошибки адреса', async () => {
    const registry = createSupplierRegistryFromEnv({
      [ENV_MEGAROS_ENDPOINT]: 'shop.public.api.abcp.ru',
    });
    const result = await search(registry, 'megaros');
    expect(result.status).toBe('blocked_external');
    if (result.status === 'blocked_external') {
      expect(result.missing).toContain('MEGAROS_LOGIN');
      expect(result.missing).toContain('MEGAROS_PASSWORD_MD5');
      expect(result.missing).not.toContain('MEGAROS_ENDPOINT');
    }
  });

  it('несекретный delivery_id РОССКО читается, ключи по-прежнему отсутствуют', async () => {
    const accessed: string[] = [];
    const env = new Proxy<Env>(
      { [ENV_ROSSKO_DELIVERY_ID]: '42' },
      {
        get(target, property): string | undefined {
          if (typeof property === 'string') accessed.push(property);
          return Reflect.get(target, property) as string | undefined;
        },
      },
    );
    const registry = createSupplierRegistryFromEnv(env);
    expect(accessed).toContain(ENV_ROSSKO_DELIVERY_ID);
    const result = await search(registry, 'rossko');
    expect(result.status).toBe('blocked_external');
    if (result.status === 'blocked_external') {
      expect(result.missing).toContain('ROSSKO_KEY1');
      expect(result.missing).toContain('ROSSKO_KEY2');
    }
  });

  it('allowlist env содержит только несекретные имена и все 10 флагов', () => {
    expect(SUPPLIER_ENV_KEYS).toHaveLength(22);
    for (const id of SUPPLIER_IDS) {
      expect(SUPPLIER_ENV_KEYS).toContain(supplierEnabledEnvKey(id));
    }
    for (const key of SUPPLIER_ENV_KEYS) {
      expect(key).toMatch(/^SUPPLIER_[A-Z0-9_a-z]+$/u);
      expect(key).not.toMatch(/KEY|SECRET|PASSWORD|TOKEN|LOGIN/u);
    }
  });

  it('статусы сериализуются как простые значения без функций и секретов', () => {
    const registry = createSupplierRegistryFromEnv({ ...SECRETS });
    const statuses = registry.statuses();
    expect(JSON.parse(JSON.stringify(statuses))).toEqual(statuses);
    expect(Object.values(statuses)).toEqual(SUPPLIER_IDS.map(() => 'blocked_external'));
  });
});
