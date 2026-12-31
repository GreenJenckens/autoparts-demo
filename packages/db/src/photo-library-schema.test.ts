import { getTableConfig, type PgColumn, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import { photoLibrarySettings } from './schema/photo-library.js';

function configOf(table: PgTable) {
  return getTableConfig(table);
}

function columnOf(table: PgTable, name: string): PgColumn {
  const column = configOf(table).columns.find((candidate) => candidate.name === name);

  if (column === undefined) throw new Error(`Колонка ${name} не найдена`);

  return column;
}

describe('схема фото-сервера (миграция 0021)', () => {
  it('photo_library_settings: company unique, enabled/url/status', () => {
    expect(configOf(photoLibrarySettings).name).toBe('photo_library_settings');
    expect(configOf(photoLibrarySettings).indexes.map((index) => index.config.name)).toContain(
      'photo_library_settings_company_uq',
    );
    expect(columnOf(photoLibrarySettings, 'enabled').default).toBe(false);
    expect(columnOf(photoLibrarySettings, 'url').notNull).toBe(false);
    expect(columnOf(photoLibrarySettings, 'last_check_status').default).toBe('not_checked');
    expect(configOf(photoLibrarySettings).checks.map((check) => check.name)).toContain(
      'photo_library_settings_status_check',
    );
  });
});
