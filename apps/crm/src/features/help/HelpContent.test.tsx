import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { AnchorHTMLAttributes, ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    to,
    children,
    ...props
  }: { to: string; children?: ReactNode } & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'>) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
}))

import { HELP_SECTIONS, HelpContent } from './HelpContent'
import {
  HELP_SUGGESTIONS,
  helpHighlightRegex,
  helpQueryTokens,
  helpSectionMatches,
  normalizeHelpText,
  pluralRu,
  splitHighlightedText,
} from './help-v2-model'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  delete (Element.prototype as unknown as Record<string, unknown>)['scrollIntoView']
  window.history.replaceState(null, '', '/help')
})

function textContentOf(selector: string): string {
  return document.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
}

describe('help-v2-model: поиск и подсветка', () => {
  it('нормализует регистр, «ё» и пробелы', () => {
    expect(normalizeHelpText('  Ёлкин   Пётр  ')).toBe('елкин петр')
    expect(helpQueryTokens('  Счёт   и ЁЛКА ')).toEqual(['счет', 'и', 'елка'])
    expect(helpQueryTokens('   ')).toEqual([])
  })

  it('ищет по заголовку, описанию, пунктам, ограничениям и ссылкам; все токены обязательны', () => {
    const finance = HELP_SECTIONS.find((section) => section.id === 'finance')
    expect(finance).toBeTruthy()
    if (finance) {
      expect(helpSectionMatches(finance, helpQueryTokens('сторно'))).toBe(true)
      expect(helpSectionMatches(finance, helpQueryTokens('Авито'))).toBe(true)
      expect(helpSectionMatches(finance, helpQueryTokens('сторно несуществующее'))).toBe(false)
    }
    expect(HELP_SECTIONS.filter((section) => helpSectionMatches(section, helpQueryTokens('android клиент'))).map((s) => s.id)).toEqual([
      'not-implemented',
    ])
    expect(HELP_SECTIONS.filter((section) => helpSectionMatches(section, helpQueryTokens('покупател'))).map((s) => s.id)).toEqual([
      'start',
      'not-implemented',
    ])
  })

  it('объясняет менеджеру, где видны заказы сайта и что закупка не запускается автоматически', () => {
    render(<HelpContent />)
    expect(screen.getByText(/В CRM они видны в разделе «Заказы → Заказы с сайта»/)).toBeTruthy()
    expect(screen.getByText(/не отправляет закупку поставщику автоматически/)).toBeTruthy()
  })

  it('каждая подсказка пустого поиска реально встречается хотя бы в одном разделе', () => {
    for (const term of HELP_SUGGESTIONS) {
      const matches = HELP_SECTIONS.filter((section) => helpSectionMatches(section, helpQueryTokens(term)))
      expect(matches.length, `подсказка «${term}»`).toBeGreaterThan(0)
    }
  })

  it('подсвечивает совпадения, сохраняя исходный текст, регистр и «ё»', () => {
    expect(splitHighlightedText('Все счётчики и ещё', ['счет'])).toEqual([
      { text: 'Все ', match: false },
      { text: 'счёт', match: true },
      { text: 'чики и ещё', match: false },
    ])
    expect(splitHighlightedText('Журнал аудита append-only', ['аудит'])).toEqual([
      { text: 'Журнал ', match: false },
      { text: 'аудит', match: true },
      { text: 'а append-only', match: false },
    ])
    // Длинный токен побеждает короткий, спецсимволы regex экранируются.
    const parts = splitHighlightedText('blocked_external и external', ['external', 'blocked_external'])
    expect(parts.filter((part) => part.match).map((part) => part.text)).toEqual(['blocked_external', 'external'])
    expect(() => helpHighlightRegex(['('])).not.toThrow()
    expect(splitHighlightedText('a+b (c)', ['a+b'])).toEqual([
      { text: 'a+b', match: true },
      { text: ' (c)', match: false },
    ])
    expect(splitHighlightedText('без совпадений', ['нет'])).toEqual([{ text: 'без совпадений', match: false }])
  })

  it('склоняет «раздел»', () => {
    expect(pluralRu(1, 'раздел', 'раздела', 'разделов')).toBe('раздел')
    expect(pluralRu(2, 'раздел', 'раздела', 'разделов')).toBe('раздела')
    expect(pluralRu(5, 'раздел', 'раздела', 'разделов')).toBe('разделов')
    expect(pluralRu(11, 'раздел', 'раздела', 'разделов')).toBe('разделов')
    expect(pluralRu(21, 'раздел', 'раздела', 'разделов')).toBe('раздел')
  })
})

describe('HelpContent v2: hero, содержание и оглавление', () => {
  it('hero показывает H1 «Помощь», реальные счётчики разделов и все 8 разделов справки', () => {
    render(<HelpContent />)
    expect(screen.getByRole('heading', { level: 1, name: 'Помощь' })).toBeTruthy()
    const hero = screen.getByRole('heading', { level: 1 }).closest('header')
    expect(hero?.textContent).toContain('Справка по продукту')
    expect(hero?.textContent).toContain('8 разделов')
    expect(hero?.textContent).toContain('25 пунктов «Как работает»')
    expect(hero?.textContent).toContain('16 ограничений')
    expect(hero?.textContent).toContain('CORE-13')
    expect(hero?.textContent).toContain('доступно всем ролям')

    const headings = screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)
    expect(headings).toEqual(HELP_SECTIONS.map((section) => section.title))
    for (const section of HELP_SECTIONS) {
      expect(document.getElementById(`help-${section.id}`)).toBeTruthy()
    }
    expect(textContentOf('.hlp2-status')).toBe('8 разделов')
    expect(screen.getByText('Справка описывает фактическое поведение')).toBeTruthy()
    // Исходные тексты CORE-13 сохранены, включая честные ограничения.
    expect(screen.getByText('Поиск по разделам и действиям доступен в командной палитре — Ctrl+K.')).toBeTruthy()
    expect(
      screen.getByText('Пароли — Argon2id, сессии — только хэши токенов с TTL 7 дней, CSRF на изменения.'),
    ).toBeTruthy()
    expect(screen.getByText('Дополнительных ограничений в этом разделе нет.')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Смена' }).getAttribute('href')).toBe('/')
    expect(screen.getByRole('link', { name: 'Аудит' }).getAttribute('href')).toBe('/audit')
    // Станция называется «Смена»: старого «Обзора» в тексте справки нет, якорь раздела прежний.
    expect(screen.getByText('Вход, роли и станция «Смена». Все счётчики на «Смене» — реальные ответы API.')).toBeTruthy()
    expect(screen.queryByText(/Обзор/)).toBeNull()
    expect(document.getElementById('help-start')).toBeTruthy()
  })

  it('боковое оглавление на desktop: 8 якорей и активный первый раздел', () => {
    render(<HelpContent />)
    const nav = screen.getByRole('navigation', { name: 'Разделы справки' })
    const links = within(nav).getAllByRole('link')
    expect(links).toHaveLength(8)
    expect(links.map((link) => link.getAttribute('href'))).toEqual(HELP_SECTIONS.map((section) => `#help-${section.id}`))
    expect(links[0]?.getAttribute('aria-current')).toBe('location')
    expect(links[0]?.className).toContain('is-active')
    expect(screen.queryByText('Список разделов')).toBeNull()
  })

  it('справка называет актуальные источники поставщиков: 10, включая ПартКом (магазин и СТО)', () => {
    render(<HelpContent />)
    expect(
      screen.getByText('Каждый из 10 источников показывает собственный статус: готово / пусто / ошибка / blocked_external.'),
    ).toBeTruthy()
    expect(screen.getByText('ПартКом подключён двумя источниками: «ПартКом (пример A)» и «ПартКом (пример B)».')).toBeTruthy()
    expect(screen.getByText(/Десять источников \(включая ПартКом — магазин и СТО\) работают по ключам/)).toBeTruthy()
    const text = document.body.textContent ?? ''
    expect(text).not.toMatch(/8 поставщиков|6 из 8|PartKom/)
  })

  it('якорь #help-security при открытии делает активным раздел «Безопасность и аудит»', () => {
    window.history.replaceState(null, '', '/help#help-security')
    render(<HelpContent />)
    const nav = screen.getByRole('navigation', { name: 'Разделы справки' })
    const active = within(nav).getByRole('link', { name: 'Безопасность и аудит' })
    expect(active.getAttribute('aria-current')).toBe('location')
    expect(within(nav).getByRole('link', { name: 'Начало работы' }).getAttribute('aria-current')).toBeNull()
  })

  it('клик по пункту оглавления переносит активный раздел и ставит якорь', async () => {
    const user = userEvent.setup()
    render(<HelpContent />)
    const nav = screen.getByRole('navigation', { name: 'Разделы справки' })
    const ordersLink = within(nav).getByRole('link', { name: 'Заказы и склад' })
    await user.click(ordersLink)
    expect(ordersLink.getAttribute('aria-current')).toBe('location')
    expect(within(nav).getByRole('link', { name: 'Начало работы' }).getAttribute('aria-current')).toBeNull()
    expect(window.location.hash).toBe('#help-orders')
  })

  it('scrollspy переключает активный раздел по линии чтения при прокрутке', async () => {
    const original = Element.prototype.getBoundingClientRect
    const geometry = new Map<string, { top: number; bottom: number }>([
      ['help-start', { top: 300, bottom: 800 }],
      ['help-orders', { top: 150, bottom: 520 }],
      ['help-security', { top: 700, bottom: 1100 }],
    ])
    Element.prototype.getBoundingClientRect = function (this: Element): DOMRect {
      const rect = geometry.get(this.id)
      if (!rect) {
        return original.call(this)
      }
      return {
        top: rect.top,
        bottom: rect.bottom,
        left: 0,
        right: 700,
        width: 700,
        height: rect.bottom - rect.top,
        x: 0,
        y: rect.top,
        toJSON: () => ({}),
      } as DOMRect
    }
    try {
      render(<HelpContent />)
      const nav = screen.getByRole('navigation', { name: 'Разделы справки' })
      expect(within(nav).getByRole('link', { name: 'Начало работы' }).getAttribute('aria-current')).toBe('location')
      // Прокрутка вниз: start ушёл выше линии чтения, orders пересекает её, security ещё ниже.
      geometry.set('help-start', { top: -300, bottom: 60 })
      geometry.set('help-orders', { top: 50, bottom: 420 })
      geometry.set('help-security', { top: 700, bottom: 1100 })
      act(() => {
        window.dispatchEvent(new Event('scroll'))
      })
      await waitFor(() =>
        expect(within(nav).getByRole('link', { name: 'Заказы и склад' }).getAttribute('aria-current')).toBe('location'),
      )
      expect(within(nav).getByRole('link', { name: 'Начало работы' }).getAttribute('aria-current')).toBeNull()
    } finally {
      Element.prototype.getBoundingClientRect = original
    }
  })
})

describe('HelpContent v2: поиск, пустой результат и клавиатура', () => {
  it('поиск фильтрует разделы, подсвечивает совпадения и не меняет тексты', async () => {
    const user = userEvent.setup()
    render(<HelpContent />)
    const input = screen.getByLabelText('Поиск по справке')
    await user.type(input, 'сторно')
    expect(textContentOf('.hlp2-status')).toBe('Найдено 1 из 8 разделов')
    expect(screen.getByRole('heading', { level: 2, name: 'Финансы и чеки' })).toBeTruthy()
    expect(screen.queryByRole('heading', { level: 2, name: 'Начало работы' })).toBeNull()
    expect(document.getElementById('help-finance')).toBeTruthy()
    expect(document.getElementById('help-start')).toBeNull()
    expect(screen.queryByText('Справка описывает фактическое поведение')).toBeNull()
    const marks = Array.from(document.querySelectorAll('mark.hlp2-mark'))
    expect(marks.length).toBeGreaterThan(0)
    expect(marks.every((mark) => (mark.textContent ?? '').toLowerCase() === 'сторно')).toBe(true)
    expect(document.getElementById('help-finance')?.textContent).toContain(
      'Финансовый журнал, оплаты по заказу, возвраты и сторно.',
    )
  })

  it('несколько слов ищутся по «И»; «е» находит «ё» и подсвечивает исходное «ё»', async () => {
    const user = userEvent.setup()
    render(<HelpContent />)
    const input = screen.getByLabelText('Поиск по справке')
    await user.type(input, 'android клиент')
    expect(textContentOf('.hlp2-status')).toBe('Найдено 1 из 8 разделов')
    expect(screen.getByRole('heading', { level: 2, name: 'Что не реализовано' })).toBeTruthy()
    expect(screen.queryByRole('heading', { level: 2, name: 'Начало работы' })).toBeNull()

    await user.clear(input)
    await user.type(input, 'счет')
    expect(screen.getByRole('heading', { level: 2, name: 'Начало работы' })).toBeTruthy()
    const marked = Array.from(document.querySelectorAll('mark.hlp2-mark')).map((mark) => mark.textContent)
    expect(marked).toContain('счёт')
  })

  it('пустой результат: честное состояние, сброс и подсказки из реальных терминов', async () => {
    const user = userEvent.setup()
    render(<HelpContent />)
    const input = screen.getByLabelText('Поиск по справке')
    await user.type(input, 'квантовая сингулярность')
    expect(textContentOf('.hlp2-status')).toBe('Ничего не найдено')
    const state = screen.getByRole('status')
    expect(within(state).getByText('Ничего не найдено')).toBeTruthy()
    expect(within(state).getByText(/В справке нет раздела по запросу «квантовая сингулярность»/)).toBeTruthy()
    expect(screen.queryAllByRole('heading', { level: 2 })).toHaveLength(0)
    expect(screen.queryByText('Справка описывает фактическое поведение')).toBeNull()
    for (const term of HELP_SUGGESTIONS) {
      expect(within(state).getByRole('button', { name: term })).toBeTruthy()
    }

    await user.click(within(state).getByRole('button', { name: 'Авито' }))
    expect((input as HTMLInputElement).value).toBe('Авито')
    expect(textContentOf('.hlp2-status')).toBe('Найдено 1 из 8 разделов')
    expect(screen.queryByRole('status')).toBeNull()
    const visible = screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)
    expect(visible).toEqual(['Финансы и чеки'])
    expect(document.querySelectorAll('mark.hlp2-mark').length).toBeGreaterThan(0)

    await user.click(screen.getByRole('button', { name: 'Очистить поиск' }))
    expect((input as HTMLInputElement).value).toBe('')
    expect(textContentOf('.hlp2-status')).toBe('8 разделов')
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(8)
    expect(document.activeElement).toBe(input)
  })

  it('«Сбросить поиск» в пустом состоянии возвращает все разделы и фокус в поле', async () => {
    const user = userEvent.setup()
    render(<HelpContent />)
    const input = screen.getByLabelText('Поиск по справке')
    await user.type(input, 'нетакогораздела')
    const state = screen.getByRole('status')
    await user.click(within(state).getByRole('button', { name: 'Сбросить поиск' }))
    expect((input as HTMLInputElement).value).toBe('')
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(8)
    expect(document.activeElement).toBe(input)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('«/» фокусирует поиск, Escape очищает запрос; в самом поле «/» печатается как символ', async () => {
    const user = userEvent.setup()
    render(<HelpContent />)
    const input = screen.getByLabelText('Поиск по справке')
    fireEvent.keyDown(window, { key: '/' })
    expect(document.activeElement).toBe(input)
    await user.type(input, 'аудит')
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(1)
    expect(screen.getByRole('heading', { level: 2, name: 'Безопасность и аудит' })).toBeTruthy()
    await user.keyboard('{Escape}')
    expect((input as HTMLInputElement).value).toBe('')
    expect(document.activeElement).toBe(input)
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(8)
    await user.type(input, '/')
    expect((input as HTMLInputElement).value).toBe('/')
  })

  it('клик по разделу оглавления во время поиска сбрасывает поиск и прокручивает к разделу', async () => {
    const user = userEvent.setup()
    const scrollIntoView = vi.fn()
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      value: scrollIntoView,
      configurable: true,
      writable: true,
    })
    render(<HelpContent />)
    const input = screen.getByLabelText('Поиск по справке')
    await user.type(input, 'сторно')
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(1)
    const nav = screen.getByRole('navigation', { name: 'Разделы справки' })
    await user.click(within(nav).getByRole('link', { name: 'Безопасность и аудит' }))
    expect((input as HTMLInputElement).value).toBe('')
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(8)
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled())
    expect(scrollIntoView.mock.calls[0]?.[0]).toEqual({ behavior: 'smooth', block: 'start' })
    expect(window.location.hash).toBe('#help-security')
    expect(within(nav).getByRole('link', { name: 'Безопасность и аудит' }).getAttribute('aria-current')).toBe('location')
  })
})

describe('HelpContent v2: мобильное складное оглавление', () => {
  function stubMobile(): void {
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    )
  }

  it('на узком экране вместо боковой навигации — <details> с текущим разделом', async () => {
    stubMobile()
    const user = userEvent.setup()
    render(<HelpContent />)
    expect(screen.queryByRole('navigation', { name: 'Разделы справки' })).toBeNull()
    const details = document.querySelector('details.hlp2-toc--mobile') as HTMLDetailsElement | null
    expect(details).toBeTruthy()
    if (!details) return
    const summary = details.querySelector('summary') as HTMLElement
    expect(summary.textContent).toContain('Разделы')
    expect(summary.textContent).toContain('Начало работы')
    expect(details.querySelectorAll('a.hlp2-toc__link')).toHaveLength(8)
    expect(details.querySelector('a[href="#help-orders"]')?.getAttribute('href')).toBe('#help-orders')

    details.open = true
    const ordersLink = details.querySelector('a[href="#help-orders"]') as HTMLAnchorElement
    await user.click(ordersLink)
    expect(details.open).toBe(false)
    expect(summary.textContent).toContain('Заказы и склад')

    // Поиск работает и с мобильным оглавлением.
    const input = screen.getByLabelText('Поиск по справке')
    await user.type(input, 'сторно')
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(1)
    expect(summary.textContent).toContain('Финансы и чеки')
  })
})
