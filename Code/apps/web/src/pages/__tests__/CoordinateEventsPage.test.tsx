import '@testing-library/jest-dom/vitest'
import type { ReactNode } from 'react'
import { render, screen, fireEvent, act, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import CoordinateEventsPage from '../CoordinateEventsPage'
import { apiClient } from '../../lib/api-client'
import { MOBILE_NAVIGATION_PANEL_DISMISS_EVENT } from '../../hooks/use-mobile-navigation-panel-dismiss'
import { OVERLAY_BASE_Z, OVERLAY_SCRIM } from '../../lib/overlay-layers'
import type { MarkdownComposerProps } from '../time-management-markdown-composer'

const { showToast } = vi.hoisted(() => ({ showToast: vi.fn() }))

vi.mock('../../lib/api-client', () => ({
  apiClient: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  },
  dedupedGet: (url: string) => apiClient.get(url),
}))

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'user-1', email: 'user@example.com' },
    isAuthenticated: true,
    isLoading: false,
  }),
}))

vi.mock('../../components/Toast', () => ({
  useToast: () => ({
    showToast,
  }),
}))

vi.mock('../../components/TimezoneSelector', () => ({
  default: () => <div data-testid="timezone-selector" />,
}))

vi.mock('../../components/lazy-time-management-editor', () => ({
  MarkdownComposer: ({ value, onChange, readOnly, toolbarExtra }: MarkdownComposerProps) => (
    <div>
      {toolbarExtra}
      <textarea aria-label="Event description" value={value} readOnly={readOnly} onChange={event => onChange(event.target.value)} />
    </div>
  ),
}))

vi.mock('../../lib/use-timezones', () => ({
  useTimezones: () => ({
    primary: 'UTC',
    additional: [],
    all: ['UTC'],
    setPrimary: vi.fn(),
    addTimezone: vi.fn(),
    removeTimezone: vi.fn(),
    replaceTimezone: vi.fn(),
    canAddMore: false,
    getEntry: vi.fn(),
  }),
}))

vi.mock('../../contexts/LayoutContext', () => ({
  LeftPanelPortal: ({ children }: { children: ReactNode }) => <>{children}</>,
}))

type UserEventRecord = {
  id: string
  user_id: string
  source_type: 'manual' | 'google_oauth'
  source_id: string | null
  external_event_id: string | null
  title: string
  description: string | null
  meeting_link: string | null
  location: string | null
  start_time: string
  end_time: string
  is_public: boolean
  recurrence_rule?: unknown
  created_at: string
  updated_at: string
}

function makeEvent(overrides: Partial<UserEventRecord>): UserEventRecord {
  return {
    id: 'event-default',
    user_id: 'user-1',
    source_type: 'manual',
    source_id: null,
    external_event_id: null,
    title: 'Secret Swarm event title',
    description: null,
    meeting_link: null,
    location: null,
    start_time: '2026-06-10T10:00:00Z',
    end_time: '2026-06-10T11:00:00Z',
    is_public: false,
    created_at: '2026-06-01T00:00:00Z',
    updated_at: '2026-06-01T00:00:00Z',
    ...overrides,
  }
}

async function flushPage() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await vi.advanceTimersByTimeAsync(600)
  })
}

describe('CoordinateEventsPage network filters', { timeout: 20000 }, () => {
  const mainEventTitle = 'Secret Swarm planning session'
  const teamEventTitle = 'Team sync event'

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-10T12:00:00Z'))
    window.HTMLElement.prototype.scrollIntoView = vi.fn()
    window.localStorage.clear()

    vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
      if (url === '/api/time-management/modes') {
        return { data: { activeModeId: 'mode-main', modes: [{ id: 'mode-main', name: 'Main' }] } }
      }
      if (url === '/api/user-events') {
        return {
          data: {
            events: [
              makeEvent({
                id: 'main-event',
                title: 'Secret Swarm planning session',
              }),
              makeEvent({
                id: 'team-event',
                source_type: 'google_oauth',
                source_id: 'calendar-1',
                title: 'Team sync event',
                start_time: '2026-06-10T13:00:00Z',
                end_time: '2026-06-10T14:00:00Z',
              }),
            ],
          },
        }
      }

      if (url === '/api/calendar-sources') {
        return {
          data: {
            sources: [
              {
                id: 'calendar-1',
                source_type: 'google_oauth',
                google_email: 'team@example.com',
                public_url: null,
                display_name: 'Team Calendar',
                color: '#3B82F6',
                is_active: true,
              },
            ],
          },
        }
      }

      if (url === '/api/calendar-subscriptions') {
        return { data: { subscriptions: [] } }
      }

      if (url === '/api/calendar-subscriptions/meetings') {
        return { data: { meetings: [] } }
      }

      if (url === '/api/user-events/sync-prefs') {
        return { data: { prefs: [] } }
      }

      throw new Error(`Unexpected GET ${url}`)
    })

    vi.mocked(apiClient.post).mockResolvedValue({ data: {} })
    vi.mocked(apiClient.put).mockResolvedValue({ data: {} })
    vi.mocked(apiClient.delete).mockResolvedValue({ data: {} })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.clearAllMocks()
  })

  const cell = (container: HTMLElement, date: string, time: string) => {
    const element = container.querySelector<HTMLElement>(`[data-event-cell="${date}_${time}"]`)
    if (!element) throw new Error(`Missing cell ${date} ${time}`)
    return element
  }

  it('keeps an imported Discord series visible in later weeks when a newer single copy shares its first day', async () => {
    window.localStorage.setItem('coordinateEventsNetworkFilterModes', JSON.stringify({ 'Secret Swarm': 'all' }))
    const originalGet = vi.mocked(apiClient.get).getMockImplementation()
    vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
      if (url === '/api/user-events') return { data: { events: [
        makeEvent({ id: 'discord-series', title: 'Discord weekly', external_event_id: 'discord:server:event',
          source_id: 'mode-main', recurrence_rule: { type: 'custom', unit: 'week', interval: 1, weekDays: [2] } }),
        makeEvent({ id: 'synced-single', title: 'Discord weekly', source_type: 'google_oauth',
          source_id: 'calendar-1', updated_at: '2026-06-02T00:00:00Z' }),
      ] } }
      if (!originalGet) throw new Error('Missing API mock')
      return originalGet(url)
    })
    await act(async () => { render(<MemoryRouter><CoordinateEventsPage /></MemoryRouter>) })
    await flushPage()
    fireEvent.click(screen.getByRole('button', { name: 'Next week' }))
    await flushPage()
    expect(screen.getByTitle('Discord weekly (recurring)')).toBeInTheDocument()
  })

  it('shows available calendar destinations in order with Discord directly accessible', async () => {
    await act(async () => {
      render(<MemoryRouter><CoordinateEventsPage /></MemoryRouter>)
    })
    await flushPage()
    fireEvent.click(screen.getByTitle(teamEventTitle))
    const dialog = screen.getByRole('dialog', { name: teamEventTitle })
    const actions = within(dialog).getByText('Add to').nextElementSibling
    expect(actions).not.toBeNull()
    expect(within(actions as HTMLElement).getAllByRole('button').map(button => button.textContent)).toEqual([
      'Google', 'Discord', '.ics',
    ])
    expect(within(actions as HTMLElement).getByRole('link', { name: /Outlook/ })).toBeInTheDocument()
    expect(Array.from(actions!.children).map(element => element.textContent)).toEqual([
      'Google', 'Outlook', 'Discord', '.ics',
    ])
  })

  it('lists enabled Discord calendars, selects the requested server, and retains disabled sync preferences', async () => {
    const activeGuildId = '123456789012345678'
    const fallback = vi.mocked(apiClient.get).getMockImplementation()
    vi.mocked(apiClient.get).mockImplementation(async (url, config) => {
      if (url === '/api/calendar-sources') return { data: { sources: [
        { id: 'active-discord', source_type: 'discord_events', discord_guild_id: activeGuildId, display_name: 'Enabled Discord', color: '#123456', is_active: true },
        { id: 'disabled-discord', source_type: 'discord_events', discord_guild_id: '223456789012345678', display_name: 'Disabled Discord', color: '#123456', is_active: false },
      ] } }
      if (url === '/api/user-events/sync-prefs') return { data: { prefs: [
        { source_type: 'discord_events', source_id: 'disabled-discord', range_months: 12, auto_publish_new: false },
      ] } }
      if (url === '/api/discord/integration') return { data: { integration: { bot_verified: true, discord_username: 'member' } } }
      if (url === '/api/discord/events/calendar-settings') return { data: { defaultDurationMinutes: 60 } }
      if (url === '/api/discord/events/guilds') return { data: { guilds: [
        { id: '223456789012345678', name: 'Other server', canCreate: false, channels: [] },
        { id: activeGuildId, name: 'Enabled Discord', canCreate: false, channels: [] },
      ] } }
      return fallback?.(url, config)
    })
    render(<MemoryRouter><CoordinateEventsPage /></MemoryRouter>)
    await flushPage()
    await flushPage()
    expect(apiClient.post).not.toHaveBeenCalledWith('/api/user-events/sync-imports', expect.anything())
    expect(apiClient.put).toHaveBeenCalledWith('/api/user-events/sync-prefs', expect.objectContaining({
      prefs: expect.arrayContaining([expect.objectContaining({ source_id: 'disabled-discord' })]),
    }))
    fireEvent.click(screen.getByRole('button', { name: 'Import' }))
    await flushPage()
    expect(screen.getByRole('button', { name: /Enabled Discord/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Disabled Discord/ })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Enabled Discord/ }))
    await flushPage()
    expect(screen.getByLabelText('Discord server')).toHaveValue(activeGuildId)
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Import Events' })).getByRole('button', { name: 'Close' }))
    expect(screen.getByRole('button', { name: /Enabled Discord/ })).toBeInTheDocument()
  })

  it.each(['close button', 'Escape', 'outside click'])('returns from Discord import to the source chooser on %s', async dismissal => {
    const fallback = vi.mocked(apiClient.get).getMockImplementation()
    vi.mocked(apiClient.get).mockImplementation(async (url, config) => {
      if (url === '/api/discord/integration') return { data: { integration: null } }
      if (url === '/api/discord/events/calendar-settings') return { data: { defaultDurationMinutes: 60 } }
      return fallback?.(url, config)
    })
    render(<MemoryRouter><CoordinateEventsPage /></MemoryRouter>)
    await flushPage()
    fireEvent.click(screen.getByRole('button', { name: 'Import' }))
    const dialog = screen.getByRole('dialog', { name: 'Import Events' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Import from Discord' }))
    await flushPage()
    expect(within(dialog).queryByRole('button', { name: 'Back to import sources' })).not.toBeInTheDocument()
    if (dismissal === 'close button') {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
    } else if (dismissal === 'Escape') {
      fireEvent.keyDown(within(dialog).getByLabelText('Discord server'), { key: 'Escape' })
    } else {
      vi.stubGlobal('PointerEvent', MouseEvent)
      try {
        const scrim = dialog.parentElement!
        fireEvent.pointerDown(scrim, { button: 0 })
        fireEvent.pointerUp(scrim, { button: 0 })
        fireEvent.click(scrim)
      } finally {
        vi.unstubAllGlobals()
      }
    }
    const chooser = screen.getByRole('dialog', { name: 'Import Events' })
    expect(within(chooser).getByRole('button', { name: 'Import from Discord' })).toHaveFocus()
    expect(within(chooser).queryByRole('button', { name: 'Back to import sources' })).not.toBeInTheDocument()
    fireEvent.click(within(chooser).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog', { name: 'Import Events' })).not.toBeInTheDocument()
  })

  it('enters creation mode and opens the editor only after releasing a single-day range', async () => {
    const { container } = render(<MemoryRouter><CoordinateEventsPage /></MemoryRouter>)
    await flushPage()
    fireEvent.click(screen.getByRole('button', { name: 'Create Event' }))
    expect(screen.queryByRole('dialog', { name: 'Create Event' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cancel selection' })).toBeInTheDocument()
    fireEvent.mouseDown(cell(container, '2026-06-10', '11:00'))
    fireEvent.mouseEnter(cell(container, '2026-06-10', '10:00'))
    expect(screen.queryByRole('dialog', { name: 'Create Event' })).not.toBeInTheDocument()
    fireEvent.mouseUp(cell(container, '2026-06-10', '10:00'))
    await flushPage()
    expect(screen.getByRole('dialog', { name: 'Create Event' })).toBeInTheDocument()
    expect(screen.getByLabelText('Start Date')).toHaveValue('2026-06-10')
    expect(screen.getByLabelText('Start Time (UTC)')).toHaveValue('10:00')
    expect(screen.getByLabelText('End Time (UTC)')).toHaveValue('12:00')
    expect(screen.getByLabelText('Event title')).toHaveFocus()
  })

  it('preserves ordinary bulk selection and rejects multi-day creation selections', async () => {
    const { container } = render(<MemoryRouter><CoordinateEventsPage /></MemoryRouter>)
    await flushPage()
    fireEvent.mouseDown(cell(container, '2026-06-10', '13:00'))
    fireEvent.mouseUp(cell(container, '2026-06-10', '13:00'))
    expect(screen.getByRole('button', { name: 'Make Public' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Create Event' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Create Event' }))
    fireEvent.mouseDown(cell(container, '2026-06-10', '10:00'))
    fireEvent.mouseEnter(cell(container, '2026-06-11', '11:00'))
    fireEvent.mouseUp(cell(container, '2026-06-11', '11:00'))
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining('single day'), 'error')
    expect(screen.queryByRole('dialog', { name: 'Create Event' })).not.toBeInTheDocument()
    fireEvent.keyDown(cell(container, '2026-06-10', '10:00'), { key: 'Enter' })
    await flushPage()
    expect(screen.getByRole('dialog', { name: 'Create Event' })).toBeInTheDocument()
  })

  it('cancels creation mode with Escape without opening or saving an editor', async () => {
    render(<MemoryRouter><CoordinateEventsPage /></MemoryRouter>)
    await flushPage()
    fireEvent.click(screen.getByRole('button', { name: 'Create Event' }))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('button', { name: 'Cancel selection' })).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Create Event' })).not.toBeInTheDocument()
    expect(apiClient.post).not.toHaveBeenCalled()
  })

  it('saves adjusted dates, location, link, recurrence, formatting, and public visibility', async () => {
    vi.mocked(apiClient.post).mockResolvedValue({ data: { event: makeEvent({ id: 'created', title: 'New meeting' }) } })
    const { container } = render(<MemoryRouter><CoordinateEventsPage /></MemoryRouter>)
    await flushPage()
    fireEvent.click(screen.getByRole('button', { name: 'Create Event' }))
    fireEvent.keyDown(cell(container, '2026-06-10', '10:00'), { key: 'Enter' })
    await flushPage()
    fireEvent.change(screen.getByLabelText('Event title'), { target: { value: 'New meeting' } })
    fireEvent.click(screen.getByRole('button', { name: 'Start -60m' }))
    fireEvent.change(screen.getByLabelText('End Date'), { target: { value: '2026-06-11' } })
    fireEvent.click(screen.getByRole('button', { name: 'Location' }))
    fireEvent.change(screen.getByLabelText('Location / meeting link'), { target: { value: 'https://example.com/meet' } })
    expect(screen.queryByLabelText('Meeting Link')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Recurrence' }))
    fireEvent.click(screen.getByRole('button', { name: 'Weekly' }))
    fireEvent.change(screen.getByLabelText('Event description'), { target: { value: '**Agenda**\n\n- Discussion' } })
    fireEvent.click(screen.getByRole('switch', { name: 'Publish to Events Calendar' }))
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    await flushPage()
    expect(apiClient.post).toHaveBeenCalledWith('/api/user-events', {
      title: 'New meeting', description: '**Agenda**\n\n- Discussion',
      location: 'https://example.com/meet', meeting_link: 'https://example.com/meet',
      start_time: '2026-06-10T09:00:00.000Z', end_time: '2026-06-11T11:00:00.000Z',
      is_public: true, recurrence_rule: { type: 'weekly' }, source_id: 'mode-main',
    })
    expect(screen.queryByRole('dialog', { name: 'Create Event' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Keep current view' }))
    fireEvent.click(screen.getByRole('button', { name: 'Secret Swarm filter Hide' }))
    expect(screen.getByTitle('New meeting')).toBeInTheDocument()
  })

  async function openCreateEditor(container: HTMLElement, title = 'New event') {
    fireEvent.click(screen.getByRole('button', { name: 'Create Event' }))
    fireEvent.keyDown(cell(container, '2026-06-10', '10:00'), { key: 'Enter' })
    await flushPage()
    fireEvent.change(screen.getByLabelText('Event title'), { target: { value: title } })
  }

  it('uses the sole mode automatically and saves a physical location without a meeting link', async () => {
    vi.mocked(apiClient.post).mockResolvedValue({ data: { event: makeEvent({ title: 'Room event' }) } })
    const { container } = render(<MemoryRouter><CoordinateEventsPage /></MemoryRouter>)
    await flushPage()
    await openCreateEditor(container, 'Room event')
    expect(screen.getByText('Calendar Mode: Main')).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: 'Calendar Mode' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Location' }))
    fireEvent.change(screen.getByLabelText('Location / meeting link'), { target: { value: 'Room A' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    await flushPage()
    expect(apiClient.post).toHaveBeenCalledWith('/api/user-events', expect.objectContaining({
      source_id: 'mode-main', location: 'Room A', meeting_link: null,
    }))
  })

  it('defaults to the active mode and saves to another mode without activating it', async () => {
    const baseGet = vi.mocked(apiClient.get).getMockImplementation()!
    vi.mocked(apiClient.get).mockImplementation(async (url: string) => url === '/api/time-management/modes'
      ? { data: { activeModeId: 'mode-work', modes: [{ id: 'mode-main', name: 'Main' }, { id: 'mode-work', name: 'Work' }] } }
      : baseGet(url))
    vi.mocked(apiClient.post).mockResolvedValue({ data: { event: makeEvent({ title: 'Mode event', source_id: 'mode-main' }) } })
    const { container } = render(<MemoryRouter><CoordinateEventsPage /></MemoryRouter>)
    await flushPage()
    await openCreateEditor(container, 'Mode event')
    expect(screen.getByRole('combobox', { name: 'Calendar Mode' })).toHaveValue('mode-work')
    fireEvent.change(screen.getByRole('combobox', { name: 'Calendar Mode' }), { target: { value: 'mode-main' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    await flushPage()
    expect(apiClient.post).toHaveBeenCalledOnce()
    expect(apiClient.post).toHaveBeenCalledWith('/api/user-events', expect.objectContaining({ source_id: 'mode-main' }))
    expect(screen.getByText(/saved to Calendar Mode "Main"/)).toBeInTheDocument()
  })

  it('keeps the draft and blocks creation when modes fail to load until retry succeeds', async () => {
    const baseGet = vi.mocked(apiClient.get).getMockImplementation()!
    let modesFail = true
    vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
      if (url === '/api/time-management/modes' && modesFail) throw new Error('Modes unavailable')
      return baseGet(url)
    })
    const { container } = render(<MemoryRouter><CoordinateEventsPage /></MemoryRouter>)
    await flushPage()
    await openCreateEditor(container, 'Keep mode draft')
    expect(screen.getByRole('button', { name: 'Create' })).toBeDisabled()
    expect(screen.getByRole('alert')).toHaveTextContent('Modes unavailable')
    modesFail = false
    fireEvent.click(screen.getByRole('button', { name: 'Retry Calendar Modes' }))
    await flushPage()
    expect(screen.getByLabelText('Event title')).toHaveValue('Keep mode draft')
    expect(screen.getByRole('button', { name: 'Create' })).toBeEnabled()
    expect(apiClient.post).not.toHaveBeenCalled()
  })

  it('explains hidden network and private filters, and updates only the view when choices are applied', async () => {
    vi.mocked(apiClient.post).mockResolvedValue({ data: { event: makeEvent({ title: 'Hidden creation', source_id: 'mode-main' }) } })
    const { container } = render(<MemoryRouter><CoordinateEventsPage /></MemoryRouter>)
    await flushPage()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show Only Public' }))
    await openCreateEditor(container, 'Hidden creation')
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    await flushPage()
    const writesBeforeViewChange = vi.mocked(apiClient.put).mock.calls.length
    const dialog = screen.getByRole('dialog', { name: 'Event created, but hidden from your current view' })
    expect(dialog).toHaveTextContent('View status: Hide')
    expect(dialog).toHaveTextContent('Show Only Public is enabled and this event is private')
    expect(screen.queryByTitle('Hidden creation')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^Pin network/ }))
    await flushPage()
    expect(dialog).toHaveTextContent('View status: Pin')
    expect(screen.queryByTitle('Hidden creation')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^Show private events/ }))
    await flushPage()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByTitle('Hidden creation')).toBeInTheDocument()
    expect(apiClient.post).toHaveBeenCalledOnce()
    expect(vi.mocked(apiClient.put).mock.calls).toHaveLength(writesBeforeViewChange)
    expect(screen.getByRole('checkbox', { name: 'Show Only Public' })).not.toBeChecked()
  })

  it('offers focus visibility for a network excluded by another Only filter and clears other pins', async () => {
    localStorage.setItem('coordinateEventsNetworkFilterModes', JSON.stringify({ 'Secret Swarm': 'all', 'Team Calendar': 'focus' }))
    vi.mocked(apiClient.post).mockResolvedValue({ data: { event: makeEvent({ title: 'Focused creation' }) } })
    const { container } = render(<MemoryRouter><CoordinateEventsPage /></MemoryRouter>)
    await flushPage()
    await openCreateEditor(container, 'Focused creation')
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    await flushPage()
    expect(screen.getByRole('dialog')).toHaveTextContent('Another network is set to Only')
    fireEvent.click(screen.getByRole('button', { name: /^Show only this network/ }))
    await flushPage()
    expect(screen.getByTitle('Focused creation')).toBeInTheDocument()
    expect(screen.queryByTitle(teamEventTitle)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Secret Swarm filter Only' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Team Calendar filter All' })).toBeInTheDocument()
  })

  it('does not show the visibility question for a visible creation', async () => {
    vi.mocked(apiClient.post).mockResolvedValue({ data: { event: makeEvent({ title: 'Visible creation' }) } })
    const { container } = render(<MemoryRouter><CoordinateEventsPage /></MemoryRouter>)
    await flushPage()
    fireEvent.click(screen.getByRole('button', { name: 'Secret Swarm filter Hide' }))
    await openCreateEditor(container, 'Visible creation')
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    await flushPage()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByTitle('Visible creation')).toBeInTheDocument()
  })

  it('updates network visibility immediately in public-only mode without refetching events', async () => {
    const baseGet = vi.mocked(apiClient.get).getMockImplementation()!
    vi.mocked(apiClient.get).mockImplementation(async (url: string) => url === '/api/user-events'
      ? { data: { events: [makeEvent({ id: 'main-public', title: 'Main public', is_public: true }),
        makeEvent({ id: 'team-public', title: 'Team public', is_public: true, source_type: 'google_oauth', source_id: 'calendar-1',
          start_time: '2026-06-10T13:00:00Z', end_time: '2026-06-10T14:00:00Z' })] } }
      : baseGet(url))
    render(<MemoryRouter><CoordinateEventsPage /></MemoryRouter>)
    await flushPage()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show Only Public' }))
    expect(screen.queryByTitle('Main public')).not.toBeInTheDocument()
    expect(screen.getByTitle('Team public')).toBeInTheDocument()
    const reads = vi.mocked(apiClient.get).mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: 'Secret Swarm filter Hide' }))
    expect(screen.getByTitle('Main public')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Team Calendar filter All' }))
    fireEvent.click(screen.getByRole('button', { name: 'Team Calendar filter Pin' }))
    expect(screen.queryByTitle('Main public')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Team Calendar filter Only' }))
    expect(screen.queryByTitle('Team public')).not.toBeInTheDocument()
    expect(screen.getByTitle('Main public')).toBeInTheDocument()
    expect(vi.mocked(apiClient.get).mock.calls).toHaveLength(reads)
  })

  it('keeps a visible duplicate when the newer representative belongs to a hidden network', async () => {
    const baseGet = vi.mocked(apiClient.get).getMockImplementation()!
    vi.mocked(apiClient.get).mockImplementation(async (url: string) => url === '/api/user-events'
      ? { data: { events: [
        makeEvent({ id: 'hidden-copy', title: 'Shared planning', is_public: true, updated_at: '2026-06-10T12:00:00Z' }),
        makeEvent({ id: 'visible-copy', title: 'Shared planning', is_public: true, source_type: 'google_oauth', source_id: 'calendar-1',
          updated_at: '2026-06-09T12:00:00Z' }),
      ] } } : baseGet(url))
    render(<MemoryRouter><CoordinateEventsPage /></MemoryRouter>)
    await flushPage()
    expect(screen.getByTitle('Shared planning')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show Only Public' }))
    expect(screen.getByTitle('Shared planning')).toBeInTheDocument()
    fireEvent.click(screen.getByTitle('Cycle Team Calendar filter'))
    fireEvent.click(screen.getByTitle('Cycle Team Calendar filter'))
    fireEvent.click(screen.getByTitle('Cycle Team Calendar filter'))
    expect(screen.queryByTitle('Shared planning')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTitle('Cycle Secret Swarm filter'))
    expect(screen.getByTitle('Shared planning')).toBeInTheDocument()
  })

  it('surfaces invalid ranges and preserves the draft after a failed save for retry', async () => {
    vi.mocked(apiClient.post).mockRejectedValueOnce(new Error('Offline'))
    const { container } = render(<MemoryRouter><CoordinateEventsPage /></MemoryRouter>)
    await flushPage()
    fireEvent.click(screen.getByRole('button', { name: 'Create Event' }))
    fireEvent.keyDown(cell(container, '2026-06-10', '10:00'), { key: 'Enter' })
    await flushPage()
    fireEvent.change(screen.getByLabelText('Event title'), { target: { value: 'Keep draft' } })
    fireEvent.change(screen.getByLabelText('End Time (UTC)'), { target: { value: '09:00' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    expect(screen.getByRole('alert')).toHaveTextContent('End time must be after start time')
    expect(apiClient.post).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('End Time (UTC)'), { target: { value: '11:00' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    await flushPage()
    expect(screen.getByRole('alert')).toHaveTextContent('Your draft has been kept')
    expect(screen.getByLabelText('Event title')).toHaveValue('Keep draft')
    vi.mocked(apiClient.post).mockResolvedValueOnce({ data: { event: makeEvent({ title: 'Keep draft' }) } })
    const createButton = screen.getByRole('button', { name: 'Create' })
    fireEvent.click(createButton)
    fireEvent.click(createButton)
    await flushPage()
    expect(apiClient.post).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('dialog', { name: 'Create Event' })).not.toBeInTheDocument()
  })

  it('styles Commons as an ordinary tool and still opens its panel', async () => {
    const openCommons = vi.fn()
    window.addEventListener('openCommonsPanel', openCommons)
    try {
      render(<MemoryRouter><CoordinateEventsPage /></MemoryRouter>)
      await flushPage()
      const commons = screen.getByRole('button', { name: 'Commons' })
      expect(commons).toHaveClass('border-border', 'text-foreground')
      expect(commons.className).not.toMatch(/danger|rose/)
      fireEvent.click(commons)
      expect(openCommons).toHaveBeenCalledOnce()
    } finally {
      window.removeEventListener('openCommonsPanel', openCommons)
    }
  })

  it('exposes the existing calendar and toolbar controls as AI guidance targets', async () => {
    const { container } = render(<MemoryRouter><CoordinateEventsPage /></MemoryRouter>)
    await flushPage()
    expect(container.querySelector('[data-ai-guide-target="networks"]')).toBeInTheDocument()
    expect(container.querySelector('[data-ai-guide-target="import-events"]')).toBeInTheDocument()
    expect(container.querySelector('[data-ai-guide-target="create-event"]')).toBeInTheDocument()
    expect(container.querySelector('[data-ai-guide-target="event-calendar"]')).toBeInTheDocument()
    fireEvent.click(screen.getByTitle('Show networks'))
    expect(container.querySelector('[data-ai-guide-target="network-list"]')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Team Calendar selected' }))
    expect(container.querySelector('[data-ai-guide-target="publish-network-events"]')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Make Network Events Public' }))
    expect(screen.getByRole('dialog', { name: 'Publish Events' })).toBeInTheDocument()
    expect(apiClient.put).not.toHaveBeenCalled()
  })

  it('hides mobile calendar tools on header navigation and retains its filter settings', async () => {
    const originalWidth = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    vi.stubGlobal('matchMedia', vi.fn(() => ({
      matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn(),
    })))
    try {
      render(<MemoryRouter><CoordinateEventsPage /></MemoryRouter>)
      await flushPage()
      act(() => window.dispatchEvent(new Event('openCommonsPanel')))
      const panel = screen.getByTestId('coordinate-events-tools-panel')
      expect(panel).toHaveAttribute('data-open', 'true')
      expect(panel).toHaveClass('visible')
      act(() => window.dispatchEvent(new Event(MOBILE_NAVIGATION_PANEL_DISMISS_EVENT)))
      expect(panel).toHaveAttribute('data-open', 'false')
      expect(panel).toHaveClass('invisible')
      act(() => window.dispatchEvent(new Event('openCommonsPanel')))
      expect(panel).toHaveAttribute('data-open', 'true')
      expect(panel).toHaveClass('visible')
    } finally {
      vi.unstubAllGlobals()
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth })
    }
  })

  it('opens the phone tools drawer on the drawer tier below the nav, with Escape and focus return', async () => {
    const originalWidth = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    vi.stubGlobal('matchMedia', vi.fn(() => ({
      matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn(),
    })))
    const nav = document.createElement('nav')
    nav.setAttribute('data-app-nav', '')
    nav.getBoundingClientRect = () => ({ bottom: 56 } as DOMRect)
    document.body.appendChild(nav)
    try {
      render(<MemoryRouter><CoordinateEventsPage /></MemoryRouter>)
      await flushPage()
      const panel = screen.getByTestId('coordinate-events-tools-panel')
      expect(panel).toHaveAttribute('data-open', 'false')
      expect(screen.queryByTestId('coordinate-events-tools-scrim')).not.toBeInTheDocument()

      const trigger = screen.getByRole('button', { name: /^Tools/ })
      trigger.focus()
      fireEvent.click(trigger)
      expect(panel).toHaveAttribute('data-open', 'true')
      const scrim = screen.getByTestId('coordinate-events-tools-scrim')
      expect(scrim).toHaveClass(OVERLAY_SCRIM.drawer)
      expect(Number(scrim.style.zIndex)).toBeGreaterThanOrEqual(OVERLAY_BASE_Z.drawer)
      expect(panel.style.zIndex).toBe(scrim.style.zIndex)
      expect(panel.className).not.toMatch(/\bz-\d+/)
      expect(panel).toHaveClass('fixed', 'left-0', 'bottom-0')
      expect(panel.style.top).toBe('56px')
      expect(screen.getByRole('button', { name: 'Hide side panel' })).toHaveFocus()

      fireEvent.keyDown(window, { key: 'Escape' })
      expect(panel).toHaveAttribute('data-open', 'false')
      expect(screen.queryByTestId('coordinate-events-tools-scrim')).not.toBeInTheDocument()
      expect(trigger).toHaveFocus()

      fireEvent.click(trigger)
      fireEvent.click(screen.getByTestId('coordinate-events-tools-scrim'))
      expect(panel).toHaveAttribute('data-open', 'false')
    } finally {
      nav.remove()
      vi.unstubAllGlobals()
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth })
    }
  })

  it('keeps the desktop tools panel in flow without a drawer scrim', async () => {
    render(<MemoryRouter><CoordinateEventsPage /></MemoryRouter>)
    await flushPage()
    const panel = screen.getByTestId('coordinate-events-tools-panel')
    expect(panel).toHaveClass('sticky', 'w-0')
    act(() => window.dispatchEvent(new Event('openCommonsPanel')))
    expect(panel).toHaveClass('sticky', 'w-96')
    expect(panel).not.toHaveClass('fixed')
    expect(panel.style.zIndex).toBe('')
    expect(screen.queryByTestId('coordinate-events-tools-scrim')).not.toBeInTheDocument()
  })

  it('defaults Secret Swarm to hidden while preserving labels and allowing user override', async () => {
    await act(async () => {
      render(
        <MemoryRouter>
          <CoordinateEventsPage />
        </MemoryRouter>
      )
    })

    await flushPage()

    expect(screen.queryByTitle(mainEventTitle)).not.toBeInTheDocument()
    expect(screen.getByTitle(teamEventTitle)).toBeInTheDocument()
    expect(screen.getByTitle('Volatire Swarm as data controller')).toHaveTextContent('Secret Swarm')

    expect(screen.getByText('Calendar mode')).toBeInTheDocument()
    expect(screen.getAllByText('Secret Swarm').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Main').length).toBeGreaterThan(0)
    expect(screen.queryByText('Manual')).not.toBeInTheDocument()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Secret Swarm filter Hide' }))
    })
    expect(screen.getByTitle(mainEventTitle)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Secret Swarm filter All' })).toBeInTheDocument()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Team Calendar filter All' }))
    })
    expect(screen.getByTitle(mainEventTitle)).toBeInTheDocument()
    expect(screen.getByTitle('Team sync event')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Team Calendar filter Pin' })).toBeInTheDocument()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Team Calendar filter Pin' }))
    })
    expect(screen.queryByTitle(mainEventTitle)).not.toBeInTheDocument()
    expect(screen.getByTitle('Team sync event')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Team Calendar filter Only' })).toBeInTheDocument()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Team Calendar filter Only' }))
    })
    expect(screen.getByTitle(mainEventTitle)).toBeInTheDocument()
    expect(screen.queryByTitle(teamEventTitle)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Team Calendar filter Hide' })).toBeInTheDocument()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Team Calendar filter Hide' }))
    })
    expect(screen.getByTitle(mainEventTitle)).toBeInTheDocument()
    expect(screen.getByTitle(teamEventTitle)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Team Calendar filter All' })).toBeInTheDocument()
  })

  it('does not save sync preferences before server hydration completes', async () => {
    let resolveSyncPrefs: ((value: { data: { prefs: Array<Record<string, unknown>> } }) => void) | null = null

    vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
      if (url === '/api/user-events') {
        return { data: { events: [] } }
      }

      if (url === '/api/calendar-sources') {
        return { data: { sources: [] } }
      }

      if (url === '/api/calendar-subscriptions') {
        return { data: { subscriptions: [] } }
      }

      if (url === '/api/calendar-subscriptions/meetings') {
        return { data: { meetings: [] } }
      }

      if (url === '/api/user-events/sync-prefs') {
        return new Promise(resolve => {
          resolveSyncPrefs = resolve
        })
      }

      throw new Error(`Unexpected GET ${url}`)
    })

    await act(async () => {
      render(
        <MemoryRouter>
          <CoordinateEventsPage />
        </MemoryRouter>
      )
      await Promise.resolve()
      await Promise.resolve()
      await vi.advanceTimersByTimeAsync(600)
    })

    expect(vi.mocked(apiClient.put)).not.toHaveBeenCalledWith('/api/user-events/sync-prefs', expect.anything())

    await act(async () => {
      resolveSyncPrefs?.({
        data: {
          prefs: [
            {
              source_type: 'google_oauth',
              source_id: 'calendar-1',
              range_months: 24,
              auto_publish_new: true,
            },
          ],
        },
      })
      await Promise.resolve()
      await Promise.resolve()
      await vi.advanceTimersByTimeAsync(600)
    })
  })

  it('keeps View and Select separate and disallows row selection for hidden networks', async () => {
    await act(async () => {
      render(
        <MemoryRouter>
          <CoordinateEventsPage />
        </MemoryRouter>
      )
    })

    await flushPage()

    expect(screen.getByText('View')).toBeInTheDocument()
    expect(screen.getByText('Select')).toBeInTheDocument()
    expect(screen.queryByText('The functions below are activated for selected networks.')).not.toBeInTheDocument()

    await act(async () => {
      fireEvent.click(screen.getByRole('checkbox', { name: 'Team Calendar selected' }))
    })
    expect(screen.getByText('The functions below are activated for selected networks.')).toBeInTheDocument()

    await act(async () => {
      fireEvent.click(screen.getByTitle('Cycle Team Calendar filter'))
      fireEvent.click(screen.getByTitle('Cycle Team Calendar filter'))
      fireEvent.click(screen.getByTitle('Cycle Team Calendar filter'))
    })

    expect(screen.getByRole('checkbox', { name: 'Team Calendar selection unavailable while hidden' })).toBeDisabled()
    expect(screen.queryByText('The functions below are activated for selected networks.')).not.toBeInTheDocument()
  })

  async function renderSubscriptions() {
    const baseGet = vi.mocked(apiClient.get).getMockImplementation()
    vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
      if (url === '/api/calendar-subscriptions') {
        return { data: { subscriptions: [{
          id: 'sub-1', calendar_id: 'cal-1', created_at: '2026-06-01T00:00:00Z',
          calendars: { id: 'cal-1', hash: 'publicHash', title: 'Subscribed planning', visibility: 'public' },
        }] } }
      }

      if (url === '/api/calendar-subscriptions/meetings') {
        return { data: { meetings: [{
          id: 'sub-meeting', calendar_id: 'cal-1', calendar_hash: 'publicHash',
          calendar_title: 'Subscribed planning', title: 'Subscribed meeting',
          description: null, start_time: '2026-06-10T10:00:00',
          end_time: '2026-06-10T11:00:00', duration_minutes: 60,
          meeting_link: null, created_at: '2026-06-01T00:00:00Z', source_type: 'subscription',
        }] } }
      }
      if (!baseGet) throw new Error('Missing base API mock')
      return baseGet(url)
    })
    await act(async () => {
      render(
        <MemoryRouter>
          <CoordinateEventsPage />
        </MemoryRouter>,
      )
    })
    await flushPage()
    fireEvent.click(screen.getByTitle('Show subscribed'))
  }

  it('applies subscribed-network visibility immediately in public-only mode', async () => {
    await renderSubscriptions()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show Only Public' }))
    expect(screen.getByText('Subscribed meeting')).toBeInTheDocument()
    fireEvent.click(screen.getByTitle('Cycle Subscribed planning filter'))
    fireEvent.click(screen.getByTitle('Cycle Subscribed planning filter'))
    fireEvent.click(screen.getByTitle('Cycle Subscribed planning filter'))
    expect(screen.queryByText('Subscribed meeting')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTitle('Cycle Subscribed planning filter'))
    expect(screen.getByText('Subscribed meeting')).toBeInTheDocument()
  })

  it('shows subscription timing and removes the subscription and its grid meetings only after success', async () => {
    await renderSubscriptions()
    expect(screen.getByText('10 Jun 2026')).toBeVisible()
    expect(screen.getByLabelText('0 upcoming meetings')).toBeVisible()
    expect(screen.getByText('Subscribed meeting')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Open calendar Subscribed planning' }))
      .toHaveAttribute('href', '/calendar/publicHash')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Unsubscribe from Subscribed planning' }))
    })
    expect(apiClient.delete).toHaveBeenCalledWith('/api/calendar-subscriptions/publicHash')
    expect(screen.queryByRole('link', { name: 'Open calendar Subscribed planning' })).not.toBeInTheDocument()
    expect(screen.queryByText('Subscribed meeting')).not.toBeInTheDocument()
    expect(screen.getByText('You are not subscribed to any coordination calendars yet.')).toBeVisible()
  })

  it('prevents duplicate unsubscribe requests while preserving the row until completion', async () => {
    let complete: (() => void) | undefined
    vi.mocked(apiClient.delete).mockImplementation(() => new Promise(resolve => {
      complete = () => resolve({ data: {} })
    }))
    await renderSubscriptions()
    const button = screen.getByRole('button', { name: 'Unsubscribe from Subscribed planning' })
    fireEvent.click(button)
    fireEvent.click(button)
    expect(button).toBeDisabled()
    expect(apiClient.delete).toHaveBeenCalledOnce()
    expect(screen.getByText('Subscribed meeting')).toBeInTheDocument()
    await act(async () => { complete?.() })
    expect(screen.queryByRole('link', { name: 'Open calendar Subscribed planning' })).not.toBeInTheDocument()
  })

  it('keeps the subscription and its meetings on unsubscribe failure and displays a notification', async () => {
    vi.mocked(apiClient.delete).mockRejectedValue(new Error('Request failed'))
    await renderSubscriptions()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Unsubscribe from Subscribed planning' }))
    })
    expect(showToast).toHaveBeenCalledWith('Failed to unsubscribe. Please try again.', 'error')
    expect(screen.getByRole('button', { name: 'Unsubscribe from Subscribed planning' })).toBeEnabled()
    expect(screen.getByRole('link', { name: 'Open calendar Subscribed planning' })).toBeVisible()
    expect(screen.getByText('Subscribed meeting')).toBeInTheDocument()
  })
})

describe('CoordinateEventsPage public status removal', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-10T12:00:00Z'))
    window.HTMLElement.prototype.scrollIntoView = vi.fn()
    window.localStorage.clear()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.clearAllMocks()
  })

  it('removes public status from a persisted conditional occurrence without splitting its recurrence', async () => {
    const defaultGet = vi.mocked(apiClient.get).getMockImplementation()
    vi.mocked(apiClient.get).mockImplementation(async (url: string, config) => {
      if (url === '/api/user-events') return { data: { events: [makeEvent({
        id: 'conditional-public', title: 'Conditional public item', is_public: true,
        recurrence_rule: { type: 'custom', unit: 'day', interval: 1, endType: 'whenCompleted' },
      })] } }
      return defaultGet?.(url, config)
    })
    render(<MemoryRouter><CoordinateEventsPage /></MemoryRouter>)
    await flushPage()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Secret Swarm filter Hide' })) })
    await act(async () => { fireEvent.click(screen.getByText('Conditional public item')) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove Public' })) })
    expect(apiClient.put).toHaveBeenCalledWith('/api/user-events/bulk-public', {
      event_ids: ['conditional-public'], is_public: false,
    })
    expect(apiClient.post).not.toHaveBeenCalled()
    expect(screen.queryByText('This and future sessions')).not.toBeInTheDocument()
  })

  it('displays "Remove Public" button and prompts for series removal options on recurring events', async () => {
    vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
      if (url === '/api/user-events') {
        return {
          data: {
            events: [
              makeEvent({
                id: 'treasury-op-1',
                title: 'Treasury Operations - Info Only',
                is_public: true,
                start_time: '2026-06-10T11:00:00Z',
                end_time: '2026-06-10T13:00:00Z',
                recurrence_rule: { type: 'weekly' },
              }),
            ],
          },
        }
      }
      if (url === '/api/calendar-sources') return { data: { sources: [] } }
      if (url === '/api/calendar-subscriptions') return { data: { subscriptions: [] } }
      if (url === '/api/calendar-subscriptions/meetings') return { data: { meetings: [] } }
      if (url === '/api/user-events/sync-prefs') return { data: { prefs: [] } }
      throw new Error(`Unexpected GET ${url}`)
    })

    await act(async () => {
      render(
        <MemoryRouter>
          <CoordinateEventsPage />
        </MemoryRouter>
      )
    })
    await flushPage()

    // Reveal Secret Swarm network if hidden
    const unhideBtn = screen.getByRole('button', { name: 'Secret Swarm filter Hide' })
    await act(async () => {
      fireEvent.click(unhideBtn)
    })

    // Click on the Treasury Operations event
    const eventBtn = screen.getByText(/Treasury Operations/)
    await act(async () => {
      fireEvent.click(eventBtn)
    })

    // Verify button says "Remove Public" instead of "Public"
    const removePublicBtn = screen.getByRole('button', { name: 'Remove Public' })
    expect(removePublicBtn).toBeInTheDocument()

    // Click "Remove Public"
    await act(async () => {
      fireEvent.click(removePublicBtn)
    })

    // Modal pops up asking about recurring meeting series removal
    expect(screen.getAllByText('Remove Public Status').length).toBeGreaterThan(0)
    expect(screen.getByText('Only this session')).toBeInTheDocument()
    expect(screen.getByText('This and future sessions')).toBeInTheDocument()
    expect(screen.getByText('All sessions in the series (including history)')).toBeInTheDocument()

    // Confirm removal for "All sessions in the series"
    fireEvent.click(screen.getByLabelText(/All sessions in the series/i))
    const confirmBtn = screen.getByRole('button', { name: 'Remove Public Status' })
    await act(async () => {
      fireEvent.click(confirmBtn)
    })

    expect(apiClient.put).toHaveBeenCalledWith('/api/user-events/bulk-public', {
      event_ids: ['treasury-op-1'],
      is_public: false,
    })
  })

  it('splits a public weekly series at the clicked occurrence for "this and future"', async () => {
    vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
      if (url === '/api/user-events') {
        return {
          data: {
            events: [
              makeEvent({
                id: 'weekly-1',
                title: 'Weekly Community Call',
                is_public: true,
                start_time: '2026-01-07T11:00:00Z',
                end_time: '2026-01-07T12:00:00Z',
                recurrence_rule: { type: 'weekly' },
              }),
            ],
          },
        }
      }
      if (url === '/api/calendar-sources') return { data: { sources: [] } }
      if (url === '/api/calendar-subscriptions') return { data: { subscriptions: [] } }
      if (url === '/api/calendar-subscriptions/meetings') return { data: { meetings: [] } }
      if (url === '/api/user-events/sync-prefs') return { data: { prefs: [] } }
      throw new Error(`Unexpected GET ${url}`)
    })
    vi.mocked(apiClient.put).mockResolvedValue({ data: {} })
    vi.mocked(apiClient.post).mockResolvedValue({ data: { event: makeEvent({ id: 'weekly-2', title: 'Weekly Community Call', is_public: false }) } })

    await act(async () => {
      render(
        <MemoryRouter>
          <CoordinateEventsPage />
        </MemoryRouter>
      )
    })
    await flushPage()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Secret Swarm filter Hide' }))
    })
    await act(async () => {
      fireEvent.click(screen.getAllByText(/Weekly Community Call/)[0])
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Remove Public' }))
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Remove Public Status' }))
    })

    const putCall = vi.mocked(apiClient.put).mock.calls.find(([url]) => url === '/api/user-events/weekly-1')
    expect(putCall?.[1]).toMatchObject({ recurrence_rule: { type: 'weekly', endType: 'on' } })
    const postCall = vi.mocked(apiClient.post).mock.calls.find(([url]) => url === '/api/user-events')
    const body = postCall?.[1] as { start_time: string; is_public: boolean; recurrence_rule: { type: string } }
    expect(body.is_public).toBe(false)
    expect(body.recurrence_rule.type).toBe('weekly')
    expect(body.start_time.slice(11, 16)).toBe('11:00')
    expect(new Date(body.start_time).getTime()).toBeGreaterThan(new Date('2026-01-07T11:00:00Z').getTime())
    // The public series ends the day before the split occurrence.
    const endDate = (putCall?.[1] as { recurrence_rule: { endDate: string } }).recurrence_rule.endDate
    expect(new Date(`${endDate}T00:00:00Z`).getTime()).toBe(new Date(`${body.start_time.slice(0, 10)}T00:00:00Z`).getTime() - 86_400_000)
    expect(vi.mocked(apiClient.put)).not.toHaveBeenCalledWith('/api/user-events/bulk-public', expect.anything())
  })
})
