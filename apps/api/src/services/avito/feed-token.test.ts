import { describe, expect, it } from 'vitest';

import {
  AUTOPARTS_DEMO_AVITO_FEED_KEY,
  AUTOPARTS_DEMO_PUBLIC_ORIGIN,
  readAvitoFeedConfig,
  readPublicOriginOnly,
} from './feed-token.js';

const KEY = Buffer.alloc(32, 91).toString('base64');

describe('AUTOPARTS_DEMO_ALLOW_INSECURE_PUBLIC_ORIGIN for Avito public URLs', () => {
  it('default: http private origin rejected, https public accepted', () => {
    expect(readPublicOriginOnly({ [AUTOPARTS_DEMO_PUBLIC_ORIGIN]: 'http://10.42.0.10' })).toBeNull();
    expect(readPublicOriginOnly({ [AUTOPARTS_DEMO_PUBLIC_ORIGIN]: 'http://10.42.0.20:8091' })).toBeNull();
    expect(readPublicOriginOnly({ [AUTOPARTS_DEMO_PUBLIC_ORIGIN]: 'https://photos.example.test' })).toBe(
      'https://photos.example.test',
    );
  });

  it('flag accepts http private/loopback/port; public hostname still works', () => {
    const env = {
      [AUTOPARTS_DEMO_PUBLIC_ORIGIN]: 'http://10.42.0.10',
      AUTOPARTS_DEMO_ALLOW_INSECURE_PUBLIC_ORIGIN: '1',
    };
    expect(readPublicOriginOnly(env)).toBe('http://10.42.0.10');
    expect(readPublicOriginOnly({ ...env, [AUTOPARTS_DEMO_PUBLIC_ORIGIN]: 'http://127.0.0.1:8091' })).toBe(
      'http://127.0.0.1:8091',
    );
    expect(readPublicOriginOnly({ ...env, [AUTOPARTS_DEMO_PUBLIC_ORIGIN]: 'https://photos.example.test' })).toBe(
      'https://photos.example.test',
    );
    expect(readPublicOriginOnly({ ...env, [AUTOPARTS_DEMO_PUBLIC_ORIGIN]: 'http://evil.example.com' })).toBeNull();
  });

  it('feed config stays strict by default and ready with flag for internal http', () => {
    const strict = readAvitoFeedConfig({
      [AUTOPARTS_DEMO_AVITO_FEED_KEY]: KEY,
      [AUTOPARTS_DEMO_PUBLIC_ORIGIN]: 'http://10.42.0.10',
    });
    expect(strict).toMatchObject({ ready: false, allowInsecureOrigin: false });

    const insecure = readAvitoFeedConfig({
      [AUTOPARTS_DEMO_AVITO_FEED_KEY]: KEY,
      [AUTOPARTS_DEMO_PUBLIC_ORIGIN]: 'http://10.42.0.10',
      AUTOPARTS_DEMO_ALLOW_INSECURE_PUBLIC_ORIGIN: '1',
    });
    expect(insecure).toMatchObject({
      ready: true,
      origin: 'http://10.42.0.10',
      allowInsecureOrigin: true,
    });
  });
});
