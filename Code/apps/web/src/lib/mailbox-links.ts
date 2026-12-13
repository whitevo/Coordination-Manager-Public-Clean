export function readLinkedMailboxMessageId(value: string | null): string | null {
  return value && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
    ? value.toLowerCase()
    : null
}

export function isMailboxMessageLink(value: string): boolean {
  if (!value.startsWith('/mailbox?') || !isSafeNoteLinkTarget(value)) return false
  const url = new URL(value, 'https://mailbox.invalid')
  return url.pathname === '/mailbox' && !url.hash &&
    url.searchParams.getAll('tab').length === 1 && url.searchParams.get('tab') === 'mailbox' &&
    url.searchParams.getAll('message').length === 1 &&
    readLinkedMailboxMessageId(url.searchParams.get('message')) !== null &&
    [...url.searchParams.keys()].every((key) => key === 'tab' || key === 'message')
}
import { isSafeNoteLinkTarget } from './note-link-utils'
