import { describe, expect, it } from 'vitest';

import {
  buildRequestLoggerOptions,
  redactPublicFeedUrl,
  requestLogSerializer,
} from './log-redaction.js';

const TOKEN = 'f'.repeat(64);
const PROFILE_ID = '00000000-0000-4000-8000-000000000000';

describe('D1: редакция Avito feed-токена в request-логах', () => {
  it('redactPublicFeedUrl заменяет только сегмент токена', () => {
    const path = `/api/public/avito/feeds/${PROFILE_ID}/${TOKEN}/feed.xml`;

    const redacted = redactPublicFeedUrl(path);
    expect(redacted).toBe(`/api/public/avito/feeds/${PROFILE_ID}/<redacted>/feed.xml`);
    expect(redacted).not.toContain(TOKEN);

    expect(redactPublicFeedUrl(`${path}?x=1`)).toBe(
      `/api/public/avito/feeds/${PROFILE_ID}/<redacted>/feed.xml?x=1`,
    );
    expect(redactPublicFeedUrl(`https://crm.example.test${path}`)).toBe(
      `https://crm.example.test/api/public/avito/feeds/${PROFILE_ID}/<redacted>/feed.xml`,
    );

    // Токен нестандартной длины/невалидный тоже не утекает.
    expect(
      redactPublicFeedUrl(`/api/public/avito/feeds/${PROFILE_ID}/short/feed.xml`),
    ).toBe(`/api/public/avito/feeds/${PROFILE_ID}/<redacted>/feed.xml`);

    // 64 hex вне публичного feed-префикса не меняется.
    expect(redactPublicFeedUrl(`/api/v1/audit/${TOKEN}`)).toBe(`/api/v1/audit/${TOKEN}`);
    expect(redactPublicFeedUrl(`/api/public/avito/feeds/${PROFILE_ID}/feed.xml`)).toBe(
      `/api/public/avito/feeds/${PROFILE_ID}/feed.xml`,
    );
  });

  it('serializer пишет только method/url/host/remoteAddress, без headers/query', () => {
    const request = {
      method: 'GET',
      url: `/api/public/avito/feeds/${PROFILE_ID}/${TOKEN}/feed.xml?token=${TOKEN}`,
      headers: { host: 'crm.example.test', authorization: `Bearer ${TOKEN}` },
      socket: { remoteAddress: '127.0.0.1', remotePort: 1234 },
    };

    const serialized = requestLogSerializer(request);
    expect(serialized).toEqual({
      method: 'GET',
      url: `/api/public/avito/feeds/${PROFILE_ID}/<redacted>/feed.xml`,
      host: 'crm.example.test',
      remoteAddress: '127.0.0.1',
    });
    expect(JSON.stringify(serialized)).not.toContain(TOKEN);
    expect(serialized).not.toHaveProperty('headers');
    expect(JSON.stringify(serialized)).not.toContain('authorization');

    const otherPath = `/api/v1/audit/${TOKEN}`;
    expect(requestLogSerializer({ method: 'GET', url: otherPath }).url).toBe(otherPath);
  });

  it('logger options используют редактор и сохраняют redact cookie/authorization', () => {
    const options = buildRequestLoggerOptions('info');
    const serializers = options['serializers'] as { req: typeof requestLogSerializer };

    expect(serializers.req).toBe(requestLogSerializer);
    expect(options['level']).toBe('info');
    expect(JSON.stringify(options)).toContain('req.headers.authorization');
  });
});
