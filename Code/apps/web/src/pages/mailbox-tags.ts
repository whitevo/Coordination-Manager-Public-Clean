import { defaultMailboxTimeItemSettings, type MailboxTimeItemSettings } from './mailbox-time-item'

export interface MailboxTagItem {
  id: string
  label: string
  color: string
  sort_order: number
  time_item?: MailboxTimeItemSettings
}

export function normalizeMailboxTags(raw: unknown): MailboxTagItem[] {
  if (!Array.isArray(raw)) throw new Error('Invalid mailbox tag list')
  return raw
    .filter((tag: unknown): tag is MailboxTagItem => {
      if (!tag || typeof tag !== 'object') return false
      const candidate = tag as Record<string, unknown>
      return typeof candidate.id === 'string'
        && typeof candidate.label === 'string'
        && typeof candidate.color === 'string'
    })
    .map(tag => ({
      id: tag.id,
      label: tag.label,
      color: tag.color,
      sort_order: Number.isFinite(tag.sort_order) ? Number(tag.sort_order) : 0,
      time_item: tag.time_item ?? defaultMailboxTimeItemSettings(),
    }))
}
