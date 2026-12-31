import { describe, expect, it } from 'vitest';

import { allowInsecurePublicOrigin, normalizeAllowedOrigin } from './origin.js';

describe('AUTOPARTS_DEMO_ALLOW_INSECURE_PUBLIC_ORIGIN origin validation', () => {
  it('default: strict HTTPS public origin; http/private rejected', () => {
    expect(normalizeAllowedOrigin('https://crm.example.test')).toBe('https://crm.example.test');
    for (const bad of [
      'http://10.42.0.10',
      'http://127.0.0.1:8091',
      'http://10.42.0.20:8091',
      'https://127.0.0.1',
      'https://crm.example.test:8443',
      'https://crm.example.test/path',
      'https://demo-user:fixture-only@crm.example.test',
    ]) {
      expect(normalizeAllowedOrigin(bad), bad).toBeNull();
    }
  });

  it('flag: http/private/port accepted, public hostname/HTTPS still works, invalid rejected', () => {
    for (const allowed of [
      'http://127.0.0.1:8091',
      'http://10.42.0.21:8091',
      'http://10.42.0.22:8091',
      'http://192.168.222.23:8091',
      'http://localhost:8091',
      'https://crm.example.test',
      'https://crm.example.test:8443',
    ]) {
      expect(normalizeAllowedOrigin(allowed, true), allowed).not.toBeNull();
    }
    expect(normalizeAllowedOrigin('http://10.42.0.21:8091', true)).toBe('http://10.42.0.21:8091');
    expect(normalizeAllowedOrigin('http://10.42.0.11:8091', true)).toBe('http://10.42.0.11:8091');
    expect(normalizeAllowedOrigin('https://crm.example.test', true)).toBe('https://crm.example.test');

    for (const bad of [
      'http://evil.example.com',
      'http://8.8.8.8',
      'http://169.254.169.254',
      'http://0.0.0.0',
      'http://8.8.8.8',
      'http://169.254.169.254',
      'http://0.0.0.0',
      'http://10.42.0.21:8091/path',
      'http://10.42.0.21:8091?x=1',
      'http://demo-user:fixture-only@example.test:8091',
      'ftp://10.42.0.21:8091',
      'http://10.42.0.21:99999',
      'http://10.42.0.21:0',
      '',
    ]) {
      expect(normalizeAllowedOrigin(bad, true), bad).toBeNull();
    }
  });

  it('env flag: only exact 1/true', () => {
    expect(allowInsecurePublicOrigin({ AUTOPARTS_DEMO_ALLOW_INSECURE_PUBLIC_ORIGIN: '1' })).toBe(true);
    expect(allowInsecurePublicOrigin({ AUTOPARTS_DEMO_ALLOW_INSECURE_PUBLIC_ORIGIN: 'true' })).toBe(true);
    expect(allowInsecurePublicOrigin({ AUTOPARTS_DEMO_ALLOW_INSECURE_PUBLIC_ORIGIN: '0' })).toBe(false);
    expect(allowInsecurePublicOrigin({})).toBe(false);
  });
});
