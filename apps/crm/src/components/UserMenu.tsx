import { isThemeMode } from '@autopartsdemo/ui'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { Link, useNavigate } from '@tanstack/react-router'
import { Check, ChevronDown, HelpCircle, LogOut, UserRound } from 'lucide-react'
import { useState } from 'react'

import { describeApiError } from '../lib/api'
import { initials } from '../lib/format'
import { ROLE_LABELS } from '../lib/rbac'
import { logoutSession, useSession } from '../lib/session'
import { useTheme } from '../lib/theme'
import { THEME_OPTIONS } from './ThemeSwitcher'

/**
 * Меню пользователя в тёмной мачте v2: аватар, имя и роль в триггере;
 * в выпадающем меню — профиль, помощь, выбор темы (как в прототипе),
 * выход. Роли/названия пунктов сохранены для сквозных тестов:
 * кнопка «Меню пользователя: …» и menuitem «Выйти».
 */
export function UserMenu() {
  const session = useSession()
  const navigate = useNavigate()
  const { mode, setMode } = useTheme()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (session.status !== 'authenticated') {
    return null
  }

  const { user, company } = session

  async function handleLogout(): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      await logoutSession()
      await navigate({ to: '/login', replace: true })
    } catch (logoutError) {
      // Сервер не подтвердил выход — не делаем вид, что вышли.
      setError(describeApiError(logoutError))
      setBusy(false)
    }
  }

  return (
    <DropdownMenu.Root
      onOpenChange={(open) => {
        if (!open) {
          setError(null)
        }
      }}
    >
      <DropdownMenu.Trigger asChild>
        <button type="button" aria-label={`Меню пользователя: ${user.name} ${ROLE_LABELS[user.role]}`} className="ps-user-trigger">
          <span aria-hidden="true" className="ps-avatar">
            {initials(user.name)}
          </span>
          <span className="ps-user-trigger__text">
            <span className="ps-user-trigger__name">{user.name}</span>
            <span className="ps-user-trigger__role">{ROLE_LABELS[user.role]}</span>
          </span>
          <ChevronDown aria-hidden="true" className="ps-user-trigger__chevron" />
        </button>
      </DropdownMenu.Trigger>

      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={8}
          collisionPadding={12}
          className="ps-menu ps-user-menu"
          aria-label={`Меню пользователя: ${user.name}`}
        >
          <div className="ps-user-menu__head">
            <span aria-hidden="true" className="ps-avatar ps-avatar--md">
              {initials(user.name)}
            </span>
            <div className="ps-user-menu__id">
              <p className="ps-user-menu__name">{user.name}</p>
              <p className="ps-user-menu__email">{user.email}</p>
              <p className="ps-user-menu__role">
                {ROLE_LABELS[user.role]} · {company.name}
              </p>
            </div>
          </div>

          <div className="ps-menu__sep" role="separator" />

          <DropdownMenu.Item asChild>
            <Link to="/settings" search={{ tab: 'profile' }} className="ps-menu__item">
              <UserRound aria-hidden="true" />
              <span className="ps-menu__item-text">Профиль и доступ</span>
            </Link>
          </DropdownMenu.Item>
          <DropdownMenu.Item asChild>
            <Link to="/help" className="ps-menu__item">
              <HelpCircle aria-hidden="true" />
              <span className="ps-menu__item-text">Помощь</span>
            </Link>
          </DropdownMenu.Item>

          <div className="ps-menu__sep" role="separator" />

          <DropdownMenu.Label className="ps-menu__label">Тема</DropdownMenu.Label>
          <DropdownMenu.RadioGroup
            value={mode}
            onValueChange={(value) => {
              if (isThemeMode(value)) {
                setMode(value)
              }
            }}
            className="ps-theme-picker ps-theme-picker--menu"
          >
            {THEME_OPTIONS.map((option) => {
              const Icon = option.icon
              return (
                <DropdownMenu.RadioItem
                  key={option.mode}
                  value={option.mode}
                  className="ps-menu__item ps-menu__item--radio"
                  title={option.title}
                >
                  <Icon aria-hidden="true" />
                  <span className="ps-menu__item-text">{option.label}</span>
                  <DropdownMenu.ItemIndicator className="ps-menu__check" asChild>
                    <Check aria-hidden="true" />
                  </DropdownMenu.ItemIndicator>
                </DropdownMenu.RadioItem>
              )
            })}
          </DropdownMenu.RadioGroup>

          <div className="ps-menu__sep" role="separator" />

          {error ? (
            <p role="alert" className="ps-menu__error">
              {error}
            </p>
          ) : null}

          <DropdownMenu.Item
            disabled={busy}
            onSelect={(event) => {
              event.preventDefault()
              void handleLogout()
            }}
            className="ps-menu__item ps-menu__item--quiet"
          >
            <LogOut aria-hidden="true" />
            <span className="ps-menu__item-text">{busy ? 'Выходим…' : 'Выйти'}</span>
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
