import '@testing-library/jest-dom/vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { installDefaultApiMocks, installEditorDomPolyfills, mockUseAuth } from './time-management-test-harness'
import { apiClient } from '../../lib/api-client'
import type { AiPageContext } from '../../contexts/AiAssistantContext'
import TimeManagementPage from '../TimeManagementPage'

const mocks = vi.hoisted(() => ({ setPageContext: vi.fn() }))
vi.mock('../../contexts/AiAssistantContext', () => ({
  useAiAssistant: () => ({ setPageContext: mocks.setPageContext }),
}))

const originalRequest = 'add 13:00 utc everyt day a meeting with label chillout'
const completeRequest = `${originalRequest} starting 2026-12-07 for 30 minutes`
const dailyAction = {
  type: 'create_time_item', title: 'chillout', date: '2026-12-07',
  startTime: '13:00', endTime: '13:30', timezone: 'UTC', recurrence: 'daily',
}

function setAccess(allowed: boolean) {
  mockUseAuth.mockReturnValue({
    isLoading: false, isAuthenticated: true, isTraveler: false,
    user: { id: 'ai-create-user', themePreferences: { aiSettings: { timeManagementAiAccess: { createTimeItems: allowed } } } },
  })
}

async function mountAssistant() {
  const view = render(<MemoryRouter><TimeManagementPage /></MemoryRouter>)
  await waitFor(() => expect(mocks.setPageContext).toHaveBeenCalled())
  const context = mocks.setPageContext.mock.calls.map(call => call[0] as AiPageContext | null)
    .find(value => value?.pageName === 'Time Management Assistant')
  if (!context) throw new Error('Expected Time Management assistant')
  return { context, view }
}

describe('Time Management AI time-item creation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-09T12:00:00Z'))
    vi.mocked(apiClient.post).mockReset()
    localStorage.clear()
    sessionStorage.clear()
    installDefaultApiMocks()
    installEditorDomPolyfills()
  })
  afterEach(() => vi.useRealTimers())

  it.each([false, true])('offers a calendar handoff before time-item access checks (access: %s)', async (allowed) => {
    setAccess(allowed)
    const { context } = await mountAssistant()
    const prompt = 'Create a new Coordination Calendar between 7 UTC to 14 UTC from Monday to Friday'
    const result = await context.onSubmit(prompt, [])
    expect(result.ctas).toEqual([
      { label: 'Approve and prepare calendar', to: '/calendar', prefillPrompt: prompt, autoSubmitCalendarHandoff: true },
      { label: 'Cancel', dismissProposal: true },
    ])
    expect(result.message).toContain('not a Time Management time item')
    expect(apiClient.post).not.toHaveBeenCalled()
  })

  it('does not redirect a request to create a meeting in a coordination calendar', async () => {
    setAccess(false)
    const { context } = await mountAssistant()
    const result = await context.onSubmit('Create a new Coordination Calendar meeting tomorrow at 9', [])
    expect(result.message).toContain('access is off for creating time items')
    expect(result.ctas?.[0].to).toContain('suggestAccess=createTimeItems')
  })

  it('offers the creation access setting for meeting requests when disabled', async () => {
    setAccess(false)
    const { context } = await mountAssistant()
    const result = await context.onSubmit(originalRequest, [])
    expect(result.message).toContain('access is off for creating time items')
    expect(result.ctas?.[0].to).toContain('suggestAccess=createTimeItems')
    expect(apiClient.post).not.toHaveBeenCalled()
  })

  it('proposes current view and one hour, then creates only after approval', async () => {
    setAccess(true)
    const { context } = await mountAssistant()
    vi.mocked(apiClient.post).mockResolvedValueOnce({ data: { actions: [dailyAction] } })
    let proposal: Awaited<ReturnType<AiPageContext['onSubmit']>> | undefined
    await act(async () => { proposal = await context.onSubmit(originalRequest, []) })
    expect(proposal?.message).toContain('2026-12-09 (Wednesday) (default')
    expect(proposal?.message).toContain('Repeats: Daily through 2026-12-13')
    expect(proposal?.message).toContain('13:00 - 14:00 (UTC) (default: 1 hour)')
    expect(proposal?.ctas?.map(cta => cta.label)).toEqual(['Approve and create', 'Cancel'])
    expect(apiClient.post).toHaveBeenCalledWith('/api/ai-chat/time-management', expect.objectContaining({
      currentState: expect.objectContaining({ dailyCreationDefaults: { startDate: '2026-12-09', endDate: '2026-12-13', durationMinutes: 60 } }),
    }))
    expect(apiClient.post).not.toHaveBeenCalledWith('/api/user-events', expect.anything())

    vi.mocked(apiClient.post).mockResolvedValueOnce({
      data: { event: { id: 'created', title: 'chillout', start_time: '2026-12-09T13:00:00.000Z', end_time: '2026-12-09T14:00:00.000Z' } },
    })
    let approved: Awaited<ReturnType<AiPageContext['onSubmit']>> | undefined
    await act(async () => { approved = await context.onSubmit('Approve: create the proposed time item', []) })
    expect(approved?.message).toContain('Created time item')
    expect(apiClient.post).toHaveBeenCalledWith('/api/user-events', expect.objectContaining({
      title: 'chillout', start_time: '2026-12-09T13:00:00.000Z', end_time: '2026-12-09T14:00:00.000Z',
      recurrence_rule: { type: 'custom', unit: 'day', interval: 1, endType: 'on', endDate: '2026-12-13' },
    }))
  })

  it('accepts a model clarification without triggering the automatic retry', async () => {
    setAccess(true)
    const { context } = await mountAssistant()
    vi.mocked(apiClient.post).mockResolvedValueOnce({
      data: { actions: [], needsClarification: true, explanation: 'What start date?', summary: 'More details needed.', retryToken: 'retry' },
    })
    const result = await context.onSubmit('Create a weekly meeting at 13:00 UTC', [])
    expect(result.message).toContain('What start date?')
    expect(result.evaluation?.ok).toBe(true)
  })

  it('retains the view defaults after a model asks for the missing start time', async () => {
    setAccess(true)
    const { context } = await mountAssistant()
    const request = 'Create a daily meeting called chillout'
    vi.mocked(apiClient.post).mockResolvedValueOnce({
      data: { actions: [], needsClarification: true, explanation: 'What UTC start time?', summary: 'More details needed.' },
    })
    const clarification = await context.onSubmit(request, [])
    vi.mocked(apiClient.post).mockResolvedValueOnce({ data: { actions: [dailyAction] } })
    const result = await context.onSubmit('13:00 UTC', [
      { role: 'user', content: request },
      { role: 'assistant', content: clarification.message },
    ])
    expect(result.message).toContain('2026-12-09 (Wednesday) (default')
    expect(result.message).toContain('Daily through 2026-12-13')
    expect(result.message).toContain('13:00 - 14:00 (UTC) (default: 1 hour)')
  })

  it('preserves explicit start date and duration while defaulting the recurrence end', async () => {
    setAccess(true)
    const { context } = await mountAssistant()
    vi.mocked(apiClient.post).mockResolvedValueOnce({ data: { actions: [dailyAction] } })
    const result = await context.onSubmit(completeRequest, [])
    expect(result.message).toContain('2026-12-07 (Monday)')
    expect(result.message).toContain('13:00 - 13:30 (UTC)')
    expect(result.message).toContain('Daily through 2026-12-13')
    vi.mocked(apiClient.post).mockResolvedValueOnce({
      data: { event: { id: 'explicit', title: 'chillout', start_time: '2026-12-07T13:00:00.000Z', end_time: '2026-12-07T13:30:00.000Z' } },
    })
    await act(async () => { await context.onSubmit('Approve: create the proposed time item', []) })
    expect(apiClient.post).toHaveBeenCalledWith('/api/user-events', expect.objectContaining({
      recurrence_rule: { type: 'custom', unit: 'day', interval: 1, endType: 'on', endDate: '2026-12-13' },
    }))
  })

  it('preserves an explicitly indefinite recurrence', async () => {
    setAccess(true)
    const { context } = await mountAssistant()
    vi.mocked(apiClient.post).mockResolvedValueOnce({ data: { actions: [dailyAction] } })
    const result = await context.onSubmit(`${completeRequest} forever`, [])
    expect(result.message).toContain('Daily with no end date')
    vi.mocked(apiClient.post).mockResolvedValueOnce({
      data: { event: { id: 'indefinite', title: 'chillout', start_time: '2026-12-07T13:00:00.000Z', end_time: '2026-12-07T13:30:00.000Z' } },
    })
    await act(async () => { await context.onSubmit('Approve: create the proposed time item', []) })
    expect(apiClient.post).toHaveBeenCalledWith('/api/user-events', expect.objectContaining({
      recurrence_rule: { type: 'custom', unit: 'day', interval: 1 },
    }))
  })

  it.each([[14, '2026-12-20'], [28, '2027-01-03']])('uses the full %i-day view', async (days, endDate) => {
    localStorage.setItem('time-management-v1', JSON.stringify({ dayZoomLevel: days, slotMinutes: 15 }))
    setAccess(true)
    const { context } = await mountAssistant()
    vi.mocked(apiClient.post).mockResolvedValueOnce({ data: { actions: [dailyAction] } })
    const result = await context.onSubmit(originalRequest, [])
    expect(result.message).toContain(`Daily through ${endDate}`)
    expect(result.message).toContain('13:00 - 14:00 (UTC) (default: 1 hour)')
  })

  it('uses the first date of a future view and rejects an entirely past view', async () => {
    setAccess(true)
    const { context } = await mountAssistant()
    fireEvent.click(screen.getByRole('button', { name: 'Next week' }))
    vi.mocked(apiClient.post).mockResolvedValueOnce({ data: { actions: [dailyAction] } })
    const result = await context.onSubmit(originalRequest, [])
    expect(result.message).toContain('2026-12-14 (Monday)')
    expect(result.message).toContain('Daily through 2026-12-20')
    fireEvent.click(screen.getByRole('button', { name: 'Previous week' }))
    fireEvent.click(screen.getByRole('button', { name: 'Previous week' }))
    const past = await context.onSubmit(originalRequest, [])
    expect(past.message).toContain('entirely in the past')
    expect(apiClient.post).toHaveBeenCalledTimes(1)
  })

  it('preserves explicit duration with view-derived dates', async () => {
    setAccess(true)
    const { context } = await mountAssistant()
    vi.mocked(apiClient.post).mockResolvedValueOnce({ data: { actions: [dailyAction] } })
    const result = await context.onSubmit(`${originalRequest} for 30 minutes`, [])
    expect(result.message).toContain('13:00 - 13:30 (UTC)')
    expect(result.message).toContain('Daily through 2026-12-13')
  })

  it('defaults the duration when an explicit ISO start date is supplied', async () => {
    setAccess(true)
    const { context } = await mountAssistant()
    vi.mocked(apiClient.post).mockResolvedValueOnce({ data: { actions: [{ ...dailyAction, date: '2026-12-10' }] } })
    const result = await context.onSubmit(`${originalRequest} starting 2026-12-10`, [])
    expect(result.message).toContain('2026-12-10 (Thursday)')
    expect(result.message).toContain('13:00 - 14:00 (UTC) (default: 1 hour)')
  })

  it('preserves an explicit 12-hour time range', async () => {
    setAccess(true)
    const { context } = await mountAssistant()
    vi.mocked(apiClient.post).mockResolvedValueOnce({ data: { actions: [{ ...dailyAction, endTime: '15:00' }] } })
    const result = await context.onSubmit('add a daily meeting called chillout from 1pm to 3pm UTC', [])
    expect(result.message).toContain('13:00 - 15:00 (UTC)')
    expect(result.message).not.toContain('default: 1 hour')
  })

  it('rejects a default duration crossing midnight', async () => {
    setAccess(true)
    const { context } = await mountAssistant()
    vi.mocked(apiClient.post).mockResolvedValueOnce({ data: { actions: [{ ...dailyAction, startTime: '23:30' }] } })
    const result = await context.onSubmit('add 23:30 UTC every day a meeting with label chillout', [])
    expect(result.message).toContain('cross midnight')
    expect(result.ctas).toBeUndefined()
    expect(apiClient.post).not.toHaveBeenCalledWith('/api/user-events', expect.anything())
  })

  it('does not silently ignore an explicit recurrence end', async () => {
    setAccess(true)
    const { context } = await mountAssistant()
    const result = await context.onSubmit(`${completeRequest} until 2026-12-31`, [])
    expect(result.message).toContain('Explicit recurrence ends are not supported')
    expect(apiClient.post).not.toHaveBeenCalled()
  })

  it('does not bound an explicit start after the end of the view', async () => {
    setAccess(true)
    const { context } = await mountAssistant()
    vi.mocked(apiClient.post).mockResolvedValueOnce({ data: { actions: [{ ...dailyAction, date: '2026-12-21' }] } })
    const result = await context.onSubmit(`${originalRequest} starting 2026-12-21 for 30 minutes`, [])
    expect(result.message).toContain('after the last displayed date')
    expect(result.ctas).toBeUndefined()
    expect(apiClient.post).not.toHaveBeenCalledWith('/api/user-events', expect.anything())
  })

  it('discards a daily proposal on cancellation', async () => {
    setAccess(true)
    const { context } = await mountAssistant()
    vi.mocked(apiClient.post).mockResolvedValueOnce({ data: { actions: [dailyAction] } })
    await context.onSubmit(completeRequest, [])
    const result = await context.onSubmit('Cancel: discard the proposed time item', [])
    expect(result.message).toContain('Nothing was created')
    expect(apiClient.post).not.toHaveBeenCalledWith('/api/user-events', expect.anything())
  })

  it('does not create a pending proposal after creation access is revoked', async () => {
    setAccess(true)
    const { context, view } = await mountAssistant()
    vi.mocked(apiClient.post).mockResolvedValueOnce({ data: { actions: [dailyAction] } })
    await context.onSubmit(completeRequest, [])
    setAccess(false)
    view.rerender(<MemoryRouter><TimeManagementPage /></MemoryRouter>)
    const result = await context.onSubmit('Approve: create the proposed time item', [])
    expect(result.message).toContain('access to create time items is off')
    expect(apiClient.post).not.toHaveBeenCalledWith('/api/user-events', expect.anything())
  })

  it('continues to create weekly time items after approval', async () => {
    setAccess(true)
    const { context } = await mountAssistant()
    vi.mocked(apiClient.post).mockResolvedValueOnce({ data: { actions: [{ ...dailyAction, recurrence: 'weekly' }] } })
    const proposal = await context.onSubmit('Create a weekly meeting on Monday', [])
    expect(proposal.message).toContain('Repeats: Weekly on Monday')
    vi.mocked(apiClient.post).mockResolvedValueOnce({
      data: { event: { id: 'weekly', title: 'chillout', start_time: '2026-12-07T13:00:00.000Z', end_time: '2026-12-07T13:30:00.000Z' } },
    })
    await act(async () => { await context.onSubmit('Approve: create the proposed time item', []) })
    expect(apiClient.post).toHaveBeenCalledWith('/api/user-events', expect.objectContaining({
      recurrence_rule: { type: 'weekly' },
    }))
  })

  it('rejects a non-daily proposal for the requested daily meeting', async () => {
    setAccess(true)
    const { context } = await mountAssistant()
    vi.mocked(apiClient.post).mockResolvedValueOnce({ data: { actions: [{ ...dailyAction, recurrence: 'weekly' }] } })
    const result = await context.onSubmit(completeRequest, [])
    expect(result.evaluation?.issues).toContain('The user requested a daily repeat; do not propose a non-daily time item.')
    expect(result.ctas).toBeUndefined()
    expect(apiClient.post).not.toHaveBeenCalledWith('/api/user-events', expect.anything())
  })

  it('does not propose daily local-time recurrence that cannot preserve wall time', async () => {
    setAccess(true)
    const { context } = await mountAssistant()
    vi.mocked(apiClient.post).mockResolvedValueOnce({ data: { actions: [{ ...dailyAction, timezone: 'America/New_York' }] } })
    const result = await context.onSubmit('Create a daily meeting in America/New_York on 2026-12-07 at 13:00 for 30 minutes', [])
    expect(result.message).toContain('fixed UTC times')
    expect(result.ctas).toBeUndefined()
  })
})
