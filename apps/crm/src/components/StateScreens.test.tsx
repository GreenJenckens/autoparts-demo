import { cleanup, render, screen } from '@testing-library/react'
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

import { ApiUnavailableScreen, FullPageLoading, NoAccessScreen, NotFoundScreen } from './StateScreens'

afterEach(() => {
  cleanup()
})

describe('StateScreens: 404 и полноэкранные состояния', () => {
  it('404: настоящий h1, ссылка «Вернуться на Смену» ведёт на /', () => {
    render(<NotFoundScreen />)

    const heading = screen.getByRole('heading', { level: 1, name: 'Страница не найдена' })
    expect(heading.tagName).toBe('H1')
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    expect(screen.getByText('Такого адреса в CRM нет. Возможно, ссылка устарела.')).toBeTruthy()

    const link = screen.getByRole('link', { name: 'Вернуться на Смену' })
    expect(link.getAttribute('href')).toBe('/')
    expect(screen.queryByText(/обзор/i)).toBeNull()
    expect(screen.queryByRole('link', { name: /обзор/i })).toBeNull()
  })

  it('шапка 404 переносит элементы и не держит дублирующий чип на мобильном', () => {
    const { container } = render(<NotFoundScreen />)
    const header = container.querySelector('header')
    expect(header).toBeTruthy()
    // На 320px логотип 1491×118 (ширина ≈241px при h=19.1px) и чип «AutoParts Demo»
    // не помещаются в одну строку: шапка переносится, чип скрыт до sm.
    expect(header?.className).toContain('flex-wrap')
    const logo = header?.querySelector('img[alt="AutoParts Demo"]') as HTMLImageElement | null
    expect(logo).toBeTruthy()
    expect(logo?.getAttribute('width')).toBe('1491')
    expect(logo?.getAttribute('height')).toBe('118')
    expect(logo?.className).toContain('max-w-full')
    const chip = header?.querySelector('span.hidden') as HTMLElement | null
    expect(chip?.textContent).toBe('AutoParts Demo')
    expect(chip?.className).toContain('hidden')
    expect(chip?.className).toContain('sm:inline-flex')
  })

  it('загрузка, недоступный API и нет доступа тоже имеют h1 и новую подпись возврата', () => {
    const { unmount } = render(<FullPageLoading />)
    expect(screen.getByRole('heading', { level: 1, name: 'Проверяем сессию…' })).toBeTruthy()
    unmount()

    const { unmount: unmountApi } = render(<ApiUnavailableScreen onRetry={() => undefined} />)
    expect(screen.getByRole('heading', { level: 1, name: 'Сервер CRM недоступен' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Повторить подключение/ })).toBeTruthy()
    unmountApi()

    render(<NoAccessScreen permission="finance:read" role="manager" />)
    expect(screen.getByRole('heading', { level: 1, name: 'Нет доступа к разделу' })).toBeTruthy()
    const link = screen.getByRole('link', { name: 'Вернуться на Смену' })
    expect(link.getAttribute('href')).toBe('/')
    expect(screen.queryByText(/обзор/i)).toBeNull()
  })
})
