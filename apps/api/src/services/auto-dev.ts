/**
 * Auto.dev Global VIN Decode — платный/бесплатный внешний декодер с
 * европейским покрытием. Ключ не логируется и не возвращается наружу.
 */
export const AUTO_DEV_VIN_URL = 'https://api.auto.dev/vin';

export interface AutoDevVin {
  readonly vin: string;
  readonly vinValid: boolean;
  readonly make: string;
  readonly model: string;
  readonly year: number | null;
  readonly trim: string | null;
  readonly style: string | null;
  readonly body: string | null;
  readonly engine: string | null;
  readonly drive: string | null;
  readonly transmission: string | null;
  readonly fuel: string | null;
  readonly doors: number | null;
  readonly origin: string | null;
  readonly wmi: string | null;
  readonly checksum: boolean | null;
  readonly yearEncoded: boolean | null;
  readonly ambiguous: boolean;
  readonly yearAmbiguous: boolean;
}

export type AutoDevErrorReason =
  | 'unauthorized'
  | 'payment_required'
  | 'rate_limited'
  | 'http_error'
  | 'invalid_response'
  | 'network';

export type AutoDevResult =
  | { readonly status: 'ok'; readonly data: AutoDevVin }
  | { readonly status: 'error'; readonly reason: AutoDevErrorReason; readonly message: string };

function text(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function int(value: unknown): number | null {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
  if (typeof value !== 'string') return null;
  const parsed = Number.parseInt(value.trim(), 10);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function boolOrNull(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

export async function decodeAutoDevVin(
  vin: string,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<AutoDevResult> {
  const key = apiKey.trim();
  if (key.length === 0) {
    return { status: 'error', reason: 'unauthorized', message: 'Ключ Auto.dev не задан' };
  }

  let response: Response;
  try {
    response = await fetchImpl(`${AUTO_DEV_VIN_URL}/${encodeURIComponent(vin)}`, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${key}`,
        accept: 'application/json',
      },
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return { status: 'error', reason: 'network', message: 'Auto.dev временно недоступен' };
  }

  if (response.status === 401 || response.status === 403) {
    return { status: 'error', reason: 'unauthorized', message: 'Auto.dev отклонил ключ' };
  }
  if (response.status === 402) {
    return { status: 'error', reason: 'payment_required', message: 'Auto.dev требует оплату' };
  }
  if (response.status === 429) {
    return { status: 'error', reason: 'rate_limited', message: 'Лимит Auto.dev исчерпан' };
  }
  if (!response.ok) {
    return {
      status: 'error',
      reason: 'http_error',
      message: `Auto.dev вернул HTTP ${response.status}`,
    };
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return { status: 'error', reason: 'invalid_response', message: 'Auto.dev вернул не JSON' };
  }
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return { status: 'error', reason: 'invalid_response', message: 'Auto.dev вернул некорректный ответ' };
  }
  const row = payload as Record<string, unknown>;
  const vehicle = typeof row['vehicle'] === 'object' && row['vehicle'] !== null
    ? (row['vehicle'] as Record<string, unknown>)
    : null;
  const make = text(row['make']) ?? (vehicle === null ? null : text(vehicle['make']));
  const model = text(row['model']) ?? (vehicle === null ? null : text(vehicle['model']));
  const year = int(row['year']) ?? (vehicle === null ? null : int(vehicle['year']));
  if (make === null || model === null) {
    return {
      status: 'error',
      reason: 'invalid_response',
      message: 'Auto.dev не определил марку и модель',
    };
  }

  return {
    status: 'ok',
    data: {
      vin,
      vinValid: row['vinValid'] === true,
      make,
      model,
      year: year !== null && year >= 1900 && year <= 2100 ? year : null,
      trim: text(row['trim']),
      style: text(row['style']),
      body: text(row['body']),
      engine: text(row['engine']),
      drive: text(row['drive']),
      transmission: text(row['transmission']),
      fuel: text(row['fuel']),
      doors: int(row['doors']),
      origin: text(row['origin']),
      wmi: text(row['wmi']),
      checksum: boolOrNull(row['checksum']),
      yearEncoded: boolOrNull(row['yearEncoded']),
      ambiguous: row['ambiguous'] === true,
      yearAmbiguous: row['yearAmbiguous'] === true,
    },
  };
}
