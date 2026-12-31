import { describe, expect, it } from 'vitest';

import {
  LIVE_ALLOW_ORDERS_ENV,
  LIVE_MODE_ENV,
  liveModeEnabled,
  readLiveCredentials,
  readOnlyRegistry,
} from './live-credentials';
import { createSupplierRegistryFromEnv } from './supplier-registry-env';
import { createSupplierRegistry } from './suppliers/registry';
import type { HttpTransport } from './http';

const SECRETS = {
  FAPI_API_KEY: 'fapi-secret-value',
  SUPPLIER_ROSSKO_KEY1: 'rossko-key-1',
  SUPPLIER_ROSSKO_KEY2: 'rossko-key-2',
  SUPPLIER_ROSSKO_DELIVERY_ID: '77',
  SUPPLIER_TISS_API_KEY: 'tiss-key',
  SUPPLIER_TISS_CONTRACT_ID: 'contract-1',
  SUPPLIER_TISS_OUTLET_ID: 'outlet-1',
  SUPPLIER_FORUM_LOGIN: 'forum-login',
  SUPPLIER_FORUM_PASSWORD: 'forum-password',
  SUPPLIER_UNICON_API_KEY: 'unicon-key',
  SUPPLIER_ATRUST_TOKEN: 'atrust-token',
  SUPPLIER_VOSKHOD_API_KEY: 'voskhod-key',
} as const;

const SECRET_VALUES = Object.values(SECRETS);

/** Транспорт-заглушка: сеть не нужна, запрос сразу возвращает сетевую ошибку. */
const STUB_TRANSPORT: HttpTransport = {
  async request() {
    return {
      status: 'error',
      error: { code: 'network', message: 'тестовая сеть отключена', retryable: false },
    };
  },
};

function liveEnv(extra: Record<string, string> = {}): Record<string, string> {
  return { [LIVE_MODE_ENV]: '1', ...SECRETS, ...extra };
}

describe('liveModeEnabled', () => {
  it('включается только явными значениями 1/true/yes/on', () => {
    expect(liveModeEnabled({})).toBe(false);
    expect(liveModeEnabled({ [LIVE_MODE_ENV]: '0' })).toBe(false);
    expect(liveModeEnabled({ [LIVE_MODE_ENV]: 'нет' })).toBe(false);
    expect(liveModeEnabled({ [LIVE_MODE_ENV]: ' 1 ' })).toBe(true);
    expect(liveModeEnabled({ [LIVE_MODE_ENV]: 'TRUE' })).toBe(true);
  });
});

describe('readLiveCredentials', () => {
  it('без флага не читает секреты и возвращает null', () => {
    expect(readLiveCredentials({ ...SECRETS })).toBeNull();
    expect(readLiveCredentials({})).toBeNull();
  });

  it('в production живые секреты не читаются, даже при включённом флаге', () => {
    expect(readLiveCredentials({ ...liveEnv() }, 'production')).toBeNull();
  });

  it('собирает конфиги источников из allowlist и отдаёт только имена переменных', () => {
    const credentials = readLiveCredentials(liveEnv());

    expect(credentials).not.toBeNull();
    const live = credentials as NonNullable<typeof credentials>;

    expect(live.suppliers.rossko).toEqual({
      key1: 'rossko-key-1',
      key2: 'rossko-key-2',
      deliveryId: '77',
    });
    expect(live.suppliers.tiss).toEqual({
      apiKey: 'tiss-key',
      contractId: 'contract-1',
      outletId: 'outlet-1',
    });
    expect(live.suppliers.forum).toEqual({ login: 'forum-login', password: 'forum-password' });
    expect(live.suppliers.unicon?.apiKey).toBe('unicon-key');
    expect(live.suppliers.atrust?.token).toBe('atrust-token');
    expect(live.suppliers.voskhod?.apiKey).toBe('voskhod-key');
    expect(live.fapi?.apiKey).toBe('fapi-secret-value');

    // Диагностика отдаёт имена, а не значения: ни один секрет не попадает в список.
    expect(live.present).toEqual(
      expect.arrayContaining(Object.keys(SECRETS)),
    );
    for (const value of SECRET_VALUES) {
      expect(live.present).not.toContain(value);
    }
  });

  it('не создаёт половинчатый конфиг: без KEY2 источник остаётся без конфига', () => {
    const credentials = readLiveCredentials({
      [LIVE_MODE_ENV]: '1',
      SUPPLIER_ROSSKO_KEY1: 'only-first-key',
    });

    const live = credentials as NonNullable<typeof credentials>;
    expect(live.suppliers.rossko).toBeUndefined();
    expect(live.present).toEqual(['SUPPLIER_ROSSKO_KEY1']);
  });

  it('заказы поставщику запрещены по умолчанию и разрешаются только явным флагом', () => {
    const readOnly = readLiveCredentials(liveEnv()) as NonNullable<ReturnType<typeof readLiveCredentials>>;
    expect(readOnly.allowOrders).toBe(false);

    const allowed = readLiveCredentials(
      liveEnv({ [LIVE_ALLOW_ORDERS_ENV]: '1' }),
    ) as NonNullable<ReturnType<typeof readLiveCredentials>>;
    expect(allowed.allowOrders).toBe(true);
  });

  it('Мегарос без адреса эндпоинта не включается', () => {
    const credentials = readLiveCredentials({
      [LIVE_MODE_ENV]: '1',
      SUPPLIER_MEGAROS_LOGIN: 'login',
      SUPPLIER_MEGAROS_PASSWORD_MD5: 'md5',
    }) as NonNullable<ReturnType<typeof readLiveCredentials>>;

    expect(credentials.suppliers.megaros).toBeUndefined();
  });
});

describe('createSupplierRegistryFromEnv + живые конфиги', () => {
  it('без явных конфигов секреты из env не включают источник', () => {
    const registry = createSupplierRegistryFromEnv(
      { SUPPLIER_ROSSKO_KEY1: 'a', SUPPLIER_ROSSKO_KEY2: 'b', SUPPLIER_ROSSKO_DELIVERY_ID: '1' },
      STUB_TRANSPORT,
    );
    expect(registry.get('rossko').status()).toBe('blocked_external');
  });

  it('явные живые конфиги включают источник, реестр остаётся единым для всех десяти', () => {
    const credentials = readLiveCredentials(liveEnv()) as NonNullable<
      ReturnType<typeof readLiveCredentials>
    >;
    const registry = createSupplierRegistryFromEnv(
      { SUPPLIER_ROSSKO_DELIVERY_ID: '1' },
      STUB_TRANSPORT,
      credentials.suppliers,
    );

    expect(registry.get('rossko').status()).toBe('ready');
    expect(registry.ids).toHaveLength(10);
    // PartKom (магазин и СТО) есть в реестре, но живых конфигов для него нет.
    expect(registry.get('partkom').status()).toBe('blocked_external');
    expect(registry.get('partkom_alt').status()).toBe('blocked_external');
  });
});

describe('readOnlyRegistry', () => {
  function registry() {
    return createSupplierRegistry({
      configs: {
        rossko: { key1: 'k1', key2: 'k2', deliveryId: '' },
      },
      transport: STUB_TRANSPORT,
    });
  }

  it('поиск и статус проксируются, возможности заказа выключаются', async () => {
    const original = registry();
    const readOnly = readOnlyRegistry(original);

    expect(readOnly.get('rossko').status()).toBe(original.get('rossko').status());
    expect(readOnly.get('rossko').capabilities.submitOrder).toBe(false);

    const result = await readOnly.get('rossko').searchByArticle({ article: 'W71275' });
    expect(result.status).toBe('error');
  });

  it('отправка заказа поставщику блокируется с явной причиной', async () => {
    const readOnly = readOnlyRegistry(registry());

    const result = await readOnly.get('rossko').submitOrder?.({
      requestId: '00000000-0000-4000-8000-000000000000',
      contact: { name: 'Тест', phone: '+70000000001' },
      lines: [],
    });

    expect(result).toEqual({
      status: 'blocked_external',
      supplierId: 'rossko',
      reason: expect.stringContaining('только чтение') as unknown as string,
      missing: [LIVE_ALLOW_ORDERS_ENV],
    });
  });

  it('контекст окна не обещает отправку, пока заказы запрещены', async () => {
    const readOnly = readOnlyRegistry(registry());

    const context = await readOnly.get('rossko').loadOrderContext?.();

    expect(context?.capabilities.submitOrder).toBe(false);
    expect(context?.warnings.join(' ')).toContain('только чтение');
  });
});
