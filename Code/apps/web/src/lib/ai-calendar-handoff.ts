import type { AiAssistantCta } from '../contexts/AiAssistantContext'

const CALENDAR_HANDOFF_MARKER = '[CREATE_CALENDAR_HANDOFF]'

export const CALENDAR_HANDOFF_APPROVED_EVENT = 'cm:calendar-handoff-approved'

export function isCoordinationCalendarCreationRequest(message: string): boolean {
  return !/\b(?:do not|don't|never)\s+(?:create|make|build|set up|start)\b/i.test(message)
    && !/\bhow\s+(?:(?:do|can|could|would|should)\s+(?:i|we|you)\s+)?(?:to\s+)?(?:create|make|build|set up|start)\b/i.test(message)
    && /\b(?:create|make|build|set up|start)\s+(?:(?:for\s+)?me\s+)?(?:(?:a|an|the|new|shared)\s+){0,5}coordination\s+calendar\b(?!\s+(?:meeting|event|availability)\b)/i.test(message)
}

export function calendarCreationProposal(message: string): { message: string; action: 'none'; ctas: AiAssistantCta[]; quotaConsumed: false } {
  return {
    message: 'This is a shared Coordination Calendar. Approve to open the Calendar Assistant and prepare your request. You will review the draft and create it yourself.',
    action: 'none',
    ctas: [
      { label: 'Approve and prepare calendar', to: '/calendar', prefillPrompt: message, autoSubmitCalendarHandoff: true },
      { label: 'Cancel', dismissProposal: true },
    ],
    quotaConsumed: false,
  }
}

export function extractCalendarHandoff(message: string): { message: string; handoff: boolean } {
  const handoff = message.includes(CALENDAR_HANDOFF_MARKER)
  return { message: handoff ? message.replaceAll(CALENDAR_HANDOFF_MARKER, '').trim() : message, handoff }
}
