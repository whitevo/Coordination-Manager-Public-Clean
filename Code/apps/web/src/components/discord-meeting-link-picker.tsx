import { useId, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { apiClient } from '@/lib/api-client'
import { appendDiscordInvite, discordChannelFromLink, discordError, type DiscordEventGuild } from '@/lib/discord-events'
import { Button } from '@/components/ui'
import { DiscordEventSettings, type DiscordGuildStatus } from './discord-event-settings'

interface DiscordMeetingLinkPickerProps {
  link: string
  onLinkChange: (link: string) => void
  onDescriptionChange: Dispatch<SetStateAction<string>>
}

export function DiscordMeetingLinkPicker({ link, onLinkChange, onDescriptionChange }: DiscordMeetingLinkPickerProps) {
  const fieldId = useId()
  const linkedChannel = discordChannelFromLink(link)
  const linkRef = useRef(link)
  linkRef.current = link
  const [guilds, setGuilds] = useState<DiscordEventGuild[]>([])
  const [status, setStatus] = useState<DiscordGuildStatus>('loading')
  const [selectedGuildId, setSelectedGuildId] = useState(linkedChannel?.guildId || '')
  const [invite, setInvite] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const guildId = selectedGuildId || guilds[0]?.id || ''
  const guild = guilds.find(item => item.id === guildId)
  const channelId = linkedChannel?.guildId === guildId ? linkedChannel.channelId : ''
  const channel = guild?.channels.find(item => item.id === channelId)

  const addInvite = () => {
    try {
      const url = new URL(invite.trim())
      if (url.protocol !== 'https:' || url.username || url.password || url.port
        || !((url.hostname === 'discord.gg' && /^\/[\w-]+\/?$/.test(url.pathname))
          || (url.hostname === 'discord.com' && /^\/invite\/[\w-]+\/?$/.test(url.pathname)))) {
        throw new Error('Use an https://discord.gg/ or https://discord.com/invite/ URL.')
      }
      onDescriptionChange(previous => appendDiscordInvite(previous, url.origin + url.pathname.replace(/\/$/, '')))
      setError('')
    } catch (failure) {
      setError(failure instanceof TypeError ? 'Enter a valid Discord server invite URL.' : discordError(failure))
    }
  }

  const createInvite = async () => {
    setBusy(true)
    setError('')
    try {
      const { data } = await apiClient.post<{ url: string }>('/api/discord/events/invite', { guildId, channelId })
      setInvite(data.url)
      const current = discordChannelFromLink(linkRef.current)
      if (current?.guildId === guildId && current.channelId === channelId) {
        onDescriptionChange(previous => appendDiscordInvite(previous, data.url))
      } else {
        setError('Invite created, but the meeting channel changed. Review the invite before adding it to the details.')
      }
    } catch (failure) {
      setError(discordError(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-2">
      <DiscordEventSettings onGuilds={setGuilds} onGuildStatus={setStatus} />
      <label className="block text-xs" htmlFor={`${fieldId}-guild`}>Discord server</label>
      <select id={`${fieldId}-guild`} className="w-full rounded border border-input bg-background p-2 text-sm" value={guildId} disabled={busy || guilds.length === 0} onChange={event => setSelectedGuildId(event.target.value)}>
        {!guildId && <option value="">{status === 'loading' ? 'Loading Discord servers...' : status === 'error' ? 'Could not load Discord servers' : 'No accessible Discord servers'}</option>}
        {guildId && !guild && <option value={guildId}>Previously selected server is unavailable</option>}
        {guilds.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
      {status === 'loading' && <p role="status" className="text-xs text-muted-foreground">{guilds.length ? 'Checking Discord server access...' : 'Loading Discord servers...'}</p>}
      {status === 'error' && <p role="alert" className="text-xs text-warning">Unable to refresh Discord servers. Expand Discord Events to retry.</p>}
      <label className="block text-xs" htmlFor={`${fieldId}-channel`}>Voice or stage channel</label>
      <select id={`${fieldId}-channel`} className="w-full rounded border border-input bg-background p-2 text-sm" value={channelId} disabled={busy || !guild} onChange={event => {
        if (event.target.value) onLinkChange(`https://discord.com/channels/${guildId}/${event.target.value}`)
      }}>
        <option value="">Select a channel</option>
        {channelId && !channel && <option value={channelId}>Previously selected channel is unavailable</option>}
        {guild?.channels.map(item => <option key={item.id} value={item.id}>{item.name}{item.type === 1 ? ' (stage)' : ' (voice)'}</option>)}
      </select>
      {linkedChannel && (
        <div className="space-y-2 rounded border border-warning-muted bg-warning-subtle p-2">
          <p className="text-xs">People outside the server may not be able to join. Add a server invite to the meeting details.</p>
          <label className="block text-xs" htmlFor={`${fieldId}-invite`}>Server invite URL</label>
          <input id={`${fieldId}-invite`} className="w-full rounded border border-input bg-background p-2 text-sm" placeholder="https://discord.gg/..." value={invite} disabled={busy} onChange={event => setInvite(event.target.value)} />
          <div className="flex flex-wrap gap-2">
            <Button emphasis="outline" size="compact" disabled={busy || !invite.trim()} onClick={addInvite}>Add invite to details</Button>
            {channel?.canInvite && <Button emphasis="outline" size="compact" loading={busy} onClick={() => { void createInvite() }}>Create and add 7-day invite</Button>}
          </div>
          <p className="text-xs text-muted-foreground">Invites do not bypass channel roles or server screening, and may expire.</p>
        </div>
      )}
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
    </div>
  )
}
