export type AiFeedbackSurface = 'panel' | 'chat' | 'mailbox_reply'

export interface AiReplayRequest {
  path: string
  surface: 'panel' | 'chat'
  prompt: string
  kind?: 'calendar-handoff' | 'approved-calendar-handoff'
}

const REPLAY_PATHS = new Set([
  '/', '/setup', '/calendars', '/events-calendar', '/time-management',
  '/calendar', '/support', '/admin/oversight', '/settings', '/coordinate-events',
  '/mailbox', '/distribute', '/feedback', '/ai-feedback', '/ai-chat',
  '/admin/users', '/admin/network-relations', '/admin/swarm-archive',
  '/user-management', '/guardian',
])

export function isReplayPath(path: unknown): path is string {
  return typeof path === 'string' && path.length <= 200 && (
    REPLAY_PATHS.has(path) || /^\/(?:calendar|meeting)\/[a-zA-Z0-9_-]+$/.test(path)
  )
}

export function canReplayFeedback(path: unknown, surface: unknown): surface is AiReplayRequest['surface'] {
  return isReplayPath(path) && (surface === 'panel' || (surface === 'chat' && path === '/ai-chat'))
}

export function isReplayContextReady(path: string, pageName: string | null): boolean {
  if (path === '/time-management') return pageName === 'Time Management Assistant'
  if (path === '/distribute') return pageName === 'Announcement Assistant'
  if (path === '/mailbox') return pageName === 'Mailbox Automation Assistant'
  if (path === '/calendar') return pageName === 'Calendar Assistant'
  if (path.startsWith('/calendar/')) return pageName === 'Availability Assistant'
  return true
}
