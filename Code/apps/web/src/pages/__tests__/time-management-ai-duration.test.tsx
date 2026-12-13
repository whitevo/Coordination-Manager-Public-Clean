import '@testing-library/jest-dom/vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { installDefaultApiMocks, installEditorDomPolyfills, mockDedupedGet, mockUseAuth } from './time-management-test-harness'
import { apiClient } from '../../lib/api-client'
import type { AiPageContext } from '../../contexts/AiAssistantContext'
import type { UserEventRecord } from '../time-management-event-reconciliation'
import { calculateScheduledDuration, calculateScheduleSummary, getDurationRange, getDurationRequest, getScheduleSummaryRange, getScheduleSummaryRequest, hasUnsupportedDurationTimezone } from '../time-management-ai-duration'
import TimeManagementPage from '../TimeManagementPage'

const mocks = vi.hoisted(() => ({ setPageContext: vi.fn() }))
vi.mock('../../contexts/AiAssistantContext', () => ({
  useAiAssistant: () => ({ setPageContext: mocks.setPageContext }),
}))

function event(id: string, start: string, end: string, recurrence?: UserEventRecord['recurrence_rule']): UserEventRecord {
  return {
    id, title: 'Coordination Manager', start_time: start, end_time: end,
    description: null, meeting_link: null, location: null,
    source_type: 'manual', source_id: 'main', recurrence_rule: recurrence,
  }
}

describe('Time Management scheduled duration', () => {
  it('uses the user request for follow-up context and asks for an ambiguous period', () => {
    const history = [
      { role: 'user' as const, content: 'How many hours did I work on Coordination Manager?' },
      { role: 'assistant' as const, content: '14 hours in the last three months.' },
    ]
    const request = getDurationRequest('That seems wrong; September alone has 12 hours. What period?', history)
    expect(request?.text).toContain('Coordination Manager')
    expect(request && getDurationRange(request, new Date('2026-10-06T12:00:00Z'))).toBeNull()
    expect(getDurationRequest('Create a meeting next week', history)).toBeNull()
    const dated = getDurationRequest('September 2026', [
      ...history,
      { role: 'assistant', content: 'To calculate scheduled time, please give a date range.' },
    ])
    expect(dated && getDurationRange(dated, new Date('2026-10-06T12:00:00Z'))).toEqual({
      start: new Date('2026-09-01T00:00:00Z'), end: new Date('2026-10-01T00:00:00Z'),
    })
  })

  it('does not reuse a prior period for an unsupported new period and retains the prior title for a reference', () => {
    const history = [
      { role: 'user' as const, content: 'How many hours worked on Coordination Manager in September 2026?' },
      { role: 'assistant' as const, content: 'Here is the scheduled total.' },
    ]
    const lastWeek = getDurationRequest('How many hours was that last week?', history)
    expect(lastWeek?.text).toContain('Coordination Manager')
    expect(lastWeek && getDurationRange(lastWeek, new Date('2026-10-06T12:00:00Z'))).toBeNull()
    const november = getDurationRequest('How many hours was that in November 2026?', history)
    expect(november?.text).toContain('Coordination Manager')
    expect(november && getDurationRange(november, new Date('2026-10-06T12:00:00Z'))).toEqual({
      start: new Date('2026-11-01T00:00:00Z'), end: new Date('2026-12-01T00:00:00Z'),
    })
    expect(getDurationRequest('Calculate duration for Coordination Manager in September 2026')).not.toBeNull()
    expect(getDurationRequest('Create a time item for 2 hours')).toBeNull()
    expect(hasUnsupportedDurationTimezone('September 2026 in America/New_York')).toBe(true)
    expect(hasUnsupportedDurationTimezone('September 2026 UTC')).toBe(false)
    const rolling = getDurationRequest('How many hours worked on Coordination Manager in the last three months?')
    expect(rolling && getDurationRange(rolling, new Date('2026-10-06T12:00:00Z'))).toEqual({
      start: new Date('2026-07-06T00:00:00Z'), end: new Date('2026-10-07T00:00:00Z'),
    })
  })

  it('sums the complete requested period, recurrence exceptions, overlaps and clipped boundaries', async () => {
    const request = getDurationRequest('How many hours worked on Coordination Manager from 2026-09-01 to 2026-11-30?')
    if (!request) throw new Error('Expected duration request')
    const range = getDurationRange(request, new Date('2026-12-01T00:00:00Z'))
    if (!range) throw new Error('Expected date range')
    const rows = [
      event('one', '2026-09-01T22:00:00Z', '2026-09-02T02:00:00Z'),
      event('recurring', '2026-09-07T09:00:00Z', '2026-09-07T11:00:00Z', { type: 'weekly', exceptions: ['2026-09-14'] }),
      event('overlap', '2026-09-07T09:00:00Z', '2026-09-07T11:00:00Z'),
      event('before', '2026-08-31T23:00:00Z', '2026-09-01T01:00:00Z'),
      event('after', '2026-11-30T23:00:00Z', '2026-12-01T01:00:00Z'),
    ]
    const fetchWindow = vi.fn(async (window: { windowStart: string; windowEnd: string }) => ({
      events: rows,
      scope: { kind: 'window', ...window },
    }))
    const answer = await calculateScheduledDuration(request, range, fetchWindow)
    expect(fetchWindow).toHaveBeenCalledTimes(3)
    expect(answer).toContain('1920 minutes (32 hours) across 16 occurrences')
    expect(answer).toContain('2026-09-01 through 2026-11-30 (UTC, inclusive)')
    expect(answer).toContain('not verified time worked')
    expect(answer).toContain('imported calendar history may be missing or out of date')
  })

  it('rejects incomplete reads rather than reporting a partial total', async () => {
    const request = getDurationRequest('How many hours worked on Coordination Manager from 2026-09-01 to 2026-10-31?')
    if (!request) throw new Error('Expected duration request')
    const range = getDurationRange(request, new Date())
    if (!range) throw new Error('Expected date range')
    const fetchWindow = vi.fn()
      .mockImplementationOnce(async (window) => ({ events: [], scope: { kind: 'window', ...window } }))
      .mockRejectedValueOnce(new Error('Read failed'))
    await expect(calculateScheduledDuration(request, range, fetchWindow)).rejects.toThrow('Read failed')
  })

  it('rejects mismatched windows and ambiguous titles instead of reporting an unreliable total', async () => {
    const request = getDurationRequest('Calculate duration for Coordination Manager in September 2026')
    if (!request) throw new Error('Expected duration request')
    const range = getDurationRange(request, new Date())
    if (!range) throw new Error('Expected date range')
    await expect(calculateScheduledDuration(request, range, async () => ({
      events: [], scope: { kind: 'window', windowStart: 'wrong', windowEnd: 'wrong' },
    }))).rejects.toThrow('incomplete')
    const rows = [
      event('one', '2026-09-02T09:00:00Z', '2026-09-02T11:00:00Z'),
      { ...event('two', '2026-09-02T09:00:00Z', '2026-09-02T10:00:00Z'), title: 'Manager' },
    ]
    const answer = await calculateScheduledDuration(request, range, async window => ({
      events: rows, scope: { kind: 'window', ...window },
    }))
    expect(answer).toContain('Several titles match')
  })

  it('preserves seconds in recurring items when clipping to the requested UTC days', async () => {
    const request = getDurationRequest('How many hours worked on Coordination Manager in September 2026?')
    if (!request) throw new Error('Expected duration request')
    const range = getDurationRange(request, new Date())
    if (!range) throw new Error('Expected date range')
    const row = event('weekly', '2026-08-31T23:59:30Z', '2026-09-01T00:01:00Z', { type: 'weekly' })
    const answer = await calculateScheduledDuration(request, range, async window => ({
      events: [row], scope: { kind: 'window', ...window },
    }))
    expect(answer).toContain('7 minutes (0.12 hours) across 5 occurrences')
  })
})

describe('Time Management category summaries', () => {
  const prompt = 'summarise my this weeks time item caterogies and also differentiate the ones in past and the ones coming in future'
  const now = new Date('2026-12-06T12:00:00Z')
  const displayed = { start: new Date('2026-11-30T00:00:00Z'), end: new Date('2026-12-14T00:00:00Z') }

  it('uses the displayed range and supports follow-up periods without hijacking mutations', () => {
    const request = getScheduleSummaryRequest(prompt)
    if (!request) throw new Error('Expected category summary')
    expect(getScheduleSummaryRange(request, displayed, now)).toEqual(displayed)
    const followUp = getScheduleSummaryRequest('whats the total hout spent. summarise all from monday to today and seperate out the sunday hours', [
      { role: 'assistant', content: 'Scheduled time summary\nPeriod: 2026-11-30 through 2026-12-13' },
    ])
    expect(followUp && getScheduleSummaryRange(followUp, displayed, now)).toEqual(displayed)
    const previous = getScheduleSummaryRequest('Change the period to last week', [
      { role: 'assistant', content: 'Scheduled time summary' },
    ])
    expect(previous && getScheduleSummaryRange(previous, displayed, now)).toEqual({
      start: new Date('2026-11-23T00:00:00Z'), end: new Date('2026-11-30T00:00:00Z'),
    })
    expect(getScheduleSummaryRequest('Show the breakdown by day', [
      { role: 'assistant', content: 'Scheduled time summary' },
    ])?.byDay).toBe(true)
    expect(getScheduleSummaryRequest('Create a time item for 2 hours')).toBeNull()
    const unsupported = getScheduleSummaryRequest('Summarise time items this week in America/New_York')
    expect(unsupported && getScheduleSummaryRange(unsupported, displayed, now)).toBeNull()
  })

  it('splits past and future at now, counts Sunday separately and does not double-count categories overall', async () => {
    const rows = [
      { ...event('monday', '2026-11-30T10:00:00Z', '2026-11-30T12:00:00Z'), category_ids: ['a'] },
      { ...event('ongoing', '2026-12-06T11:00:00Z', '2026-12-06T13:00:00Z'), category_ids: ['a', 'b'] },
      { ...event('weekly', '2026-12-06T13:00:00Z', '2026-12-06T14:00:00Z', { type: 'weekly', exceptions: ['2026-12-06'] }), category_ids: ['b'] },
      { ...event('hidden', '2026-12-06T09:00:00Z', '2026-12-06T10:00:00Z'), source_id: 'hidden' },
    ]
    const answer = await calculateScheduleSummary({
      range: displayed, now, byDay: true, categories: [{ id: 'a', label: 'Work' }, { id: 'b', label: 'Meetings' }],
      includeEvent: item => item.source_id !== 'hidden',
      fetchWindow: async window => ({ events: rows, scope: { kind: 'window', ...window } }),
    })
    expect(answer).toContain('2026-11-30 through 2026-12-13')
    expect(answer).toContain('Overall: 3 hours past, 2 hours upcoming; 5 hours total')
    expect(answer).toContain('Work: 3 hours past, 1 hour upcoming')
    expect(answer).toContain('Meetings: 1 hour past, 2 hours upcoming')
    expect(answer).toContain('within this period: 3 hours past')
    expect(answer).toContain('Sundays within this period: 1 hour past, 2 hours upcoming')
    expect(answer).toContain('2026-12-06: 1 hour past, 1 hour upcoming')
    expect(answer).toContain('only once overall')
    expect(answer).toContain('not verified time worked')
  })

  it('clips midnight and period boundaries, distinguishes uncategorized items, and rejects incomplete windows', async () => {
    const range = { start: new Date('2026-12-06T00:00:00Z'), end: new Date('2026-12-07T00:00:00Z') }
    const row = event('crossing', '2026-12-05T23:00:00Z', '2026-12-06T02:00:00Z')
    const options = {
      range, now, categories: [], includeEvent: () => true,
      fetchWindow: async (window: { windowStart: string; windowEnd: string }) => ({ events: [row], scope: { kind: 'window', ...window } }),
    }
    const answer = await calculateScheduleSummary(options)
    expect(answer).toContain('Overall: 2 hours past, 0 hours upcoming')
    expect(answer).toContain('Uncategorized: 2 hours past')
    expect(answer).toContain('Sundays within this period: 2 hours past')
    await expect(calculateScheduleSummary({
      ...options, fetchWindow: async () => ({ events: [row], scope: { kind: 'window', windowStart: 'wrong', windowEnd: 'wrong' } }),
    })).rejects.toThrow('incomplete')
  })
})

describe('Time Management assistant duration access', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    installDefaultApiMocks()
    installEditorDomPolyfills()
  })

  it.each([false, true])('honors time-item access=%s before reading the requested period', async (allowed) => {
    mockUseAuth.mockReturnValue({
      isLoading: false, isAuthenticated: true, isTraveler: false,
      user: { id: 'duration-user', themePreferences: { aiSettings: { timeManagementAiAccess: { timeItems: allowed } } } },
    })
    vi.mocked(apiClient.get).mockImplementation(async (url, config) => {
      const params = config?.params
      if (url === '/api/user-events' && params && typeof params === 'object'
        && 'windowStart' in params && params.windowStart === '2026-09-01T00:00:00.000Z') {
        return { data: { events: [event('one', '2026-09-02T09:00:00Z', '2026-09-02T11:00:00Z')], scope: { kind: 'window', ...params } } }
      }
      return mockDedupedGet(url)
    })
    render(<MemoryRouter><TimeManagementPage /></MemoryRouter>)
    await waitFor(() => expect(mocks.setPageContext).toHaveBeenCalled())
    const context = mocks.setPageContext.mock.calls.map(call => call[0] as AiPageContext | null)
      .find(value => value?.pageName === 'Time Management Assistant')
    if (!context) throw new Error('Expected Time Management assistant')
    vi.mocked(apiClient.get).mockClear()

    let response: Awaited<ReturnType<AiPageContext['onSubmit']>> | undefined
    await act(async () => {
      response = await context.onSubmit('How many hours worked on Coordination Manager in September 2026?', [])
    })
    expect(response?.message).toContain(allowed ? '120 minutes (2 hours)' : 'access is off')
    const historicalReads = vi.mocked(apiClient.get).mock.calls.filter(([url, config]) => {
      const params = config?.params
      return url === '/api/user-events' && params && typeof params === 'object'
        && 'windowStart' in params && params.windowStart === '2026-09-01T00:00:00.000Z'
    })
    expect(historicalReads).toHaveLength(allowed ? 1 : 0)
    expect(vi.mocked(apiClient.post)).not.toHaveBeenCalledWith('/api/ai-chat/time-management', expect.anything())
  })

  it('does not fetch an unsupported timezone and reports historical read failures', async () => {
    mockUseAuth.mockReturnValue({
      isLoading: false, isAuthenticated: true, isTraveler: false,
      user: { id: 'duration-user', themePreferences: { aiSettings: { timeManagementAiAccess: { timeItems: true } } } },
    })
    render(<MemoryRouter><TimeManagementPage /></MemoryRouter>)
    await waitFor(() => expect(mocks.setPageContext).toHaveBeenCalled())
    const context = mocks.setPageContext.mock.calls.map(call => call[0] as AiPageContext | null)
      .find(value => value?.pageName === 'Time Management Assistant')
    if (!context) throw new Error('Expected Time Management assistant')
    vi.mocked(apiClient.get).mockClear()
    const unsupported = await context.onSubmit('How many hours worked on Coordination Manager in September 2026 in America/New_York?', [])
    expect(unsupported.message).toContain('UTC date range')
    expect(apiClient.get).not.toHaveBeenCalled()

    vi.mocked(apiClient.get).mockRejectedValueOnce(new Error('Read failed'))
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const failed = await context.onSubmit('How many hours worked on Coordination Manager in September 2026?', [])
      expect(failed.message).toContain('No total calculated')
      expect(failed.message).toContain('Read failed')
    } finally {
      consoleError.mockRestore()
    }
  })

  it.each([7, 14, 28])('summarizes the displayed %s-day range and preserves source filtering', async (days) => {
    localStorage.setItem('time-management-v1', JSON.stringify({ dayZoomLevel: days }))
    mockUseAuth.mockReturnValue({
      isLoading: false, isAuthenticated: true, isTraveler: false,
      user: { id: 'summary-user', themePreferences: { aiSettings: { timeManagementAiAccess: { timeItems: true, categories: true } } } },
    })
    vi.mocked(apiClient.get).mockImplementation(async (url, config) => {
      if (url === '/api/time-management/categories') return { data: { categories: [{ id: 'a', label: 'Work' }] } }
      const params = config?.params
      if (url === '/api/user-events' && params && typeof params === 'object' && 'windowStart' in params && 'windowEnd' in params) {
        const start = Date.parse(String(params.windowStart))
        return { data: { events: [
          { ...event('visible', new Date(start + 60 * 60_000).toISOString(), new Date(start + 2 * 60 * 60_000).toISOString()), source_id: 'mode-main', category_ids: ['a'] },
          { ...event('hidden', new Date(start + 60 * 60_000).toISOString(), new Date(start + 2 * 60 * 60_000).toISOString()), source_id: 'other' },
        ], scope: { kind: 'window', ...params } } }
      }
      return mockDedupedGet(url)
    })
    render(<MemoryRouter><TimeManagementPage /></MemoryRouter>)
    await screen.findByTestId('calendar-week-grid')
    const context = mocks.setPageContext.mock.calls.map(call => call[0] as AiPageContext | null)
      .find(value => value?.pageName === 'Time Management Assistant')
    if (!context) throw new Error('Expected Time Management assistant')
    let response: Awaited<ReturnType<AiPageContext['onSubmit']>> | undefined
    await waitFor(async () => {
      await act(async () => { response = await context.onSubmit('summarise my this weeks time item caterogies and also differentiate the ones in past and the ones coming in future', []) })
      expect(response?.message).toContain('Scheduled time summary')
    })
    const summaryRead = vi.mocked(apiClient.get).mock.calls.find(([url, config]) => url === '/api/user-events' && config?.params)
    if (!summaryRead) throw new Error('Expected bounded read')
    const params = summaryRead[1]?.params as { windowStart: string; windowEnd: string }
    expect(Date.parse(params.windowEnd) - Date.parse(params.windowStart)).toBe(days * 24 * 60 * 60_000)
    expect(response?.message).toContain('1 hour total')
    expect(response?.message).toContain('Work:')
    expect(response?.message).not.toContain('Uncategorized')
    if (!response) throw new Error('Expected summary response')
    const history: NonNullable<Parameters<AiPageContext['onSubmit']>[1]> = [
      { role: 'user', content: 'summarise my this weeks time item caterogies' },
      { role: 'assistant', content: response.message },
    ]
    let followUp: Awaited<ReturnType<AiPageContext['onSubmit']>> | undefined
    await act(async () => {
      followUp = await context.onSubmit('whats the total hout spent. summarise all from monday to today and seperate out the sunday hours', history)
    })
    expect(followUp?.message).toContain('Sundays within this period:')
    expect(followUp?.message).toContain('1 hour total')
    await act(async () => { followUp = await context.onSubmit('Show the breakdown by day', history) })
    expect(followUp?.message).toContain('By day (UTC):')
    await act(async () => { followUp = await context.onSubmit('Show the breakdown by source', history) })
    expect(followUp?.message).toContain('No summary calculated; category and daily breakdowns are supported')
    expect(apiClient.post).not.toHaveBeenCalledWith('/api/ai-chat/time-management', expect.anything())
  })

  it('does not read category summaries unless both permissions are enabled', async () => {
    mockUseAuth.mockReturnValue({
      isLoading: false, isAuthenticated: true, isTraveler: false,
      user: { id: 'summary-user', themePreferences: { aiSettings: { timeManagementAiAccess: { timeItems: true, categories: false } } } },
    })
    render(<MemoryRouter><TimeManagementPage /></MemoryRouter>)
    await waitFor(() => expect(mocks.setPageContext).toHaveBeenCalled())
    const context = mocks.setPageContext.mock.calls.map(call => call[0] as AiPageContext | null)
      .find(value => value?.pageName === 'Time Management Assistant')
    if (!context) throw new Error('Expected Time Management assistant')
    vi.mocked(apiClient.get).mockClear()
    const response = await context.onSubmit('Summarise this weeks time item categories', [])
    expect(response.message).toContain('enable Calendar time items and Categories')
    expect(apiClient.get).not.toHaveBeenCalled()
  })

  it('uses the navigated calendar range rather than assuming the current week', async () => {
    mockUseAuth.mockReturnValue({
      isLoading: false, isAuthenticated: true, isTraveler: false,
      user: { id: 'summary-user', themePreferences: { aiSettings: { timeManagementAiAccess: { timeItems: true, categories: true } } } },
    })
    vi.mocked(apiClient.get).mockImplementation(async (url, config) => {
      if (url === '/api/time-management/categories') return { data: { categories: [] } }
      const params = config?.params
      if (url === '/api/user-events' && params && typeof params === 'object' && 'windowStart' in params) {
        return { data: { events: [], scope: { kind: 'window', ...params } } }
      }
      return mockDedupedGet(url)
    })
    render(<MemoryRouter><TimeManagementPage /></MemoryRouter>)
    await screen.findByTestId('calendar-week-grid')
    const context = mocks.setPageContext.mock.calls.map(call => call[0] as AiPageContext | null)
      .find(value => value?.pageName === 'Time Management Assistant')
    if (!context) throw new Error('Expected Time Management assistant')
    let first: Awaited<ReturnType<AiPageContext['onSubmit']>> | undefined
    await waitFor(async () => {
      await act(async () => { first = await context.onSubmit('Summarise this weeks time item categories', []) })
      expect(first?.message).toContain('Scheduled time summary')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Previous week' }))
    let second: Awaited<ReturnType<AiPageContext['onSubmit']>> | undefined
    await act(async () => { second = await context.onSubmit('Summarise this weeks time item categories', []) })
    expect(first?.message).not.toBe(second?.message)
    expect(second?.message).toContain('No matching time items')
    expect(second?.message).toContain('This window does not overlap the selected period.')
  })

  it('reports category read failures without calculating a partial summary', async () => {
    mockUseAuth.mockReturnValue({
      isLoading: false, isAuthenticated: true, isTraveler: false,
      user: { id: 'summary-user', themePreferences: { aiSettings: { timeManagementAiAccess: { timeItems: true, categories: true } } } },
    })
    vi.mocked(apiClient.get).mockRejectedValue(new Error('Categories unavailable'))
    render(<MemoryRouter><TimeManagementPage /></MemoryRouter>)
    await screen.findByTestId('calendar-week-grid')
    const context = mocks.setPageContext.mock.calls.map(call => call[0] as AiPageContext | null)
      .find(value => value?.pageName === 'Time Management Assistant')
    if (!context) throw new Error('Expected Time Management assistant')
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      let response: Awaited<ReturnType<AiPageContext['onSubmit']>> | undefined
      await waitFor(async () => {
        await act(async () => { response = await context.onSubmit('Summarise this weeks time item categories', []) })
        expect(response?.message).toContain('Categories unavailable')
      })
      expect(response?.message).toContain('No summary calculated')
      expect(apiClient.get).not.toHaveBeenCalledWith('/api/user-events', expect.anything())
    } finally {
      consoleError.mockRestore()
    }
  })

  it('does not calculate using unknown source filters when the mode read fails', async () => {
    mockUseAuth.mockReturnValue({
      isLoading: false, isAuthenticated: true, isTraveler: false,
      user: { id: 'summary-user', themePreferences: { aiSettings: { timeManagementAiAccess: { timeItems: true, categories: true } } } },
    })
    const originalGet = mockDedupedGet.getMockImplementation()
    mockDedupedGet.mockImplementation(async (url: string) => {
      if (url === '/api/time-management/modes') throw new Error('Modes unavailable')
      return originalGet?.(url)
    })
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      render(<MemoryRouter><TimeManagementPage /></MemoryRouter>)
      await waitFor(() => expect(consoleError).toHaveBeenCalledWith('Failed to fetch time-management modes:', expect.any(Error)))
      const context = mocks.setPageContext.mock.calls.map(call => call[0] as AiPageContext | null)
        .find(value => value?.pageName === 'Time Management Assistant')
      if (!context) throw new Error('Expected Time Management assistant')
      vi.mocked(apiClient.get).mockClear()
      const response = await context.onSubmit('Summarise this weeks time item categories', [])
      expect(response.message).toContain('No summary calculated')
      expect(response.message).toContain('source filters are not ready')
      expect(apiClient.get).not.toHaveBeenCalled()
    } finally {
      consoleError.mockRestore()
    }
  })
})
