import { apiClient } from './api-client'
import type { AiAssistantCta } from '../contexts/AiAssistantContext'

// Approval-gated settings changes from the global AI assistant. Messages that
// look like a supported settings change are sent to the proposal endpoint first;
// if the server says it is not one ("handled": false, prompt refunded) the panel
// continues with the page's own assistant as usual.

export const AI_PREFERENCE_APPLIED_EVENT = 'cm:ai-preference-applied'

export type AiPreferenceApplied =
  | { type: 'set_timezone'; timezone: string }
  | { type: 'set_calendar_type'; calendarHash: string; anyWeek: boolean }

export interface AiPreferenceProposalReply {
  message: string
  ctas?: AiAssistantCta[]
  remaining?: number
  limit?: number
}

const CHANGE_VERB = /\b(set|change|switch|update|use|make|move|put|convert|turn)\b/i
const TIMEZONE_WORD = /\btime[\s-]?zones?\b/i
const CALENDAR_TYPE_WORDS = /\b(any[\s-]?week|generic week|general week|weekly (calendar|availability|format|type|mode)|specific (dates?|weeks?|date range)|dates? (mode|format|type|range)|calendar (type|format|mode)|to dates)\b/i

/** /calendar/:hash -> hash (existing calendars only). */
export function getCalendarHashFromPath(pathname: string): string | null {
  const match = /^\/calendar\/([A-Za-z0-9_-]{1,64})\/?$/.exec(pathname)
  return match ? match[1] : null
}

/**
 * Cheap client-side gate so only likely settings changes cost a proposal call.
 * Pages whose own assistant manages timezones (Time Management, the new
 * calendar draft) keep those requests.
 */
export function shouldTryPreferenceAction(message: string, pathname: string): boolean {
  if (!CHANGE_VERB.test(message)) return false
  const ownsTimezone = pathname.startsWith('/time-management') || pathname === '/calendar' || pathname === '/calendar/'
  if (TIMEZONE_WORD.test(message) && !ownsTimezone) return true
  return getCalendarHashFromPath(pathname) !== null && CALENDAR_TYPE_WORDS.test(message)
}

interface ProposeResponse {
  handled?: boolean
  message?: string
  proposal?: { token: string; title: string; details: string[] }
  remaining?: number
  limit?: number
}

/** Returns the assistant reply, or null when the message is not a supported settings change. */
export async function requestPreferenceProposal(params: {
  message: string
  pathname: string
  preferredModel?: string
}): Promise<AiPreferenceProposalReply | null> {
  let data: ProposeResponse
  try {
    const response = await apiClient.post<ProposeResponse>('/api/ai-chat/preference-actions/propose', {
      message: params.message,
      preferredModel: params.preferredModel,
      calendarHash: getCalendarHashFromPath(params.pathname),
    })
    data = response.data
  } catch (err) {
    // An API without this endpoint falls back to the normal assistant.
    if ((err as { response?: { status?: number } }).response?.status === 404) return null
    throw err
  }
  if (!data?.handled) return null

  const counts = { remaining: data.remaining, limit: data.limit }
  if (!data.proposal) return { message: data.message || 'No changes made.', ...counts }
  return {
    message: [
      `Proposed change: ${data.proposal.title}`,
      '',
      ...data.proposal.details.map(detail => `- ${detail}`),
      '',
      'Nothing is saved until you approve.',
    ].join('\n'),
    ctas: [
      { label: 'Approve change', applyProposal: data.proposal.token },
      { label: 'Cancel', dismissProposal: true },
    ],
    ...counts,
  }
}

export interface AiPreferenceApplyOutcome {
  ok: boolean
  message: string
  applied?: AiPreferenceApplied
  /** True when trying the same approval again may succeed (network or server error). */
  retryable: boolean
}

export async function applyPreferenceProposal(token: string): Promise<AiPreferenceApplyOutcome> {
  try {
    const { data } = await apiClient.post<{ message?: string; applied?: AiPreferenceApplied }>(
      '/api/ai-chat/preference-actions/apply',
      { token },
    )
    return { ok: true, message: data.message || 'Change applied.', applied: data.applied, retryable: false }
  } catch (err) {
    const response = (err as { response?: { status?: number; data?: { message?: string } } }).response
    const status = response?.status
    const clientError = typeof status === 'number' && status >= 400 && status < 500
    return {
      ok: false,
      message: response?.data?.message || 'The change could not be applied. Nothing was changed; try again.',
      retryable: !clientError,
    }
  }
}

export function announcePreferenceApplied(applied: AiPreferenceApplied): void {
  window.dispatchEvent(new CustomEvent<AiPreferenceApplied>(AI_PREFERENCE_APPLIED_EVENT, { detail: applied }))
}
