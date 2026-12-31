import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from '../index'
import { Field } from './Field'
import { Input } from './Input'
import { DemoLogo, DemoMark } from './DemoLogo'
import { Status } from './Status'

afterEach(() => {
  cleanup()
})

describe('Button', () => {
  it('по умолчанию это type="button" с основным вариантом', () => {
    render(<Button>Сохранить</Button>)
    const button = screen.getByRole('button', { name: 'Сохранить' })
    expect(button.getAttribute('type')).toBe('button')
    expect(button.className).toContain('bg-accent-fill')
    expect(button.className).toContain('text-accent-fill-fg')
    expect(button.className).not.toContain('text-white')
  })

  it('вызывает обработчик и поддерживает варианты/размеры', () => {
    const onClick = vi.fn()
    render(
      <Button variant="secondary" size="sm" onClick={onClick}>
        Отмена
      </Button>,
    )
    const button = screen.getByRole('button', { name: 'Отмена' })
    expect(button.className).toContain('border-border-strong')
    expect(button.className).toContain('h-8')
    button.click()
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('во время загрузки блокируется, показывает спиннер и доступную подпись', () => {
    render(
      <Button loading loadingLabel="Входим">
        Войти
      </Button>,
    )
    const button = screen.getByRole('button') as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(button.getAttribute('aria-busy')).toBe('true')
    expect(screen.getByText('Входим')).toBeTruthy()
  })

  it('asChild отрисовывает ссылку в стилях кнопки', () => {
    render(
      <Button asChild variant="ghost">
        <a href="/orders">Заказы</a>
      </Button>,
    )
    const link = screen.getByRole('link', { name: 'Заказы' })
    expect(link.className).toContain('hover:bg-surface-2')
  })
})

describe('Input', () => {
  it('прокидывает id, placeholder и фокус', async () => {
    render(<Input id="email" placeholder="you@example.com" />)
    const input = screen.getByPlaceholderText('you@example.com')
    input.focus()
    expect(document.activeElement).toBe(input)
    expect(input.getAttribute('id')).toBe('email')
  })

  it('помечает ошибку aria-invalid и красной рамкой', () => {
    render(<Input invalid aria-label="Email" />)
    const input = screen.getByLabelText('Email')
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(input.className).toContain('border-danger')
  })
})

describe('Field', () => {
  it('связывает подпись, подсказку и поле', () => {
    render(
      <Field id="company" label="Название компании" hint="Как в документах">
        <Input />
      </Field>,
    )
    const input = screen.getByLabelText('Название компании')
    expect(input.getAttribute('id')).toBe('company')
    const hint = screen.getByText('Как в документах')
    expect(input.getAttribute('aria-describedby')).toBe(hint.getAttribute('id'))
  })

  it('показывает ошибку как alert и связывает её с полем', () => {
    render(
      <Field id="email" label="Email" error="Введите корректный email" required>
        <Input />
      </Field>,
    )
    const input = screen.getByLabelText(/Email/)
    const error = screen.getByRole('alert')
    expect(error.textContent).toBe('Введите корректный email')
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(input.getAttribute('aria-describedby')).toBe(error.getAttribute('id'))
  })
})

describe('Card', () => {
  it('собирает заголовок, описание и содержимое', () => {
    render(
      <Card>
        <CardHeader>
          <CardTitle as="h3">Обзор</CardTitle>
          <CardDescription>Сводка по компании</CardDescription>
        </CardHeader>
        <CardContent>Контент</CardContent>
      </Card>,
    )
    expect(screen.getByRole('heading', { level: 3, name: 'Обзор' })).toBeTruthy()
    expect(screen.getByText('Сводка по компании')).toBeTruthy()
    expect(screen.getByText('Контент')).toBeTruthy()
  })
})

describe('Status', () => {
  it('ошибка читается скринридером как alert', () => {
    render(<Status kind="error" title="Не удалось загрузить" description="Попробуйте ещё раз" />)
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain('Не удалось загрузить')
    expect(alert.textContent).toContain('Попробуйте ещё раз')
  })

  it('загрузка имеет понятный текст и спиннер', () => {
    render(<Status kind="loading" title="Загружаем данные" />)
    expect(screen.getByRole('status').textContent).toContain('Загружаем данные')
    expect(document.querySelector('.pulse-spinner')).toBeTruthy()
  })

  it('нет доступа — не ошибка сервера, а честное ограничение роли', () => {
    render(<Status kind="no-access" title="Нет доступа" />)
    expect(screen.getByRole('alert').textContent).toContain('Нет доступа')
  })

  it('заголовок по умолчанию — абзац, а titleAs="h1" даёт настоящий h1', () => {
    const { unmount } = render(<Status kind="empty" title="Страница не найдена" />)
    expect(screen.getByText('Страница не найдена').tagName).toBe('P')
    unmount()
    render(<Status kind="empty" titleAs="h1" title="Страница не найдена" />)
    expect(screen.getByRole('heading', { level: 1, name: 'Страница не найдена' }).tagName).toBe('H1')
  })
})

describe('Badge', () => {
  it('передаёт tone и точку-индикатор', () => {
    render(<Badge tone="warning">В разработке</Badge>)
    const badge = screen.getByText('В разработке')
    expect(badge.className).toContain('text-warning')
  })

  it('рисует точку при dot', () => {
    const { container } = render(<Badge dot>owner</Badge>)
    expect(container.querySelectorAll('span')).toHaveLength(2)
  })
})

describe('DemoLogo', () => {
  it('показывает цветной и инверсный горизонтальные логотипы «AutoParts Demo»', () => {
    const { container } = render(<DemoLogo />)
    const images = Array.from(container.querySelectorAll('img'))
    expect(images).toHaveLength(2)
    expect(images.map((image) => image.getAttribute('src'))).toEqual([
      '/brand/autopartsdemo-logo-h-color-compact.svg',
      '/brand/autopartsdemo-logo-h-inverse-compact.svg',
    ])
    for (const image of images) {
      expect(image.getAttribute('alt')).toBe('AutoParts Demo')
    }
    expect(images[0]?.className).toContain('pulse-logo-light')
    expect(images[1]?.className).toContain('pulse-logo-dark')
  })

  it('без словаря показывает квадратный знак', () => {
    const { container } = render(<DemoLogo showWordmark={false} />)
    const image = container.querySelector('img')
    expect(image?.getAttribute('src')).toBe('/brand/autopartsdemo-icon-192.svg')
    expect(image?.getAttribute('aria-hidden')).toBe('true')
    expect(image?.className).toContain('size-8')
  })

  it('знак декоративный без title и доступный с title', () => {
    const { container, rerender } = render(<DemoMark />)
    expect(container.querySelector('img')?.getAttribute('aria-hidden')).toBe('true')
    expect(container.querySelector('img')?.getAttribute('alt')).toBe('')

    rerender(<DemoMark title="AutoParts Demo" />)
    const mark = container.querySelector('img')
    expect(mark?.getAttribute('role')).toBe('img')
    expect(mark?.getAttribute('alt')).toBe('AutoParts Demo')
    expect(mark?.getAttribute('aria-hidden')).toBeNull()
  })
})
