import { describe, expect, it } from 'vitest'

import type { PickRequestDto, PickRequestStatus } from '../../lib/requests-api'
import {
  REQUEST_STATUS_FILTERS,
  countRequests,
  filterRequests,
  matchesRequest,
  normalizeRequestQuery,
  pluralRequests,
  shortRequestId,
} from './RequestsV2Model'

function request(overrides: Partial<PickRequestDto> & Pick<PickRequestDto, 'id'>): PickRequestDto {
  return {
    name: 'Иван Тестов',
    phone: '+7 000 000-00-03',
    email: null,
    vehicle: null,
    part: 'Колодки тормозные',
    comment: null,
    status: 'new',
    createdAt: '2026-12-16T12:00:00+06:00',
    updatedAt: '2026-12-16T12:00:00+06:00',
    ...overrides,
  }
}

const ITEMS: PickRequestDto[] = [
  request({
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Анна Петрова',
    phone: '+7 000 000-00-17',
    email: 'anna@example.test',
    vehicle: 'Toyota Camry XV70',
    part: 'Колодки тормозные передние',
    comment: 'Нужны сегодня после 18:00',
    status: 'new',
  }),
  request({
    id: '22222222-2222-4222-8222-222222222222',
    name: 'Сергей Волков',
    phone: '+7 000 000-00-20',
    part: 'Фильтр масляный 90915-YZZE1',
    status: 'in_progress',
  }),
  request({
    id: '33333333-3333-4333-8333-333333333333',
    name: 'Мария Лебедева',
    phone: '+7 000 000-00-23',
    email: 'maria@example.test',
    vehicle: 'Lada Vesta SW Cross',
    part: 'Щётки стеклоочистителя',
    status: 'done',
  }),
  request({
    id: '44444444-4444-4444-8444-444444444444',
    name: 'Пётр Смирнов',
    phone: '+7 000 000-00-24',
    vehicle: 'Kia Rio IV',
    part: 'Амортизатор задний',
    status: 'cancelled',
  }),
]

describe('RequestsV2Model: счётчики и склонения', () => {
  it('считает воронку по реальным статусам и не выдаёт NaN на неизвестном', () => {
    expect(REQUEST_STATUS_FILTERS).toEqual(['all', 'new', 'in_progress', 'done', 'cancelled'])
    expect(countRequests(ITEMS)).toEqual({ all: 4, new: 1, in_progress: 1, done: 1, cancelled: 1 })
    expect(countRequests([])).toEqual({ all: 0, new: 0, in_progress: 0, done: 0, cancelled: 0 })
    const weird = [{ ...ITEMS[0]!, id: 'w', status: 'weird' as PickRequestStatus }]
    const counts = countRequests(weird)
    expect(counts).toEqual({ all: 1, new: 0, in_progress: 0, done: 0, cancelled: 0 })
  })

  it('склоняет «обращение» по-русски', () => {
    expect(pluralRequests(0)).toBe('0 обращений')
    expect(pluralRequests(1)).toBe('1 обращение')
    expect(pluralRequests(2)).toBe('2 обращения')
    expect(pluralRequests(4)).toBe('4 обращения')
    expect(pluralRequests(5)).toBe('5 обращений')
    expect(pluralRequests(11)).toBe('11 обращений')
    expect(pluralRequests(21)).toBe('21 обращение')
    expect(pluralRequests(22)).toBe('22 обращения')
    expect(pluralRequests(25)).toBe('25 обращений')
    expect(pluralRequests(100)).toBe('100 обращений')
  })

  it('коротко показывает только реальный id и не выдумывает номер', () => {
    expect(shortRequestId('11111111-1111-4111-8111-111111111111')).toBe('11111111')
    expect(shortRequestId('abc')).toBe('abc')
    expect(shortRequestId('   ')).toBe('—')
  })
})

describe('RequestsV2Model: фильтр по статусу и поиск по реальным полям', () => {
  it('фильтрует по статусу, «Все» возвращает всех', () => {
    expect(filterRequests(ITEMS, 'all', '').map((item) => item.id)).toHaveLength(4)
    expect(filterRequests(ITEMS, 'new', '').map((item) => item.name)).toEqual(['Анна Петрова'])
    expect(filterRequests(ITEMS, 'in_progress', '').map((item) => item.name)).toEqual(['Сергей Волков'])
    expect(filterRequests(ITEMS, 'done', '').map((item) => item.name)).toEqual(['Мария Лебедева'])
    expect(filterRequests(ITEMS, 'cancelled', '').map((item) => item.name)).toEqual(['Пётр Смирнов'])
  })

  it('ищет по имени, email, авто, запросу, комментарию и id без учёта регистра и «ё»', () => {
    const names = (query: string): string[] => filterRequests(ITEMS, 'all', query).map((item) => item.name)
    expect(names('анна')).toEqual(['Анна Петрова'])
    expect(names('петр')).toEqual(['Анна Петрова', 'Пётр Смирнов'])
    expect(names('петр смирнов')).toEqual(['Пётр Смирнов'])
    expect(names('ПЁТР СМИРНОВ')).toEqual(['Пётр Смирнов'])
    expect(names('example.test')).toEqual(['Анна Петрова', 'Мария Лебедева'])
    expect(names('vesta')).toEqual(['Мария Лебедева'])
    expect(names('YZZE1')).toEqual(['Сергей Волков'])
    expect(names('после 18')).toEqual(['Анна Петрова'])
    expect(names('44444444')).toEqual(['Пётр Смирнов'])
    expect(names('нет такого')).toEqual([])
  })

  it('ищет по телефону в том числе по цифрам с пробелами и дефисами', () => {
    const names = (query: string): string[] => filterRequests(ITEMS, 'all', query).map((item) => item.name)
    expect(names('0020')).toEqual(['Сергей Волков'])
    expect(names('70000000023')).toEqual(['Мария Лебедева'])
    expect(names('0000000020')).toEqual(['Сергей Волков'])
    expect(names('7000')).toHaveLength(4)
    expect(names('900 999')).toEqual([])
  })

  it('требует совпадения всех слов и комбинируется со статусом', () => {
    expect(filterRequests(ITEMS, 'all', 'колодки сегодня').map((item) => item.name)).toEqual(['Анна Петрова'])
    expect(filterRequests(ITEMS, 'all', 'колодки масляный')).toEqual([])
    expect(filterRequests(ITEMS, 'new', 'Сергей')).toEqual([])
    expect(filterRequests(ITEMS, 'in_progress', 'Сергей')).toHaveLength(1)
    expect(matchesRequest(ITEMS[0]!, 'done', '')).toBe(false)
    expect(normalizeRequestQuery('  ПЁТР   Смирнов  ')).toBe('петр смирнов')
  })

  it('не мутирует исходный список', () => {
    const snapshot = ITEMS.map((item) => ({ ...item }))
    filterRequests(ITEMS, 'done', '')
    expect(ITEMS).toEqual(snapshot)
  })
})
