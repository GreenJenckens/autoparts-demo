import { describe, expect, it, vi } from 'vitest';

import { AUTO_DEV_VIN_URL, decodeAutoDevVin } from './auto-dev.js';

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    vin: '000DEMAB6T0000002',
    vinValid: true,
    wmi: '000',
    origin: 'United Kingdom',
    checksum: true,
    yearEncoded: false,
    year: 2007,
    ambiguous: false,
    yearAmbiguous: false,
    make: 'Toyota',
    model: 'Auris',
    body: '5 Doors Hatchback',
    engine: '1.6L L4 DOHC 16V FWD',
    drive: 'Front Wheel Drive',
    transmission: '5-Speed Manual',
    fuel: 'Gasoline',
    doors: 4,
    ...overrides,
  };
}

describe('Auto.dev VIN decode', () => {
  it('передаёт Bearer-ключ и разбирает ответ', async () => {
    const fetchMock = vi.fn(async () => response(payload()));
    const result = await decodeAutoDevVin('000DEMAB6T0000002', 'test-key', fetchMock as unknown as typeof fetch);
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(fetchMock).toHaveBeenCalledWith(
      `${AUTO_DEV_VIN_URL}/000DEMAB6T0000002`,
      expect.objectContaining({
        headers: expect.objectContaining({ authorization: 'Bearer test-key' }),
      }),
    );
    expect(result.data).toMatchObject({
      make: 'Toyota',
      model: 'Auris',
      year: 2007,
      body: '5 Doors Hatchback',
      engine: '1.6L L4 DOHC 16V FWD',
      drive: 'Front Wheel Drive',
      origin: 'United Kingdom',
      yearEncoded: false,
    });
  });

  it('честно различает 401/402/429', async () => {
    for (const [status, reason] of [[401, 'unauthorized'], [402, 'payment_required'], [429, 'rate_limited']] as const) {
      const result = await decodeAutoDevVin(
        '000DEMAB6T0000002',
        'test-key',
        vi.fn(async () => response({}, status)) as unknown as typeof fetch,
      );
      expect(result).toMatchObject({ status: 'error', reason });
    }
  });

  it('не принимает ответ без модели', async () => {
    const result = await decodeAutoDevVin(
      '000DEMAB6T0000002',
      'test-key',
      vi.fn(async () => response(payload({ model: '' }))) as unknown as typeof fetch,
    );
    expect(result).toMatchObject({ status: 'error', reason: 'invalid_response' });
  });

  it('без ключа не делает запрос', async () => {
    const fetchMock = vi.fn();
    const result = await decodeAutoDevVin('000DEMAB6T0000002', '  ', fetchMock as unknown as typeof fetch);
    expect(result).toMatchObject({ status: 'error', reason: 'unauthorized' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
