export interface PhotoTransportRequest {
  readonly url: string;
  readonly method: 'GET' | 'POST';
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly timeoutMs: number;
  readonly maxBytes: number;
}

export interface PhotoTransportResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Buffer;
}

export type PhotoTransportFailure = 'timeout' | 'unavailable' | 'too_large';

export class PhotoTransportError extends Error {
  constructor(
    readonly code: PhotoTransportFailure,
    message: string,
  ) {
    super(message);
    this.name = 'PhotoTransportError';
  }
}

/** Транспорт фото-сервера: инжектируемый (fake в тестах; real fetch — только HTTPS). */
export interface PhotoLibraryTransport {
  readonly available: boolean;
  readonly unavailableReason?: string;
  request(request: PhotoTransportRequest): Promise<PhotoTransportResponse>;
}

function headersToRecord(headers: Headers): Record<string, string> {
  const record: Record<string, string> = {};
  headers.forEach((value, key) => {
    record[key.toLowerCase()] = value;
  });

  return record;
}

/**
 * Реальный транспорт: fetch, redirect manual (не следуем), timeout, лимит bytes.
 * HTTPS обязателен по умолчанию; http разрешён только при явном серверном
 * opt-in PHOTO_LIBRARY_ALLOW_PRIVATE_ORIGIN=1 (origin уже проверен клиентом).
 */
export function createFetchPhotoTransport(options?: { readonly allowInsecure?: boolean }): PhotoLibraryTransport {
  const allowInsecure =
    options?.allowInsecure ??
    (process.env['PHOTO_LIBRARY_ALLOW_PRIVATE_ORIGIN']?.trim().toLowerCase() === '1' ||
      process.env['PHOTO_LIBRARY_ALLOW_PRIVATE_ORIGIN']?.trim().toLowerCase() === 'true');

  return {
    available: true,
    async request(input) {
      let url: URL;
      try {
        url = new URL(input.url);
        if (url.protocol !== 'https:' && !allowInsecure) throw new Error('https required');
      } catch {
        throw new PhotoTransportError('unavailable', 'Фото-сервер должен быть HTTPS');
      }

      let response: Response;
      try {
        response = await fetch(url, {
          method: input.method,
          headers: { ...input.headers, 'accept-encoding': 'identity' },
          body: input.body,
          redirect: 'manual',
          cache: 'no-store',
          signal: AbortSignal.timeout(input.timeoutMs),
        });
      } catch (error) {
        const name = error instanceof Error ? error.name : '';
        throw new PhotoTransportError(
          name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'unavailable',
          name === 'TimeoutError' || name === 'AbortError'
            ? 'Фото-сервер не ответил вовремя'
            : 'Не удалось связаться с фото-сервером',
        );
      }

      const contentLength = response.headers.get('content-length');
      if (
        contentLength !== null &&
        (!/^\d+$/u.test(contentLength) || Number(contentLength) > input.maxBytes)
      ) {
        throw new PhotoTransportError('too_large', 'Ответ фото-сервера больше допустимого размера');
      }

      let bytes: Buffer;
      try {
        bytes = Buffer.from(await response.arrayBuffer());
      } catch (error) {
        throw new PhotoTransportError(
          error instanceof Error && error.name === 'AbortError' ? 'timeout' : 'unavailable',
          'Передача ответа фото-сервера прервана',
        );
      }
      if (bytes.length > input.maxBytes) {
        throw new PhotoTransportError('too_large', 'Ответ фото-сервера больше допустимого размера');
      }

      return { status: response.status, headers: headersToRecord(response.headers), body: bytes };
    },
  };
}

export interface FakePhotoTransport extends PhotoLibraryTransport {
  readonly calls: PhotoTransportRequest[];
  setHandler(
    handler: (request: PhotoTransportRequest) => Promise<PhotoTransportResponse> | PhotoTransportResponse,
  ): void;
  reset(): void;
}

/** Fake-транспорт для тестов/live fake-инстанса: без сети, с записью вызовов. */
export function createFakePhotoTransport(
  handler?: (request: PhotoTransportRequest) => Promise<PhotoTransportResponse> | PhotoTransportResponse,
): FakePhotoTransport {
  let current = handler;
  const calls: PhotoTransportRequest[] = [];

  return {
    available: true,
    calls,
    async request(request) {
      calls.push(request);

      if (current === undefined) {
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: Buffer.from('{}'),
        };
      }

      return current(request);
    },
    setHandler(next) {
      current = next;
    },
    reset() {
      calls.length = 0;
      current = undefined;
    },
  };
}
