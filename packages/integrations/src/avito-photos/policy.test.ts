import { describe, expect, it } from 'vitest';

import { classifyDomain, evaluatePhotoUrl, trustedSiteDomains } from './policy';
import { searchAvitoPhotos } from './search';
import type { PhotoFetchRequest, PhotoFetchResponse, PhotoHttpTransport } from './types';

function png(): Buffer {
  const header = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0);
  header.writeUInt32BE(13, 8);
  header.write('IHDR', 12, 'ascii');
  header.writeUInt32BE(500, 16);
  header.writeUInt32BE(500, 20);
  return Buffer.concat([header, Buffer.alloc(12_000 - header.length, 0)]);
}

class FakeTransport implements PhotoHttpTransport {
  readonly calls: PhotoFetchRequest[] = [];
  constructor(private readonly handler: (request: PhotoFetchRequest) => PhotoFetchResponse) {}
  async fetch(request: PhotoFetchRequest): Promise<PhotoFetchResponse> {
    this.calls.push(request);
    return this.handler(request);
  }
}

describe('политика доменов', () => {
  it('manufacturer / supplier / external / deny', () => {
    expect(classifyDomain('www.mann-filter.com', 'MANN-FILTER').trust).toBe('manufacturer');
    expect(classifyDomain('www.rossko.ru', 'MANN').trust).toBe('supplier');
    expect(classifyDomain('cdn.random.test', 'MANN').trust).toBe('external');
    expect(classifyDomain('www.avito.ru', 'MANN')).toMatchObject({ denied: true });
    expect(classifyDomain('drive2.ru', 'MANN')).toMatchObject({ denied: true });
    expect(evaluatePhotoUrl('https://cdn.random.test/p.jpg', 'https://www.rossko.ru/part/1', 'MANN')).toMatchObject({
      trust: 'supplier',
      allowed: true,
    });
    expect(evaluatePhotoUrl('https://avito.ru/photo.jpg', 'https://www.google.com/search', 'MANN')).toMatchObject({
      allowed: false,
    });
  });

  it('site:-домены включают производителя бренда и поставщиков', () => {
    const domains = trustedSiteDomains('BOSCH');
    expect(domains).toContain('bosch-automotive.com');
    expect(domains).toContain('rossko.ru');
    expect(trustedSiteDomains('MANN').length).toBeGreaterThan(5);
  });

  it('поиск отбрасывает deny-домен и предпочитает manufacturer', async () => {
    const transport = new FakeTransport((request) => {
      if (request.url.includes('/search')) {
        return {
          status: 200,
          url: request.url,
          headers: { 'content-type': 'text/html' },
          body: Buffer.from(
            '<meta property="og:image" content="https://www.avito.ru/photo.jpg">' +
              '<meta property="og:image" content="https://www.bosch-automotive.com/photo.jpg">',
          ),
        };
      }
      return { status: 200, url: request.url, headers: { 'content-type': 'image/png' }, body: png() };
    });

    const result = await searchAvitoPhotos({
      brand: 'BOSCH',
      article: 'OC47',
      transport,
      providers: [
        {
          id: 'rossko',
          source: 'supplier:rossko',
          searchUrl: (_brand, _article) => 'https://supplier.test/search',
        },
      ],
      useSearchEngines: false,
    });

    expect(result.status).toBe('found');
    if (result.status === 'found') {
      expect(result.candidate.sourceDomain).toBe('www.bosch-automotive.com');
      expect(result.candidate.trust).toBe('manufacturer');
    }
    expect(transport.calls.some((call) => call.url.includes('avito.ru'))).toBe(false);
  });
});
