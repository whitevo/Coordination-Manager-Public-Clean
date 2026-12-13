/**
 * Catalog of Time Management data the AI assistant may read, plus write
 * capabilities (always approval-gated). Defaults are off because calendar
 * time items can contain private notes and meeting links.
 */

export type TimeManagementAiAccessId =
  | 'timeItems'
  | 'categories'
  | 'connectedCalendars'
  | 'createTimeItems'

export interface TimeManagementAiAccessEntry {
  id: TimeManagementAiAccessId
  label: string
  data: string[]
  abilities: string[]
  status: 'active' | 'planned'
}

export const TIME_MANAGEMENT_AI_ACCESS_ENTRIES: readonly TimeManagementAiAccessEntry[] = [
  {
    id: 'timeItems',
    label: 'Calendar time items',
    data: [
      'Time item titles, descriptions, dates, times, recurrence, categories, and address fields (meeting links and locations)',
    ],
    abilities: [
      'Search visible time items by title, date range, or description text.',
      'Answer questions about what is scheduled in the current Time Management view.',
      'Find meeting links and locations attached to time items, and summarise recurrence.',
      'Calculate saved scheduled time-item durations by exact title and UTC date range; imported history may be incomplete.',
      'Summarize scheduled time in the displayed date range by category when Categories access is also enabled.',
    ],
    status: 'active',
  },
  {
    id: 'categories',
    label: 'Categories',
    data: ['Category labels and colors'],
    abilities: [
      'Filter or group time items by category.',
      'Use existing category names when creating or updating items.',
    ],
    status: 'active',
  },
  {
    id: 'connectedCalendars',
    label: 'Connected calendar sources',
    data: ['Calendar source names, enabled state, and source type'],
    abilities: [
      'Explain which connected calendars feed the visible schedule.',
      'Scope suggestions to a specific calendar source.',
    ],
    status: 'active',
  },
  {
    id: 'createTimeItems',
    label: 'Create time items (with approval)',
    data: [
      'Draft time item details taken from your request: title, date, start and end time, meeting link, daily or weekly repeat, and category',
    ],
    abilities: [
      'Propose a new time item from your request or pasted event details and ask for your approval before anything is saved.',
      'Carry over a meeting link and a weekly repeat (e.g. "Thursdays 4 PM") into the proposal.',
      'Propose daily repeats at a fixed UTC time.',
      'Nothing is created or changed without an explicit confirmation step.',
    ],
    status: 'active',
  },
] as const

export type TimeManagementAiAccessConfig = Record<TimeManagementAiAccessId, boolean>

export const DEFAULT_TIME_MANAGEMENT_AI_ACCESS: TimeManagementAiAccessConfig = TIME_MANAGEMENT_AI_ACCESS_ENTRIES.reduce(
  (acc, entry) => {
    acc[entry.id] = false
    return acc
  },
  {} as TimeManagementAiAccessConfig,
)

export function normalizeTimeManagementAiAccess(value: unknown): TimeManagementAiAccessConfig {
  const source = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
  return TIME_MANAGEMENT_AI_ACCESS_ENTRIES.reduce((acc, entry) => {
    acc[entry.id] = typeof source[entry.id] === 'boolean' ? (source[entry.id] as boolean) : false
    return acc
  }, {} as TimeManagementAiAccessConfig)
}
