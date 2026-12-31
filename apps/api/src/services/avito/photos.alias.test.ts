/**
 * Independent QA checks for task-134:
 *  - exact priority / brand_alias / article_variant / old-server compatibility
 *  - fillAvitoPhotos/listPricePairs do not truncate the pair list at 20k
 *    (25k cached pairs, including beyond the first 20k, are traversed).
 */
import { describe, expect, it } from 'vitest';

import {
  avitoPhotoCache,
  priceImportVersions,
  priceImportedOffers,
  supplierPriceSources,
} from '@autopartsdemo/db';

import { getCompany, setupCompany, useTestApp } from '../../test/helpers.js';
import type { PhotoBulkLookup } from '../photo-library/client.js';
import {
  articleLooseKey,
  brandLooseKey,
  selectLibraryPhotos,
} from './photos.js';
import {
  avitoPhotoKey,
  fillAvitoPhotos,
  listPricePairs,
} from '../avito-photos/index.js';

const ctx = useTestApp();

function image(
  id: string,
  sourceArticle: string,
  sourceBrand: string,
  matchMode: string | null,
): PhotoBulkLookup['images'][number] {
  return {
    id,
    photoId: id,
    mime: 'image/jpeg',
    size: 100,
    width: 100,
    height: 100,
    sourceBrand,
    sourceArticle,
    matchMode,
  };
}

function item(
  images: PhotoBulkLookup['images'],
  matchMode: string | null,
): PhotoBulkLookup {
  return { brand: 'MASTER KIT', article: 'A-1', status: 'found', matchMode, images };
}

describe('task-134: alias/variant selection', () => {
  it('exact has priority over brand_alias', () => {
    const exactSha = 'e'.repeat(64);
    const aliasSha = 'f'.repeat(64);
    const selected = selectLibraryPhotos(
      { brand: 'MASTER KIT', article: 'A-1' },
      item(
        [
          image(aliasSha, 'A-1', 'MasterKit', 'brand_alias'),
          image(exactSha, 'A-1', 'MASTER KIT', 'brand_alias'),
        ],
        'brand_alias',
      ),
    );
    expect(selected.status).toBe('found');
    expect(selected.images.map((entry) => entry.sha256)).toEqual([exactSha]);
  });

  it('brand_alias requires non-empty ASCII loose brand >= 3 and matches loose identity', () => {
    expect(brandLooseKey('MASTER KIT')).toBe('MASTERKIT');
    expect(brandLooseKey('MasterKit')).toBe('MASTERKIT');
    const selected = selectLibraryPhotos(
      { brand: 'MASTER KIT', article: 'A-1' },
      item([image('a'.repeat(64), 'A-1', 'MasterKit', 'brand_alias')], 'brand_alias'),
    );
    expect(selected.status).toBe('found');
    expect(selected.images[0]?.brand).toBe('MasterKit');
  });

  it('brand_alias does not match cyrillic or short loose brands', () => {
    expect(brandLooseKey('МАСТЕР КИТ')).toBe('');
    expect(
      selectLibraryPhotos(
        { brand: 'МАСТЕР КИТ', article: 'A-1' },
        item([image('c'.repeat(64), 'A-1', 'MasterKit', 'brand_alias')], 'brand_alias'),
      ).status,
    ).toBe('missing');
    expect(
      selectLibraryPhotos(
        { brand: 'AB', article: 'A-1' },
        item([image('d'.repeat(64), 'A-1', 'ABC', 'brand_alias')], 'brand_alias'),
      ).status,
    ).toBe('missing');
  });

  it('article_variant matches leading-zero variants only', () => {
    expect(articleLooseKey('019904')).toBe('19904');
    expect(
      selectLibraryPhotos(
        { brand: 'BOSCH', article: '019904' },
        {
          brand: 'BOSCH',
          article: '019904',
          status: 'found',
          matchMode: 'article_variant',
          images: [image('b'.repeat(64), '19904', 'BOSCH', 'article_variant')],
        },
      ).status,
    ).toBe('found');
  });

  it('old server without matchMode keeps exact matching', () => {
    const selected = selectLibraryPhotos(
      { brand: 'BOSCH', article: 'A 1' },
      {
        brand: 'BOSCH',
        article: 'A-1',
        status: 'found',
        matchMode: null,
        images: [image('1'.repeat(64), 'A-1', 'BOSCH', null)],
      },
    );
    expect(selected.status).toBe('found');
    expect(selected.images[0]?.article).toBe('A-1');
  });
});

describe('task-134: >20k pairs are traversed by fillAvitoPhotos', () => {
  it('25k cached pairs are all skipped (including pairs beyond 20k)', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);

    const [source] = await ctx.db
      .insert(supplierPriceSources)
      .values({
        companyId: company.id,
        supplierId: 'rossko',
        name: 'QA 25k pairs',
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
        rowCount: 25_000,
        status: 'active',
        activatedAt: new Date(),
      })
      .returning();
    if (version === undefined) throw new Error('version');

    const pairCount = 25_000;
    const pairs = Array.from({ length: pairCount }, (_, index) => ({
      brand: `QA-BRAND-${index}`,
      article: `QA-ART-${index}`,
    }));
    const offers = pairs.map((pair, index) => ({
      companyId: company.id,
      versionId: version.id,
      brand: pair.brand,
      article: pair.article,
      priceKopecks: 1_000 + index,
    }));
    for (let index = 0; index < offers.length; index += 1_000) {
      await ctx.db.insert(priceImportedOffers).values(offers.slice(index, index + 1_000));
    }

    const cache = pairs.map((pair) => {
      const key = avitoPhotoKey(pair.brand, pair.article);
      return {
        companyId: company.id,
        brandNorm: key.brandNorm,
        articleNorm: key.articleNorm,
        status: 'found',
        sha256: 'a'.repeat(64),
        source: 'library',
        sourceDomain: 'example.test',
        trust: 'manufacturer',
        storageKey: null,
      };
    });
    for (let index = 0; index < cache.length; index += 1_000) {
      await ctx.db.insert(avitoPhotoCache).values(cache.slice(index, index + 1_000));
    }

    const listed = await listPricePairs(ctx.db, company.id);
    expect(listed).toHaveLength(pairCount);
    expect(new Set(listed.map((pair) => `${pair.brand}|${pair.article}`)).size).toBe(pairCount);

    const result = await fillAvitoPhotos(ctx.db, {
      companyId: company.id,
      limit: 20_000,
      transport: {
        fetch: async () => {
          throw new Error('network must not be used for cached pairs');
        },
      },
      sleep: async () => undefined,
    });

    expect(result.attempted).toBe(0);
    expect(result.cachedSkipped).toBe(pairCount);
    expect(result.limitReached).toBe(false);
  }, 180_000);
});
