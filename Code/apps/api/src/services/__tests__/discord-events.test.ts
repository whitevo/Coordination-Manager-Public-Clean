import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { buildDiscordEvent, discordImportRecurrence, discordInvite, type DiscordExportSource } from '../discord-events.js'

vi.mock('../../supabaseClient.js', () => ({ supabaseAdmin: {} }))

const source: DiscordExportSource = {
  title: 'Prepared meeting', description: 'Our agenda', meeting_link: 'https://meet.google.com/abc-defg-hij',
  start_time: '2035-02-01T10:00:00', end_time: '2035-02-01T11:00:00', recurrence_rule: null,
}

describe('Discord event mapping', () => {
  it('maps supported weekday and monthly rules and rejects unsupported annual or fifth-week rules', () => {
    const base = { start: '2035-02-01T10:00:00Z', interval: 1 }
    expect(discordImportRecurrence({ ...base, frequency: 3, byWeekday: [0, 1, 2, 3, 4] }).rule)
      .toMatchObject({ type: 'custom', unit: 'week', weekDays: [0, 1, 2, 3, 4] })
    expect(discordImportRecurrence({ ...base, frequency: 1, byNWeekday: [{ n: 1, day: 3 }] }).rule)
      .toMatchObject({ type: 'monthlyWeek', monthWeeks: [1] })
    expect(() => discordImportRecurrence({ ...base, frequency: 0, byMonth: [2], byMonthDay: [1] })).toThrow('cannot be imported')
    expect(() => discordImportRecurrence({ ...base, frequency: 1, byNWeekday: [{ n: 5, day: 3 }] })).toThrow('cannot be imported')
  })
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2035-01-01T00:00:00Z')) })
  afterEach(() => { vi.useRealTimers() })

  it('uses the existing meeting link and normalizes plain meeting timestamps to UTC', () => {
    const result = buildDiscordEvent(source, { singleOccurrence: false })
    expect(result).toMatchObject({
      name: source.title, location: source.meeting_link, startTime: '2035-02-01T10:00:00.000Z',
      description: `Our agenda\n\n${source.meeting_link}`,
    })
  })

  it('keeps long links intact in the description while allowing a shorter external location', () => {
    const meeting_link = `https://example.com/${'x'.repeat(110)}`
    expect(() => buildDiscordEvent({ ...source, meeting_link }, { singleOccurrence: false })).toThrow('1-100')
    const result = buildDiscordEvent({ ...source, meeting_link }, { singleOccurrence: false, location: 'Online meeting' })
    expect(result.description).toContain(meeting_link)
    expect(result.location).toBe('Online meeting')
    const locationOnly = buildDiscordEvent({ ...source, meeting_link: null, location: meeting_link }, { singleOccurrence: false, location: 'Online meeting' })
    expect(locationOnly.description).toContain(meeting_link)
  })

  it('adds an invite only to the exported description without duplicating an existing invite', () => {
    const description = 'Join the Discord server: https://discord.gg/example'
    const result = buildDiscordEvent({ ...source, description }, {
      channelId: '123456789012345678', inviteUrl: 'https://discord.gg/example/', singleOccurrence: false,
    })
    expect(result.location).toBeUndefined()
    expect(result.description.match(/https:\/\/discord.gg\/example/g)).toHaveLength(1)
    expect(source.description).toBe('Our agenda')
    const bareInvite = buildDiscordEvent({ ...source, description: 'Server: https://discord.gg/example' }, {
      channelId: '123456789012345678', inviteUrl: 'https://discord.gg/example', singleOccurrence: false,
    })
    expect(bareInvite.description.match(/https:\/\/discord.gg\/example/g)).toHaveLength(1)
  })

  it('requires explicit single-occurrence confirmation instead of dropping recurrence silently', () => {
    const recurring = { ...source, recurrence_rule: { type: 'weekly', exceptions: ['2035-02-08'] } }
    expect(() => buildDiscordEvent(recurring, { singleOccurrence: false })).toThrow('Confirm')
    expect(buildDiscordEvent(recurring, { singleOccurrence: true })).not.toHaveProperty('recurrence_rule')
  })

  it('rejects oversized descriptions rather than truncating links or agenda text', () => {
    expect(() => buildDiscordEvent({ ...source, description: 'x'.repeat(990) }, { singleOccurrence: false })).toThrow('1000')
  })

  it('rejects past events and invalid end times', () => {
    expect(() => buildDiscordEvent({ ...source, start_time: '2030-01-01T00:00:00Z' }, { singleOccurrence: false })).toThrow('future start')
    expect(() => buildDiscordEvent({ ...source, end_time: source.start_time }, { singleOccurrence: false })).toThrow('end after')
  })

  it('rejects non-HTTP meeting links and lookalike or credential-bearing invite URLs', () => {
    expect(() => buildDiscordEvent({ ...source, meeting_link: 'javascript:alert(1)' }, { singleOccurrence: false })).toThrow('HTTP')
    for (const value of ['https://discord.gg.evil.com/invite/a', 'https://user@discord.gg/a', 'http://discord.gg/a', 'https://discord.com/channels/1/2']) {
      expect(() => discordInvite(value)).toThrow()
    }
    expect(discordInvite('https://discord.com/invite/example')).toBe('https://discord.com/invite/example')
  })
})
