import '@testing-library/jest-dom/vitest'
import { addDays, startOfWeek } from 'date-fns'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { getWeekEventWindow, type UserEventWindow } from '../../lib/user-event-window'
import type { UserEventRecord } from '../time-management-event-reconciliation'
import { installDefaultApiMocks, installEditorDomPolyfills, mockDedupedGet, mockUseAuth } from './time-management-test-harness'
import { apiClient } from '../../lib/api-client'
import TimeManagementPage from '../TimeManagementPage'

interface Read {
  window: UserEventWindow
  resolve: (events: UserEventRecord[]) => void
  reject: (error: Error) => void
}
let reads: Read[]
const week = startOfWeek(new Date(), { weekStartsOn: 1 })
const visibleWindow = getWeekEventWindow(week)
const master: UserEventRecord = {
  id: 'series', title: 'Weekly master', description: null, meeting_link: null, location: null,
  start_time: `${visibleWindow.windowStart.slice(0, 10)}T09:00:00Z`,
  end_time: `${visibleWindow.windowStart.slice(0, 10)}T10:00:00Z`,
  recurrence_rule: { type: 'weekly' }, source_type: 'manual', source_id: 'mode-main',
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  reads = []
  mockUseAuth.mockReturnValue({ isLoading: false, isAuthenticated: true, isTraveler: false, user: { id: crypto.randomUUID() } })
  installDefaultApiMocks()
  installEditorDomPolyfills()
  const defaultGet = mockDedupedGet.getMockImplementation()
  mockDedupedGet.mockImplementation(async (url: string, config?: { params?: UserEventWindow }) => {
    if (url !== '/api/user-events') return defaultGet?.(url)
    if (!config?.params) throw new Error('Expected scoped event parameters')
    const params = config.params
    const events = await new Promise<UserEventRecord[]>((resolve, reject) => {
      reads.push({ window: params, resolve, reject })
    })
    return { data: { events } }
  })
  vi.mocked(apiClient.get).mockImplementation(async (url, config) => mockDedupedGet(url, config))
})

afterEach(() => {
  vi.useRealTimers()
})

async function mount() {
  const view = render(<MemoryRouter><TimeManagementPage /></MemoryRouter>)
  await waitFor(() => expect(reads).toHaveLength(1))
  return view
}
async function complete(index: number, events: UserEventRecord[]) {
  await act(async () => { reads[index].resolve(events) })
}
async function refresh() {
  const previous = reads.length
  fireEvent(window, new StorageEvent('storage', {
    key: 'coord-time-management-sync-ping', newValue: JSON.stringify({ tabId: 'other-tab', reason: 'event-deleted' }),
  }))
  await waitFor(() => expect(reads.length).toBe(previous + 1))
}

async function deleteSeries() {
  fireEvent.contextMenu((await screen.findAllByText(master.title))[0], { clientX: 100, clientY: 100 })
  fireEvent.click(screen.getByRole('menuitem', { name: 'Delete Item' }))
  fireEvent.click(screen.getByRole('button', { name: 'All items in the series' }))
  await waitFor(() => expect(apiClient.delete).toHaveBeenCalledWith('/api/user-events/series'))
}

function occurrenceElements(title: string): Element[] {
  return Array.from(screen.getByTestId('calendar-week-grid').querySelectorAll('[data-time-management-item="true"]'))
    .filter((element) => element.textContent?.includes(title))
}

describe('scoped event read ordering', () => {
  it.each([
    new Date(2026, 10, 7, 12),
    new Date(2026, 6, 11, 12),
    new Date(2026, 2, 28, 12),
    new Date(2026, 9, 24, 12),
  ])('keeps Sunday recurrences visible at every week zoom around %s', async (today) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(today)
    const monday = startOfWeek(today, { weekStartsOn: 1 })
    const sunday = getWeekEventWindow(addDays(monday, 6)).windowStart.slice(0, 10)
    const sundayMaster = {
      ...master, id: 'sunday-series', title: 'Sunday recurrence',
      start_time: `${sunday}T14:30:00Z`, end_time: `${sunday}T15:00:00Z`,
    }
    await mount()
    await complete(0, [sundayMaster])
    expect(occurrenceElements(sundayMaster.title)).toHaveLength(1)
    expect(occurrenceElements(sundayMaster.title)[0].closest('[data-time-management-day-index]'))
      .toHaveAttribute('data-time-management-day-index', '6')

    fireEvent.click(screen.getByRole('button', { name: 'Show 2 weeks' }))
    await waitFor(() => expect(reads).toHaveLength(2))
    await complete(1, [sundayMaster])
    expect(occurrenceElements(sundayMaster.title)).toHaveLength(2)

    fireEvent.click(screen.getByRole('button', { name: 'Show 4 weeks' }))
    await waitFor(() => expect(reads).toHaveLength(4))
    await complete(2, [sundayMaster])
    await complete(3, [sundayMaster])
    expect(occurrenceElements(sundayMaster.title)).toHaveLength(4)
    expect(occurrenceElements(sundayMaster.title).map(element =>
      element.closest('[data-time-management-day-index]')?.getAttribute('data-time-management-day-index')
    )).toEqual(['6', '13', '20', '27'])

    fireEvent.click(screen.getByRole('button', { name: 'Show 2 weeks' }))
    fireEvent.click(screen.getByRole('button', { name: 'Show 1 week' }))
    expect(occurrenceElements(sundayMaster.title)).toHaveLength(1)
  })

  it.each([6_000, 61_000])('keeps a locally deleted series out of multiweek reads after %i ms', async (elapsed) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const keptMaster = { ...master, id: 'kept-series', title: 'Kept weekly master' }
    await mount()
    await complete(0, [master, keptMaster])
    await deleteSeries()
    expect(screen.queryAllByText(master.title)).toHaveLength(0)
    vi.setSystemTime(Date.now() + elapsed)

    fireEvent.click(screen.getByRole('button', { name: 'Show 2 weeks' }))
    await waitFor(() => expect(reads).toHaveLength(2))
    await complete(1, [master, keptMaster])
    expect(screen.queryAllByText(master.title)).toHaveLength(0)
    expect(occurrenceElements(keptMaster.title)).toHaveLength(2)

    fireEvent.click(screen.getByRole('button', { name: 'Show 4 weeks' }))
    await waitFor(() => expect(reads).toHaveLength(4))
    await complete(3, [master, keptMaster])
    await complete(2, [master, keptMaster])
    expect(screen.queryAllByText(master.title)).toHaveLength(0)
    expect(occurrenceElements(keptMaster.title)).toHaveLength(4)

    const nextRead = reads.length
    fireEvent.click(screen.getByRole('button', { name: 'Next 4 weeks' }))
    await waitFor(() => expect(reads).toHaveLength(nextRead + 4))
    for (let index = nextRead + 3; index >= nextRead; index--) {
      await complete(index, [master, keptMaster])
    }
    expect(screen.queryAllByText(master.title)).toHaveLength(0)
    expect(occurrenceElements(keptMaster.title)).toHaveLength(4)

    const previousRead = reads.length
    fireEvent.click(screen.getByRole('button', { name: 'Previous 4 weeks' }))
    await waitFor(() => expect(reads).toHaveLength(previousRead + 1))
    await complete(previousRead, [master, keptMaster])
    expect(screen.queryAllByText(master.title)).toHaveLength(0)

    fireEvent.click(screen.getByRole('button', { name: 'Show 2 weeks' }))
    fireEvent.click(screen.getByRole('button', { name: 'Show 1 week' }))
    await refresh()
    await complete(reads.length - 1, [master, keptMaster])
    expect(screen.queryAllByText(master.title)).toHaveLength(0)
    expect(occurrenceElements(keptMaster.title)).toHaveLength(1)
  })

  it('rejects a read started before a local series deletion', async () => {
    await mount()
    await complete(0, [master])
    await refresh()
    await deleteSeries()
    await complete(1, [master])
    expect(screen.queryAllByText(master.title)).toHaveLength(0)
  })

  it('restores a failed series deletion and permits subsequent week reads', async () => {
    vi.mocked(apiClient.delete).mockRejectedValueOnce(new Error('Delete failed'))
    await mount()
    await complete(0, [master])
    await deleteSeries()
    await waitFor(() => expect(occurrenceElements(master.title)).toHaveLength(1))
    fireEvent.click(screen.getByRole('button', { name: 'Show 2 weeks' }))
    await waitFor(() => expect(reads).toHaveLength(2))
    await complete(1, [master])
    expect(occurrenceElements(master.title)).toHaveLength(2)
  })

  it('clears local deletion tombstones when switching accounts', async () => {
    const view = await mount()
    await complete(0, [master])
    await deleteSeries()
    mockUseAuth.mockReturnValue({ isLoading: false, isAuthenticated: true, isTraveler: false, user: { id: 'next-account' } })
    view.rerender(<MemoryRouter><TimeManagementPage /></MemoryRouter>)
    await waitFor(() => expect(reads).toHaveLength(2))
    await complete(1, [master])
    expect(occurrenceElements(master.title)).toHaveLength(1)
  })

  it('isolates both existing rows and late reads when switching accounts', async () => {
    const view = await mount()
    await complete(0, [master])
    await screen.findAllByText(master.title)
    await refresh()
    mockUseAuth.mockReturnValue({ isLoading: false, isAuthenticated: true, isTraveler: false, user: { id: 'next-account' } })
    view.rerender(<MemoryRouter><TimeManagementPage /></MemoryRouter>)
    expect(screen.queryByText(master.title)).not.toBeInTheDocument()
    await waitFor(() => expect(reads).toHaveLength(3))
    await complete(2, [])
    await complete(1, [master])
    expect(screen.queryByText(master.title)).not.toBeInTheDocument()
  })
  it('ignores a reversed response for the same window', async () => {
    await mount()
    await complete(0, [master])
    await screen.findAllByText(master.title)
    await refresh()
    await refresh()
    await complete(2, [])
    await complete(1, [master])
    expect(screen.queryByText(master.title)).not.toBeInTheDocument()
  })
  it('does not resurrect a recurrence master after a newer overlapping observation deletes it', async () => {
    await mount()
    await complete(0, [master])
    await screen.findAllByText(master.title)
    await refresh()
    fireEvent.click(screen.getByRole('button', { name: 'Next week' }))
    await waitFor(() => expect(reads).toHaveLength(3))
    expect(reads[2].window.windowStart).toBe(visibleWindow.windowEnd)
    await complete(2, [])
    await complete(1, [master])
    expect(screen.queryByText(master.title)).not.toBeInTheDocument()
  })
  it('does not resurrect a previously unseen master missing from a newer complete window', async () => {
    await mount()
    fireEvent.click(screen.getByRole('button', { name: 'Next week' }))
    await waitFor(() => expect(reads).toHaveLength(2))
    await complete(1, [])
    await complete(0, [master])
    expect(screen.queryByText(master.title)).not.toBeInTheDocument()
  })
  it('does not show an old week failure over the current week', async () => {
    await mount()
    fireEvent.click(screen.getByRole('button', { name: 'Next week' }))
    await waitFor(() => expect(reads).toHaveLength(2))
    await complete(1, [])
    await act(async () => { reads[0].reject(new Error('Old window failed')) })
    expect(screen.queryByText('Old window failed')).not.toBeInTheDocument()
  })
})
