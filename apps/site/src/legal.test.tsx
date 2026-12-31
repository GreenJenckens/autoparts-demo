import { render, screen, cleanup } from '@testing-library/react'
import { describe, it, expect, afterEach } from 'vitest'
import { PrivacyPage, OfferPage } from './pages/LegalPage'

afterEach(cleanup)
describe('local demo legal pages', () => {
  it('identifies the example as fictional, not a real privacy policy', () => {
    render(<PrivacyPage />)
    expect(screen.getByText('Демонстрационная версия AutoParts Demo.')).toBeTruthy()
    expect(screen.getByText(/Не вводите реальные/)).toBeTruthy()
  })
  it('does not represent a commercial offer', () => {
    render(<OfferPage />)
    expect(screen.getByText(/нет действующего продавца/i)).toBeTruthy()
  })
})
