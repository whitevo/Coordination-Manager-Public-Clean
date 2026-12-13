import { isAxiosError } from 'axios'

export interface DiscordEventGuild {
  id: string
  name: string
  canCreate: boolean
  channels: Array<{ id: string; name: string; type: number; canCreate: boolean; canInvite: boolean }>
}

export function isDiscordEventGuildList(value: unknown): value is DiscordEventGuild[] {
  const record = (item: unknown): item is Record<string, unknown> => typeof item === 'object' && item !== null && !Array.isArray(item)
  const id = (item: unknown) => typeof item === 'string' && /^\d{17,20}$/.test(item)
  return Array.isArray(value) && value.every(guild => record(guild)
    && id(guild.id) && typeof guild.name === 'string' && typeof guild.canCreate === 'boolean'
    && Array.isArray(guild.channels) && guild.channels.every(channel => record(channel)
      && id(channel.id) && typeof channel.name === 'string' && (channel.type === 1 || channel.type === 2)
      && typeof channel.canCreate === 'boolean' && typeof channel.canInvite === 'boolean'))
}

export interface DiscordEventSource {
  version?: string
  scheduled?: boolean
  isPublic?: boolean
  title: string
  description: string | null
  meeting_link: string | null
  location?: string | null
  start_time: string
  end_time: string
  recurrence_rule: { type?: string } | null
  recurrence_id?: string | null
}

export function discordError(error: unknown): string {
  if (isAxiosError<{ message?: string; error?: string }>(error)) {
    return error.response?.data?.message || error.response?.data?.error || error.message
  }
  return error instanceof Error ? error.message : 'Discord operation failed. Please try again.'
}

export function discordChannelFromLink(link: string | null | undefined) {
  if (!link) return null
  try {
    const url = new URL(link)
    if (url.protocol !== 'https:' || !['discord.com', 'www.discord.com'].includes(url.hostname)) return null
    const match = /^\/channels\/(\d{17,20})\/(\d{17,20})\/?$/.exec(url.pathname)
    return match ? { guildId: match[1], channelId: match[2] } : null
  } catch { return null }
}

export function appendDiscordInvite(description: string, invite: string): string {
  return description.includes(invite) ? description : [description, `Join the Discord server: ${invite}`].filter(Boolean).join('\n\n')
}

export function initialDiscordDescription(source: DiscordEventSource): string {
  // Rich-text notes can serialize an auto-link as [URL](URL).
  const text = (source.description || '').replace(/\[(https?:\/\/[^\]\s]+)\]\(\1\)/gi, '$1')
  return [text, source.meeting_link && !text.includes(source.meeting_link) ? source.meeting_link : ''].filter(Boolean).join('\n\n')
}
