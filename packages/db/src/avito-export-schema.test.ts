import { getTableConfig, type PgColumn, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import {
  AVITO_GENERATION_STATUSES,
  AVITO_PROFILE_FORMATS,
  avitoAdIds,
  avitoExportProfiles,
  avitoFeedTokens,
  avitoGenerations,
  avitoProfileSources,
} from './schema/avito-export.js';

function configOf(table: PgTable) {
  return getTableConfig(table);
}

function columnOf(table: PgTable, name: string): PgColumn {
  const column = configOf(table).columns.find((candidate) => candidate.name === name);

  if (column === undefined) throw new Error(`Колонка ${name} не найдена`);

  return column;
}

function indexNames(table: PgTable): string[] {
  return configOf(table).indexes.map((index) => index.config.name ?? '');
}

describe('схема выгрузки Авито (миграция 0017)', () => {
  it('создаёт 5 таблиц 10G1', () => {
    expect(
      [
        avitoExportProfiles,
        avitoProfileSources,
        avitoGenerations,
        avitoFeedTokens,
        avitoAdIds,
      ].map((table) => configOf(table).name),
    ).toEqual([
      'avito_export_profiles',
      'avito_profile_sources',
      'avito_generations',
      'avito_feed_tokens',
      'avito_ad_ids',
    ]);
    expect(AVITO_PROFILE_FORMATS).toEqual(['ads', 'stock']);
    expect(AVITO_GENERATION_STATUSES).toEqual(['candidate', 'active', 'archived', 'failed']);
  });

  it('profiles: unique(company,name/request), format/base CHECK, definition jsonb', () => {
    expect(indexNames(avitoExportProfiles)).toEqual(
      expect.arrayContaining([
        'avito_export_profiles_company_name_uq',
        'avito_export_profiles_company_request_uq',
      ]),
    );
    expect(columnOf(avitoExportProfiles, 'definition').columnType).toBe('PgJsonb');
    expect(columnOf(avitoExportProfiles, 'version').default).toBe(1);
    expect(columnOf(avitoExportProfiles, 'enabled').default).toBe(false);
    expect(configOf(avitoExportProfiles).checks.map((check) => check.name)).toEqual(
      expect.arrayContaining([
        'avito_export_profiles_format_check',
        'avito_export_profiles_base_check',
        'avito_export_profiles_request_hash_check',
      ]),
    );
  });

  it('sources: unique(profile,source), warehouse_ids default пустой', () => {
    expect(indexNames(avitoProfileSources)).toEqual(
      expect.arrayContaining(['avito_profile_sources_profile_source_uq']),
    );
    expect(columnOf(avitoProfileSources, 'warehouse_ids').columnType).toBe('PgArray');
    expect(columnOf(avitoProfileSources, 'warehouse_ids').notNull).toBe(true);
  });

  it('generations: одна active на профиль, идемпотентность, immutable поля', () => {
    const active = configOf(avitoGenerations).indexes.find(
      (index) => index.config.name === 'avito_generations_one_active_uq',
    );
    expect(active?.config.unique).toBe(true);
    expect(active?.config.where).toBeDefined();
    expect(indexNames(avitoGenerations)).toEqual(
      expect.arrayContaining([
        'avito_generations_profile_request_uq',
        'avito_generations_company_profile_created_idx',
      ]),
    );
    expect(columnOf(avitoGenerations, 'xml_sha256').notNull).toBe(false);
    expect(columnOf(avitoGenerations, 'guards').notNull).toBe(true);
    expect(configOf(avitoGenerations).checks.map((check) => check.name)).toEqual(
      expect.arrayContaining([
        'avito_generations_status_check',
        'avito_generations_format_check',
        'avito_generations_xml_sha256_check',
      ]),
    );
  });

  it('feed_tokens: unique hash, один enabled, token_version', () => {
    expect(indexNames(avitoFeedTokens)).toEqual(
      expect.arrayContaining([
        'avito_feed_tokens_token_hash_uq',
        'avito_feed_tokens_profile_version_uq',
        'avito_feed_tokens_one_enabled_uq',
      ]),
    );
    expect(columnOf(avitoFeedTokens, 'token_hash').columnType).toBe('PgText');
    expect(columnOf(avitoFeedTokens, 'token_version').default).toBe(1);
    expect(columnOf(avitoFeedTokens, 'enabled').default).toBe(true);
  });

  it('ad_ids: unique(profile,product)/(profile,adId)', () => {
    expect(indexNames(avitoAdIds)).toEqual(
      expect.arrayContaining(['avito_ad_ids_profile_product_uq', 'avito_ad_ids_profile_ad_uq']),
    );
    expect(columnOf(avitoAdIds, 'product_key').notNull).toBe(true);
    expect(columnOf(avitoAdIds, 'ad_id').notNull).toBe(true);
  });
});
