import { describe, expect, it } from 'vitest';

import { buildAdsXml } from './domain.js';
import {
  AVITO_MAX_PHOTOS_PER_AD,
  articleLooseKey,
  brandLooseKey,
  normalizePhotoIdentity,
  photoVariantKey,
  selectLibraryPhotos,
} from './photos.js';
import type { PhotoBulkLookup } from '../photo-library/client.js';

function image(
  id: string,
  sourceArticle: string,
  sourceBrand = 'BOSCH',
  matchMode: string | null = null,
) {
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
  status: PhotoBulkLookup['status'] = 'found',
  matchMode: string | null = null,
): PhotoBulkLookup {
  return { brand: 'BOSCH', article: 'A-1', status, images, matchMode };
}

describe('10I2: сопоставление фото', () => {
  it('exact brand+article, затем уникальный variant по пробелам/дефисам', () => {
    const exact = selectLibraryPhotos({ brand: 'bosch', article: 'a-1' }, item([image('1'.repeat(64), 'A-1')]));
    expect(exact.status).toBe('found');
    expect(exact.images[0]?.sha256).toBe('1'.repeat(64));

    const variant = selectLibraryPhotos(
      { brand: 'BOSCH', article: 'A 1' },
      item([image('2'.repeat(64), 'A-1')]),
    );
    expect(variant.status).toBe('found');
    expect(photoVariantKey('A 1')).toBe(photoVariantKey('A-1'));
    expect(normalizePhotoIdentity(' a-1 ')).toBe('A-1');
  });

  it('несколько вариантов → ambiguous; missing; max 10 distinct', () => {
    const ambiguous = selectLibraryPhotos(
      { brand: 'BOSCH', article: 'A1' },
      item([image('3'.repeat(64), 'A-1'), image('4'.repeat(64), 'A 1')]),
    );
    expect(ambiguous.status).toBe('ambiguous');

    expect(selectLibraryPhotos({ brand: 'BOSCH', article: 'A-1' }, item([], 'missing')).status).toBe('missing');
    expect(selectLibraryPhotos({ brand: 'BOSCH', article: 'A-1' }, undefined).status).toBe('missing');

    const many = selectLibraryPhotos(
      { brand: 'BOSCH', article: 'A-1' },
      item(Array.from({ length: 12 }, (_value, index) => image((index + 10).toString(16).padStart(64, '0'), 'A-1'))),
    );
    expect(many.status).toBe('found');
    expect(many.images).toHaveLength(AVITO_MAX_PHOTOS_PER_AD);
  });
});

describe('10I2: <Images> в ads XML', () => {
  it('пишет структуру Image/Url с экранированием, stock не использует', () => {
    const result = buildAdsXml([
      {
        adId: '1'.repeat(24),
        productKey: 'k1',
        priceKopecks: 123_456,
        title: 'BOSCH A-1',
        description: 'Описание',
        brand: 'BOSCH',
        category: 'Запчасти',
        goodsType: '',
        adType: '',
        condition: 'Новое',
        availability: 'В наличии',
        managerName: '',
        contactPhone: '',
        address: 'Москва',
        images: [
          'https://crm.example.test/api/public/avito/photos/p/1'.replace('1', 'a'),
          'https://crm.example.test/photo?a=1&b=2',
        ],
      },
    ]);

    expect(result.xml).toContain('<Images>');
    expect(result.xml).toContain('<Image url=');
    expect(result.xml).toContain('<Image url="https://crm.example.test/api/public/avito/photos/p/a" />');
    expect(result.xml).toContain('<Image url="https://crm.example.test/photo?a=1&amp;b=2" />');
    expect(result.xml.indexOf('<Images>')).toBeGreaterThan(result.xml.indexOf('</Address>'));
  });
});

describe('10L: matchMode brand_alias/article_variant', () => {
  it('brand_alias: MasterKit ↔ MASTER KIT по loose-ключу бренда', () => {
    expect(brandLooseKey('MASTER KIT')).toBe('MASTERKIT');
    expect(brandLooseKey('MasterKit')).toBe('MASTERKIT');

    const selected = selectLibraryPhotos(
      { brand: 'MASTER KIT', article: 'A-1' },
      item([image('a'.repeat(64), 'A-1', 'MasterKit', 'brand_alias')], 'found', 'brand_alias'),
    );
    expect(selected.status).toBe('found');
    expect(selected.images[0]).toMatchObject({ brand: 'MasterKit', article: 'A-1' });
  });

  it('article_variant: 019904 ↔ 19904 по loose-ключу артикула', () => {
    expect(articleLooseKey('019904')).toBe('19904');

    const selected = selectLibraryPhotos(
      { brand: 'BOSCH', article: '019904' },
      item([image('b'.repeat(64), '19904', 'BOSCH', 'article_variant')], 'found', 'article_variant'),
    );
    expect(selected.status).toBe('found');
    expect(selected.images[0]).toMatchObject({ brand: 'BOSCH', article: '19904' });
  });

  it('alias с пустым loose-брендом (кириллица) не матчится', () => {
    expect(brandLooseKey('МАСТЕР КИТ')).toBe('');

    const selected = selectLibraryPhotos(
      { brand: 'МАСТЕР КИТ', article: 'A-1' },
      item([image('c'.repeat(64), 'A-1', 'MasterKit', 'brand_alias')], 'found', 'brand_alias'),
    );
    expect(selected.status).toBe('missing');
  });

  it('alias не применяется для loose-бренда короче 3 символов', () => {
    const selected = selectLibraryPhotos(
      { brand: 'AB', article: 'A-1' },
      item([image('d'.repeat(64), 'A-1', 'ABC', 'brand_alias')], 'found', 'brand_alias'),
    );
    expect(selected.status).toBe('missing');
  });

  it('exact имеет приоритет над alias', () => {
    const exactSha = 'e'.repeat(64);
    const aliasSha = 'f'.repeat(64);
    const selected = selectLibraryPhotos(
      { brand: 'MASTER KIT', article: 'A-1' },
      item(
        [
          image(exactSha, 'A-1', 'MASTER KIT', 'brand_alias'),
          image(aliasSha, 'A-1', 'MasterKit', 'brand_alias'),
        ],
        'found',
        'brand_alias',
      ),
    );
    expect(selected.status).toBe('found');
    expect(selected.images.map((entry) => entry.sha256)).toEqual([exactSha]);
  });

  it('exact-логика с пробелами/дефисами не сломана и работает без matchMode', () => {
    const selected = selectLibraryPhotos(
      { brand: 'BOSCH', article: 'A 1' },
      item([image('1'.repeat(64), 'A-1')]),
    );
    expect(selected.status).toBe('found');
    expect(selected.images[0]?.article).toBe('A-1');
  });
});
