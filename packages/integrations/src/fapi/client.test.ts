/**
 * Тесты клиента FAPI: кэш и учёт кредитов (повторный запрос того же артикула
 * не тратит кредит), таймаут/ошибка → status error, а не пустой успех,
 * защита от одновременного двойного списания.
 */

import { describe, expect, it } from 'vitest';
import type { FetchLike, HttpResponseLike } from '../http';
import { createHttpTransport } from '../http';
import { createFakeFetch, createFakeTransport, jsonResponse } from '../test-support/fake';
import { FAPI_CACHE_TTL_MS, createFapiClient } from './client';

interface GraphOptions {
  readonly article?: string;
  readonly withAnalog?: boolean;
  readonly messageCode?: string | number;
  readonly positive?: number;
  readonly negative?: number;
  readonly manufacturerConfirmed?: boolean;
  readonly omitRating?: boolean;
  readonly invalidPositive?: unknown;
}

/** Синтетический ответ FAPI в форме analogList (mf/p/a/m). */
function graphResponse(options: GraphOptions = {}): unknown {
  const article = options.article ?? 'OC47';
  const products: Record<string, unknown>[] = [
    { i: 1, mfi: 1, dbi: 100, n: article, ns: article, d: 'Фильтр масляный' },
  ];
  const links: Record<string, unknown>[] = [];
  if (options.withAnalog !== false) {
    products.push({ i: 2, mfi: 1, dbi: 101, n: 'W712', ns: 'W712', d: 'Аналог' });
    const link: Record<string, unknown> = {
      i: 1,
      _int: 0,
      pi: 1,
      pai: 2,
      mfi: 1,
      mfai: 1,
      ns: article,
      nsa: 'W712',
      rp: options.positive ?? 1,
      rm: options.negative ?? 0,
    };
    if (options.manufacturerConfirmed === true) link['mfc'] = true;
    if (options.omitRating === true) {
      delete link['rp'];
      delete link['rm'];
      delete link['mfc'];
    }
    if (options.invalidPositive !== undefined) link['rp'] = options.invalidPositive;
    links.push(link);
  }
  return {
    manufacturerList: { mf: [{ i: 1, dbi: 10, ds: 'MANN' }] },
    productList: { p: products },
    analogList: { a: links },
    messageList: {
      m: options.messageCode === undefined ? [] : [{ i: options.messageCode, l: 0, d: 'message' }],
    },
  };
}

describe('FAPI: доступ и явные статусы', () => {
  it('без ключа — blocked_external, сеть не вызывается', async () => {
    const { transport, calls } = createFakeTransport(() => jsonResponse(graphResponse()));
    const client = createFapiClient({ transport });
    const result = await client.lookupAnalogs({ article: 'OC47' });
    expect(result.status).toBe('blocked_external');
    if (result.status === 'blocked_external') {
      expect(result.missing).toContain('FAPI_API_KEY');
      expect(result.creditsSpent).toBe(0);
    }
    expect(calls).toHaveLength(0);
    expect(client.status()).toBe('blocked_external');
  });

  it('истёкшая лицензия — blocked_external без выдачи старых материалов', async () => {
    const { transport, calls } = createFakeTransport(() => jsonResponse(graphResponse()));
    const client = createFapiClient({
      config: { apiKey: 'test-key', licenseExpiresAt: '2020-01-01T00:00:00.000Z' },
      transport,
    });
    const result = await client.lookupAnalogs({ article: 'OC47' });
    expect(result.status).toBe('blocked_external');
    if (result.status === 'blocked_external') expect(result.missing).toContain('FAPI_LICENSE');
    expect(calls).toHaveLength(0);
    expect(client.status()).toBe('blocked_external');
  });

  it('некорректный артикул — error invalid_input без сетевого вызова', async () => {
    const { transport, calls } = createFakeTransport(() => jsonResponse(graphResponse()));
    const client = createFapiClient({ config: { apiKey: 'test-key' }, transport });
    const result = await client.lookupAnalogs({ article: '   ' });
    expect(result.status).toBe('error');
    if (result.status === 'error') expect(result.error.code).toBe('invalid_input');
    expect(calls).toHaveLength(0);
  });
});

describe('FAPI: разбор ответа', () => {
  it('возвращает исходные детали и аналоги в нормализованном виде', async () => {
    const { transport, calls } = createFakeTransport(() => jsonResponse(graphResponse()));
    const client = createFapiClient({ config: { apiKey: 'test-key' }, transport });
    const result = await client.lookupAnalogs({ article: 'OC47' });
    expect(result.status).toBe('ready');
    if (result.status === 'ready') {
      expect(result.sourceProducts).toHaveLength(1);
      expect(result.sourceProducts[0]).toMatchObject({
        brand: 'MANN',
        articleOriginal: 'OC47',
        articleNormalized: 'OC47',
        isOriginal: true,
      });
      expect(result.analogs).toHaveLength(1);
      expect(result.analogs[0]).toMatchObject({ articleNormalized: 'W712', isOriginal: false });
      expect(result.fromCache).toBe(false);
      expect(result.creditsSpent).toBe(1);
    }
    expect(calls).toHaveLength(1);
    expect(calls[0]?.init.headers.Authorization).toBe('Bearer test-key');
  });

  it('сообщение FAPI об отказе ключа — error auth, не пустой успех', async () => {
    const { transport } = createFakeTransport(() => jsonResponse(graphResponse({ messageCode: 12 })));
    const client = createFapiClient({ config: { apiKey: 'test-key' }, transport });
    const result = await client.lookupAnalogs({ article: 'OC47' });
    expect(result.status).toBe('error');
    if (result.status === 'error') {
      expect(result.error.code).toBe('auth');
      expect(result.creditsSpent).toBe(0);
    }
    expect(result).not.toHaveProperty('analogs');
  });

  it('неподдерживаемый ответ — error invalid_response с неподтверждённой оплатой', async () => {
    const { transport } = createFakeTransport(() => jsonResponse({ unexpected: true }));
    const client = createFapiClient({ config: { apiKey: 'test-key' }, transport });
    const result = await client.lookupAnalogs({ article: 'OC47' });
    expect(result.status).toBe('error');
    if (result.status === 'error') {
      expect(result.error.code).toBe('invalid_response');
      expect(result.billableOutcomeUnknown).toBe(true);
      expect(result.creditsSpent).toBe(0);
    }
  });
});

describe('FAPI: кэш и кредиты', () => {
  it('повторный запрос того же артикула берётся из кэша и не тратит кредит', async () => {
    const { transport, calls } = createFakeTransport(() => jsonResponse(graphResponse()));
    const client = createFapiClient({ config: { apiKey: 'test-key' }, transport });

    const first = await client.lookupAnalogs({ article: 'OC47' });
    const second = await client.lookupAnalogs({ article: ' oc-47 ' });

    expect(first.status).toBe('ready');
    expect(second.status).toBe('ready');
    if (first.status === 'ready' && second.status === 'ready') {
      expect(first.fromCache).toBe(false);
      expect(second.fromCache).toBe(true);
      expect(second.creditsSpent).toBe(1);
    }
    expect(calls).toHaveLength(1);
    expect(client.stats()).toEqual({ creditsSpent: 1, cacheHits: 1, cacheEntries: 1 });
  });

  it('бренд влияет только на проекцию: тот же артикул с другим брендом не платит повторно', async () => {
    const { transport, calls } = createFakeTransport(() => jsonResponse(graphResponse()));
    const client = createFapiClient({ config: { apiKey: 'test-key' }, transport });

    const first = await client.lookupAnalogs({ article: 'OC47', brand: 'MANN' });
    expect(first.status).toBe('ready');
    if (first.status === 'ready') expect(first.sourceProducts).toHaveLength(1);

    const otherBrand = await client.lookupAnalogs({ article: 'OC47', brand: 'BOSCH' });
    expect(otherBrand.status).toBe('ready');
    if (otherBrand.status === 'ready') {
      expect(otherBrand.fromCache).toBe(true);
      expect(otherBrand.sourceProducts).toEqual([]);
      expect(otherBrand.analogs).toEqual([]);
    }
    expect(calls).toHaveLength(1);
    expect(client.stats().creditsSpent).toBe(1);
  });

  it('одновременные запросы склеиваются: один сетевой вызов и один кредит', async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { fetchImpl, calls } = createFakeFetch(async () => {
      await gate;
      return jsonResponse(graphResponse());
    });
    const transport = createHttpTransport({ fetchImpl, maxRetries: 0 });
    const client = createFapiClient({ config: { apiKey: 'test-key' }, transport });

    const first = client.lookupAnalogs({ article: 'OC47' });
    const second = client.lookupAnalogs({ article: 'OC47' });
    release?.();
    const [a, b] = await Promise.all([first, second]);
    expect(a.status).toBe('ready');
    expect(b.status).toBe('ready');
    expect(calls).toHaveLength(1);
    expect(client.stats().creditsSpent).toBe(1);
  });

  it('после истечения TTL выполняется новый оплаченный запрос', async () => {
    let nowMs = 1_000_000;
    const { transport, calls } = createFakeTransport(() => jsonResponse(graphResponse()));
    const client = createFapiClient({
      config: { apiKey: 'test-key' },
      transport,
      cacheTtlMs: 1_000,
      now: () => nowMs,
    });

    await client.lookupAnalogs({ article: 'OC47' });
    nowMs += 500;
    const cached = await client.lookupAnalogs({ article: 'OC47' });
    expect(cached.status).toBe('ready');
    if (cached.status === 'ready') expect(cached.fromCache).toBe(true);
    expect(calls).toHaveLength(1);

    nowMs += 2_000;
    const refreshed = await client.lookupAnalogs({ article: 'OC47' });
    expect(refreshed.status).toBe('ready');
    if (refreshed.status === 'ready') {
      expect(refreshed.fromCache).toBe(false);
      expect(refreshed.creditsSpent).toBe(2);
    }
    expect(calls).toHaveLength(2);
  });

  it('TTL по умолчанию ограничен 24 часами', () => {
    expect(FAPI_CACHE_TTL_MS).toBe(24 * 60 * 60 * 1000);
  });

  it('кэш ограничен лицензией: после её окончания материалы не выдаются', async () => {
    let nowMs = Date.parse('2026-11-05T00:00:00.000Z');
    const { transport } = createFakeTransport(() => jsonResponse(graphResponse()));
    const client = createFapiClient({
      config: { apiKey: 'test-key', licenseExpiresAt: '2026-11-05T01:00:00.000Z' },
      transport,
      now: () => nowMs,
    });
    const first = await client.lookupAnalogs({ article: 'OC47' });
    expect(first.status).toBe('ready');

    nowMs = Date.parse('2026-11-05T02:00:00.000Z');
    const afterLicense = await client.lookupAnalogs({ article: 'OC47' });
    expect(afterLicense.status).toBe('blocked_external');
  });
});

describe('FAPI: таймаут и ошибки оплаты', () => {
  it('таймаут — status error, а не пустой успех; оплата могла пройти', async () => {
    const fetchImpl: FetchLike = (url, init) => {
      void url;
      return new Promise<HttpResponseLike>((_resolve, reject) => {
        init.signal.addEventListener(
          'abort',
          () => {
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
          },
          { once: true },
        );
      });
    };
    const transport = createHttpTransport({ fetchImpl, maxRetries: 0 });
    const client = createFapiClient({ config: { apiKey: 'test-key' }, transport, timeoutMs: 5 });
    const result = await client.lookupAnalogs({ article: 'OC47' });
    expect(result.status).toBe('error');
    if (result.status === 'error') {
      expect(result.error.code).toBe('timeout');
      expect(result.billableOutcomeUnknown).toBe(true);
      expect(result.creditsSpent).toBe(0);
    }
    expect(result).not.toHaveProperty('sourceProducts');
    expect(result).not.toHaveProperty('analogs');
  });

  it('HTTP 402 — payment_required, автоматического повтора и успеха нет', async () => {
    const { transport, calls } = createFakeTransport(() => ({ status: 402, body: 'payment' }));
    const client = createFapiClient({ config: { apiKey: 'test-key' }, transport });
    const result = await client.lookupAnalogs({ article: 'OC47' });
    expect(result.status).toBe('error');
    if (result.status === 'error') {
      expect(result.error.code).toBe('payment_required');
      expect(result.billableOutcomeUnknown).toBe(false);
    }
    expect(calls).toHaveLength(1);
  });

  it('оплачиваемый запрос не повторяется автоматически при сетевой ошибке', async () => {
    let attempts = 0;
    const { transport } = createFakeTransport(() => {
      attempts += 1;
      throw new Error('network down');
    });
    const client = createFapiClient({ config: { apiKey: 'test-key' }, transport });
    const result = await client.lookupAnalogs({ article: 'OC47' });
    expect(result.status).toBe('error');
    expect(attempts).toBe(1);
  });

  it('запрос идёт на /fapi/v2/analogList с параметрами n/r/o', async () => {
    const { transport, calls } = createFakeTransport(() => jsonResponse(graphResponse()));
    const client = createFapiClient({ config: { apiKey: 'test-key' }, transport });

    await client.lookupAnalogs({ article: 'OC47' });

    expect(calls).toHaveLength(1);
    const url = new URL(calls[0]?.url ?? '');
    expect(url.origin).toBe('https://fapi.iisis.ru');
    expect(url.pathname).toBe('/fapi/v2/analogList');
    expect(url.searchParams.get('n')).toBe('OC47');
    expect(url.searchParams.get('r')).toBe('0');
    expect(url.searchParams.get('o')).toBe('NOT_USE');
    expect(url.searchParams.get('inferred')).toBeNull();
  });

  it('inferred=false добавляет inferred=0 и не смешивает кэш с обычным запросом', async () => {
    const { transport, calls } = createFakeTransport(() => jsonResponse(graphResponse()));
    const client = createFapiClient({ config: { apiKey: 'test-key' }, transport });

    const strict = await client.lookupAnalogs({ article: 'OC47', inferred: false });
    expect(strict.status).toBe('ready');
    expect(calls).toHaveLength(1);
    const strictUrl = new URL(calls[0]?.url ?? '');
    expect(strictUrl.searchParams.get('n')).toBe('OC47');
    expect(strictUrl.searchParams.get('inferred')).toBe('0');

    const strictCached = await client.lookupAnalogs({ article: 'OC47', inferred: false });
    expect(strictCached.status).toBe('ready');
    if (strictCached.status === 'ready') expect(strictCached.fromCache).toBe(true);
    expect(calls).toHaveLength(1);

    // Обычный запрос не должен получить из кэша строгий ответ (и наоборот).
    const normal = await client.lookupAnalogs({ article: 'OC47' });
    expect(normal.status).toBe('ready');
    if (normal.status === 'ready') expect(normal.fromCache).toBe(false);
    expect(calls).toHaveLength(2);
    expect(new URL(calls[1]?.url ?? '').searchParams.get('inferred')).toBeNull();

    const normalCached = await client.lookupAnalogs({ article: 'OC47' });
    expect(normalCached.status).toBe('ready');
    if (normalCached.status === 'ready') expect(normalCached.fromCache).toBe(true);
    const strictAgain = await client.lookupAnalogs({ article: 'OC47', inferred: false });
    expect(strictAgain.status).toBe('ready');
    if (strictAgain.status === 'ready') expect(strictAgain.fromCache).toBe(true);
    expect(calls).toHaveLength(2);
  });
});


describe('FAPI: рейтинг аналогов rp/rm/mfc', () => {
  async function lookup(options: GraphOptions) {
    const { transport } = createFakeTransport(() => jsonResponse(graphResponse(options)));
    const client = createFapiClient({ config: { apiKey: 'test-key' }, transport });
    const result = await client.lookupAnalogs({ article: 'OC47' });
    expect(result.status).toBe('ready');
    if (result.status !== 'ready') throw new Error('expected ready');

    return result;
  }

  it('rp=2/rm=0 без mfc → suitable', async () => {
    const result = await lookup({ positive: 2, negative: 0 });
    expect(result.analogs[0]?.rating).toEqual({
      positive: 2,
      negative: 0,
      manufacturerConfirmed: false,
      level: 'suitable',
    });
  });

  it('rp=1 → consultation; rm=1 → consultation; mfc=true → manufacturer', async () => {
    expect((await lookup({ positive: 1, negative: 0 })).analogs[0]?.rating?.level).toBe('consultation');
    expect((await lookup({ positive: 2, negative: 1 })).analogs[0]?.rating?.level).toBe('consultation');
    expect(
      (await lookup({ positive: 0, negative: 0, manufacturerConfirmed: true })).analogs[0]?.rating,
    ).toMatchObject({ manufacturerConfirmed: true, level: 'manufacturer' });
  });

  it('отсутствие rp/rm/mfc не падает: rating 0/0/consultation', async () => {
    const result = await lookup({ omitRating: true });
    expect(result.analogs[0]?.rating).toEqual({
      positive: 0,
      negative: 0,
      manufacturerConfirmed: false,
      level: 'consultation',
    });
  });

  it('некорректный rp отбрасывает связь как partial, без выдуманного рейтинга', async () => {
    const { transport } = createFakeTransport(() =>
      jsonResponse(graphResponse({ invalidPositive: -1 })),
    );
    const client = createFapiClient({ config: { apiKey: 'test-key' }, transport });
    const result = await client.lookupAnalogs({ article: 'OC47' });
    expect(result.status).toBe('ready');
    if (result.status === 'ready') {
      expect(result.analogs).toHaveLength(0);
      expect(result.partial).toBe(true);
      expect(result.warnings.join(' ')).toContain('рейтинг');
    }
  });

  it('рейтинг сохраняется в кэше и при повторном просмотре', async () => {
    const { transport } = createFakeTransport(() =>
      jsonResponse(graphResponse({ positive: 3, negative: 0 })),
    );
    const client = createFapiClient({ config: { apiKey: 'test-key' }, transport });
    await client.lookupAnalogs({ article: 'OC47' });
    const cached = await client.lookupAnalogs({ article: 'OC47' });
    expect(cached.status).toBe('ready');
    if (cached.status === 'ready') {
      expect(cached.fromCache).toBe(true);
      expect(cached.analogs[0]?.rating).toMatchObject({ positive: 3, level: 'suitable' });
    }
  });
});


describe('FAPI: платное фото imageList', () => {
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x01, 0x02, 0x03]);

  function imageClient(response: { status: number; contentType: string | null; bytes: Buffer } | Error) {
    let calls = 0;
    let lastUrl = '';
    const client = createFapiClient({
      config: { apiKey: 'test-key' },
      imageFetch: async (url) => {
        calls += 1;
        lastUrl = url;
        if (response instanceof Error) throw response;
        return response;
      },
    });

    return { client, calls: () => calls, lastUrl: () => lastUrl };
  }

  it('200 JPEG → ok, mfi/n/imgd/width в URL, +50 кредитов', async () => {
    const { client, calls, lastUrl } = imageClient({
      status: 200,
      contentType: 'image/jpeg',
      bytes: JPEG,
    });
    const result = await client.fetchImage({ manufacturerDbi: '98765', article: 'PHOTO-1' });
    expect(result).toMatchObject({ status: 'ok', contentType: 'image/jpeg', creditsSpent: 50 });
    if (result.status === 'ok') expect(result.bytes.equals(JPEG)).toBe(true);
    expect(calls()).toBe(1);
    const url = new URL(lastUrl());
    expect(url.pathname).toBe('/fapi/v2/imageList');
    expect(url.searchParams.get('mfi')).toBe('98765');
    expect(url.searchParams.get('n')).toBe('PHOTO-1');
    expect(url.searchParams.get('imgd')).toBe('false');
    expect(url.searchParams.get('width')).toBe('800');
  });

  it('402/404/401 и сеть → честные статусы, без ретраев', async () => {
    const payment = imageClient({ status: 402, contentType: null, bytes: Buffer.alloc(0) });
    expect(await payment.client.fetchImage({ manufacturerDbi: '1', article: 'A' })).toMatchObject({
      status: 'payment_required',
    });
    expect(payment.calls()).toBe(1);

    const missing = imageClient({ status: 404, contentType: null, bytes: Buffer.alloc(0) });
    expect(await missing.client.fetchImage({ manufacturerDbi: '1', article: 'A' })).toMatchObject({
      status: 'not_found',
    });
    expect(missing.calls()).toBe(1);

    const denied = imageClient({ status: 401, contentType: null, bytes: Buffer.alloc(0) });
    expect(await denied.client.fetchImage({ manufacturerDbi: '1', article: 'A' })).toMatchObject({
      status: 'blocked_external',
    });
    expect(denied.calls()).toBe(1);

    const network = imageClient(new Error('network'));
    expect(await network.client.fetchImage({ manufacturerDbi: '1', article: 'A' })).toMatchObject({
      status: 'blocked_external',
      billableOutcomeUnknown: true,
    });
    expect(network.calls()).toBe(1);
  });

  it('не-JPEG/слишком большой/невалидные параметры не считаются успехом', async () => {
    const notJpeg = imageClient({ status: 200, contentType: 'text/plain', bytes: Buffer.from('x') });
    expect(await notJpeg.client.fetchImage({ manufacturerDbi: '1', article: 'A' })).toMatchObject({
      status: 'error',
    });
    expect(notJpeg.calls()).toBe(1);

    const big = imageClient({
      status: 200,
      contentType: 'image/jpeg',
      bytes: Buffer.alloc(6 * 1024 * 1024, 0xff),
    });
    expect(await big.client.fetchImage({ manufacturerDbi: '1', article: 'A' })).toMatchObject({
      status: 'error',
    });

    const { client, calls } = imageClient({ status: 200, contentType: 'image/jpeg', bytes: JPEG });
    expect(await client.fetchImage({ manufacturerDbi: '', article: 'A' })).toMatchObject({
      status: 'error',
    });
    expect(await client.fetchImage({ manufacturerDbi: '1', article: '' })).toMatchObject({
      status: 'error',
    });
    expect(calls()).toBe(0);
  });
});
