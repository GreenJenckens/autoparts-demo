import { getTableConfig, type PgColumn, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import {
  PRICE_FILE_STATUSES,
  PRICE_IMPORT_VERSION_STATUSES,
  PRICE_SOURCE_KINDS,
  priceImportVersions,
  priceImportedOffers,
  priceReceivedFiles,
  supplierPriceSources,
} from './schema/price-import.js';

function configOf(table: PgTable) {
  return getTableConfig(table);
}

function columnOf(table: PgTable, name: string): PgColumn {
  const column = configOf(table).columns.find((candidate) => candidate.name === name);

  if (column === undefined) {
    throw new Error(`Колонка ${name} не найдена`);
  }

  return column;
}

function indexNames(table: PgTable): string[] {
  return configOf(table).indexes.map((index) => index.config.name ?? '');
}

describe('схема импорта прайсов (миграция 0015)', () => {
  it('создаёт 4 таблицы среза 10F1', () => {
    expect(
      [supplierPriceSources, priceReceivedFiles, priceImportVersions, priceImportedOffers].map(
        (table) => configOf(table).name,
      ),
    ).toEqual([
      'supplier_price_sources',
      'price_received_files',
      'price_import_versions',
      'price_imported_offers',
    ]);
    expect(PRICE_SOURCE_KINDS).toEqual(['manual', 'url']);
    expect(PRICE_IMPORT_VERSION_STATUSES).toEqual(['preview', 'active', 'archived']);
    expect(PRICE_FILE_STATUSES).toEqual(['received', 'parsed', 'error']);
  });

  it('supplier_price_sources: unique(company,supplier,name), HTTPS-url CHECK, active_version_id', () => {
    const unique = configOf(supplierPriceSources).indexes.find(
      (index) => index.config.name === 'supplier_price_sources_company_supplier_name_uq',
    );
    expect(unique?.config.unique).toBe(true);
    expect(unique?.config.columns.map((column) => (column as PgColumn).name)).toEqual([
      'company_id',
      'supplier_id',
      'name',
    ]);

    const checks = configOf(supplierPriceSources).checks.map((check) => check.name);
    expect(checks).toEqual(
      expect.arrayContaining([
        'supplier_price_sources_kind_check',
        'supplier_price_sources_url_check',
        'supplier_price_sources_name_check',
        'supplier_price_sources_supplier_id_check',
      ]),
    );
    expect(columnOf(supplierPriceSources, 'active_version_id').notNull).toBe(false);
    expect(columnOf(supplierPriceSources, 'enabled').default).toBe(true);
  });

  it('price_received_files: sha256/size, storage_key, status received|parsed|error', () => {
    expect(columnOf(priceReceivedFiles, 'sha256').notNull).toBe(true);
    expect(columnOf(priceReceivedFiles, 'storage_key').notNull).toBe(true);
    expect(columnOf(priceReceivedFiles, 'size_bytes').columnType).toBe('PgInteger');
    expect(columnOf(priceReceivedFiles, 'status').default).toBe('received');
    expect(configOf(priceReceivedFiles).checks.map((check) => check.name)).toEqual(
      expect.arrayContaining([
        'price_received_files_status_check',
        'price_received_files_sha256_check',
        'price_received_files_size_check',
      ]),
    );
  });

  it('price_import_versions: одна active на источник, mapping snapshot, statuses', () => {
    const active = configOf(priceImportVersions).indexes.find(
      (index) => index.config.name === 'price_import_versions_one_active_uq',
    );
    expect(active?.config.unique).toBe(true);
    expect(active?.config.where).toBeDefined();
    expect(columnOf(priceImportVersions, 'mapping').columnType).toBe('PgJsonb');
    expect(columnOf(priceImportVersions, 'status').default).toBe('preview');
    expect(configOf(priceImportVersions).checks.map((check) => check.name)).toEqual(
      expect.arrayContaining([
        'price_import_versions_status_check',
        'price_import_versions_row_count_check',
        'price_import_versions_error_count_check',
      ]),
    );
  });

  it('price_imported_offers: kopecks bigint, currency char(3), raw snapshot', () => {
    expect(columnOf(priceImportedOffers, 'price_kopecks').columnType).toBe('PgBigInt53');
    expect(columnOf(priceImportedOffers, 'currency').columnType).toBe('PgChar');
    expect(columnOf(priceImportedOffers, 'currency').default).toBe('RUB');
    expect(columnOf(priceImportedOffers, 'raw').columnType).toBe('PgJsonb');
    expect(indexNames(priceImportedOffers)).toEqual(
      expect.arrayContaining(['price_imported_offers_version_idx', 'price_imported_offers_company_article_idx']),
    );
    expect(configOf(priceImportedOffers).checks.map((check) => check.name)).toEqual(
      expect.arrayContaining([
        'price_imported_offers_price_check',
        'price_imported_offers_currency_check',
        'price_imported_offers_article_check',
      ]),
    );
  });
});
