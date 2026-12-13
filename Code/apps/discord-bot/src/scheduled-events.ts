import { Router } from 'express'
import {
  ChannelType, DiscordAPIError, GuildScheduledEventEntityType, GuildScheduledEventPrivacyLevel,
  PermissionFlagsBits, type Client, type Guild, type GuildMember,
} from 'discord.js'

class EventRequestError extends Error {
  constructor(message: string, public status = 400) { super(message) }
}

function snowflake(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{17,20}$/.test(value)) throw new EventRequestError('Invalid Discord ID')
  return value
}

async function memberFor(guild: Guild, userId: string): Promise<GuildMember | null> {
  try {
    return await guild.members.fetch({ user: userId, force: true })
  } catch (error) {
    if (error instanceof DiscordAPIError && error.code === 10007) return null
    throw error
  }
}

export function scheduledEventRoutes(client: Client): Router {
  const router = Router()
  router.post('/guild', async (req, res, next) => {
    try {
      if (!client.isReady()) throw new EventRequestError('Discord bot is not ready', 503)
      const guild = await client.guilds.fetch(snowflake(req.body.guildId))
      const member = await memberFor(guild, snowflake(req.body.discordUserId))
      if (!member) throw new EventRequestError('You are not a member of this Discord server', 403)
      res.json({ guild: { id: guild.id, name: guild.name } })
    } catch (error) { next(error) }
  })
  router.post('/guilds', async (req, res, next) => {
    try {
      if (!client.isReady()) throw new EventRequestError('Discord bot is not ready', 503)
      const userId = snowflake(req.body.discordUserId)
      const guilds = []
      for (const guild of client.guilds.cache.values()) {
        const member = await memberFor(guild, userId)
        if (!member) continue
        const bot = await guild.members.fetchMe({ force: true })
        const channels = []
        for (const channel of (await guild.channels.fetch()).values()) {
          if (!channel || (channel.type !== ChannelType.GuildVoice && channel.type !== ChannelType.GuildStageVoice)) continue
          const userPermissions = channel.permissionsFor(member)
          const botPermissions = channel.permissionsFor(bot)
          if (!userPermissions.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect])
            || !botPermissions.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect])) continue
          channels.push({
            id: channel.id, name: channel.name,
            type: channel.type === ChannelType.GuildStageVoice ? 1 : 2,
            canCreate: userPermissions.has(PermissionFlagsBits.CreateEvents) && botPermissions.has(PermissionFlagsBits.CreateEvents),
            canInvite: userPermissions.has(PermissionFlagsBits.CreateInstantInvite) && botPermissions.has(PermissionFlagsBits.CreateInstantInvite),
          })
        }
        guilds.push({
          id: guild.id, name: guild.name,
          canCreate: member.permissions.has(PermissionFlagsBits.CreateEvents) && bot.permissions.has(PermissionFlagsBits.CreateEvents),
          channels,
        })
      }
      res.json({ guilds })
    } catch (error) { next(error) }
  })

  router.post('/list', async (req, res, next) => {
    try {
      const guild = await client.guilds.fetch(snowflake(req.body.guildId))
      const member = await memberFor(guild, snowflake(req.body.discordUserId))
      if (!member) throw new EventRequestError('You are not a member of this Discord server', 403)
      const events = await guild.scheduledEvents.fetch()
      const visible = []
      for (const event of events.values()) {
        if (event.status !== 1 && event.status !== 2) continue
        if (event.channelId) {
          const channel = await guild.channels.fetch(event.channelId)
          if (!channel || !channel.permissionsFor(member)?.has(PermissionFlagsBits.ViewChannel)) continue
        }
        visible.push({
          id: event.id, title: event.name, description: event.description,
          startTime: event.scheduledStartAt?.toISOString(), endTime: event.scheduledEndAt?.toISOString() ?? null,
          location: event.entityMetadata?.location ?? null,
          meetingLink: event.channelId ? `https://discord.com/channels/${guild.id}/${event.channelId}` : null,
          hasRecurrence: Boolean(event.recurrenceRule),
          recurrenceRule: event.recurrenceRule ? {
            start: event.recurrenceRule.startAt.toISOString(),
            end: event.recurrenceRule.endAt?.toISOString() ?? null,
            frequency: event.recurrenceRule.frequency,
            interval: event.recurrenceRule.interval,
            byWeekday: event.recurrenceRule.byWeekday,
            byNWeekday: event.recurrenceRule.byNWeekday,
            byMonth: event.recurrenceRule.byMonth,
            byMonthDay: event.recurrenceRule.byMonthDay,
            byYearDay: event.recurrenceRule.byYearDay,
            count: event.recurrenceRule.count,
          } : null,
          url: event.url,
        })
      }
      res.json({ events: visible })
    } catch (error) { next(error) }
  })

  router.post('/create', async (req, res, next) => {
    try {
      const guild = await client.guilds.fetch(snowflake(req.body.guildId))
      const member = await memberFor(guild, snowflake(req.body.discordUserId))
      if (!member) throw new EventRequestError('You are not a member of this Discord server', 403)
      const bot = await guild.members.fetchMe({ force: true })
      const { name, description, startTime, endTime, location } = req.body
      if (typeof name !== 'string' || !name.trim() || name.length > 100
        || typeof description !== 'string' || description.length > 1000
        || typeof startTime !== 'string' || typeof endTime !== 'string'
        || !Number.isFinite(Date.parse(startTime)) || !Number.isFinite(Date.parse(endTime))
        || Date.parse(startTime) <= Date.now() || Date.parse(endTime) <= Date.parse(startTime)) {
        throw new EventRequestError('Invalid Discord event details or times')
      }
      const channelId = req.body.channelId ? snowflake(req.body.channelId) : null
      const channel = channelId ? await guild.channels.fetch(channelId) : null
      let entityType = GuildScheduledEventEntityType.External
      if (channelId) {
        if (!channel || (channel.type !== ChannelType.GuildVoice && channel.type !== ChannelType.GuildStageVoice)) {
          throw new EventRequestError('Choose a voice or stage channel')
        }
        for (const actor of [member, bot]) {
          if (!channel.permissionsFor(actor)?.has([
            PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.CreateEvents,
          ])) throw new EventRequestError('Both you and the bot need channel access and Create Events permission', 403)
        }
        entityType = channel.type === ChannelType.GuildStageVoice
          ? GuildScheduledEventEntityType.StageInstance : GuildScheduledEventEntityType.Voice
      } else {
        if (!member.permissions.has(PermissionFlagsBits.CreateEvents) || !bot.permissions.has(PermissionFlagsBits.CreateEvents)) {
          throw new EventRequestError('Both you and the bot need Create Events permission', 403)
        }
        if (typeof location !== 'string' || !location.trim() || location.length > 100) {
          throw new EventRequestError('An external event requires a location of 1-100 characters')
        }
      }
      const event = await guild.scheduledEvents.create({
        name, description: description || undefined,
        scheduledStartTime: startTime, scheduledEndTime: endTime,
        privacyLevel: GuildScheduledEventPrivacyLevel.GuildOnly,
        entityType, channel: channelId || undefined,
        entityMetadata: channelId ? undefined : { location },
        reason: 'Manual export from Coordination Manager',
      })
      res.json({ id: event.id, url: event.url })
    } catch (error) { next(error) }
  })

  router.post('/invite', async (req, res, next) => {
    try {
      const guild = await client.guilds.fetch(snowflake(req.body.guildId))
      const member = await memberFor(guild, snowflake(req.body.discordUserId))
      const bot = await guild.members.fetchMe({ force: true })
      const channel = await guild.channels.fetch(snowflake(req.body.channelId))
      if (!member || !channel || (channel.type !== ChannelType.GuildVoice && channel.type !== ChannelType.GuildStageVoice)) {
        throw new EventRequestError('Discord channel is inaccessible', 403)
      }
      for (const actor of [member, bot]) {
        if (!channel.permissionsFor(actor)?.has([
          PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.CreateInstantInvite,
        ])) throw new EventRequestError('Both you and the bot need channel access and Create Invite permission', 403)
      }
      const invite = await channel.createInvite({
        maxAge: 604800, maxUses: 0, unique: false, reason: 'Requested for a Coordination Manager event',
      })
      res.json({ url: invite.url })
    } catch (error) { next(error) }
  })

  router.use((error: unknown, _req: import('express').Request, res: import('express').Response, _next: import('express').NextFunction) => {
    console.error('[bot] Scheduled event operation failed:', error instanceof Error ? error.message.replace(/[\r\n]/g, ' ') : 'Unknown error')
    const status = error instanceof EventRequestError ? error.status : error instanceof DiscordAPIError
      ? (error.status === 403 || error.status === 404 || error.status === 400 ? error.status : 502) : 502
    res.status(status).json({
      message: error instanceof EventRequestError ? error.message : error instanceof DiscordAPIError
        ? error.message.replace(/[\r\n]/g, ' ').slice(0, 500)
        : 'Discord rejected the operation. Check server access and bot permissions.',
    })
  })
  return router
}
