import { describe, expect, it, vi } from 'vitest'
import { readMailTimeItemActions } from '../mailbox-time-item'

vi.mock('@/lib/api-client', () => ({ apiClient: {}, dedupedGet: vi.fn() }))

describe('Time Item creation status reconciliation', () => {
  it('keeps successful and failed tag actions distinct', () => {
    const actions = [
      { message_id: 'email', tag_id: 'one', status: 'succeeded', error: null },
      { message_id: 'email', tag_id: 'two', status: 'failed', error: 'AI unavailable' },
    ]
    expect(readMailTimeItemActions(actions)).toEqual(actions)
  })

  it.each([undefined, {}, [{ message_id: 'email', tag_id: 'tag', status: 'unknown', error: null }],
    [{ message_id: 'email', tag_id: 'tag', status: ['pending'], error: null }]])(
    'rejects malformed statuses instead of treating creation as successful', (input) => {
      expect(() => readMailTimeItemActions(input)).toThrow()
    }
  )
})
