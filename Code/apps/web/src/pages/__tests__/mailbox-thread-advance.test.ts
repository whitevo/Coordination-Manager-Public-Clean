import { describe, expect, it } from 'vitest'
import {
  buildThreadAdvanceAnchor,
  pickNextMessageAfterRemoval,
  selectThreadPrefetchCandidates,
} from '../mailbox-thread-advance'

const rows = [
  { id: 'a', thread_id: 't1', is_read: true },
  { id: 'b', thread_id: 't2', is_read: true },
  { id: 'c', thread_id: 't3', is_read: true },
  { id: 'd', thread_id: 't2', is_read: true },
  { id: 'e', thread_id: 't4', is_read: false },
]

describe('pickNextMessageAfterRemoval', () => {
  it('opens the row that was directly below the removed one, not the top row', () => {
    const anchor = buildThreadAdvanceAnchor(rows, ['c'])
    const remaining = rows.filter((row) => row.id !== 'c')
    expect(pickNextMessageAfterRemoval(remaining, anchor)?.id).toBe('d')
  })

  it('skips rows from the removed conversation so the deleted email is not reopened', () => {
    const anchor = buildThreadAdvanceAnchor(rows, ['b'])
    const remaining = rows.filter((row) => row.id !== 'b')
    // c is below b; d (same thread t2) is skipped in favor of fresh conversations.
    expect(pickNextMessageAfterRemoval(remaining, anchor)?.id).toBe('c')
    const onlySibling = [{ id: 'd', thread_id: 't2' }]
    expect(pickNextMessageAfterRemoval(onlySibling, anchor)?.id).toBe('d')
  })

  it('falls back to the top row when nothing below is eligible', () => {
    const anchor = buildThreadAdvanceAnchor(rows, ['e'])
    const remaining = rows.filter((row) => row.id !== 'e')
    expect(pickNextMessageAfterRemoval(remaining, anchor)?.id).toBe('a')
    expect(pickNextMessageAfterRemoval([], anchor)).toBeNull()
  })
})

describe('selectThreadPrefetchCandidates', () => {
  it('prefers rows below the open conversation, then unread, one per conversation', () => {
    expect(selectThreadPrefetchCandidates(rows, 't3', 4)).toEqual(['d', 'e'])
    const unreadAbove = [{ id: 'u', thread_id: 't7', is_read: false }, ...rows]
    expect(selectThreadPrefetchCandidates(unreadAbove, 't3', 4)).toEqual(['d', 'e', 'u'])
  })

  it('respects the limit and skips drafts and trashed rows', () => {
    const withSkips = [
      { id: 'x', thread_id: 't9', is_draft: true },
      { id: 'y', thread_id: 't8', is_provider_trashed: true },
      ...rows,
    ]
    expect(selectThreadPrefetchCandidates(withSkips, null, 2)).toEqual(['a', 'b'])
  })
})
