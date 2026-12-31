/**
 * Синтетический транспорт для тестов: реальная сеть не используется.
 * Один и тот же helper подходит адаптерам поставщиков и клиенту FAPI.
 */

import type {
  FetchInitLike,
  FetchLike,
  HttpResponseLike,
  HttpTransport,
} from '../http';
import { createHttpTransport } from '../http';

export interface RecordedCall {
  readonly url: string;
  readonly init: FetchInitLike;
}

export interface FakeResponseInit {
  readonly status?: number;
  readonly body?: string;
  readonly headers?: Readonly<Record<string, string>>;
}

export type FakeHandler = (
  call: RecordedCall,
  index: number,
) => FakeResponseInit | Promise<FakeResponseInit>;

export function jsonResponse(value: unknown, status = 200): FakeResponseInit {
  return {
    status,
    body: JSON.stringify(value),
    headers: { 'content-type': 'application/json' },
  };
}

export function textResponse(body: string, status = 200): FakeResponseInit {
  return { status, body, headers: { 'content-type': 'text/xml' } };
}

export function createFakeFetch(handler: FakeHandler): {
  readonly fetchImpl: FetchLike;
  readonly calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    const call: RecordedCall = { url, init };
    calls.push(call);
    const response = await handler(call, calls.length - 1);
    const headers = response.headers ?? {};
    const responseLike: HttpResponseLike = {
      status: response.status ?? 200,
      headers: {
        get(name: string): string | null {
          const key = name.toLowerCase();
          for (const [headerName, value] of Object.entries(headers)) {
            if (headerName.toLowerCase() === key) return value;
          }
          return null;
        },
      },
      async text(): Promise<string> {
        return response.body ?? '';
      },
    };
    return responseLike;
  };
  return { fetchImpl, calls };
}

export interface FakeTransport {
  readonly transport: HttpTransport;
  readonly calls: RecordedCall[];
}

/** Транспорт без ожиданий и backoff — тесты не спят. */
export function createFakeTransport(handler: FakeHandler): FakeTransport {
  const { fetchImpl, calls } = createFakeFetch(handler);
  const transport = createHttpTransport({
    fetchImpl,
    retryDelayMs: 0,
    maxRetries: 0,
    sleep: async () => undefined,
  });
  return { transport, calls };
}
