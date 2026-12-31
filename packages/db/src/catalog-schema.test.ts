import { getTableConfig, type PgColumn, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import {
  CATALOG_SUPPLIER_IDS,
  QUOTE_SOURCE_STATUSES,
  QUOTE_STATUSES,
  ROUNDING_MODES,
  ROUNDING_STEP_KOPECKS,
} from './schema/catalog-constants.js';
import {
  fapiCache,
  fapiCreditLedger,
  priceProfileHistory,
  priceProfiles,
  quoteOffers,
  quoteSearches,
  quoteSources,
  supplierConnections,
  supplierRoutes,
} from './schema/index.js';

function configOf(table: PgTable) {
  return getTableConfig(table);
}

function columnOf(table: PgTable, name: string): PgColumn {
  const column = configOf(table).columns.find((candidate) => candidate.name === name);

  if (column === undefined) {
    throw new Error(`Колонка ${name} не найдена в ${configOf(table).name}`);
  }

  return column;
}

function indexOf(table: PgTable, name: string) {
  const index = configOf(table).indexes.find((candidate) => candidate.config.name === name);

  if (index === undefined) {
    throw new Error(`Индекс ${name} не найден в ${configOf(table).name}`);
  }

  return index;
}

function checkNames(table: PgTable): string[] {
  return configOf(table).checks.map((check) => check.name);
}

/** Имя колонки индекса; SQL-выражение (например lower(email)) → null. */
function indexColumnName(column: unknown): string | null {
  if (typeof column === 'object' && column !== null && 'name' in column) {
    const name = (column as { name?: unknown }).name;

    return typeof name === 'string' ? name : null;
  }

  return null;
}

function indexColumnNames(index: ReturnType<typeof indexOf>): Array<string | null> {
  return index.config.columns.map(indexColumnName);
}

describe('константы каталога', () => {
  it('десять поставщиков: семь из ТЗ, АРМТЕК и PartKom (магазин и СТО)', () => {
    expect(CATALOG_SUPPLIER_IDS).toEqual([
      'rossko',
      'voskhod',
      'unicon',
      'forum',
      'atrust',
      'tiss',
      'megaros',
      'armtek',
      'partkom',
      'partkom_alt',
    ]);
    expect(CATALOG_SUPPLIER_IDS).toContain('partkom');
    expect(CATALOG_SUPPLIER_IDS).toContain('partkom_alt');
  });

  it('статусы поиска/источника и режимы округления по контракту', () => {
    expect(QUOTE_STATUSES).toEqual(['completed', 'partial', 'failed']);
    expect(QUOTE_SOURCE_STATUSES).toEqual(['ready', 'blocked_external', 'error']);
    expect(ROUNDING_MODES).toEqual(['none', 'up_1', 'up_10', 'up_100']);
    // up_1 = до 1 ₽ (100 коп.), up_10 = 10 ₽, up_100 = 100 ₽.
    expect(ROUNDING_STEP_KOPECKS).toEqual({ none: 1, up_1: 100, up_10: 1_000, up_100: 10_000 });
  });
});

describe('схема каталога (миграция 0001)', () => {
  it('содержит девять таблиц контракта', () => {
    expect(
      [
        supplierConnections,
        supplierRoutes,
        priceProfiles,
        priceProfileHistory,
        quoteSearches,
        quoteSources,
        quoteOffers,
        fapiCache,
        fapiCreditLedger,
      ].map((table) => configOf(table).name),
    ).toEqual([
      'supplier_connections',
      'supplier_routes',
      'price_profiles',
      'price_profile_history',
      'quote_searches',
      'quote_sources',
      'quote_offers',
      'fapi_cache',
      'fapi_credit_ledger',
    ]);
  });

  it('supplier_connections: unique(company_id, supplier_id), CHECK по 7 id, FK cascade', () => {
    const unique = indexOf(supplierConnections, 'supplier_connections_company_supplier_uq');

    expect(unique.config.unique).toBe(true);
    expect(indexColumnNames(unique)).toEqual(['company_id', 'supplier_id']);
    expect(checkNames(supplierConnections)).toContain('supplier_connections_supplier_id_check');
    expect(columnOf(supplierConnections, 'enabled').default).toBe(true);
    expect(columnOf(supplierConnections, 'settings').columnType).toBe('PgJsonb');

    const fk = configOf(supplierConnections).foreignKeys[0];
    expect(fk?.onDelete).toBe('cascade');
  });

  it('supplier_routes: сроки, отсечка time, CHECK delivery_days_min <= max', () => {
    expect(columnOf(supplierRoutes, 'cutoff_time').columnType).toBe('PgTime');
    expect(columnOf(supplierRoutes, 'delivery_days_min').notNull).toBe(true);
    expect(columnOf(supplierRoutes, 'delivery_days_max').notNull).toBe(true);
    expect(columnOf(supplierRoutes, 'priority').default).toBe(0);
    expect(columnOf(supplierRoutes, 'active').default).toBe(true);
    expect(checkNames(supplierRoutes)).toEqual(
      expect.arrayContaining([
        'supplier_routes_supplier_id_check',
        'supplier_routes_delivery_days_check',
        'supplier_routes_name_not_empty_check',
      ]),
    );
  });

  it('supplier_routes 0013: код, склады, фильтры, цвет, срок, архив и версия', () => {
    expect(columnOf(supplierRoutes, 'code').columnType).toBe('PgText');
    expect(columnOf(supplierRoutes, 'enabled').default).toBe(true);
    expect(columnOf(supplierRoutes, 'priority').default).toBe(0);
    expect(columnOf(supplierRoutes, 'warehouse_ids').columnType).toBe('PgArray');
    expect(columnOf(supplierRoutes, 'filters').columnType).toBe('PgJsonb');
    expect(columnOf(supplierRoutes, 'color').columnType).toBe('PgText');
    expect(columnOf(supplierRoutes, 'delivery_mode').default).toBe('supplier');
    expect(columnOf(supplierRoutes, 'delivery_text').default).toBe('');
    expect(columnOf(supplierRoutes, 'version').default).toBe(1);
    expect(columnOf(supplierRoutes, 'archived_at').columnType).toBe('PgTimestamp');

    const codeUnique = indexOf(supplierRoutes, 'supplier_routes_company_supplier_code_uq');
    expect(codeUnique.config.unique).toBe(true);
    expect(indexColumnNames(codeUnique)).toEqual(['company_id', 'supplier_id', null]);

    const active = indexOf(supplierRoutes, 'supplier_routes_company_active_idx');
    expect(indexColumnNames(active)).toEqual(['company_id', 'priority', 'created_at']);

    expect(checkNames(supplierRoutes)).toEqual(
      expect.arrayContaining([
        'supplier_routes_delivery_mode_check',
        'supplier_routes_color_check',
        'supplier_routes_version_check',
        'supplier_routes_delivery_hours_check',
        'supplier_routes_delivery_mode_values_check',
        'supplier_routes_code_check',
      ]),
    );
  });

  it('price_profiles: bigint fixed, version, partial unique default, CHECK границ наценки', () => {
    expect(columnOf(priceProfiles, 'fixed_kopecks').columnType).toBe('PgBigInt53');
    expect(columnOf(priceProfiles, 'fixed_kopecks').default).toBe(0);
    expect(columnOf(priceProfiles, 'markup_bp').columnType).toBe('PgInteger');
    expect(columnOf(priceProfiles, 'version').columnType).toBe('PgInteger');
    expect(columnOf(priceProfiles, 'version').notNull).toBe(true);
    expect(columnOf(priceProfiles, 'version').default).toBe(1);
    expect(columnOf(priceProfiles, 'active').default).toBe(true);

    const defaultIndex = indexOf(priceProfiles, 'price_profiles_default_uq');
    expect(defaultIndex.config.unique).toBe(true);
    expect(defaultIndex.config.where).toBeDefined();
    expect(indexColumnNames(defaultIndex)).toEqual(['company_id']);

    expect(checkNames(priceProfiles)).toEqual(
      expect.arrayContaining([
        'price_profiles_rounding_check',
        'price_profiles_markup_bp_check',
        'price_profiles_fixed_kopecks_check',
        'price_profiles_version_check',
      ]),
    );
  });

  it('price_profile_history: jsonb before/after, FK profile cascade, actor set null', () => {
    expect(columnOf(priceProfileHistory, 'before').columnType).toBe('PgJsonb');
    expect(columnOf(priceProfileHistory, 'after').columnType).toBe('PgJsonb');
    expect(columnOf(priceProfileHistory, 'actor_user_id').notNull).toBe(false);

    const fks = configOf(priceProfileHistory).foreignKeys;
    const profileFk = fks.find((fk) => fk.getName() === 'price_profile_history_profile_id_price_profiles_id_fk');
    const actorFk = fks.find((fk) => fk.getName() === 'price_profile_history_actor_user_id_users_id_fk');
    expect(profileFk?.onDelete).toBe('cascade');
    expect(actorFk?.onDelete).toBe('set null');
  });

  it('quote_searches: unique(company_id, request_id), CHECK статуса, profile SET NULL', () => {
    const unique = indexOf(quoteSearches, 'quote_searches_company_request_uq');
    expect(unique.config.unique).toBe(true);
    expect(indexColumnNames(unique)).toEqual(['company_id', 'request_id']);

    expect(checkNames(quoteSearches)).toContain('quote_searches_status_check');
    expect(checkNames(quoteSearches)).toContain('quote_searches_article_not_empty_check');
    expect(columnOf(quoteSearches, 'completed_at').notNull).toBe(false);
    expect(columnOf(quoteSearches, 'brand').notNull).toBe(false);
    expect(columnOf(quoteSearches, 'exact_only').default).toBe(true);

    const profileFk = configOf(quoteSearches).foreignKeys.find(
      (fk) => fk.getName() === 'quote_searches_profile_id_price_profiles_id_fk',
    );
    expect(profileFk?.onDelete).toBe('set null');
  });

  it('quote_sources: unique(search_id, supplier_id), CHECK статуса источника, FK cascade', () => {
    const unique = indexOf(quoteSources, 'quote_sources_search_supplier_uq');
    expect(unique.config.unique).toBe(true);
    expect(indexColumnNames(unique)).toEqual(['search_id', 'supplier_id']);

    expect(checkNames(quoteSources)).toEqual(
      expect.arrayContaining([
        'quote_sources_supplier_id_check',
        'quote_sources_status_check',
        'quote_sources_offer_count_check',
      ]),
    );
    expect(columnOf(quoteSources, 'offer_count').default).toBe(0);
    expect(columnOf(quoteSources, 'duration_ms').default).toBe(0);
    expect(configOf(quoteSources).foreignKeys[0]?.onDelete).toBe('cascade');
  });

  it('quote_offers: bigint цена закупки, warehouse_id nullable, CHECK неотрицательных, FK cascade', () => {
    expect(columnOf(quoteOffers, 'purchase_price_kopecks').columnType).toBe('PgBigInt53');
    expect(columnOf(quoteOffers, 'warehouse_id').columnType).toBe('PgText');
    expect(columnOf(quoteOffers, 'warehouse_id').notNull).toBe(false);
    expect(checkNames(quoteOffers)).toEqual(
      expect.arrayContaining([
        'quote_offers_supplier_id_check',
        'quote_offers_purchase_price_check',
        'quote_offers_quantity_check',
        'quote_offers_delivery_days_check',
      ]),
    );
    expect(columnOf(quoteOffers, 'raw').notNull).toBe(false);
    expect(configOf(quoteOffers).foreignKeys[0]?.onDelete).toBe('cascade');
  });

  it('fapi_cache: unique(company_id, article_key), payload jsonb, expires_at', () => {
    const unique = indexOf(fapiCache, 'fapi_cache_company_article_uq');
    expect(unique.config.unique).toBe(true);
    expect(indexColumnNames(unique)).toEqual(['company_id', 'article_key']);
    expect(columnOf(fapiCache, 'payload').notNull).toBe(true);
    expect(columnOf(fapiCache, 'credits_spent').default).toBe(0);
    expect(columnOf(fapiCache, 'expires_at').notNull).toBe(true);
    expect(columnOf(fapiCache, 'brand').notNull).toBe(false);
  });

  it('fapi_credit_ledger: unique(company_id, request_id), credits и nullable balance_after', () => {
    expect(columnOf(fapiCreditLedger, 'credits').notNull).toBe(true);
    expect(columnOf(fapiCreditLedger, 'balance_after').notNull).toBe(false);
    expect(columnOf(fapiCreditLedger, 'request_id').notNull).toBe(true);

    const unique = indexOf(fapiCreditLedger, 'fapi_credit_ledger_company_request_uq');
    expect(unique.config.unique).toBe(true);
    expect(indexColumnNames(unique)).toEqual(['company_id', 'request_id']);
  });
});
