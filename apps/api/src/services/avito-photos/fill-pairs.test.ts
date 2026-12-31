import { describe, expect, it } from 'vitest';

import {
  priceImportVersions,
  priceImportedOffers,
  supplierPriceSources,
} from '@autopartsdemo/db';

import { getCompany, setupCompany, useTestApp } from '../../test/helpers.js';
import {
  MAX_FILL_ATTEMPTS_PER_RUN,
  MAX_FILL_PAIRS,
  listPricePairs,
} from './index.js';

const ctx = useTestApp();

describe('fillAvitoPhotos: список пар больше 20k', () => {
  it('MAX_FILL_PAIRS = 200k, лимит попыток за прогон остаётся 20k', () => {
    expect(MAX_FILL_PAIRS).toBe(200_000);
    expect(MAX_FILL_PAIRS).toBeGreaterThan(20_000);
    expect(MAX_FILL_ATTEMPTS_PER_RUN).toBe(20_000);
  });

  it('listPricePairs по умолчанию отдаёт все активные пары, а не топ-20k', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const [source] = await ctx.db
      .insert(supplierPriceSources)
      .values({
        companyId: company.id,
        supplierId: 'rossko',
        name: 'Все пары',
        kind: 'manual',
        enabled: true,
        mapping: {},
      })
      .returning();
    if (source === undefined) throw new Error('source');

    const [version] = await ctx.db
      .insert(priceImportVersions)
      .values({
        companyId: company.id,
        sourceId: source.id,
        mapping: {},
        parserVersion: 'test',
        rowCount: 20_001,
        status: 'active',
        activatedAt: new Date(),
      })
      .returning();
    if (version === undefined) throw new Error('version');

    const rows = Array.from({ length: 20_001 }, (_, index) => ({
      companyId: company.id,
      versionId: version.id,
      brand: `BRAND-${index}`,
      article: `ART-${index}`,
      priceKopecks: 1_000 + index,
    }));
    for (let index = 0; index < rows.length; index += 500) {
      await ctx.db.insert(priceImportedOffers).values(rows.slice(index, index + 500));
    }

    const all = await listPricePairs(ctx.db, company.id);
    expect(all).toHaveLength(20_001);
    expect(new Set(all.map((pair) => `${pair.brand}|${pair.article}`)).size).toBe(20_001);

    const capped = await listPricePairs(ctx.db, company.id, 20_000);
    expect(capped).toHaveLength(20_000);
  });
});
