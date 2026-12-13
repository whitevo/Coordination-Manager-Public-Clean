import { useCallback, useEffect, useRef, useState } from 'react'
import { Bot } from 'lucide-react'
import { apiClient, dedupedGet } from '@/lib/api-client'
import { discordError, isDiscordEventGuildList, type DiscordEventGuild } from '@/lib/discord-events'
import { Button, Disclosure, StatusBadge, Switch } from '@/components/ui'
import ConfirmDialog from '@/components/ConfirmDialog'

interface DiscordIntegration {
  bot_verified: boolean
  discord_username: string | null
  link_key: string | null
  link_key_expires_at: string | null
  event_guild_cache?: unknown
}

export type DiscordGuildStatus = 'loading' | 'ready' | 'error' | 'disconnected'

interface DiscordEventSettingsProps {
  onGuilds?: (guilds: DiscordEventGuild[]) => void
  onGuildStatus?: (status: DiscordGuildStatus) => void
}
interface DiscordCalendarSource {
  id: string
  source_type: string
  discord_guild_id: string | null
  is_active: boolean
}

const CONNECTION_CHANGED = 'cm-discord-connection-changed'
const BOT_PERMISSIONS = (3136n | (1n << 44n) | (1n << 20n)).toString()

export function DiscordEventSettings({ onGuilds, onGuildStatus }: DiscordEventSettingsProps) {
  const [integration, setIntegration] = useState<DiscordIntegration | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [guilds, setGuilds] = useState<DiscordEventGuild[]>([])
  const [botInviteUrl, setBotInviteUrl] = useState('')
  const [confirmDisconnect, setConfirmDisconnect] = useState(false)
  const [keyCopied, setKeyCopied] = useState(false)
  const [sources, setSources] = useState<DiscordCalendarSource[]>([])
  const [sourcesReady, setSourcesReady] = useState(false)
  const sourceRevision = useRef(0)
  const [defaultDuration, setDefaultDuration] = useState('')
  const durationDirty = useRef(false)
  const onGuildsRef = useRef(onGuilds)
  onGuildsRef.current = onGuilds
  const onGuildStatusRef = useRef(onGuildStatus)
  onGuildStatusRef.current = onGuildStatus
  const requestState = useRef({ id: 0 }).current

  const refresh = useCallback(async (discover: boolean) => {
    const current = ++requestState.id
    setLoading(true)
    setError('')
    if (discover) onGuildStatusRef.current?.('loading')
    try {
      const { data } = await dedupedGet<{ integration: DiscordIntegration | null; botInviteUrl: string | null }>('/api/discord/integration')
      if (current !== requestState.id) return
      setIntegration(data.integration)
      setBotInviteUrl(data.botInviteUrl || '')
      if (!data.integration?.bot_verified) {
        setGuilds([])
        setSourcesReady(false)
        onGuildsRef.current?.([])
        onGuildStatusRef.current?.('disconnected')
      } else if (discover) {
        if (isDiscordEventGuildList(data.integration.event_guild_cache)) {
          setGuilds(data.integration.event_guild_cache)
          onGuildsRef.current?.(data.integration.event_guild_cache)
        }
        const loadGuilds = async () => {
          try {
            const { data: result } = await dedupedGet<{ guilds: unknown }>('/api/discord/events/guilds')
            if (!isDiscordEventGuildList(result.guilds)) throw new Error('Discord returned an invalid server list.')
            if (current !== requestState.id) return
            setGuilds(result.guilds)
            onGuildsRef.current?.(result.guilds)
            onGuildStatusRef.current?.('ready')
          } catch (failure) {
            if (current === requestState.id) onGuildStatusRef.current?.('error')
            throw failure
          }
        }
        const loadSources = async () => {
          const revision = sourceRevision.current
          const { data: calendars } = await apiClient.get<{ sources: DiscordCalendarSource[] }>('/api/calendar-sources')
          if (current === requestState.id && revision === sourceRevision.current) {
            setSources(calendars.sources.filter(source => source.source_type === 'discord_events'))
            setSourcesReady(true)
          }
        }
        const loadSettings = async () => {
          const { data: settings } = await apiClient.get<{ defaultDurationMinutes: number }>('/api/discord/events/calendar-settings')
          if (current === requestState.id && !durationDirty.current) setDefaultDuration(String(settings.defaultDurationMinutes))
        }
        const results = await Promise.allSettled([loadGuilds(), loadSources(), loadSettings()])
        if (current !== requestState.id) return
        const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected')
        if (failures.length) setError(failures.map(result => discordError(result.reason)).join(' '))
      }
    } catch (failure) {
      if (current === requestState.id) {
        setError(discordError(failure))
        if (discover) onGuildStatusRef.current?.('error')
      }
    } finally {
      if (current === requestState.id) setLoading(false)
    }
  }, [requestState])

  useEffect(() => {
    void refresh(expanded || Boolean(onGuilds))
    const changed = () => { void refresh(expanded || Boolean(onGuilds)) }
    window.addEventListener(CONNECTION_CHANGED, changed)
    window.addEventListener('focus', changed)
    return () => {
      requestState.id++
      window.removeEventListener(CONNECTION_CHANGED, changed)
      window.removeEventListener('focus', changed)
    }
  }, [expanded, onGuilds, refresh, requestState])

  const generate = async () => {
    setBusy(true)
    setError('')
    try {
      const { data } = await apiClient.post<{ integration: DiscordIntegration; botInviteUrl: string | null }>('/api/discord/generate-key')
      setIntegration(data.integration)
      setBotInviteUrl(data.botInviteUrl || '')
      setKeyCopied(false)
      window.dispatchEvent(new Event(CONNECTION_CHANGED))
    } catch (failure) { setError(discordError(failure)) } finally { setBusy(false) }
  }

  const disconnect = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await apiClient.delete('/api/discord/integration')
      setConfirmDisconnect(false)
      window.dispatchEvent(new Event(CONNECTION_CHANGED))
    } catch (failure) { setError(discordError(failure)) } finally { setBusy(false) }
  }

  const copyKey = async () => {
    if (!integration?.link_key) {
      setError('No link key is available. Generate a new key.')
      return
    }
    try {
      await navigator.clipboard.writeText(integration.link_key)
      setKeyCopied(true)
    } catch (failure) { setError(discordError(failure)) }
  }

  const toggleSource = async (guildId: string, enabled: boolean) => {
    setBusy(true)
    setError('')
    sourceRevision.current++
    try {
      const { data } = await apiClient.post<{ source: { id: string; discord_guild_id: string; is_active: boolean } }>('/api/discord/events/calendar-source', { guildId, enabled })
      sourceRevision.current++
      setSources(previous => [...previous.filter(source => source.discord_guild_id !== guildId), { ...data.source, source_type: 'discord_events' }])
    } catch (failure) { setError(discordError(failure)) } finally { setBusy(false) }
  }
  const saveDuration = async () => {
    const minutes = Number(defaultDuration)
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
      setError('Duration must be between 1 and 1440 minutes.')
      return
    }
    setBusy(true)
    setError('')
    try {
      const { data } = await apiClient.put<{ defaultDurationMinutes: number }>('/api/discord/events/calendar-settings', { minutes })
      setDefaultDuration(String(data.defaultDurationMinutes))
      durationDirty.current = false
    } catch (failure) { setError(discordError(failure)) } finally { setBusy(false) }
  }

  const inviteUrl = botInviteUrl || (import.meta.env.VITE_DISCORD_CLIENT_ID
    ? `https://discord.com/api/oauth2/authorize?client_id=${import.meta.env.VITE_DISCORD_CLIENT_ID}&permissions=${BOT_PERMISSIONS}&scope=bot%20applications.commands`
    : '')
  const status = error ? 'Needs attention' : loading ? 'Checking' : integration?.bot_verified
    ? 'Connected' : integration ? 'Awaiting verification' : 'Not connected'

  return (
    <Disclosure
      title="Discord Events"
      icon={<Bot />}
      trailing={<StatusBadge density="compact" tone={error ? 'warning' : integration?.bot_verified ? 'success' : 'neutral'}>{status}</StatusBadge>}
      expanded={expanded}
      onToggle={setExpanded}
      panelClassName="space-y-3 px-2 py-3"
    >
      <p className="text-sm text-muted-foreground">
        Connect Swarm Coordinator to read server events and manually publish calendar events to Discord.
        Enabled server calendars synchronize accessible events. Connecting alone does not publish or import events.
      </p>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      {!loading && !integration && (
        <Button emphasis="outline" onClick={() => { void generate() }} loading={busy}>Connect Discord</Button>
      )}
      {integration && !integration.bot_verified && (
        <div className="space-y-2">
          <p className="text-sm">DM this private link key to the bot, or use /link with the key in Discord. Do not share it.</p>
          <code className="block break-all rounded border border-border p-2 text-sm">{integration.link_key}</code>
          <div className="flex flex-wrap gap-2">
            <Button emphasis="outline" onClick={() => { void copyKey() }}>{keyCopied ? 'Key copied' : 'Copy key'}</Button>
            <Button emphasis="outline" onClick={() => { void refresh(true) }} loading={loading}>Check connection</Button>
            <Button emphasis="outline" onClick={() => { void generate() }} loading={busy}>Regenerate key</Button>
          </div>
          {integration.link_key_expires_at && <p className="text-xs text-muted-foreground">Key expires: {new Date(integration.link_key_expires_at).toLocaleString()}</p>}
        </div>
      )}
      {integration?.bot_verified && (
        <>
          <p className="text-sm">Connected as {integration.discord_username || 'Discord user'}. The same account is used for Distribution messaging.</p>
          <div className="flex flex-wrap gap-2">
            <Button emphasis="outline" onClick={() => { void refresh(true) }} loading={loading}>Check server access</Button>
            <Button emphasis="outline" intent="danger" onClick={() => setConfirmDisconnect(true)} disabled={busy}>Disconnect Discord</Button>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <label className="min-w-32 flex-1">Default duration when Discord has no end time (minutes)
              <input type="number" min="1" max="1440" step="1" disabled={busy || loading} value={defaultDuration} onChange={event => { durationDirty.current = true; setDefaultDuration(event.target.value) }} className="mt-1 w-full rounded border border-input bg-background p-2" />
            </label>
            <Button emphasis="outline" onClick={() => { void saveDuration() }} disabled={busy || loading || !defaultDuration}>Save default duration</Button>
          </div>
          <p className="text-xs text-muted-foreground">Applies to all Discord servers. Changing this does not change events in Discord.</p>
          {guilds.map(guild => {
            const source = sources.find(item => item.discord_guild_id === guild.id)
            return (
              <div key={guild.id} className="space-y-3 rounded-lg border border-border bg-card p-4 text-sm">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-medium break-words">{guild.name}</p>
                    <p className="text-muted-foreground">Read events; {guild.canCreate || guild.channels.some(channel => channel.canCreate) ? 'can create events' : 'Create Events permission needed to export'}</p>
                  </div>
                  <Switch checked={Boolean(source?.is_active)} onCheckedChange={enabled => { void toggleSource(guild.id, enabled) }} disabled={busy || !sourcesReady} label={`${guild.name} calendar sync`} />
                </div>
              </div>
            )
          })}
          {!loading && !error && guilds.length === 0 && <p className="text-sm text-muted-foreground">No shared servers found. Invite the bot to your server, then check access again.</p>}
        </>
      )}
      {inviteUrl && <Button emphasis="outline" onClick={() => window.open(inviteUrl, '_blank', 'noopener,noreferrer')}>Invite bot / update server permissions</Button>}
      {!loading && !inviteUrl && <p className="text-sm text-muted-foreground">Bot invite unavailable: the Discord client ID is not configured.</p>}
      <p className="text-xs text-muted-foreground">You and the bot must have access to the selected server and channel. Export requires Create Events. This does not enable announcement channels.</p>
      <ConfirmDialog
        open={confirmDisconnect}
        title="Disconnect Discord?"
        message="This stops Discord event access and Distribution messaging. Imported calendar copies and events already created in Discord are not deleted."
        confirmText="Disconnect"
        onConfirm={() => { void disconnect() }}
        onCancel={() => { if (!busy) setConfirmDisconnect(false) }}
      />
    </Disclosure>
  )
}
