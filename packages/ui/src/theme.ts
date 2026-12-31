/**
 * Темы «Демоа»: light | dark | auto.
 *
 * - `light` / `dark` — явный выбор пользователя;
 * - `auto` — светлая с 07:00 до 19:00 (по локальному времени), иначе тёмная.
 *
 * Выбор хранится в localStorage (ключ `autoparts-demo.invalid`), а на `<html>` ставится
 * атрибут `data-theme`, по которому CSS-токены переключают палитру.
 *
 * Важно: тот же расчёт дублируется крошечным inline-скриптом в `index.html`,
 * чтобы тема применилась до первой отрисовки (без мигания). При изменении
 * правил 07:00–19:00 правьте оба места (theme.ts и inline-скрипт).
 */

export type ThemeMode = 'light' | 'dark' | 'auto'
export type ResolvedTheme = 'light' | 'dark'

export const THEME_STORAGE_KEY = 'autoparts-demo.invalid'

/** Час, с которого в режиме «авто» включается светлая тема (включительно). */
export const DAY_START_HOUR = 7
/** Час, с которого в режиме «авто» включается тёмная тема (включительно). */
export const DAY_END_HOUR = 19

export const THEME_MODES: readonly ThemeMode[] = ['light', 'dark', 'auto'] as const

export function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'light' || value === 'dark' || value === 'auto'
}

/**
 * Разрешает тему: `auto` — светлая с 07:00 до 19:00, иначе тёмная.
 * Некорректный час трактуется как 00:00 (тёмная), чтобы не «прыгать» в светлую.
 */
export function resolveTheme(mode: ThemeMode, hour: number): ResolvedTheme {
  if (mode === 'light' || mode === 'dark') {
    return mode
  }
  if (!Number.isFinite(hour)) {
    return 'dark'
  }
  const normalizedHour = ((Math.trunc(hour) % 24) + 24) % 24
  return normalizedHour >= DAY_START_HOUR && normalizedHour < DAY_END_HOUR ? 'light' : 'dark'
}

export function getCurrentHour(now: Date = new Date()): number {
  return now.getHours()
}

function safeStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return null
    }
    return window.localStorage
  } catch {
    // Приватный режим/запрет хранилища — тема просто не запоминается.
    return null
  }
}

/** Читает сохранённый выбор. Неизвестные значения игнорируются. */
export function readStoredTheme(storage: Storage | null = safeStorage()): ThemeMode | null {
  if (!storage) {
    return null
  }
  try {
    const value = storage.getItem(THEME_STORAGE_KEY)
    return isThemeMode(value) ? value : null
  } catch {
    return null
  }
}

/** Сохраняет выбор темы; ошибки хранилища не ломают интерфейс. */
export function writeStoredTheme(mode: ThemeMode, storage: Storage | null = safeStorage()): void {
  if (!storage) {
    return
  }
  try {
    storage.setItem(THEME_STORAGE_KEY, mode)
  } catch {
    // Игнорируем: тема продолжит работать «на текущей вкладке».
  }
}

export interface ApplyThemeOptions {
  /** Час для расчёта `auto`. По умолчанию — текущий локальный. */
  hour?: number
  /** Сохранять ли выбор в localStorage. По умолчанию да. */
  persist?: boolean
  /** Корневой элемент (для тестов и встраивания). По умолчанию <html>. */
  root?: HTMLElement | null
  /** Хранилище (для тестов). */
  storage?: Storage | null
  /** Текущая дата для расчёта `auto` (для тестов). */
  now?: Date
}

/**
 * Применяет режим темы: выставляет `data-theme` и `color-scheme` на корне,
 * при необходимости сохраняет выбор. Возвращает фактически показанную тему.
 */
export function applyTheme(mode: ThemeMode, options: ApplyThemeOptions = {}): ResolvedTheme {
  const { persist = true, root, storage, now } = options
  const hour = options.hour ?? (now ? now.getHours() : getCurrentHour())
  const resolved = resolveTheme(mode, hour)

  if (persist) {
    writeStoredTheme(mode, storage === undefined ? safeStorage() : storage)
  }

  const target = root === undefined ? (typeof document === 'undefined' ? null : document.documentElement) : root
  if (target) {
    target.dataset['theme'] = resolved
    target.style.colorScheme = resolved
  }

  return resolved
}

/**
 * Инициализация при загрузке страницы: сохранённый выбор или `auto`.
 * Вызывается провайдером темы и повторяет inline-скрипт из index.html.
 */
export function initTheme(options: Omit<ApplyThemeOptions, 'persist'> = {}): ResolvedTheme {
  const stored = readStoredTheme(options.storage === undefined ? safeStorage() : options.storage)
  return applyTheme(stored ?? 'auto', options)
}
