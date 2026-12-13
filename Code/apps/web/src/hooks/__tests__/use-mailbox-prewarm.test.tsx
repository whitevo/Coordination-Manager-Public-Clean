import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildDefaultMailboxFilterState } from '../../pages/mailbox-filters'
import { useMailboxPrewarm } from '../use-mailbox-prewarm'

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  cache: new Map<string, unknown>(),
}))

vi.mock('../../lib/api-client', () => ({ apiClient: { get: mocks.get } }))
vi.mock('../../lib/session-data-cache', () => ({
  getSessionCacheValue: (key: string) => mocks.cache.get(key),
  setSessionCacheValue: (key: string, value: unknown) => mocks.cache.set(key, value),
}))
vi.mock('../../pages/MailboxPage', () => ({ default: () => null }))

const messages = Array.from({ length: 90 }, (_, index) => ({
  id: `message-${index}`,
  account_id: 'account',
  account: { identity_group: 'personal', address: 'test@example.com' },
  received_at: null,
  from_email: 'sender@example.com',
  is_read: index !== 65,
  is_archived: false,
  has_attachments: false,
  is_provider_trashed: false,
  is_provider_junk: false,
  is_provider_sent: false,
  user_tag_ids: [],
}))

describe('useMailboxPrewarm', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.cache.clear()
    mocks.get.mockReset()
    localStorage.clear()
    vi.stubGlobal('requestIdleCallback', undefined)
    mocks.get.mockImplementation(async (url: string, config: { params?: { offset?: number } }) => {
      if (url === '/api/mailbox/accounts') return { data: { accounts: [{ id: 'account', status: 'connected' }] } }
      if (url === '/api/mailbox/preferences/tags') return { data: { tags: [] } }
      const offset = config.params?.offset ?? 0
      return { data: { messages: messages.slice(offset, offset ? offset + 15 : 30), total: messages.length } }
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  it('continues idle preparation across pages and scans until the first matching email', async () => {
    const filter = buildDefaultMailboxFilterState([])
    filter.activeFilterId = 'preset-hide-read'
    localStorage.setItem('mailbox:filters:v5:user-1', JSON.stringify(filter))
    const { rerender, unmount } = renderHook(
      ({ pathname }) => useMailboxPrewarm('user-1', true, pathname),
      { initialProps: { pathname: '/time-management' } },
    )
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
    expect(mocks.cache.get('mailbox:messages:user-1')).toHaveLength(30)
    rerender({ pathname: '/feedback' })
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
    expect(mocks.cache.get('mailbox:messages:user-1')).toHaveLength(75)
    expect(mocks.get.mock.calls.filter(([url]) => url === '/api/mailbox/messages').map(([, config]) => config.params.offset ?? 0))
      .toEqual([0, 30, 45, 60])
    expect((mocks.cache.get('mailbox:messages:user-1') as typeof messages)[65].account.address).toBe('test@example.com')
    rerender({ pathname: '/mailbox' })
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
    expect(mocks.get).toHaveBeenCalledTimes(6)
    unmount()
  })

  it('aborts on interaction and waits before retrying', async () => {
    let resolveMessages!: (value: unknown) => void
    mocks.get.mockImplementationOnce(() => new Promise(resolve => { resolveMessages = resolve }))
    const { unmount } = renderHook(() => useMailboxPrewarm('user-1', true, '/feedback'))
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    const signal = mocks.get.mock.calls[0][1].signal as AbortSignal
    act(() => { window.dispatchEvent(new Event('pointermove')) })
    expect(signal.aborted).toBe(true)
    await act(async () => { resolveMessages({ data: { messages, total: messages.length } }) })
    await act(async () => { await vi.advanceTimersByTimeAsync(4_999) })
    expect(mocks.get).toHaveBeenCalledTimes(1)
    expect(mocks.cache.has('mailbox:messages:user-1')).toBe(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(mocks.cache.get('mailbox:messages:user-1')).toHaveLength(30)
    unmount()
  })

  it('keeps preparing messages if the accounts request fails', async () => {
    const defaultGet = mocks.get.getMockImplementation()!
    mocks.get.mockImplementation((url: string, config: { params?: { offset?: number } }) =>
      url === '/api/mailbox/accounts' ? Promise.reject(new Error('Network unavailable')) : defaultGet(url, config))
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { unmount } = renderHook(() => useMailboxPrewarm('user-1', true, '/feedback'))
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
    expect(warning).toHaveBeenCalledWith('[Mailbox] Background preparation failed:', expect.any(Error))
    expect(mocks.cache.get('mailbox:messages:user-1')).toHaveLength(30)
    unmount()
    warning.mockRestore()
  })

  it('refreshes an initially empty cache while an import is running', async () => {
    let imported = false
    const defaultGet = mocks.get.getMockImplementation()!
    mocks.get.mockImplementation(async (url: string, config: { params?: { offset?: number } }) => {
      if (url === '/api/mailbox/accounts') return { data: { accounts: [{ id: 'account', status: 'syncing' }] } }
      if (url === '/api/mailbox/messages' && !imported) return { data: { messages: [], total: 0 } }
      return defaultGet(url, config)
    })
    const { unmount } = renderHook(() => useMailboxPrewarm('user-1', true, '/feedback'))
    await act(async () => { await vi.advanceTimersByTimeAsync(25_000) })
    expect(mocks.cache.get('mailbox:messages:user-1')).toEqual([])
    imported = true
    await act(async () => { await vi.advanceTimersByTimeAsync(35_000) })
    expect(mocks.cache.get('mailbox:messages:user-1')).toHaveLength(30)
    unmount()
  })

  it('discards late results after user change or navigation to Mailbox', async () => {
    let resolveMessages!: (value: unknown) => void
    mocks.get.mockImplementationOnce(() => new Promise(resolve => { resolveMessages = resolve }))
    const { rerender, unmount } = renderHook(
      ({ userId, pathname }) => useMailboxPrewarm(userId, true, pathname),
      { initialProps: { userId: 'user-1', pathname: '/feedback' } },
    )
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    const signal = mocks.get.mock.calls[0][1].signal as AbortSignal
    rerender({ userId: 'user-2', pathname: '/mailbox' })
    expect(signal.aborted).toBe(true)
    await act(async () => { resolveMessages({ data: { messages, total: messages.length } }) })
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
    expect(mocks.cache.has('mailbox:messages:user-1')).toBe(false)
    expect(mocks.cache.has('mailbox:messages:user-2')).toBe(false)
    unmount()
  })

  it('bounds scans when no cached message matches', async () => {
    const filter = buildDefaultMailboxFilterState([])
    filter.activeFilterId = 'preset-hide-read'
    localStorage.setItem('mailbox:filters:v5:user-1', JSON.stringify(filter))
    const allRead = Array.from({ length: 300 }, (_, index) => ({ ...messages[0], id: `read-${index}` }))
    const defaultGet = mocks.get.getMockImplementation()!
    mocks.get.mockImplementation((url: string, config: { params?: { offset?: number } }) => {
      if (url !== '/api/mailbox/messages') return defaultGet(url, config)
      const offset = config.params?.offset ?? 0
      return Promise.resolve({ data: { messages: allRead.slice(offset, offset + (offset ? 15 : 30)), total: 300 } })
    })
    const { unmount } = renderHook(() => useMailboxPrewarm('user-1', true, '/feedback'))
    await act(async () => { await vi.advanceTimersByTimeAsync(70_000) })
    expect(mocks.cache.get('mailbox:messages:user-1')).toHaveLength(180)
    expect(mocks.get.mock.calls.filter(([url]) => url === '/api/mailbox/messages')).toHaveLength(11)
    unmount()
  })

  it('does not prepare data while hidden or ineligible', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    const { rerender, unmount } = renderHook(
      ({ enabled }) => useMailboxPrewarm('user-1', enabled, '/feedback'),
      { initialProps: { enabled: true } },
    )
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
    visibility.mockReturnValue('visible')
    rerender({ enabled: false })
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
    expect(mocks.get).not.toHaveBeenCalled()
    unmount()
    visibility.mockRestore()
  })
})
