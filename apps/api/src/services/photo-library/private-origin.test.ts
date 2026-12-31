import { describe, expect, it } from 'vitest';

import { normalizePhotoOrigin, photoPrivateOriginAllowed } from './client.js';

describe('photo origin: strict 10I default', () => {
  it('принимает только публичный HTTPS-origin без порта/path/creds', () => {
    expect(normalizePhotoOrigin('https://photos.example.test')).toBe('https://photos.example.test');

    for (const bad of [
      'http://photos.example.test',
      'http://127.0.0.1:8091',
      'https://127.0.0.1',
      'https://10.42.0.20',
      'https://photos.example.test:8443',
      'https://photos.example.test/path',
      'https://photos.example.test?x=1',
      'https://demo-user:fixture-only@photos.example.test',
      'https://localhost',
      '',
    ]) {
      expect(normalizePhotoOrigin(bad)).toBeNull();
    }
  });

  it('env opt-in распознаётся только точным 1/true', () => {
    expect(photoPrivateOriginAllowed({ PHOTO_LIBRARY_ALLOW_PRIVATE_ORIGIN: '1' })).toBe(true);
    expect(photoPrivateOriginAllowed({ PHOTO_LIBRARY_ALLOW_PRIVATE_ORIGIN: 'true' })).toBe(true);
    expect(photoPrivateOriginAllowed({ PHOTO_LIBRARY_ALLOW_PRIVATE_ORIGIN: '0' })).toBe(false);
    expect(photoPrivateOriginAllowed({})).toBe(false);
  });
});

describe('photo origin: PHOTO_LIBRARY_ALLOW_PRIVATE_ORIGIN=1', () => {
  it('принимает http/private/порт, включая внутренний фото-сервер 10.42.0.11:8091', () => {
    for (const allowed of [
      'http://127.0.0.1:8091',
      'http://10.42.0.22:8091',
      'http://172.20.0.30:8091',
      'http://192.168.222.31:8091',
      'http://localhost:8091',
      'https://photos.example.test:8443',
      'https://10.42.0.20',
    ]) {
      expect(normalizePhotoOrigin(allowed, true), allowed).not.toBeNull();
    }
    expect(normalizePhotoOrigin('http://10.42.0.22:8091', true)).toBe('http://10.42.0.22:8091');
  });

  it('по-прежнему отвергает path/query/creds/публичный http-host и мусор', () => {
    for (const bad of [
      'http://evil.example.com:8091',
      'http://evil.example.com',
      'http://8.8.8.8:8091',
      'http://169.254.169.254:8091',
      'http://0.0.0.0:8091',
      'http://10.42.0.22:8091/path',
      'http://10.42.0.22:8091?x=1',
      'http://10.42.0.22:8091#frag',
      'http://demo-user:fixture-only@example.test:8091',
      'ftp://10.42.0.22:8091',
      'http://10.42.0.22:99999',
      'http://10.42.0.22:0',
      '',
    ]) {
      expect(normalizePhotoOrigin(bad, true), bad).toBeNull();
    }
  });
});
