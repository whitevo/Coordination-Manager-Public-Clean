import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { once } from 'node:events'
import express from 'express'
import { Client, ChannelType, PermissionsBitField, PermissionFlagsBits } from 'discord.js'
import { scheduledEventRoutes } from '../scheduled-events.js'

const mocks = vi.hoisted(() => ({
  fetchGuild: vi.fn(), member: vi.fn(), bot: vi.fn(), channels: vi.fn(),
  events: vi.fn(), create: vi.fn(), invite: vi.fn(), ready: vi.fn(),
  guilds: new Map<string, unknown>(),
}))
vi.mock('discord.js', async importOriginal => ({
  ...await importOriginal<typeof import('discord.js')>(),
  Client: vi.fn(function () {
    return { guilds: { fetch: mocks.fetchGuild, cache: mocks.guilds }, isReady: mocks.ready }
  }),
}))

const GUILD = '123456789012345678'
const USER = '223456789012345678'
const CHANNEL = '323456789012345678'
const EVENT = '423456789012345678'
const member = { permissions: new PermissionsBitField() }
const bot = { permissions: new PermissionsBitField() }
const channel = {
  id: CHANNEL, name: 'Voice', type: ChannelType.GuildVoice,
  permissionsFor: vi.fn((actor: { permissions: PermissionsBitField }) => actor.permissions),
  createInvite: mocks.invite,
}
const guild = {
  id: GUILD, name: 'Swarm', members: { fetch: mocks.member, fetchMe: mocks.bot },
  channels: { fetch: mocks.channels }, scheduledEvents: { fetch: mocks.events, create: mocks.create },
}
const app = express()
app.use(express.json())
app.use(scheduledEventRoutes(new Client({ intents: [] })))
let server: ReturnType<typeof app.listen>
let baseUrl: string
beforeAll(async () => {
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected an ephemeral test port')
  baseUrl = `http://127.0.0.1:${address.port}`
})
afterAll(async () => { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())) })
beforeEach(() => {
  vi.clearAllMocks()
  member.permissions = new PermissionsBitField([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.CreateEvents, PermissionFlagsBits.CreateInstantInvite])
  bot.permissions = new PermissionsBitField(member.permissions)
  mocks.ready.mockReturnValue(true)
  mocks.guilds.clear()
  mocks.guilds.set(GUILD, guild)
  mocks.fetchGuild.mockResolvedValue(guild)
  mocks.member.mockResolvedValue(member)
  mocks.bot.mockResolvedValue(bot)
  mocks.channels.mockImplementation(async (id?: string) => id ? channel : new Map([[CHANNEL, channel]]))
  mocks.events.mockResolvedValue(new Map())
  mocks.create.mockResolvedValue({ id: EVENT, url: `https://discord.com/events/${GUILD}/${EVENT}` })
  mocks.invite.mockResolvedValue({ url: 'https://discord.gg/swarm' })
  channel.permissionsFor.mockImplementation(actor => actor.permissions)
})
async function post(path: string, body: Record<string, unknown> = {}) {
  return fetch(`${baseUrl}/${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ discordUserId: USER, guildId: GUILD, ...body }),
  })
}
const details = { name: 'Prepared', description: 'Agenda', startTime: '2099-01-01T10:00:00Z', endTime: '2099-01-01T11:00:00Z', location: 'https://example.com/meet' }

describe('Discord scheduled event adapter', () => {
  it('creates an external event with the existing location', async () => {
    expect((await post('create', details)).status).toBe(200)
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ entityType: 3, entityMetadata: { location: details.location }, privacyLevel: 2 }))
    expect(mocks.member).toHaveBeenCalledWith({ user: USER, force: true })
  })

  it('requires both the user and bot to have create permissions', async () => {
    member.permissions.remove(PermissionFlagsBits.CreateEvents)
    expect((await post('create', details)).status).toBe(403)
    member.permissions.add(PermissionFlagsBits.CreateEvents)
    bot.permissions.remove(PermissionFlagsBits.CreateEvents)
    expect((await post('create', details)).status).toBe(403)
    expect(mocks.create).not.toHaveBeenCalled()
  })

  it('checks channel permissions instead of trusting guild-wide permission', async () => {
    channel.permissionsFor.mockImplementation(() => new PermissionsBitField([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect]))
    expect((await post('create', { ...details, channelId: CHANNEL })).status).toBe(403)
    expect(mocks.create).not.toHaveBeenCalled()
  })

  it('does not disclose scheduled events in channels hidden from the user', async () => {
    mocks.events.mockResolvedValue(new Map([[EVENT, {
      id: EVENT, status: 1, name: 'Private room', channelId: CHANNEL,
      scheduledStartAt: new Date(details.startTime), recurrenceRule: null,
    }]]))
    channel.permissionsFor.mockImplementation(() => new PermissionsBitField())
    const response = await post('list')
    expect(await response.json()).toEqual({ events: [] })
  })

  it('returns recurrence details for accessible active and scheduled events', async () => {
    mocks.events.mockResolvedValue(new Map([[EVENT, {
      id: EVENT, status: 2, name: 'Recurring', channelId: null,
      scheduledStartAt: new Date(details.startTime), scheduledEndAt: new Date(details.endTime),
      recurrenceRule: {
        startAt: new Date(details.startTime), endAt: null, frequency: 2, interval: 1,
        byWeekday: [3], byNWeekday: null, byMonth: null, byMonthDay: null, byYearDay: null, count: null,
      },
    }]]))
    const response = await post('list')
    expect(await response.json()).toEqual({ events: [expect.objectContaining({
      hasRecurrence: true, recurrenceRule: expect.objectContaining({ frequency: 2, byWeekday: [3] }),
    })] })
  })

  it('creates a finite invite only when both actors have invite permission', async () => {
    bot.permissions.remove(PermissionFlagsBits.CreateInstantInvite)
    expect((await post('invite', { channelId: CHANNEL })).status).toBe(403)
    expect(mocks.invite).not.toHaveBeenCalled()
    bot.permissions.add(PermissionFlagsBits.CreateInstantInvite)
    expect((await post('invite', { channelId: CHANNEL })).status).toBe(200)
    expect(mocks.invite).toHaveBeenCalledWith(expect.objectContaining({ maxAge: 604800, unique: false }))
  })

  it('discovers servers independently of announcement channel selections', async () => {
    const response = await post('guilds')
    expect(await response.json()).toEqual({ guilds: [{ id: GUILD, name: 'Swarm', canCreate: true, channels: [expect.objectContaining({ id: CHANNEL, canCreate: true })] }] })
  })

  it('checks one server without scanning other servers', async () => {
    const response = await post('guild')
    expect(await response.json()).toEqual({ guild: { id: GUILD, name: 'Swarm' } })
    expect(mocks.fetchGuild).toHaveBeenCalledWith(GUILD)
    expect(mocks.channels).not.toHaveBeenCalled()
  })

  it('rejects a server check after membership is lost', async () => {
    mocks.member.mockResolvedValue(null)
    expect((await post('guild')).status).toBe(403)
  })
})
