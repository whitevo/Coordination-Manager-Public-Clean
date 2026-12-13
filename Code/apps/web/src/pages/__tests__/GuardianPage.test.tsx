import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import GuardianPage from '../GuardianPage'

const mockGet = vi.hoisted(() => vi.fn())
const mockPut = vi.hoisted(() => vi.fn())
const IMAGE_SPAM_GROUP_ID = 'a0420000-0000-4000-8000-000000000001'
vi.mock('../../lib/api-client', () => ({ apiClient: { get: mockGet, put: mockPut }, dedupedGet: mockGet }))
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false }),
}))
vi.mock('../../contexts/LearnerModeContext', () => ({
  useLearnerMode: () => ({ learnerMode: false }),
}))
vi.mock('../../components/GuardianTimeSeries', async () => {
  const { forwardRef } = await import('react')
  return { default: forwardRef(() => null) }
})
vi.mock('../../components/GuardianActionTimeSeries', async () => {
  const { forwardRef } = await import('react')
  return { default: forwardRef(() => null) }
})
vi.mock('../../components/GuardianSystemLog', async () => {
  const { forwardRef } = await import('react')
  return { default: forwardRef(() => null) }
})

const baseRow = {
  guild_id: 'guild-1',
  guild_name: 'Example server',
  channel_id: 'channel-1',
  channel_name: 'general',
  author_id: 'user-1',
  author_username: 'Example member',
  was_flagged: false,
  scanned_at: '2026-10-04T19:00:00Z',
}
const scannedRow = { ...baseRow, id: 'scanned', message_id: '1', content_preview: 'Actually scanned', skip_reason: null }
const skippedRows = [
  { ...baseRow, id: 'role', message_id: '2', content_preview: 'Role-excluded content', skip_reason: 'ignored_role' },
  { ...baseRow, id: 'channel', message_id: '3', content_preview: 'Channel-excluded content', skip_reason: 'channel_disabled' },
  { ...baseRow, id: 'parent', message_id: '4', content_preview: 'Parent-excluded content', skip_reason: 'parent_channel_disabled' },
]

function respond(url: string) {
  const parsed = new URL(url, 'http://localhost')
  if (parsed.pathname === '/api/guardian/access') return { data: { isModerator: true } }
  if (parsed.pathname === '/api/guardian/rule-groups') return { data: { groups: [] } }
  if (parsed.pathname === '/api/guardian/users') return { data: { users: [] } }
  if (parsed.pathname === '/api/guardian/stats') return { data: null }
  if (parsed.pathname === '/api/guardian/flagged') return { data: { flagged: [], total: 0 } }
  if (parsed.pathname === '/api/guardian/recent') {
    const rows = parsed.searchParams.get('include_skipped') === '1'
      ? [scannedRow, ...skippedRows]
      : [scannedRow]
    return { data: parsed.searchParams.get('count_only') === '1' ? { total: rows.length } : { messages: rows } }
  }
  throw new Error(`Unexpected request: ${url}`)
}

function recentRequests() {
  return mockGet.mock.calls
    .map(([url]) => new URL(String(url), 'http://localhost'))
    .filter(url => url.pathname === '/api/guardian/recent')
}

async function renderDashboard() {
  render(
    <MemoryRouter>
      <GuardianPage />
    </MemoryRouter>,
  )
  await screen.findByRole('switch', { name: /Show settings-skipped messages/ })
  fireEvent.click(screen.getByRole('button', { name: /Recent Scanned Messages/ }))
  await screen.findByText('Actually scanned')
}

describe('Guardian settings-skipped message filter', () => {
  beforeEach(() => {
    mockGet.mockReset()
    mockGet.mockImplementation(async (url: string) => respond(url))
  })

  describe('Guardian cross-channel image spam settings', () => {
    const settingsUrl = '/api/guardian/servers/123456789012345678/notification-channels'
    const config = {
      actions_log_channel_id: '223456789012345678',
      user_feedback_channel_id: null,
      image_spam_enabled: false,
      image_spam_timeout_seconds: 60,
    }

    beforeEach(() => {
      mockGet.mockReset()
      mockPut.mockReset()
      mockPut.mockResolvedValue({ data: config })
      mockGet.mockImplementation(async (url: string) => {
        if (url === '/api/guardian/servers') return { data: { servers: [
          { guild_id: '123456789012345678', guild_name: 'Example server', roles: [] },
        ] } }
        if (url === '/api/guardian/servers/channels') return { data: { servers: [] } }
        if (url === settingsUrl) return { data: config }
        return respond(url)
      })
    })
    afterEach(cleanup)

    async function openSettings() {
      render(<MemoryRouter initialEntries={['/guardian?tab=server-settings']}><GuardianPage /></MemoryRouter>)
      fireEvent.click(await screen.findByRole('button', { name: /Example server/ }))
      return screen.findByRole('switch', { name: /Enable cross-channel image spam protection/ })
    }

    it('loads default-off protection and saves the toggle/duration while preserving channels', async () => {
      const toggle = await openSettings()
      await waitFor(() => expect(toggle).not.toBeDisabled())
      expect(toggle).not.toBeChecked()
      expect(screen.getByRole('spinbutton', { name: /Image spam timeout/ })).toHaveValue(60)
      fireEvent.click(toggle)
      fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '300' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save server settings' }))
      await screen.findByText('Server settings saved.')
      expect(mockPut).toHaveBeenCalledWith(settingsUrl, { ...config, image_spam_enabled: true, image_spam_timeout_seconds: 300 })
    })

    it('does not replace a failed settings read with editable defaults and supports retry', async () => {
      mockGet.mockReset()
      let reads = 0
      mockGet.mockImplementation(async (url: string) => {
        if (url === settingsUrl) {
          if (++reads === 1) throw new Error('Network error')
          return { data: { ...config, image_spam_enabled: true } }
        }
        if (url === '/api/guardian/servers') return { data: { servers: [
          { guild_id: '123456789012345678', guild_name: 'Example server', roles: [] },
        ] } }
        if (url === '/api/guardian/servers/channels') return { data: { servers: [] } }
        return respond(url)
      })
      const toggle = await openSettings()
      await screen.findByRole('alert')
      expect(toggle).toBeDisabled()
      expect(screen.getByRole('button', { name: 'Save server settings' })).toBeDisabled()
      fireEvent.click(screen.getByRole('button', { name: 'Retry settings' }))
      await waitFor(() => expect(toggle).toBeChecked())
      expect(toggle).not.toBeDisabled()
    })

    it('preserves unsaved settings when saving fails', async () => {
      mockPut.mockRejectedValueOnce(new Error('Save unavailable'))
      const toggle = await openSettings()
      await waitFor(() => expect(toggle).not.toBeDisabled())
      fireEvent.click(toggle)
      fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '120' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save server settings' }))
      expect(await screen.findByRole('alert')).toHaveTextContent('Save unavailable')
      expect(toggle).toBeChecked()
      expect(screen.getByRole('spinbutton')).toHaveValue(120)
      expect(screen.queryByText('Server settings saved.')).not.toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Save server settings' }))
      await screen.findByText('Server settings saved.')
    })

    it('rejects an invalid timeout before sending an update', async () => {
      const toggle = await openSettings()
      await waitFor(() => expect(toggle).not.toBeDisabled())
      fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '0' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save server settings' }))
      expect(await screen.findByRole('alert')).toHaveTextContent('whole number')
      expect(mockPut).not.toHaveBeenCalled()
    })
  })
  afterEach(cleanup)

  it('defaults to hiding skips in both data and count requests', async () => {
    await renderDashboard()
    expect(screen.getByRole('switch', { name: /Show settings-skipped messages/ })).not.toBeChecked()
    expect(screen.getByText('Scanned')).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'Status' })).toHaveClass('w-[100px]')
    expect(screen.queryByText('Role-excluded content')).not.toBeInTheDocument()
    const requests = recentRequests()
    expect(requests).toHaveLength(2)
    expect(requests.every(url => url.searchParams.get('include_skipped') === '0')).toBe(true)
    expect(requests.some(url => url.searchParams.get('count_only') === '1')).toBe(true)
  })

  it('supports the image spam category without needing a saved regex rule group', async () => {
    await renderDashboard()
    const option = screen.getByRole('option', { name: 'Cross-channel image spam' })
    const select = option.closest('select')
    expect(select).not.toBeNull()
    fireEvent.change(select!, { target: { value: IMAGE_SPAM_GROUP_ID } })
    await waitFor(() => expect(mockGet.mock.calls.some(([url]) =>
      String(url).includes('/api/guardian/flagged?') && String(url).includes(`group_id=${IMAGE_SPAM_GROUP_ID}`))).toBe(true))
  })

  it('does not duplicate the category when the persisted system group is loaded', async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url === '/api/guardian/rule-groups') {
        return { data: { groups: [{ id: IMAGE_SPAM_GROUP_ID, name: 'Cross-channel image spam' }] } }
      }
      return respond(url)
    })
    await renderDashboard()
    expect(screen.getAllByRole('option', { name: 'Cross-channel image spam' })).toHaveLength(1)
  })

  it.each([IMAGE_SPAM_GROUP_ID, null])('shows a distinct image badge and trigger explanation for group %s', async groupId => {
    const row = {
      id: 'image-flag', guild_id: 'guild-1', guild_name: 'Example server',
      channel_id: 'channel-1', channel_name: 'general', message_id: 'image-message',
      author_id: 'user-1', author_username: 'Example member', author_display_name: null,
      content: 'Image message', referenced_content: null,
      matched_rule_group_id: groupId, matched_rule_group_name: 'Cross-channel image spam',
      matched_pattern: 'Byte-identical images in multiple channels within 60 seconds',
      matched_text: 'SHA-256: abc', source_type: 'embed', action_taken: 'flagged,deleted,timeout',
      flagged_at: '2026-10-04T19:00:00Z',
    }
    mockGet.mockImplementation(async (url: string) => {
      const parsed = new URL(url, 'http://localhost')
      if (parsed.pathname === '/api/guardian/flagged') return { data: { flagged: [row], total: 1 } }
      return respond(url)
    })
    render(<MemoryRouter><GuardianPage /></MemoryRouter>)
    const badge = await screen.findByText('Image spam')
    expect(badge.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
    expect(screen.getByTitle(/Cross-channel image spam: Identical image/)).toBeInTheDocument()
    fireEvent.click(screen.getByText('Image message'))
    expect(screen.getByText('Identical image posted across multiple channels within 60 seconds.')).toBeInTheDocument()
    expect(screen.getByTitle('User was temporarily muted (Discord timeout)')).toBeInTheDocument()
  })

  it('shows the system group as identification-only and navigates to per-server settings', async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url === '/api/guardian/rule-groups') return { data: { groups: [{
        id: IMAGE_SPAM_GROUP_ID, name: 'Cross-channel image spam', is_enabled: true,
        guardian_rules: [{ count: 0 }],
      }] } }
      if (url === '/api/guardian/servers' || url === '/api/guardian/servers/channels') return { data: { servers: [] } }
      return respond(url)
    })
    render(<MemoryRouter initialEntries={['/guardian?tab=configuration']}><GuardianPage /></MemoryRouter>)
    await screen.findByText('System detector')
    expect(screen.queryByRole('button', { name: 'Delete group' })).not.toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: /Cross-channel image spam enabled/ })).not.toBeInTheDocument()
    expect(screen.queryByText('No rules in this group yet')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Configure in Server Settings' }))
    await screen.findByText('No servers found. The bot will sync server roles automatically when it connects to Discord.')
  })

  it('includes skipped rows with explicit reasons and restores the default when cleared', async () => {
    await renderDashboard()
    fireEvent.click(screen.getByRole('switch', { name: /Show settings-skipped messages/ }))
    await screen.findByTitle('Skipped: Ignored role')
    expect(screen.getByTitle('Skipped: Channel not monitored')).toBeInTheDocument()
    expect(screen.getByTitle('Skipped: Parent channel not monitored')).toBeInTheDocument()
    expect(screen.getAllByText('Skipped')).toHaveLength(3)
    expect(screen.getByText('Parent channel not monitored')).toHaveClass('truncate')
    fireEvent.click(screen.getByText('Parent-excluded content'))
    expect(screen.getByText('Skipped: Parent channel not monitored')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Recent Scanned Messages/ })).toHaveTextContent('(4)')
    const includedRequests = recentRequests().filter(url => url.searchParams.get('include_skipped') === '1')
    expect(includedRequests.some(url => url.searchParams.get('count_only') === '1')).toBe(true)
    expect(includedRequests.some(url => url.searchParams.get('skip_count') === '1')).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }))
    await waitFor(() => expect(screen.queryByTitle('Skipped: Ignored role')).not.toBeInTheDocument())
    expect(screen.getByRole('switch', { name: /Show settings-skipped messages/ })).not.toBeChecked()
    expect(screen.getByText('Actually scanned')).toBeInTheDocument()
  })

  it('resets recent-message pagination when changing the skip filter', async () => {
    mockGet.mockImplementation(async (url: string) => {
      const result = respond(url)
      const parsed = new URL(url, 'http://localhost')
      if (parsed.pathname === '/api/guardian/recent' && parsed.searchParams.get('count_only') === '1') {
        return { data: { total: 50 } }
      }
      return result
    })
    await renderDashboard()
    fireEvent.click(screen.getAllByRole('button', { name: 'Next page' })[0])
    await waitFor(() => expect(recentRequests().some(url => url.searchParams.get('offset') === '20')).toBe(true))
    mockGet.mockClear()
    fireEvent.click(screen.getByRole('switch', { name: /Show settings-skipped messages/ }))
    await screen.findByTitle('Skipped: Ignored role')
    expect(recentRequests().every(url => url.searchParams.get('offset') === '0')).toBe(true)
  })

  it('does not let an older in-flight response override the new filter', async () => {
    await renderDashboard()
    const pending: Array<() => void> = []
    mockGet.mockImplementation((url: string) => {
      const parsed = new URL(url, 'http://localhost')
      if (parsed.pathname === '/api/guardian/recent' && parsed.searchParams.get('include_skipped') === '1') {
        return new Promise(resolve => { pending.push(() => resolve(respond(url))) })
      }
      return Promise.resolve(respond(url))
    })
    fireEvent.click(screen.getByRole('switch', { name: /Show settings-skipped messages/ }))
    await waitFor(() => expect(pending).toHaveLength(2))
    fireEvent.click(screen.getByRole('switch', { name: /Show settings-skipped messages/ }))
    await waitFor(() => expect(recentRequests().filter(url => url.searchParams.get('include_skipped') === '0')).toHaveLength(4))
    await act(async () => { pending.forEach(resolve => resolve()) })
    expect(screen.queryByTitle('Skipped: Ignored role')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Recent Scanned Messages/ })).toHaveTextContent('(1)')
  })
})

describe('Guardian dashboard date filters', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    mockGet.mockReset()
    mockGet.mockImplementation(async (url: string) => respond(url))
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it.each([1, 23])('includes new scans at %s:13 local time', async hour => {
    const now = new Date(2026, 9, 25, hour, 13)
    vi.setSystemTime(now)
    mockGet.mockImplementation(async (url: string) => {
      const parsed = new URL(url, 'http://localhost')
      if (parsed.pathname !== '/api/guardian/recent') return respond(url)
      const since = parsed.searchParams.get('since')
      const until = parsed.searchParams.get('until')
      const included = (!since || new Date(since) <= now) && (!until || new Date(until) >= now)
      return {
        data: parsed.searchParams.get('count_only') === '1'
          ? { total: included ? 1 : 0 }
          : { messages: included ? [{ ...scannedRow, scanned_at: now.toISOString() }] : [] },
      }
    })

    await renderDashboard()
    expect(recentRequests()).toHaveLength(2)
    for (const request of recentRequests()) {
      expect(request.searchParams.get('since')).toBe(new Date(2026, 9, 11).toISOString())
      expect(request.searchParams.get('until')).toBe(now.toISOString())
    }
  })

  it('uses the same inclusive local-day boundaries for tables and stats', async () => {
    vi.setSystemTime(new Date(2026, 9, 25, 12))
    await renderDashboard()
    fireEvent.click(screen.getByRole('switch', { name: 'Use NOW as To date' }))
    fireEvent.change(screen.getByLabelText('From:'), { target: { value: '2026-10-25' } })
    fireEvent.change(screen.getByLabelText('To:'), { target: { value: '2026-10-25' } })

    await waitFor(() => {
      for (const endpoint of ['recent', 'flagged', 'stats']) {
        const requests = mockGet.mock.calls
          .map(([url]) => new URL(String(url), 'http://localhost'))
          .filter(url => url.pathname === `/api/guardian/${endpoint}`)
        const latest = requests.at(-1)
        expect(latest?.searchParams.get('since')).toBe(new Date(2026, 9, 25).toISOString())
        expect(latest?.searchParams.get('until')).toBe(new Date(2026, 9, 25, 23, 59, 59, 999).toISOString())
      }
    })
  })

  it('defaults To to NOW and rolls the selected period forward on refresh', async () => {
    vi.setSystemTime(new Date(2026, 9, 25, 23, 58))
    await renderDashboard()
    expect(screen.getByLabelText('To:')).toHaveValue('NOW')
    expect(screen.getByLabelText('To:')).toHaveAttribute('readonly')
    expect(screen.getByRole('switch', { name: 'Use NOW as To date' })).toBeChecked()
    expect(screen.getByLabelText('From:')).toHaveValue('2026-10-11')

    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 9, 26, 0, 2))
    mockGet.mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh Now' }))
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })

    expect(screen.getByLabelText('From:')).toHaveValue('2026-10-12')
    expect(screen.getByLabelText('To:')).toHaveValue('NOW')
    for (const request of recentRequests()) {
      expect(request.searchParams.get('since')).toBe(new Date(2026, 9, 12).toISOString())
      const until = new Date(request.searchParams.get('until') || '')
      expect(until >= new Date(2026, 9, 26, 0, 2)).toBe(true)
      expect(until < new Date(2026, 9, 26, 0, 3)).toBe(true)
    }
    expect(recentRequests()).toHaveLength(2)
  })

  it('keeps fixed dates on refresh and can return to a rolling NOW period', async () => {
    vi.setSystemTime(new Date(2026, 9, 25, 23, 58))
    await renderDashboard()
    fireEvent.click(screen.getByRole('switch', { name: 'Use NOW as To date' }))
    expect(screen.getByLabelText('To:')).toHaveAttribute('type', 'date')
    expect(screen.getByLabelText('To:')).toHaveValue('2026-10-25')
    await waitFor(() => expect(recentRequests().at(-1)?.searchParams.get('until'))
      .toBe(new Date(2026, 9, 25, 23, 59, 59, 999).toISOString()))

    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 9, 26, 0, 2))
    mockGet.mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh Now' }))
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(screen.getByLabelText('From:')).toHaveValue('2026-10-11')
    expect(screen.getByLabelText('To:')).toHaveValue('2026-10-25')
    expect(recentRequests()).toHaveLength(2)
    expect(recentRequests().every(request => request.searchParams.get('until') ===
      new Date(2026, 9, 25, 23, 59, 59, 999).toISOString())).toBe(true)

    fireEvent.click(screen.getByRole('switch', { name: 'Use NOW as To date' }))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(screen.getByLabelText('To:')).toHaveValue('NOW')
    expect(screen.getByLabelText('From:')).toHaveValue('2026-10-12')
  })

  it('keeps a manually chosen From date while NOW advances', async () => {
    vi.setSystemTime(new Date(2026, 9, 25, 23, 58))
    await renderDashboard()
    fireEvent.change(screen.getByLabelText('From:'), { target: { value: '2026-10-01' } })
    await waitFor(() => expect(recentRequests().at(-1)?.searchParams.get('since'))
      .toBe(new Date(2026, 9, 1).toISOString()))

    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 9, 26, 0, 2))
    mockGet.mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh Now' }))
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(screen.getByLabelText('From:')).toHaveValue('2026-10-01')
    expect(recentRequests()).toHaveLength(2)
    expect(recentRequests().every(request => request.searchParams.get('since') ===
      new Date(2026, 9, 1).toISOString())).toBe(true)
  })

  it('clears NOW and its bounds when all filters are cleared', async () => {
    vi.setSystemTime(new Date(2026, 9, 25, 12))
    await renderDashboard()
    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }))
    await waitFor(() => {
      expect(recentRequests().at(-1)?.searchParams.has('since')).toBe(false)
      expect(recentRequests().at(-1)?.searchParams.has('until')).toBe(false)
    })
    expect(screen.getByRole('switch', { name: 'Use NOW as To date' })).not.toBeChecked()
    expect(screen.getByLabelText('To:')).toHaveValue('')
    expect(screen.getByLabelText('From:')).toHaveValue('')
  })

  it.each([
    { period: '1 Day', since: '2026-10-25' },
    { period: '1 Week', since: '2026-10-19' },
    { period: '1 Month', since: '2026-09-26' },
    { period: 'All', since: '' },
  ])('rolls the $period preset on refresh', async ({ period, since }) => {
    vi.setSystemTime(new Date(2026, 9, 25, 23, 58))
    await renderDashboard()
    fireEvent.click(screen.getByRole('radio', { name: period }))
    await act(async () => {})
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 9, 26, 0, 2))
    mockGet.mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh Now' }))
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(screen.getByLabelText('From:')).toHaveValue(since)
    expect(recentRequests()).toHaveLength(2)
    const expectedSince = since ? new Date(`${since}T00:00:00`).toISOString() : null
    expect(recentRequests().every(request => request.searchParams.get('since') === expectedSince)).toBe(true)
  })

  it('uses fresh NOW bounds when the page is reopened', async () => {
    vi.setSystemTime(new Date(2026, 9, 25, 23, 58))
    await renderDashboard()
    cleanup()
    mockGet.mockClear()
    const nextDay = new Date(2026, 9, 26, 0, 2)
    vi.setSystemTime(nextDay)
    await renderDashboard()
    expect(screen.getByLabelText('From:')).toHaveValue('2026-10-12')
    expect(screen.getByLabelText('To:')).toHaveValue('NOW')
    expect(recentRequests().every(request => request.searchParams.get('until') === nextDay.toISOString())).toBe(true)
  })
})
