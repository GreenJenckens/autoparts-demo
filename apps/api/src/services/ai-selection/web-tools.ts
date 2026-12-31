/**
 * Сетевые инструменты агентного ИИ-подбора: веб-поиск (DuckDuckGo HTML → Lite,
 * при недоступности и наличии артикула — автокаталоги exist.ru / emex.ru /
 * autopiter.ru) и безопасное чтение HTTPS-страниц.
 *
 * Безопасность:
 * - поиск никогда не получает VIN (проверяется до запроса в toolkit);
 * - web_fetch разрешает только https на 443 без логина/пароля, проверяет DNS
 *   каждого хоста (включая каждый redirect) и запрещает любые не-публичные
 *   адреса (loopback, RFC1918, link-local, CGNAT, ULA, IPv4-mapped и т.п.);
 * - ответы ограничены по размеру и времени, текст очищается от HTML;
 * - наружу возвращаются только структурированные результаты, без stack trace.
 */
import { lookup as nodeDnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export const WEB_SEARCH_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/192.0.2.1';

const BROWSER_HEADERS: Readonly<Record<string, string>> = {
  'user-agent': WEB_SEARCH_USER_AGENT,
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.5',
  'accept-language': 'ru-RU,ru;q=0.9,en;q=0.8',
};

const SEARCH_HEADERS: Readonly<Record<string, string>> = {
  ...BROWSER_HEADERS,
  accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
};

export const WEB_SEARCH_TTL_MS = 15 * 60 * 1_000;
export const WEB_SEARCH_CACHE_MAX = 100;
/** Пауза для конкретного endpoint DuckDuckGo после HTTP 202 / captcha. */
export const WEB_SEARCH_COOLDOWN_MS = 3 * 60 * 1_000;
export const WEB_SEARCH_TIMEOUT_MS = 9_000;
export const PARTS_CATALOG_TIMEOUT_MS = 8_000;
export const WEB_FETCH_TIMEOUT_MS = 9_000;
export const WEB_FETCH_MAX_REDIRECTS = 3;
export const WEB_FETCH_MAX_URL_LENGTH = 2_048;
/** Максимум прочитанных байт тела ответа (fetch уже декомпрессирует gzip/br). */
export const WEB_RESPONSE_MAX_BYTES = 1_500_000;
export const WEB_FETCH_MAX_TEXT_CHARS = 7_000;

const SEARCH_ENDPOINTS = {
  html: 'https://html.duckduckgo.com/html/?q=',
  lite: 'https://lite.duckduckgo.com/lite/?q=',
} as const;

type SearchEndpoint = keyof typeof SEARCH_ENDPOINTS;

export interface WebSearchResultItem {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
}

export type WebSearchToolResult =
  | {
      readonly ok: true;
      readonly provider: 'duckduckgo' | 'parts_catalogs';
      readonly query: string;
      /** Артикул, по которому сработал fallback автокаталогов (только parts_catalogs). */
      readonly article?: string;
      readonly results: readonly WebSearchResultItem[];
      readonly count: number;
      readonly fromCache: boolean;
      readonly warnings?: readonly string[];
    }
  | {
      readonly ok: false;
      readonly available: boolean;
      readonly code: string;
      readonly message: string;
      readonly retryable?: boolean;
    };

export type WebFetchToolResult =
  | {
      readonly ok: true;
      readonly url: string;
      readonly finalUrl: string;
      readonly title: string;
      readonly text: string;
      readonly truncated: boolean;
      readonly contentType: string;
    }
  | {
      readonly ok: false;
      readonly available: boolean;
      readonly code: string;
      readonly message: string;
      readonly retryable?: boolean;
    };

export interface WebSearchOutcome {
  readonly result: WebSearchToolResult;
  readonly summary: string;
}

export interface WebFetchOutcome {
  readonly result: WebFetchToolResult;
  readonly summary: string;
}

export interface WebSearchDeps {
  readonly fetchImpl: typeof fetch;
  readonly now: () => Date;
}

export interface DnsAddress {
  readonly address: string;
  readonly family: number;
}

export type DnsLookup = (host: string) => Promise<readonly DnsAddress[]>;

export interface WebFetchDeps {
  readonly fetchImpl: typeof fetch;
  readonly now: () => Date;
  /** DI для тестов; production — node:dns/promises.lookup(host, {all:true,verbatim:true}). */
  readonly dnsLookup?: DnsLookup;
}

const defaultDnsLookup: DnsLookup = async (host) => {
  const rows = await nodeDnsLookup(host, { all: true, verbatim: true });
  return rows.map((row) => ({ address: row.address, family: row.family }));
};

// ---------------------------------------------------------------------------
// Module-level cache/cooldown поиска (как требует контракт; сбрасывается в тестах).
// ---------------------------------------------------------------------------

interface CachedSearchPayload {
  readonly provider: 'duckduckgo' | 'parts_catalogs';
  readonly article?: string;
  readonly results: readonly WebSearchResultItem[];
  readonly warnings?: readonly string[];
}

interface SearchCacheEntry {
  readonly expiresAt: number;
  readonly payload: CachedSearchPayload;
}

const searchCache = new Map<string, SearchCacheEntry>();
const endpointCooldownUntil = new Map<SearchEndpoint, number>();

/** Сброс module-level кэша/cooldown (изоляция тестов). */
export function resetWebToolsStateForTests(): void {
  searchCache.clear();
  endpointCooldownUntil.clear();
}

// ---------------------------------------------------------------------------
// HTML helpers
// ---------------------------------------------------------------------------

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  laquo: '«',
  raquo: '»',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  rsquo: '’',
  lsquo: '‘',
  ldquo: '“',
  rdquo: '”',
  bull: '•',
  middot: '·',
  copy: '©',
  reg: '®',
  trade: '™',
};

/** Декодирует типовые HTML-сущности (именованные и числовые); &amp; — в один проход. */
export function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/g, (whole, body: string) => {
    if (body.startsWith('#')) {
      const hex = body[1] === 'x' || body[1] === 'X';
      const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return whole;
      try {
        return String.fromCodePoint(code);
      } catch {
        return whole;
      }
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
  });
}

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/gu, ' ').trim();
}

function stripHtmlTags(html: string): string {
  let out = html.replace(/<!--[\s\S]*?-->/g, ' ');
  // Содержимое script/style/etc. не является текстом страницы и опасно для промпта.
  out = out.replace(/<(script|style|noscript|svg|template|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ');
  out = out.replace(/<(script|style|noscript|svg|template|head)\b[^>]*\/\s*>/gi, ' ');
  // Строчные теги (b/strong/span/a/…) удаляем без пробела, чтобы не рвать слова
  // и пунктуацию внутри сниппетов/абзацев («амортизаторы<em>.</em>»).
  out = out.replace(
    /<\/?(?:a|abbr|b|bdi|bdo|cite|code|data|dfn|em|font|i|kbd|mark|q|s|samp|small|span|strong|sub|sup|time|u|var|wbr)\b[^>]*>/gi,
    '',
  );
  out = out.replace(/<[^>]*>/g, ' ');
  return out;
}

/** HTML → плоский текст: без script/style/тегов, с декодированием сущностей. */
export function htmlToPlainText(html: string): string {
  return collapseWhitespace(decodeHtmlEntities(stripHtmlTags(html)));
}

function truncateChars(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

function cleanHtmlFragment(fragment: string, maxChars: number): string {
  return truncateChars(htmlToPlainText(fragment), maxChars);
}

function extractHtmlTitle(html: string): string {
  const match = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html);
  return match === null ? '' : cleanHtmlFragment(match[1] ?? '', 300);
}

function getAttr(attrs: string, name: string): string | null {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const match = re.exec(attrs);
  if (match === null) return null;
  return match[1] ?? match[2] ?? match[3] ?? null;
}

function hasClass(attrs: string, className: string): boolean {
  const raw = getAttr(attrs, 'class');
  if (raw === null) return false;
  return raw.split(/\s+/u).includes(className);
}

interface ParsedAnchor {
  readonly start: number;
  readonly end: number;
  readonly attrs: string;
  readonly inner: string;
}

function collectAnchors(html: string): ParsedAnchor[] {
  const anchors: ParsedAnchor[] = [];
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi;
  for (const match of html.matchAll(re)) {
    const start = match.index ?? 0;
    anchors.push({
      start,
      end: start + match[0].length,
      attrs: match[1] ?? '',
      inner: match[2] ?? '',
    });
  }
  return anchors;
}

/** Ищет первый элемент с указанным CSS-классом и возвращает его внутренний HTML. */
function extractElementByClass(segment: string, className: string): string | null {
  const openRe = /<([a-z][a-z0-9]*)\b([^>]*)>/gi;
  let match: RegExpExecArray | null;
  while ((match = openRe.exec(segment)) !== null) {
    if (!hasClass(match[2] ?? '', className)) continue;
    const tag = (match[1] ?? '').toLowerCase();
    const rest = segment.slice((match.index ?? 0) + match[0].length);
    const close = new RegExp(`<\\/${tag}\\s*>`, 'i').exec(rest);
    if (close === null) return null;
    return rest.slice(0, close.index ?? 0);
  }
  return null;
}

/**
 * Разворачивает ссылку DuckDuckGo (`/l/?uddg=<encoded>`) и пропускает только
 * http/https без userinfo. Внутренние ссылки DDG (реклама y.js и т.п.) — null.
 */
function resolveResultUrl(rawHref: string): string | null {
  const href = rawHref.trim();
  if (href.length === 0) return null;
  let parsed: URL;
  try {
    parsed = new URL(href, 'https://duckduckgo.com/');
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  const isDuck = host === 'duckduckgo.com' || host.endsWith('.duckduckgo.com');
  if (isDuck) {
    if (parsed.pathname === '/l/' || parsed.pathname.startsWith('/l/')) {
      const target = parsed.searchParams.get('uddg');
      if (target === null || target.trim().length === 0) return null;
      try {
        parsed = new URL(target);
      } catch {
        return null;
      }
    } else {
      return null;
    }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username.length > 0 || parsed.password.length > 0) return null;
  if (parsed.href.length > 1_000) return null;
  return parsed.href;
}

interface SearchParseConfig {
  readonly linkClass: string;
  readonly snippetClass: string;
}

const HTML_PARSE: SearchParseConfig = { linkClass: 'result__a', snippetClass: 'result__snippet' };
const LITE_PARSE: SearchParseConfig = { linkClass: 'result-link', snippetClass: 'result-snippet' };

function parseDuckResults(html: string, config: SearchParseConfig): WebSearchResultItem[] {
  const anchors = collectAnchors(html);
  const linkIndexes: number[] = [];
  for (let i = 0; i < anchors.length; i += 1) {
    if (hasClass(anchors[i]?.attrs ?? '', config.linkClass)) linkIndexes.push(i);
  }

  const results: WebSearchResultItem[] = [];
  const seen = new Set<string>();
  for (let n = 0; n < linkIndexes.length && results.length < 16; n += 1) {
    const index = linkIndexes[n] ?? 0;
    const anchor = anchors[index];
    if (anchor === undefined) continue;
    const rawHref = getAttr(anchor.attrs, 'href');
    if (rawHref === null) continue;
    const url = resolveResultUrl(decodeHtmlEntities(rawHref));
    if (url === null || seen.has(url)) continue;
    const title = cleanHtmlFragment(anchor.inner, 160);
    if (title.length === 0) continue;
    const nextIndex = linkIndexes[n + 1];
    const segmentEnd = nextIndex === undefined ? html.length : (anchors[nextIndex]?.start ?? html.length);
    const segment = html.slice(anchor.end, segmentEnd);
    const rawSnippet = extractElementByClass(segment, config.snippetClass);
    const snippet = rawSnippet === null ? '' : cleanHtmlFragment(rawSnippet, 280);
    seen.add(url);
    results.push({ title, url, snippet });
  }
  return results;
}

/** Проверяет, похож ли текст на VIN-подобный токен (17 символов VIN-алфавита). */
export function containsVinLikeToken(value: string): boolean {
  const upper = value.toUpperCase();
  if (/(?<![A-Z0-9])[A-HJ-NPR-Z0-9]{17}(?![A-Z0-9])/u.test(upper)) return true;
  // Токен с разделителями внутри (например, «000DEMAC7T-0000003»).
  for (const token of upper.split(/\s+/u)) {
    const compact = token.replace(/[^A-Z0-9]/gu, '');
    if (compact.length === 17 && /^[A-HJ-NPR-Z0-9]{17}$/u.test(compact)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// HTTP helpers: ограниченное чтение тела, редиректы, таймаут
// ---------------------------------------------------------------------------

interface LimitedBody {
  readonly bytes: Uint8Array;
  readonly truncated: boolean;
}

async function readBodyLimited(response: Response, maxBytes: number): Promise<LimitedBody> {
  if (response.body === null || response.body === undefined) {
    const buffer = new Uint8Array(await response.arrayBuffer());
    return { bytes: buffer.slice(0, maxBytes), truncated: buffer.byteLength > maxBytes };
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value === undefined || value.byteLength === 0) continue;
      if (total + value.byteLength > maxBytes) {
        const remaining = maxBytes - total;
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
          total += remaining;
        }
        truncated = true;
        try {
          await reader.cancel();
        } catch {
          // поток уже закрыт
        }
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes: merged, truncated };
}

function decodeBytes(bytes: Uint8Array, contentTypeHeader: string): string {
  const match = /charset\s*=\s*"?([^";\s]+)"?/i.exec(contentTypeHeader);
  const charset = match?.[1]?.trim().toLowerCase() ?? '';
  if (charset.length > 0 && /^[a-z0-9._-]+$/i.test(charset)) {
    try {
      return new TextDecoder(charset).decode(bytes);
    } catch {
      // неизвестный charset → utf-8
    }
  }
  return new TextDecoder('utf-8').decode(bytes);
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function isTimeoutError(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false;
  const name = (error as { name?: unknown }).name;
  return name === 'TimeoutError' || name === 'AbortError';
}

async function cancelBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // ignore
  }
}

// ---------------------------------------------------------------------------
// web_search
// ---------------------------------------------------------------------------

function looksLikeCaptcha(html: string): boolean {
  return /anomaly-modal|anomaly detected|challenge-form|verify you are human|unusual traffic/iu.test(html);
}

type EndpointFetch =
  | { readonly status: 'ok'; readonly html: string }
  | { readonly status: 'limited' }
  | { readonly status: 'failed' };

async function fetchSearchEndpoint(url: string, fetchImpl: typeof fetch): Promise<EndpointFetch> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), WEB_SEARCH_TIMEOUT_MS);
  try {
    let current = url;
    for (let hop = 0; hop <= 3; hop += 1) {
      let response: Response;
      try {
        response = await fetchImpl(current, {
          method: 'GET',
          headers: SEARCH_HEADERS,
          redirect: 'manual',
          signal: controller.signal,
        });
      } catch {
        return { status: 'failed' };
      }
      if (REDIRECT_STATUSES.has(response.status)) {
        await cancelBody(response);
        const location = response.headers.get('location');
        if (location === null || location.trim().length === 0) return { status: 'failed' };
        let next: URL;
        try {
          next = new URL(location, current);
        } catch {
          return { status: 'failed' };
        }
        if (next.protocol !== 'https:' && next.protocol !== 'http:') return { status: 'failed' };
        current = next.href;
        continue;
      }
      if (response.status === 202 || response.status === 429) {
        await cancelBody(response);
        return { status: 'limited' };
      }
      if (!response.ok) {
        await cancelBody(response);
        return { status: 'failed' };
      }
      try {
        const body = await readBodyLimited(response, WEB_RESPONSE_MAX_BYTES);
        const html = decodeBytes(body.bytes, response.headers.get('content-type') ?? '');
        if (looksLikeCaptcha(html)) return { status: 'limited' };
        return { status: 'ok', html };
      } catch {
        return { status: 'failed' };
      }
    }
    return { status: 'failed' };
  } finally {
    clearTimeout(timer);
  }
}

const PARTS_CATALOG_WARNING =
  'Общий веб-поиск временно недоступен; проверены автокаталоги по артикулу.';
const SEARCH_HINT_NO_ARTICLE =
  'Общий веб-поиск временно недоступен. Можно искать по конкретному артикулу (web_search с артикулом — проверит автокаталоги) или открыть известный URL через web_fetch.';
const SEARCH_HINT_ARTICLE_FAILED =
  'Общий веб-поиск временно недоступен, а автокаталоги не дали результатов по артикулу. Попробуй другой артикул (web_search с артикулом) или открой известный URL через web_fetch.';

const PARTS_CATALOG_SOURCES = [
  { name: 'exist.ru', url: (encoded: string) => `https://www.exist.ru/Price/?pcode=${encoded}` },
  { name: 'emex.ru', url: (encoded: string) => `https://www.emex.ru/f?detailNum=${encoded}` },
  { name: 'autopiter.ru', url: (encoded: string) => `https://autopiter.ru/goods/${encoded}` },
] as const;

type PartsCatalogSource = (typeof PARTS_CATALOG_SOURCES)[number];

const YEAR_TOKEN_RE = /^(\d{4})(?:г|год|года|г\.)?$/iu;

/**
 * Извлекает из текстового поискового запроса первый правдоподобный артикул:
 * токен ≥4 символов из букв/цифр/дефиса/слэша/точки, содержащий цифру.
 * Не считает артикулами VIN, обычные слова, годы 1900–2100 и объёмы двигателя.
 */
export function extractSearchArticle(query: string): string | null {
  if (typeof query !== 'string') return null;
  const tokens = query.normalize('NFC').match(/[\p{L}\p{N}][\p{L}\p{N}./-]*/gu) ?? [];
  for (const raw of tokens) {
    const token = raw.replace(/^[./-]+|[./-]+$/gu, '');
    if (token.length < 4 || token.length > 40) continue;
    if (!/\d/u.test(token)) continue;
    if (!/^[\p{L}\p{N}./-]+$/u.test(token)) continue;
    const yearMatch = YEAR_TOKEN_RE.exec(token);
    if (yearMatch !== null) {
      const year = Number(yearMatch[1]);
      if (year >= 1900 && year <= 2100) continue;
    }
    if (/^\d[.,]\d[лl]?$/iu.test(token)) continue;
    if (containsVinLikeToken(token)) continue;
    return token;
  }
  return null;
}

function normalizeCatalogText(value: string): string {
  return value.normalize('NFC').toLowerCase().replace(/\s+/gu, '');
}

function compactCatalogText(value: string): string {
  return normalizeCatalogText(value).replace(/[-./\\_,]/gu, '');
}

function extractMetaDescription(html: string): string | null {
  let ogDescription: string | null = null;
  const metaRe = /<meta\b([^>]*)>/gi;
  for (const match of html.matchAll(metaRe)) {
    const attrs = match[1] ?? '';
    const key = (getAttr(attrs, 'name') ?? getAttr(attrs, 'property') ?? '').trim().toLowerCase();
    if (key !== 'description' && key !== 'og:description') continue;
    const content = getAttr(attrs, 'content');
    if (content === null) continue;
    const cleaned = cleanHtmlFragment(content, 400);
    if (cleaned.length === 0) continue;
    if (key === 'description') return cleaned;
    if (ogDescription === null) ogDescription = cleaned;
  }
  return ogDescription;
}

const CATALOG_ERROR_TITLE_PATTERNS: readonly RegExp[] = [
  /поиск\s+по\s+сайту/iu,
  /задан\s+пустой\s+запрос/iu,
  /страница\s+не\s+найдена/iu,
  /ничего\s+не\s+найдено/iu,
  /товар\s+не\s+найден/iu,
  /(?:^|\s)ошибка(?:\s|$|:)/iu,
  /\b404\b/u,
  /not\s+found/iu,
  /empty\s+query/iu,
];

function isCatalogTitleUsable(title: string, article: string): boolean {
  const cleaned = collapseWhitespace(title);
  if (cleaned.length < 2) return false;
  if (CATALOG_ERROR_TITLE_PATTERNS.some((pattern) => pattern.test(cleaned))) return false;
  const articleNorm = normalizeCatalogText(article);
  if (articleNorm.length < 4) return false;
  if (normalizeCatalogText(cleaned).includes(articleNorm)) return true;
  const articleCompact = compactCatalogText(article);
  return articleCompact.length >= 4 && compactCatalogText(cleaned).includes(articleCompact);
}

async function fetchPartsCatalogEntry(
  article: string,
  source: PartsCatalogSource,
  fetchImpl: typeof fetch,
): Promise<WebSearchResultItem | null> {
  const url = source.url(encodeURIComponent(article));
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: BROWSER_HEADERS,
      redirect: 'follow',
      signal: AbortSignal.timeout(PARTS_CATALOG_TIMEOUT_MS),
    });
  } catch {
    return null;
  }
  if (response.status !== 200) {
    await cancelBody(response);
    return null;
  }
  const contentType = response.headers.get('content-type') ?? '';
  const mime = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (mime !== 'text/html' && mime !== 'application/xhtml+xml') {
    await cancelBody(response);
    return null;
  }
  let html: string;
  try {
    const body = await readBodyLimited(response, WEB_RESPONSE_MAX_BYTES);
    html = decodeBytes(body.bytes, contentType);
  } catch {
    return null;
  }
  const title = truncateChars(extractHtmlTitle(html), 200);
  if (!isCatalogTitleUsable(title, article)) return null;
  const rawSnippet = extractMetaDescription(html);
  return {
    title,
    url,
    snippet: rawSnippet === null ? '' : truncateChars(rawSnippet, 400),
  };
}

async function fetchPartsCatalogResults(
  article: string,
  fetchImpl: typeof fetch,
): Promise<WebSearchResultItem[]> {
  const settled = await Promise.allSettled(
    PARTS_CATALOG_SOURCES.map((source) => fetchPartsCatalogEntry(article, source, fetchImpl)),
  );
  const items: WebSearchResultItem[] = [];
  for (const outcome of settled) {
    if (outcome.status === 'fulfilled' && outcome.value !== null) items.push(outcome.value);
  }
  return items;
}

function buildSearchOutcome(
  query: string,
  payload: CachedSearchPayload,
  limit: number,
  fromCache: boolean,
): WebSearchOutcome {
  const sliced = payload.results.slice(0, limit);
  if (payload.provider === 'parts_catalogs') {
    return {
      result: {
        ok: true,
        provider: 'parts_catalogs',
        query,
        article: payload.article ?? '',
        results: sliced,
        count: sliced.length,
        fromCache,
        warnings:
          payload.warnings !== undefined && payload.warnings.length > 0
            ? payload.warnings
            : [PARTS_CATALOG_WARNING],
      },
      summary: `Проверены автокаталоги по артикулу: ${sliced.length}`,
    };
  }
  return {
    result: {
      ok: true,
      provider: 'duckduckgo',
      query,
      results: sliced,
      count: sliced.length,
      fromCache,
      ...(payload.warnings !== undefined && payload.warnings.length > 0
        ? { warnings: payload.warnings }
        : {}),
    },
    summary: `Поиск в интернете: ${sliced.length} результатов`,
  };
}

function searchUnavailableOutcome(articleWasPresent: boolean): WebSearchOutcome {
  return {
    result: {
      ok: false,
      available: false,
      code: 'WEB_SEARCH_UNAVAILABLE',
      message: articleWasPresent ? SEARCH_HINT_ARTICLE_FAILED : SEARCH_HINT_NO_ARTICLE,
    },
    summary: 'Веб-поиск временно недоступен',
  };
}

function storeSearchCache(cacheKey: string, nowMs: number, payload: CachedSearchPayload): void {
  for (const [key, entry] of searchCache) {
    if (entry.expiresAt <= nowMs) searchCache.delete(key);
  }
  while (searchCache.size >= WEB_SEARCH_CACHE_MAX) {
    const oldest = searchCache.keys().next().value;
    if (oldest === undefined) break;
    searchCache.delete(oldest);
  }
  searchCache.set(cacheKey, { expiresAt: nowMs + WEB_SEARCH_TTL_MS, payload });
}

export async function runWebSearch(
  rawQuery: string,
  limit: number,
  deps: WebSearchDeps,
): Promise<WebSearchOutcome> {
  const query = collapseWhitespace(rawQuery);
  const cacheKey = query.toLowerCase();
  const nowMs = deps.now().getTime();

  const cached = searchCache.get(cacheKey);
  if (cached !== undefined) {
    if (cached.expiresAt > nowMs) {
      return buildSearchOutcome(query, cached.payload, limit, true);
    }
    searchCache.delete(cacheKey);
  }

  const warnings: string[] = [];
  let results: WebSearchResultItem[] = [];

  const tryEndpoint = async (endpoint: SearchEndpoint): Promise<void> => {
    const until = endpointCooldownUntil.get(endpoint) ?? 0;
    if (until > nowMs) return;
    const url = `${SEARCH_ENDPOINTS[endpoint]}${encodeURIComponent(query)}`;
    const fetched = await fetchSearchEndpoint(url, deps.fetchImpl);
    if (fetched.status === 'limited') {
      endpointCooldownUntil.set(endpoint, nowMs + WEB_SEARCH_COOLDOWN_MS);
      warnings.push(`Источник ${endpoint} временно ограничил запросы`);
      return;
    }
    if (fetched.status !== 'ok') return;
    const parser = endpoint === 'html' ? HTML_PARSE : LITE_PARSE;
    const parsed = parseDuckResults(fetched.html, parser);
    if (parsed.length > 0) results = parsed;
  };

  // 1) HTML-версия; при 202/captcha/нуле — 2) Lite-версия (тот же разбор по классам).
  await tryEndpoint('html');
  if (results.length === 0) {
    await tryEndpoint('lite');
  }

  if (results.length === 0) {
    // Общий поиск недоступен. Если в запросе есть артикул — пробуем автокаталоги.
    const article = extractSearchArticle(query);
    if (article === null) return searchUnavailableOutcome(false);
    const catalogResults = await fetchPartsCatalogResults(article, deps.fetchImpl);
    if (catalogResults.length === 0) return searchUnavailableOutcome(true);
    const payload: CachedSearchPayload = {
      provider: 'parts_catalogs',
      article,
      results: catalogResults.slice(0, 16),
      warnings: [PARTS_CATALOG_WARNING],
    };
    storeSearchCache(cacheKey, nowMs, payload);
    return buildSearchOutcome(query, payload, limit, false);
  }

  // Кэшируем до 16 результатов (limit инструмента ≤ 8), чтобы разные limit
  // по одному запросу не ходили в сеть повторно.
  const cacheable = results.slice(0, 16);
  const payload: CachedSearchPayload = {
    provider: 'duckduckgo',
    results: cacheable,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
  storeSearchCache(cacheKey, nowMs, payload);
  return buildSearchOutcome(query, payload, limit, false);
}

// ---------------------------------------------------------------------------
// web_fetch: SSRF-защита
// ---------------------------------------------------------------------------

function isPublicIpv4(address: string): boolean {
  const parts = address.split('.').map((part) => Number(part));
  if (parts.length !== 4) return false;
  const [a, b, c] = parts as [number, number, number, number];
  if (parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  if (a === 0) return false; // 0.0.0.0/8
  if (a === 10) return false; // RFC1918
  if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT 100.64/10
  if (a === 127) return false; // loopback
  if (a === 169 && b === 254) return false; // link-local
  if (a === 172 && b >= 16 && b <= 31) return false; // RFC1918
  if (a === 192 && b === 168) return false; // RFC1918
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false; // IETF / TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if (a === 198 && b === 51 && c === 100) return false; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false; // TEST-NET-3
  if (a === 192 && b === 88 && c === 99) return false; // 6to4 relay anycast
  if (a >= 224) return false; // multicast / reserved / broadcast
  return true;
}

function parseIpv6Hextets(input: string): number[] | null {
  if (!input.includes(':')) return null;
  let text = input;
  const lastColon = text.lastIndexOf(':');
  if (text.slice(lastColon + 1).includes('.')) {
    const tail = text.slice(lastColon + 1);
    const v4 = tail.split('.').map((part) => Number(part));
    if (v4.length !== 4 || v4.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    const hi = ((v4[0] ?? 0) << 8) | (v4[1] ?? 0);
    const lo = ((v4[2] ?? 0) << 8) | (v4[3] ?? 0);
    text = `${text.slice(0, lastColon + 1)}${hi.toString(16)}:${lo.toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const parseList = (part: string): number[] | null => {
    if (part.length === 0) return [];
    const out: number[] = [];
    for (const item of part.split(':')) {
      if (!/^[0-9a-f]{1,4}$/i.test(item)) return null;
      out.push(Number.parseInt(item, 16));
    }
    return out;
  };
  const head = parseList(halves[0] ?? '');
  if (head === null) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const tail = parseList(halves[1] ?? '');
  if (tail === null) return null;
  const missing = 8 - head.length - tail.length;
  if (missing < 1) return null;
  return [...head, ...Array.from({ length: missing }, () => 0), ...tail];
}

function isPublicIpv6(address: string): boolean {
  const h = parseIpv6Hextets(address);
  if (h === null) return false;
  const embedded = (hi: number, lo: number): boolean =>
    isPublicIpv4(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`);
  // IPv4-mapped ::ffff:0:0/96 — запрещаем целиком (частый обход SSRF-фильтров;
  // публичный IPv4 при необходимости указывается напрямую).
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0xffff) {
    return false;
  }
  // ::/128, ::1, IPv4-compatible ::/96 (устаревший) — запрещаем.
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) return false;
  // NAT64 64:ff9b::/96 — проверяем встроенный IPv4.
  if (h[0] === 0x64 && h[1] === 0xff9b && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
    return embedded(h[6] ?? 0, h[7] ?? 0);
  }
  // 6to4 2002::/16 — IPv4 в hextets 1–2.
  if (h[0] === 0x2002) return embedded(h[1] ?? 0, h[2] ?? 0);
  // 2001::/23 (Teredo, benchmarking, ORCHID и т.п.) и документация 2001:db8::/32.
  if (h[0] === 0x2001 && (h[1] ?? 0) < 0x0200) return false;
  if (h[0] === 0x2001 && h[1] === 0x0db8) return false;
  if (h[0] === 0x3ffe) return false; // старый 6bone
  // Разрешаем только глобальный unicast 2000::/3: ULA fc00::/7, link-local
  // fe80::/10, site-local fec0::/10, loopback, multicast ff00::/8 и пр. отсекаются.
  return (h[0]! & 0xe000) === 0x2000;
}

/** true только для публично маршрутизируемых IPv4/IPv6 (SSRF-фильтр web_fetch). */
export function isPublicIpAddress(rawAddress: string): boolean {
  let address = rawAddress.trim().toLowerCase();
  if (address.startsWith('[') && address.endsWith(']')) address = address.slice(1, -1);
  const zone = address.indexOf('%');
  if (zone !== -1) address = address.slice(0, zone);
  const family = isIP(address);
  if (family === 4) return isPublicIpv4(address);
  if (family === 6) return isPublicIpv6(address);
  return false;
}

const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa'];

type UrlValidation =
  | { readonly ok: true; readonly url: URL }
  | {
      readonly ok: false;
      readonly code: 'WEB_FETCH_BLOCKED' | 'WEB_FETCH_FAILED';
      readonly message: string;
      readonly retryable?: boolean;
    };

async function validateFetchUrl(raw: string, dnsLookup: DnsLookup): Promise<UrlValidation> {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (trimmed.length === 0 || trimmed.length > WEB_FETCH_MAX_URL_LENGTH) {
    return { ok: false, code: 'WEB_FETCH_BLOCKED', message: 'Некорректная или слишком длинная ссылка' };
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, code: 'WEB_FETCH_BLOCKED', message: 'Некорректная ссылка' };
  }
  if (url.protocol !== 'https:') {
    return { ok: false, code: 'WEB_FETCH_BLOCKED', message: 'Можно открывать только https-ссылки' };
  }
  if (url.username.length > 0 || url.password.length > 0) {
    return { ok: false, code: 'WEB_FETCH_BLOCKED', message: 'Ссылки с логином или паролем запрещены' };
  }
  if (url.port !== '' && url.port !== '443') {
    return { ok: false, code: 'WEB_FETCH_BLOCKED', message: 'Разрешён только стандартный порт 443' };
  }
  if (url.href.length > WEB_FETCH_MAX_URL_LENGTH) {
    return { ok: false, code: 'WEB_FETCH_BLOCKED', message: 'Слишком длинная ссылка' };
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/u, '');
  if (host.length === 0) {
    return { ok: false, code: 'WEB_FETCH_BLOCKED', message: 'В ссылке нет имени сайта' };
  }
  if (
    host === 'localhost' ||
    BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))
  ) {
    return { ok: false, code: 'WEB_FETCH_BLOCKED', message: 'Локальные адреса запрещены' };
  }
  if (isIP(host) !== 0) {
    if (!isPublicIpAddress(host)) {
      return { ok: false, code: 'WEB_FETCH_BLOCKED', message: 'Адрес в непубличной сети запрещён' };
    }
    return { ok: true, url };
  }
  let addresses: readonly DnsAddress[];
  try {
    addresses = await dnsLookup(host);
  } catch {
    return {
      ok: false,
      code: 'WEB_FETCH_FAILED',
      message: 'Не удалось получить DNS-адрес сайта',
      retryable: true,
    };
  }
  if (!Array.isArray(addresses) || addresses.length === 0) {
    return { ok: false, code: 'WEB_FETCH_FAILED', message: 'DNS не вернул адресов сайта', retryable: true };
  }
  for (const entry of addresses) {
    if (!isPublicIpAddress(entry.address)) {
      return { ok: false, code: 'WEB_FETCH_BLOCKED', message: 'Адрес сайта находится в непубличной сети' };
    }
  }
  return { ok: true, url };
}

const ALLOWED_FETCH_MIME = new Set([
  'text/html',
  'application/xhtml+xml',
  'text/plain',
  'text/xml',
  'application/xml',
  'application/json',
  'text/json',
]);

function isAllowedFetchMime(mime: string): boolean {
  if (ALLOWED_FETCH_MIME.has(mime)) return true;
  if (mime.endsWith('+json') || mime.endsWith('+xml')) {
    return mime.startsWith('application/') || mime.startsWith('text/');
  }
  return false;
}

function fetchFailure(
  code: 'WEB_FETCH_BLOCKED' | 'WEB_FETCH_FAILED' | 'WEB_FETCH_TIMEOUT' | 'WEB_FETCH_UNSUPPORTED',
  message: string,
  options: { readonly available: boolean; readonly retryable?: boolean; readonly summary: string },
): WebFetchOutcome {
  return {
    result: {
      ok: false,
      available: options.available,
      code,
      message,
      ...(options.retryable === undefined ? {} : { retryable: options.retryable }),
    },
    summary: options.summary,
  };
}

export async function runWebFetch(rawUrl: string, deps: WebFetchDeps): Promise<WebFetchOutcome> {
  const dnsLookup = deps.dnsLookup ?? defaultDnsLookup;
  const first = await validateFetchUrl(rawUrl, dnsLookup);
  if (!first.ok) {
    if (first.code === 'WEB_FETCH_BLOCKED') {
      return fetchFailure('WEB_FETCH_BLOCKED', first.message, {
        available: true,
        summary: 'Страница отклонена правилами безопасности',
      });
    }
    return fetchFailure('WEB_FETCH_FAILED', first.message, {
      available: false,
      retryable: first.retryable === true,
      summary: 'Не удалось прочитать страницу',
    });
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, WEB_FETCH_TIMEOUT_MS);
  let current = first.url;

  const timeoutOutcome = (): WebFetchOutcome =>
    fetchFailure('WEB_FETCH_TIMEOUT', 'Страница не ответила вовремя', {
      available: false,
      retryable: true,
      summary: 'Страница не ответила вовремя',
    });

  try {
    for (let redirects = 0; ; redirects += 1) {
      let response: Response;
      try {
        response = await deps.fetchImpl(current.href, {
          method: 'GET',
          headers: BROWSER_HEADERS,
          redirect: 'manual',
          signal: controller.signal,
        });
      } catch (error) {
        if (timedOut || controller.signal.aborted || isTimeoutError(error)) return timeoutOutcome();
        return fetchFailure('WEB_FETCH_FAILED', 'Сайт недоступен', {
          available: false,
          retryable: true,
          summary: 'Не удалось прочитать страницу',
        });
      }

      if (REDIRECT_STATUSES.has(response.status)) {
        await cancelBody(response);
        if (redirects >= WEB_FETCH_MAX_REDIRECTS) {
          return fetchFailure('WEB_FETCH_FAILED', 'Слишком много перенаправлений', {
            available: true,
            retryable: false,
            summary: 'Слишком много перенаправлений',
          });
        }
        const location = response.headers.get('location');
        if (location === null || location.trim().length === 0) {
          return fetchFailure('WEB_FETCH_FAILED', 'Сайт вернул некорректное перенаправление', {
            available: true,
            retryable: false,
            summary: 'Некорректное перенаправление',
          });
        }
        let nextRaw: string;
        try {
          nextRaw = new URL(location, current).href;
        } catch {
          return fetchFailure('WEB_FETCH_BLOCKED', 'Перенаправление на некорректную ссылку', {
            available: true,
            summary: 'Перенаправление отклонено',
          });
        }
        const checked = await validateFetchUrl(nextRaw, dnsLookup);
        if (!checked.ok) {
          return fetchFailure(checked.code, checked.message, {
            available: checked.code === 'WEB_FETCH_BLOCKED',
            ...(checked.retryable === undefined ? {} : { retryable: checked.retryable }),
            summary:
              checked.code === 'WEB_FETCH_BLOCKED'
                ? 'Перенаправление отклонено правилами безопасности'
                : 'Не удалось прочитать страницу',
          });
        }
        current = checked.url;
        continue;
      }

      if (response.status < 200 || response.status >= 300) {
        await cancelBody(response);
        return fetchFailure('WEB_FETCH_FAILED', `Сайт ответил HTTP ${response.status}`, {
          available: true,
          retryable: response.status >= 500 || response.status === 429,
          summary: `Страница недоступна (HTTP ${response.status})`,
        });
      }

      const contentTypeHeader = response.headers.get('content-type') ?? '';
      const mime = contentTypeHeader.split(';')[0]?.trim().toLowerCase() ?? '';
      if (!isAllowedFetchMime(mime)) {
        await cancelBody(response);
        return fetchFailure(
          'WEB_FETCH_UNSUPPORTED',
          'Формат страницы не поддерживается: можно читать только HTML, текст, XML или JSON',
          { available: true, summary: 'Формат страницы не поддерживается' },
        );
      }

      let body: LimitedBody;
      try {
        body = await readBodyLimited(response, WEB_RESPONSE_MAX_BYTES);
      } catch (error) {
        if (timedOut || controller.signal.aborted || isTimeoutError(error)) return timeoutOutcome();
        return fetchFailure('WEB_FETCH_FAILED', 'Не удалось прочитать ответ сайта', {
          available: false,
          retryable: true,
          summary: 'Не удалось прочитать страницу',
        });
      }

      const rawText = decodeBytes(body.bytes, contentTypeHeader);
      const isHtml = mime === 'text/html' || mime === 'application/xhtml+xml';
      const title = isHtml ? extractHtmlTitle(rawText) : '';
      const plain = isHtml ? htmlToPlainText(rawText) : collapseWhitespace(rawText);
      const truncated = body.truncated || plain.length > WEB_FETCH_MAX_TEXT_CHARS;
      const text = truncated ? plain.slice(0, WEB_FETCH_MAX_TEXT_CHARS) : plain;
      return {
        result: {
          ok: true,
          url: first.url.href,
          finalUrl: current.href,
          title,
          text,
          truncated,
          contentType: mime,
        },
        summary: `Прочитана страница: ${current.hostname}`,
      };
    }
  } finally {
    clearTimeout(timer);
  }
}
