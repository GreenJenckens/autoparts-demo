import { extractImageUrls, looksLikeCaptcha } from './html';
import { evaluatePhotoUrl, trustedSiteDomains } from './policy';
import { SEARCH_ENGINE_PROVIDERS, type PhotoSearchEngineProvider } from './providers';
import {
  PHOTO_MAX_BYTES,
  PHOTO_TIMEOUT_MS,
  PhotoHttpError,
  type PhotoAttempt,
  type PhotoAttemptReason,
  type PhotoHttpTransport,
  type PhotoSearchResult,
  type PhotoSupplierProvider,
} from './types';
import { validatePhotoBytes, type PhotoValidation } from './validation';

const MAX_CANDIDATES_PER_PROVIDER = 5;
const MAX_HTML_BYTES = 2 * 1024 * 1024;

interface Provider {
  readonly source: PhotoSupplierProvider['source'] | PhotoSearchEngineProvider['source'];
  searchUrl(brand: string, article: string): string;
}

export interface SearchAvitoPhotosInput {
  readonly brand: string;
  readonly article: string;
  readonly transport: PhotoHttpTransport;
  readonly providers: readonly PhotoSupplierProvider[];
  /** Ложь — не обращаться к Google/Yandex (для тестов/оффлайн-режима). */
  readonly useSearchEngines?: boolean;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
}

function transportReason(error: unknown): PhotoAttemptReason {
  if (error instanceof PhotoHttpError) {
    if (error.code === 'timeout') return 'timeout';
    return 'network_error';
  }
  return 'network_error';
}

/**
 * Поиск одного фото: сайты поставщиков (в переданном порядке) → Google → Yandex.
 * Останавливается на первом валидном изображении; капчу не обходит и не ретраит.
 */
export async function searchAvitoPhotos(input: SearchAvitoPhotosInput): Promise<PhotoSearchResult> {
  const attempts: PhotoAttempt[] = [];
  const timeoutMs = input.timeoutMs ?? PHOTO_TIMEOUT_MS;
  const maxBytes = input.maxBytes ?? PHOTO_MAX_BYTES;
  let captcha = false;
  const siteProviders: readonly Provider[] =
    input.useSearchEngines === false || String(process.env['AVITO_PHOTO_SITE_QUERIES'] ?? '0') !== '1'
      ? []
      : trustedSiteDomains(input.brand).slice(0, 4).map((domain) => ({
          source: 'yandex' as const,
          searchUrl: (brand: string, article: string) =>
            `https://yandex.ru/images/search?text=${encodeURIComponent(`site:${domain} ${brand} ${article}`)}`,
        }));
  const providers: readonly Provider[] = [
    ...input.providers,
    ...siteProviders,
    ...(input.useSearchEngines === false ? [] : SEARCH_ENGINE_PROVIDERS),
  ];

  for (const provider of providers) {
    let page;
    try {
      page = await input.transport.fetch({
        url: provider.searchUrl(input.brand, input.article),
        timeoutMs,
        maxBytes: MAX_HTML_BYTES,
      });
    } catch (error) {
      attempts.push({ source: provider.source, reason: transportReason(error) });
      continue;
    }

    const html = page.body.toString('utf8');

    if (looksLikeCaptcha(page.status, html)) {
      captcha = true;
      attempts.push({ source: provider.source, reason: 'captcha', httpStatus: page.status });
      continue;
    }
    if (page.status !== 200) {
      attempts.push({ source: provider.source, reason: 'http_error', httpStatus: page.status });
      continue;
    }

    const extracted = extractImageUrls(html, page.url);
    const ranked = extracted
      .map((url) => ({ url, decision: evaluatePhotoUrl(url, page.url, input.brand) }))
      .filter((entry) => entry.decision.allowed)
      .sort((left, right) => {
        const rank = { manufacturer: 0, supplier: 1, external: 2 } as const;
        return rank[left.decision.trust] - rank[right.decision.trust];
      })
      .slice(0, MAX_CANDIDATES_PER_PROVIDER);
    if (extracted.length > 0 && ranked.length === 0) {
      attempts.push({ source: provider.source, reason: 'denied' });
      continue;
    }
    if (ranked.length === 0) {
      attempts.push({ source: provider.source, reason: 'no_candidates' });
      continue;
    }

    let sawInvalid = false;
    for (const { url, decision } of ranked) {
      let image;
      try {
        image = await input.transport.fetch({
          url,
          timeoutMs,
          maxBytes,
          headers: { accept: 'image/jpeg, image/png, image/webp' },
        });
      } catch {
        sawInvalid = true;
        continue;
      }
      if (image.status !== 200) {
        sawInvalid = true;
        continue;
      }
      const validation: PhotoValidation = validatePhotoBytes({
        bytes: image.body,
        contentType: image.headers['content-type'] ?? '',
        sourceUrl: url,
      });
      if (!validation.ok || validation.mime === undefined) {
        sawInvalid = true;
        continue;
      }

      return {
        status: 'found',
        attempts,
        candidate: {
          body: image.body,
          mime: validation.mime,
          size: image.body.length,
          width: validation.width,
          height: validation.height,
          sourceUrl: url,
          source: provider.source,
          sourceDomain: decision.domain,
          trust: decision.trust,
        },
      };
    }

    attempts.push({ source: provider.source, reason: sawInvalid ? 'invalid_image' : 'no_candidates' });
  }

  return { status: 'not_found', attempts, captcha };
}
