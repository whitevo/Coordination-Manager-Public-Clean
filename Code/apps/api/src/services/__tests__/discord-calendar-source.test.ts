import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchDiscordCalendarEvents } from '../discord-calendar-source.js'

const { bot, single } = vi.hoisted(() => ({ bot: vi.fn(), single: vi.fn() }))
vi.mock('../discord-events.js', async importOriginal => ({
  ...await importOriginal<typeof import('../discord-events.js')>(),
  callDiscordBot: bot,
}))
vi.mock('../../supabaseClient.js', () => ({
  supabaseAdmin: { from: () => ({ select: () => ({ eq: () => ({ single }) }) }) },
}))

const source = { discord_guild_id: '123456789012345678', discord_event_durations: {} }
const event = { id: '223456789012345678', title: 'Meeting', startTime: '2099-01-01T10:00:00Z', endTime: '2099-01-01T11:00:00Z', hasRecurrence: false }
beforeEach(() => {
  bot.mockReset()
  single.mockReset().mockResolvedValue({ data: { discord_event_default_duration_minutes: 60 }, error: null })
})

describe('Discord calendar source', () => {
  it('returns only events overlapping the requested range', async () => {
    bot.mockResolvedValue({ events: [event] })
    const result = await fetchDiscordCalendarEvents('user', source, '2099-01-01T00:00:00Z', '2099-01-02T00:00:00Z')
    expect(result).toEqual([expect.objectContaining({ uid: event.id, start: event.startTime.replace('Z', '.000Z'), end: event.endTime.replace('Z', '.000Z') })])
  })

  it('uses the shared default for missing end times and preserves explicit end times', async () => {
    bot.mockResolvedValue({ events: [{ ...event, endTime: null }] })
    const defaultResult = await fetchDiscordCalendarEvents('user', source, '2099-01-01T00:00:00Z', '2099-01-02T00:00:00Z')
    expect(defaultResult[0].end).toBe('2099-01-01T11:00:00.000Z')
    single.mockResolvedValue({ data: { discord_event_default_duration_minutes: 90 }, error: null })
    const result = await fetchDiscordCalendarEvents('user', source, '2099-01-01T00:00:00Z', '2099-01-02T00:00:00Z')
    expect(result[0].end).toBe('2099-01-01T11:30:00.000Z')
  })

  it('fails explicitly when the shared setting cannot be read', async () => {
    bot.mockResolvedValue({ events: [{ ...event, endTime: null }] })
    single.mockResolvedValue({ data: null, error: new Error('Database unavailable') })
    await expect(fetchDiscordCalendarEvents('user', source, '2099-01-01T00:00:00Z', '2099-01-02T00:00:00Z')).rejects.toThrow('Database unavailable')
  })

  it('does not replace invalid provider end times with the default', async () => {
    bot.mockResolvedValue({ events: [{ ...event, endTime: 'invalid' }] })
    await expect(fetchDiscordCalendarEvents('user', source, '2099-01-01T00:00:00Z', '2099-01-02T00:00:00Z')).rejects.toThrow('invalid start or end time')
    expect(single).not.toHaveBeenCalled()
  })

  it('expands supported series for the requested window', async () => {
    bot.mockResolvedValue({ events: [{ ...event, hasRecurrence: true, recurrenceRule: {
      start: event.startTime, frequency: 2, interval: 1, byWeekday: [3],
    } }] })
    const result = await fetchDiscordCalendarEvents('user', source, '2099-01-07T00:00:00Z', '2099-01-10T00:00:00Z')
    expect(result).toEqual([expect.objectContaining({ start: '2099-01-08T10:00:00.000Z', uid: `${event.id}_2099-01-08T10:00:00.000Z` })])
  })
})
