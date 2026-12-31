import { loadEnv, type Env } from '@autopartsdemo/config';
import { AppError } from '@autopartsdemo/core';
import { describe, expect, it } from 'vitest';

import { AI_MAX_PROVIDER_RESPONSE_BYTES, resolveAiSelectionConfig } from './config.js';
import {
  requestDeepSeekSelection,
  type DeepSeekFetch,
  type DeepSeekRequestInit,
} from './deepseek.js';
import type { DeepSeekMessage } from './prompt.js';

const SECRET_KEY = 'fixture-only-ai-key-4';
const PROVIDER_BODY_MARKER = 'PROVIDER_SENSITIVE_DETAIL_42';
const MESSAGES: DeepSeekMessage[] = [
  { role: 'system', content: 'system prompt' },
  { role: 'user', content: 'user prompt' },
];

function envWith(overrides: Record<string, string | undefined> = {}): Env {
  return loadEnv({
    AI_PARTS_ENABLED: "true",
    NODE_ENV: 'test',
    DATABASE_URL: 'postgres://127.0.0.1:5433/autopartsdemo',
    LOG_LEVEL: 'silent',
    ...overrides,
  });
}

function configWith(overrides: Record<string, string | undefined> = {}) {
  return resolveAiSelectionConfig(envWith({ DEEPSEEK_API_KEY: SECRET_KEY, ...overrides }));
}

function completionEnvelope(content: unknown, usage: unknown = { prompt_tokens: 12, completion_tokens: 34 }): string {
  return JSON.stringify({
    id: 'chatcmpl-test',
    object: 'chat.completion',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage,
  });
}

interface CapturedCall {
  readonly url: string;
  readonly init: DeepSeekRequestInit;
}

function recordingFetch(respond: (url: string, init: DeepSeekRequestInit) => Promise<Response>): {
  readonly fetchImpl: DeepSeekFetch;
  readonly calls: CapturedCall[];
} {
  const calls: CapturedCall[] = [];
  return {
    calls,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return respond(url, init);
    },
  };
}

async function expectAppError(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return error as AppError;
  }
  throw new Error('ожидалась AppError');
}

describe('requestDeepSeekSelection: исходящий запрос и разбор конверта', () => {
  it('делает ровно один POST /chat/completions с ключом только в Authorization и нужными полями', async () => {
    const { fetchImpl, calls } = recordingFetch(async () =>
      new Response(completionEnvelope(JSON.stringify({ vehicle: {}, items: [], warnings: [] })), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    const config = configWith({ DEEPSEEK_MODEL: 'deepseek-flash', AI_PARTS_MAX_TOKENS: '2000' });

    const result = await requestDeepSeekSelection({
      config,
      messages: MESSAGES,
      userId: 'pseudonym-user-hash',
      fetchImpl,
    });

    expect(result.content).toBe(JSON.stringify({ vehicle: {}, items: [], warnings: [] }));
    expect(result.usage).toEqual({ promptTokens: 12, completionTokens: 34 });
    expect(calls).toHaveLength(1);

    const call = calls[0]!;
    expect(call.url).toBe('https://api.deepseek.com/chat/completions');
    expect(call.url).not.toContain(SECRET_KEY);
    expect(call.init.method).toBe('POST');
    expect(call.init.redirect).toBe('manual');
    expect(call.init.signal).toBeInstanceOf(AbortSignal);
    expect(call.init.headers['Authorization']).toBe(`Bearer ${SECRET_KEY}`);
    expect(call.init.headers['Content-Type']).toBe('application/json');
    expect(call.init.headers['Accept']).toBe('application/json');
    expect(call.init.headers['User-Agent']).toBe('AutoPartsDemo-AI-Parts/1.0');
    expect(call.init.headers['x-opencode-session']).toBe('pseudonym-user-hash');
    // Ключ не должен утечь в тело/URL.
    expect(call.init.body).not.toContain(SECRET_KEY);

    const payload = JSON.parse(call.init.body) as Record<string, unknown>;
    expect(payload).toEqual({
      model: 'deepseek-flash',
      messages: MESSAGES,
      response_format: { type: 'json_object' },
      thinking: { type: 'disabled' },
      temperature: 0.1,
      max_tokens: 2_000,
      user: 'pseudonym-user-hash',
    });
    // Заголовок сессии шлюза совпадает с псевдонимом `user` из тела; ключ есть только в Authorization.
    expect(call.init.headers['x-opencode-session']).toBe(payload['user']);
    const nonAuthorizationHeaders = Object.entries(call.init.headers).filter(
      ([name]) => name.toLowerCase() !== 'authorization',
    );
    expect(JSON.stringify(nonAuthorizationHeaders)).not.toContain(SECRET_KEY);
  });

  it('использует base URL и модель из конфигурации (путь /v1 сохраняется)', async () => {
    const { fetchImpl, calls } = recordingFetch(async () => new Response(completionEnvelope('{"ok":true}'), { status: 200 }));
    const config = configWith({
      DEEPSEEK_BASE_URL: 'https://gateway.example.test:8443/v1/',
      DEEPSEEK_MODEL: 'deepseek-flash-custom',
      AI_PARTS_MAX_TOKENS: '321',
    });

    await requestDeepSeekSelection({ config, messages: MESSAGES, userId: 'u', fetchImpl });

    expect(calls[0]?.url).toBe('https://gateway.example.test:8443/v1/chat/completions');
    const payload = JSON.parse(calls[0]!.init.body) as Record<string, unknown>;
    expect(payload['model']).toBe('deepseek-flash-custom');
    expect(payload['max_tokens']).toBe(321);
  });

  it('OpenCode Go: base/model из env, User-Agent и стабильный x-opencode-session = userId на каждом запросе', async () => {
    const { fetchImpl, calls } = recordingFetch(async () => new Response(completionEnvelope('{"ok":true}'), { status: 200 }));
    const config = configWith({
      DEEPSEEK_BASE_URL: 'https://opencode.ai/inference/go/openai/v1',
      DEEPSEEK_MODEL: 'deepseek-v4.1-flash',
    });
    const userId = '0123456789abcdef0123456789abcdef';

    await requestDeepSeekSelection({ config, messages: MESSAGES, userId, fetchImpl });
    await requestDeepSeekSelection({
      config,
      messages: [{ role: 'user', content: 'другой запрос' }],
      userId,
      fetchImpl,
    });

    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.url).toBe('https://opencode.ai/inference/go/openai/v1/chat/completions');
      expect(call.url).not.toContain(SECRET_KEY);
      expect(call.init.method).toBe('POST');
      expect(call.init.redirect).toBe('manual');
      expect(call.init.headers['Authorization']).toBe(`Bearer ${SECRET_KEY}`);
      expect(call.init.headers['User-Agent']).toBe('AutoPartsDemo-AI-Parts/1.0');
      expect(call.init.headers['x-opencode-session']).toBe(userId);
      expect(call.init.headers['x-opencode-session']).not.toBe(SECRET_KEY);
      expect(call.init.headers['x-opencode-session']).not.toContain(SECRET_KEY);
    }
    expect(calls.map((call) => (JSON.parse(call.init.body) as Record<string, unknown>)['model'])).toEqual([
      'deepseek-v4.1-flash',
      'deepseek-v4.1-flash',
    ]);
    expect(calls.map((call) => call.init.headers['x-opencode-session'])).toEqual([userId, userId]);
  });

  it('без ключа/при выключенном флаге не делает сетевых вызовов → 503 AI_NOT_CONFIGURED', async () => {
    const { fetchImpl, calls } = recordingFetch(async () => {
      throw new Error('сеть не должна вызываться');
    });

    for (const config of [
      resolveAiSelectionConfig(envWith()),
      configWith({ AI_PARTS_ENABLED: 'false' }),
      configWith({ DEEPSEEK_BASE_URL: 'http://api.deepseek.com' }),
    ]) {
      const error = await expectAppError(
        requestDeepSeekSelection({ config, messages: MESSAGES, userId: 'u', fetchImpl }),
      );
      expect(error.code).toBe('AI_NOT_CONFIGURED');
      expect(error.statusCode).toBe(503);
    }
    expect(calls).toHaveLength(0);
  });

  it('невалидный usage не ломает ответ (возвращает null-поля)', async () => {
    const { fetchImpl } = recordingFetch(async () =>
      new Response(completionEnvelope('{"ok":true}', { prompt_tokens: '12', completion_tokens: -1 }), { status: 200 }),
    );
    const result = await requestDeepSeekSelection({ config: configWith(), messages: MESSAGES, userId: 'u', fetchImpl });
    expect(result.usage).toBeNull();
  });
});

describe('requestDeepSeekSelection: ошибки провайдера → безопасные AppError', () => {
  const cases: ReadonlyArray<readonly [number, string, number]> = [
    [401, 'AI_PROVIDER_AUTH', 503],
    [403, 'AI_PROVIDER_AUTH', 503],
    [402, 'AI_PROVIDER_BALANCE', 503],
    [429, 'AI_PROVIDER_RATE_LIMITED', 429],
    [500, 'AI_PROVIDER_UNAVAILABLE', 502],
    [503, 'AI_PROVIDER_UNAVAILABLE', 502],
    [400, 'AI_PROVIDER_REJECTED', 502],
    [422, 'AI_PROVIDER_REJECTED', 502],
  ];

  for (const [status, code, statusCode] of cases) {
    it(`HTTP ${status} → ${code} ${statusCode}, тело провайдера не читается и не попадает в текст`, async () => {
      const { fetchImpl, calls } = recordingFetch(
        async () => new Response(JSON.stringify({ error: PROVIDER_BODY_MARKER }), { status }),
      );
      const sessionPseudonym = 'session-pseudonym-marker';

      const error = await expectAppError(
        requestDeepSeekSelection({ config: configWith(), messages: MESSAGES, userId: sessionPseudonym, fetchImpl }),
      );
      expect(error.code).toBe(code);
      expect(error.statusCode).toBe(statusCode);
      expect(error.message).not.toContain(PROVIDER_BODY_MARKER);
      expect(error.message).not.toContain(SECRET_KEY);
      expect(error.message).not.toContain(sessionPseudonym);
      expect(calls).toHaveLength(1);
      expect(calls[0]!.init.headers['User-Agent']).toBe('AutoPartsDemo-AI-Parts/1.0');
      expect(calls[0]!.init.headers['x-opencode-session']).toBe(sessionPseudonym);
    });
  }

  it('редирект 302 не выполняется (redirect manual) → AI_PROVIDER_REJECTED 502, повторных вызовов нет', async () => {
    const { fetchImpl, calls } = recordingFetch(
      async () => new Response(null, { status: 302, headers: { location: 'https://evil.example/steal' } }),
    );

    const error = await expectAppError(
      requestDeepSeekSelection({ config: configWith(), messages: MESSAGES, userId: 'u', fetchImpl }),
    );
    expect(error.code).toBe('AI_PROVIDER_REJECTED');
    expect(error.statusCode).toBe(502);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.init.redirect).toBe('manual');
  });

  it('сетевая ошибка → AI_PROVIDER_NETWORK 502 без внутренних деталей', async () => {
    const { fetchImpl } = recordingFetch(async () => {
      throw new Error(`connect ECONNREFUSED 10.42.0.22 ${PROVIDER_BODY_MARKER}`);
    });
    const error = await expectAppError(
      requestDeepSeekSelection({ config: configWith(), messages: MESSAGES, userId: 'u', fetchImpl }),
    );
    expect(error.code).toBe('AI_PROVIDER_NETWORK');
    expect(error.statusCode).toBe(502);
    expect(error.message).not.toContain(PROVIDER_BODY_MARKER);
    expect(error.message).not.toContain('ECONNREFUSED');
  });

  it('AbortError от fetch → AI_TIMEOUT 504', async () => {
    const { fetchImpl } = recordingFetch(async () => {
      throw new DOMException('The operation was aborted', 'AbortError');
    });
    const error = await expectAppError(
      requestDeepSeekSelection({ config: configWith(), messages: MESSAGES, userId: 'u', fetchImpl }),
    );
    expect(error.code).toBe('AI_TIMEOUT');
    expect(error.statusCode).toBe(504);
  });

  it('зависший fetch обрывается по таймауту → AI_TIMEOUT 504', async () => {
    const { fetchImpl, calls } = recordingFetch(() => new Promise<Response>(() => undefined));
    const started = Date.now();
    const error = await expectAppError(
      requestDeepSeekSelection({ config: configWith(), messages: MESSAGES, userId: 'u', fetchImpl, timeoutMs: 25 }),
    );
    expect(error.code).toBe('AI_TIMEOUT');
    expect(error.statusCode).toBe(504);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.init.signal.aborted).toBe(true);
  });

  it('зависшее чтение тела ответа тоже ограничено таймаутом → AI_TIMEOUT 504', async () => {
    const fakeResponse = {
      status: 200,
      headers: new Headers(),
      body: null,
      text: () => new Promise<string>(() => undefined),
    } as unknown as Response;
    const fetchImpl: DeepSeekFetch = async () => fakeResponse;

    const error = await expectAppError(
      requestDeepSeekSelection({ config: configWith(), messages: MESSAGES, userId: 'u', fetchImpl, timeoutMs: 25 }),
    );
    expect(error.code).toBe('AI_TIMEOUT');
    expect(error.statusCode).toBe(504);
  });
});

describe('requestDeepSeekSelection: невалидный конверт и защита от переполнения', () => {
  const invalidContents: ReadonlyArray<readonly [string, unknown]> = [
    ['не JSON', 'not json at all'],
    ['не объект', '[]'],
    ['нет choices', JSON.stringify({ id: 'x' })],
    ['choices пуст', JSON.stringify({ choices: [] })],
    ['choices[0] не объект', JSON.stringify({ choices: ['x'] })],
    ['нет message', JSON.stringify({ choices: [{}] })],
    ['content отсутствует', JSON.stringify({ choices: [{ message: {} }] })],
    ['content null', completionEnvelope(null)],
    ['content пустая строка', completionEnvelope('')],
    ['content только пробелы', completionEnvelope('   \n ')],
    ['content массив', completionEnvelope([{ type: 'text', text: '{"a":1}' }])],
  ];

  for (const [label, raw] of invalidContents) {
    it(`${label} → 502 AI_INVALID_RESPONSE`, async () => {
      const { fetchImpl } = recordingFetch(async () => new Response(raw as string, { status: 200 }));
      const error = await expectAppError(
        requestDeepSeekSelection({ config: configWith(), messages: MESSAGES, userId: 'u', fetchImpl }),
      );
      expect(error.code).toBe('AI_INVALID_RESPONSE');
      expect(error.statusCode).toBe(502);
    });
  }

  it('слишком большой Content-Length отклоняется до чтения тела → 502 AI_INVALID_RESPONSE', async () => {
    const { fetchImpl } = recordingFetch(
      async () =>
        new Response('{}', {
          status: 200,
          headers: { 'content-length': String(AI_MAX_PROVIDER_RESPONSE_BYTES + 1) },
        }),
    );
    const error = await expectAppError(
      requestDeepSeekSelection({ config: configWith(), messages: MESSAGES, userId: 'u', fetchImpl }),
    );
    expect(error.code).toBe('AI_INVALID_RESPONSE');
    expect(error.statusCode).toBe(502);
  });

  it('слишком большое тело без Content-Length тоже отклоняется → 502 AI_INVALID_RESPONSE', async () => {
    const huge = completionEnvelope('x'.repeat(AI_MAX_PROVIDER_RESPONSE_BYTES));
    const { fetchImpl } = recordingFetch(async () => new Response(huge, { status: 200 }));
    const error = await expectAppError(
      requestDeepSeekSelection({ config: configWith(), messages: MESSAGES, userId: 'u', fetchImpl }),
    );
    expect(error.code).toBe('AI_INVALID_RESPONSE');
    expect(error.statusCode).toBe(502);
  });
});
