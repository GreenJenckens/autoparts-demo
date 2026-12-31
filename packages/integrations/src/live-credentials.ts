/**
 * Живые учётные данные внешних источников — только для локальной отладки и
 * приёмки на реальных ответах поставщиков.
 *
 * Правила, которые этот модуль обязан соблюдать:
 * - секреты читаются только при явном флаге `LIVE_MODE=1` и только вне
 *   production: в production секреты из окружения не читаются вообще;
 * - наружу не отдаётся ни одного значения: `present` содержит имена
 *   заполненных переменных, а конфиги уходят прямо в адаптеры;
 * - живой режим по умолчанию read-only: отправка заказов поставщику
 *   заблокирована, пока явно не задан `LIVE_ALLOW_ORDERS=1`;
 * - отсутствие любой обязательной части не создаёт «полуконфиг»: адаптер
 *   остаётся `blocked_external`, а не падает и не выдаёт пустой успех.
 *
 * Штатный путь секретов — зашифрованное хранилище настроек (QD-7); live-режим
 * нужен, чтобы проверить адаптеры на реальных ответах до его появления.
 */

import type { FapiConfig } from './fapi/client';
import type {
  SupplierAdapter,
  SupplierId,
  SupplierOrderBlocked,
  SupplierOrderContext,
  SupplierOrderResult,
} from './types';
import { SUPPLIER_IDS } from './types';
import type { SupplierConfigs, SupplierRegistry } from './suppliers/registry';
import { createSupplierRegistryFromAdapters } from './suppliers/registry';

export const LIVE_MODE_ENV = 'LIVE_MODE';
export const LIVE_ALLOW_ORDERS_ENV = 'LIVE_ALLOW_ORDERS';

/**
 * Полный allowlist env-имён живого режима. Значения читаются только здесь и
 * никогда не попадают в логи, в ответы API или в отчёты.
 */
export const LIVE_ENV_NAMES: readonly string[] = [
  // FAPI (каталог аналогов)
  'FAPI_API_KEY',
  'FAPI_LICENSE_EXPIRES_AT',
  // РОССКО
  'SUPPLIER_ROSSKO_KEY1',
  'SUPPLIER_ROSSKO_KEY2',
  'SUPPLIER_ROSSKO_DELIVERY_ID',
  'SUPPLIER_ROSSKO_ADDRESS_ID',
  // TISS
  'SUPPLIER_TISS_API_KEY',
  'SUPPLIER_TISS_CONTRACT_ID',
  'SUPPLIER_TISS_OUTLET_ID',
  'SUPPLIER_TISS_LEGAL_ORGANIZATION_ID',
  // Форум-Авто
  'SUPPLIER_FORUM_LOGIN',
  'SUPPLIER_FORUM_PASSWORD',
  // Юником
  'SUPPLIER_UNICON_API_KEY',
  'SUPPLIER_UNICON_LOGIN',
  'SUPPLIER_UNICON_PASSWORD',
  // А-Траст
  'SUPPLIER_ATRUST_TOKEN',
  // Восход-Авто
  'SUPPLIER_VOSKHOD_API_KEY',
  // Мегарос
  'SUPPLIER_MEGAROS_ENDPOINT',
  'SUPPLIER_MEGAROS_LOGIN',
  'SUPPLIER_MEGAROS_PASSWORD_MD5',
  // АРМТЕК: Basic-авторизация плюс несекретный контекст клиента
  'SUPPLIER_ARMtek_LOGIN',
  'SUPPLIER_ARMtek_PASSWORD',
  'SUPPLIER_ARMtek_VKORG',
  'SUPPLIER_ARMtek_KUNNR_RG',
  'SUPPLIER_ARMtek_KUNNR_ZA',
  'SUPPLIER_ARMtek_INCOTERMS',
  'SUPPLIER_ARMtek_VBELN',
  'SUPPLIER_ARMtek_PROGRAM',
];

const LIVE_ORDER_BLOCKED_REASON =
  'Живой режим включает только чтение: отправка заказов поставщику заблокирована.';

export interface LiveCredentials {
  /** Ключ FAPI; отсутствует, если он не задан. */
  readonly fapi?: FapiConfig;
  /** Готовые конфиги только для тех источников, чьи обязательные ключи заполнены. */
  readonly suppliers: SupplierConfigs;
  /** Разрешена ли отправка заказов поставщику (по умолчанию нет). */
  readonly allowOrders: boolean;
  /** Имена заполненных переменных — без значений: для диагностики и логов. */
  readonly present: readonly string[];
}

function readEnv(
  env: Readonly<Record<string, string | undefined>>,
  key: string,
): string | undefined {
  const value = env[key];
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function truthy(value: string | undefined): boolean {
  if (value === undefined) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on';
}

/** Флаг живого режима: значение `1/true/yes/on`, регистр и пробелы не значимы. */
export function liveModeEnabled(env: Readonly<Record<string, string | undefined>>): boolean {
  return truthy(readEnv(env, LIVE_MODE_ENV));
}

function rosskoFromEnv(env: Readonly<Record<string, string | undefined>>): SupplierConfigs['rossko'] {
  const key1 = readEnv(env, 'SUPPLIER_ROSSKO_KEY1');
  const key2 = readEnv(env, 'SUPPLIER_ROSSKO_KEY2');
  // Способ получения обязателен: без него поиск ROSSKO не выполняется
  // (адаптер вернул бы not_configured), поэтому конфиг не собирается.
  const deliveryId = readEnv(env, 'SUPPLIER_ROSSKO_DELIVERY_ID');
  if (key1 === undefined || key2 === undefined || deliveryId === undefined) return undefined;
  const addressId = readEnv(env, 'SUPPLIER_ROSSKO_ADDRESS_ID');
  return {
    key1,
    key2,
    deliveryId,
    ...(addressId === undefined ? {} : { addressId }),
  };
}

function tissFromEnv(env: Readonly<Record<string, string | undefined>>): SupplierConfigs['tiss'] {
  const apiKey = readEnv(env, 'SUPPLIER_TISS_API_KEY');
  const contractId = readEnv(env, 'SUPPLIER_TISS_CONTRACT_ID');
  // Договор и торговая точка — обязательный контекст поиска TISS.
  const outletId = readEnv(env, 'SUPPLIER_TISS_OUTLET_ID');
  if (apiKey === undefined || contractId === undefined || outletId === undefined) return undefined;
  const legalOrganizationId = readEnv(env, 'SUPPLIER_TISS_LEGAL_ORGANIZATION_ID');
  return {
    apiKey,
    contractId,
    outletId,
    ...(legalOrganizationId === undefined ? {} : { legalOrganizationId }),
  };
}

function forumFromEnv(env: Readonly<Record<string, string | undefined>>): SupplierConfigs['forum'] {
  const login = readEnv(env, 'SUPPLIER_FORUM_LOGIN');
  const password = readEnv(env, 'SUPPLIER_FORUM_PASSWORD');
  if (login === undefined || password === undefined) return undefined;
  return { login, password };
}

function uniconFromEnv(env: Readonly<Record<string, string | undefined>>): SupplierConfigs['unicon'] {
  const apiKey = readEnv(env, 'SUPPLIER_UNICON_API_KEY');
  if (apiKey !== undefined) return { apiKey };
  const login = readEnv(env, 'SUPPLIER_UNICON_LOGIN');
  const password = readEnv(env, 'SUPPLIER_UNICON_PASSWORD');
  if (login === undefined || password === undefined) return undefined;
  return { login, password };
}

function atrustFromEnv(env: Readonly<Record<string, string | undefined>>): SupplierConfigs['atrust'] {
  const token = readEnv(env, 'SUPPLIER_ATRUST_TOKEN');
  return token === undefined ? undefined : { token };
}

function voskhodFromEnv(env: Readonly<Record<string, string | undefined>>): SupplierConfigs['voskhod'] {
  const apiKey = readEnv(env, 'SUPPLIER_VOSKHOD_API_KEY');
  return apiKey === undefined ? undefined : { apiKey };
}

function megarosFromEnv(env: Readonly<Record<string, string | undefined>>): SupplierConfigs['megaros'] {
  const endpoint = readEnv(env, 'SUPPLIER_MEGAROS_ENDPOINT');
  const login = readEnv(env, 'SUPPLIER_MEGAROS_LOGIN');
  const passwordMd5 = readEnv(env, 'SUPPLIER_MEGAROS_PASSWORD_MD5');
  if (endpoint === undefined || login === undefined || passwordMd5 === undefined) return undefined;
  return { endpoint, login, passwordMd5 };
}

function armtekFromEnv(env: Readonly<Record<string, string | undefined>>): SupplierConfigs['armtek'] {
  const login = readEnv(env, 'SUPPLIER_ARMtek_LOGIN');
  const password = readEnv(env, 'SUPPLIER_ARMtek_PASSWORD');
  const vkorg = readEnv(env, 'SUPPLIER_ARMtek_VKORG');
  const kunnrRg = readEnv(env, 'SUPPLIER_ARMtek_KUNNR_RG');
  if (
    login === undefined ||
    password === undefined ||
    vkorg === undefined ||
    kunnrRg === undefined
  ) {
    return undefined;
  }
  const kunnrZa = readEnv(env, 'SUPPLIER_ARMtek_KUNNR_ZA');
  const incoterms = readEnv(env, 'SUPPLIER_ARMtek_INCOTERMS');
  const vbeln = readEnv(env, 'SUPPLIER_ARMtek_VBELN');
  const program = readEnv(env, 'SUPPLIER_ARMtek_PROGRAM');
  return {
    login,
    password,
    vkorg,
    kunnrRg,
    ...(kunnrZa === undefined ? {} : { kunnrZa }),
    ...(incoterms === undefined ? {} : { incoterms }),
    ...(vbeln === undefined ? {} : { vbeln }),
    ...(program === undefined ? {} : { program }),
  };
}

function fapiFromEnv(env: Readonly<Record<string, string | undefined>>): FapiConfig | undefined {
  const apiKey = readEnv(env, 'FAPI_API_KEY');
  if (apiKey === undefined) return undefined;
  const licenseExpiresAt = readEnv(env, 'FAPI_LICENSE_EXPIRES_AT');
  return { apiKey, ...(licenseExpiresAt === undefined ? {} : { licenseExpiresAt }) };
}

/**
 * Читает живые учётные данные. Возвращает `null`, если режим выключен или
 * окружение — production; в этом случае значения секретов не читаются вовсе.
 */
export function readLiveCredentials(
  env: Readonly<Record<string, string | undefined>>,
  nodeEnv: string | undefined = env.NODE_ENV,
): LiveCredentials | null {
  if (!liveModeEnabled(env)) return null;
  // В production секреты из окружения не читаются — штатный путь только через
  // зашифрованное хранилище настроек.
  if ((nodeEnv ?? 'development') === 'production') return null;

  const rossko = rosskoFromEnv(env);
  const voskhod = voskhodFromEnv(env);
  const unicon = uniconFromEnv(env);
  const forum = forumFromEnv(env);
  const atrust = atrustFromEnv(env);
  const tiss = tissFromEnv(env);
  const megaros = megarosFromEnv(env);
  const armtek = armtekFromEnv(env);
  const suppliers: SupplierConfigs = {
    ...(rossko === undefined ? {} : { rossko }),
    ...(voskhod === undefined ? {} : { voskhod }),
    ...(unicon === undefined ? {} : { unicon }),
    ...(forum === undefined ? {} : { forum }),
    ...(atrust === undefined ? {} : { atrust }),
    ...(tiss === undefined ? {} : { tiss }),
    ...(megaros === undefined ? {} : { megaros }),
    ...(armtek === undefined ? {} : { armtek }),
  };
  const fapi = fapiFromEnv(env);

  return {
    ...(fapi === undefined ? {} : { fapi }),
    suppliers,
    allowOrders: truthy(readEnv(env, LIVE_ALLOW_ORDERS_ENV)),
    present: LIVE_ENV_NAMES.filter((name) => readEnv(env, name) !== undefined),
  };
}

function blockedOrder(supplierId: SupplierId): SupplierOrderBlocked {
  return {
    status: 'blocked_external',
    supplierId,
    reason: LIVE_ORDER_BLOCKED_REASON,
    missing: [LIVE_ALLOW_ORDERS_ENV],
  };
}

/**
 * Обёртка реестра для живого режима: поиск идёт к реальным источникам, а
 * отправка заказа поставщику остаётся заблокированной, пока заказы не разрешены
 * явно. `capabilities.submitOrder` тоже выключается, чтобы UI не предлагал
 * действие, которое всё равно будет отклонено.
 */
export function readOnlyRegistry(registry: SupplierRegistry): SupplierRegistry {
  const adapters = {} as Record<SupplierId, SupplierAdapter>;
  for (const id of SUPPLIER_IDS) {
    const adapter = registry.adapters[id];
    adapters[id] = {
      id: adapter.id,
      title: adapter.title,
      capabilities: { ...adapter.capabilities, submitOrder: false },
      status: () => adapter.status(),
      searchByArticle: (input) => adapter.searchByArticle(input),
      ...(adapter.orderAccountScope?{orderAccountScope:()=>adapter.orderAccountScope!()}:{}),
      ...(adapter.checkMegarosHistory?{checkMegarosHistory:(q:Parameters<NonNullable<SupplierAdapter['checkMegarosHistory']>>[0])=>adapter.checkMegarosHistory!(q)}:{}),
      ...(adapter.loadOrderContext === undefined
        ? {}
        : {
            loadOrderContext: async (q): Promise<SupplierOrderContext> => {
              const context = await adapter.loadOrderContext?.(q);
              if (context === undefined) throw new Error('no context');
              // Контекст приходит из кабинета поставщика и объявляет отправку
              // доступной: в режиме «только чтение» это неправда, поэтому
              // выключаем возможность и объясняем причину в окне заказа.
              return {
                ...context,
                capabilities: { ...context.capabilities, submitOrder: false },
                warnings: [...context.warnings, LIVE_ORDER_BLOCKED_REASON],
              };
            },
          }),
      ...(adapter.submitOrder === undefined
        ? {}
        : {
            submitOrder: async (): Promise<SupplierOrderResult> => blockedOrder(adapter.id),
          }),
    };
  }
  return createSupplierRegistryFromAdapters(adapters);
}
