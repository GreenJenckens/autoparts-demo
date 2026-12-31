import { describe, expect, it } from 'vitest'

import {
  PRICE_MAIL_API_AVAILABLE,
  PRICE_MAIL_UNAVAILABLE_NOTE,
  canActivateVersion,
  canManagePrices,
  canReadPrices,
  emptyPriceMappingForm,
  emptyPriceSourceForm,
  formatFileSize,
  mappingToForm,
  offersTotalPages,
  parseColumnOption,
  previewColumnOptions,
  previewStats,
  sourceToForm,
  validatePriceFile,
  validatePriceMappingForm,
  validatePriceSourceForm,
  versionStatusMeta,
} from './price-import-model'

describe('источник прайса', () => {
  it('валидация: supplier/name/https url; manual без url', () => {
    expect(validatePriceSourceForm({ ...emptyPriceSourceForm(''), name: 'X' }).errors.supplierId).toBeTruthy()
    expect(validatePriceSourceForm({ supplierId: 'rossko', name: '', kind: 'manual', url: '', enabled: true }).errors.name).toBeTruthy()
    const badUrl = validatePriceSourceForm({ supplierId: 'rossko', name: 'X', kind: 'url', url: 'http://insecure', enabled: true })
    expect(badUrl.errors.url).toContain('https://')
    const ok = validatePriceSourceForm({ supplierId: 'rossko', name: ' Прайс ', kind: 'url', url: 'https://x.test/p.csv', enabled: true })
    expect(ok).toMatchObject({ ok: true, payload: { supplierId: 'rossko', name: 'Прайс', kind: 'url', url: 'https://x.test/p.csv', enabled: true } })
    expect(sourceToForm({ id: 's', supplierId: 'rossko', name: 'N', kind: 'manual', url: null, enabled: false, mapping: null, activeVersionId: null, createdAt: '', updatedAt: '' })).toMatchObject({ url: '', enabled: false })
  })
})

describe('mapping прайса', () => {
  it('required: article+price+brand или fixedBrand', () => {
    const missing = validatePriceMappingForm({ ...emptyPriceMappingForm(), article: '', price: '' })
    expect(missing.errors.article).toBeTruthy()
    expect(missing.errors.price).toBeTruthy()
    expect(missing.errors.brand).toBeTruthy()
    const valid = validatePriceMappingForm({
      ...emptyPriceMappingForm(),
      article: 'name:Артикул',
      price: 'index:2',
      fixedBrand: 'BOSCH',
      format: 'csv',
      encoding: 'utf-8',
      delimiter: ';',
      headerRow: '1',
    })
    expect(valid.ok).toBe(true)
    expect(valid.mapping).toMatchObject({
      article: { name: 'Артикул' },
      price: { index: 2 },
      fixedBrand: 'BOSCH',
      format: 'csv',
      encoding: 'utf-8',
      delimiter: ';',
      headerRow: 1,
    })
  })

  it('колонки: name:/index:/plain, формат-специфичные поля, лимиты', () => {
    expect(parseColumnOption('name:Бренд')).toEqual({ name: 'Бренд' })
    expect(parseColumnOption('index:0')).toEqual({ index: 0 })
    expect(parseColumnOption('Артикул')).toEqual({ name: 'Артикул' })
    expect(parseColumnOption('')).toBeUndefined()
    const xlsx = validatePriceMappingForm({
      ...emptyPriceMappingForm(),
      article: 'name:A',
      price: 'name:B',
      brand: 'name:C',
      format: 'xlsx',
      sheet: 'Price2',
      htmlTable: '1',
    })
    expect(xlsx.mapping).toMatchObject({ format: 'xlsx', sheet: 'Price2' })
    expect(xlsx.mapping?.htmlTable).toBeUndefined()
    expect(validatePriceMappingForm({ ...emptyPriceMappingForm(), article: 'name:A', price: 'name:B', brand: 'name:C', headerRow: '11' }).errors.headerRow).toBeTruthy()
    expect(validatePriceMappingForm({ ...emptyPriceMappingForm(), article: 'name:A', price: 'name:B', brand: 'name:C', htmlTable: '0' }).errors.htmlTable).toBeTruthy()
    expect(mappingToForm({ article: { name: 'A' }, price: { index: 1 }, brand: { name: 'B' }, format: 'csv' })).toMatchObject({ article: 'name:A', price: 'index:1', brand: 'name:B', format: 'csv' })
  })
})

describe('файл/статусы/предпросмотр', () => {
  it('лимит файла 5 МиБ и пустой файл', () => {
    expect(validatePriceFile(null)).toContain('Выберите файл')
    expect(validatePriceFile({ name: 'p.csv', size: 0 })).toContain('пуст')
    expect(validatePriceFile({ name: 'p.csv', size: 5 * 1024 * 1024 + 1 })).toContain('5 МиБ')
    expect(validatePriceFile({ name: 'p.csv', size: 100 })).toBeNull()
    expect(formatFileSize(1024)).toContain('КБ')
    expect(formatFileSize(2 * 1024 * 1024)).toContain('МБ')
  })

  it('статусы версий и активация', () => {
    expect(versionStatusMeta('preview').label).toContain('preview')
    expect(versionStatusMeta('active').tone).toBe('success')
    expect(versionStatusMeta('archived').tone).toBe('neutral')
    expect(canActivateVersion('preview')).toBe(true)
    expect(canActivateVersion('archived')).toBe(true)
    expect(canActivateVersion('active')).toBe(false)
  })

  it('предпросмотр/офферы/права/mail', () => {
    expect(previewStats({ validCount: 2, errorCount: 1, totalDataRows: 3 } as never)).toEqual({ valid: 2, errors: 1, total: 3 })
    expect(offersTotalPages(21, 20)).toBe(2)
    expect(offersTotalPages(0, 20)).toBe(0)
    expect(previewColumnOptions(['Бренд', 'Артикул'])[0]).toEqual({ value: 'name:Бренд', label: '1. Бренд' })
    expect(previewColumnOptions([])[0]).toEqual({ value: 'index:0', label: 'Колонка #1' })
    expect(canManagePrices('owner')).toBe(true)
    expect(canManagePrices('manager')).toBe(false)
    expect(canReadPrices('manager')).toBe(true)
    expect(PRICE_MAIL_API_AVAILABLE).toBe(false)
    expect(PRICE_MAIL_UNAVAILABLE_NOTE).toContain('10F2')
  })
})
