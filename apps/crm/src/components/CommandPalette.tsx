import * as Dialog from '@radix-ui/react-dialog'
import { useNavigate } from '@tanstack/react-router'
import { Search, X } from 'lucide-react'
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'

import { useTheme } from '../lib/theme'
import {
  buildPaletteEntries,
  filterPaletteEntries,
  normalizeSearch,
  type PaletteEntry,
  type ShellStation,
} from './shell-nav'

export interface CommandPaletteProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  stations: readonly ShellStation[]
}

interface PaletteGroup {
  key: string
  label: string
  items: { entry: PaletteEntry; index: number }[]
}

/** Подсветка совпавших слов запроса в названии (как <mark> в прототипе). */
function highlightMatch(text: string, query: string): ReactNode {
  const tokens = normalizeSearch(query).split(' ').filter((token) => token.length > 0)
  if (tokens.length === 0) {
    return text
  }
  // Длины строк совпадают: lower-case и замена «ё» не меняют число UTF-16 единиц в русских словах.
  const lower = text.toLowerCase().replace(/ё/g, 'е')
  const ranges: [number, number][] = []
  for (const token of tokens) {
    let from = 0
    while (from < lower.length) {
      const found = lower.indexOf(token, from)
      if (found === -1) {
        break
      }
      ranges.push([found, found + token.length])
      from = found + token.length
    }
  }
  if (ranges.length === 0) {
    return text
  }
  ranges.sort((a, b) => a[0] - b[0])
  const merged: [number, number][] = []
  for (const range of ranges) {
    const last = merged[merged.length - 1]
    if (last !== undefined && range[0] <= last[1]) {
      last[1] = Math.max(last[1], range[1])
    } else {
      merged.push([range[0], range[1]])
    }
  }
  const parts: ReactNode[] = []
  let cursor = 0
  merged.forEach(([start, end], rangeIndex) => {
    if (start > cursor) {
      parts.push(text.slice(cursor, start))
    }
    parts.push(<mark key={rangeIndex}>{text.slice(start, end)}</mark>)
    cursor = end
  })
  if (cursor < text.length) {
    parts.push(text.slice(cursor))
  }
  return parts
}

function groupEntries(entries: readonly PaletteEntry[]): PaletteGroup[] {
  const groups: PaletteGroup[] = []
  entries.forEach((entry, index) => {
    let group = groups.find((candidate) => candidate.key === entry.group)
    if (group === undefined) {
      group = { key: entry.group, label: entry.group, items: [] }
      groups.push(group)
    }
    group.items.push({ entry, index })
  })
  return groups
}

/**
 * Командная палитра (Ctrl+K / Cmd+K): Radix Dialog + combobox/listbox с
 * aria-activedescendant. Ищет только по реальным доступным разделам,
 * подразделам и действиям (профиль, тема); стрелки/Enter/Esc/клик.
 */
export function CommandPalette({ open, onOpenChange, stations }: CommandPaletteProps) {
  const navigate = useNavigate()
  const { setMode } = useTheme()
  const inputRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)

  const entries = useMemo(() => buildPaletteEntries(stations), [stations])
  const results = useMemo(() => filterPaletteEntries(entries, query), [entries, query])
  const groups = useMemo(() => groupEntries(results), [results])

  const safeIndex = results.length > 0 ? Math.min(activeIndex, results.length - 1) : -1
  const activeEntry = safeIndex >= 0 ? results[safeIndex] : undefined
  const activeOptionId = activeEntry !== undefined ? `cmd-option-${activeEntry.id}` : undefined

  // Глобальный Ctrl+K / Cmd+K: открыть или закрыть палитру.
  useEffect(() => {
    function onKeyDown(event: globalThis.KeyboardEvent): void {
      if (event.defaultPrevented || event.isComposing) {
        return
      }
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        onOpenChange(!open)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onOpenChange])

  // Закрыли — следующий запуск начинается с чистого запроса.
  useEffect(() => {
    if (!open) {
      setQuery('')
      setActiveIndex(0)
    }
  }, [open])

  // Активная строка всегда в зоне видимости списка.
  useEffect(() => {
    if (!open || activeOptionId === undefined) {
      return
    }
    const element = document.getElementById(activeOptionId)
    if (element !== null && typeof element.scrollIntoView === 'function') {
      element.scrollIntoView({ block: 'nearest' })
    }
  }, [open, activeOptionId])

  function changeQuery(value: string): void {
    setQuery(value)
    setActiveIndex(0)
  }

  function selectEntry(entry: PaletteEntry): void {
    onOpenChange(false)
    if (entry.kind === 'nav') {
      void navigate({ to: entry.to })
      return
    }
    switch (entry.action) {
      case 'profile':
        void navigate({ to: '/settings', search: { tab: 'profile' } })
        break
      case 'theme-light':
        setMode('light')
        break
      case 'theme-dark':
        setMode('dark')
        break
      case 'theme-auto':
        setMode('auto')
        break
    }
  }

  function handleInputKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.nativeEvent.isComposing) {
      return
    }
    if (event.key === 'ArrowDown') {
      if (results.length === 0) {
        return
      }
      event.preventDefault()
      setActiveIndex((previous) => (Math.min(previous, results.length - 1) + 1) % results.length)
    } else if (event.key === 'ArrowUp') {
      if (results.length === 0) {
        return
      }
      event.preventDefault()
      setActiveIndex((previous) => {
        const current = Math.min(previous, results.length - 1)
        return (current - 1 + results.length) % results.length
      })
    } else if (event.key === 'Home' && results.length > 0) {
      event.preventDefault()
      setActiveIndex(0)
    } else if (event.key === 'End' && results.length > 0) {
      event.preventDefault()
      setActiveIndex(results.length - 1)
    } else if (event.key === 'Enter') {
      if (activeEntry === undefined) {
        return
      }
      event.preventDefault()
      selectEntry(activeEntry)
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="ps-overlay" />
        <Dialog.Content
          className="ps-palette"
          id="cmd-palette"
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault()
            inputRef.current?.focus()
          }}
        >
          <div className="ps-palette__bar">
            <Search aria-hidden="true" className="ps-palette__icon" />
            <Dialog.Title className="ps-sr-only">Командная строка</Dialog.Title>
            <input
              ref={inputRef}
              id="cmd-input"
              className="ps-palette__input"
              type="text"
              role="combobox"
              aria-label="Поиск по разделам и действиям CRM"
              aria-expanded={results.length > 0}
              aria-controls={results.length > 0 ? 'cmd-results' : undefined}
              aria-autocomplete="list"
              aria-activedescendant={activeOptionId}
              placeholder="Найти раздел или действие CRM"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              value={query}
              onChange={(event) => changeQuery(event.target.value)}
              onKeyDown={handleInputKeyDown}
            />
            <kbd className="ps-kbd ps-palette__esc">Esc</kbd>
            <Dialog.Close asChild>
              <button
                type="button"
                className="ps-icon-btn ps-palette__close"
                aria-label="Закрыть командную строку"
              >
                <X aria-hidden="true" />
              </button>
            </Dialog.Close>
          </div>

          <div className="ps-palette__body">
            {results.length > 0 ? (
              <div
                id="cmd-results"
                role="listbox"
                aria-label="Результаты командной строки"
                className="ps-palette__results"
              >
                {groups.map((group, groupIndex) => {
                  const labelId = `cmd-group-${groupIndex}`
                  return (
                    <div
                      key={group.key}
                      className="ps-cmd-group"
                      role="group"
                      aria-labelledby={labelId}
                    >
                      <div role="presentation" className="ps-cmd-group__label" id={labelId}>
                        {group.label}
                      </div>
                      {group.items.map(({ entry, index }) => {
                        const Icon = entry.icon
                        const isActive = index === safeIndex
                        return (
                          <div
                            key={entry.id}
                            id={`cmd-option-${entry.id}`}
                            role="option"
                            aria-selected={isActive}
                            className={`ps-cmd-row${isActive ? ' is-active' : ''}`}
                            onMouseDown={(event) => event.preventDefault()}
                            onMouseMove={() => {
                              if (!isActive) {
                                setActiveIndex(index)
                              }
                            }}
                            onClick={() => selectEntry(entry)}
                          >
                            <Icon aria-hidden="true" className="ps-cmd-row__icon" />
                            <span className="ps-cmd-row__main">
                              <span className="ps-cmd-row__title">
                                {highlightMatch(entry.label, query)}
                              </span>
                              <span className="ps-cmd-row__sub">{entry.description}</span>
                            </span>
                            <span className="ps-cmd-row__enter" aria-hidden="true">
                              ↵
                            </span>
                          </div>
                        )
                      })}
                    </div>
                  )
                })}
              </div>
            ) : (
              <div className="ps-palette__empty">
                <p className="ps-palette__empty-title">Ничего не найдено</p>
                <p className="ps-palette__empty-text">
                  По запросу «{query.trim()}» нет разделов или действий. Сейчас поиск работает по
                  разделам и действиям CRM — например, «заказы», «склад» или «тёмная тема». Поиск по
                  заказам, клиентам и деталям пока не подключён.
                </p>
                <div className="ps-palette__empty-actions">
                  <button
                    type="button"
                    className="ps-btn ps-btn--secondary ps-btn--sm"
                    onClick={() => {
                      changeQuery('')
                      inputRef.current?.focus()
                    }}
                  >
                    Очистить запрос
                  </button>
                  <button
                    type="button"
                    className="ps-btn ps-btn--ghost ps-btn--sm"
                    onClick={() => {
                      onOpenChange(false)
                      void navigate({ to: '/help' })
                    }}
                  >
                    Открыть Помощь
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="ps-palette__foot">
            <span className="ps-palette__hint">
              <kbd className="ps-kbd">↑</kbd>
              <kbd className="ps-kbd">↓</kbd> выбрать
              <span className="ps-palette__dot" aria-hidden="true">
                ·
              </span>
              <kbd className="ps-kbd">↵</kbd> открыть
              <span className="ps-palette__dot" aria-hidden="true">
                ·
              </span>
              <kbd className="ps-kbd">Esc</kbd> закрыть
            </span>
            <span className="ps-palette__demo">Поиск по разделам и действиям</span>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
