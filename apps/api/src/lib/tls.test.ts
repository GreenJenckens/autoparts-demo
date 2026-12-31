import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ConfigError } from '@autopartsdemo/config';
import { describe, expect, it } from 'vitest';

import { resolveTlsConfig } from './tls.js';

describe('TLS listener config (10C3)', () => {
  it('без env — http; пара env — https', () => {
    expect(resolveTlsConfig({})).toEqual({ scheme: 'http', https: null });

    const dir = mkdtempSync(join(tmpdir(), 'pulse-tls-'));
    const certPath = join(dir, 'cert.pem');
    const keyPath = join(dir, 'key.pem');
    writeFileSync(certPath, 'CERT');
    writeFileSync(keyPath, 'KEY');
    const resolved = resolveTlsConfig({ TLS_CERT_PATH: certPath, TLS_KEY_PATH: keyPath });

    expect(resolved.scheme).toBe('https');
    expect(resolved.https?.cert.toString()).toBe('CERT');
    expect(resolved.https?.key.toString()).toBe('KEY');
  });

  it('частичная пара env — ConfigError; отсутствующий файл — ConfigError', () => {
    expect(() => resolveTlsConfig({ TLS_CERT_PATH: '/tmp/x.pem' })).toThrow(ConfigError);
    expect(() => resolveTlsConfig({ TLS_KEY_PATH: '/tmp/x.key' })).toThrow(ConfigError);
    expect(() =>
      resolveTlsConfig({ TLS_CERT_PATH: '/nope/cert.pem', TLS_KEY_PATH: '/nope/key.pem' }),
    ).toThrow(ConfigError);
  });
});
