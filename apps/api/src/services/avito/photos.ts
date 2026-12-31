import type { PhotoBulkLookup } from '../photo-library/client.js';

export interface AvitoPhotoSelection {
  readonly status: 'found' | 'missing' | 'ambiguous';
  readonly images: readonly {
    readonly sha256: string;
    readonly photoId: string;
    readonly mime: string;
    readonly size: number;
    readonly brand: string;
    readonly article: string;
  }[];
}

const MAX_DISTINCT_PHOTOS = 10;

/** NFC + trim + upper (как productKey), без удаления пунктуации/нулей. */
export function normalizePhotoIdentity(value: string): string {
  return value.normalize('NFC').trim().toUpperCase();
}

/** Вариант, отличающийся только пробелами и ASCII-дефисами. */
export function photoVariantKey(value: string): string {
  return normalizePhotoIdentity(value).replace(/[\s-]+/gu, '');
}

/**
 * Loose-ключ бренда/артикула для server matchMode brand_alias/article_variant:
 * NFC + upper, остаются только A-Z0-9. Кириллица/пунктуация → пустой ключ
 * (такие значения для alias не используются).
 */
export function brandLooseKey(value: string): string {
  return value.normalize('NFC').toUpperCase().replace(/[^A-Z0-9]/gu, '');
}

/**
 * Loose-ключ артикула: как brandLooseKey, плюс схлопывание ведущих нулей —
 * серверный matchMode article_variant покрывает 019904 ↔ 19904.
 */
export function articleLooseKey(value: string): string {
  const loose = brandLooseKey(value).replace(/^0+/u, '');
  return loose.length > 0 ? loose : brandLooseKey(value);
}

function matchModeOf(image: PhotoBulkLookup['images'][number], item: PhotoBulkLookup): string | null {
  return image.matchMode ?? item.matchMode;
}

/** Loose-совпадение по правилам matchMode; exact-фаза всегда проверяется раньше. */
function looseMatch(
  image: PhotoBulkLookup['images'][number],
  item: PhotoBulkLookup,
  requested: { readonly brand: string; readonly article: string },
): boolean {
  const mode = matchModeOf(image, item);
  if (mode !== 'brand_alias' && mode !== 'article_variant') return false;
  const identity = imageIdentity(image, item);

  if (mode === 'brand_alias') {
    const wantedBrand = brandLooseKey(requested.brand);
    const candidateBrand = brandLooseKey(identity.brand);
    if (wantedBrand.length < 3 || candidateBrand.length < 3 || wantedBrand !== candidateBrand) return false;

    return (
      normalizePhotoIdentity(identity.article) === normalizePhotoIdentity(requested.article) ||
      photoVariantKey(identity.article) === photoVariantKey(requested.article)
    );
  }

  const wantedArticle = articleLooseKey(requested.article);
  const candidateArticle = articleLooseKey(identity.article);
  return (
    normalizePhotoIdentity(identity.brand) === normalizePhotoIdentity(requested.brand) &&
    wantedArticle.length > 0 &&
    candidateArticle.length > 0 &&
    wantedArticle === candidateArticle
  );
}

function imageIdentity(
  image: PhotoBulkLookup['images'][number],
  item: PhotoBulkLookup,
): { brand: string; article: string } {
  return {
    brand: image.sourceBrand ?? item.brand,
    article: image.sourceArticle ?? item.article,
  };
}

/**
 * Отбор фото для одной пары brand+article:
 * 1) точные совпадения brand+article; 2) единственный вариант article,
 * отличающийся только пробелами/ASCII-дефисами; иначе ambiguous/missing.
 */
export function selectLibraryPhotos(
  requested: { readonly brand: string; readonly article: string },
  item: PhotoBulkLookup | undefined,
): AvitoPhotoSelection {
  if (item === undefined || item.status === 'missing' || item.status === 'unavailable') {
    return { status: 'missing', images: [] };
  }
  if (item.status === 'ambiguous') return { status: 'ambiguous', images: [] };

  const wantedBrand = normalizePhotoIdentity(requested.brand);
  const wantedArticle = normalizePhotoIdentity(requested.article);
  const wantedVariant = photoVariantKey(requested.article);
  const exact = item.images.filter((image) => {
    const identity = imageIdentity(image, item);

    return (
      normalizePhotoIdentity(identity.brand) === wantedBrand &&
      normalizePhotoIdentity(identity.article) === wantedArticle
    );
  });
  let matches = exact;

  if (matches.length === 0) {
    const variants = item.images.filter((image) => {
      const identity = imageIdentity(image, item);

      return (
        normalizePhotoIdentity(identity.brand) === wantedBrand &&
        photoVariantKey(identity.article) === wantedVariant
      );
    });
    const distinctArticles = new Set(
      variants.map((image) => normalizePhotoIdentity(imageIdentity(image, item).article)),
    );

    if (distinctArticles.size > 1) return { status: 'ambiguous', images: [] };
    matches = variants;
  }

  // Сервер мог сопоставить пару как brand_alias/article_variant: exact уже
  // проверен выше и имеет приоритет; loose-совпадения допускаются только для
  // известных matchMode, с непустыми loose-ключами и коротким alias-брендом ≥3.
  if (matches.length === 0) {
    const loose = item.images.filter((image) => looseMatch(image, item, requested));
    const distinctIdentities = new Set(
      loose.map((image) => {
        const identity = imageIdentity(image, item);
        return `${normalizePhotoIdentity(identity.brand)}\u0000${normalizePhotoIdentity(identity.article)}`;
      }),
    );
    if (distinctIdentities.size > 1) return { status: 'ambiguous', images: [] };
    matches = loose;
  }

  const unique = new Map<string, AvitoPhotoSelection['images'][number]>();

  for (const image of matches) {
    const identity = imageIdentity(image, item);
    const candidate = {
      sha256: image.id,
      photoId: image.photoId,
      mime: image.mime,
      size: image.size,
      brand: identity.brand,
      article: identity.article,
    };
    const previous = unique.get(image.id);

    if (previous !== undefined && (previous.mime !== candidate.mime || previous.size !== candidate.size)) {
      return { status: 'ambiguous', images: [] };
    }
    unique.set(image.id, candidate);
  }

  const images = [...unique.values()]
    .sort((left, right) => (left.sha256 < right.sha256 ? -1 : left.sha256 > right.sha256 ? 1 : 0))
    .slice(0, MAX_DISTINCT_PHOTOS);

  return images.length === 0 ? { status: 'missing', images: [] } : { status: 'found', images };
}

export const AVITO_MAX_PHOTOS_PER_AD = MAX_DISTINCT_PHOTOS;
