import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'

afterEach(() => {
  cleanup()
})

// jsdom не реализует scrollTo; App прокручивает страницу при смене маршрута.
window.scrollTo = (() => undefined) as typeof window.scrollTo
