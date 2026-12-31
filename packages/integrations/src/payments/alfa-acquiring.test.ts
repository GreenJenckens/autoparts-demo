import { describe, expect, it } from 'vitest';

import { createFakeTransport, jsonResponse } from '../test-support/fake';
import { AlfaAcquiringError, createAlfaAcquiringClient } from './alfa-acquiring';

const CONFIG = {
  baseUrl: 'https://alfa.rbsuat.com/payment/rest/',
  userName: 'r-autopartsdemo-api',
  password: 'test-password',
  currency: '810',
};

function client(handler: Parameters<typeof createFakeTransport>[0]) {
  const { transport, calls } = createFakeTransport(handler);
  return { api: createAlfaAcquiringClient(CONFIG, transport), calls };
}

function body(call: { init: { body?: string } }): URLSearchParams {
  return new URLSearchParams(call.init.body ?? '');
}

describe('Альфа-Банк: интернет-эквайринг (RBS)', () => {
  it('register.do: форма, валюта 810 и возврат orderId/formUrl', async () => {
    const { api, calls } = client(() =>
      jsonResponse({ orderId: 'bank-order-1', formUrl: 'https://pay.example/form/1' }),
    );

    const result = await api.register({
      orderNumber: 'SA-1001',
      amountKopecks: 55_000,
      returnUrl: 'https://autoparts-demo.invalid/payment/return',
      failUrl: 'https://autoparts-demo.invalid/payment/fail',
      description: 'Заказ SA-1001',
    });

    expect(result).toEqual({ providerOrderId: 'bank-order-1', formUrl: 'https://pay.example/form/1' });
    expect(calls[0]?.url).toBe('https://alfa.rbsuat.com/payment/rest/register.do');
    const form = body(calls[0] as never);
    expect(form.get('userName')).toBe('r-autopartsdemo-api');
    expect(form.get('orderNumber')).toBe('SA-1001');
    expect(form.get('amount')).toBe('55000');
    expect(form.get('currency')).toBe('810');
    expect(form.get('returnUrl')).toBe('https://autoparts-demo.invalid/payment/return');
  });

  it('ошибка шлюза поднимается с кодом и сообщением', async () => {
    const { api } = client(() => jsonResponse({ errorCode: 3, errorMessage: 'Неизвестная валюта' }));

    await expect(
      api.register({ orderNumber: 'SA-1', amountKopecks: 100, returnUrl: 'https://autoparts-demo.invalid/' }),
    ).rejects.toBeInstanceOf(AlfaAcquiringError);

    await expect(
      api.register({ orderNumber: 'SA-2', amountKopecks: 100, returnUrl: 'https://autoparts-demo.invalid/' }),
    ).rejects.toMatchObject({ code: '3', message: 'Неизвестная валюта' });
  });

  it('статус: 2 — paid, 6 — failed, 1 — pending, 4 — refunded', async () => {
    const statuses = [2, 6, 1, 4];
    let index = 0;
    const { api } = client(() => jsonResponse({ orderStatus: statuses[index++], amount: 55000 }));

    expect((await api.status('bank-1')).status).toBe('paid');
    expect((await api.status('bank-1')).status).toBe('failed');
    expect((await api.status('bank-1')).status).toBe('pending');
    expect((await api.status('bank-1')).status).toBe('refunded');
  });

  it('понимает старое поле OrderStatus в верхнем регистре', async () => {
    const { api } = client(() => jsonResponse({ OrderStatus: 2, amount: 100 }));
    expect((await api.status('bank-2')).status).toBe('paid');
  });

  it('refund.do отправляет orderId и сумму', async () => {
    const { api, calls } = client(() => jsonResponse({ errorCode: 0 }));
    await api.refund('bank-1', 10_000);
    const form = body(calls[0] as never);
    expect(calls[0]?.url).toBe('https://alfa.rbsuat.com/payment/rest/refund.do');
    expect(form.get('orderId')).toBe('bank-1');
    expect(form.get('amount')).toBe('10000');
  });
});
