import { beforeEach, describe, expect, it, vi } from 'vitest'
import express from 'express'
import request from 'supertest'
import type { AuthenticatedRequest } from '../../middleware/auth.js'
import { ApplicationError, errorHandler } from '../../middleware/error-handler.js'
import router from '../discord-events.js'

const mocks = vi.hoisted(() => ({
  from: vi.fn(), select: vi.fn(), eq: vi.fn(), insert: vi.fn(), update: vi.fn(), delete: vi.fn(),
  single: vi.fn(), maybeSingle: vi.fn(), bot: vi.fn(), canEdit: vi.fn(), rpc: vi.fn(), sync: vi.fn(),
}))
vi.mock('../../supabaseClient.js', () => ({
  supabaseAdmin: { rpc: (...args: unknown[]) => mocks.rpc(...args), from: (...args: unknown[]) => {
    mocks.from(...args)
    return {
      select: mocks.select, eq: mocks.eq, insert: mocks.insert, update: mocks.update, delete: mocks.delete,
      single: mocks.single, maybeSingle: mocks.maybeSingle,
      then: (resolve: (value: { error: null }) => void) => resolve({ error: null }),
    }
  } },
}))
vi.mock('../../middleware/auth.js', () => ({
  authMiddleware: (req: AuthenticatedRequest, res: express.Response, next: express.NextFunction) => {
    if (!req.headers['x-test-auth']) return res.sendStatus(401)
    req.userId = '550e8400-e29b-41d4-a716-446655440000'
    next()
  },
  hasCalendarEditPermissionAsync: (...args: unknown[]) => mocks.canEdit(...args),
}))
vi.mock('../../services/discord-events.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../services/discord-events.js')>(),
  callDiscordBot: (...args: unknown[]) => mocks.bot(...args),
}))
vi.mock('../../services/google-event-sync.js', () => ({
  syncUserEventAfterChange: (...args: unknown[]) => mocks.sync(...args),
  pushUserEventToGoogle: vi.fn(),
}))

const ID = '550e8400-e29b-41d4-a716-446655440001'
const GUILD = '123456789012345678'
const EVENT = '223456789012345678'
const saved = {
  id: ID, title: 'Meeting', description: 'Agenda', meeting_link: 'https://example.com/meet',
  start_time: '2099-01-01T10:00:00Z', end_time: '2099-01-01T11:00:00Z', recurrence_rule: null,
}
const app = express()
app.use(express.json())
app.use('/events', router)
app.use(errorHandler)
const exportBody = { eventId: ID, kind: 'user_event', guildId: GUILD }

describe('manual Discord event routes', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    for (const fn of [mocks.select, mocks.eq, mocks.insert, mocks.update, mocks.delete]) fn.mockReturnThis()
    mocks.maybeSingle.mockReset().mockResolvedValue({ data: saved, error: null })
    mocks.single.mockReset().mockResolvedValue({ data: { id: ID }, error: null })
    mocks.canEdit.mockResolvedValue({ canEdit: true })
    mocks.bot.mockReset().mockResolvedValue({ id: EVENT })
    mocks.rpc.mockReset().mockResolvedValue({ data: true, error: null })
    mocks.sync.mockResolvedValue(undefined)
  })

  it('requires a verified session', async () => {
    expect((await request(app).get('/events/guilds')).status).toBe(401)
    expect(mocks.bot).not.toHaveBeenCalled()
  })

  it('caches a verified server list only for the current integration', async () => {
    const guilds = [{ id: GUILD, name: 'Swarm', canCreate: true, channels: [] }]
    mocks.maybeSingle.mockResolvedValueOnce({ data: { id: ID, discord_user_id: EVENT, event_guild_cache_revision: 3 }, error: null })
      .mockResolvedValueOnce({ data: { event_guild_cache: guilds, event_guild_cache_refreshed_at: '2099-01-01T10:00:00Z' }, error: null })
    mocks.bot.mockResolvedValueOnce({ guilds })
    const response = await request(app).get('/events/guilds').set('x-test-auth', '1')
    expect(response.status).toBe(200)
    expect(response.body.guilds).toEqual(guilds)
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ event_guild_cache: guilds, event_guild_cache_revision: 4 }))
    expect(mocks.eq).toHaveBeenCalledWith('event_guild_cache_revision', 3)
    expect(mocks.eq).toHaveBeenCalledWith('discord_user_id', EVENT)
  })

  it('keeps the existing cache when Discord fails or returns invalid data', async () => {
    mocks.maybeSingle.mockResolvedValueOnce({ data: { id: ID, discord_user_id: EVENT, event_guild_cache_revision: 0 }, error: null })
    mocks.bot.mockResolvedValueOnce({ guilds: [{ id: GUILD }] })
    expect((await request(app).get('/events/guilds').set('x-test-auth', '1')).status).toBe(502)
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('returns the newer cached list if another refresh wins the race', async () => {
    const guilds = [{ id: GUILD, name: 'Latest', canCreate: false, channels: [] }]
    mocks.maybeSingle.mockResolvedValueOnce({ data: { id: ID, discord_user_id: EVENT, event_guild_cache_revision: 0 }, error: null })
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: { event_guild_cache: guilds, event_guild_cache_refreshed_at: '2099-01-01T10:00:00Z' }, error: null })
    mocks.bot.mockResolvedValueOnce({ guilds: [{ ...guilds[0], name: 'Older' }] })
    const response = await request(app).get('/events/guilds').set('x-test-auth', '1')
    expect(response.body.guilds).toEqual(guilds)
  })

  it('does not expose or cache results after the Discord integration changes', async () => {
    mocks.maybeSingle.mockResolvedValueOnce({ data: { id: ID, discord_user_id: EVENT, event_guild_cache_revision: 0 }, error: null })
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: null, error: null })
    mocks.bot.mockResolvedValueOnce({ guilds: [{ id: GUILD, name: 'Swarm', canCreate: false, channels: [] }] })
    const response = await request(app).get('/events/guilds').set('x-test-auth', '1')
    expect(response.status).toBe(409)
    expect(response.body.guilds).toBeUndefined()
  })

  it('enables only a shared Discord server', async () => {
    mocks.bot.mockResolvedValueOnce({ guild: { id: GUILD, name: 'Swarm' } })
    mocks.maybeSingle.mockResolvedValueOnce({ data: null, error: null })
    const enabled = await request(app).post('/events/calendar-source').set('x-test-auth', '1').send({ guildId: GUILD, enabled: true })
    expect(enabled.status).toBe(200)
    expect(mocks.bot).toHaveBeenCalledWith(expect.any(String), 'guild', { guildId: GUILD })
    expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining({ source_type: 'discord_events', discord_guild_id: GUILD }))
  })

  it('saves a validated account-wide default duration', async () => {
    mocks.single.mockResolvedValueOnce({ data: { discord_event_default_duration_minutes: 90 }, error: null })
    const savedDuration = await request(app).put('/events/calendar-settings').set('x-test-auth', '1').send({ minutes: 90 })
    expect(savedDuration.status).toBe(200)
    expect(mocks.update).toHaveBeenCalledWith({ discord_event_default_duration_minutes: 90 })
    expect(mocks.eq).toHaveBeenCalledWith('id', '550e8400-e29b-41d4-a716-446655440000')
    expect((await request(app).put('/events/calendar-settings').set('x-test-auth', '1').send({ minutes: 0 })).status).toBe(400)
  })

  it('reads owned saved events instead of trusting client-supplied event contents', async () => {
    const response = await request(app).post('/events/export').set('x-test-auth', '1').send({ ...exportBody, title: 'Spoofed', userId: 'someone-else' })
    expect(response.status).toBe(201)
    expect(mocks.eq).toHaveBeenCalledWith('user_id', '550e8400-e29b-41d4-a716-446655440000')
    expect(mocks.bot).toHaveBeenCalledWith('550e8400-e29b-41d4-a716-446655440000', 'create', expect.objectContaining({ name: 'Meeting', location: saved.meeting_link }))
  })

  it('denies meeting export to non-editors', async () => {
    mocks.maybeSingle.mockResolvedValueOnce({ data: { ...saved, calendar_id: ID }, error: null })
      .mockResolvedValueOnce({ data: { id: ID }, error: null })
    mocks.canEdit.mockResolvedValue({ canEdit: false })
    expect((await request(app).post('/events/export').set('x-test-auth', '1').send({ ...exportBody, kind: 'meeting' })).status).toBe(403)
    expect(mocks.bot).not.toHaveBeenCalled()
  })

  it('uses the selected slot and stable reservation after detachment, without re-appending removed links', async () => {
    const start = '2099-01-08T10:00:00.000Z'
    const recurrence = { ...saved, recurrence_rule: { type: 'weekly' } }
    mocks.maybeSingle.mockResolvedValueOnce({ data: recurrence })
    const body = { ...exportBody, occurrenceStart: start, expectedDescription: 'Agenda', singleOccurrence: true }
    expect((await request(app).post('/events/export').set('x-test-auth', '1').send(body)).status).toBe(201)
    const key = { user_id: expect.any(String), source_event_id: ID, guild_id: GUILD, source_kind: 'user_event', occurrence_key: start }
    expect(mocks.insert).toHaveBeenCalledWith(key)
    expect(mocks.bot).toHaveBeenCalledWith(expect.any(String), 'create', expect.objectContaining({
      startTime: start, endTime: '2099-01-08T11:00:00.000Z', description: 'Agenda',
    }))
    mocks.maybeSingle.mockResolvedValueOnce({ data: { ...saved, start_time: start, end_time: '2099-01-08T11:00:00Z',
      discord_event_origins: { root_id: ID, root_start: saved.start_time } } })
      .mockResolvedValueOnce({ data: { discord_event_id: EVENT } })
    mocks.single.mockResolvedValueOnce({ error: { code: '23505' } })
    const repeated = await request(app).post('/events/export').set('x-test-auth', '1').send({ ...body, eventId: '550e8400-e29b-41d4-a716-446655440002' })
    expect(repeated.body.alreadyExported).toBe(true)
    expect(mocks.insert).toHaveBeenLastCalledWith(key)
    expect(mocks.bot).toHaveBeenCalledTimes(1)
  })

  it('splits a later counted occurrence at its actual date and rejects stale or excluded selections', async () => {
    const occurrenceStart = '2099-01-15T10:00:00.000Z'
    const version = '2098-01-01T00:00:00Z'
    const recurring = { ...saved, updated_at: version, recurrence_rule: { type: 'weekly', endType: 'after', endCount: 5 } }
    mocks.maybeSingle.mockResolvedValue({ data: recurring })
    mocks.rpc.mockResolvedValue({ data: ID })
    const body = { ...exportBody, occurrenceStart, description: 'New agenda', version, scope: 'future' }
    expect((await request(app).post('/events/description').set('x-test-auth', '1').send(body)).status).toBe(200)
    expect(mocks.rpc).toHaveBeenCalledWith('save_discord_event_description', expect.objectContaining({
      p_start: occurrenceStart, p_previous: expect.objectContaining({ endDate: '2099-01-14' }),
      p_next: expect.objectContaining({ endCount: 3 }), p_description: 'New agenda',
    }))
    expect((await request(app).post('/events/description').set('x-test-auth', '1').send({ ...body, version: 'stale' })).status).toBe(409)
    mocks.maybeSingle.mockResolvedValue({ data: { ...recurring, recurrence_rule: { ...recurring.recurrence_rule, exceptions: ['2099-01-15'] } } })
    expect((await request(app).post('/events/description').set('x-test-auth', '1').send(body)).status).toBe(409)
    expect(mocks.rpc).toHaveBeenCalledTimes(1)
  })

  it('does not validate an unused external location when a Discord channel was selected', async () => {
    const response = await request(app).post('/events/export').set('x-test-auth', '1').send({
      ...exportBody, channelId: EVENT, location: `https://example.com/${'x'.repeat(150)}`,
    })
    expect(response.status).toBe(201)
    expect(mocks.bot).toHaveBeenCalledWith(expect.any(String), 'create', expect.objectContaining({ channelId: EVENT, location: undefined }))
  })

  it('returns an existing Discord copy without creating another event', async () => {
    mocks.single.mockResolvedValueOnce({ data: null, error: { code: '23505' } })
    mocks.maybeSingle.mockResolvedValueOnce({ data: saved, error: null })
      .mockResolvedValueOnce({ data: { discord_event_id: EVENT }, error: null })
    const response = await request(app).post('/events/export').set('x-test-auth', '1').send(exportBody)
    expect(response.status).toBe(200)
    expect(response.body.alreadyExported).toBe(true)
    expect(mocks.bot).not.toHaveBeenCalled()
  })

  it('retains the reservation after an ambiguous provider failure and blocks a second creation', async () => {
    mocks.bot.mockRejectedValueOnce(new ApplicationError('Timed out', 502, 'DISCORD_UNCERTAIN'))
    const failed = await request(app).post('/events/export').set('x-test-auth', '1').send(exportBody)
    expect(failed.status).toBe(502)
    expect(mocks.delete).not.toHaveBeenCalled()
    mocks.single.mockResolvedValueOnce({ data: null, error: { code: '23505' } })
    mocks.maybeSingle.mockResolvedValueOnce({ data: saved, error: null }).mockResolvedValueOnce({ data: { discord_event_id: null }, error: null })
    expect((await request(app).post('/events/export').set('x-test-auth', '1').send(exportBody)).status).toBe(409)
    expect(mocks.bot).toHaveBeenCalledTimes(1)
  })

  it('releases the reservation after a definite permissions rejection', async () => {
    mocks.bot.mockRejectedValueOnce(new ApplicationError('Missing permission', 403, 'DISCORD_ERROR'))
    expect((await request(app).post('/events/export').set('x-test-auth', '1').send(exportBody)).status).toBe(403)
    expect(mocks.delete).toHaveBeenCalled()
  })

  it('retains the reservation if a successful provider response has no usable event ID', async () => {
    mocks.bot.mockResolvedValueOnce({ success: true })
    expect((await request(app).post('/events/export').set('x-test-auth', '1').send(exportBody)).status).toBe(502)
    expect(mocks.delete).not.toHaveBeenCalled()
  })

  it('imports a provider-fetched event privately into an owned Calendar Mode', async () => {
    mocks.maybeSingle.mockResolvedValueOnce({ data: { id: ID }, error: null }).mockResolvedValueOnce({ data: null, error: null })
    mocks.bot.mockResolvedValue({ events: [{ id: EVENT, title: 'From Discord', description: 'Details', startTime: saved.start_time, endTime: saved.end_time, hasRecurrence: false }] })
    const response = await request(app).post('/events/import').set('x-test-auth', '1').send({ guildId: GUILD, eventId: EVENT, modeId: ID, is_public: true })
    expect(response.status).toBe(201)
    expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining({ is_public: false, source_type: 'manual', source_id: ID, title: 'From Discord' }))
  })

  it('rejects importing into another user mode and does not call Discord', async () => {
    mocks.maybeSingle.mockResolvedValueOnce({ data: null, error: null })
    expect((await request(app).post('/events/import').set('x-test-auth', '1').send({ guildId: GUILD, eventId: EVENT, modeId: ID })).status).toBe(404)
    expect(mocks.bot).not.toHaveBeenCalled()
  })

  it('uses the shared default for an import without an end time', async () => {
    mocks.maybeSingle.mockResolvedValueOnce({ data: { id: ID }, error: null }).mockResolvedValueOnce({ data: null, error: null })
    mocks.single.mockResolvedValueOnce({ data: { discord_event_default_duration_minutes: 90 }, error: null }).mockResolvedValueOnce({ data: { id: ID }, error: null })
    mocks.bot.mockResolvedValue({ events: [{ id: EVENT, title: 'Meeting', startTime: saved.start_time, endTime: null, hasRecurrence: false }] })
    const body = { guildId: GUILD, eventId: EVENT, modeId: ID }
    const response = await request(app).post('/events/import').set('x-test-auth', '1').send(body)
    expect(response.status).toBe(201)
    expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining({ end_time: '2099-01-01T11:30:00.000Z' }))
  })

  it('honors an explicit end time for an import without a Discord end time', async () => {
    mocks.maybeSingle.mockResolvedValueOnce({ data: { id: ID }, error: null }).mockResolvedValueOnce({ data: null, error: null })
    mocks.bot.mockResolvedValue({ events: [{ id: EVENT, title: 'Meeting', startTime: saved.start_time, endTime: null, hasRecurrence: false }] })
    const response = await request(app).post('/events/import').set('x-test-auth', '1').send({ guildId: GUILD, eventId: EVENT, modeId: ID, endTime: '2099-01-01T12:00:00Z' })
    expect(response.status).toBe(201)
    expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining({ end_time: '2099-01-01T12:00:00.000Z' }))
  })

  it('imports supported recurring series and rejects unsupported rules', async () => {
    const event = { id: EVENT, title: 'Weekly', startTime: saved.start_time, endTime: saved.end_time, hasRecurrence: true,
      recurrenceRule: { start: saved.start_time, frequency: 2, interval: 1, byWeekday: [3] } }
    mocks.bot.mockResolvedValue({ events: [event] })
    mocks.maybeSingle.mockResolvedValueOnce({ data: { id: ID }, error: null }).mockResolvedValueOnce({ data: null, error: null })
    const body = { guildId: GUILD, eventId: EVENT, modeId: ID }
    expect((await request(app).post('/events/import').set('x-test-auth', '1').send(body)).status).toBe(201)
    expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining({ recurrence_rule: expect.objectContaining({ type: 'custom', unit: 'week', weekDays: [3] }) }))
    mocks.bot.mockResolvedValue({ events: [{ ...event, recurrenceRule: { ...event.recurrenceRule, frequency: 0 } }] })
    expect((await request(app).post('/events/import').set('x-test-auth', '1').send(body)).status).toBe(400)
  })

  it('imports the listed session without recurrence even when the series rule is unsupported', async () => {
    mocks.bot.mockResolvedValue({ events: [{ id: EVENT, title: 'Annual', startTime: saved.start_time, endTime: saved.end_time,
      hasRecurrence: true, recurrenceRule: { start: saved.start_time, frequency: 0, interval: 1 } }] })
    mocks.maybeSingle.mockResolvedValueOnce({ data: { id: ID }, error: null }).mockResolvedValueOnce({ data: null, error: null })
    const response = await request(app).post('/events/import').set('x-test-auth', '1')
      .send({ guildId: GUILD, eventId: EVENT, modeId: ID, singleOccurrence: true })
    expect(response.status).toBe(201)
    expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining({
      start_time: '2099-01-01T10:00:00.000Z', recurrence_rule: null,
    }))
  })

  it('requires confirmation before updating an existing single import to a series', async () => {
    const version = '2098-12-01T12:00:00.000Z'
    const event = { id: EVENT, title: 'Weekly', startTime: saved.start_time, endTime: saved.end_time, hasRecurrence: true,
      recurrenceRule: { start: saved.start_time, frequency: 2, interval: 1, byWeekday: [3] } }
    const existing = { id: ID, source_id: ID, recurrence_rule: null, updated_at: version }
    mocks.bot.mockResolvedValue({ events: [event] })
    mocks.maybeSingle.mockResolvedValueOnce({ data: { id: ID }, error: null }).mockResolvedValueOnce({ data: existing, error: null })
    const body = { guildId: GUILD, eventId: EVENT, modeId: ID, singleOccurrence: false }
    const first = await request(app).post('/events/import').set('x-test-auth', '1').send(body)
    expect(first.body).toMatchObject({ requiresSeriesConfirmation: true, existingVersion: version })
    expect(mocks.update).not.toHaveBeenCalled()

    mocks.maybeSingle.mockResolvedValueOnce({ data: { id: ID }, error: null })
      .mockResolvedValueOnce({ data: existing, error: null }).mockResolvedValueOnce({ data: { id: ID, source_id: ID }, error: null })
    const confirmed = await request(app).post('/events/import').set('x-test-auth', '1').send({ ...body, replaceVersion: version })
    expect(confirmed.status).toBe(200)
    expect(confirmed.body.updatedExisting).toBe(true)
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({
      recurrence_rule: expect.objectContaining({ type: 'custom', unit: 'week', weekDays: [3] }),
      start_time: '2099-01-01T10:00:00.000Z', end_time: '2099-01-01T11:00:00.000Z',
    }))
    expect(mocks.update.mock.calls[0][0]).not.toHaveProperty('title')
    expect(mocks.update.mock.calls[0][0]).not.toHaveProperty('source_id')
    expect(mocks.eq).toHaveBeenCalledWith('updated_at', version)
    expect(mocks.sync).toHaveBeenCalledWith('550e8400-e29b-41d4-a716-446655440000', expect.any(String))
  })

  it('rejects a stale confirmation without changing the existing import', async () => {
    mocks.bot.mockResolvedValue({ events: [{ id: EVENT, title: 'Weekly', startTime: saved.start_time, endTime: saved.end_time,
      hasRecurrence: true, recurrenceRule: { start: saved.start_time, frequency: 2, interval: 1, byWeekday: [3] } }] })
    mocks.maybeSingle.mockResolvedValueOnce({ data: { id: ID }, error: null })
      .mockResolvedValueOnce({ data: { id: ID, recurrence_rule: null, updated_at: '2098-12-02T12:00:00.000Z' }, error: null })
    const response = await request(app).post('/events/import').set('x-test-auth', '1')
      .send({ guildId: GUILD, eventId: EVENT, modeId: ID, singleOccurrence: false, replaceVersion: '2098-12-01T12:00:00.000Z' })
    expect(response.status).toBe(409)
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('reports a conflict if the existing import changes during the update', async () => {
    const version = '2098-12-01T12:00:00.000Z'
    mocks.bot.mockResolvedValue({ events: [{ id: EVENT, title: 'Weekly', startTime: saved.start_time, endTime: saved.end_time,
      hasRecurrence: true, recurrenceRule: { start: saved.start_time, frequency: 2, interval: 1, byWeekday: [3] } }] })
    mocks.maybeSingle.mockResolvedValueOnce({ data: { id: ID }, error: null })
      .mockResolvedValueOnce({ data: { id: ID, recurrence_rule: null, updated_at: version }, error: null })
      .mockResolvedValueOnce({ data: null, error: null })
    const response = await request(app).post('/events/import').set('x-test-auth', '1')
      .send({ guildId: GUILD, eventId: EVENT, modeId: ID, singleOccurrence: false, replaceVersion: version })
    expect(response.status).toBe(409)
  })

  it('does not overwrite an existing import or change its publication on re-import', async () => {
    mocks.maybeSingle.mockResolvedValueOnce({ data: { id: ID }, error: null }).mockResolvedValueOnce({ data: { id: ID, source_id: ID }, error: null })
    mocks.bot.mockResolvedValue({ events: [{ id: EVENT, title: 'Changed in Discord', startTime: saved.start_time, endTime: saved.end_time, hasRecurrence: false }] })
    const response = await request(app).post('/events/import').set('x-test-auth', '1').send({ guildId: GUILD, eventId: EVENT, modeId: ID })
    expect(response.body.alreadyImported).toBe(true)
    expect(mocks.insert).not.toHaveBeenCalled()
    expect(mocks.update).not.toHaveBeenCalled()
  })
})
