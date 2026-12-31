import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { StubLanding } from './pages/StubLanding'

function renderStub() {
  const onNavigate = vi.fn()
  render(<StubLanding onNavigate={onNavigate} />)
  return onNavigate
}

describe('Публичная заглушка', () => {
  it('показывает адрес, телефон, почту и часы', () => {
    renderStub()
    expect(screen.getAllByText(/Демонстрационная|Демо-магазин/i).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/\+7 000 000 00 00/).length).toBeGreaterThan(0)
    expect(screen.getByText(/contact@example\.invalid/)).toBeTruthy()

    expect(screen.getAllByText("Демо-режим").length).toBeGreaterThan(0)
  })

  it('ведёт на Авито, Яндекс Карты и 2ГИС в новой вкладке', () => {
    renderStub()

    expect(screen.getByRole('link', { name: 'Открыть каталог' })).toHaveAttribute('href', '/catalog')
    expect(screen.queryByText(/Пока — звоните/)).toBeNull()
    const avito = screen.getAllByRole('link', { name: /Авито/i })[0] as HTMLAnchorElement
    expect(avito.getAttribute('href')).toBe("#demo-contact")



    const yandex = screen.getAllByRole('link', { name: /Яндекс Карты/i })[0] as HTMLAnchorElement
    expect(yandex.getAttribute('href')).toBe("#demo-contact")

    const gis = screen.getAllByRole('link', { name: /2ГИС/i })[0] as HTMLAnchorElement
    expect(gis.getAttribute('href')).toBe("#demo-contact")

    const phone = screen.getAllByRole('link', { name: /\+7 000 000 00 00/ })[0] as HTMLAnchorElement
    expect(phone.getAttribute('href')).toBe("#demo-contact")
  })

  it('ведёт поиск по артикулу в каталог', async () => {
    const user = userEvent.setup()
    const onNavigate = renderStub()

    await user.type(screen.getByLabelText('Артикул или OEM-номер'), '0 986 494 585')
    await user.click(screen.getByRole('button', { name: 'Найти' }))
    expect(onNavigate).toHaveBeenCalledWith('/catalog/search?article=0%20986%20494%20585')

  })

  it('ведёт на ИИ-подбор по VIN или фото СТС', async () => {
    const user = userEvent.setup()
    const onNavigate = renderStub()

    const cta = screen.getByRole('link', { name: 'ИИ-подбор по VIN или фото СТС' })
    expect(cta.getAttribute('href')).toBe('/vehicle')
    expect(screen.getByRole('heading', { name: 'ИИ-подбор по VIN или фото СТС' })).toBeTruthy()
    expect(screen.getByText(/DeepSeek Flash 4\.1/)).toBeTruthy()
    await user.click(cta)
    expect(onNavigate).toHaveBeenCalledWith('/vehicle')

    // Ручная заявка менеджеру остаётся как запасной вариант.
    expect(screen.getByRole('button', { name: 'Не нашли деталь? Запросить подбор у менеджера' })).toBeTruthy()
  })

  it('не раскрывает внутренние термины CRM', () => {
    const { container } = render(<StubLanding onNavigate={() => undefined} />)
    const text = (container.textContent ?? '').toLowerCase()

    for (const word of ['crm', 'поставщик', 'закупка', 'api']) {
      expect(text).not.toContain(word)
    }
  })
})
