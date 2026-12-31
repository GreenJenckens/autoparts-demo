import { describe, expect, it } from 'vitest'

import {
  PHOTO_PRIVATE_PROXY_NOTE,
  canManagePhotoSettings,
  emptyPhotoSettingsForm,
  normalizePhotoOrigin,
  photoSettingsToForm,
  photoStatusMeta,
  validatePhotoSettingsForm,
} from './photo-library-model'

describe('фото-сервер: origin', () => {
  it('принимает только публичный HTTPS-origin', () => {
    expect(normalizePhotoOrigin('https://photos.example.com')).toBe('https://photos.example.com')
    expect(normalizePhotoOrigin('https://photos.example.com:443')).toBe('https://photos.example.com')
    for (const bad of [
      'http://photos.example.com',
      'https://demo-user:fixture-only@photos.example.com',
      'https://photos.example.com/path',
      'https://photos.example.com?q=1',
      'https://photos.example.com#x',
      'https://photos.example.com:8443',
      'https://127.0.0.1',
      'https://localhost',
      'https://photos.localhost',
      'https://photos.internal',
      'https://photos',
      ' https://photos.example.com',
    ]) {
      expect(normalizePhotoOrigin(bad)).toBeNull()
    }
  })

  it('opt-in flag: private http origin принят, публичный http отвергнут; default strict сохранён', () => {
    expect(normalizePhotoOrigin('http://10.42.0.11:8091', true)).toBe('http://10.42.0.11:8091')
    expect(normalizePhotoOrigin('http://127.0.0.1:8091', true)).toBe('http://127.0.0.1:8091')
    expect(normalizePhotoOrigin('http://10.42.0.22:8091', true)).toBe('http://10.42.0.22:8091')
    expect(normalizePhotoOrigin('http://192.168.222.31:8091', true)).toBe('http://192.168.222.31:8091')

    for (const bad of ['http://evil.example.com:8091', 'http://8.8.8.8:8091', 'http://169.254.169.254:8091', 'http://10.42.0.22:8091/path']) {
      expect(normalizePhotoOrigin(bad, true)).toBeNull()
    }
    expect(normalizePhotoOrigin('http://10.42.0.11:8091')).toBeNull()
    expect(normalizePhotoOrigin('http://127.0.0.1:8091')).toBeNull()

    const form = emptyPhotoSettingsForm()
    expect(validatePhotoSettingsForm({ ...form, enabled: true, url: 'http://10.42.0.11:8091' }, true)).toMatchObject({
      ok: true,
      payload: { enabled: true, url: 'http://10.42.0.11:8091' },
    })
    expect(validatePhotoSettingsForm({ ...form, url: 'http://evil.example.com' }, true).ok).toBe(false)
  })

  it('форма: enabled требует URL, ключ write-only/≤512', () => {
    const form = emptyPhotoSettingsForm()
    expect(validatePhotoSettingsForm({ ...form, enabled: true }).errors.enabled).toContain('URL')
    expect(validatePhotoSettingsForm({ ...form, url: 'http://bad' }).errors.url).toContain('HTTPS-origin')
    expect(validatePhotoSettingsForm({ ...form, url: 'https://photos.example.com', apiKey: 'x'.repeat(513) }).errors.apiKey).toBeTruthy()
    const ok = validatePhotoSettingsForm({ ...form, enabled: true, url: 'https://photos.example.com', apiKey: 'secret' })
    expect(ok).toMatchObject({ ok: true, payload: { enabled: true, url: 'https://photos.example.com', apiKey: 'secret' } })
    expect(validatePhotoSettingsForm({ ...form, url: '', enabled: false }).payload).toEqual({ enabled: false, url: null })
    expect(photoSettingsToForm({ enabled: true, url: 'https://photos.example.com', secretConfigured: true, lastCheckStatus: 'connected', lastCheckAt: null, lastError: null, allowPrivateOrigin: false }).apiKey).toBe('')
  })

  it('статусы/права/приватный прокси', () => {
    expect(photoStatusMeta('connected').tone).toBe('success')
    expect(photoStatusMeta('blocked_external').tone).toBe('warning')
    expect(photoStatusMeta('not_checked').label).toBe('не проверено')
    expect(photoStatusMeta('unknown').tone).toBe('danger')
    expect(PHOTO_PRIVATE_PROXY_NOTE).toContain('publishable=false')
    expect(canManagePhotoSettings('owner')).toBe(true)
    expect(canManagePhotoSettings('manager')).toBe(false)
  })
})
