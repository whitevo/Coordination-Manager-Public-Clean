import { useEffect, useId, useState } from 'react'
import { apiClient, dedupedGet } from '@/lib/api-client'
import { appendDiscordInvite, discordChannelFromLink, discordError, initialDiscordDescription, type DiscordEventGuild, type DiscordEventSource } from '@/lib/discord-events'
import { Button, Dialog, Disclosure } from '@/components/ui'
import { DiscordEventSettings, type DiscordGuildStatus } from './discord-event-settings'

interface DiscordEventExportProps {
  eventId: string
  kind: 'meeting' | 'user_event'
  disabled?: boolean
  occurrenceStart?: string
  onSavedClose?: () => void
}

export function DiscordEventExport({ disabled = false, ...props }: DiscordEventExportProps) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button emphasis="outline" disabled={disabled} onClick={() => setOpen(true)}>Discord</Button>
      {disabled && <p className="text-xs text-muted-foreground">Save your changes before exporting.</p>}
      {open && <DiscordExportDialog {...props} onClose={() => setOpen(false)} />}
    </>
  )
}

function DiscordExportDialog({ eventId, kind, occurrenceStart, onSavedClose, onClose }: Omit<DiscordEventExportProps, 'disabled'> & { onClose: () => void }) {
  const fieldId = useId()
  const [source, setSource] = useState<DiscordEventSource | null>(null)
  const [guilds, setGuilds] = useState<DiscordEventGuild[]>([])
  const [guildStatus, setGuildStatus] = useState<DiscordGuildStatus>('loading')
  const [guildId, setGuildId] = useState('')
  const [channelId, setChannelId] = useState('')
  const [location, setLocation] = useState('')
  const [invite, setInvite] = useState('')
  const [addedInvite, setAddedInvite] = useState('')
  const [draft, setDraft] = useState('')
  const [editingDescription, setEditingDescription] = useState(false)
  const [savedId, setSavedId] = useState('')
  const [chooseScope, setChooseScope] = useState(false)
  const [keepPublic, setKeepPublic] = useState(true)
  const [updateGoogle, setUpdateGoogle] = useState<boolean | undefined>()
  const editable = kind === 'user_event'
  const [singleOccurrence, setSingleOccurrence] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ url: string; alreadyExported: boolean } | null>(null)
  const [loadAttempt, setLoadAttempt] = useState(0)
  useEffect(() => {
    let active = true
    setError('')
    async function loadSource() {
      try {
        const { data } = await dedupedGet<{ source: DiscordEventSource }>('/api/discord/events/source', { params: { eventId, kind, occurrenceStart } })
        if (!active) return
        setSource(data.source)
        setDraft(initialDiscordDescription(data.source))
        setLocation(data.source.meeting_link || data.source.location || '')
        const channel = discordChannelFromLink(data.source.meeting_link || data.source.location)
        if (channel) { setGuildId(channel.guildId); setChannelId(channel.channelId) }
      } catch (failure) { if (active) setError(discordError(failure)) }
    }
    void loadSource()
    return () => { active = false }
  }, [eventId, kind, loadAttempt, occurrenceStart])
  useEffect(() => {
    if (!chooseScope) return
    let active = true
    void dedupedGet<{ links: { keepInSync: boolean }[] }>(`/api/google-sync/user-events/${eventId}/status`)
      .then(({ data }) => { if (active && data.links.length) setUpdateGoogle(data.links.some(link => link.keepInSync)) })
      .catch(() => { if (active) setError('Google copy status unavailable. Existing sync settings will be used.') })
    return () => { active = false }
  }, [chooseScope, eventId])
  const guild = guilds.find(item => item.id === guildId)
  const channel = guild?.channels.find(item => item.id === channelId)
  const recurring = Boolean(source?.recurrence_id || (source?.recurrence_rule && source.recurrence_rule.type !== 'none'))
  const canCreate = channelId ? channel?.canCreate : guild?.canCreate
  const previewDescription = !editable && addedInvite ? appendDiscordInvite(draft, addedInvite) : draft
  const needsSave = editable && !savedId && previewDescription !== (source?.description || '')
  const addInvite = (url: string) => {
    if (!/^https:\/\/(?:discord\.gg\/|discord\.com\/invite\/)[\w-]+\/?$/i.test(url)) {
      setError('Enter a valid Discord server invite URL.')
      return
    }
    setError('')
    if (editable && draft.includes(url)) return
    setAddedInvite(url)
    if (editable) setDraft(previous => appendDiscordInvite(previous, url))
  }
  const clearInvite = () => {
    if (editable && addedInvite) setDraft(previous => previous.replace(new RegExp(`(?:\\n\\n)?Join the Discord server: ${addedInvite.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`), ''))
    setAddedInvite('')
    setInvite('')
  }
  const submit = async (scope?: 'this' | 'future') => {
    if (!source) return
    if (needsSave && source.scheduled && !scope) { setChooseScope(true); return }
    setChooseScope(false)
    setBusy(true)
    setError('')
    let targetId = savedId || eventId
    let saved = Boolean(savedId)
    try {
      if (needsSave) {
        const { data } = await apiClient.post<{ eventId: string }>('/api/discord/events/description', {
          eventId, kind, occurrenceStart, description: previewDescription, version: source.version, scope,
          ...(scope === 'this' ? { keepPublic, updateGoogle } : {}),
        })
        targetId = data.eventId
        setSavedId(targetId)
        saved = true
      }
      const { data } = await apiClient.post<{ url: string; alreadyExported: boolean }>('/api/discord/events/export', {
        eventId: targetId, kind, occurrenceStart, guildId, channelId: channelId || undefined, location,
        ...(editable ? { expectedDescription: previewDescription } : { inviteUrl: addedInvite || undefined }), singleOccurrence,
      })
      setResult(data)
    } catch (failure) { setError(`${saved ? 'Calendar description saved. ' : ''}${discordError(failure)}`) } finally { setBusy(false) }
  }
  const createInvite = async () => {
    setBusy(true)
    setError('')
    try {
      const { data } = await apiClient.post<{ url: string }>('/api/discord/events/invite', { guildId, channelId })
      setInvite(data.url)
      addInvite(data.url)
    } catch (failure) { setError(discordError(failure)) } finally { setBusy(false) }
  }
  return (
    <Dialog open onClose={() => { if (!busy) { onClose(); if (savedId) onSavedClose?.() } }} dismissible={!busy} title="Create Discord Event" kind="focusModal" size="lg" showCloseButton>
      <div className="space-y-4">
        <DiscordEventSettings onGuilds={setGuilds} onGuildStatus={setGuildStatus} />
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        {!source && !error && <p role="status">Loading saved meeting details...</p>}
        {!source && error && <Button emphasis="outline" onClick={() => setLoadAttempt(value => value + 1)}>Retry meeting details</Button>}
        {source && (
          <>
            <h3 className="font-semibold">{source.title}</h3>
            <p className="text-sm text-muted-foreground">
              {new Date(source.start_time.endsWith('Z') || /[+-]\d{2}:\d{2}$/.test(source.start_time) ? source.start_time : `${source.start_time}Z`).toLocaleString()}
              {' - '}{new Date(source.end_time.endsWith('Z') || /[+-]\d{2}:\d{2}$/.test(source.end_time) ? source.end_time : `${source.end_time}Z`).toLocaleString()}
            </p>
            <label className="block text-sm" htmlFor={`${fieldId}-guild`}>Discord server</label>
            <select id={`${fieldId}-guild`} className="w-full rounded border border-input bg-background p-2" value={guildId} disabled={busy || Boolean(result) || guilds.length === 0} onChange={event => {
              setGuildId(event.target.value); setChannelId(''); if (!savedId) clearInvite()
            }}>
              <option value="">{guilds.length ? 'Choose a server' : guildStatus === 'loading' ? 'Loading Discord servers...' : guildStatus === 'error' ? 'Could not load Discord servers' : guildStatus === 'disconnected' ? 'Connect Discord to see servers' : 'No accessible Discord servers'}</option>
              {guilds.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
            {guildStatus === 'loading' && <p role="status" className="text-xs text-muted-foreground">{guilds.length ? 'Checking Discord server access...' : 'Loading Discord servers...'}</p>}
            {guildStatus === 'error' && <p role="alert" className="text-xs text-warning">{guilds.length ? 'Showing previously checked servers. Expand Discord Events to retry.' : 'Unable to load servers. Expand Discord Events to retry.'}</p>}
            <label className="block text-sm" htmlFor={`${fieldId}-channel`}>Meeting location</label>
            <select id={`${fieldId}-channel`} className="w-full rounded border border-input bg-background p-2" value={channelId} disabled={busy || Boolean(result)} onChange={event => {
              setChannelId(event.target.value); if (!savedId) clearInvite()
            }}>
              <option value="">External meeting link / location</option>
              {guild?.channels.map(item => <option key={item.id} value={item.id}>{item.name}{item.type === 1 ? ' (stage)' : ' (voice)'}</option>)}
            </select>
            {!channelId ? (
              <div>
                <label className="block text-sm" htmlFor={`${fieldId}-location`}>External location (up to 100 characters)</label>
                <input id={`${fieldId}-location`} className="w-full rounded border border-input bg-background p-2" value={location} onChange={event => setLocation(event.target.value)} disabled={busy || Boolean(result)} />
                <p className="text-xs text-muted-foreground">Use a short location label if the meeting link is too long.</p>
              </div>
            ) : null}
            {(channelId || discordChannelFromLink(source.meeting_link || location)) && (
              <div className="space-y-2 rounded border border-warning-muted bg-warning-subtle p-3">
                <p className="text-sm">People outside this server may not be able to join. Add a server invite to the Discord event description.</p>
                <label className="block text-sm" htmlFor={`${fieldId}-invite`}>Server invite URL</label>
                <input id={`${fieldId}-invite`} className="w-full rounded border border-input bg-background p-2" placeholder="https://discord.gg/..." value={invite} onChange={event => setInvite(event.target.value)} disabled={busy || Boolean(result)} />
                <div className="flex flex-wrap gap-2">
                  <Button emphasis="outline" disabled={!invite.trim() || busy || Boolean(result || savedId)} onClick={() => addInvite(invite.trim())}>Add invite to description</Button>
                  {channel?.canInvite && <Button emphasis="outline" disabled={busy || Boolean(result || savedId)} onClick={() => { void createInvite() }}>Create and add 7-day invite</Button>}
                </div>
                <p className="text-xs text-muted-foreground">Joining the server does not grant channel roles or bypass screening. Invites may expire.</p>
              </div>
            )}
            {recurring && <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={singleOccurrence} onChange={event => setSingleOccurrence(event.target.checked)} disabled={busy || Boolean(result)} />Export only the saved occurrence shown above, not the recurring series.</label>}
            <Disclosure title="Description preview" defaultExpanded>
              {editable ? <>
                {editingDescription ? <>
                  <label htmlFor={`${fieldId}-description`} className="block text-sm">Event description</label>
                  <textarea id={`${fieldId}-description`} value={draft} disabled={busy || Boolean(savedId || result)} rows={6} onChange={e => setDraft(e.target.value)} className="w-full rounded border border-input bg-background p-2 text-sm" />
                </> : <p className="whitespace-pre-wrap break-words py-2 text-sm">{draft.replace(/\[([^\]\n]+)\]\(https?:\/\/[^\s)]+\)/gi, '$1') || 'No description'}</p>}
                <Button emphasis="outline" size="compact" disabled={busy || Boolean(savedId || result)} onClick={() => setEditingDescription(value => !value)}>
                  {editingDescription ? 'Preview description' : 'Edit description'}
                </Button>
                <p className="text-xs text-muted-foreground">Create saves this full text, including links and invites, to your calendar before sending it to Discord.</p>
              </> : <p className="whitespace-pre-wrap break-words py-2 text-sm">{previewDescription || 'No description'}</p>}
              <p className="text-xs text-muted-foreground">{previewDescription.length}/1000 characters</p>
            </Disclosure>
            {guild && !canCreate && <p role="alert" className="text-sm text-warning">You and the bot need Create Events permission for this location.</p>}
            <p className="text-xs text-muted-foreground">This creates a server-only copy. Later edits and deletions are not synchronized.</p>
            {result ? (
              <p role="status" className="text-sm">{result.alreadyExported ? 'Already exported. The existing Discord event was not changed.' : 'Discord event created.'}{' '}<a className="text-primary underline" href={result.url} target="_blank" rel="noopener noreferrer">Open Discord event</a></p>
            ) : (
              <Button intent="primary" loading={busy} disabled={!canCreate || (recurring && !singleOccurrence) || previewDescription.length > 1000} onClick={() => { void submit() }}>Create event in Discord</Button>
            )}
          </>
        )}
      </div>
      {chooseScope && <Dialog open kind="focusModal" size="sm" title="Edit recurring item" description="Which calendar descriptions should change? Only the selected occurrence will be sent to Discord." onClose={() => setChooseScope(false)}>
        <div className="flex flex-col gap-2">
          {(source?.isPublic || updateGoogle !== undefined) && <p className="text-sm">For "This item only":</p>}
          {source?.isPublic && <label><input type="checkbox" checked={keepPublic} onChange={e => setKeepPublic(e.target.checked)} /> Keep public</label>}
          {updateGoogle !== undefined && <label><input type="checkbox" checked={updateGoogle} onChange={e => setUpdateGoogle(e.target.checked)} /> Update Google Calendar copy</label>}
          <Button emphasis="outline" onClick={() => void submit('this')}>This item only</Button>
          <Button intent="primary" onClick={() => void submit('future')}>This and future occurrences</Button>
          <Button emphasis="ghost" onClick={() => setChooseScope(false)}>Cancel</Button>
        </div>
      </Dialog>}
    </Dialog>
  )
}
