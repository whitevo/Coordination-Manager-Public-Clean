import { describe, expect, it } from 'vitest'
import { isMailboxMessageLink, readLinkedMailboxMessageId } from '../mailbox-links'

const MESSAGE_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'

describe('mailbox source-email links', () => {
  it('accepts portable links to one email and normalizes its ID', () => {
    expect(isMailboxMessageLink(`/mailbox?tab=mailbox&message=${MESSAGE_ID}`)).toBe(true)
    expect(readLinkedMailboxMessageId(MESSAGE_ID.toUpperCase())).toBe(MESSAGE_ID)
  })

  it.each([
    '/settings?tab=mailbox',
    `/mailbox?tab=settings&message=${MESSAGE_ID}`,
    '/mailbox?tab=mailbox&message=invalid',
    `/mailbox?tab=mailbox&message=${MESSAGE_ID}&message=${MESSAGE_ID}`,
    `/mailbox?tab=mailbox&message=${MESSAGE_ID}&open=threadView`,
    `/mailbox?\ntab=mailbox&message=${MESSAGE_ID}`,
    `//other.example/mailbox?tab=mailbox&message=${MESSAGE_ID}`,
    'javascript:alert(1)',
  ])('does not treat unsafe or unrelated note targets as source-email links (%s)', (value) => {
    expect(isMailboxMessageLink(value)).toBe(false)
  })
})
