/**
 * Сборка реестра поставщиков из переменных окружения.
 *
 * Читаются ТОЛЬКО несекретные значения: флаги включения и несекретный контекст
 * подключения (URL, ID доставки/договора/точки). Ключи, пароли и токены из env
 * не читаются вообще — по контракту каталога секреты поставщиков хранятся
 * зашифрованными в БД (`supplier_connections`), а не в переменных окружения.
 *
 * Следствие: без учётных данных (которые этот модуль принципиально не читает)
 * каждый из десяти источников остаётся `blocked_external`. Флаг
 * `SUPPLIER_<ID>_ENABLED=false` явно выключает источник и тоже даёт
 * `blocked_external` с причиной «отключён», не маскируя это под успех.
 *
 * PartKom (магазин) и PartKom (СТО) входят в SUPPLIER_IDS: их флаги
 * `SUPPLIER_PARTKOM_ENABLED` и `SUPPLIER_PARTKOM_ALT_ENABLED` без учётных
 * данных не делают источники `ready`.
 */

import type {
  IntegrationStatus,
  SupplierAdapter,
  SupplierId,
  SupplierOrderResult,
  SupplierSearchResult,
} from './types';
import { SUPPLIER_IDS } from './types';
import type { HttpTransport } from './http';
import type { SupplierConfigs, SupplierRegistry } from './suppliers/registry';
import {
  createSupplierRegistry,
  createSupplierRegistryFromAdapters,
} from './suppliers/registry';
import type { RosskoConfig } from './suppliers/rossko';
import type { TissConfig } from './suppliers/tiss';
import type { MegarosConfig } from './suppliers/megaros';
import type { ArmtekConfig } from './suppliers/armtek';

/** `SUPPLIER_ROSSKO_ENABLED`, `SUPPLIER_VOSKHOD_ENABLED`, … */
export function supplierEnabledEnvKey(id: SupplierId): string {
  return `SUPPLIER_${id.toUpperCase()}_ENABLED`;
}

export const ENV_ROSSKO_DELIVERY_ID = 'SUPPLIER_ROSSKO_DELIVERY_ID';
export const ENV_ROSSKO_ADDRESS_ID = 'SUPPLIER_ROSSKO_ADDRESS_ID';
export const ENV_TISS_CONTRACT_ID = 'SUPPLIER_TISS_CONTRACT_ID';
export const ENV_TISS_OUTLET_ID = 'SUPPLIER_TISS_OUTLET_ID';
export const ENV_TISS_LEGAL_ORGANIZATION_ID = 'SUPPLIER_TISS_LEGAL_ORGANIZATION_ID';
export const ENV_MEGAROS_ENDPOINT = 'SUPPLIER_MEGAROS_ENDPOINT';
export const ENV_ARMtek_VKORG = 'SUPPLIER_ARMtek_VKORG';
export const ENV_ARMtek_KUNNR_RG = 'SUPPLIER_ARMtek_KUNNR_RG';
export const ENV_ARMtek_KUNNR_ZA = 'SUPPLIER_ARMtek_KUNNR_ZA';
export const ENV_ARMtek_INCOTERMS = 'SUPPLIER_ARMtek_INCOTERMS';
export const ENV_ARMtek_VBELN = 'SUPPLIER_ARMtek_VBELN';
export const ENV_ARMtek_PROGRAM = 'SUPPLIER_ARMtek_PROGRAM';

/**
 * Полный allowlist имён env, которые читает этот модуль. Любое имя здесь —
 * несекретное; секретные суффиксы (KEY/SECRET/PASSWORD/TOKEN/LOGIN) в списке
 * отсутствуют и модулем не читаются.
 */
export const SUPPLIER_ENV_KEYS: readonly string[] = [
  ...SUPPLIER_IDS.map((id) => supplierEnabledEnvKey(id)),
  ENV_ROSSKO_DELIVERY_ID,
  ENV_ROSSKO_ADDRESS_ID,
  ENV_TISS_CONTRACT_ID,
  ENV_TISS_OUTLET_ID,
  ENV_TISS_LEGAL_ORGANIZATION_ID,
  ENV_MEGAROS_ENDPOINT,
  ENV_ARMtek_VKORG,
  ENV_ARMtek_KUNNR_RG,
  ENV_ARMtek_KUNNR_ZA,
  ENV_ARMtek_INCOTERMS,
  ENV_ARMtek_VBELN,
  ENV_ARMtek_PROGRAM,
];

const DISABLED_MISSING = 'SUPPLIER_DISABLED';

function readEnv(
  env: Readonly<Record<string, string | undefined>>,
  key: string,
): string | undefined {
  const value = env[key];
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

/** Отсутствующий или неизвестный флаг не выключает источник молча. */
function supplierEnabled(
  env: Readonly<Record<string, string | undefined>>,
  id: SupplierId,
): boolean {
  const value = readEnv(env, supplierEnabledEnvKey(id))?.toLowerCase();
  if (value === undefined) return true;
  return value !== 'false' && value !== '0' && value !== 'no' && value !== 'off';
}

function rosskoConfigFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): RosskoConfig | undefined {
  const deliveryId = readEnv(env, ENV_ROSSKO_DELIVERY_ID);
  const addressId = readEnv(env, ENV_ROSSKO_ADDRESS_ID);
  if (deliveryId === undefined && addressId === undefined) return undefined;
  return {
    // Ключи из env не читаются: без них адаптер остаётся blocked_external.
    key1: '',
    key2: '',
    deliveryId: deliveryId ?? '',
    ...(addressId === undefined ? {} : { addressId }),
  };
}

function tissConfigFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): TissConfig | undefined {
  const contractId = readEnv(env, ENV_TISS_CONTRACT_ID);
  const outletId = readEnv(env, ENV_TISS_OUTLET_ID);
  const legalOrganizationId = readEnv(env, ENV_TISS_LEGAL_ORGANIZATION_ID);
  if (contractId === undefined && outletId === undefined && legalOrganizationId === undefined) {
    return undefined;
  }
  return {
    // Ключ API TISS из env не читается.
    apiKey: '',
    ...(contractId === undefined ? {} : { contractId }),
    ...(outletId === undefined ? {} : { outletId }),
    ...(legalOrganizationId === undefined ? {} : { legalOrganizationId }),
  };
}

function megarosConfigFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): MegarosConfig | undefined {
  const endpoint = readEnv(env, ENV_MEGAROS_ENDPOINT);
  if (endpoint === undefined) return undefined;
  return {
    endpoint,
    // Логин и MD5 пароля из env не читаются.
    login: '',
    passwordMd5: '',
  };
}

function armtekConfigFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): ArmtekConfig | undefined {
  const vkorg = readEnv(env, ENV_ARMtek_VKORG);
  const kunnrRg = readEnv(env, ENV_ARMtek_KUNNR_RG);
  if (vkorg === undefined && kunnrRg === undefined) return undefined;
  const kunnrZa = readEnv(env, ENV_ARMtek_KUNNR_ZA);
  const incoterms = readEnv(env, ENV_ARMtek_INCOTERMS);
  const vbeln = readEnv(env, ENV_ARMtek_VBELN);
  const program = readEnv(env, ENV_ARMtek_PROGRAM);
  return {
    // Логин и пароль API из env не читаются.
    login: '',
    password: '',
    vkorg: vkorg ?? '',
    kunnrRg: kunnrRg ?? '',
    ...(kunnrZa === undefined ? {} : { kunnrZa }),
    ...(incoterms === undefined ? {} : { incoterms }),
    ...(vbeln === undefined ? {} : { vbeln }),
    ...(program === undefined ? {} : { program }),
  };
}

function configsFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): SupplierConfigs {
  const rossko = rosskoConfigFromEnv(env);
  const tiss = tissConfigFromEnv(env);
  const megaros = megarosConfigFromEnv(env);
  const armtek = armtekConfigFromEnv(env);
  return {
    ...(rossko === undefined ? {} : { rossko }),
    ...(tiss === undefined ? {} : { tiss }),
    ...(megaros === undefined ? {} : { megaros }),
    ...(armtek === undefined ? {} : { armtek }),
  };
}

function disabledAdapter(adapter: SupplierAdapter): SupplierAdapter {
  const reason = `Источник отключён настройкой ${supplierEnabledEnvKey(adapter.id)}.`;
  const blockedSearch = (): SupplierSearchResult => ({
    status: 'blocked_external',
    supplierId: adapter.id,
    reason,
    missing: [DISABLED_MISSING],
  });
  const blockedOrder = (): SupplierOrderResult => ({
    status: 'blocked_external',
    supplierId: adapter.id,
    reason,
    missing: [DISABLED_MISSING],
  });
  return {
    id: adapter.id,
    title: adapter.title,
    capabilities: adapter.capabilities,
    status(): IntegrationStatus {
      return 'blocked_external';
    },
    async searchByArticle(): Promise<SupplierSearchResult> {
      return blockedSearch();
    },
    ...(adapter.submitOrder === undefined
      ? {}
      : {
          async submitOrder(): Promise<SupplierOrderResult> {
            return blockedOrder();
          },
        }),
  };
}

/**
 * Собирает `SupplierRegistry` из env. Без учётных данных (которые модуль не
 * читает) все десять источников `blocked_external`; `transport` можно передать
 * заранее — он не делает источник ready сам по себе.
 *
 * `liveConfigs` — явные конфиги живого режима (`live-credentials.ts`). Они
 * передаются аргументом, а не читаются из env, поэтому контракт «секреты из
 * env этот модуль не читает» не меняется: без аргумента поведение прежнее.
 */
export function createSupplierRegistryFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  transport?: HttpTransport,
  liveConfigs?: SupplierConfigs,
): SupplierRegistry {
  const configured = createSupplierRegistry({
    configs: { ...configsFromEnv(env), ...(liveConfigs ?? {}) },
    transport,
  });
  const adapters = {} as Record<SupplierId, SupplierAdapter>;
  for (const id of SUPPLIER_IDS) {
    const adapter = configured.adapters[id];
    adapters[id] = supplierEnabled(env, id) ? adapter : disabledAdapter(adapter);
  }
  return createSupplierRegistryFromAdapters(adapters);
}
