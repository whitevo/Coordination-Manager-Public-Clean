import { useEffect, useId, useRef, useState } from 'react'
import { apiClient, dedupedGet } from '@/lib/api-client'
import { discordError, type DiscordEventGuild } from '@/lib/discord-events'
import { Button, Switch } from '@/components/ui'
import ConfirmDialog from './ConfirmDialog'
import { DiscordEventSettings, type DiscordGuildStatus } from './discord-event-settings'

interface ImportableDiscordEvent {
  id: string
  title: string
  startTime: string
  endTime: string | null
  hasRecurrence: boolean
}

export function DiscordEventImport({ onImported, initialGuildId }: { onImported: () => Promise<void>; initialGuildId?: string }) {
  const fieldId = useId()
  const [guilds, setGuilds] = useState<DiscordEventGuild[]>([])
  const [guildStatus, setGuildStatus] = useState<DiscordGuildStatus>('loading')
  const [guildId, setGuildId] = useState('')
  const [modes, setModes] = useState<Array<{ id: string; name: string }>>([])
  const [modeId, setModeId] = useState('')
  const [events, setEvents] = useState<ImportableDiscordEvent[]>([])
  const [endTimes, setEndTimes] = useState<Record<string, string>>({})
  const [importChoices, setImportChoices] = useState<Record<string, 'series' | 'single'>>({})
  const [results, setResults] = useState<Record<string, string>>({})
  const [confirmation, setConfirmation] = useState<{ event: ImportableDiscordEvent; version: string } | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [loading, setLoading] = useState(false)
  const [loadedGuild, setLoadedGuild] = useState('')
  const [modesAttempt, setModesAttempt] = useState(0)
  const request = useRef({ id: 0 }).current
  const preferredGuild = useRef(initialGuildId)
  useEffect(() => {
    let active = true
    async function loadModes() {
      try {
        const { data } = await dedupedGet<{ modes: Array<{ id: string; name: string }>; activeModeId?: string }>('/api/time-management/modes')
        if (!active) return
        setModes(data.modes)
        setModeId(data.modes.some(mode => mode.id === data.activeModeId) ? data.activeModeId! : data.modes[0]?.id || '')
      } catch (failure) { if (active) setError(discordError(failure)) }
    }
    void loadModes()
    return () => { active = false; request.id++ }
  }, [modesAttempt, request])
  useEffect(() => {
    const preferred = guilds.find(guild => guild.id === preferredGuild.current)
    if (preferred) preferredGuild.current = undefined
    if (!preferred && guildStatus !== 'loading') preferredGuild.current = undefined
    if ((!preferred || preferred.id === guildId) && guildId) return
    request.id++
    setGuildId(preferred?.id || guilds[0]?.id || '')
    setLoading(false)
    setEvents([])
    setResults({})
    setEndTimes({})
    setImportChoices({})
    setLoadedGuild('')
  }, [guilds, guildId, guildStatus, request])
  const loadEvents = async () => {
    preferredGuild.current = undefined
    const current = ++request.id
    setLoading(true)
    setError('')
    try {
      const { data } = await apiClient.get<{ events: ImportableDiscordEvent[] }>(`/api/discord/events/guilds/${guildId}`)
      if (current !== request.id) return
      setEvents(data.events)
      setLoadedGuild(guildId)
    } catch (failure) { if (current === request.id) setError(discordError(failure)) } finally {
      if (current === request.id) setLoading(false)
    }
  }
  const importEvent = async (event: ImportableDiscordEvent, replaceVersion?: string) => {
    setBusy(event.id)
    setError('')
    try {
      const { data } = await apiClient.post<{ alreadyImported: boolean; requiresSeriesConfirmation?: boolean; existingVersion?: string; updatedExisting?: boolean }>('/api/discord/events/import', {
        guildId, eventId: event.id, modeId,
        endTime: endTimes[event.id] ? new Date(endTimes[event.id]).toISOString() : undefined,
        ...(event.hasRecurrence ? { singleOccurrence: importChoices[event.id] === 'single' } : {}),
        ...(replaceVersion ? { replaceVersion } : {}),
      })
      if (data.requiresSeriesConfirmation) {
        if (!data.existingVersion) throw new Error('Could not confirm the existing event version. Please retry.')
        setConfirmation({ event, version: data.existingVersion })
        return
      }
      setResults(previous => ({ ...previous, [event.id]: data.updatedExisting ? 'Existing event updated to a recurring series.' : data.alreadyImported ? 'Already imported; no changes made.' : 'Imported privately into your Calendar Mode.' }))
      await onImported()
    } catch (failure) { setError(discordError(failure)) } finally { setBusy('') }
  }
  return (
    <div className="space-y-3">
      <DiscordEventSettings onGuilds={setGuilds} onGuildStatus={setGuildStatus} />
      <p className="text-sm text-muted-foreground">Import selected scheduled events as private, editable copies. Changes in Discord are not synchronized.</p>
      <p className="text-sm text-muted-foreground">To see new copies in Coordinate Events, show the Secret Swarm network and turn off Show Only Public if needed.</p>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      <label className="block text-sm" htmlFor={`${fieldId}-mode`}>Destination Calendar Mode</label>
      <select id={`${fieldId}-mode`} value={modeId} disabled={Boolean(busy)} onChange={event => setModeId(event.target.value)} className="w-full rounded border border-input bg-background p-2">
        {modes.map(mode => <option key={mode.id} value={mode.id}>{mode.name}</option>)}
      </select>
      {modes.length === 0 && <div className="space-y-2"><p className="text-sm text-muted-foreground">Open Time Management to create a Calendar Mode if you do not have one.</p><Button emphasis="outline" onClick={() => setModesAttempt(value => value + 1)}>Reload Calendar Modes</Button></div>}
      <label className="block text-sm" htmlFor={`${fieldId}-guild`}>Discord server</label>
      <select id={`${fieldId}-guild`} value={guildId} disabled={Boolean(busy) || loading || guilds.length === 0} onChange={event => {
        request.id++; preferredGuild.current = undefined; setGuildId(event.target.value); setEvents([]); setResults({}); setEndTimes({}); setImportChoices({}); setLoadedGuild('')
      }} className="w-full rounded border border-input bg-background p-2">
        {guilds.length === 0 && <option value="">{guildStatus === 'loading' ? 'Loading Discord servers...' : guildStatus === 'error' ? 'Could not load Discord servers' : guildStatus === 'disconnected' ? 'Connect Discord to see servers' : 'No accessible Discord servers'}</option>}
        {guildId && !guilds.some(guild => guild.id === guildId) && <option value={guildId}>Previously selected server is unavailable</option>}
        {guilds.map(guild => <option key={guild.id} value={guild.id}>{guild.name}</option>)}
      </select>
      {guildStatus === 'loading' && <p role="status" className="text-xs text-muted-foreground">{guilds.length ? 'Checking Discord server access...' : 'Loading Discord servers...'}</p>}
      {guildStatus === 'error' && <p role="alert" className="text-xs text-warning">{guilds.length ? 'Showing previously checked servers. Expand Discord Events to retry.' : 'Unable to load servers. Expand Discord Events to retry.'}</p>}
      <Button emphasis="outline" disabled={!guilds.some(guild => guild.id === guildId) || Boolean(busy)} loading={loading} onClick={() => { void loadEvents() }}>Load Discord events</Button>
      {loadedGuild === guildId && !loading && events.length === 0 && <p role="status" className="text-sm">No accessible scheduled events found.</p>}
      <div className="max-h-80 space-y-3 overflow-y-auto">
      {events.map(event => (
        <div key={event.id} className="space-y-2 rounded border border-border p-3">
          <h4 className="font-medium">{event.title}</h4>
          <p className="text-sm text-muted-foreground">{new Date(event.startTime).toLocaleString()}{event.endTime ? ` - ${new Date(event.endTime).toLocaleString()}` : ' - default duration applies unless an end time is entered'}</p>
          {!event.endTime && <label className="block text-sm">Optional end time (your local timezone)<input type="datetime-local" value={endTimes[event.id] || ''} onChange={change => setEndTimes(previous => ({ ...previous, [event.id]: change.target.value }))} className="mt-1 w-full rounded border border-input bg-background p-2" /></label>}
          <div className="flex items-center gap-2">
            <Switch
              label={`Import ${event.title} as a recurring series`}
              checked={event.hasRecurrence && importChoices[event.id] !== 'single'}
              disabled={!event.hasRecurrence || Boolean(busy)}
              onCheckedChange={checked => {
                setImportChoices(previous => ({ ...previous, [event.id]: checked ? 'series' : 'single' }))
                setResults(previous => {
                  const next = { ...previous }
                  delete next[event.id]
                  return next
                })
              }}
            />
            <span className="text-sm">
              {event.hasRecurrence && importChoices[event.id] !== 'single' ? 'Recurring series' : 'Single listed session'}
            </span>
          </div>
          {event.hasRecurrence
            ? <p className="text-sm text-muted-foreground">Unsupported series schedules will be reported before import.</p>
            : <p className="text-sm text-muted-foreground">This Discord event does not recur.</p>}
          {results[event.id] ? <p role="status" className="text-sm text-success">{results[event.id]}</p> : (
            <Button emphasis="outline" disabled={!modeId || Boolean(busy)} loading={busy === event.id} onClick={() => { void importEvent(event) }}>Import event</Button>
          )}
        </div>
      ))}
      </div>
      <ConfirmDialog
        open={Boolean(confirmation)}
        title="Update existing import?"
        message="This event was already imported as a single session. Replace its start, end, and recurrence with the Discord series schedule? Other edits and its current Calendar Mode will be kept."
        intent="primary"
        confirmText="Update to series"
        onCancel={() => setConfirmation(null)}
        onConfirm={() => {
          if (!confirmation) return
          const { event, version } = confirmation
          setConfirmation(null)
          void importEvent(event, version)
        }}
      />
    </div>
  )
}
