import { apiClient, dedupedGet } from '@/lib/api-client'

export interface MailboxTimeItemSettings {
  enabled: boolean
  duration_minutes: number
  category_ids: string[]
  generate_description: boolean
  prompt: string
}

export interface MailTimeItemAction {
  message_id: string
  tag_id: string
  status: 'pending' | 'processing' | 'failed' | 'succeeded'
  error: string | null
}

export function readMailTimeItemActions(input: unknown): MailTimeItemAction[] {
  if (!Array.isArray(input)) throw new Error('Mailbox did not return Time Item creation statuses.')
  return input.map((entry: unknown) => {
    if (!entry || typeof entry !== 'object') throw new Error('Invalid Time Item creation status.')
    const action = entry as Record<string, unknown>
    const status = action.status
    if (typeof action.message_id !== 'string' || typeof action.tag_id !== 'string' ||
        (status !== 'pending' && status !== 'processing' && status !== 'failed' && status !== 'succeeded') ||
        (action.error !== null && typeof action.error !== 'string')) {
      throw new Error('Invalid Time Item creation status.')
    }
    return {
      message_id: action.message_id, tag_id: action.tag_id,
      status, error: action.error,
    }
  })
}

export interface MailboxTimeItemCategory {
  id: string
  mode_id: string
  label: string
}

export interface MailboxTimeItemTargets {
  modeId: string
  modeName: string
  categories: MailboxTimeItemCategory[]
}

export function defaultMailboxTimeItemSettings(): MailboxTimeItemSettings {
  return { enabled: false, duration_minutes: 30, category_ids: [], generate_description: false, prompt: '' }
}

export async function loadMailboxTimeItemTargets(): Promise<MailboxTimeItemTargets> {
  const { data } = await dedupedGet<{
    modes: Array<{ id: string; name: string }>
    activeModeId: string
  }>('/api/time-management/modes')
  const mode = data.modes.find((entry) => entry.id === data.activeModeId)
  if (!mode) throw new Error('Select an active mode in Time Management before creating a Time Item.')
  const response = await apiClient.get<{ categories: MailboxTimeItemCategory[] }>(
    '/api/time-management/categories', { params: { mode_id: mode.id } }
  )
  return { modeId: mode.id, modeName: mode.name, categories: response.data.categories }
}
