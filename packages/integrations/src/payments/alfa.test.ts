/**
 * Контрактные тесты терминала Альфа-Банка (срез 4a, task-25).
 * Fake transport, синтетические ответы, никаких реальных банковских вызовов.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FetchLike, HttpResponseLike } from '../http';
import { createHttpTransport } from '../http';
import { createFakeTransport, jsonResponse, textResponse } from '../test-support/fake';
import type { TerminalResult } from './terminal';
import { TERMINAL_PROVIDER_IDS } from './terminal';
import { ALFA_PROVIDER, ALFA_TERMINAL_TITLE, createAlfaTerminalAdapter } from './alfa';
import type { AlfaTerminalConfig } from './alfa';

const SECRET = 'alfa-agent-secret-token-value';
const NOW = () => new Date('2026-11-06T03:00:00.000Z');
const REQUEST_ID = 'req-alfa-0001';

const CONFIG = {
  agentToken: SECRET,
  terminalId: 'term-1',
  driverContractId: 'p8-posconnector-card-v1',
  endpoint: 'https://terminal-relay.test/alfa/commands',
} as const;

function adapterWith(
  handler: Parameters<typeof createFakeTransport>[0],
  config: AlfaTerminalConfig | undefined = CONFIG,
) {
  const { transport, calls } = createFakeTransport(handler);
  const adapter = createAlfaTerminalAdapter({
    config,
    transport,
    now: NOW,
  });
  return { adapter, calls };
}

function adapterNoConfig(handler: Parameters<typeof createFakeTransport>[0]) {
  const { transport, calls } = createFakeTransport(handler);
  const adapter = createAlfaTerminalAdapter({ transport, now: NOW });
  return { adapter, calls };
}

function baseCharge(overrides: Record<string, unknown> = {}) {
  return { requestId: REQUEST_ID, amountKopecks: 15_000, ...overrides };
}

function expectStatus(result: TerminalResult, status: TerminalResult['status']): void {
  expect(result.status).toBe(status);
}

function expectNoFakeSuccess(result: TerminalResult): void {
  expect(result.status).not.toBe('ready');
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('провайдеры терминала', () => {
  it('терминальный провайдер ровно один: alfa', () => {
    expect(TERMINAL_PROVIDER_IDS).toEqual(['alfa']);
    const { adapter } = adapterWith(() => jsonResponse({}));
    expect(adapter.provider).toBe(ALFA_PROVIDER);
    expect(ALFA_PROVIDER).toBe('alfa');
    expect(adapter.title).toBe(ALFA_TERMINAL_TITLE);
    expect(TERMINAL_PROVIDER_IDS).not.toContain('comitet');
  });
});

describe('Alfa: конфигурация', () => {
  it('без конфига — blocked_external с missing, сеть не вызывается', async () => {
    const { adapter, calls } = adapterNoConfig(() => jsonResponse({}));
    expect(adapter.status()).toBe('blocked_external');

    const charge = await adapter.charge(baseCharge());
    expectStatus(charge, 'blocked_external');
    if (charge.status === 'blocked_external') {
      expect(charge.missing).toEqual([
        'ALFA_AGENT_TOKEN',
        'ALFA_TERMINAL_ID',
        'ALFA_DRIVER_CONTRACT_ID',
        'ALFA_TERMINAL_ENDPOINT',
      ]);
      expect(charge.reason.length).toBeGreaterThan(0);
    }
    expect(charge).not.toHaveProperty('providerRef');

    const refund = await adapter.refund({
      requestId: REQUEST_ID,
      amountKopecks: 100,
      sourceCommandId: 'bank-op-1',
    });
    expectStatus(refund, 'blocked_external');
    const cancel = await adapter.cancel({ requestId: REQUEST_ID, sourceCommandId: 'bank-op-1' });
    expectStatus(cancel, 'blocked_external');
    expect(calls).toHaveLength(0);
  });

  it('частичный конфиг блокируется с точным перечнем missing', async () => {
    const { adapter } = adapterWith(() => jsonResponse({}), {
      agentToken: '',
      terminalId: 'term-1',
      driverContractId: '',
      endpoint: 'https://terminal-relay.test/alfa/commands',
    });
    expect(adapter.status()).toBe('blocked_external');
    const result = await adapter.charge(baseCharge());
    expectStatus(result, 'blocked_external');
    if (result.status === 'blocked_external') {
      expect(result.missing).toEqual(['ALFA_AGENT_TOKEN', 'ALFA_DRIVER_CONTRACT_ID']);
    }
  });

  it('конфиг без транспорта — status error и заметная ошибка, не success', async () => {
    const adapter = createAlfaTerminalAdapter({ config: CONFIG, now: NOW });
    expect(adapter.status()).toBe('error');
    const result = await adapter.charge(baseCharge());
    expectStatus(result, 'error');
    if (result.status === 'error') {
      expect(result.errorCode).toBe('TRANSPORT_NOT_CONFIGURED');
      expect(result.retryable).toBe(false);
    }
  });

  it('готовый конфиг с транспортом — status ready', () => {
    const { adapter } = adapterWith(() => jsonResponse({}));
    expect(adapter.status()).toBe('ready');
  });

  it('поддерживает позиционную сигнатуру плана P5: (config, transport?)', async () => {
    const { transport } = createFakeTransport(() =>
      jsonResponse({ outcome: 'approved', bankOperationId: 'op-positional', method: 'card' }),
    );
    const adapter = createAlfaTerminalAdapter(CONFIG, transport);
    expect(adapter.status()).toBe('ready');
    const result = await adapter.charge(baseCharge());
    expectStatus(result, 'ready');
  });
});

describe('Alfa: валидация входа', () => {
  it.each([
    ['нулевая сумма', { amountKopecks: 0 }],
    ['отрицательная сумма', { amountKopecks: -1 }],
    ['дробные копейки', { amountKopecks: 10.5 }],
    ['короткий requestId', { requestId: 'short' }],
  ])('%s — error INVALID_INPUT без сетевого вызова', async (_label, overrides) => {
    const { adapter, calls } = adapterWith(() => jsonResponse({}));
    const result = await adapter.charge(baseCharge(overrides));
    expectStatus(result, 'error');
    if (result.status === 'error') expect(result.errorCode).toBe('INVALID_INPUT');
    expect(calls).toHaveLength(0);
  });

  it('некорректный способ оплаты — error INVALID_INPUT', async () => {
    const { adapter, calls } = adapterWith(() => jsonResponse({}));
    const result = await adapter.charge({ ...baseCharge(), method: 'crypto' as 'card' });
    expectStatus(result, 'error');
    if (result.status === 'error') expect(result.errorCode).toBe('INVALID_INPUT');
    expect(calls).toHaveLength(0);
  });

  it('возврат без исходной операции — error INVALID_INPUT', async () => {
    const { adapter, calls } = adapterWith(() => jsonResponse({}));
    const result = await adapter.refund({
      requestId: REQUEST_ID,
      amountKopecks: 100,
      sourceCommandId: '   ',
    });
    expectStatus(result, 'error');
    if (result.status === 'error') expect(result.errorCode).toBe('INVALID_INPUT');
    expect(calls).toHaveLength(0);
  });

  it('отмена без исходной операции — error INVALID_INPUT', async () => {
    const { adapter, calls } = adapterWith(() => jsonResponse({}));
    const result = await adapter.cancel({ requestId: REQUEST_ID, sourceCommandId: '' });
    expectStatus(result, 'error');
    if (result.status === 'error') expect(result.errorCode).toBe('INVALID_INPUT');
    expect(calls).toHaveLength(0);
  });
});

describe('Alfa: подтверждённые исходы', () => {
  it('approved с bankOperationId — ready, сумма и способ подтверждены', async () => {
    const { adapter, calls } = adapterWith(() =>
      jsonResponse({
        outcome: 'approved',
        bankOperationId: 'bank-op-42',
        method: 'card',
        amountKopecks: '15000',
        rrn: 'RRN-1',
        authorizationCode: 'AUTH-1',
      }),
    );
    const result = await adapter.charge(baseCharge());
    expectStatus(result, 'ready');
    if (result.status === 'ready') {
      expect(result.providerRef).toBe('bank-op-42');
      expect(result.bankOperationId).toBe('bank-op-42');
      expect(result.method).toBe('card');
      expect(result.amountKopecks).toBe(15_000);
      expect(result.rrn).toBe('RRN-1');
      expect(result.authorizationCode).toBe('AUTH-1');
      expect(result.at).toBe('2026-11-06T03:00:00.000Z');
    }
    expect(calls).toHaveLength(1);
    const body = JSON.parse(calls[0]?.init.body ?? '{}') as Record<string, unknown>;
    expect(body).toMatchObject({
      protocolVersion: 1,
      requestId: REQUEST_ID,
      kind: 'charge',
      amountKopecks: '15000',
      currency: 'RUB',
      method: 'card',
      terminalId: 'term-1',
      driverContractId: 'p8-posconnector-card-v1',
    });
    expect(calls[0]?.init.headers.Authorization).toBe(`Bearer ${SECRET}`);
  });

  it('approved без bankOperationId — error INVALID_RESPONSE, не success', async () => {
    const { adapter } = adapterWith(() => jsonResponse({ outcome: 'approved', method: 'card' }));
    const result = await adapter.charge(baseCharge());
    expectNoFakeSuccess(result);
    expectStatus(result, 'error');
    if (result.status === 'error') expect(result.errorCode).toBe('INVALID_RESPONSE');
  });

  it('approved с другой суммой — error AMOUNT_MISMATCH, не success', async () => {
    const { adapter } = adapterWith(() =>
      jsonResponse({ outcome: 'approved', bankOperationId: 'op-1', method: 'card', amountKopecks: '9000' }),
    );
    const result = await adapter.charge(baseCharge());
    expectNoFakeSuccess(result);
    expectStatus(result, 'error');
    if (result.status === 'error') expect(result.errorCode).toBe('AMOUNT_MISMATCH');
  });

  it('approved с неподдерживаемым способом — error INVALID_RESPONSE', async () => {
    const { adapter } = adapterWith(() =>
      jsonResponse({ outcome: 'approved', bankOperationId: 'op-1', method: 'cash', amountKopecks: '15000' }),
    );
    const result = await adapter.charge(baseCharge());
    expectStatus(result, 'error');
    if (result.status === 'error') expect(result.errorCode).toBe('INVALID_RESPONSE');
  });

  it('declined — error с кодом ответа банка и без success', async () => {
    const { adapter } = adapterWith(() =>
      jsonResponse({ outcome: 'declined', responseCode: '05', message: 'Отказ банка' }),
    );
    const result = await adapter.charge(baseCharge());
    expectStatus(result, 'error');
    if (result.status === 'error') {
      expect(result.errorCode).toBe('05');
      expect(result.errorMessage).toBe('Отказ банка');
      expect(result.retryable).toBe(false);
    }
  });

  it('failed и unsupported и cancelled — error, не success', async () => {
    const cases: { outcome: string; code: string }[] = [
      { outcome: 'failed', code: 'E01' },
      { outcome: 'unsupported', code: 'UNSUPPORTED_OPERATION' },
      { outcome: 'cancelled', code: 'CANCELLED' },
    ];
    for (const item of cases) {
      const { adapter } = adapterWith(() =>
        jsonResponse({
          outcome: item.outcome,
          errorCode: 'E01',
          message: 'синтетика',
        }),
      );
      const result = await adapter.charge(baseCharge());
      expectNoFakeSuccess(result);
      expectStatus(result, 'error');
      if (result.status === 'error') expect(result.errorCode).toBe(item.code);
    }
  });
});

describe('Alfa: неопределённые исходы — unknown, не success', () => {
  it('таймаут — unknown с reconcileRequired', async () => {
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
    const adapter = createAlfaTerminalAdapter({ config: CONFIG, transport, timeoutMs: 5, now: NOW });
    const result = await adapter.charge(baseCharge());
    expectNoFakeSuccess(result);
    expectStatus(result, 'unknown');
    if (result.status === 'unknown') {
      expect(result.errorCode).toBe('NO_RESPONSE');
      expect(result.reconcileRequired).toBe(true);
    }
  });

  it('сетевая ошибка транспорта — unknown, не error и не success', async () => {
    const { adapter } = adapterWith(() => {
      throw new Error('socket hang up');
    });
    const result = await adapter.charge(baseCharge());
    expectNoFakeSuccess(result);
    expectStatus(result, 'unknown');
    if (result.status === 'unknown') expect(result.errorCode).toBe('NO_RESPONSE');
  });

  it('HTTP 500 после отправки — unknown, не success', async () => {
    const { adapter } = adapterWith(() => ({ status: 500, body: 'boom' }));
    const result = await adapter.charge(baseCharge());
    expectNoFakeSuccess(result);
    expectStatus(result, 'unknown');
    if (result.status === 'unknown') expect(result.errorCode).toBe('UPSTREAM_ERROR');
  });

  it('нечитаемый ответ после 200 — unknown, не success', async () => {
    const { adapter } = adapterWith(() => textResponse('not-json', 200));
    const result = await adapter.charge(baseCharge());
    expectNoFakeSuccess(result);
    expectStatus(result, 'unknown');
    if (result.status === 'unknown') expect(result.errorCode).toBe('INVALID_RESPONSE');
  });

  it('outcome=unknown от терминала — unknown с reconcileRequired', async () => {
    const { adapter } = adapterWith(() => jsonResponse({ outcome: 'unknown', message: 'нет ответа банка' }));
    const result = await adapter.charge(baseCharge());
    expectNoFakeSuccess(result);
    expectStatus(result, 'unknown');
    if (result.status === 'unknown') {
      expect(result.errorCode).toBe('UNKNOWN_OUTCOME');
      expect(result.reconcileRequired).toBe(true);
    }
  });
});

describe('Alfa: возврат и отмена', () => {
  it('возврат подтверждается с исходной операцией и суммой', async () => {
    const { adapter, calls } = adapterWith(() =>
      jsonResponse({ outcome: 'approved', bankOperationId: 'bank-refund-1', method: 'card', amountKopecks: '5000' }),
    );
    const result = await adapter.refund({
      requestId: 'req-alfa-refund',
      amountKopecks: 5_000,
      sourceCommandId: 'bank-op-42',
    });
    expectStatus(result, 'ready');
    if (result.status === 'ready') expect(result.providerRef).toBe('bank-refund-1');
    const body = JSON.parse(calls[0]?.init.body ?? '{}') as Record<string, unknown>;
    expect(body.kind).toBe('refund');
    expect(body.sourceCommandId).toBe('bank-op-42');
    expect(body.amountKopecks).toBe('5000');
  });

  it('отмена подтверждается и передаёт исходную операцию без суммы', async () => {
    const { adapter, calls } = adapterWith(() =>
      jsonResponse({ outcome: 'approved', bankOperationId: 'bank-cancel-1' }),
    );
    const result = await adapter.cancel({
      requestId: 'req-alfa-cancel',
      sourceCommandId: 'bank-op-42',
      reason: 'оператор',
    });
    expectStatus(result, 'ready');
    const body = JSON.parse(calls[0]?.init.body ?? '{}') as Record<string, unknown>;
    expect(body.kind).toBe('cancel');
    expect(body.method).toBeNull();
    expect(body.sourceCommandId).toBe('bank-op-42');
  });
});

describe('Alfa: секреты', () => {
  it('секрет агента не попадает в результаты и не логируется', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    const { adapter } = adapterWith(() => jsonResponse({ outcome: 'approved', bankOperationId: 'op-1', method: 'card' }));
    const result = await adapter.charge(baseCharge());
    expect(JSON.stringify(result)).not.toContain(SECRET);
    expect(JSON.stringify(adapter.status())).not.toContain(SECRET);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});
