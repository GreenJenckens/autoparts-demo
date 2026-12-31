import {
  THEME_STORAGE_KEY,
  applyTheme,
  isThemeMode,
  readStoredTheme,
  resolveTheme,
  type ResolvedTheme,
  type ThemeMode,
} from '@autopartsdemo/ui'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'

interface ThemeContextValue {
  mode: ThemeMode
  resolved: ResolvedTheme
  setMode: (mode: ThemeMode) => void
}

const ThemeContext = createContext<ThemeContextValue | null>(null)

function currentResolved(mode: ThemeMode): ResolvedTheme {
  return resolveTheme(mode, new Date().getHours())
}

function syncDocumentMeta(theme: ResolvedTheme): void {
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) {
    meta.setAttribute('content', theme === 'dark' ? '#0c1413' : '#eef0e8')
  }
}

/**
 * Провайдер темы: режим light | dark | auto, хранение в localStorage,
 * пересчёт «авто» по времени (07:00–19:00) без мигания при загрузке.
 * Начальное значение ставит inline-скрипт в index.html; провайдер только
 * подтверждает его и синхронизирует React-состояние с DOM.
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const [mode, setModeState] = useState<ThemeMode>(() => readStoredTheme() ?? 'auto')
  const [resolved, setResolved] = useState<ResolvedTheme>(() => currentResolved(readStoredTheme() ?? 'auto'))

  const setMode = useCallback((next: ThemeMode) => {
    setModeState(next)
    setResolved(applyTheme(next))
    syncDocumentMeta(currentResolved(next))
  }, [])

  // Применяем тему на монтировании (повторяет inline-скрипт, не создаёт вспышку).
  useEffect(() => {
    const theme = applyTheme(mode)
    setResolved(theme)
    syncDocumentMeta(theme)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- применяем только при смене режима
  }, [mode])

  // В режиме «авто» тема меняется сама на границе 07:00/19:00 и при возврате вкладки.
  useEffect(() => {
    if (mode !== 'auto') {
      return
    }
    const tick = () => {
      const theme = applyTheme('auto')
      setResolved(theme)
      syncDocumentMeta(theme)
    }
    const interval = window.setInterval(tick, 60_000)
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        tick()
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [mode])

  // Синхронизация выбора между вкладками.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== THEME_STORAGE_KEY || !isThemeMode(event.newValue)) {
        return
      }
      setModeState(event.newValue)
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  const value = useMemo<ThemeContextValue>(() => ({ mode, resolved, setMode }), [mode, resolved, setMode])

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}

export function useTheme(): ThemeContextValue {
  const value = useContext(ThemeContext)
  if (!value) {
    throw new Error('useTheme должен вызываться внутри ThemeProvider')
  }
  return value
}
