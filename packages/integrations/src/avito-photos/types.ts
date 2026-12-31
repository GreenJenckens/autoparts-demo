export const PHOTO_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type PhotoMime = (typeof PHOTO_MIME_TYPES)[number];
export type PhotoTrust = 'manufacturer' | 'supplier' | 'external';

/** Источник фото: библиотека, сайт поставщика, Google/Yandex Images. FAPI здесь запрещён. */
export type PhotoSource = 'library' | `supplier:${string}` | 'google' | 'yandex';

export const PHOTO_USER_AGENT = "AutoPartsDemo/0.1 (fictional example)";
export const PHOTO_MIN_BYTES = 10 * 1024;
export const PHOTO_MAX_BYTES = 10 * 1024 * 1024;
export const PHOTO_MIN_DIMENSION = 400;
export const PHOTO_MAX_DIMENSION = 6000;
export const PHOTO_TIMEOUT_MS = 15_000;

export interface PhotoFetchRequest {
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly timeoutMs: number;
  readonly maxBytes: number;
}

export interface PhotoFetchResponse {
  readonly status: number;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Buffer;
}

export type PhotoTransportFailure = 'timeout' | 'too_large' | 'network';

export class PhotoHttpError extends Error {
  constructor(
    readonly code: PhotoTransportFailure,
    message: string,
  ) {
    super(message);
    this.name = 'PhotoHttpError';
  }
}

export interface PhotoHttpTransport {
  fetch(request: PhotoFetchRequest): Promise<PhotoFetchResponse>;
}

export interface PhotoCandidate {
  readonly body: Buffer;
  readonly mime: PhotoMime;
  readonly size: number;
  readonly width: number | null;
  readonly height: number | null;
  readonly sourceUrl: string;
  readonly source: PhotoSource;
  readonly sourceDomain?: string;
  readonly trust?: PhotoTrust;
}

export type PhotoAttemptReason =
  | 'http_error'
  | 'captcha'
  | 'no_candidates'
  | 'invalid_image'
  | 'denied'
  | 'network_error'
  | 'timeout';

export interface PhotoAttempt {
  readonly source: PhotoSource;
  readonly reason: PhotoAttemptReason;
  readonly httpStatus?: number;
}

export interface PhotoSearchFound {
  readonly status: 'found';
  readonly candidate: PhotoCandidate;
  readonly attempts: readonly PhotoAttempt[];
}

export interface PhotoSearchNotFound {
  readonly status: 'not_found';
  readonly attempts: readonly PhotoAttempt[];
  readonly captcha: boolean;
}

export type PhotoSearchResult = PhotoSearchFound | PhotoSearchNotFound;

export interface PhotoSupplierProvider {
  readonly id: string;
  readonly source: `supplier:${string}`;
  searchUrl(brand: string, article: string): string;
}
