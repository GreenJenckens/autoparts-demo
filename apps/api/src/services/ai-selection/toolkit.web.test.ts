/**
 * Сетевые инструменты toolkit: web_search (DuckDuckGo HTML→Lite, кэш, cooldown)
 * и web_fetch (SSRF-фильтр, редиректы, лимиты, типы контента). Только фейковый
 * fetch и фейковый DNS — реальная сеть не используется.
 */
import { beforeEach, describe, expect, it } from 'vitest';

import type { Env } from '@autopartsdemo/config';

import { createAiToolkit, type AiToolkit } from './toolkit.js';
import {
  containsVinLikeToken,
  extractSearchArticle,
  isPublicIpAddress,
  resetWebToolsStateForTests,
  type DnsAddress,
  type DnsLookup,
} from './web-tools.js';

const ENV = {} as unknown as Env;

interface WebCall {
  readonly url: string;
  readonly init: RequestInit | undefined;
}

function scriptedFetch(
  handler: (url: string, init: RequestInit | undefined, index: number) => Response | Promise<Response>,
): { fetchImpl: typeof fetch; calls: WebCall[] } {
  const calls: WebCall[] = [];
  const fetchImpl = (async (input: unknown, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : String(input);
    calls.push({ url, init });
    return handler(url, init, calls.length - 1);
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

function htmlResponse(
  html: string,
  status = 200,
  contentType = 'text/html; charset=utf-8',
): Response {
  return new Response(html, { status, headers: { 'content-type': contentType } });
}

function makeWebToolkit(options: {
  readonly fetchImpl: typeof fetch;
  readonly now?: () => Date;
  readonly dnsLookup?: DnsLookup;
}): AiToolkit {
  return createAiToolkit({
    env: ENV,
    companyId: 'company-web',
    requestId: 'req-web',
    loadOffers: async () => {
      throw new Error('loadOffers must not be called in web tests');
    },
    fetchImpl: options.fetchImpl,
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.dnsLookup === undefined ? {} : { dnsLookup: options.dnsLookup }),
  });
}

const DDG_HTML = [
  '<!doctype html><html><body><div class="results">',
  '<div class="result results_links">',
  ' <h2 class="result__title"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fp%3Fa%3D1%26b%3D2&amp;rut=xyz">Амортизатор <b>Toyota</b> &amp; аналоги</a></h2>',
  ' <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fp%3Fa%3D1%26b%3D2">Сниппет про &laquo;Corolla&raquo; и <b>амортизаторы</b>.</a>',
  '</div>',
  '<div class="result results_links">',
  ' <a class="result__a" href="https://example.org/parts?id=2&amp;lang=ru">Второй результат</a>',
  ' <div class="result__snippet">Второй сниппет&nbsp;текст</div>',
  '</div>',
  '<a class="result__a" href="javascript:alert(1)">Bad protocol</a>',
  '<a class="result__a" href="https://demo-user:fixture-only@evil.example/">With creds</a>',
  '<a class="result__a" href="https://duckduckgo.com/y.js?ad=1">Ad</a>',
  '</div></body></html>',
].join('\n');

const DDG_LITE = [
  '<html><body><table>',
  '<tr><td>1.</td><td><a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Flite.example%2Fdoc&amp;rut=1" class="result-link">Lite <b>title</b></a></td></tr>',
  '<tr><td></td><td class="result-snippet">Lite snippet &amp; text</td></tr>',
  '<tr><td>2.</td><td><a rel="nofollow" href="https://second.example/page" class="result-link">Second lite</a></td></tr>',
  '<tr><td></td><td class="result-snippet">Second snippet</td></tr>',
  '</table></body></html>',
].join('\n');

beforeEach(() => {
  resetWebToolsStateForTests();
});

// ---------------------------------------------------------------------------
// web_search
// ---------------------------------------------------------------------------

describe('web_search', () => {
  it('HTML-выдача: парсит результаты, разворачивает uddg, чистит HTML/сущности, шлёт браузерные заголовки', async () => {
    const { fetchImpl, calls } = scriptedFetch(() => htmlResponse(DDG_HTML));
    const tk = makeWebToolkit({ fetchImpl });
    const query = 'Toyota Corolla амортизатор';

    const exec = await tk.execute('web_search', { query }, 0);
    const result = exec.result as Record<string, any>;

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`);
    const headers = new Headers(calls[0]?.init?.headers);
    expect(headers.get('user-agent')).toContain('Mozilla/5.0');
    expect(headers.get('user-agent')).toContain('Edg/');
    expect(headers.get('accept-language')).toBe('ru-RU,ru;q=0.9,en;q=0.8');
    expect(calls[0]?.init?.redirect).toBe('manual');
    expect(calls[0]?.init?.method).toBe('GET');

    expect(result).toMatchObject({
      ok: true,
      provider: 'duckduckgo',
      query,
      count: 2,
      fromCache: false,
    });
    expect(result.results).toEqual([
      {
        title: 'Амортизатор Toyota & аналоги',
        url: 'https://example.com/p?a=1&b=2',
        snippet: 'Сниппет про «Corolla» и амортизаторы.',
      },
      {
        title: 'Второй результат',
        url: 'https://example.org/parts?id=2&lang=ru',
        snippet: 'Второй сниппет текст',
      },
    ]);
    // javascript:, userinfo и внутренние рекламные ссылки DDG отброшены.
    expect(JSON.stringify(result)).not.toContain('javascript:');
    expect(JSON.stringify(result)).not.toContain('evil.example');
    expect(JSON.stringify(result)).not.toContain('y.js');
    expect(JSON.stringify(result)).not.toContain('<b>');
    expect(JSON.stringify(result)).not.toContain('uddg');
    expect(result.warnings).toBeUndefined();
    expect(exec.trace).toEqual({
      name: 'web_search',
      ok: true,
      summary: 'Поиск в интернете: 2 результатов',
    });
    expect(exec.trace.url).toBeUndefined();
    expect(JSON.stringify(exec.trace)).not.toContain(query);
  });

  it('limit ограничивает выдачу; повтор того же запроса (иной регистр/пробелы) берётся из кэша', async () => {
    const { fetchImpl, calls } = scriptedFetch(() => htmlResponse(DDG_HTML));
    const tk = makeWebToolkit({ fetchImpl });

    const first = await tk.execute('web_search', { query: '  Toyota   Corolla ', limit: 3 }, 0);
    const r1 = first.result as Record<string, any>;
    expect(r1.ok).toBe(true);
    expect(r1.count).toBe(2);
    expect(r1.fromCache).toBe(false);
    expect(r1.query).toBe('Toyota Corolla');

    const second = await tk.execute('web_search', { query: 'toyota corolla', limit: 1 }, 1);
    const r2 = second.result as Record<string, any>;
    expect(calls).toHaveLength(1);
    expect(r2.ok).toBe(true);
    expect(r2.fromCache).toBe(true);
    expect(r2.count).toBe(1);
    expect(r2.results).toHaveLength(1);
    expect(r2.query).toBe('toyota corolla');
    expect(second.trace).toMatchObject({ ok: true, fromCache: true });
  });

  it('кэш живёт 15 минут: после истечения TTL снова идёт запрос в сеть', async () => {
    let nowMs = Date.UTC(2026, 11, 17, 10, 0, 0);
    const { fetchImpl, calls } = scriptedFetch(() => htmlResponse(DDG_HTML));
    const tk = makeWebToolkit({ fetchImpl, now: () => new Date(nowMs) });

    await tk.execute('web_search', { query: 'амортизатор' }, 0);
    nowMs += 14 * 60 * 1_000;
    const cached = await tk.execute('web_search', { query: 'амортизатор' }, 1);
    expect((cached.result as any).fromCache).toBe(true);
    expect(calls).toHaveLength(1);

    nowMs += 2 * 60 * 1_000;
    const refreshed = await tk.execute('web_search', { query: 'амортизатор' }, 2);
    expect((refreshed.result as any).fromCache).toBe(false);
    expect(calls).toHaveLength(2);
  });

  it('HTTP 202 от HTML → Lite; HTML в cooldown и следующие запросы идут сразу в Lite, потом cooldown истекает', async () => {
    let nowMs = Date.UTC(2026, 11, 17, 10, 0, 0);
    const { fetchImpl, calls } = scriptedFetch((url) => {
      if (url.startsWith('https://html.duckduckgo.com/')) return new Response('', { status: 202 });
      return htmlResponse(DDG_LITE);
    });
    const tk = makeWebToolkit({ fetchImpl, now: () => new Date(nowMs) });

    const first = await tk.execute('web_search', { query: 'запрос один' }, 0);
    const r1 = first.result as Record<string, any>;
    expect(r1.ok).toBe(true);
    expect(r1.count).toBe(2);
    expect(r1.results[0]).toEqual({
      title: 'Lite title',
      url: 'https://lite.example/doc',
      snippet: 'Lite snippet & text',
    });
    expect(r1.results[1]).toEqual({
      title: 'Second lite',
      url: 'https://second.example/page',
      snippet: 'Second snippet',
    });
    expect(r1.fromCache).toBe(false);
    expect(calls.map((call) => new URL(call.url).hostname)).toEqual([
      'html.duckduckgo.com',
      'lite.duckduckgo.com',
    ]);
    expect(calls[1]?.url).toBe(
      `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent('запрос один')}`,
    );

    // Второй (другой) запрос: HTML в cooldown → только Lite, без лишнего 202.
    nowMs += 60_000;
    const second = await tk.execute('web_search', { query: 'запрос два' }, 1);
    expect((second.result as any).ok).toBe(true);
    expect(calls).toHaveLength(3);
    expect(new URL(calls[2]?.url ?? '').hostname).toBe('lite.duckduckgo.com');

    // Через 3+ минуты cooldown HTML истёк — снова пробуем HTML, затем Lite.
    nowMs += 3 * 60 * 1_000 + 1;
    await tk.execute('web_search', { query: 'запрос три' }, 2);
    expect(calls).toHaveLength(5);
    expect(calls.slice(3).map((call) => new URL(call.url).hostname)).toEqual([
      'html.duckduckgo.com',
      'lite.duckduckgo.com',
    ]);
  });

  it('нулевая HTML-выдача → пробует Lite (без cooldown для HTML)', async () => {
    const { fetchImpl, calls } = scriptedFetch((url) => {
      if (url.startsWith('https://html.duckduckgo.com/')) {
        return htmlResponse('<html><body>No results found.</body></html>');
      }
      return htmlResponse(DDG_LITE);
    });
    const tk = makeWebToolkit({ fetchImpl });

    const first = await tk.execute('web_search', { query: 'редкая деталь' }, 0);
    expect((first.result as any).ok).toBe(true);
    expect((first.result as any).count).toBe(2);
    expect(calls).toHaveLength(2);
    expect(new URL(calls[0]?.url ?? '').hostname).toBe('html.duckduckgo.com');
    expect(new URL(calls[1]?.url ?? '').hostname).toBe('lite.duckduckgo.com');

    // Ноль — не 202: HTML не в cooldown и пробуется снова.
    await tk.execute('web_search', { query: 'другая деталь' }, 1);
    expect(calls).toHaveLength(4);
    expect(new URL(calls[2]?.url ?? '').hostname).toBe('html.duckduckgo.com');
  });

  it('оба endpoint 202 → WEB_SEARCH_UNAVAILABLE (available:false), в cooldown сеть не дёргается', async () => {
    let nowMs = Date.UTC(2026, 11, 17, 10, 0, 0);
    const { fetchImpl, calls } = scriptedFetch(() => new Response('', { status: 202 }));
    const tk = makeWebToolkit({ fetchImpl, now: () => new Date(nowMs) });

    const exec = await tk.execute('web_search', { query: 'амортизаторы' }, 0);
    expect(exec.result).toEqual({
      ok: false,
      available: false,
      code: 'WEB_SEARCH_UNAVAILABLE',
      message:
        'Общий веб-поиск временно недоступен. Можно искать по конкретному артикулу (web_search с артикулом — проверит автокаталоги) или открыть известный URL через web_fetch.',
    });
    expect(exec.trace).toEqual({
      name: 'web_search',
      ok: false,
      summary: 'Веб-поиск временно недоступен',
    });
    expect(calls).toHaveLength(2);

    // В течение cooldown ни один endpoint не вызывается.
    nowMs += 60_000;
    const second = await tk.execute('web_search', { query: 'другой запрос' }, 1);
    expect(second.result).toMatchObject({ ok: false, code: 'WEB_SEARCH_UNAVAILABLE' });
    expect(calls).toHaveLength(2);

    // После истечения cooldown — снова пробуем.
    nowMs += 3 * 60 * 1_000;
    await tk.execute('web_search', { query: 'третий запрос' }, 2);
    expect(calls).toHaveLength(4);
  });

  it('пустая выдача обоих endpoint и сетевые ошибки → WEB_SEARCH_UNAVAILABLE, не бросает', async () => {
    const empty = scriptedFetch(() => htmlResponse('<html><body>No results.</body></html>'));
    const tkEmpty = makeWebToolkit({ fetchImpl: empty.fetchImpl });
    const execEmpty = await tkEmpty.execute('web_search', { query: 'нет результатов' }, 0);
    expect(execEmpty.result).toMatchObject({
      ok: false,
      available: false,
      code: 'WEB_SEARCH_UNAVAILABLE',
    });
    expect(execEmpty.trace.ok).toBe(false);
    expect(empty.calls).toHaveLength(2);

    resetWebToolsStateForTests();
    const failing = scriptedFetch(() => {
      throw Object.assign(new Error('network down'), { name: 'TimeoutError' });
    });
    const tkFail = makeWebToolkit({ fetchImpl: failing.fetchImpl });
    const execFail = await tkFail.execute('web_search', { query: 'таймаут сети' }, 0);
    expect(execFail.result).toMatchObject({
      ok: false,
      available: false,
      code: 'WEB_SEARCH_UNAVAILABLE',
    });
    expect(execFail.trace.ok).toBe(false);
    expect(failing.calls).toHaveLength(2);
    expect(JSON.stringify(execFail)).not.toContain('network down');
  });

  it('VIN-подобный токен в query → INVALID_TOOL_ARGUMENTS без единого сетевого запроса', async () => {
    const { fetchImpl, calls } = scriptedFetch(() => htmlResponse(DDG_HTML));
    const tk = makeWebToolkit({ fetchImpl });

    for (const query of [
      '000DEMAC7T0000003',
      'проблемы 000demac7t0000003 амортизатор',
      'проверь 000DEMAC7T0-000003',
    ]) {
      const exec = await tk.execute('web_search', { query }, 0);
      expect(exec.result, query).toMatchObject({ ok: false, code: 'INVALID_TOOL_ARGUMENTS' });
      expect(exec.trace).toMatchObject({ name: 'web_search', ok: false });
    }
    expect(calls).toHaveLength(0);
    expect(containsVinLikeToken('000DEMAC7T0000003')).toBe(true);
    expect(containsVinLikeToken('000demac7t0000003')).toBe(true);
    expect(containsVinLikeToken('toyota corolla 2011 амортизатор')).toBe(false);
    expect(containsVinLikeToken('артикул 04465-33450')).toBe(false);
  });

  it.each([
    ['query из 1 символа', { query: 'a' }],
    ['query длиннее 240', { query: 'а'.repeat(241) }],
    ['query не строка', { query: 42 }],
    ['limit 0', { query: 'амортизатор', limit: 0 }],
    ['limit 9', { query: 'амортизатор', limit: 9 }],
    ['limit не целый', { query: 'амортизатор', limit: 2.5 }],
    ['лишнее поле', { query: 'амортизатор', offset: 1 }],
    ['null', null],
  ])('невалидные аргументы (%s) → INVALID_TOOL_ARGUMENTS без сети', async (_label, args) => {
    const { fetchImpl, calls } = scriptedFetch(() => htmlResponse(DDG_HTML));
    const tk = makeWebToolkit({ fetchImpl });
    const exec = await tk.execute('web_search', args, 0);
    expect(exec.result).toMatchObject({ ok: false, code: 'INVALID_TOOL_ARGUMENTS' });
    expect(exec.trace).toMatchObject({ name: 'web_search', ok: false });
    expect(calls).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// web_search: fallback автокаталогов по артикулу при недоступности DuckDuckGo
// ---------------------------------------------------------------------------

const CATALOG_ARTICLE = '48510-09280';
const CATALOG_HINT_NO_ARTICLE =
  'Общий веб-поиск временно недоступен. Можно искать по конкретному артикулу (web_search с артикулом — проверит автокаталоги) или открыть известный URL через web_fetch.';
const CATALOG_HINT_FAILED =
  'Общий веб-поиск временно недоступен, а автокаталоги не дали результатов по артикулу. Попробуй другой артикул (web_search с артикулом) или открой известный URL через web_fetch.';
const CATALOG_WARNING =
  'Общий веб-поиск временно недоступен; проверены автокаталоги по артикулу.';

const EXIST_CATALOG_HTML = [
  '<!doctype html><html><head>',
  '<title>Toyota 48510-09280 Стойка амортизационная передняя &amp; оригинал</title>',
  '<meta name="description" content="Стойка амортизационная передняя Toyota 48510-09280: наличие, цена, сроки доставки.">',
  '</head><body><h1>Товар</h1></body></html>',
].join('');

const EMEX_CATALOG_HTML = [
  '<html><head>',
  '<title>48510-09280 Toyota АМОРТИЗАТОР ПЕРЕДНИЙ &laquo;оригинал&raquo;</title>',
  '<meta property="og:description" content="Амортизатор передний Toyota 48510-09280 — купить со склада.">',
  '</head><body></body></html>',
].join('');

const AUTOPITER_CATALOG_HTML = [
  '<html><head>',
  '<title>Амортизатор Toyota 48510-09280 — купить в Автопитере</title>',
  '<meta name="description" content="">',
  '</head><body></body></html>',
].join('');

function isDdgSearchUrl(url: string): boolean {
  return (
    url.startsWith('https://html.duckduckgo.com/') ||
    url.startsWith('https://lite.duckduckgo.com/')
  );
}

function catalogFallbackFetch(): { fetchImpl: typeof fetch; calls: WebCall[] } {
  return scriptedFetch((url) => {
    if (isDdgSearchUrl(url)) return new Response('', { status: 202 });
    if (url === 'https://www.exist.ru/Price/?pcode=48510-09280') return htmlResponse(EXIST_CATALOG_HTML);
    if (url === 'https://www.emex.ru/f?detailNum=48510-09280') return htmlResponse(EMEX_CATALOG_HTML);
    if (url === 'https://autopiter.ru/goods/48510-09280') return htmlResponse(AUTOPITER_CATALOG_HTML);
    throw new Error(`unexpected URL in catalog fallback: ${url}`);
  });
}

describe('web_search: fallback автокаталогов по артикулу', () => {
  it('DDG 202 + артикул → provider parts_catalogs: exist/emex/autopiter, title/url/snippet, warnings, trace без артикула', async () => {
    const { fetchImpl, calls } = catalogFallbackFetch();
    const tk = makeWebToolkit({ fetchImpl });
    const query = 'Toyota 48510-09280 стойка амортизационная передняя';

    const exec = await tk.execute('web_search', { query }, 0);
    const result = exec.result as Record<string, any>;

    expect(result).toEqual({
      ok: true,
      provider: 'parts_catalogs',
      query,
      article: CATALOG_ARTICLE,
      results: [
        {
          title: 'Toyota 48510-09280 Стойка амортизационная передняя & оригинал',
          url: 'https://www.exist.ru/Price/?pcode=48510-09280',
          snippet:
            'Стойка амортизационная передняя Toyota 48510-09280: наличие, цена, сроки доставки.',
        },
        {
          title: '48510-09280 Toyota АМОРТИЗАТОР ПЕРЕДНИЙ «оригинал»',
          url: 'https://www.emex.ru/f?detailNum=48510-09280',
          snippet: 'Амортизатор передний Toyota 48510-09280 — купить со склада.',
        },
        {
          title: 'Амортизатор Toyota 48510-09280 — купить в Автопитере',
          url: 'https://autopiter.ru/goods/48510-09280',
          snippet: '',
        },
      ],
      count: 3,
      fromCache: false,
      warnings: [CATALOG_WARNING],
    });
    expect(exec.trace).toEqual({
      name: 'web_search',
      ok: true,
      summary: 'Проверены автокаталоги по артикулу: 3',
    });
    expect(JSON.stringify(exec.trace)).not.toContain(CATALOG_ARTICLE);
    expect(JSON.stringify(exec.trace)).not.toContain('exist');

    // 2 запроса к DuckDuckGo (оба 202) + 3 параллельных запроса к каталогам.
    expect(calls).toHaveLength(5);
    expect(calls.slice(0, 2).every((call) => isDdgSearchUrl(call.url))).toBe(true);
    expect(calls.slice(2).map((call) => new URL(call.url).hostname)).toEqual([
      'www.exist.ru',
      'www.emex.ru',
      'autopiter.ru',
    ]);
    for (const call of calls.slice(2)) {
      expect(call.init?.method).toBe('GET');
      expect(call.init?.signal).toBeInstanceOf(AbortSignal);
      const headers = new Headers(call.init?.headers);
      expect(headers.get('user-agent')).toContain('Mozilla/5.0');
    }
    // HTML-мусор и неудалённые сущности в выдачу не попали.
    expect(JSON.stringify(result)).not.toContain('&amp;');
    expect(JSON.stringify(result)).not.toContain('&laquo;');
    expect(JSON.stringify(result)).not.toContain('<title>');
  });

  it('артикул с «/» URL-кодируется в каталогах; title с пробелом/регистром матчится по артикулу', async () => {
    const { fetchImpl, calls } = scriptedFetch((url) => {
      if (isDdgSearchUrl(url)) return new Response('', { status: 202 });
      if (url.startsWith('https://www.exist.ru/')) {
        return htmlResponse(
          '<html><head><title>Фильтр W 712/75 MANN &amp; аналоги</title></head><body></body></html>',
        );
      }
      return htmlResponse('<html><head><title>Не найдено</title></head><body></body></html>');
    });
    const tk = makeWebToolkit({ fetchImpl });

    const exec = await tk.execute('web_search', { query: 'фильтр W 712/75 масляный' }, 0);
    const result = exec.result as Record<string, any>;
    expect(result).toMatchObject({
      ok: true,
      provider: 'parts_catalogs',
      article: '712/75',
      count: 1,
      fromCache: false,
    });
    expect(result.results).toEqual([
      {
        title: 'Фильтр W 712/75 MANN & аналоги',
        url: 'https://www.exist.ru/Price/?pcode=712%2F75',
        snippet: '',
      },
    ]);
    expect(calls.slice(2).map((call) => call.url)).toEqual([
      'https://www.exist.ru/Price/?pcode=712%2F75',
      'https://www.emex.ru/f?detailNum=712%2F75',
      'https://autopiter.ru/goods/712%2F75',
    ]);
  });

  it('DDG 202 + артикул, но все каталоги 500 / без title / страница-ошибка → unavailable с article-подсказкой', async () => {
    const { fetchImpl, calls } = scriptedFetch((url) => {
      if (isDdgSearchUrl(url)) return new Response('', { status: 202 });
      if (url.startsWith('https://www.exist.ru/')) {
        return new Response('upstream error', { status: 500 });
      }
      if (url.startsWith('https://www.emex.ru/')) {
        // Артикул в title есть, но это страница-ошибка «Поиск по сайту».
        return htmlResponse(
          '<html><head><title>Поиск по сайту: 48510-09280</title></head><body></body></html>',
        );
      }
      if (url.startsWith('https://autopiter.ru/')) {
        // Нет <title> — страница непригодна.
        return htmlResponse('<html><head></head><body><h1>48510-09280</h1></body></html>');
      }
      throw new Error(`unexpected URL ${url}`);
    });
    const tk = makeWebToolkit({ fetchImpl });

    const exec = await tk.execute('web_search', { query: '48510-09280 амортизатор' }, 0);
    expect(exec.result).toEqual({
      ok: false,
      available: false,
      code: 'WEB_SEARCH_UNAVAILABLE',
      message: CATALOG_HINT_FAILED,
    });
    expect(exec.trace).toEqual({
      name: 'web_search',
      ok: false,
      summary: 'Веб-поиск временно недоступен',
    });
    expect(calls).toHaveLength(5);
  });

  it('DDG 202 + артикул + сетевые исключения всех каталогов → unavailable, не бросает и не светит сырую ошибку', async () => {
    const { fetchImpl, calls } = scriptedFetch((url) => {
      if (isDdgSearchUrl(url)) return new Response('', { status: 202 });
      throw new TypeError('connect ECONNREFUSED 10.42.0.20');
    });
    const tk = makeWebToolkit({ fetchImpl });

    const exec = await tk.execute('web_search', { query: '48510-09280 стойка' }, 0);
    expect(exec.result).toEqual({
      ok: false,
      available: false,
      code: 'WEB_SEARCH_UNAVAILABLE',
      message: CATALOG_HINT_FAILED,
    });
    expect(exec.trace.ok).toBe(false);
    expect(JSON.stringify(exec)).not.toContain('ECONNREFUSED');
    expect(calls).toHaveLength(5);
  });

  it('без артикула / только год / VIN-подобные токены → каталоги не вызываются, hint про артикул и web_fetch', async () => {
    const queries = [
      'амортизатор передний',
      'Toyota Corolla 2011 амортизатор',
      'Toyota Corolla 2011г амортизатор',
      'Toyota Corolla 1900 амортизатор',
      'Toyota Corolla 2100 амортизатор',
      'запрос 123',
    ];
    for (const query of queries) {
      resetWebToolsStateForTests();
      const { fetchImpl, calls } = scriptedFetch((url) => {
        if (isDdgSearchUrl(url)) return new Response('', { status: 202 });
        throw new Error(`catalog must not be called for query: ${query}`);
      });
      const tk = makeWebToolkit({ fetchImpl });
      const exec = await tk.execute('web_search', { query }, 0);
      expect(exec.result, query).toEqual({
        ok: false,
        available: false,
        code: 'WEB_SEARCH_UNAVAILABLE',
        message: CATALOG_HINT_NO_ARTICLE,
      });
      expect(exec.trace).toEqual({
        name: 'web_search',
        ok: false,
        summary: 'Веб-поиск временно недоступен',
      });
      expect(calls, query).toHaveLength(2);
      expect(calls.every((call) => isDdgSearchUrl(call.url)), query).toBe(true);
    }
  });

  it('extractSearchArticle: примеры артикулов, годы/VIN/слова/объём двигателя исключаются, берётся первый подходящий', () => {
    expect(extractSearchArticle('Toyota 48510-09280 стойка амортизационная')).toBe('48510-09280');
    expect(extractSearchArticle('фильтр масляный 335030')).toBe('335030');
    expect(extractSearchArticle('масляный фильтр 90915-YZZJ1 Toyota')).toBe('90915-YZZJ1');
    expect(extractSearchArticle('артикул A123')).toBe('A123');
    expect(extractSearchArticle('фильтр W 712/75 масляный')).toBe('712/75');
    expect(extractSearchArticle('первый 48510-09280 второй 90915-YZZJ1')).toBe('48510-09280');
    expect(extractSearchArticle('(90915-YZZJ1),')).toBe('90915-YZZJ1');

    expect(extractSearchArticle('Toyota Corolla 2011 амортизатор')).toBeNull();
    expect(extractSearchArticle('Toyota Corolla 1900 амортизатор')).toBeNull();
    expect(extractSearchArticle('Toyota Corolla 2100 амортизатор')).toBeNull();
    expect(extractSearchArticle('Toyota Corolla 2011г амортизатор')).toBeNull();
    expect(extractSearchArticle('амортизатор передний')).toBeNull();
    expect(extractSearchArticle('запрос 123')).toBeNull();
    expect(extractSearchArticle('двигатель 1.8л Toyota')).toBeNull();
    expect(extractSearchArticle('000DEMAC7T0000003')).toBeNull();
    expect(extractSearchArticle('проверь 000DEMAC7T0000003 амортизатор')).toBeNull();
    expect(extractSearchArticle('000DEMAC7T0-000003')).toBeNull();
    expect(extractSearchArticle('')).toBeNull();
  });

  it('кэширует parts_catalogs по тому же ключу: fromCache/limit/warnings сохраняются, TTL 15 минут', async () => {
    let nowMs = Date.UTC(2026, 11, 17, 10, 0, 0);
    const { fetchImpl, calls } = catalogFallbackFetch();
    const tk = makeWebToolkit({ fetchImpl, now: () => new Date(nowMs) });

    const first = await tk.execute(
      'web_search',
      { query: 'Toyota 48510-09280 стойка', limit: 1 },
      0,
    );
    const r1 = first.result as Record<string, any>;
    expect(r1).toMatchObject({
      ok: true,
      provider: 'parts_catalogs',
      article: CATALOG_ARTICLE,
      count: 1,
      fromCache: false,
      warnings: [CATALOG_WARNING],
    });
    expect(r1.results).toHaveLength(1);
    expect(first.trace).toEqual({
      name: 'web_search',
      ok: true,
      summary: 'Проверены автокаталоги по артикулу: 1',
    });
    expect(calls).toHaveLength(5);

    // Другой регистр/пробелы и больший limit — тот же кэш, без новых запросов.
    const second = await tk.execute(
      'web_search',
      { query: '  toyota   48510-09280   СТОЙКА ', limit: 3 },
      1,
    );
    const r2 = second.result as Record<string, any>;
    expect(calls).toHaveLength(5);
    expect(r2).toMatchObject({
      ok: true,
      provider: 'parts_catalogs',
      article: CATALOG_ARTICLE,
      count: 3,
      fromCache: true,
      warnings: [CATALOG_WARNING],
    });
    expect(r2.results).toHaveLength(3);
    expect(second.trace).toEqual({
      name: 'web_search',
      ok: true,
      summary: 'Проверены автокаталоги по артикулу: 3',
      fromCache: true,
    });

    nowMs += 15 * 60 * 1_000 + 1;
    const third = await tk.execute(
      'web_search',
      { query: 'Toyota 48510-09280 стойка', limit: 5 },
      2,
    );
    expect(calls).toHaveLength(10);
    expect(third.result).toMatchObject({
      ok: true,
      provider: 'parts_catalogs',
      article: CATALOG_ARTICLE,
      count: 3,
      fromCache: false,
    });
  });
});

// ---------------------------------------------------------------------------
// web_fetch
// ---------------------------------------------------------------------------

const PUBLIC_V4: DnsAddress = { address: '8.8.8.8', family: 4 };

function publicDns(
  table: Readonly<Record<string, readonly DnsAddress[]>> = {},
): { lookup: DnsLookup; hosts: string[] } {
  const hosts: string[] = [];
  const lookup: DnsLookup = async (host) => {
    hosts.push(host);
    return table[host] ?? [PUBLIC_V4];
  };
  return { lookup, hosts };
}

const ARTICLE_HTML = [
  '<html><head>',
  '<title>Заголовок &amp; тест</title>',
  '<style>.x{color:red}</style>',
  "<script>alert('secret')</script>",
  '</head><body>',
  '<!-- hidden comment -->',
  '<h1>Амортизатор</h1>',
  '<p>Передний &laquo;оригинал&raquo; &mdash; 12345&#8364;</p>',
  '<noscript>no js</noscript>',
  '<svg><text>svgtext</text></svg>',
  '<template>tmpl</template>',
  '<p>Хвост &amp; конец</p>',
  '</body></html>',
].join('');

describe('web_fetch: безопасное чтение', () => {
  it('извлекает title и очищенный текст, режет script/style/svg/template/комментарии, шлёт только безопасные заголовки', async () => {
    const dns = publicDns();
    const { fetchImpl, calls } = scriptedFetch((url) => {
      expect(url).toBe('https://example.com/article');
      return htmlResponse(ARTICLE_HTML);
    });
    const tk = makeWebToolkit({ fetchImpl, dnsLookup: dns.lookup });

    const exec = await tk.execute('web_fetch', { url: 'https://example.com/article' }, 0);
    const result = exec.result as Record<string, any>;

    expect(calls).toHaveLength(1);
    expect(calls[0]?.init?.redirect).toBe('manual');
    expect(calls[0]?.init?.method).toBe('GET');
    const headers = new Headers(calls[0]?.init?.headers);
    expect(headers.get('user-agent')).toContain('Mozilla/5.0');
    expect(headers.get('cookie')).toBeNull();
    expect(headers.get('authorization')).toBeNull();
    expect(dns.hosts).toEqual(['example.com']);

    expect(result).toMatchObject({
      ok: true,
      url: 'https://example.com/article',
      finalUrl: 'https://example.com/article',
      title: 'Заголовок & тест',
      truncated: false,
      contentType: 'text/html',
    });
    expect(result.text).toContain('Амортизатор');
    expect(result.text).toContain('Передний «оригинал» — 12345€');
    expect(result.text).toContain('Хвост & конец');
    for (const hidden of ['secret', 'color:red', 'no js', 'svgtext', 'tmpl', 'hidden comment', '<h1>']) {
      expect(JSON.stringify(result), hidden).not.toContain(hidden);
    }
    expect(exec.trace).toEqual({
      name: 'web_fetch',
      ok: true,
      summary: 'Прочитана страница: example.com',
      url: 'https://example.com/article',
      title: 'Заголовок & тест',
    });
  });

  it('относительный и абсолютный редиректы (≤3) валидируются и дают finalUrl последней страницы', async () => {
    const dns = publicDns();
    const { fetchImpl, calls } = scriptedFetch((url) => {
      if (url === 'https://example.com/start') {
        return new Response(null, { status: 301, headers: { location: '/next' } });
      }
      if (url === 'https://example.com/next') {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://docs.example.org/final?x=1' },
        });
      }
      if (url === 'https://docs.example.org/final?x=1') {
        return htmlResponse(
          '<html><head><title>Final</title></head><body>Готово</body></html>',
        );
      }
      throw new Error(`unexpected URL ${url}`);
    });
    const tk = makeWebToolkit({ fetchImpl, dnsLookup: dns.lookup });

    const exec = await tk.execute('web_fetch', { url: 'https://example.com/start' }, 0);
    const result = exec.result as Record<string, any>;
    expect(calls.map((call) => call.url)).toEqual([
      'https://example.com/start',
      'https://example.com/next',
      'https://docs.example.org/final?x=1',
    ]);
    expect(dns.hosts).toEqual(['example.com', 'example.com', 'docs.example.org']);
    expect(result).toMatchObject({
      ok: true,
      url: 'https://example.com/start',
      finalUrl: 'https://docs.example.org/final?x=1',
      title: 'Final',
      text: 'Готово',
      truncated: false,
    });
    expect(exec.trace).toMatchObject({
      ok: true,
      url: 'https://docs.example.org/final?x=1',
      title: 'Final',
      summary: 'Прочитана страница: docs.example.org',
    });
  });

  it('более 3 редиректов → WEB_FETCH_FAILED, не бесконечный цикл', async () => {
    const dns = publicDns();
    let hops = 0;
    const { fetchImpl, calls } = scriptedFetch(() => {
      hops += 1;
      return new Response(null, { status: 302, headers: { location: `/loop-${hops}` } });
    });
    const tk = makeWebToolkit({ fetchImpl, dnsLookup: dns.lookup });

    const exec = await tk.execute('web_fetch', { url: 'https://example.com/loop' }, 0);
    expect(exec.result).toMatchObject({
      ok: false,
      available: true,
      code: 'WEB_FETCH_FAILED',
      retryable: false,
    });
    expect((exec.result as any).message).toContain('перенаправлен');
    expect(exec.trace.ok).toBe(false);
    expect(calls).toHaveLength(4);
    expect(dns.hosts).toHaveLength(4);
  });

  it.each([
    ['на http (не https)', 'http://example.com/insecure', ['example.com']],
    ['на loopback IP', 'https://127.0.0.1/admin', ['example.com']],
    ['на хост с приватным DNS', 'https://internal.example/secret', ['example.com', 'internal.example']],
  ])('редирект %s → WEB_FETCH_BLOCKED, цель не запрашивается', async (_label, location, _hosts) => {
    const dns = publicDns({
      'internal.example': [{ address: '10.42.0.24', family: 4 }],
    });
    const { fetchImpl, calls } = scriptedFetch((url) => {
      if (url === 'https://example.com/go') {
        return new Response(null, { status: 302, headers: { location } });
      }
      throw new Error(`blocked target must not be fetched: ${url}`);
    });
    const tk = makeWebToolkit({ fetchImpl, dnsLookup: dns.lookup });

    const exec = await tk.execute('web_fetch', { url: 'https://example.com/go' }, 0);
    expect(exec.result).toMatchObject({ ok: false, code: 'WEB_FETCH_BLOCKED' });
    expect(exec.trace).toMatchObject({ name: 'web_fetch', ok: false });
    expect(calls).toHaveLength(1);
  });

  it.each([
    'http://example.com/',
    'https://demo-user:fixture-only@example.com/',
    'https://example.com:8443/',
    'https://127.0.0.1/',
    'https://[::1]/',
    'https://169.254.169.254/latest/meta-data',
    'https://10.42.0.25/',
    'https://100.64.0.1/',
    'https://192.168.222.23/',
    'https://localhost/',
    'https://foo.localhost/',
    'https://foo.local/',
    'https://foo.internal/',
    'file:///etc/passwd',
    'ftp://example.com/',
    'not a url',
    // Сырой URL ≤ 2048, но после percent-encoding href превышает лимит.
    `https://example.com/${'я'.repeat(680)}`,
    'https://2130706433/',
    'https://0x7f000001/',
  ])('запрещённый URL %s → WEB_FETCH_BLOCKED без DNS и сети', async (url) => {
    const dnsCalls: string[] = [];
    const { fetchImpl, calls } = scriptedFetch(() => {
      throw new Error('fetch must not be called');
    });
    const tk = makeWebToolkit({
      fetchImpl,
      dnsLookup: async (host) => {
        dnsCalls.push(host);
        return [PUBLIC_V4];
      },
    });
    const exec = await tk.execute('web_fetch', { url }, 0);
    expect(exec.result).toMatchObject({ ok: false, available: true, code: 'WEB_FETCH_BLOCKED' });
    expect(exec.trace.ok).toBe(false);
    expect(calls).toHaveLength(0);
    expect(dnsCalls).toHaveLength(0);
  });

  it('DNS: приватный или смешанный ответ → WEB_FETCH_BLOCKED; ошибка/пустой DNS → WEB_FETCH_FAILED без запроса', async () => {
    const privateCases: DnsAddress[][] = [
      [{ address: '10.42.0.20', family: 4 }],
      [{ address: '127.0.0.1', family: 4 }],
      [{ address: '169.254.169.254', family: 4 }],
      [{ address: '::1', family: 6 }],
      [{ address: 'fc00::1', family: 6 }],
      [PUBLIC_V4, { address: '192.168.222.26', family: 4 }],
    ];
    for (const addresses of privateCases) {
      const { fetchImpl, calls } = scriptedFetch(() => {
        throw new Error('fetch must not be called');
      });
      const tk = makeWebToolkit({
        fetchImpl,
        dnsLookup: async () => addresses,
      });
      const exec = await tk.execute('web_fetch', { url: 'https://evil.example/' }, 0);
      expect(exec.result, JSON.stringify(addresses)).toMatchObject({
        ok: false,
        code: 'WEB_FETCH_BLOCKED',
      });
      expect(calls).toHaveLength(0);
    }

    for (const lookup of [
      async (): Promise<DnsAddress[]> => {
        throw new Error('ENOTFOUND');
      },
      async (): Promise<DnsAddress[]> => [],
    ]) {
      const { fetchImpl, calls } = scriptedFetch(() => {
        throw new Error('fetch must not be called');
      });
      const tk = makeWebToolkit({ fetchImpl, dnsLookup: lookup });
      const exec = await tk.execute('web_fetch', { url: 'https://no-dns.example/' }, 0);
      expect(exec.result).toMatchObject({
        ok: false,
        available: false,
        code: 'WEB_FETCH_FAILED',
        retryable: true,
      });
      expect(exec.trace.ok).toBe(false);
      expect(calls).toHaveLength(0);
    }
  });

  it('публичный IP-литерал читается без DNS (проверяется классификатором)', async () => {
    const { fetchImpl, calls } = scriptedFetch(() =>
      htmlResponse('Просто текст', 200, 'text/plain; charset=utf-8'),
    );
    const tk = makeWebToolkit({
      fetchImpl,
      dnsLookup: async () => {
        throw new Error('DNS must not be called for IP literal');
      },
    });
    const exec = await tk.execute('web_fetch', { url: 'https://8.8.8.8/' }, 0);
    expect(exec.result).toMatchObject({
      ok: true,
      url: 'https://8.8.8.8/',
      finalUrl: 'https://8.8.8.8/',
      title: '',
      text: 'Просто текст',
      truncated: false,
      contentType: 'text/plain',
    });
    expect(calls).toHaveLength(1);
  });

  it.each(['application/pdf', 'image/png', 'application/octet-stream', 'video/mp4'])(
    'неподдерживаемый content-type %s → WEB_FETCH_UNSUPPORTED',
    async (contentType) => {
      const dns = publicDns();
      const { fetchImpl } = scriptedFetch(
        () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': contentType } }),
      );
      const tk = makeWebToolkit({ fetchImpl, dnsLookup: dns.lookup });
      const exec = await tk.execute('web_fetch', { url: 'https://example.com/file' }, 0);
      expect(exec.result).toMatchObject({
        ok: false,
        available: true,
        code: 'WEB_FETCH_UNSUPPORTED',
      });
      expect(exec.trace.ok).toBe(false);
    },
  );

  it('HTTP 404/500, сетевая ошибка и таймаут → структурные ошибки, не бросает', async () => {
    const cases: Array<{
      readonly response: () => Response | never;
      readonly code: string;
      readonly available: boolean;
      readonly retryable: boolean;
    }> = [
      {
        response: () => new Response('not found', { status: 404, headers: { 'content-type': 'text/plain' } }),
        code: 'WEB_FETCH_FAILED',
        available: true,
        retryable: false,
      },
      {
        response: () => new Response('boom', { status: 500, headers: { 'content-type': 'text/plain' } }),
        code: 'WEB_FETCH_FAILED',
        available: true,
        retryable: true,
      },
      {
        response: () => {
          throw new TypeError('fetch failed: ECONNRESET secret-host');
        },
        code: 'WEB_FETCH_FAILED',
        available: false,
        retryable: true,
      },
      {
        response: () => {
          throw Object.assign(new Error('The operation was aborted due to timeout'), {
            name: 'TimeoutError',
          });
        },
        code: 'WEB_FETCH_TIMEOUT',
        available: false,
        retryable: true,
      },
    ];
    for (const testCase of cases) {
      const dns = publicDns();
      const { fetchImpl } = scriptedFetch(() => testCase.response());
      const tk = makeWebToolkit({ fetchImpl, dnsLookup: dns.lookup });
      const exec = await tk.execute('web_fetch', { url: 'https://example.com/x' }, 0);
      expect(exec.result, testCase.code).toMatchObject({
        ok: false,
        available: testCase.available,
        code: testCase.code,
        retryable: testCase.retryable,
      });
      expect(exec.trace.ok).toBe(false);
      expect(JSON.stringify(exec)).not.toContain('secret-host');
    }
  });

  it('текст длиннее 7000 символов и тело больше 1.5 МБ обрезаются с truncated:true', async () => {
    const dns = publicDns();
    const longHtml = `<html><body><p>${'слово '.repeat(2500)}</p></body></html>`;
    const first = scriptedFetch(() => htmlResponse(longHtml));
    const tkLong = makeWebToolkit({ fetchImpl: first.fetchImpl, dnsLookup: dns.lookup });
    const execLong = await tkLong.execute('web_fetch', { url: 'https://example.com/long' }, 0);
    const longResult = execLong.result as Record<string, any>;
    expect(longResult.ok).toBe(true);
    expect(longResult.text).toHaveLength(7000);
    expect(longResult.truncated).toBe(true);

    const huge = 'a'.repeat(1_600_000);
    const second = scriptedFetch(() => htmlResponse(huge, 200, 'text/plain; charset=utf-8'));
    const tkHuge = makeWebToolkit({ fetchImpl: second.fetchImpl, dnsLookup: dns.lookup });
    const execHuge = await tkHuge.execute('web_fetch', { url: 'https://example.com/huge' }, 0);
    const hugeResult = execHuge.result as Record<string, any>;
    expect(hugeResult.ok).toBe(true);
    expect(hugeResult.text).toHaveLength(7000);
    expect(hugeResult.truncated).toBe(true);
  });

  it('text/plain и JSON: без HTML-очистки, title пустой, пробелы схлопнуты', async () => {
    const dns = publicDns();
    let current: Response;
    const responses: Response[] = [
      htmlResponse('Просто   текст\n в две строки', 200, 'text/plain; charset=utf-8'),
      htmlResponse('{\n  "name": "Деталь",\n  "price": 100\n}', 200, 'application/json; charset=utf-8'),
    ];
    let index = 0;
    const { fetchImpl } = scriptedFetch(() => {
      current = responses[index] ?? responses[0]!;
      index += 1;
      return current;
    });
    const tk = makeWebToolkit({ fetchImpl, dnsLookup: dns.lookup });

    const plain = await tk.execute('web_fetch', { url: 'https://example.com/a.txt' }, 0);
    expect(plain.result).toMatchObject({
      ok: true,
      title: '',
      text: 'Просто текст в две строки',
      truncated: false,
      contentType: 'text/plain',
    });
    const json = await tk.execute('web_fetch', { url: 'https://example.com/a.json' }, 1);
    expect(json.result).toMatchObject({
      ok: true,
      title: '',
      text: '{ "name": "Деталь", "price": 100 }',
      truncated: false,
      contentType: 'application/json',
    });
  });

  it.each([
    ['без url', {}],
    ['пустой url', { url: '   ' }],
    ['url не строка', { url: 123 }],
    ['лишнее поле', { url: 'https://example.com/', extra: true }],
    ['null', null],
  ])('невалидные аргументы (%s) → INVALID_TOOL_ARGUMENTS без DNS и сети', async (_label, args) => {
    let dnsCalls = 0;
    const { fetchImpl, calls } = scriptedFetch(() => {
      throw new Error('fetch must not be called');
    });
    const tk = makeWebToolkit({
      fetchImpl,
      dnsLookup: async () => {
        dnsCalls += 1;
        return [PUBLIC_V4];
      },
    });
    const exec = await tk.execute('web_fetch', args, 0);
    expect(exec.result).toMatchObject({ ok: false, code: 'INVALID_TOOL_ARGUMENTS' });
    expect(exec.trace).toMatchObject({ name: 'web_fetch', ok: false });
    expect(calls).toHaveLength(0);
    expect(dnsCalls).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Классификатор IP (SSRF-фильтр)
// ---------------------------------------------------------------------------

describe('isPublicIpAddress', () => {
  it('публичные IPv4/IPv6 разрешены', () => {
    for (const address of [
      '8.8.8.8',
      '93.184.216.34',
      '172.32.0.1',
      '100.128.0.1',
      '2606:2800:220:1:248:1893:25c8:1946',
      '2001:4860:4860::8888',
      '2606:4700:4700::1111',
      '64:ff9b::808:808',
      '2002:808:808::1',
    ]) {
      expect(isPublicIpAddress(address), address).toBe(true);
    }
  });

  it('loopback/RFC1918/link-local/CGNAT/мультикаст/документация/зарезервированные IPv4 запрещены', () => {
    for (const address of [
      '127.0.0.1',
      '127.255.255.255',
      '10.0.0.1',
      '10.255.255.255',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '100.127.255.255',
      '0.0.0.0',
      '0.1.2.3',
      '224.0.0.1',
      '239.255.255.255',
      '255.255.255.255',
      '198.18.0.1',
      '198.19.255.255',
      '192.0.2.1',
      '198.51.100.1',
      '203.0.113.1',
      '192.0.0.1',
      '192.88.99.1',
    ]) {
      expect(isPublicIpAddress(address), address).toBe(false);
    }
  });

  it('loopback/ULA/link-local/multicast/IPv4-mapped/6to4 с приватным IPv4 запрещены', () => {
    for (const address of [
      '::',
      '::1',
      'fc00::1',
      'fd12:3456:789a::1',
      'fe80::1',
      'fe80::1%eth0',
      'fec0::1',
      'ff02::1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '::ffff:10.42.0.25',
      '::ffff:8.8.8.8',
      '::ffff:808:808',
      '::127.0.0.1',
      '64:ff9b::7f00:1',
      '64:ff9b::a00:1',
      '2002:7f00:1::1',
      '2002:a00:1::1',
      '2001:db8::1',
      '2001::1',
      '2001:0:4136:e378:8000:63bf:3fff:fdd2',
      '3ffe::1',
      'not-an-ip',
      '',
      '[::1]',
    ]) {
      expect(isPublicIpAddress(address), address).toBe(false);
    }
  });
});
