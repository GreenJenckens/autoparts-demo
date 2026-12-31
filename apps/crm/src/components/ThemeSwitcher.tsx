import { cn, type ThemeMode } from '@autopartsdemo/ui'
import { Monitor, Moon, Sun, type LucideIcon } from 'lucide-react'

import { useTheme } from '../lib/theme'

export interface ThemeOption {
  mode: ThemeMode
  /** Короткая подпись для переключателя v2. */
  label: string
  /** Полное описание режима (title и доступное имя). */
  title: string
  icon: LucideIcon
}

/** Три режима темы: подписи и иконки общие для меню пользователя и листа «Ещё». */
export const THEME_OPTIONS: readonly ThemeOption[] = [
  { mode: 'light', label: 'Светлая', title: 'Светлая тема', icon: Sun },
  { mode: 'dark', label: 'Тёмная', title: 'Тёмная тема', icon: Moon },
  { mode: 'auto', label: 'Как в системе', title: 'Авто: светлая с 07:00 до 19:00, иначе тёмная', icon: Monitor },
]

/** Подпись режима с уточнением текущего результата для «авто». */
export function themeOptionTitle(option: ThemeOption, resolved: 'light' | 'dark'): string {
  const autoState = option.mode === 'auto' ? ` (сейчас ${resolved === 'dark' ? 'тёмная' : 'светлая'})` : ''
  return `${option.title}${autoState}`
}

export interface ThemeSwitcherProps {
  className?: string
  /**
   * `compact` — прежняя компактная группа иконок (для совместимости).
   * `wide` — переключатель v2 с подписями (лист «Ещё»): три колонки, 44+ px.
   */
  variant?: 'compact' | 'wide'
}

/** Переключатель темы: три режима, состояние читается скринридером (aria-pressed). */
export function ThemeSwitcher({ className, variant = 'compact' }: ThemeSwitcherProps) {
  const { mode, resolved, setMode } = useTheme()
  const wide = variant === 'wide'

  return (
    <div
      role="group"
      aria-label="Тема оформления"
      className={cn(
        wide
          ? 'ps-theme-picker ps-theme-picker--wide'
          : 'flex shrink-0 items-center gap-0.5 rounded-pill border border-border bg-surface-2 p-0.5',
        className,
      )}
    >
      {THEME_OPTIONS.map((option) => {
        const active = mode === option.mode
        const Icon = option.icon
        const title = themeOptionTitle(option, resolved)
        return (
          <button
            key={option.mode}
            type="button"
            title={title}
            aria-label={title}
            aria-pressed={active}
            onClick={() => setMode(option.mode)}
            className={
              wide
                ? 'ps-theme-picker__btn'
                : cn(
                    'grid size-8 place-items-center rounded-pill transition-colors duration-150 motion-reduce:transition-none',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-1 focus-visible:ring-offset-bg',
                    active ? 'bg-surface text-accent shadow-soft' : 'text-muted hover:text-text',
                  )
            }
          >
            <Icon aria-hidden="true" className={wide ? undefined : 'size-4'} />
            {wide ? <span>{option.label}</span> : null}
          </button>
        )
      })}
    </div>
  )
}
