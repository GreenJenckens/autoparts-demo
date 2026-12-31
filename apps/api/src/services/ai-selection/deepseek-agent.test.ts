import { loadEnv, type Env } from '@autopartsdemo/config';
import { AppError } from '@autopartsdemo/core';
import { describe, expect, it } from 'vitest';

import { AI_MAX_PROVIDER_RESPONSE_BYTES, resolveAiSelectionConfig } from './config.js';
import {
  requestDeepSeekAgentStep,
  type DeepSeekAgentStepRequest,
  type DeepSeekFetch,
  type DeepSeekRequestInit,
  type DeepSeekToolDefinition,
} from './deepseek.js';
import type { DeepSeekMessage } from './prompt.js';

const SECRET_KEY = 'fixture_deepseek_key_not_real_123';
const PROVIDER_MARKER = 'PROVIDER_SENSITIVE_DETAIL_AGENT_42';
const USER_ID = '0123456789abcdef0123456789abcdef';

const TOOLS: readonly DeepSeekToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'web_search',
      description: 'Найти информацию в интернете',
      parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'check_offers',
      description: 'Проверить офферы поставщиков',
      parameters: { type: 'object', properties: { brand: { type: 'string' }, article: { type: 'string' } } },
    },
  },
];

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

function agentEnvelope(
  message: Record<string, unknown>,
  options: { finish?: string | null; usage?: unknown } = {},
): string {
  const usage = Object.prototype.hasOwnProperty.call(options, 'usage')
    ? options.usage
    : {
        prompt_tokens: 10,
        completion_tokens: 20,
        completion_tokens_details: { reasoning_tokens: 7 },
      };
  return JSON.stringify({
    id: 'chatcmpl-agent-test',
    object: 'chat.completion',
    choices: [
      {
        index: 0,
        message: { role: 'assistant', ...message },
        finish_reason: options.finish ?? 'stop',
      },
    ],
    usage,
  });
}

function okResponse(raw: string): Response {
  return new Response(raw, { status: 200, headers: { 'content-type': 'application/json' } });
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

function payloadOf(calls: readonly CapturedCall[], index = 0): Record<string, any> {
  return JSON.parse(calls[index]!.init.body) as Record<string, any>;
}

function baseRequest(overrides: Partial<DeepSeekAgentStepRequest> = {}): DeepSeekAgentStepRequest {
  return {
    config: configWith(),
    messages: MESSAGES,
    userId: USER_ID,
    fetchImpl: async () => okResponse(agentEnvelope({ content: '{"ok":true}' })),
    ...overrides,
  };
}

describe('requestDeepSeekAgentStep: промежуточный шаг с native tools и reasoning', () => {
  it('тело: tools + tool_choice auto, thinking enabled, temperature 0.1, max_tokens 4096, без response_format', async () => {
    const { fetchImpl, calls } = recordingFetch(async () => okResponse(agentEnvelope({ content: '{"ok":true}' })));

    await requestDeepSeekAgentStep(
      baseRequest({ fetchImpl, tools: TOOLS, toolChoice: 'auto', timeoutMs: 30_000 }),
    );

    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.url).toBe('https://api.deepseek.com/chat/completions');
    expect(call.init.method).toBe('POST');
    expect(call.init.redirect).toBe('manual');
    expect(call.init.signal).toBeInstanceOf(AbortSignal);
    expect(call.init.headers['Authorization']).toBe(`Bearer ${SECRET_KEY}`);
    expect(call.init.headers['Content-Type']).toBe('application/json');
    expect(call.init.headers['Accept']).toBe('application/json');
    expect(call.init.headers['User-Agent']).toBe('AutoPartsDemo-AI-Parts/1.0');
    expect(call.init.headers['x-opencode-session']).toBe(USER_ID);
    expect(call.init.body).not.toContain(SECRET_KEY);

    const payload = payloadOf(calls);
    expect(payload).toEqual({
      model: 'deepseek-flash',
      messages: MESSAGES,
      tools: TOOLS,
      tool_choice: 'auto',
      thinking: { type: 'enabled' },
      temperature: 0.1,
      max_tokens: 4_096,
      user: USER_ID,
    });
    expect(payload['response_format']).toBeUndefined();
  });

  it('без tools и без jsonResponse: tools/tool_choice/response_format отсутствуют, thinking enabled', async () => {
    const { fetchImpl, calls } = recordingFetch(async () => okResponse(agentEnvelope({ content: '{"ok":true}' })));
    await requestDeepSeekAgentStep(baseRequest({ fetchImpl }));
    const payload = payloadOf(calls);
    expect(payload).toEqual({
      model: 'deepseek-flash',
      messages: MESSAGES,
      thinking: { type: 'enabled' },
      temperature: 0.1,
      max_tokens: 4_096,
      user: USER_ID,
    });
  });

  it('финальный шаг: jsonResponse → response_format json_object, tools отсутствуют, thinking enabled', async () => {
    const { fetchImpl, calls } = recordingFetch(async () =>
      okResponse(agentEnvelope({ content: '{"vehicle":{},"items":[],"warnings":[]}' })),
    );
    const result = await requestDeepSeekAgentStep(baseRequest({ fetchImpl, tools: undefined, jsonResponse: true }));

    expect(result.content).toBe('{"vehicle":{},"items":[],"warnings":[]}');
    const payload = payloadOf(calls);
    expect(payload).toEqual({
      model: 'deepseek-flash',
      messages: MESSAGES,
      response_format: { type: 'json_object' },
      thinking: { type: 'enabled' },
      temperature: 0.1,
      max_tokens: 4_096,
      user: USER_ID,
    });
    expect(payload['tools']).toBeUndefined();
    expect(payload['tool_choice']).toBeUndefined();
  });

  it('max_tokens берётся из AI_PARTS_MAX_TOKENS (например, 8192)', async () => {
    const { fetchImpl, calls } = recordingFetch(async () => okResponse(agentEnvelope({ content: '{"ok":true}' })));
    await requestDeepSeekAgentStep(
      baseRequest({ config: configWith({ AI_PARTS_MAX_TOKENS: '8192' }), fetchImpl, tools: TOOLS }),
    );
    expect(payloadOf(calls)['max_tokens']).toBe(8_192);
  });

  it('tools=[] трактуется как отсутствие инструментов', async () => {
    const { fetchImpl, calls } = recordingFetch(async () => okResponse(agentEnvelope({ content: '{"ok":true}' })));
    await requestDeepSeekAgentStep(baseRequest({ fetchImpl, tools: [] }));
    const payload = payloadOf(calls);
    expect(payload['tools']).toBeUndefined();
    expect(payload['tool_choice']).toBeUndefined();
  });
});

describe('requestDeepSeekAgentStep: разбор ответа (reasoning, tool_calls, usage)', () => {
  it('tool_calls с content null: assistantMessage пригоден для истории, toolCalls плоский', async () => {
    const raw = agentEnvelope(
      {
        content: null,
        reasoning: 'Сначала проверю категорию детали.',
        tool_calls: [
          {
            id: 'call_1',
            index: 0,
            type: 'function',
            function: { name: 'web_search', arguments: '{"query":"Honda Accord 2009 передний амортизатор"}' },
          },
          {
            id: 'call_2',
            type: 'function',
            function: { name: 'check_offers', arguments: '{"brand":"KYB","article":"341001"}' },
          },
        ],
      },
      { finish: 'tool_calls' },
    );
    const { fetchImpl } = recordingFetch(async () => okResponse(raw));
    const result = await requestDeepSeekAgentStep(baseRequest({ fetchImpl, tools: TOOLS }));

    expect(result.content).toBeNull();
    expect(result.finishReason).toBe('tool_calls');
    expect(result.toolCalls).toEqual([
      { id: 'call_1', name: 'web_search', arguments: '{"query":"Honda Accord 2009 передний амортизатор"}' },
      { id: 'call_2', name: 'check_offers', arguments: '{"brand":"KYB","article":"341001"}' },
    ]);
    expect(result.assistantMessage).toEqual({
      role: 'assistant',
      content: null,
      reasoning: 'Сначала проверю категорию детали.',
      tool_calls: [
        {
          id: 'call_1',
          type: 'function',
          function: { name: 'web_search', arguments: '{"query":"Honda Accord 2009 передний амортизатор"}' },
          index: 0,
        },
        {
          id: 'call_2',
          type: 'function',
          function: { name: 'check_offers', arguments: '{"brand":"KYB","article":"341001"}' },
        },
      ],
    });
    expect(result.usage).toEqual({ promptTokens: 10, completionTokens: 20, reasoningTokens: 7 });
  });

  it('content "" с tool_calls валиден (не ошибка); reasoning_content сохраняется', async () => {
    const raw = agentEnvelope(
      {
        content: '',
        reasoning_content: 'reasoning через reasoning_content',
        tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'web_search', arguments: '{}' } }],
      },
      { finish: 'tool_calls' },
    );
    const { fetchImpl } = recordingFetch(async () => okResponse(raw));
    const result = await requestDeepSeekAgentStep(baseRequest({ fetchImpl, tools: TOOLS }));
    expect(result.content).toBe('');
    expect(result.toolCalls).toHaveLength(1);
    expect(result.assistantMessage).toEqual({
      role: 'assistant',
      content: '',
      reasoning_content: 'reasoning через reasoning_content',
      tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'web_search', arguments: '{}' } }],
    });
  });

  it('reasoning отсутствует/null → поля нет; оба поля (reasoning и reasoning_content) сохраняются', async () => {
    const absent = agentEnvelope({ content: '{"ok":true}', reasoning: null });
    const both = agentEnvelope({ content: '{"ok":true}', reasoning: 'r1', reasoning_content: 'r2' });
    const responses = [absent, both];
    let index = 0;
    const { fetchImpl } = recordingFetch(async () => okResponse(responses[index++]!));

    const first = await requestDeepSeekAgentStep(baseRequest({ fetchImpl }));
    expect(first.assistantMessage).toEqual({ role: 'assistant', content: '{"ok":true}' });
    expect('reasoning' in first.assistantMessage).toBe(false);
    expect('reasoning_content' in first.assistantMessage).toBe(false);

    const second = await requestDeepSeekAgentStep(baseRequest({ fetchImpl }));
    expect(second.assistantMessage).toEqual({
      role: 'assistant',
      content: '{"ok":true}',
      reasoning: 'r1',
      reasoning_content: 'r2',
    });
  });

  it('usage: reasoning_tokens из completion_tokens_details; fallback на usage.opencode.tokens.reasoning; иначе 0', async () => {
    const raws = [
      agentEnvelope(
        { content: '{"ok":true}' },
        {
          usage: {
            prompt_tokens: 100,
            completion_tokens: 40,
            completion_tokens_details: { reasoning_tokens: 25 },
            opencode: { tokens: { reasoning: 25 } },
          },
        },
      ),
      agentEnvelope(
        { content: '{"ok":true}' },
        { usage: { prompt_tokens: 5, completion_tokens: 6, opencode: { tokens: { reasoning: 11 } } } },
      ),
      agentEnvelope({ content: '{"ok":true}' }, { usage: { prompt_tokens: 5, completion_tokens: 6 } }),
      agentEnvelope({ content: '{"ok":true}' }, { usage: undefined }),
    ];
    let index = 0;
    const { fetchImpl } = recordingFetch(async () => okResponse(raws[index++]!));

    expect((await requestDeepSeekAgentStep(baseRequest({ fetchImpl }))).usage).toEqual({
      promptTokens: 100,
      completionTokens: 40,
      reasoningTokens: 25,
    });
    expect((await requestDeepSeekAgentStep(baseRequest({ fetchImpl }))).usage).toEqual({
      promptTokens: 5,
      completionTokens: 6,
      reasoningTokens: 11,
    });
    expect((await requestDeepSeekAgentStep(baseRequest({ fetchImpl }))).usage).toEqual({
      promptTokens: 5,
      completionTokens: 6,
      reasoningTokens: 0,
    });
    expect((await requestDeepSeekAgentStep(baseRequest({ fetchImpl }))).usage).toEqual({
      promptTokens: null,
      completionTokens: null,
      reasoningTokens: 0,
    });
  });

  it('история с assistant/tool сообщениями передаётся как есть', async () => {
    const history: DeepSeekMessage[] = [
      ...MESSAGES,
      {
        role: 'assistant',
        content: null,
        reasoning: 'думаю',
        tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'web_search', arguments: '{"query":"x"}' } }],
      },
      { role: 'tool', tool_call_id: 'call_1', name: 'web_search', content: '{"ok":true,"results":[]}' },
    ];
    const { fetchImpl, calls } = recordingFetch(async () => okResponse(agentEnvelope({ content: '{"ok":true}' })));
    await requestDeepSeekAgentStep(baseRequest({ fetchImpl, messages: history, tools: TOOLS }));
    expect(payloadOf(calls)['messages']).toEqual(history);
  });
});

describe('requestDeepSeekAgentStep: finish_reason=length → AI_RESPONSE_TRUNCATED 502', () => {
  it('length с content null и с частичными tool_calls — всегда ошибка обрыва', async () => {
    for (const message of [
      { content: null },
      { content: '{"vehicle":{"make":"Hon' },
      {
        content: null,
        tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'web_search', arguments: '{"query":"обр' } }],
      },
    ]) {
      const raw = agentEnvelope(message, { finish: 'length' });
      const { fetchImpl } = recordingFetch(async () => okResponse(raw));
      const error = await expectAppError(requestDeepSeekAgentStep(baseRequest({ fetchImpl, tools: TOOLS })));
      expect(error.code).toBe('AI_RESPONSE_TRUNCATED');
      expect(error.statusCode).toBe(502);
      expect(error.message).not.toContain('vehicle');
    }
  });
});

describe('requestDeepSeekAgentStep: невалидный конверт и ошибки провайдера', () => {
  const invalidEnvelopes: ReadonlyArray<readonly [string, string]> = [
    ['не JSON', 'not json at all SECRET'],
    ['не объект', '[]'],
    ['нет choices', JSON.stringify({ id: 'x' })],
    ['choices пуст', JSON.stringify({ choices: [] })],
    ['choices[0] не объект', JSON.stringify({ choices: ['x'] })],
    ['нет message', JSON.stringify({ choices: [{}] })],
    ['content массив', agentEnvelope({ content: [{ type: 'text', text: 'x' }] })],
    ['content число', agentEnvelope({ content: 42 })],
    ['role не assistant', JSON.stringify({ choices: [{ message: { role: 'user', content: 'x' } }] })],
    ['tool_calls не массив', agentEnvelope({ content: null, tool_calls: 'oops' })],
    ['tool_call не объект', agentEnvelope({ content: null, tool_calls: ['x'] })],
    ['tool_call без id', agentEnvelope({ content: null, tool_calls: [{ type: 'function', function: { name: 'x', arguments: '{}' } }] })],
    ['tool_call без function', agentEnvelope({ content: null, tool_calls: [{ id: 'call_1', type: 'function' }] })],
    ['tool_call без name', agentEnvelope({ content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { arguments: '{}' } }] })],
    ['tool_call arguments не строка', agentEnvelope({ content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'x', arguments: {} } }] })],
  ];

  for (const [label, raw] of invalidEnvelopes) {
    it(`${label} → 502 AI_INVALID_RESPONSE`, async () => {
      const { fetchImpl } = recordingFetch(async () => okResponse(raw));
      const error = await expectAppError(requestDeepSeekAgentStep(baseRequest({ fetchImpl, tools: TOOLS })));
      expect(error.code).toBe('AI_INVALID_RESPONSE');
      expect(error.statusCode).toBe(502);
      expect(error.message).not.toContain('SECRET');
    });
  }

  it('HTTP-ошибки маппятся так же безопасно: 401→503 AUTH, 429→429, 500→502, 400→502 REJECTED', async () => {
    for (const [status, code, statusCode] of [
      [401, 'AI_PROVIDER_AUTH', 503],
      [403, 'AI_PROVIDER_AUTH', 503],
      [402, 'AI_PROVIDER_BALANCE', 503],
      [429, 'AI_PROVIDER_RATE_LIMITED', 429],
      [500, 'AI_PROVIDER_UNAVAILABLE', 502],
      [400, 'AI_PROVIDER_REJECTED', 502],
    ] as const) {
      const { fetchImpl } = recordingFetch(
        async () => new Response(JSON.stringify({ error: PROVIDER_MARKER }), { status }),
      );
      const error = await expectAppError(requestDeepSeekAgentStep(baseRequest({ fetchImpl, tools: TOOLS })));
      expect(error.code).toBe(code);
      expect(error.statusCode).toBe(statusCode);
      expect(error.message).not.toContain(PROVIDER_MARKER);
      expect(error.message).not.toContain(SECRET_KEY);
    }
  });

  it('без ключа/при выключенном флаге — 503 AI_NOT_CONFIGURED без сети', async () => {
    const { fetchImpl, calls } = recordingFetch(async () => {
      throw new Error('сеть не должна вызываться');
    });
    for (const config of [
      resolveAiSelectionConfig(envWith()),
      configWith({ AI_PARTS_ENABLED: 'false' }),
      configWith({ DEEPSEEK_BASE_URL: 'http://api.deepseek.com' }),
    ]) {
      const error = await expectAppError(requestDeepSeekAgentStep(baseRequest({ config, fetchImpl, tools: TOOLS })));
      expect(error.code).toBe('AI_NOT_CONFIGURED');
      expect(error.statusCode).toBe(503);
    }
    expect(calls).toHaveLength(0);
  });

  it('сеть/AbortError/зависший fetch → безопасные AI_PROVIDER_NETWORK 502 / AI_TIMEOUT 504', async () => {
    const network = recordingFetch(async () => {
      throw new Error(`ECONNREFUSED ${PROVIDER_MARKER}`);
    });
    const networkError = await expectAppError(
      requestDeepSeekAgentStep(baseRequest({ fetchImpl: network.fetchImpl, tools: TOOLS })),
    );
    expect(networkError.code).toBe('AI_PROVIDER_NETWORK');
    expect(networkError.statusCode).toBe(502);
    expect(networkError.message).not.toContain(PROVIDER_MARKER);

    const aborted = recordingFetch(async () => {
      throw new DOMException('aborted', 'AbortError');
    });
    const abortedError = await expectAppError(
      requestDeepSeekAgentStep(baseRequest({ fetchImpl: aborted.fetchImpl, tools: TOOLS })),
    );
    expect(abortedError.code).toBe('AI_TIMEOUT');
    expect(abortedError.statusCode).toBe(504);

    const hanging = recordingFetch(() => new Promise<Response>(() => undefined));
    const started = Date.now();
    const timeoutError = await expectAppError(
      requestDeepSeekAgentStep(baseRequest({ fetchImpl: hanging.fetchImpl, tools: TOOLS, timeoutMs: 25 })),
    );
    expect(timeoutError.code).toBe('AI_TIMEOUT');
    expect(timeoutError.statusCode).toBe(504);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(hanging.calls).toHaveLength(1);
    expect(hanging.calls[0]!.init.signal.aborted).toBe(true);
  });

  it('timeoutMs <= 0 → AI_TIMEOUT сразу, без сетевого вызова', async () => {
    const { fetchImpl, calls } = recordingFetch(async () => okResponse(agentEnvelope({ content: '{"ok":true}' })));
    const error = await expectAppError(requestDeepSeekAgentStep(baseRequest({ fetchImpl, timeoutMs: 0 })));
    expect(error.code).toBe('AI_TIMEOUT');
    expect(error.statusCode).toBe(504);
    expect(calls).toHaveLength(0);
  });

  it('слишком большой ответ (Content-Length и фактическое тело) → 502 AI_INVALID_RESPONSE', async () => {
    const byLength = recordingFetch(
      async () =>
        new Response('{}', {
          status: 200,
          headers: { 'content-length': String(AI_MAX_PROVIDER_RESPONSE_BYTES + 1) },
        }),
    );
    const error1 = await expectAppError(requestDeepSeekAgentStep(baseRequest({ fetchImpl: byLength.fetchImpl })));
    expect(error1.code).toBe('AI_INVALID_RESPONSE');

    const huge = agentEnvelope({ content: 'x'.repeat(AI_MAX_PROVIDER_RESPONSE_BYTES) });
    const byBody = recordingFetch(async () => okResponse(huge));
    const error2 = await expectAppError(requestDeepSeekAgentStep(baseRequest({ fetchImpl: byBody.fetchImpl })));
    expect(error2.code).toBe('AI_INVALID_RESPONSE');
    expect(error2.statusCode).toBe(502);
  });
});
