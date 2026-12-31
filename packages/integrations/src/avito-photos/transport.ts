import {
  PHOTO_MAX_BYTES,
  PHOTO_USER_AGENT,
  PhotoHttpError,
  type PhotoFetchRequest,
  type PhotoFetchResponse,
  type PhotoHttpTransport,
} from './types';

interface FetchResponseLike {
  readonly status: number;
  readonly url: string;
  readonly headers: { get(name: string): string | null };
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface PhotoFetchImpl {
  (url: string, init: { readonly headers: Readonly<Record<string, string>>; readonly signal: AbortSignal }): Promise<FetchResponseLike>;
}

/** Реальный HTTP-транспорт (fetch) с AbortController-таймаутом и пределом байтов. */
export function createFetchPhotoHttpTransport(
  fetchImpl: PhotoFetchImpl = globalThis.fetch as unknown as PhotoFetchImpl,
): PhotoHttpTransport {
  return {
    async fetch(request: PhotoFetchRequest): Promise<PhotoFetchResponse> {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.max(1, request.timeoutMs));
      try {
        const response = await fetchImpl(request.url, {
          headers: {
            'user-agent': PHOTO_USER_AGENT,
            accept: 'text/html,application/xhtml+xml,image/*;q=0.9,*/*;q=0.8',
            ...request.headers,
          },
          signal: controller.signal,
        });
        const length = Number(response.headers.get('content-length') ?? '');
        const limit = Math.min(request.maxBytes, PHOTO_MAX_BYTES);
        if (Number.isFinite(length) && length > limit) {
          throw new PhotoHttpError('too_large', `Ответ больше лимита ${limit} байт`);
        }
        const bytes = Buffer.from(await response.arrayBuffer());
        if (bytes.length > limit) {
          throw new PhotoHttpError('too_large', `Ответ больше лимита ${limit} байт`);
        }
        const contentType = response.headers.get('content-type');
        return {
          status: response.status,
          url: response.url || request.url,
          headers: contentType === null ? {} : { 'content-type': contentType },
          body: bytes,
        };
      } catch (error) {
        if (error instanceof PhotoHttpError) throw error;
        if (controller.signal.aborted) throw new PhotoHttpError('timeout', 'Таймаут запроса фото');
        throw new PhotoHttpError('network', error instanceof Error ? error.message.slice(0, 200) : 'Сетевая ошибка');
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
