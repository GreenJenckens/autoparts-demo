const IMAGE_URL_PATTERN = /https?:\\?\/\\?\/[^"'\s<>\\]+?\.(?:jpe?g|png|webp)(?:\?[^"'\s<>]*)?/giu;
const META_PATTERN = /<meta\b[^>]*>/giu;
const IMG_PATTERN = /<img\b[^>]*>/giu;
const ATTR_PATTERN = /([a-zA-Z:-]+)\s*=\s*["']([^"']*)["']/gu;

function decodeHtml(value: string): string {
  return value
    .replace(/\\u0026/giu, '&')
    .replace(/&amp;/giu, '&')
    .replace(/&quot;/giu, '"')
    .replace(/\\\//gu, '/')
    .trim();
}

function attributes(tag: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const match of tag.matchAll(ATTR_PATTERN)) {
    const name = match[1]?.toLowerCase();
    const value = match[2];
    if (name !== undefined && value !== undefined && !(name in result)) result[name] = value;
  }
  return result;
}

function pushUrl(result: string[], raw: string, pageUrl: string): void {
  const cleaned = decodeHtml(raw);
  if (cleaned.length === 0 || cleaned.startsWith('data:')) return;
  let resolved: URL;
  try {
    resolved = new URL(cleaned, pageUrl);
  } catch {
    return;
  }
  if (resolved.protocol !== 'https:') return;
  if (!/\.(?:jpe?g|png|webp)(?:\?|$)/iu.test(resolved.pathname + resolved.search) && !resolved.pathname.includes('/images')) {
    return;
  }
  result.push(resolved.toString());
}

/**
 * Достаёт вероятные URL картинок из HTML/JSON встроенных данных:
 * og:image/twitter:image, <img src/data-src/data-original>, экранированные
 * JSON-URL (Google `ou`, Yandex `origUrl`), абсолютные ссылки на изображения.
 */
export function extractImageUrls(html: string, pageUrl: string): string[] {
  const result: string[] = [];
  // Google/Yandex отдают URL в JSON с экранированными слэшами: https:\/\/…
  const normalized = html.replace(/\\\//gu, '/').replace(/\\u0026/giu, '&');

  for (const tag of normalized.match(META_PATTERN) ?? []) {
    const attrs = attributes(tag);
    const key = (attrs['property'] ?? attrs['name'] ?? '').toLowerCase();
    if (key === 'og:image' || key === 'og:image:url' || key === 'og:image:secure_url' || key === 'twitter:image') {
      if (attrs['content'] !== undefined) pushUrl(result, attrs['content'], pageUrl);
    }
  }

  for (const tag of normalized.match(IMG_PATTERN) ?? []) {
    const attrs = attributes(tag);
    for (const key of ['src', 'data-src', 'data-original']) {
      const value = attrs[key];
      if (value !== undefined) pushUrl(result, value, pageUrl);
    }
  }

  for (const match of normalized.matchAll(IMAGE_URL_PATTERN)) {
    if (match[0] !== undefined) pushUrl(result, match[0], pageUrl);
  }

  return [...new Set(result)];
}

/** Признаки капчи/блокировки поисковика: дальше не долбим и не ретраим. */
export function looksLikeCaptcha(status: number, html: string): boolean {
  if (status === 403 || status === 429) return true;
  return /captcha|recaptcha|unusual traffic|подтвердите, что вы не робот|access denied|are you a robot/iu.test(html);
}
