import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  DAY_END_HOUR,
  DAY_START_HOUR,
  THEME_STORAGE_KEY,
  applyTheme,
  getCurrentHour,
  initTheme,
  isThemeMode,
  readStoredTheme,
  resolveTheme,
  writeStoredTheme,
} from './theme'

function memoryStorage(initial: Record<string, string> = {}): Storage {
  const data = new Map(Object.entries(initial))
  return {
    get length() {
      return data.size
    },
    clear: () => data.clear(),
    getItem: (key: string) => (data.has(key) ? (data.get(key) as string) : null),
    key: (index: number) => Array.from(data.keys())[index] ?? null,
    removeItem: (key: string) => void data.delete(key),
    setItem: (key: string, value: string) => void data.set(key, value),
  }
}

describe('resolveTheme', () => {
  it('явная светлая тема не зависит от часа', () => {
    expect(resolveTheme('light', 22)).toBe('light')
    expect(resolveTheme('light', 3)).toBe('light')
  })

  it('явная тёмная тема не зависит от часа', () => {
    expect(resolveTheme('dark', 8)).toBe('dark')
    expect(resolveTheme('dark', 12)).toBe('dark')
  })

  it('авто: днём светлая, ночью тёмная', () => {
    expect(resolveTheme('auto', 8)).toBe('light')
    expect(resolveTheme('auto', 12)).toBe('light')
    expect(resolveTheme('auto', 18)).toBe('light')
    expect(resolveTheme('auto', 22)).toBe('dark')
    expect(resolveTheme('auto', 3)).toBe('dark')
  })

  it('границы авто-режима: 07:00 включительно светлая, 19:00 уже тёмная', () => {
    expect(resolveTheme('auto', DAY_START_HOUR)).toBe('light')
    expect(resolveTheme('auto', DAY_END_HOUR)).toBe('dark')
    expect(resolveTheme('auto', DAY_END_HOUR - 1)).toBe('light')
    expect(resolveTheme('auto', DAY_START_HOUR - 1)).toBe('dark')
  })

  it('некорректный час не ломает расчёт', () => {
    expect(resolveTheme('auto', Number.NaN)).toBe('dark')
    expect(resolveTheme('auto', -1)).toBe('dark')
    expect(resolveTheme('auto', 24)).toBe('dark')
    expect(resolveTheme('auto', 30)).toBe('dark')
  })
})

describe('getCurrentHour / isThemeMode', () => {
  it('берёт локальный час из даты', () => {
    expect(getCurrentHour(new Date(2026, 10, 5, 9, 30))).toBe(9)
    expect(getCurrentHour(new Date(2026, 10, 5, 21, 5))).toBe(21)
  })

  it('распознаёт только три режима', () => {
    expect(isThemeMode('light')).toBe(true)
    expect(isThemeMode('dark')).toBe(true)
    expect(isThemeMode('auto')).toBe(true)
    expect(isThemeMode('system')).toBe(false)
    expect(isThemeMode(null)).toBe(false)
    expect(isThemeMode(undefined)).toBe(false)
  })
})

describe('хранилище', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('по умолчанию ничего нет', () => {
    expect(readStoredTheme()).toBeNull()
  })

  it('читает и пишет валидный режим', () => {
    writeStoredTheme('auto')
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('auto')
    expect(readStoredTheme()).toBe('auto')
  })

  it('игнорирует неизвестное значение', () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, 'neon')
    expect(readStoredTheme()).toBeNull()
  })

  it('работает без хранилища и не бросает при его ошибках', () => {
    expect(readStoredTheme(null)).toBeNull()
    expect(() => writeStoredTheme('dark', null)).not.toThrow()

    const broken = memoryStorage()
    vi.spyOn(broken, 'getItem').mockImplementation(() => {
      throw new Error('storage disabled')
    })
    expect(readStoredTheme(broken)).toBeNull()
    expect(() => writeStoredTheme('dark', broken)).not.toThrow()
  })
})

describe('applyTheme', () => {
  beforeEach(() => {
    window.localStorage.clear()
    delete document.documentElement.dataset['theme']
    document.documentElement.style.colorScheme = ''
  })

  it('ставит data-theme и color-scheme на <html> и сохраняет выбор', () => {
    const resolved = applyTheme('dark')
    expect(resolved).toBe('dark')
    expect(document.documentElement.dataset['theme']).toBe('dark')
    expect(document.documentElement.style.colorScheme).toBe('dark')
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')
  })

  it('auto в дневное время показывает светлую тему', () => {
    expect(applyTheme('auto', { hour: 9 })).toBe('light')
    expect(document.documentElement.dataset['theme']).toBe('light')
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('auto')
  })

  it('auto ночью показывает тёмную тему', () => {
    expect(applyTheme('auto', { hour: 23 })).toBe('dark')
    expect(document.documentElement.dataset['theme']).toBe('dark')
  })

  it('не сохраняет выбор при persist: false', () => {
    applyTheme('dark', { persist: false })
    expect(document.documentElement.dataset['theme']).toBe('dark')
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBeNull()
  })

  it('поддерживает произвольный корень и хранилище (для тестов и встраивания)', () => {
    const root = document.createElement('div')
    const storage = memoryStorage()
    const resolved = applyTheme('dark', { root, storage })
    expect(resolved).toBe('dark')
    expect(root.dataset['theme']).toBe('dark')
    expect(storage.getItem(THEME_STORAGE_KEY)).toBe('dark')
  })
})

describe('initTheme', () => {
  beforeEach(() => {
    window.localStorage.clear()
    delete document.documentElement.dataset['theme']
  })

  it('восстанавливает сохранённый режим', () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, 'dark')
    expect(initTheme({ hour: 10 })).toBe('dark')
    expect(document.documentElement.dataset['theme']).toBe('dark')
  })

  it('без сохранённого выбора включает auto', () => {
    expect(initTheme({ hour: 10 })).toBe('light')
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('auto')
  })
})
