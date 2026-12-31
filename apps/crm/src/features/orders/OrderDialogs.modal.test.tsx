import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Button } from '@autopartsdemo/ui'
import { useState } from 'react'

import { Modal } from './OrderDialogs'

afterEach(() => cleanup())

function Harness({ dismissible = true, onClose = () => undefined }: { dismissible?: boolean; onClose?: () => void }) {
  const [open, setOpen] = useState(false)
  return (
    <div>
      <Button
        onClick={() => setOpen(true)}
        data-testid="opener"
      >
        Открыть окно
      </Button>
      <Modal
        open={open}
        onOpenChange={(next) => {
          if (!next) onClose()
          setOpen(next)
        }}
        dismissible={dismissible}
        title="Тестовое окно"
        footer={<Button onClick={() => setOpen(false)}>Закрыть</Button>}
      >
        <p>Содержимое</p>
      </Modal>
    </div>
  )
}

describe('Modal: фокус и pending-закрытие', () => {
  it('Escape закрывает и возвращает фокус на кнопку-открыватель', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const opener = screen.getByRole('button', { name: 'Открыть окно' })
    await user.click(opener)
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toBeTruthy()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(document.activeElement).toBe(opener)
  })

  it('pending: dismissible=false не закрывается Escape, крестик disabled', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(<Harness dismissible={false} onClose={onClose} />)
    await user.click(screen.getByRole('button', { name: 'Открыть окно' }))
    await screen.findByRole('dialog')
    await user.keyboard('{Escape}')
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(onClose).not.toHaveBeenCalled()
    const closeIconButtons = screen.getAllByRole('button', { name: 'Закрыть' })
    expect((closeIconButtons[0] as HTMLButtonElement).disabled).toBe(true)
  })
})
