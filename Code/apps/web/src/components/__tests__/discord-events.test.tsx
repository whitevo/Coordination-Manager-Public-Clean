import '@testing-library/jest-dom/vitest'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { DiscordEventSettings } from '../discord-event-settings'
import { DiscordEventExport } from '../discord-event-export'
import { DiscordEventImport } from '../discord-event-import'
import type { DiscordEventSource } from '@/lib/discord-events'

const { get, post, put, remove } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), remove: vi.fn() }))
vi.mock('../../lib/api-client', () => ({ dedupedGet: get, apiClient: { get, post, put, delete: remove } }))

const GUILD = '123456789012345678'
const CHANNEL = '223456789012345678'
const mode = { id: '550e8400-e29b-41d4-a716-446655440001', name: 'My Calendar' }
const guild = {
  id: GUILD, name: 'Swarm', canCreate: true,
  channels: [{ id: CHANNEL, name: 'Meeting room', type: 2, canCreate: true, canInvite: true }],
}
let source: DiscordEventSource
let connected: boolean
let calendarSources: Array<{ id: string; source_type: string; discord_guild_id: string; discord_event_durations: Record<string, number>; is_active: boolean }>
let recurringImport: boolean

beforeEach(() => {
  vi.clearAllMocks()
  post.mockReset()
  connected = true
  calendarSources = []
  recurringImport = false
  source = {
    title: 'Prepared meeting', description: 'Existing agenda', meeting_link: 'https://meet.google.com/abc-defg-hij',
    start_time: '2099-01-01T10:00:00Z', end_time: '2099-01-01T11:00:00Z', recurrence_rule: null,
  }
  get.mockImplementation(async (url: string) => {
    if (url === '/api/discord/integration') return { data: { integration: connected ? { bot_verified: true, discord_username: 'member' } : null } }
    if (url === '/api/discord/events/guilds') return { data: { guilds: [guild] } }
    if (url === '/api/calendar-sources') return { data: { sources: calendarSources } }
    if (url === '/api/discord/events/calendar-settings') return { data: { defaultDurationMinutes: 60 } }
    if (url === '/api/discord/events/source') return { data: { source } }
    if (url === '/api/time-management/modes') return { data: { modes: [mode], activeModeId: mode.id } }
    if (url === `/api/discord/events/guilds/${GUILD}`) return { data: { events: [{ id: CHANNEL, title: 'Discord meeting', startTime: source.start_time, endTime: recurringImport ? source.end_time : null, hasRecurrence: recurringImport }] } }
    throw new Error(`Unexpected request: ${url}`)
  })
  post.mockResolvedValue({ data: { url: `https://discord.com/events/${GUILD}/${CHANNEL}`, alreadyExported: false } })
  put.mockResolvedValue({ data: { defaultDurationMinutes: 90 } })
})

async function openExport(kind: 'meeting' | 'user_event' = 'meeting', occurrenceStart?: string) {
  render(<DiscordEventExport eventId={mode.id} kind={kind} occurrenceStart={occurrenceStart} />)
  fireEvent.click(screen.getByRole('button', { name: 'Discord' }))
  const dialog = screen.getByRole('dialog', { name: 'Create Discord Event' })
  await within(dialog).findByText('Prepared meeting')
  await waitFor(() => expect(within(dialog).getByRole('option', { name: 'Swarm' })).toBeInTheDocument())
  return within(dialog)
}

async function loadDiscordEvents() {
  await waitFor(() => expect(screen.getByLabelText('Discord server')).toHaveValue(GUILD))
  const loadButton = screen.getByRole('button', { name: 'Load Discord events' })
  await waitFor(() => expect(loadButton).toBeEnabled())
  fireEvent.click(loadButton)
}

describe('Discord calendar integration UI', () => {
  it.each([['This item only', 'this'], ['This and future occurrences', 'future']])('saves %s then retries export without splitting again', async (choice, scope) => {
    const occurrenceStart = '2099-01-08T10:00:00Z'
    source = { ...source, description: `[${source.meeting_link}](${source.meeting_link})`, version: 'v1', scheduled: true, recurrence_rule: { type: 'weekly' } }
    const dialog = await openExport('user_event', occurrenceStart)
    expect(dialog.getByText(source.meeting_link!)).toBeInTheDocument()
    fireEvent.click(dialog.getByRole('button', { name: 'Edit description' }))
    const editor = dialog.getByLabelText('Event description')
    expect(editor).toHaveValue(source.meeting_link)
    fireEvent.change(editor, { target: { value: 'New agenda without the old meeting link' } })
    fireEvent.change(dialog.getByLabelText('Discord server'), { target: { value: GUILD } })
    fireEvent.click(dialog.getByLabelText(/Export only the saved occurrence/))
    const create = dialog.getByRole('button', { name: 'Create event in Discord' })
    fireEvent.click(create)
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Edit recurring item' })).getByRole('button', { name: 'Cancel' }))
    expect(post).not.toHaveBeenCalled()
    expect(editor).toHaveValue('New agenda without the old meeting link')
    post.mockResolvedValueOnce({ data: { eventId: 'replacement' } }).mockRejectedValueOnce(new Error('Discord unavailable'))
    fireEvent.click(create)
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Edit recurring item' })).getByRole('button', { name: choice }))
    expect(await dialog.findByText(/Calendar description saved. Discord unavailable/)).toBeInTheDocument()
    expect(post).toHaveBeenNthCalledWith(1, '/api/discord/events/description', expect.objectContaining({
      eventId: mode.id, occurrenceStart, scope, description: 'New agenda without the old meeting link',
    }))
    fireEvent.click(create)
    await dialog.findByRole('link', { name: 'Open Discord event' })
    expect(post).toHaveBeenCalledTimes(3)
    expect(post).toHaveBeenLastCalledWith('/api/discord/events/export', expect.objectContaining({
      eventId: 'replacement', occurrenceStart, expectedDescription: 'New agenda without the old meeting link',
    }))
  })
  it('shows a disabled loading state until the first server discovery completes', async () => {
    let resolveGuilds: (value: { data: { guilds: typeof guild[] } }) => void = () => {}
    const pending = new Promise<{ data: { guilds: typeof guild[] } }>(resolve => { resolveGuilds = resolve })
    const fallback = get.getMockImplementation()
    get.mockImplementation(async (url: string) => url === '/api/discord/events/guilds' ? pending : fallback?.(url))
    render(<DiscordEventImport onImported={vi.fn()} />)
    expect(screen.getByLabelText('Discord server')).toBeDisabled()
    expect(screen.getByRole('option', { name: 'Loading Discord servers...' })).toBeInTheDocument()
    resolveGuilds({ data: { guilds: [guild] } })
    await waitFor(() => expect(screen.getByLabelText('Discord server')).toHaveValue(GUILD))
  })

  it('shows cached servers immediately and preserves the selection during refresh', async () => {
    const otherGuild = { ...guild, id: '323456789012345678', name: 'Other server' }
    let resolveGuilds: (value: { data: { guilds: typeof guild[] } }) => void = () => {}
    const pending = new Promise<{ data: { guilds: typeof guild[] } }>(resolve => { resolveGuilds = resolve })
    const fallback = get.getMockImplementation()
    get.mockImplementation(async (url: string) => {
      if (url === '/api/discord/integration') return { data: { integration: { bot_verified: true, event_guild_cache: [guild, otherGuild] } } }
      if (url === '/api/discord/events/guilds') return pending
      return fallback?.(url)
    })
    render(<DiscordEventImport onImported={vi.fn()} />)
    await waitFor(() => expect(screen.getByLabelText('Discord server')).toHaveValue(GUILD))
    fireEvent.change(screen.getByLabelText('Discord server'), { target: { value: otherGuild.id } })
    expect(screen.getByText('Checking Discord server access...')).toBeInTheDocument()
    resolveGuilds({ data: { guilds: [guild, otherGuild] } })
    await waitFor(() => expect(screen.queryByText('Checking Discord server access...')).not.toBeInTheDocument())
    expect(screen.getByLabelText('Discord server')).toHaveValue(otherGuild.id)
  })

  it('retains cached servers and reports failed revalidation', async () => {
    const fallback = get.getMockImplementation()
    get.mockImplementation(async (url: string) => {
      if (url === '/api/discord/integration') return { data: { integration: { bot_verified: true, event_guild_cache: [guild] } } }
      if (url === '/api/discord/events/guilds') throw new Error('Bot unavailable')
      return fallback?.(url)
    })
    render(<DiscordEventImport onImported={vi.fn()} />)
    expect(await screen.findByText(/Showing previously checked servers/)).toBeInTheDocument()
    expect(screen.getByLabelText('Discord server')).toHaveValue(GUILD)
  })

  it('selects the requested connected server when it appears after cached results', async () => {
    const otherGuild = { ...guild, id: '323456789012345678', name: 'Other server' }
    let resolveGuilds: (value: { data: { guilds: typeof guild[] } }) => void = () => {}
    const pending = new Promise<{ data: { guilds: typeof guild[] } }>(resolve => { resolveGuilds = resolve })
    const fallback = get.getMockImplementation()
    get.mockImplementation(async (url: string) => {
      if (url === '/api/discord/integration') return { data: { integration: { bot_verified: true, event_guild_cache: [otherGuild] } } }
      if (url === '/api/discord/events/guilds') return pending
      return fallback?.(url)
    })
    render(<DiscordEventImport onImported={vi.fn()} initialGuildId={GUILD} />)
    await waitFor(() => expect(screen.getByLabelText('Discord server')).toHaveValue(otherGuild.id))
    resolveGuilds({ data: { guilds: [otherGuild, guild] } })
    await waitFor(() => expect(screen.getByLabelText('Discord server')).toHaveValue(GUILD))
  })

  it('preserves a selection when a refreshed server list no longer contains it', async () => {
    let resolveGuilds: (value: { data: { guilds: typeof guild[] } }) => void = () => {}
    const pending = new Promise<{ data: { guilds: typeof guild[] } }>(resolve => { resolveGuilds = resolve })
    const fallback = get.getMockImplementation()
    get.mockImplementation(async (url: string) => {
      if (url === '/api/discord/integration') return { data: { integration: { bot_verified: true, event_guild_cache: [guild] } } }
      if (url === '/api/discord/events/guilds') return pending
      return fallback?.(url)
    })
    render(<DiscordEventImport onImported={vi.fn()} />)
    await waitFor(() => expect(screen.getByLabelText('Discord server')).toHaveValue(GUILD))
    resolveGuilds({ data: { guilds: [] } })
    await screen.findByRole('option', { name: 'Previously selected server is unavailable' })
    expect(screen.getByLabelText('Discord server')).toHaveValue(GUILD)
    expect(screen.getByRole('button', { name: 'Load Discord events' })).toBeDisabled()
  })

  it('keeps setup collapsed and does not discover servers for non-Discord users', async () => {
    connected = false
    render(<DiscordEventSettings />)
    const toggle = await screen.findByRole('button', { name: 'Discord Events Not connected' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('button', { name: 'Connect Discord' })).not.toBeInTheDocument()
    expect(get).not.toHaveBeenCalledWith('/api/discord/events/guilds')
    fireEvent.click(toggle)
    expect(await screen.findByRole('button', { name: 'Connect Discord' })).toBeInTheDocument()
  })

  it('enables a server calendar and saves one shared default duration', async () => {
    post.mockImplementation(async (url: string, body: { enabled?: boolean; minutes?: number }) => {
      if (url.endsWith('/calendar-source')) calendarSources = [{ id: mode.id, source_type: 'discord_events', discord_guild_id: GUILD, discord_event_durations: {}, is_active: Boolean(body.enabled) }]
      return { data: { source: calendarSources[0] } }
    })
    render(<DiscordEventSettings />)
    fireEvent.click(await screen.findByRole('button', { name: 'Discord Events Connected' }))
    const toggle = await screen.findByRole('switch', { name: 'Swarm calendar sync' })
    fireEvent.click(toggle)
    await waitFor(() => expect(toggle).toBeChecked())
    const duration = await screen.findByLabelText('Default duration when Discord has no end time (minutes)')
    expect(duration).toHaveValue(60)
    fireEvent.change(duration, { target: { value: '90' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save default duration' }))
    await waitFor(() => expect(put).toHaveBeenCalledWith('/api/discord/events/calendar-settings', { minutes: 90 }))
    expect(screen.queryByRole('button', { name: 'Set missing event durations' })).not.toBeInTheDocument()
  })

  it('does not undo a successful toggle with an older source refresh', async () => {
    let resolveSources: (value: { data: { sources: typeof calendarSources } }) => void = () => {}
    let resolveToggle: (value: { data: { source: typeof calendarSources[number] } }) => void = () => {}
    const pendingSources = new Promise<{ data: { sources: typeof calendarSources } }>(resolve => { resolveSources = resolve })
    const pendingToggle = new Promise<{ data: { source: typeof calendarSources[number] } }>(resolve => { resolveToggle = resolve })
    let sourceReads = 0
    const fallback = get.getMockImplementation()
    get.mockImplementation(async (url: string) => {
      if (url === '/api/calendar-sources' && ++sourceReads > 1) return pendingSources
      return fallback?.(url)
    })
    post.mockReturnValue(pendingToggle)
    render(<DiscordEventSettings />)
    fireEvent.click(await screen.findByRole('button', { name: 'Discord Events Connected' }))
    const toggle = await screen.findByRole('switch', { name: 'Swarm calendar sync' })
    await waitFor(() => expect(toggle).toBeEnabled())
    fireEvent.click(toggle)
    fireEvent.focus(window)
    await waitFor(() => expect(sourceReads).toBeGreaterThan(1))
    await act(async () => resolveToggle({ data: { source: { id: mode.id, source_type: 'discord_events', discord_guild_id: GUILD, discord_event_durations: {}, is_active: true } } }))
    await act(async () => resolveSources({ data: { sources: [] } }))
    expect(toggle).toBeChecked()
  })

  it('shows the server-provided bot invite after loading an existing connection', async () => {
    const inviteUrl = 'https://discord.com/api/oauth2/authorize?client_id=123'
    get.mockImplementation(async (url: string) => {
      if (url === '/api/discord/integration') return { data: { integration: { bot_verified: true, discord_username: 'member' }, botInviteUrl: inviteUrl } }
      if (url === '/api/discord/events/guilds') return { data: { guilds: [guild] } }
      if (url === '/api/calendar-sources') return { data: { sources: [] } }
      if (url === '/api/discord/events/calendar-settings') return { data: { defaultDurationMinutes: 60 } }
      throw new Error(`Unexpected request: ${url}`)
    })
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    render(<DiscordEventSettings />)
    fireEvent.click(await screen.findByRole('button', { name: 'Discord Events Connected' }))
    fireEvent.click(screen.getByRole('button', { name: 'Invite bot / update server permissions' }))
    expect(open).toHaveBeenCalledWith(inviteUrl, '_blank', 'noopener,noreferrer')
    open.mockRestore()
  })

  it('reuses the existing meeting link for external export without requiring Google integration', async () => {
    const dialog = await openExport()
    expect(dialog.getByLabelText('External location (up to 100 characters)')).toHaveValue(source.meeting_link)
    fireEvent.change(dialog.getByLabelText('Discord server'), { target: { value: GUILD } })
    fireEvent.click(dialog.getByRole('button', { name: 'Create event in Discord' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/discord/events/export', expect.objectContaining({
      eventId: mode.id, kind: 'meeting', guildId: GUILD, location: source.meeting_link,
    })))
    expect(await dialog.findByRole('link', { name: 'Open Discord event' })).toHaveAttribute('href', `https://discord.com/events/${GUILD}/${CHANNEL}`)
  })

  it('recognizes Discord-hosted meetings and inserts an invite only on explicit action', async () => {
    source.meeting_link = `https://discord.com/channels/${GUILD}/${CHANNEL}`
    const dialog = await openExport()
    expect(dialog.getByLabelText('Discord server')).toHaveValue(GUILD)
    expect(dialog.getByLabelText('Meeting location')).toHaveValue(CHANNEL)
    expect(dialog.getByText(/People outside this server/)).toBeInTheDocument()
    fireEvent.change(dialog.getByLabelText('Server invite URL'), { target: { value: 'https://discord.gg/swarm' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Add invite to description' }))
    fireEvent.click(dialog.getByRole('button', { name: 'Add invite to description' }))
    expect(dialog.getAllByText(/Join the Discord server: https:\/\/discord.gg\/swarm/)).toHaveLength(1)
    expect(source.description).toBe('Existing agenda')
    fireEvent.click(dialog.getByRole('button', { name: 'Create event in Discord' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/discord/events/export', expect.objectContaining({
      channelId: CHANNEL, inviteUrl: 'https://discord.gg/swarm',
    })))
  })

  it('requires explicit single-occurrence confirmation for a recurring meeting', async () => {
    source.recurrence_rule = { type: 'weekly' }
    const dialog = await openExport()
    fireEvent.change(dialog.getByLabelText('Discord server'), { target: { value: GUILD } })
    expect(dialog.getByRole('button', { name: 'Create event in Discord' })).toBeDisabled()
    fireEvent.click(dialog.getByLabelText(/Export only the saved occurrence/))
    expect(dialog.getByRole('button', { name: 'Create event in Discord' })).toBeEnabled()
  })

  it('recognizes a channel saved as the location and retains its invite warning for external exports', async () => {
    source.meeting_link = null
    source.location = `https://discord.com/channels/${GUILD}/${CHANNEL}`
    const dialog = await openExport()
    expect(dialog.getByLabelText('Discord server')).toHaveValue(GUILD)
    expect(dialog.getByLabelText('Meeting location')).toHaveValue(CHANNEL)
    fireEvent.change(dialog.getByLabelText('Meeting location'), { target: { value: '' } })
    expect(dialog.getByLabelText('External location (up to 100 characters)')).toHaveValue(source.location)
    expect(dialog.getByText(/People outside this server/)).toBeInTheDocument()
    expect(dialog.getByLabelText('Server invite URL')).toBeInTheDocument()
  })

  it('imports without an end time using the default and refreshes the calendar', async () => {
    const onImported = vi.fn().mockResolvedValue(undefined)
    post.mockResolvedValue({ data: { alreadyImported: false } })
    render(<DiscordEventImport onImported={onImported} />)
    await screen.findByRole('option', { name: 'Swarm' })
    await loadDiscordEvents()
    expect(screen.getByLabelText('Destination Calendar Mode')).toHaveValue(mode.id)
    expect(screen.queryByRole('option', { name: /Choose/ })).not.toBeInTheDocument()
    await screen.findByText('Discord meeting')
    expect(screen.getByRole('switch', { name: 'Import Discord meeting as a recurring series' })).toBeDisabled()
    expect(screen.getByRole('switch', { name: 'Import Discord meeting as a recurring series' })).not.toBeChecked()
    expect(screen.getByText('Single listed session')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Import event' })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: 'Import event' }))
    expect(await screen.findByText('Imported privately into your Calendar Mode.')).toBeInTheDocument()
    expect(post).toHaveBeenCalledWith('/api/discord/events/import', expect.objectContaining({ modeId: mode.id, guildId: GUILD, eventId: CHANNEL }))
    expect(onImported).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['Recurring series', false],
    ['Single listed session', true],
  ])('defaults to a series and can import %s for a recurring event', async (choice, singleOccurrence) => {
    recurringImport = true
    post.mockResolvedValue({ data: { alreadyImported: false } })
    render(<DiscordEventImport onImported={vi.fn().mockResolvedValue(undefined)} />)
    await loadDiscordEvents()
    await screen.findByText('Discord meeting')
    const recurrence = screen.getByRole('switch', { name: 'Import Discord meeting as a recurring series' })
    expect(recurrence).toBeChecked()
    expect(screen.getByRole('button', { name: 'Import event' })).toBeEnabled()
    if (singleOccurrence) fireEvent.click(recurrence)
    expect(recurrence).toHaveAttribute('aria-checked', String(!singleOccurrence))
    expect(screen.getByText(choice)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Import event' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/discord/events/import', expect.objectContaining({ singleOccurrence })))
  })

  it('keeps recurrence choices independent for each event', async () => {
    const fallback = get.getMockImplementation()
    get.mockImplementation(async (url: string) => {
      if (url === `/api/discord/events/guilds/${GUILD}`) return { data: { events: [
        { id: CHANNEL, title: 'First meeting', startTime: source.start_time, endTime: source.end_time, hasRecurrence: true },
        { id: '323456789012345678', title: 'Second meeting', startTime: source.start_time, endTime: source.end_time, hasRecurrence: true },
      ] } }
      return fallback?.(url)
    })
    post.mockResolvedValue({ data: { alreadyImported: false } })
    render(<DiscordEventImport onImported={vi.fn().mockResolvedValue(undefined)} />)
    await loadDiscordEvents()
    const first = await screen.findByText('First meeting')
    fireEvent.click(screen.getByRole('switch', { name: 'Import First meeting as a recurring series' }))
    expect(screen.getByRole('switch', { name: 'Import Second meeting as a recurring series' })).toBeChecked()
    fireEvent.click(within(first.parentElement!).getByRole('button', { name: 'Import event' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/discord/events/import', expect.objectContaining({
      eventId: CHANNEL, singleOccurrence: true,
    })))
  })

  it('asks before updating an existing single import to a series and retains the version on confirmation', async () => {
    recurringImport = true
    post.mockResolvedValueOnce({ data: { alreadyImported: true, requiresSeriesConfirmation: true, existingVersion: '2099-01-01T10:00:00Z' } })
      .mockResolvedValueOnce({ data: { alreadyImported: false, updatedExisting: true } })
    const onImported = vi.fn().mockResolvedValue(undefined)
    render(<DiscordEventImport onImported={onImported} />)
    await loadDiscordEvents()
    await screen.findByText('Discord meeting')
    fireEvent.click(screen.getByRole('button', { name: 'Import event' }))
    const dialog = await screen.findByRole('dialog', { name: 'Update existing import?' })
    expect(onImported).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Update to series' }))
    expect(await screen.findByText('Existing event updated to a recurring series.')).toBeInTheDocument()
    expect(post).toHaveBeenLastCalledWith('/api/discord/events/import', expect.objectContaining({ singleOccurrence: false, replaceVersion: '2099-01-01T10:00:00Z' }))
    expect(onImported).toHaveBeenCalledTimes(1)
  })

  it('lets a single import be retried as a series and does not update it if confirmation is canceled', async () => {
    recurringImport = true
    post.mockResolvedValueOnce({ data: { alreadyImported: false } })
      .mockResolvedValueOnce({ data: { alreadyImported: true, requiresSeriesConfirmation: true, existingVersion: '2099-01-01T10:00:00Z' } })
    render(<DiscordEventImport onImported={vi.fn().mockResolvedValue(undefined)} />)
    await loadDiscordEvents()
    await screen.findByText('Discord meeting')
    fireEvent.click(screen.getByRole('switch', { name: 'Import Discord meeting as a recurring series' }))
    fireEvent.click(screen.getByRole('button', { name: 'Import event' }))
    await screen.findByText('Imported privately into your Calendar Mode.')
    fireEvent.click(screen.getByRole('switch', { name: 'Import Discord meeting as a recurring series' }))
    fireEvent.click(screen.getByRole('button', { name: 'Import event' }))
    const dialog = await screen.findByRole('dialog', { name: 'Update existing import?' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(post).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('dialog', { name: 'Update existing import?' })).not.toBeInTheDocument()
  })

  it('selects the Discord server requested by a connected calendar', async () => {
    const otherGuild = { ...guild, id: '323456789012345678', name: 'Other server' }
    const fallback = get.getMockImplementation()
    get.mockImplementation(async (url: string) => {
      if (url === '/api/discord/events/guilds') return { data: { guilds: [otherGuild, guild] } }
      return fallback?.(url)
    })
    render(<DiscordEventImport onImported={vi.fn()} initialGuildId={GUILD} />)
    await waitFor(() => expect(screen.getByLabelText('Discord server')).toHaveValue(GUILD))
  })

  it('does not open export while local meeting edits are unsaved', () => {
    render(<DiscordEventExport eventId={mode.id} kind="meeting" disabled />)
    expect(screen.getByRole('button', { name: 'Discord' })).toBeDisabled()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
