import { describe, expect, it } from 'vitest';

import {
  createSupplierPhotoProviders,
  detectPhotoMime,
  extractImageUrls,
  searchAvitoPhotos,
  validatePhotoBytes,
  type PhotoFetchRequest,
  type PhotoFetchResponse,
  type PhotoHttpTransport,
} from './index';

function pad(bytes: Buffer, size = 12_000): Buffer {
  if (bytes.length >= size) return bytes;
  return Buffer.concat([bytes, Buffer.alloc(size - bytes.length, 0)]);
}

function png(width = 500, height = 500): Buffer {
  const header = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0);
  header.writeUInt32BE(13, 8);
  header.write('IHDR', 12, 'ascii');
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return pad(header);
}

function jpeg(width = 500, height = 500): Buffer {
  const header = Buffer.alloc(20);
  header.writeUInt16BE(0xffd8, 0);
  header.writeUInt16BE(0xffc0, 2);
  header.writeUInt16BE(0x0011, 4);
  header.writeUInt8(8, 6);
  header.writeUInt16BE(height, 7);
  header.writeUInt16BE(width, 9);
  return pad(header);
}

function webp(width = 500, height = 500): Buffer {
  const header = Buffer.alloc(30);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(22, 4);
  header.write('WEBP', 8, 'ascii');
  header.write('VP8X', 12, 'ascii');
  header.writeUInt32LE(10, 16);
  header.writeUIntLE(width - 1, 24, 3);
  header.writeUIntLE(height - 1, 27, 3);
  return pad(header);
}

class FakePhotoTransport implements PhotoHttpTransport {
  readonly calls: PhotoFetchRequest[] = [];
  constructor(private readonly routes: ReadonlyArray<{ match: string; response: PhotoFetchResponse }>) {}

  async fetch(request: PhotoFetchRequest): Promise<PhotoFetchResponse> {
    this.calls.push(request);
    const route = this.routes.find((candidate) => request.url.includes(candidate.match));
    if (route === undefined) throw new Error(`unexpected url: ${request.url}`);
    return route.response;
  }
}

function response(url: string, body: Buffer | string, headers: Record<string, string> = {}, status = 200): PhotoFetchResponse {
  const buffer = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
  return {
    status,
    url,
    headers: { 'content-type': headers['content-type'] ?? 'text/html; charset=utf-8', ...headers },
    body: buffer,
  };
}

const ENV = {
  AVITO_PHOTO_SUPPLIER_ROSSKO_SEARCH_URL: 'https://www.rossko.ru/search?text={article}',
} as const;

describe('валидация фото', () => {
  it('принимает JPEG/PNG/WebP по magic bytes и размерам', () => {
    for (const [bytes, mime] of [
      [png(), 'image/png'],
      [jpeg(), 'image/jpeg'],
      [webp(), 'image/webp'],
    ] as const) {
      expect(detectPhotoMime(bytes)).toBe(mime);
      expect(validatePhotoBytes({ bytes, contentType: mime, sourceUrl: 'https://example.test/a' })).toMatchObject({
        ok: true,
        mime,
      });
    }
  });

  it('отклоняет HTML под видом картинки, слишком маленькие/большие файлы и размеры <200', () => {
    const html = Buffer.from('<html>not an image</html>');
    expect(validatePhotoBytes({ bytes: html, contentType: 'image/jpeg', sourceUrl: 'https://example.test/a' })).toMatchObject({ ok: false });

    const tiny = Buffer.alloc(1000, 1);
    expect(validatePhotoBytes({ bytes: tiny, contentType: 'image/png', sourceUrl: 'https://example.test/a' })).toMatchObject({ ok: false });

    const smallPng = png(120, 120);
    expect(validatePhotoBytes({ bytes: smallPng, contentType: 'image/png', sourceUrl: 'https://example.test/a' })).toMatchObject({ ok: false });

    const tooWide = png(2000, 400);
    expect(validatePhotoBytes({ bytes: tooWide, contentType: 'image/png', sourceUrl: 'https://example.test/a' })).toMatchObject({ ok: false });

    const huge = Buffer.concat([png(), Buffer.alloc(10 * 1024 * 1024, 0)]);
    expect(validatePhotoBytes({ bytes: huge, contentType: 'image/png', sourceUrl: 'https://example.test/a' })).toMatchObject({ ok: false });

    expect(validatePhotoBytes({ bytes: png(), contentType: 'text/html', sourceUrl: 'https://example.test/a' })).toMatchObject({ ok: false });
  });

  it('роняет http source_url', () => {
    expect(validatePhotoBytes({ bytes: png(), contentType: 'image/png', sourceUrl: 'http://example.test/a' })).toMatchObject({ ok: false });
  });
});

describe('разбор HTML-страниц', () => {
  it('извлекает og:image, img src/data-src и разрешает относительные URL', () => {
    const html = `<html><head>
      <meta property="og:image" content="https://cdn.example.test/big.jpg">
      <meta name="twitter:image" content="/relative/twitter.png">
      </head><body>
      <img src="//cdn.example.test/proto.png">
      <img data-src="https://cdn.example.test/lazy.webp">
      <img src="/relative/plain.jpg">
      </body></html>`;
    const urls = extractImageUrls(html, 'https://www.rossko.ru/catalog/part');

    expect(urls).toContain('https://cdn.example.test/big.jpg');
    expect(urls).toContain('https://cdn.example.test/proto.png');
    expect(urls).toContain('https://cdn.example.test/lazy.webp');
    expect(urls).toContain('https://www.rossko.ru/relative/plain.jpg');
    expect(urls.filter((url) => url.includes('big.jpg'))).toHaveLength(1);
  });
});

describe('порядок источников и капча', () => {
  it('сайт поставщика проверяется раньше Google/Yandex', async () => {
    const transport = new FakePhotoTransport([
      {
        match: 'rossko.ru/search',
        response: response('https://www.rossko.ru/search', '<meta property="og:image" content="https://cdn.rossko.test/part.jpg">'),
      },
      { match: 'cdn.rossko.test/part.jpg', response: response('https://cdn.rossko.test/part.jpg', png(), { 'content-type': 'image/png' }) },
    ]);
    const providers = createSupplierPhotoProviders(ENV);

    const result = await searchAvitoPhotos({ brand: 'MANN', article: 'OC47', transport, providers });

    expect(result.status).toBe('found');
    if (result.status === 'found') {
      expect(result.candidate.source).toBe('supplier:rossko');
      expect(result.candidate.sourceUrl).toBe('https://cdn.rossko.test/part.jpg');
      expect(result.candidate.body.length).toBeGreaterThan(10_000);
    }
    expect(transport.calls.map((call) => call.url)).toEqual([
      'https://www.rossko.ru/search?text=OC47',
      'https://cdn.rossko.test/part.jpg',
    ]);
  });

  it('Yandex первым находит фото; Google не вызывается', async () => {
    const googleHtml = '<html>unusual traffic — our systems have detected unusual traffic from your computer network. <div class="g-recaptcha"></div></html>';
    const yandexHtml = '<script>{"origUrl":"https:\\/\\/avatars.mds.yandex.net\\/img.jpg"}</script>';
    const transport = new FakePhotoTransport([
      { match: 'google.com/search', response: response('https://www.google.com/search?tbm=isch', googleHtml) },
      { match: 'yandex.ru/images/search', response: response('https://yandex.ru/images/search', yandexHtml) },
      { match: 'avatars.mds.yandex.net/img.jpg', response: response('https://avatars.mds.yandex.net/img.jpg', jpeg(), { 'content-type': 'image/jpeg' }) },
    ]);

    const result = await searchAvitoPhotos({ brand: 'MANN', article: 'OC47', transport, providers: [] });

    expect(result.status).toBe('found');
    if (result.status === 'found') {
      expect(result.candidate.source).toBe('yandex');
      expect(result.attempts.some((attempt) => attempt.source === 'google')).toBe(false);
    }
  });

  it('ничего не найдено → not_found с попытками, без исключения', async () => {
    const transport = new FakePhotoTransport([
      { match: 'google.com/search', response: response('https://www.google.com/search?tbm=isch', '<html>no images</html>') },
      { match: 'yandex.ru/images/search', response: response('https://yandex.ru/images/search', '<html>no images</html>') },
    ]);

    const result = await searchAvitoPhotos({ brand: 'MANN', article: 'OC47', transport, providers: [] });

    expect(result.status).toBe('not_found');
    expect(result.attempts.length).toBeGreaterThan(0);
  });

  it('ненастроенные сайты не вызываются: только ROSSKO по умолчанию, без Google/Yandex — not_found без сети', async () => {
    const transport = new FakePhotoTransport([]);
    const configured = createSupplierPhotoProviders({});
    expect(configured.map((provider) => provider.id)).toEqual(['rossko']);
    expect(createSupplierPhotoProviders({}).filter((provider) => provider.id !== 'rossko')).toEqual([]);

    const result = await searchAvitoPhotos({ brand: 'MANN', article: 'OC47', transport, providers: [], useSearchEngines: false });
    expect(result.status).toBe('not_found');
    expect(transport.calls).toEqual([]);
  });
});
