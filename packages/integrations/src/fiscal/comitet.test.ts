/**
 * Контрактные тесты фискального адаптера КОМТЕТ (срез 4a, task-25).
 * Fake transport, синтетические ответы; реальные чеки не отправляются.
 */

import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FetchLike, HttpResponseLike } from '../http';
import { createHttpTransport } from '../http';
import { createFakeTransport, jsonResponse, textResponse } from '../test-support/fake';
import type { FiscalResult } from './fiscal';
import { FISCAL_PROVIDER_IDS } from './fiscal';
import {
  COMITET_ORIGIN,
  COMITET_PROVIDER,
  COMITET_TITLE,
  comitetSignature,
  createComitetFiscalAdapter,
} from './comitet';
import type { ComitetConfig } from './comitet';

const SHOP_ID = 'shop-1';
const SECRET_KEY = 'comitet-secret-hmac-key-value';
const QUEUE_ID = 'queue-1';
const REQUEST_ID = 'req-comitet-0001';
const NOW = () => new Date('2026-11-06T03:00:00.000Z');
const TASK_URL = `${COMITET_ORIGIN}/api/shop/v2/queues/${QUEUE_ID}/task`;

const CONFIG = { shopId: SHOP_ID, secretKey: SECRET_KEY, queueId: QUEUE_ID } as const;

const RECEIPT: Record<string, unknown> = {
  positions: [{ name: 'Фильтр масляный', quantity: 1, price: 100 }],
  payments: [{ type: 'card', sum: '100.00' }],
};

function adapterWith(
  handler: Parameters<typeof createFakeTransport>[0],
  config: ComitetConfig | undefined = CONFIG,
) {
  const { transport, calls } = createFakeTransport(handler);
  const adapter = createComitetFiscalAdapter({ config, transport, now: NOW });
  return { adapter, calls };
}

function adapterNoConfig(handler: Parameters<typeof createFakeTransport>[0]) {
  const { transport, calls } = createFakeTransport(handler);
  const adapter = createComitetFiscalAdapter({ transport, now: NOW });
  return { adapter, calls };
}

function saleInput(overrides: Record<string, unknown> = {}) {
  return { requestId: REQUEST_ID, amountKopecks: 10_000, receipt: RECEIPT, ...overrides };
}

function taskResponse(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'task-1',
    external_id: REQUEST_ID,
    state: 'done',
    fiscal_data: {
      i: '1',
      fn: 'fn-1',
      t: '20261106T030000',
      n: 'doc-987',
      fp: 'fp-1',
      s: '100.00',
    },
    ...overrides,
  };
}

function expectStatus(result: FiscalResult, status: FiscalResult['status']): void {
  expect(result.status).toBe(status);
}

function expectNotFiscalized(result: FiscalResult): void {
  expect(result.status).not.toBe('ready');
  expect(result).not.toHaveProperty('fiscalDocNo');
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('провайдеры фискализации', () => {
  it('фискальный провайдер ровно один: comitet', () => {
    expect(FISCAL_PROVIDER_IDS).toEqual(['comitet']);
    const { adapter } = adapterWith(() => jsonResponse({}));
    expect(adapter.provider).toBe(COMITET_PROVIDER);
    expect(COMITET_PROVIDER).toBe('comitet');
    expect(adapter.title).toBe(COMITET_TITLE);
    expect(FISCAL_PROVIDER_IDS).not.toContain('alfa');
  });
});

describe('КОМТЕТ: конфигурация', () => {
  it('без конфига — blocked_external с missing, чек не отправляется', async () => {
    const { adapter, calls } = adapterNoConfig(() => jsonResponse({}));
    expect(adapter.status()).toBe('blocked_external');

    const sale = await adapter.sale(saleInput());
    expectStatus(sale, 'blocked_external');
    if (sale.status === 'blocked_external') {
      expect(sale.missing).toEqual(['COMITET_SHOP_ID', 'COMITET_SECRET_KEY', 'COMITET_QUEUE_ID']);
      expect(sale.reason.length).toBeGreaterThan(0);
    }
    expectNotFiscalized(sale);

    const refund = await adapter.refund(saleInput());
    expectStatus(refund, 'blocked_external');
    expect(calls).toHaveLength(0);
  });

  it('частичный конфиг блокируется с точным перечнем missing', async () => {
    const { adapter } = adapterWith(() => jsonResponse({}), {
      shopId: SHOP_ID,
      secretKey: '',
      queueId: '   ',
    });
    expect(adapter.status()).toBe('blocked_external');
    const result = await adapter.sale(saleInput());
    expectStatus(result, 'blocked_external');
    if (result.status === 'blocked_external') {
      expect(result.missing).toEqual(['COMITET_SECRET_KEY', 'COMITET_QUEUE_ID']);
    }
  });

  it('конфиг без транспорта — status error и явная ошибка, не success', async () => {
    const adapter = createComitetFiscalAdapter({ config: CONFIG, now: NOW });
    expect(adapter.status()).toBe('error');
    const result = await adapter.sale(saleInput());
    expectStatus(result, 'error');
    if (result.status === 'error') {
      expect(result.errorCode).toBe('TRANSPORT_NOT_CONFIGURED');
      expect(result.retryable).toBe(false);
    }
    expectNotFiscalized(result);
  });

  it('готовый конфиг с транспортом — status ready', () => {
    const { adapter } = adapterWith(() => jsonResponse({}));
    expect(adapter.status()).toBe('ready');
  });

  it('поддерживает позиционную сигнатуру плана P5: (config, transport?)', async () => {
    const { transport } = createFakeTransport(() => jsonResponse(taskResponse()));
    const adapter = createComitetFiscalAdapter(CONFIG, transport);
    expect(adapter.status()).toBe('ready');
    const result = await adapter.sale(saleInput());
    expectStatus(result, 'ready');
  });
});

describe('КОМТЕТ: валидация входа', () => {
  it.each([
    ['нулевая сумма', { amountKopecks: 0 }],
    ['дробные копейки', { amountKopecks: 10.5 }],
    ['короткий requestId', { requestId: 'short' }],
    ['receipt не объект', { receipt: null }],
    ['receipt-массив', { receipt: [] }],
  ])('%s — error INVALID_INPUT без отправки', async (_label, overrides) => {
    const { adapter, calls } = adapterWith(() => jsonResponse({}));
    const result = await adapter.sale(saleInput(overrides));
    expectStatus(result, 'error');
    if (result.status === 'error') expect(result.errorCode).toBe('INVALID_INPUT');
    expect(calls).toHaveLength(0);
  });

  it('другой external_id в теле чека — INVALID_INPUT без отправки', async () => {
    const { adapter, calls } = adapterWith(() => jsonResponse({}));
    const result = await adapter.sale(
      saleInput({ receipt: { ...RECEIPT, external_id: 'другой-чек-0001' } }),
    );
    expectStatus(result, 'error');
    if (result.status === 'error') expect(result.errorCode).toBe('INVALID_INPUT');
    expect(calls).toHaveLength(0);
  });
});

describe('КОМТЕТ: подтверждённая фискализация', () => {
  it('state=done + fiscal_data.n → ready с номером документа', async () => {
    const { adapter, calls } = adapterWith(() => jsonResponse(taskResponse()));
    const result = await adapter.sale(saleInput());
    expectStatus(result, 'ready');
    if (result.status === 'ready') {
      expect(result.taskId).toBe('task-1');
      expect(result.fiscalDocNo).toBe('doc-987');
      expect(result.fiscalSign).toBe('fp-1');
      expect(result.fiscalDriveNumber).toBe('fn-1');
      expect(result.registeredAt).toBe('20261106T030000');
      expect(result.amountKopecks).toBe(10_000);
      expect(result.kind).toBe('sale');
      expect(result.at).toBe('2026-11-06T03:00:00.000Z');
    }
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(TASK_URL);
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.init.headers.Authorization).toBe(SHOP_ID);
    expect(calls[0]?.init.headers['X-HMAC-Signature']).toBe(
      comitetSignature(SECRET_KEY, 'POST', TASK_URL, calls[0]?.init.body ?? ''),
    );
    const body = JSON.parse(calls[0]?.init.body ?? '{}') as Record<string, unknown>;
    expect(body.external_id).toBe(REQUEST_ID);
    expect(body).toMatchObject({ positions: RECEIPT.positions, payments: RECEIPT.payments });
    expect(JSON.stringify(result)).not.toContain(SECRET_KEY);
  });

  it('refund фискализируется как отдельная операция', async () => {
    const { adapter } = adapterWith(() => jsonResponse(taskResponse()));
    const result = await adapter.refund(saleInput());
    expectStatus(result, 'ready');
    if (result.status === 'ready') expect(result.kind).toBe('refund');
  });

  it('сигнатура HMAC-MD5 соответствует контракту КОМТЕТ', () => {
    const expected = createHmac('md5', SECRET_KEY)
      .update(`POST${TASK_URL}{}`)
      .digest('hex');
    expect(comitetSignature(SECRET_KEY, 'POST', TASK_URL, '{}')).toBe(expected);
    expect(comitetSignature(SECRET_KEY, 'POST', TASK_URL, '{}')).toMatch(/^[a-f0-9]{32}$/u);
  });
});

describe('КОМТЕТ: «done» без номера документа не фискализирует', () => {
  it('done без fiscal_data — error NO_FISCAL_DOC', async () => {
    const { adapter } = adapterWith(() => jsonResponse(taskResponse({ fiscal_data: null })));
    const result = await adapter.sale(saleInput());
    expectNotFiscalized(result);
    expectStatus(result, 'error');
    if (result.status === 'error') expect(result.errorCode).toBe('NO_FISCAL_DOC');
  });

  it('done с пустым fiscal_data.n — error NO_FISCAL_DOC', async () => {
    const { adapter } = adapterWith(() =>
      jsonResponse(
        taskResponse({
          fiscal_data: { i: '1', fn: 'fn-1', t: '20261106T030000', n: '', fp: 'fp-1', s: '100.00' },
        }),
      ),
    );
    const result = await adapter.sale(saleInput());
    expectNotFiscalized(result);
    expectStatus(result, 'error');
    if (result.status === 'error') expect(result.errorCode).toBe('NO_FISCAL_DOC');
  });

  it('done с другой суммой чека — error AMOUNT_MISMATCH', async () => {
    const { adapter } = adapterWith(() =>
      jsonResponse(
        taskResponse({
          fiscal_data: { i: '1', fn: 'fn-1', t: '20261106T030000', n: 'doc-987', fp: 'fp-1', s: '99.99' },
        }),
      ),
    );
    const result = await adapter.sale(saleInput());
    expectNotFiscalized(result);
    expectStatus(result, 'error');
    if (result.status === 'error') expect(result.errorCode).toBe('AMOUNT_MISMATCH');
  });
});

describe('КОМТЕТ: прочие состояния', () => {
  it('state=new — error PENDING (не фискализировано, можно проверить позже)', async () => {
    const { adapter } = adapterWith(() =>
      jsonResponse(taskResponse({ state: 'new', fiscal_data: null })),
    );
    const result = await adapter.sale(saleInput());
    expectNotFiscalized(result);
    expectStatus(result, 'error');
    if (result.status === 'error') {
      expect(result.errorCode).toBe('PENDING');
      expect(result.retryable).toBe(true);
    }
  });

  it('state=error — error FISCAL_FAILED', async () => {
    const { adapter } = adapterWith(() =>
      jsonResponse(taskResponse({ state: 'error', fiscal_data: null })),
    );
    const result = await adapter.sale(saleInput());
    expectStatus(result, 'error');
    if (result.status === 'error') expect(result.errorCode).toBe('FISCAL_FAILED');
  });

  it('числовой id без external_id в ответе — queued, не unknown', async () => {
    const { adapter } = adapterWith(() => jsonResponse({ id: 421_667_815, state: 'new' }));
    const result = await adapter.createTask(saleInput());
    expect(result.outcome).toBe('queued');
    expect(result.taskId).toBe('421667815');
  });

  it('readTask: числовые id и fiscal_data.n (как отдаёт КОМТЕТ v2) — succeeded', async () => {
    const { adapter, calls } = adapterWith(() =>
      jsonResponse({
        id: 425_432_328,
        external_id: REQUEST_ID,
        state: 'done',
        fiscal_data: { n: 1, s: 550, fp: 'fp-1', fn: 'fn-1', t: '20261119T091150' },
      }),
    );
    const outcome = await adapter.readTask('425432328');
    expect(calls[0]?.init.method).toBe('GET');
    expect(outcome.outcome).toBe('succeeded');
    if (outcome.outcome === 'succeeded') {
      expect(outcome.taskId).toBe('425432328');
      expect(outcome.fiscalDocNo).toBe('1');
    }
  });

  it('чужой external_id в ответе — error INVALID_RESPONSE', async () => {
    const { adapter } = adapterWith(() =>
      jsonResponse(taskResponse({ external_id: 'чужой-чек-0001' })),
    );
    const result = await adapter.sale(saleInput());
    expectNotFiscalized(result);
    expectStatus(result, 'error');
    if (result.status === 'error') expect(result.errorCode).toBe('INVALID_RESPONSE');
  });
});

describe('КОМТЕТ: канал и неизвестный исход', () => {
  it('таймаут — error UNKNOWN_OUTCOME без фискализации', async () => {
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
    const adapter = createComitetFiscalAdapter({ config: CONFIG, transport, timeoutMs: 5, now: NOW });
    const result = await adapter.sale(saleInput());
    expectNotFiscalized(result);
    expectStatus(result, 'error');
    if (result.status === 'error') {
      expect(result.errorCode).toBe('UNKNOWN_OUTCOME');
      expect(result.retryable).toBe(false);
    }
  });

  it('сетевая ошибка — UNKNOWN_OUTCOME, не success', async () => {
    const { adapter } = adapterWith(() => {
      throw new Error('network down');
    });
    const result = await adapter.sale(saleInput());
    expectNotFiscalized(result);
    expectStatus(result, 'error');
    if (result.status === 'error') expect(result.errorCode).toBe('UNKNOWN_OUTCOME');
  });

  it('HTTP 500 — UPSTREAM_ERROR (retryable), не success', async () => {
    const { adapter } = adapterWith(() => ({ status: 500, body: 'boom' }));
    const result = await adapter.sale(saleInput());
    expectNotFiscalized(result);
    expectStatus(result, 'error');
    if (result.status === 'error') {
      expect(result.errorCode).toBe('UPSTREAM_ERROR');
      expect(result.retryable).toBe(true);
    }
  });

  it('HTTP 401 — AUTH, не success', async () => {
    const { adapter } = adapterWith(() => ({ status: 401, body: 'denied' }));
    const result = await adapter.sale(saleInput());
    expectStatus(result, 'error');
    if (result.status === 'error') expect(result.errorCode).toBe('AUTH');
  });

  it('нечитаемый ответ — INVALID_RESPONSE, не success', async () => {
    const { adapter } = adapterWith(() => textResponse('not-json', 200));
    const result = await adapter.sale(saleInput());
    expectNotFiscalized(result);
    expectStatus(result, 'error');
    if (result.status === 'error') expect(result.errorCode).toBe('INVALID_RESPONSE');
  });
});

describe('КОМТЕТ: секреты', () => {
  it('секрет HMAC не попадает в результаты и не логируется', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    const { adapter } = adapterWith(() => jsonResponse(taskResponse()));
    const ready = await adapter.sale(saleInput());
    const blocked = createComitetFiscalAdapter({ now: NOW }).sale(saleInput());
    const results = JSON.stringify([ready, await blocked]);
    expect(results).not.toContain(SECRET_KEY);
    expect(results).not.toContain(SHOP_ID);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});
