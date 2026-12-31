/**
 * Тесты тестовых фикстур реестра (plan C5, task-13).
 * Фикстуры детерминированы, не ходят в сеть и не должны использоваться
 * в production.
 */

import { describe, expect, it } from 'vitest';
import type { Offer, SupplierSearchResult } from '../types';
import { SUPPLIER_IDS } from '../types';
import {
  FIXTURE_BLOCKED_REASON,
  FIXTURE_ERROR_MESSAGE,
  FIXTURE_FETCHED_AT,
  MIXED_REGISTRY_OFFERS,
  MIXED_REGISTRY_STATUSES,
  createBlockedRegistry,
  createMixedRegistry,
  createReadyRegistry,
} from './registry-fixtures';
import {
  createBlockedRegistry as exportedBlocked,
  createMixedRegistry as exportedMixed,
  createReadyRegistry as exportedReady,
} from '../index';

const READY_IDS = ['rossko', 'voskhod', 'unicon', 'forum', 'atrust', 'armtek'] as const;

function offer(supplierId: Offer['supplierId'], article: string): Offer {
  return {
    brand: 'MANN',
    article,
    name: 'Синтетический фильтр',
    purchasePriceKopecks: 12_345,
    quantity: 2,
    deliveryDays: 3,
    supplierId,
    isOriginal: true,
  };
}

async function search(
  registry: ReturnType<typeof createMixedRegistry>,
  supplierId: Offer['supplierId'],
): Promise<SupplierSearchResult> {
  return registry.get(supplierId).searchByArticle({ article: 'OC47' });
}

describe('createReadyRegistry', () => {
  it('все десять источников ready и отдают ровно заданные офферы', async () => {
    const registry = createReadyRegistry({
      rossko: [offer('rossko', 'OC47')],
      unicon: [offer('unicon', 'W712'), offer('unicon', 'W713')],
    });

    expect(registry.ids).toEqual(SUPPLIER_IDS);
    expect(registry.statuses()).toEqual({
      rossko: 'ready',
      voskhod: 'ready',
      unicon: 'ready',
      forum: 'ready',
      atrust: 'ready',
      tiss: 'ready',
      megaros: 'ready',
      armtek: 'ready',
      partkom: 'ready',
      partkom_alt: 'ready',
    });

    const rossko = await search(registry, 'rossko');
    expect(rossko.status).toBe('ready');
    if (rossko.status === 'ready') {
      expect(rossko.offers).toEqual([offer('rossko', 'OC47')]);
      expect(rossko.fetchedAt).toBe(FIXTURE_FETCHED_AT);
      expect(rossko.partial).toBe(false);
      expect(rossko.warnings).toEqual([]);
    }

    const unicon = await search(registry, 'unicon');
    expect(unicon.status).toBe('ready');
    if (unicon.status === 'ready') expect(unicon.offers).toHaveLength(2);
  });

  it('источник без офферов остаётся ready с пустым массивом (подтверждённый ответ)', async () => {
    const registry = createReadyRegistry();
    for (const id of SUPPLIER_IDS) {
      const result = await search(registry, id);
      expect(result.status).toBe('ready');
      if (result.status === 'ready') {
        expect(result.offers).toEqual([]);
        expect(result.fetchedAt).toBe(FIXTURE_FETCHED_AT);
      }
    }
  });

  it('фикстура не фильтрует по артикулу: ответ детерминирован', async () => {
    const registry = createReadyRegistry({ voskhod: [offer('voskhod', 'OC47')] });
    const adapter = registry.get('voskhod');
    const first = await adapter.searchByArticle({ article: 'НЕ-СУЩЕСТВУЕТ' });
    const second = await adapter.searchByArticle({ article: 'OC47', brand: 'MANN', exactOnly: true });
    expect(first).toEqual(second);
  });

  it('оффер с чужим supplierId — ошибка конфигурации фикстуры', () => {
    expect(() => createReadyRegistry({ rossko: [offer('voskhod', 'OC47')] })).toThrow(
      /Fixture offer/u,
    );
  });

  it('возвращенные офферы — копии и не мутируют фикстуру', async () => {
    const registry = createReadyRegistry({ rossko: [offer('rossko', 'OC47')] });
    const first = await search(registry, 'rossko');
    if (first.status === 'ready') {
      const target = first.offers[0] as { quantity: number };
      target.quantity = 999;
    }
    const second = await search(registry, 'rossko');
    if (second.status === 'ready') expect(second.offers[0]?.quantity).toBe(2);
  });
});

describe('createBlockedRegistry', () => {
  it('все десять источников blocked_external и не отдают офферов', async () => {
    const registry = createBlockedRegistry();
    for (const id of SUPPLIER_IDS) {
      expect(registry.get(id).status()).toBe('blocked_external');
      const result = await search(registry, id);
      expect(result.status).toBe('blocked_external');
      if (result.status === 'blocked_external') {
        expect(result.supplierId).toBe(id);
        expect(result.reason).toBe(FIXTURE_BLOCKED_REASON);
        expect(result.missing).toEqual(['FIXTURE_CREDENTIALS']);
      }
      expect(result).not.toHaveProperty('offers');
    }
    expect(registry.statuses()).toEqual(
      Object.fromEntries(SUPPLIER_IDS.map((id) => [id, 'blocked_external'])),
    );
  });
});

describe('createMixedRegistry', () => {
  it('6 ready, 3 blocked_external, 1 error — как в контракте каталога', () => {
    const registry = createMixedRegistry();
    const statuses = registry.statuses();
    expect(statuses).toEqual(MIXED_REGISTRY_STATUSES);
    const counts = { ready: 0, blocked_external: 0, error: 0 };
    for (const id of SUPPLIER_IDS) counts[statuses[id]] += 1;
    expect(counts).toEqual({ ready: 6, blocked_external: 3, error: 1 });
    expect(statuses.tiss).toBe('blocked_external');
    expect(statuses.megaros).toBe('error');
    expect(statuses.partkom).toBe('blocked_external');
    expect(statuses.partkom_alt).toBe('blocked_external');
  });

  it('ready-источники отдают по одному офферу, всего шесть', async () => {
    const registry = createMixedRegistry();
    const offers: Offer[] = [];
    for (const id of READY_IDS) {
      const result = await search(registry, id);
      expect(result.status).toBe('ready');
      if (result.status === 'ready') offers.push(...result.offers);
    }
    expect(offers).toHaveLength(6);
    expect(offers).toEqual(
      READY_IDS.flatMap((id) => [...MIXED_REGISTRY_OFFERS[id]]),
    );
    expect(offers.map((item) => item.supplierId).sort()).toEqual([...READY_IDS].sort());
  });

  it('blocked/error источники возвращают явный статус, а не пустой успех', async () => {
    const registry = createMixedRegistry();

    const blocked = await search(registry, 'tiss');
    expect(blocked.status).toBe('blocked_external');
    if (blocked.status === 'blocked_external') {
      expect(blocked.reason).toBe(FIXTURE_BLOCKED_REASON);
    }

    const failed = await search(registry, 'megaros');
    expect(failed.status).toBe('error');
    if (failed.status === 'error') {
      expect(failed.error.code).toBe('upstream_error');
      expect(failed.error.message).toBe(FIXTURE_ERROR_MESSAGE);
      expect(failed.error.retryable).toBe(true);
    }
    expect(blocked).not.toHaveProperty('offers');
    expect(failed).not.toHaveProperty('offers');
  });

  it('детерминирован: два независимых реестра дают одинаковый результат', async () => {
    const first = createMixedRegistry();
    const second = createMixedRegistry();
    expect(first.statuses()).toEqual(second.statuses());
    for (const id of SUPPLIER_IDS) {
      expect(await search(first, id)).toEqual(await search(second, id));
    }
  });

  it('PartKom (магазин и СТО) присутствует: реестр ровно из десяти источников', () => {
    const registry = createMixedRegistry();
    expect(registry.ids).toHaveLength(10);
    expect(registry.ids).toEqual(expect.arrayContaining(['partkom', 'partkom_alt']));
    expect(registry.has('partkom')).toBe(true);
    expect(registry.has('partkom_alt')).toBe(true);
    expect(registry.get('partkom').id).toBe('partkom');
    expect(registry.get('partkom_alt').id).toBe('partkom_alt');
    expect(Object.keys(registry.adapters)).toHaveLength(10);
  });

  it('интерфейс SupplierRegistry согласован: get/has/list/statuses', () => {
    const registry = createMixedRegistry();
    expect(registry.list().map((adapter) => adapter.id)).toEqual(SUPPLIER_IDS);
    for (const adapter of registry.list()) {
      expect(registry.get(adapter.id)).toBe(adapter);
      expect(registry.has(adapter.id)).toBe(true);
      expect(adapter.title.length).toBeGreaterThan(0);
      expect(adapter.capabilities.articleSearch).toBe(true);
    }
  });

  it('фикстуры экспортируются из публичного index.ts', () => {
    expect(typeof exportedReady).toBe('function');
    expect(typeof exportedBlocked).toBe('function');
    expect(typeof exportedMixed).toBe('function');
    expect(exportedMixed().ids).toEqual(SUPPLIER_IDS);
  });
});
