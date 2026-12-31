import { Badge, Button, Field, Input, Status } from '@autopartsdemo/ui'
import { Check, Search, UserPlus, X } from 'lucide-react'
import { useEffect, useState } from 'react'

import { describeOrderError, type ClientDto } from '../../lib/orders-api'
import { useClientsQuery, useCreateClientMutation } from './queries'

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

export interface ClientPickerProps {
  value: ClientDto | null
  onChange: (client: ClientDto | null) => void
  disabled?: boolean
}

/**
 * Выбор клиента: поиск по имени/телефону, создание нового.
 * Без выбранного клиента оформить заказ нельзя — заказ хранит снимок контактов.
 */
export function ClientPicker({ value, onChange, disabled = false }: ClientPickerProps) {
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [creating, setCreating] = useState(false)
  const [form, setForm] = useState({ name: '', phone: '', email: '', note: '' })
  const [formErrors, setFormErrors] = useState<Partial<Record<'name' | 'phone' | 'email', string>>>({})

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search.trim()), 250)
    return () => window.clearTimeout(timer)
  }, [search])

  const clientsQuery = useClientsQuery(debouncedSearch, !disabled)
  const createMutation = useCreateClientMutation()

  function resetForm(): void {
    setForm({ name: '', phone: '', email: '', note: '' })
    setFormErrors({})
    createMutation.reset()
  }

  function submitClient(): void {
    const errors: typeof formErrors = {}
    if (form.name.trim().length < 2) errors.name = 'Укажите имя клиента'
    if (form.phone.trim().length < 5) errors.phone = 'Укажите телефон'
    if (form.email.trim() && !EMAIL_PATTERN.test(form.email.trim())) errors.email = 'Похоже, это не email'
    setFormErrors(errors)
    if (Object.keys(errors).length > 0) {
      return
    }
    createMutation.mutate(
      {
        name: form.name.trim(),
        phone: form.phone.trim(),
        ...(form.email.trim() ? { email: form.email.trim() } : {}),
        ...(form.note.trim() ? { note: form.note.trim() } : {}),
      },
      {
        onSuccess: (client) => {
          onChange(client)
          setCreating(false)
          setSearch('')
          resetForm()
        },
      },
    )
  }

  if (value) {
    return (
      <div className="rounded-md border border-accent/35 bg-accent-soft/40 p-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-sm font-semibold text-text">
              <Check aria-hidden="true" className="size-4 text-accent" />
              <span className="truncate">{value.name}</span>
            </p>
            <p className="mt-0.5 text-xs text-muted">
              {value.phone}
              {value.email ? ` · ${value.email}` : ''}
            </p>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onChange(null)}
            disabled={disabled}
            aria-label="Изменить клиента"
          >
            <X aria-hidden="true" />
            Изменить
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      {creating ? (
        <div className="flex flex-col gap-3 rounded-md border border-border bg-surface-2/40 p-3">
          <p className="text-sm font-semibold text-text">Новый клиент</p>
          <Field id="client-name" label="Имя" required error={formErrors.name ?? null}>
            <Input
              name="clientName"
              value={form.name}
              onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))}
              placeholder="Иван Петров"
              disabled={createMutation.isPending}
              invalid={Boolean(formErrors.name)}
            />
          </Field>
          <Field id="client-phone" label="Телефон" required error={formErrors.phone ?? null}>
            <Input
              name="clientPhone"
              inputMode="tel"
              value={form.phone}
              onChange={(event) => setForm((current) => ({ ...current, phone: event.target.value }))}
              placeholder="+7 000 000-00-02"
              disabled={createMutation.isPending}
              invalid={Boolean(formErrors.phone)}
            />
          </Field>
          <Field id="client-email" label="Email" hint="Необязательно" error={formErrors.email ?? null}>
            <Input
              name="clientEmail"
              type="email"
              value={form.email}
              onChange={(event) => setForm((current) => ({ ...current, email: event.target.value }))}
              placeholder="fixture-94@example.test"
              disabled={createMutation.isPending}
              invalid={Boolean(formErrors.email)}
            />
          </Field>
          <Field id="client-note" label="Заметка" hint="Необязательно: удобно для менеджера">
            <Input
              name="clientNote"
              value={form.note}
              onChange={(event) => setForm((current) => ({ ...current, note: event.target.value }))}
              placeholder="Например: звонить после 15:00"
              disabled={createMutation.isPending}
            />
          </Field>

          {createMutation.error ? (
            <Status kind="error" compact title="Клиент не создан" description={describeOrderError(createMutation.error)} />
          ) : null}

          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={submitClient} loading={createMutation.isPending} loadingLabel="Создаём клиента">
              Создать и выбрать
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setCreating(false)
                resetForm()
              }}
              disabled={createMutation.isPending}
            >
              Отмена
            </Button>
          </div>
        </div>
      ) : (
        <>
          <div className="relative">
            <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
            <Input
              name="clientSearch"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Найти клиента по имени или телефону"
              className="pl-9"
              disabled={disabled}
              aria-label="Поиск клиента"
            />
          </div>

          {clientsQuery.error ? (
            <Status kind="error" compact title="Клиенты недоступны" description={describeOrderError(clientsQuery.error)} />
          ) : clientsQuery.isPending ? (
            <p className="text-xs text-muted">Ищем клиентов…</p>
          ) : clientsQuery.data && clientsQuery.data.length > 0 ? (
            <ul className="flex max-h-44 flex-col gap-1 overflow-y-auto" aria-label="Найденные клиенты">
              {clientsQuery.data.slice(0, 12).map((client) => (
                <li key={client.id}>
                  <button
                    type="button"
                    onClick={() => onChange(client)}
                    disabled={disabled}
                    className="flex w-full items-center justify-between gap-2 rounded-md border border-border bg-surface px-2.5 py-2 text-left text-sm hover:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                  >
                    <span className="min-w-0">
                      <span className="block truncate font-medium text-text">{client.name}</span>
                      <span className="block truncate text-xs text-muted">{client.phone}</span>
                    </span>
                    <Badge tone="outline">выбрать</Badge>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted">
              {debouncedSearch ? 'Клиент не найден — создайте нового.' : 'Начните вводить имя или телефон.'}
            </p>
          )}

          <Button variant="secondary" size="sm" onClick={() => setCreating(true)} disabled={disabled} className="self-start">
            <UserPlus aria-hidden="true" />
            Новый клиент
          </Button>
        </>
      )}
    </div>
  )
}
