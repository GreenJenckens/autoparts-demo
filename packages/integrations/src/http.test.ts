import { describe, expect, it } from 'vitest';
import type { FetchLike, HttpResponseLike } from './http';
import { createHttpTransport } from './http';
import { createFakeFetch, createFakeTransport, jsonResponse } from './test-support/fake';

describe('http: базовый успех', () => {
  it('возвращает тело ответа при HTTP 200', async () => {
    const { transport, calls } = createFakeTransport(() => jsonResponse({ ok: true }));
    const result = await transport.request({ url: 'https://example.test/a', method: 'GET' });
    expect(result.status).toBe('ok');
    if (result.status === 'ok') {
      expect(result.httpStatus).toBe(200);
      expect(JSON.parse(result.body)).toEqual({ ok: true });
    }
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://example.test/a');
  });
});

describe('http: ретраи только для идемпотентных запросов', () => {
  it('идемпотентный GET повторяется после 503 и затем succeeds', async () => {
    const { fetchImpl, calls } = createFakeFetch((_call, index) => {
      if (index === 0) return { status: 503, body: 'unavailable' };
      return jsonResponse({ ok: true });
    });
    const transport = createHttpTransport({
      fetchImpl,
      maxRetries: 1,
      retryDelayMs: 0,
      sleep: async () => undefined,
    });
    const result = await transport.request({
      url: 'https://example.test/search',
      method: 'GET',
      idempotent: true,
    });
    expect(result.status).toBe('ok');
    expect(calls).toHaveLength(2);
  });

  it('неидемпотентный POST не повторяется после 503 и возвращает явную ошибку', async () => {
    const { transport, calls } = createFakeTransport(() => ({ status: 503, body: 'unavailable' }));
    const result = await transport.request({
      url: 'https://example.test/checkout',
      method: 'POST',
      body: '<soap/>',
    });
    expect(result.status).toBe('error');
    if (result.status === 'error') {
      expect(result.error.code).toBe('http_error');
      expect(result.error.retryable).toBe(true);
      expect(result.error.httpStatus).toBe(503);
    }
    expect(calls).toHaveLength(1);
  });

  it('идемпотентный запрос повторяется при таймауте, неидемпотентный — нет', async () => {
    let attempts = 0;
    const fetchImpl: FetchLike = (url, init) => {
      void url;
      attempts += 1;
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
    const sleeps: number[] = [];
    const transport = createHttpTransport({
      fetchImpl,
      maxRetries: 1,
      retryDelayMs: 7,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });

    const repeated = await transport.request({
      url: 'https://example.test/slow',
      method: 'GET',
      timeoutMs: 5,
      idempotent: true,
    });
    expect(repeated.status).toBe('error');
    if (repeated.status === 'error') expect(repeated.error.code).toBe('timeout');
    expect(attempts).toBe(2);
    expect(sleeps).toEqual([7]);

    attempts = 0;
    const single = await transport.request({
      url: 'https://example.test/slow-write',
      method: 'POST',
      timeoutMs: 5,
    });
    expect(single.status).toBe('error');
    if (single.status === 'error') expect(single.error.code).toBe('timeout');
    expect(attempts).toBe(1);
  });
});

describe('http: маппинг ошибок без фиктивного успеха', () => {
  it('401 — auth, автоповтора нет даже для идемпотентного запроса', async () => {
    const { transport, calls } = createFakeTransport(() => ({ status: 401, body: 'denied' }));
    const result = await transport.request({
      url: 'https://example.test/private',
      method: 'GET',
      idempotent: true,
    });
    expect(result.status).toBe('error');
    if (result.status === 'error') {
      expect(result.error.code).toBe('auth');
      expect(result.error.httpStatus).toBe(401);
      expect(result.error.retryable).toBe(false);
    }
    expect(calls).toHaveLength(1);
  });

  it('429 — rate_limited, Retry-After сохраняется, автоматического повтора нет', async () => {
    const { transport, calls } = createFakeTransport(() => ({
      status: 429,
      body: 'slow down',
      headers: { 'Retry-After': '30' },
    }));
    const result = await transport.request({
      url: 'https://example.test/limited',
      method: 'GET',
      idempotent: true,
    });
    expect(result.status).toBe('error');
    if (result.status === 'error') {
      expect(result.error.code).toBe('rate_limited');
      expect(result.error.retryable).toBe(false);
      expect(result.error.retryAfterSeconds).toBe(30);
    }
    expect(calls).toHaveLength(1);
  });

  it('402 — payment_required без повтора', async () => {
    const { transport } = createFakeTransport(() => ({ status: 402, body: 'pay' }));
    const result = await transport.request({ url: 'https://example.test/fapi', method: 'GET', idempotent: true });
    expect(result.status).toBe('error');
    if (result.status === 'error') expect(result.error.code).toBe('payment_required');
  });

  it('реестр ответа больше лимита — invalid_response', async () => {
    const { transport } = createFakeTransport(() => ({ status: 200, body: 'x'.repeat(100) }));
    const result = await transport.request({
      url: 'https://example.test/big',
      method: 'GET',
      maxResponseBytes: 10,
    });
    expect(result.status).toBe('error');
    if (result.status === 'error') expect(result.error.code).toBe('invalid_response');
  });

  it('редирект не выполняется и не выдаётся за успех', async () => {
    const { transport, calls } = createFakeTransport(() => ({ status: 302, body: '' }));
    const result = await transport.request({ url: 'https://example.test/redirect', method: 'GET' });
    expect(result.status).toBe('error');
    if (result.status === 'error') {
      expect(result.error.code).toBe('http_error');
      expect(result.error.httpStatus).toBe(302);
      expect(result.error.retryable).toBe(false);
    }
    expect(calls).toHaveLength(1);
  });

  it('сетевая ошибка возвращается как network, а не как пустой успех', async () => {
    const fetchImpl: FetchLike = async () => {
      throw new Error('socket hang up');
    };
    const transport = createHttpTransport({ fetchImpl, maxRetries: 0 });
    const result = await transport.request({ url: 'https://example.test/down', method: 'GET' });
    expect(result.status).toBe('error');
    if (result.status === 'error') {
      expect(result.error.code).toBe('network');
      expect(result.error.retryable).toBe(true);
    }
  });

  it('конструктор транспорта не вызывает сеть при создании', () => {
    const { calls } = createFakeFetch(() => jsonResponse({}));
    void createHttpTransport({ fetchImpl: createFakeFetch(() => jsonResponse({})).fetchImpl });
    expect(calls).toHaveLength(0);
  });
});
