import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MailboxTimeItemSettingsEditor } from '../mailbox-time-item-settings-editor'
import { defaultMailboxTimeItemSettings, loadMailboxTimeItemTargets } from '@/pages/mailbox-time-item'

vi.mock('@/pages/mailbox-time-item', async () => ({
  ...(await vi.importActual('@/pages/mailbox-time-item')),
  loadMailboxTimeItemTargets: vi.fn(),
}))

function Harness() {
  const [value, setValue] = useState(defaultMailboxTimeItemSettings)
  return <>
    <MailboxTimeItemSettingsEditor value={value} onChange={setValue} />
    <output data-testid="settings">{JSON.stringify(value)}</output>
  </>
}

describe('tag Time Item settings', () => {
  afterEach(cleanup)
  beforeEach(() => {
    vi.mocked(loadMailboxTimeItemTargets).mockReset()
    vi.mocked(loadMailboxTimeItemTargets).mockResolvedValue({
      modeId: 'work', modeName: 'Work',
      categories: [{ id: 'reports', mode_id: 'work', label: 'Reports' }],
    })
  })

  it('supports enabling, changing duration, selecting categories and entering AI guidance', async () => {
    render(<Harness />)
    expect(screen.queryByLabelText('Duration (minutes)')).toBeNull()
    fireEvent.click(screen.getByRole('switch', { name: 'Enable Time Item quick button' }))
    fireEvent.change(screen.getByLabelText('Duration (minutes)'), { target: { value: '45' } })
    fireEvent.click(await screen.findByLabelText('Reports'))
    fireEvent.click(screen.getByRole('switch', { name: 'Generate Time Item description with AI' }))
    fireEvent.change(screen.getByLabelText('Description prompt'), { target: { value: 'Extract next steps.' } })
    expect(JSON.parse(screen.getByTestId('settings').textContent!)).toEqual({
      enabled: true, duration_minutes: 45, category_ids: ['reports'],
      generate_description: true, prompt: 'Extract next steps.',
    })
  })

  it('shows category loading failures and supports retry without losing edits', async () => {
    vi.mocked(loadMailboxTimeItemTargets).mockRejectedValueOnce(new Error('Categories unavailable'))
    render(<Harness />)
    fireEvent.click(screen.getByRole('switch', { name: 'Enable Time Item quick button' }))
    fireEvent.change(screen.getByLabelText('Duration (minutes)'), { target: { value: '60' } })
    expect((await screen.findByRole('alert')).textContent).toContain('Categories unavailable')
    fireEvent.click(screen.getByRole('button', { name: 'Retry categories' }))
    await screen.findByLabelText('Reports')
    expect((screen.getByLabelText('Duration (minutes)') as HTMLInputElement).value).toBe('60')
  })
})
