import { getTableConfig } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import { avitoPhotoSnapshots } from './schema/avito-photo-snapshots.js';

describe('схема фото-снапшотов Авито (миграция 0022)', () => {
  it('avito_photo_snapshots: unique(generation,sha), profile+sha index, checks', () => {
    const config = getTableConfig(avitoPhotoSnapshots);

    expect(config.name).toBe('avito_photo_snapshots');
    expect(config.indexes.map((index) => index.config.name)).toEqual(
      expect.arrayContaining([
        'avito_photo_snapshots_generation_sha_uq',
        'avito_photo_snapshots_profile_sha_idx',
      ]),
    );
    expect(config.checks.map((check) => check.name)).toEqual(
      expect.arrayContaining([
        'avito_photo_snapshots_sha_check',
        'avito_photo_snapshots_mime_check',
        'avito_photo_snapshots_size_check',
      ]),
    );
  });
});
