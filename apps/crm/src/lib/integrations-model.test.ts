import { describe, expect, it } from 'vitest'

import { SUPPLIER_IDS } from './catalog-api'
import {
  INTEGRATION_SECRET_DEFINITIONS,
  canManageIntegrationSecrets,
  hasModeSwitch,
  integrationSecretDefinition,
  secretModeFor,
  secretStatusLabel,
  supplierSecretDefinitions,
  validateSecretForm,
} from './integrations-model'

describe('карта полей секретов интеграций', () => {
  it('10 поставщиков + FAPI + КОМТЕТ; поля соответствуют контракту', () => {
    expect(SUPPLIER_IDS).toHaveLength(10)
    expect(supplierSecretDefinitions()).toHaveLength(10)
    expect(INTEGRATION_SECRET_DEFINITIONS).toHaveLength(12)

    const expected: Record<string, string[]> = {
      rossko: ['key1', 'key2', 'deliveryId', 'addressId'],
      voskhod: ['apiKey'],
      unicon: ['apiKey', 'login', 'password'],
      forum: ['login', 'password'],
      atrust: ['token'],
      tiss: ['apiKey', 'contractId', 'outletId'],
      // CRM принимает пароль API и передаёт его в рантайм; сервер сам считает MD5.
      megaros: ['endpoint', 'login', 'password'],
      armtek: ['login', 'password', 'vkorg', 'kunnrRg', 'kunnrZa', 'incoterms', 'vbeln', 'program'],
      fapi: ['apiKey', 'licenseExpiresAt'],
      kommtet: ['shopId', 'secretKey', 'queueId'],
    }
    // ключ в карте — integration_id='komtet'
    delete (expected as Record<string, string[]>)['kommtet']
    expected['komtet'] = ['shopId', 'secretKey', 'queueId']
    for (const [id, keys] of Object.entries(expected)) {
      const definition = integrationSecretDefinition(id)
      expect(definition, id).not.toBeNull()
      const allKeys = definition!.modes.flatMap((mode) => mode.fields.map((field) => field.key))
      for (const key of keys) {
        expect(allKeys, `${id}.${key}`).toContain(key)
      }
    }
  })

  it('секретные поля помечены, текстовые — нет; Юником переключает режим', () => {
    const rossko = integrationSecretDefinition('rossko')!
    expect(rossko.modes[0]?.fields.find((field) => field.key === 'key1')?.secret).toBe(true)
    expect(rossko.modes[0]?.fields.find((field) => field.key === 'deliveryId')?.secret).toBe(false)

    const unicon = integrationSecretDefinition('unicon')!
    expect(hasModeSwitch(unicon)).toBe(true)
    expect(unicon.modes.map((mode) => mode.id)).toEqual(['apiKey', 'login'])
    expect(secretModeFor(unicon, 'login').fields.map((field) => field.key)).toEqual(['login', 'password'])
    expect(hasModeSwitch(rossko)).toBe(false)
  })
})

describe('валидация формы секрета', () => {
  it('обязательные поля не отправляются пустыми', () => {
    const rossko = integrationSecretDefinition('rossko')!
    const result = validateSecretForm(rossko, 'default', { key1: '  ', key2: '' })
    expect(result.ok).toBe(false)
    expect(result.errors['key1']).toContain('KEY1')
    expect(result.errors['key2']).toContain('KEY2')
    expect(result.payload).toEqual({})
  })

  it('trim значений, optional пустые не уходят', () => {
    const rossko = integrationSecretDefinition('rossko')!
    const result = validateSecretForm(rossko, 'default', {
      key1: ' key-1 ',
      key2: 'key-2',
      deliveryId: '   ',
      addressId: '42',
    })
    expect(result.ok).toBe(true)
    expect(result.payload).toEqual({ key1: 'key-1', key2: 'key-2', addressId: '42' })
    expect(result.payload).not.toHaveProperty('deliveryId')
  })

  it('Юником: в payload попадает только выбранный режим', () => {
    const unicon = integrationSecretDefinition('unicon')!
    const apiKey = validateSecretForm(unicon, 'apiKey', { apiKey: 'secret-key' })
    expect(apiKey.payload).toEqual({ apiKey: 'secret-key' })

    const login = validateSecretForm(unicon, 'login', { login: 'user1', password: 'pass1' })
    expect(login.payload).toEqual({ login: 'user1', password: 'pass1' })

    const missing = validateSecretForm(unicon, 'login', { login: 'user1' })
    expect(missing.ok).toBe(false)
    expect(missing.errors['password']).toBeTruthy()
  })

  it('FAPI: обязательный apiKey, licenseExpiresAt необязателен', () => {
    const fapi = integrationSecretDefinition('fapi')!
    expect(validateSecretForm(fapi, 'default', {}).ok).toBe(false)
    expect(validateSecretForm(fapi, 'default', { apiKey: 'fapi-key' }).payload).toEqual({ apiKey: 'fapi-key' })
    expect(
      validateSecretForm(fapi, 'default', { apiKey: 'fapi-key', licenseExpiresAt: '2027-01-01' }).payload,
    ).toEqual({ apiKey: 'fapi-key', licenseExpiresAt: '2027-01-01' })
  })

  it('слишком длинное значение отклоняется', () => {
    const voskhod = integrationSecretDefinition('voskhod')!
    const result = validateSecretForm(voskhod, 'default', { apiKey: 'x'.repeat(513) })
    expect(result.ok).toBe(false)
    expect(result.errors['apiKey']).toContain('не длиннее')
  })
})

describe('права и подписи', () => {
  it('настраивать секреты может только владелец (settings:manage)', () => {
    expect(canManageIntegrationSecrets('owner')).toBe(true)
    expect(canManageIntegrationSecrets('manager')).toBe(false)
    expect(canManageIntegrationSecrets('accountant')).toBe(false)
  })

  it('статус секрета честный', () => {
    expect(secretStatusLabel(true)).toBe('секрет настроен')
    expect(secretStatusLabel(false)).toBe('секрет не настроен')
    expect(secretStatusLabel(undefined)).toBe('секрет не настроен')
  })
})
