import { describe, expect, it } from 'vitest'

import type { AvitoGenerationDto, AvitoProfileDto } from './avito-api'
import {
  AVITO_HONEST_LIMITS,
  avitoCapabilityReason,
  avitoFormatLabel,
  canActivateGeneration,
  canManageAvito,
  canSeeAvitoNav,
  diffSummary,
  emptyAvitoProfileForm,
  extractTemplateVariables,
  generationFailureText,
  generationStatusMeta,
  guardLabel,
  issueText,
  previewAvailabilityLabel,
  previewConditionLabel,
  profileToForm,
  reasonLabel,
  splitAvitoList,
  validateAvitoProfileForm,
  validateAvitoTemplate,
} from './avito-model'

const PROFILE: AvitoProfileDto = {
  id: 'p1', name: 'Авито ads', format: 'ads', baseProfileId: null,
  definition: {
    priceProfileId: 'pp1', priceProfileVersion: 2,
    sources: [{ sourceId: 's1', warehouseIds: [] }, { sourceId: 's2', warehouseIds: [] }],
    filters: { retailPriceMinKopecks: 100000, retailPriceMaxKopecks: 500000, brandsInclude: ['BOSCH'], brandsExclude: ['аналог'], minimumGuaranteedQuantity: 2, maxSourceAgeHours: 48 },
    dedup: { mode: 'delivery_price_stock' },
    content: { category: 'Запчасти', goodsType: 'Автозапчасти', adType: 'Товар', condition: 'Новое', availability: 'В наличии', titleTemplate: '{brand} {article}', descriptionTemplate: '{brand} {article} {price}', managerName: 'Иван', contactPhone: '+7', address: 'Москва', ownStockConfirmed: true, photoSource: 'price', requirePhotos: false },
    maxDropPercent: 15,
  },
  version: 3, activeGenerationId: null, enabled: false, sourceIds: ['s1', 's2'],
  createdAt: '2026-11-08T10:00:00Z', updatedAt: '2026-11-08T10:00:00Z',
}

function validForm() {
  return {
    ...emptyAvitoProfileForm({ id: 'pp1', name: 'Цена', version: 2, markupBp: 2000, fixedKopecks: 0, rounding: 'none' }),
    name: 'Авито ads',
    sources: ['s1'],
    category: 'Запчасти',
    address: 'Москва',
  }
}

describe('Avito definition form', () => {
  it('profileToForm ↔ validation: sources/price/filters/content сохраняются', () => {
    const form = profileToForm(PROFILE)
    expect(form).toMatchObject({ name: 'Авито ads', sources: ['s1', 's2'], priceProfileVersion: 2, retailMinRub: '1000,00', brandsInclude: 'BOSCH', dedupMode: 'delivery_price_stock', maxDropPercent: '15' })
    const validation = validateAvitoProfileForm(form)
    expect(validation.ok).toBe(true)
    expect(validation.draft?.definition).toMatchObject({
      priceProfileId: 'pp1',
      priceProfileVersion: 2,
      sources: [{ sourceId: 's1', warehouseIds: [] }, { sourceId: 's2', warehouseIds: [] }],
      filters: { retailPriceMinKopecks: 100000, brandsInclude: ['BOSCH'], maxSourceAgeHours: 48 },
      dedup: { mode: 'delivery_price_stock' },
      content: { category: 'Запчасти', ownStockConfirmed: true, photoSource: 'price', requirePhotos: false },
    })
  })

  it('валидация: sources 1..20, stock base, шаблоны {name}/unknown/RUB/maxDrop', () => {
    expect(validateAvitoProfileForm({ ...validForm(), name: '' }).errors.name).toBeTruthy()
    expect(validateAvitoProfileForm({ ...validForm(), sources: [] }).errors.sources).toContain('1 до 20')
    expect(validateAvitoProfileForm({ ...validForm(), format: 'stock', baseProfileId: '' }).errors.baseProfileId).toContain('остатков')
    expect(validateAvitoProfileForm({ ...validForm(), format: 'stock', baseProfileId: '' }).errors.baseProfileId).toContain('базовый профиль объявлений')
    expect(validateAvitoProfileForm({ ...validForm(), titleTemplate: '{brand} {name}' }).errors.titleTemplate).toContain('{name}')
    expect(validateAvitoProfileForm({ ...validForm(), descriptionTemplate: '{unknown}' }).errors.descriptionTemplate).toContain('Неизвестная')
    expect(validateAvitoProfileForm({ ...validForm(), retailMinRub: '100', retailMaxRub: '50' }).errors.retailMaxRub).toContain('не может быть меньше')
    expect(validateAvitoProfileForm({ ...validForm(), maxDropPercent: '101' }).errors.maxDropPercent).toBeTruthy()
    expect(validateAvitoProfileForm({ ...validForm(), priceProfileId: '' }).errors.priceProfileId).toBeTruthy()
    expect(validateAvitoProfileForm(validForm()).draft?.definition.filters.retailPriceMinKopecks).toBeNull()
  })

  it('photoSource library требует requirePhotos+права; price их не отправляет', () => {
    expect(validateAvitoProfileForm(validForm()).draft?.definition.content).toMatchObject({ photoSource: 'price', requirePhotos: false })
    const library = { ...validForm(), photoSource: 'library' as const }
    expect(validateAvitoProfileForm(library).errors.requirePhotos).toBeTruthy()
    expect(validateAvitoProfileForm(library).errors.photoRightsConfirmed).toBeTruthy()
    const ok = validateAvitoProfileForm({ ...library, requirePhotos: true, photoRightsConfirmed: true })
    expect(ok.ok).toBe(true)
    expect(ok.draft?.definition.content).toMatchObject({ photoSource: 'library', requirePhotos: true, photoRightsConfirmed: true })
    expect(validateAvitoProfileForm({ ...validForm(), requirePhotos: true }).errors.requirePhotos).toContain('только для фото-библиотеки')
    const libraryErrors = validateAvitoProfileForm({ ...validForm(), photoSource: 'library' }).errors
    expect(libraryErrors.requirePhotos).toContain('«Требовать фото»')
    expect(libraryErrors.requirePhotos).not.toMatch(/requirePhotos|library|photoSource/u)
    expect(profileToForm({ ...PROFILE, definition: { ...PROFILE.definition, content: { ...(PROFILE.definition['content'] as Record<string, unknown>), photoSource: 'library', requirePhotos: true, photoRightsConfirmed: true } } })).toMatchObject({ photoSource: 'library', requirePhotos: true, photoRightsConfirmed: true })
  })

  it('шаблоны: переменные/скобки/лимиты', () => {
    expect(extractTemplateVariables('{brand} {article} {price}')).toEqual(['brand', 'article', 'price'])
    expect(validateAvitoTemplate('{article}')).toBeNull()
    expect(validateAvitoTemplate('{name}')).toContain('{name}')
    expect(validateAvitoTemplate('{unknown}')).toContain('Неизвестная')
    expect(splitAvitoList(' BOSCH, MANN\nBOSCH ').items).toEqual(['BOSCH', 'MANN'])
    expect(splitAvitoList('x'.repeat(201)).tooLong).toBe(true)
  })
})

describe('Avito generation activation/limits', () => {
  const generation = (overrides: Partial<AvitoGenerationDto> = {}): AvitoGenerationDto => ({
    id: 'g1', profileId: 'p1', profileVersion: 3, format: 'ads', requestId: 'r1', status: 'candidate',
    xmlSha256: 'a'.repeat(64), xmlSizeBytes: 10, guards: [], report: { read: 1, eligible: 1, excluded: 0, invalid: 0, duplicates: 0, generated: 1, reasons: {}, issues: [], preview: [], diff: { added: 1, removed: 0, priceChanged: 0, previousCount: 0, dropPercent: 0 }, guards: [], photoCounters: null }, preview: [], failureMessage: null, createdAt: '2026-11-08T10:00:00Z', completedAt: null, activatedAt: null,
    ...overrides,
  })

  it('активация: candidate без guards/пустая/active/guarded', () => {
    expect(canActivateGeneration(generation()).allowed).toBe(true)
    expect(canActivateGeneration(generation({ guards: [{ code: 'empty_result', message: 'пусто' }] })).allowed).toBe(false)
    expect(canActivateGeneration(generation({ report: { ...generation().report!, generated: 0 } })).reason).toContain('Пустая')
    expect(canActivateGeneration(generation({ status: 'active' })).allowed).toBe(false)
    expect(canActivateGeneration(null).allowed).toBe(false)
    expect(reasonLabel('brand_excluded')).toContain('исключён')
    expect(AVITO_HONEST_LIMITS).toContain('контракт Авито не подтверждён')
    expect(AVITO_HONEST_LIMITS).not.toMatch(/contract\.verified|10G2|warehouseIds|10I/u)
    expect(generationStatusMeta('candidate').label).toBe('Кандидат')
    expect(generationStatusMeta('active').label).toBe('Активен (XML)')
    expect(generationStatusMeta('archived').label).toBe('В архиве')
    expect(generationStatusMeta('failed').label).toBe('Ошибка')
    expect(guardLabel({ code: 'address_missing', message: 'x' })).toBe('Не задан адрес')
    expect(guardLabel({ code: 'unknown_code', message: 'English only' })).toBe('Условие активации не выполнено')
    expect(reasonLabel('brand_not_included')).not.toMatch(/include/u)
    expect(reasonLabel('unknown_reason')).toBe('другая причина')
    expect(canActivateGeneration(generation({ guards: [{ code: 'address_missing', message: 'x' }] })).reason).toBe('Активация заблокирована запретами (1)')
    expect(canActivateGeneration(generation({ status: 'failed' })).reason).toBe('Статус «Ошибка» не активируется')
  })

  it('русские подписи форматов, отчёта и возможностей без английских кодов', () => {
    expect(avitoFormatLabel('ads')).toBe('Объявления')
    expect(avitoFormatLabel('stock')).toBe('Остатки')
    expect(avitoFormatLabel('other')).toBe('Другое')
    expect(diffSummary({ added: 3, removed: 1, priceChanged: 2, previousCount: 10, dropPercent: 20 })).toBe(
      'добавлено 3 · удалено 1 · цена изменилась 2 · было 10 · снижение 20%',
    )
    expect(previewConditionLabel('new')).toBe('Новое')
    expect(previewConditionLabel('USED')).toBe('Б/у')
    expect(previewConditionLabel('Новое')).toBe('Новое')
    expect(previewAvailabilityLabel('in_stock')).toBe('В наличии')
    expect(previewAvailabilityLabel('out_of_stock')).toBe('Нет в наличии')
    expect(previewAvailabilityLabel(undefined)).toBe('—')
    expect(issueText({ code: 'price_invalid', message: 'Некорректная цена' })).toBe('Некорректная цена')
    expect(issueText({ code: 'price_invalid', message: 'price_invalid' })).toBe('Некорректная цена')
    expect(issueText({ code: 'new_unknown_code', message: 'raw english' })).toBe('Ошибка обработки строки')
    expect(generationFailureText('STORAGE_NOT_CONFIGURED: хранилище XML не настроено (503); активный XML не изменён')).toBe(
      'Хранилище XML не настроено (503); активный XML не изменён',
    )
    expect(generationFailureText('PHOTO_LIBRARY_NOT_CONFIGURED:Фото-сервер не подключён')).toBe('Фото-сервер не подключён')
    expect(generationFailureText('EACCES: permission denied, open /var/avito')).toBe(
      'Хранилище XML недоступно: проверьте права на запись и свободное место.',
    )
    expect(generationFailureText('PHOTO_LIBRARY_UNAVAILABLE: connect ECONNREFUSED')).toBe(
      'Фото-сервер недоступен или не настроен; генерация остановлена.',
    )
    expect(generationFailureText('MEMORY_GUARD')).toBe('Недостаточно памяти для генерации; действующий XML сохранён.')
    expect(generationFailureText('unexpected english failure')).toBe(
      'Генерация завершилась ошибкой; подробности — в журнале аудита.',
    )
    expect(generationFailureText(null)).toBe('Причина не указана сервером.')
    expect(generationFailureText('STORAGE_NOT_CONFIGURED: test')).not.toContain('STORAGE_NOT_CONFIGURED')

    expect(avitoCapabilityReason('contract', 'whatever')).toBe('Официальный контракт Авито не подтверждён; XML — черновик.')
    expect(avitoCapabilityReason('scheduler', '10G2 не реализован')).toBe(
      'Автоматическое расписание и автообновление ещё не реализованы.',
    )
    expect(avitoCapabilityReason('scheduler', '10G2 не реализован')).not.toMatch(/10G2/u)
    expect(avitoCapabilityReason('storage', 'EACCES: permission denied, mkdir')).toBe(
      'Хранилище файлов недоступно: проверьте права на запись и свободное место.',
    )
    expect(avitoCapabilityReason('storage', null)).toBe('—')
    expect(avitoCapabilityReason('publicFeed', 'AUTOPARTS_DEMO_AVITO_FEED_KEY и AUTOPARTS_DEMO_PUBLIC_ORIGIN не настроены')).toBe(
      'На сервере не заданы ключ и публичный адрес для ссылок автозагрузки.',
    )
    expect(avitoCapabilityReason('publicFeed', 'AUTOPARTS_DEMO_AVITO_FEED_KEY: ожидается base64 32 байта')).toBe(
      'Ключ ссылок автозагрузки настроен неверно: нужен ключ 32 байта в base64.',
    )
    expect(avitoCapabilityReason('publicFeed', 'AUTOPARTS_DEMO_PUBLIC_ORIGIN: ожидается https-origin без path/query')).toBe(
      'Публичный адрес сервера настроен неверно: нужен https-адрес без пути и параметров.',
    )
    const mapped = [
      avitoCapabilityReason('publicFeed', 'AUTOPARTS_DEMO_AVITO_FEED_KEY и AUTOPARTS_DEMO_PUBLIC_ORIGIN не настроены'),
      avitoCapabilityReason('publicFeed', 'AUTOPARTS_DEMO_AVITO_FEED_KEY: ожидается base64 32 байта'),
      avitoCapabilityReason('publicFeed', 'AUTOPARTS_DEMO_PUBLIC_ORIGIN: ожидается https-origin без path/query'),
      avitoCapabilityReason('publicFeed', 'AUTOPARTS_DEMO_AVITO_FEED_KEY missing'),
      avitoCapabilityReason('publicFeed', 'Connection refused'),
    ]
    for (const text of mapped) expect(text).toMatch(/[А-Яа-яЁё]/u)
    expect(avitoCapabilityReason('publicFeed', 'Connection refused')).not.toMatch(/Connection|refused/u)
  })

  it('RBAC/навигация только owner', () => {
    expect(canManageAvito('owner')).toBe(true)
    expect(canManageAvito('manager')).toBe(false)
    expect(canSeeAvitoNav('owner')).toBe(true)
    expect(canSeeAvitoNav('manager')).toBe(false)
  })
})
