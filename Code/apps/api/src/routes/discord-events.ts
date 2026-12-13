import { createHash } from 'crypto'
import { Router } from 'express'
import { authMiddleware, hasCalendarEditPermissionAsync, type AuthenticatedRequest } from '../middleware/auth.js'
import { ApplicationError, ValidationError } from '../middleware/error-handler.js'
import { sanitizeString, sanitizeUUID } from '../middleware/validation.js'
import { supabaseAdmin } from '../supabaseClient.js'
import { buildDiscordEvent, callDiscordBot, discordId, discordImportRecurrence, discordInvite, isRecord, type DiscordExportSource } from '../services/discord-events.js'
import { getDiscordDefaultDuration } from '../services/discord-calendar-source.js'
import { scheduledOccurrenceIndex, type RecurrenceRule } from '../services/public-event-occurrence.js'
import { syncUserEventAfterChange, pushUserEventToGoogle } from '../services/google-event-sync.js'

const router: ReturnType<typeof Router> = Router()
router.use(authMiddleware)
router.use((req, _res, next) => {
  if (req.method === 'POST' && !isRecord(req.body)) throw new ValidationError('A JSON object is required')
  next()
})

function sourceIdentity(body: Record<string, unknown>) {
  const id = sanitizeUUID(body.eventId)
  if (!id || (body.kind !== 'meeting' && body.kind !== 'user_event')) throw new ValidationError('Choose a saved meeting or calendar event')
  return { id, kind: body.kind }
}

function validGuilds(value: unknown): value is Record<string, unknown>[] {
  const validId = (id: unknown) => typeof id === 'string' && /^\d{17,20}$/.test(id)
  return Array.isArray(value) && value.every(guild => isRecord(guild)
    && validId(guild.id) && typeof guild.name === 'string' && typeof guild.canCreate === 'boolean'
    && Array.isArray(guild.channels) && guild.channels.every(channel => isRecord(channel)
      && validId(channel.id) && typeof channel.name === 'string' && (channel.type === 1 || channel.type === 2)
      && typeof channel.canCreate === 'boolean' && typeof channel.canInvite === 'boolean'))
}

async function loadSource(req: AuthenticatedRequest, body: Record<string, unknown>) {
  const { id, kind } = sourceIdentity(body)
  let query = supabaseAdmin.from(kind === 'meeting' ? 'meetings' : 'user_events')
    .select(kind === 'meeting' ? '*' : '*, discord_event_origins(root_id, root_start)').eq('id', id)
  if (kind === 'user_event') query = query.eq('user_id', req.userId!)
  const { data, error } = await query.maybeSingle<DiscordExportSource & {
    calendar_id: string; recurrence_rule: RecurrenceRule | null; updated_at: string; is_public: boolean
    discord_event_origins?: { root_id: string; root_start: string } | null
  }>()
  if (error) throw error
  if (!data) throw new ApplicationError('Event not found', 404, 'NOT_FOUND')
  if (kind === 'meeting') {
    const { data: calendar, error: calendarError } = await supabaseAdmin.from('calendars')
      .select('id, created_by, permissions').eq('id', data.calendar_id).maybeSingle()
    if (calendarError) throw calendarError
    if (!calendar || !(await hasCalendarEditPermissionAsync(calendar, req)).canEdit) {
      throw new ApplicationError('Only calendar editors can publish its meetings to Discord', 403, 'FORBIDDEN')
    }
  }
  const utc = (value: string) => new Date(/(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ? value : `${value}Z`)
  const base = utc(data.start_time)
  const start = body.occurrenceStart === undefined ? base : utc(typeof body.occurrenceStart === 'string' ? body.occurrenceStart : '')
  if (!Number.isFinite(start.getTime())) throw new ValidationError('Invalid occurrence start')
  const rule: RecurrenceRule | null = data.recurrence_rule
  const scheduled = Boolean(rule?.type && rule.type !== 'none' && !data.recurrence_id && rule.endType !== 'whenCompleted')
  const index = scheduled && rule && body.occurrenceStart !== undefined ? scheduledOccurrenceIndex(base, start, rule)
    : start.getTime() === base.getTime() ? 0 : null
  if (index === null) throw new ApplicationError('This occurrence has changed. Reopen the event.', 409, 'OCCURRENCE_CHANGED')
  const origin = data.discord_event_origins
  const source: DiscordExportSource = {
    title: data.title, description: data.description,
    meeting_link: data.meeting_link || (typeof data.location === 'string' && /^https?:\/\//i.test(data.location) ? data.location : null),
    location: data.location, start_time: start.toISOString(),
    end_time: new Date(start.getTime() + utc(data.end_time).getTime() - base.getTime()).toISOString(),
    recurrence_rule: data.recurrence_rule,
    recurrence_id: kind === 'user_event' ? data.recurrence_id : null,
  }
  return { source, index, rule, scheduled, base, start, version: data.updated_at, isPublic: Boolean(data.is_public),
    rootId: origin?.root_id || id, occurrenceKey: start.getTime() === (origin ? utc(origin.root_start) : base).getTime() ? '' : start.toISOString() }
}

router.get('/guilds', async (req: AuthenticatedRequest, res) => {
  const { data: integration, error: lookupError } = await supabaseAdmin.from('discord_integrations')
    .select('id, discord_user_id, event_guild_cache_revision').eq('user_id', req.userId!).eq('is_active', true).eq('bot_verified', true).maybeSingle()
  if (lookupError) throw lookupError
  if (!integration?.discord_user_id) throw new ApplicationError('Connect and verify your Discord account first', 409, 'DISCORD_NOT_CONNECTED')
  const result = await callDiscordBot(req.userId!, 'guilds')
  if (!validGuilds(result.guilds)) throw new ApplicationError('Discord returned an invalid server list', 502, 'DISCORD_ERROR')
  const { data: saved, error: saveError } = await supabaseAdmin.from('discord_integrations')
    .update({
      event_guild_cache: result.guilds,
      event_guild_cache_revision: integration.event_guild_cache_revision + 1,
      event_guild_cache_refreshed_at: new Date().toISOString(),
    })
    .eq('id', integration.id).eq('user_id', req.userId!).eq('discord_user_id', integration.discord_user_id)
    .eq('is_active', true).eq('bot_verified', true).eq('event_guild_cache_revision', integration.event_guild_cache_revision)
    .select('event_guild_cache, event_guild_cache_refreshed_at').maybeSingle()
  if (saveError) throw saveError
  if (saved) return res.json({ guilds: saved.event_guild_cache, refreshedAt: saved.event_guild_cache_refreshed_at })
  const { data: latest, error: latestError } = await supabaseAdmin.from('discord_integrations')
    .select('event_guild_cache, event_guild_cache_refreshed_at')
    .eq('id', integration.id).eq('user_id', req.userId!).eq('discord_user_id', integration.discord_user_id)
    .eq('is_active', true).eq('bot_verified', true).maybeSingle()
  if (latestError) throw latestError
  if (!latest || !validGuilds(latest.event_guild_cache)) throw new ApplicationError('Discord connection changed while checking servers. Try again.', 409, 'DISCORD_CONNECTION_CHANGED')
  res.json({ guilds: latest.event_guild_cache, refreshedAt: latest.event_guild_cache_refreshed_at })
})

router.post('/calendar-source', async (req: AuthenticatedRequest, res) => {
  const guildId = discordId(req.body.guildId)
  if (typeof req.body.enabled !== 'boolean') throw new ValidationError('Choose whether to enable the Discord calendar')
  const { guild } = await callDiscordBot(req.userId!, 'guild', { guildId })
  if (!isRecord(guild) || guild.id !== guildId || typeof guild.name !== 'string') throw new ApplicationError('Discord server is unavailable', 404, 'NOT_FOUND')
  const { data: existing, error: lookupError } = await supabaseAdmin.from('calendar_sources')
    .select('id').eq('user_id', req.userId!).eq('discord_guild_id', guildId).maybeSingle()
  if (lookupError) throw lookupError
  const mutation = existing
    ? supabaseAdmin.from('calendar_sources').update({ is_active: req.body.enabled, display_name: guild.name }).eq('id', existing.id).eq('user_id', req.userId!)
    : supabaseAdmin.from('calendar_sources').insert({ user_id: req.userId!, source_type: 'discord_events', discord_guild_id: guildId, display_name: guild.name, is_active: req.body.enabled })
  const { data, error } = await mutation.select('id, discord_guild_id, is_active').single()
  if (error) throw error
  res.json({ source: data })
})

router.get('/calendar-settings', async (req: AuthenticatedRequest, res) => {
  res.json({ defaultDurationMinutes: await getDiscordDefaultDuration(req.userId!) })
})

router.put('/calendar-settings', async (req: AuthenticatedRequest, res) => {
  if (!isRecord(req.body)) throw new ValidationError('A JSON object is required')
  const minutes = req.body.minutes
  if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 1 || minutes > 1440) throw new ValidationError('Duration must be between 1 and 1440 minutes')
  const { data, error } = await supabaseAdmin.from('users')
    .update({ discord_event_default_duration_minutes: minutes }).eq('id', req.userId!)
    .select('discord_event_default_duration_minutes').single()
  if (error) throw error
  if (!data) throw new ApplicationError('User not found', 404, 'NOT_FOUND')
  res.json({ defaultDurationMinutes: data.discord_event_default_duration_minutes })
})

router.get('/source', async (req: AuthenticatedRequest, res) => {
  const { source, version, isPublic, scheduled } = await loadSource(req, req.query)
  res.json({ source: { ...source, version, isPublic, scheduled } })
})

router.post('/description', async (req: AuthenticatedRequest, res) => {
  const { id, kind } = sourceIdentity(req.body)
  if (kind !== 'user_event') throw new ValidationError('Choose an editable calendar event')
  const { description, scope, version, keepPublic, updateGoogle } = req.body
  if (typeof description !== 'string' || description.length > 1000 || description.includes('\0') || typeof version !== 'string'
    || (keepPublic !== undefined && typeof keepPublic !== 'boolean') || (updateGoogle !== undefined && typeof updateGoogle !== 'boolean')) {
    throw new ValidationError('Invalid description or save options')
  }
  const item = await loadSource(req, req.body)
  if (version !== item.version) throw new ApplicationError('Calendar item changed. Reopen it before saving.', 409, 'SOURCE_CHANGED')
  if (item.scheduled && scope !== 'this' && scope !== 'future') throw new ValidationError('Choose which occurrences to update')
  const date = item.start.toISOString().slice(0, 10)
  let previous = null
  let next = null
  if (item.scheduled && item.rule && (scope === 'this' || item.start.getTime() !== item.base.getTime())) {
    const rule = item.rule
    if (scope === 'this') {
      previous = { ...rule, exceptions: [...new Set([...(rule.exceptions || []), date])] }
      next = { type: 'none' }
    } else {
      previous = { ...rule, endType: 'on', endDate: new Date(item.start.getTime() - 86400000).toISOString().slice(0, 10), endCount: undefined }
      next = { ...rule, exceptions: rule.exceptions?.filter(key => key >= date) }
      if (rule.endType === 'after' && rule.endCount) next.endCount = rule.endCount - item.index
      if (rule.type === 'custom' && rule.unit === 'week') {
        const weekday = (item.base.getUTCDay() + 6) % 7
        next.weekDays = rule.weekDays || [weekday]
        next.weekOffsetDays = ((rule.weekOffsetDays ?? weekday) + (item.start.getTime() - item.base.getTime()) / 86400000) % (7 * (rule.interval || 1))
      }
    }
  }
  const { data: eventId, error } = await supabaseAdmin.rpc('save_discord_event_description', {
    p_user: req.userId!, p_event: id, p_version: version, p_description: description, p_start: item.start.toISOString(),
    p_previous: previous, p_next: next, p_single: scope === 'this', p_keep_public: keepPublic !== false,
  })
  if (error?.code === '40001') throw new ApplicationError('Calendar item changed. Reopen it before saving.', 409, 'SOURCE_CHANGED')
  if (error) throw error
  if (!sanitizeUUID(eventId)) throw new Error('Description save not confirmed')
  if (scope === 'this' && updateGoogle === true) {
    void pushUserEventToGoogle(req.userId!, id).catch(() => console.warn('[discord-export] Google update failed'))
  } else if (!(scope === 'this' && updateGoogle === false)) void syncUserEventAfterChange(req.userId!, id)
  res.json({ eventId })
})

router.get('/guilds/:guildId', async (req: AuthenticatedRequest, res) => {
  res.json(await callDiscordBot(req.userId!, 'list', { guildId: discordId(req.params.guildId) }))
})

router.post('/invite', async (req: AuthenticatedRequest, res) => {
  res.json(await callDiscordBot(req.userId!, 'invite', {
    guildId: discordId(req.body.guildId), channelId: discordId(req.body.channelId),
  }))
})

router.post('/import', async (req: AuthenticatedRequest, res) => {
  const guildId = discordId(req.body.guildId)
  const eventId = discordId(req.body.eventId)
  const modeId = sanitizeUUID(req.body.modeId)
  if (!modeId) throw new ValidationError('Choose a Calendar Mode for the imported event')
  if (req.body.singleOccurrence !== undefined && typeof req.body.singleOccurrence !== 'boolean') {
    throw new ValidationError('Invalid Discord import choice')
  }
  if (req.body.replaceVersion !== undefined
    && (typeof req.body.replaceVersion !== 'string' || !Number.isFinite(Date.parse(req.body.replaceVersion)))) {
    throw new ValidationError('Invalid existing event version')
  }
  const { data: mode, error: modeError } = await supabaseAdmin.from('time_management_modes')
    .select('id').eq('id', modeId).eq('user_id', req.userId!).maybeSingle()
  if (modeError) throw modeError
  if (!mode) throw new ApplicationError('Calendar Mode not found', 404, 'NOT_FOUND')
  const { events } = await callDiscordBot(req.userId!, 'list', { guildId })
  const event = Array.isArray(events) ? events.find((item: unknown) => isRecord(item) && item.id === eventId) : undefined
  if (!isRecord(event) || typeof event.title !== 'string' || typeof event.startTime !== 'string') {
    throw new ApplicationError('Discord event is unavailable or inaccessible', 404, 'NOT_FOUND')
  }
  const start = Date.parse(event.startTime)
  const endValue = event.endTime ?? req.body.endTime
  const end = endValue == null ? start + (await getDiscordDefaultDuration(req.userId!)) * 60000
    : typeof endValue === 'string' ? Date.parse(endValue) : NaN
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) throw new ValidationError('Enter an end time after the event start')
  const recurrence = event.hasRecurrence && !req.body.singleOccurrence ? discordImportRecurrence(event.recurrenceRule) : null
  const importStart = recurrence ? Date.parse(recurrence.start) : start
  const importEnd = importStart + (end - start)
  const title = sanitizeString(event.title, 100)
  if (!title) throw new ValidationError('Discord event title is invalid')
  const digest = createHash('sha256').update(`${req.userId}:${guildId}:${eventId}`).digest('hex')
  const id = `${digest.slice(0, 8)}-${digest.slice(8, 12)}-4${digest.slice(13, 16)}-a${digest.slice(17, 20)}-${digest.slice(20, 32)}`
  const { data: existing, error: existingError } = await supabaseAdmin.from('user_events')
    .select('id, source_id, recurrence_rule, updated_at').eq('id', id).eq('user_id', req.userId!).maybeSingle()
  if (existingError) throw existingError
  if (existing) {
    const alreadyRecurring = isRecord(existing.recurrence_rule) && existing.recurrence_rule.type !== 'none'
    if (recurrence && !alreadyRecurring) {
      if (typeof existing.updated_at !== 'string') throw new ApplicationError('Existing event version is unavailable', 500, 'IMPORT_VERSION_UNAVAILABLE')
      if (req.body.replaceVersion === undefined) {
        return res.json({ alreadyImported: true, requiresSeriesConfirmation: true, existingVersion: existing.updated_at })
      }
      if (req.body.replaceVersion !== existing.updated_at) {
        throw new ApplicationError('The existing event changed. Retry the import before confirming.', 409, 'IMPORT_CONFLICT')
      }
      const { data: updated, error: updateError } = await supabaseAdmin.from('user_events')
        .update({
          start_time: new Date(importStart).toISOString(), end_time: new Date(importEnd).toISOString(),
          recurrence_rule: recurrence.rule, updated_at: new Date().toISOString(),
        })
        .eq('id', id).eq('user_id', req.userId!).eq('updated_at', existing.updated_at)
        .select('id, source_id').maybeSingle()
      if (updateError) throw updateError
      if (!updated) throw new ApplicationError('The existing event changed. Retry the import before confirming.', 409, 'IMPORT_CONFLICT')
      void syncUserEventAfterChange(req.userId!, id)
      return res.json({ event: updated, alreadyImported: false, updatedExisting: true })
    }
    return res.json({ event: { id: existing.id, source_id: existing.source_id }, alreadyImported: true })
  }
  if (req.body.replaceVersion !== undefined) {
    throw new ApplicationError('The existing event changed. Retry the import before confirming.', 409, 'IMPORT_CONFLICT')
  }
  const description = [typeof event.description === 'string' ? event.description : '', `Imported from Discord: https://discord.com/events/${guildId}/${eventId}`]
    .filter(Boolean).join('\n\n')
  const { data, error } = await supabaseAdmin.from('user_events').insert({
    id, user_id: req.userId!, source_type: 'manual', source_id: modeId,
    external_event_id: `discord:${guildId}:${eventId}`,
    title, description,
    meeting_link: typeof event.meetingLink === 'string' ? event.meetingLink : null,
    location: typeof event.location === 'string' ? event.location : null,
    start_time: new Date(importStart).toISOString(), end_time: new Date(importEnd).toISOString(),
    is_public: false, recurrence_rule: recurrence?.rule ?? null,
  }).select('id, source_id').single()
  if (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'IMPORT_CONFLICT', message: 'This event was imported concurrently. Refresh the calendar before retrying.', statusCode: 409 })
    throw error
  }
  res.status(201).json({ event: data, alreadyImported: false })
})

router.post('/export', async (req: AuthenticatedRequest, res) => {
  const { kind } = sourceIdentity(req.body)
  const { source, rootId, occurrenceKey } = await loadSource(req, req.body)
  const guildId = discordId(req.body.guildId)
  const channelId = req.body.channelId ? discordId(req.body.channelId) : undefined
  const location = channelId || req.body.location === undefined ? undefined : sanitizeString(req.body.location, 100) || undefined
  if (!channelId && req.body.location && !location) throw new ValidationError('External location must contain 1-100 characters')
  const inviteUrl = req.body.inviteUrl ? discordInvite(req.body.inviteUrl) : undefined
  const exact = req.body.expectedDescription !== undefined
  if (exact && req.body.expectedDescription !== (source.description || '')) throw new ApplicationError('Description changed. Reopen the event.', 409, 'SOURCE_CHANGED')
  const payload = buildDiscordEvent(source, { channelId, location, inviteUrl, exact, singleOccurrence: req.body.singleOccurrence === true })
  const key = { user_id: req.userId!, source_kind: kind, source_event_id: rootId, guild_id: guildId, occurrence_key: occurrenceKey }
  const { data: reservation, error: reserveError } = await supabaseAdmin.from('discord_event_exports')
    .insert(key).select('id').single()
  if (reserveError) {
    if (reserveError.code !== '23505') throw reserveError
    const { data: previous, error } = await supabaseAdmin.from('discord_event_exports').select('discord_event_id')
      .eq('source_kind', kind).eq('source_event_id', rootId).eq('guild_id', guildId).eq('occurrence_key', occurrenceKey).maybeSingle()
    if (error) throw error
    if (previous?.discord_event_id) return res.json({ url: `https://discord.com/events/${guildId}/${previous.discord_event_id}`, alreadyExported: true })
    throw new ApplicationError('An export is pending or its result is uncertain. Check the Discord server before requesting administrator reconciliation; retrying could create a duplicate.', 409, 'DISCORD_EXPORT_PENDING')
  }
  if (!reservation) throw new Error('Discord export reservation was not confirmed')
  let created: Record<string, unknown>
  try {
    created = await callDiscordBot(req.userId!, 'create', { guildId, ...payload })
    if (typeof created.id !== 'string' || !/^\d{17,20}$/.test(created.id)) {
      throw new ApplicationError('Discord creation returned an invalid event ID. Check Discord before retrying.', 502, 'DISCORD_UNCERTAIN')
    }
  } catch (error) {
    if (error instanceof ApplicationError && ((error.statusCode >= 400 && error.statusCode < 500) || error.code === 'DISCORD_UNAVAILABLE')) {
      const { error: deleteError } = await supabaseAdmin.from('discord_event_exports').delete().eq('id', reservation.id)
      if (deleteError) throw deleteError
    }
    throw error
  }
  const { error: saveError } = await supabaseAdmin.from('discord_event_exports')
    .update({ discord_event_id: created.id }).eq('id', reservation.id)
  if (saveError) throw new ApplicationError(`Discord created event ${String(created.id)}, but saving its link failed. Do not retry; contact an administrator.`, 502, 'DISCORD_EXPORT_UNRECORDED')
  res.status(201).json({ url: `https://discord.com/events/${guildId}/${String(created.id)}`, alreadyExported: false })
})

export default router
