import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { AVITO_PHOTOS_ROOT, resolveAvitoPhotoStorageKey } from './avito-photos/storage.js';
import { AVITO_EXPORTS_ROOT, resolveAvitoStorageKey } from './avito/storage.js';
import { fapiPhotoStorageKey, readFapiPhoto } from './fapi-photo/storage.js';
import { PRICE_FILES_ROOT, resolvePriceStorageKey } from './price-import/storage.js';
import { PRICE_MAIL_ROOT, resolveMailStorageKey } from './price-mail/storage.js';

describe('portable relative storage keys', () => {
  const company = randomUUID();
  it.each([
    ['price-files', PRICE_FILES_ROOT, resolvePriceStorageKey, 'prices.csv'],
    ['price-mail', PRICE_MAIL_ROOT, resolveMailStorageKey, 'feed.eml'],
    ['avito-exports', AVITO_EXPORTS_ROOT, resolveAvitoStorageKey, 'feed.xml'],
    ['avito-photos', AVITO_PHOTOS_ROOT, resolveAvitoPhotoStorageKey, 'photo.jpg'],
  ] as const)('resolves nested %s keys using the native filesystem separator', (subdir, root, resolveKey, name) => {
    expect(resolveKey(`var/${subdir}/${company}/${name}`)).toBe(join(root, company, name));
  });

  it('accepts an ordinary uncached FAPI photo key as a cache miss', () => {
    expect(readFapiPhoto(fapiPhotoStorageKey(company, 'a'.repeat(64)))).toBeNull();
  });
});
