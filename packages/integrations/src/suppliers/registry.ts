/**
 * Реестр адаптеров поставщиков: ровно семь активных источников среза 1.
 * PartKom отложен (ТЗ раздел 9, D-056) и умышленно отсутствует: его ID не
 * проходит проверку `get()`, чтобы будущий код не включал источник по ошибке.
 */

import type { IntegrationStatus, SupplierAdapter, SupplierId } from '../types';
import { SUPPLIER_IDS } from '../types';
import type { HttpTransport } from '../http';
import type { SupplierAdapterOptions } from './shared';
import { createRosskoAdapter, type RosskoConfig } from './rossko';
import { createVoskhodAdapter, type VoskhodConfig } from './voskhod';
import { createUniconAdapter, type UniconConfig } from './unicon';
import { createForumAdapter, type ForumConfig } from './forum';
import { createATrustAdapter, type ATrustConfig } from './atrust';
import { createTissAdapter, type TissConfig } from './tiss';
import { createMegarosAdapter, type MegarosConfig } from './megaros';
import { createArmtekAdapter, type ArmtekConfig } from './armtek';
import { createPartkomAdapter, type PartkomConfig } from './partkom';

export interface SupplierConfigs {
  readonly rossko?: RosskoConfig;
  readonly voskhod?: VoskhodConfig;
  readonly unicon?: UniconConfig;
  readonly forum?: ForumConfig;
  readonly atrust?: ATrustConfig;
  readonly tiss?: TissConfig;
  readonly megaros?: MegarosConfig;
  readonly armtek?: ArmtekConfig;
  readonly partkom?: PartkomConfig;
  readonly partkomAlt?: PartkomConfig;
}

export interface SupplierRegistryOptions {
  readonly configs?: SupplierConfigs;
  readonly transport?: HttpTransport;
  readonly timeoutMs?: number;
  readonly now?: () => Date;
}

export interface SupplierRegistry {
  /** Порядок из ТЗ; ровно семь элементов. */
  readonly ids: readonly SupplierId[];
  readonly adapters: Readonly<Record<SupplierId, SupplierAdapter>>;
  get(id: string): SupplierAdapter;
  has(id: string): boolean;
  list(): readonly SupplierAdapter[];
  statuses(): Readonly<Record<SupplierId, IntegrationStatus>>;
}

/**
 * Собирает `SupplierRegistry` из готовой карты адаптеров. Единственная
 * реализация реестра: её переиспользуют production-сборка, env-сборка и
 * тестовые фикстуры, чтобы поведение `get/has/list/statuses` не расходилось.
 */
export function createSupplierRegistryFromAdapters(
  adapters: Readonly<Record<SupplierId, SupplierAdapter>>,
): SupplierRegistry {
  return {
    ids: SUPPLIER_IDS,
    adapters,
    has(id: string): boolean {
      return (SUPPLIER_IDS as readonly string[]).includes(id);
    },
    get(id: string): SupplierAdapter {
      if (!(SUPPLIER_IDS as readonly string[]).includes(id)) {
        throw new Error(`Неизвестный поставщик: ${id}. Активны только: ${SUPPLIER_IDS.join(', ')}.`);
      }
      return adapters[id as SupplierId];
    },
    list(): readonly SupplierAdapter[] {
      return SUPPLIER_IDS.map((id) => adapters[id]);
    },
    statuses(): Readonly<Record<SupplierId, IntegrationStatus>> {
      const result = {} as Record<SupplierId, IntegrationStatus>;
      for (const id of SUPPLIER_IDS) result[id] = adapters[id].status();
      return result;
    },
  };
}

function adapterOptions<Config>(
  config: Config | undefined,
  options: SupplierRegistryOptions,
): SupplierAdapterOptions<Config> {
  return {
    config,
    transport: options.transport,
    timeoutMs: options.timeoutMs,
    now: options.now,
  };
}

export function createSupplierRegistry(
  options: SupplierRegistryOptions = {},
): SupplierRegistry {
  const configs = options.configs ?? {};
  const adapters: Record<SupplierId, SupplierAdapter> = {
    rossko: createRosskoAdapter(adapterOptions(configs.rossko, options)),
    voskhod: createVoskhodAdapter(adapterOptions(configs.voskhod, options)),
    unicon: createUniconAdapter(adapterOptions(configs.unicon, options)),
    forum: createForumAdapter(adapterOptions(configs.forum, options)),
    atrust: createATrustAdapter(adapterOptions(configs.atrust, options)),
    tiss: createTissAdapter(adapterOptions(configs.tiss, options)),
    megaros: createMegarosAdapter(adapterOptions(configs.megaros, options)),
    armtek: createArmtekAdapter(adapterOptions(configs.armtek, options)),
    partkom: createPartkomAdapter(adapterOptions(configs.partkom, options), { id: 'partkom', title: 'ПартКом (пример A)' }),
    partkom_alt: createPartkomAdapter(adapterOptions(configs.partkomAlt, options), { id: 'partkom_alt', title: 'ПартКом (пример B)' }),
  };

  return createSupplierRegistryFromAdapters(adapters);
}

/**
 * Базовый реестр без конфигурации и транспорта: все источники находятся
 * в безопасном статусе `blocked_external`. Рабочий реестр создаётся
 * `createSupplierRegistry` с конфигом и транспортом на стороне API.
 */
export const SUPPLIERS: Readonly<Record<SupplierId, SupplierAdapter>> =
  createSupplierRegistry().adapters;
