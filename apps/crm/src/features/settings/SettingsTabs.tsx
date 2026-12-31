import { useEffect, useRef } from 'react'

import { handleTabKeyDown } from '../../components/tabs-nav'

import type { SettingsTabId, SettingsTabView } from '../../lib/settings-model'

export interface SettingsTabsProps {
  tabs: readonly SettingsTabView[]
  active: SettingsTabId
  onChange: (tab: SettingsTabId) => void
}

/**
 * Полоса вкладок настроек в языке v2: underline-табы с roving tabindex поверх
 * реальных вкладок, отфильтрованных по правам. На узких экранах полоса
 * прокручивается по горизонтали (сама, не документ) и подводит активную вкладку
 * в видимую область; клавиатура (стрелки/Home/End) работает как раньше.
 */
export function SettingsTabs({ tabs, active, onChange }: SettingsTabsProps) {
  const refs = useRef<Array<HTMLButtonElement | null>>([])
  const listRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const list = listRef.current
    if (!list) return
    const selected = list.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')
    if (!selected) return
    // Прокручиваем только полосу вкладок; scrollIntoView двигал бы и страницу.
    if (typeof list.scrollTo === 'function' && list.scrollWidth > list.clientWidth + 1) {
      const left = selected.offsetLeft - (list.clientWidth - selected.offsetWidth) / 2
      list.scrollTo({ left: Math.max(0, left), behavior: 'auto' })
    }
  }, [active, tabs.length])

  return (
    <div className="set2-tabsbar">
      <div ref={listRef} role="tablist" aria-label="Разделы настроек" className="set2-tabs">
        {tabs.map((tab, index) => {
          const selected = tab.id === active
          return (
            <button
              key={tab.id}
              ref={(node) => {
                refs.current[index] = node
              }}
              type="button"
              role="tab"
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              id={`settings-tab-${tab.id}`}
              aria-controls={`settings-panel-${tab.id}`}
              onClick={() => onChange(tab.id)}
              onKeyDown={(event) =>
                handleTabKeyDown(
                  event,
                  index,
                  tabs.length,
                  (nextIndex) => {
                    const nextTab = tabs[nextIndex]
                    if (nextTab) onChange(nextTab.id)
                  },
                  refs,
                )
              }
              className={`set2-tab${selected ? ' is-active' : ''}`}
            >
              {tab.label}
            </button>
          )
        })}
      </div>
    </div>
  )
}
