import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import MeetingPage from '../MeetingPage'

const mockGet = vi.fn()
const mockPost = vi.fn()
const mockLogin = vi.fn()
const mockShowToast = vi.fn()
const mockUseAuth = vi.fn()

vi.mock('../../lib/api-client', () => ({
  apiClient: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
  },
  dedupedGet: (...args: unknown[]) => mockGet(...args),
}))

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => mockUseAuth(),
}))

vi.mock('../../components/Toast', () => ({
  useToast: () => ({ showToast: mockShowToast }),
}))

const meeting = {
  id: 'meeting-123',
  kind: 'event' as const,
  title: 'Team planning',
  description: 'Review the next milestone.',
  location: 'Room 4',
  start_time: '2030-01-15T10:00:00.000Z',
  end_time: '2030-01-15T11:00:00.000Z',
  duration_minutes: 60,
  meeting_link: 'https://example.com/meeting',
  source_label: 'Community event',
}

function renderMeetingPage() {
  return render(
    <MemoryRouter initialEntries={['/meeting/meeting-123']}>
      <Routes>
        <Route path="/meeting/:meetingId" element={<MeetingPage />} />
      </Routes>
    </MemoryRouter>
  )
}

describe('MeetingPage Time Manager action', () => {
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })
  beforeEach(() => {
    vi.clearAllMocks()
    mockUseAuth.mockReturnValue({ isAuthenticated: true, login: mockLogin })
    mockGet.mockImplementation(async (url: string) => {
      if (url === '/api/meetings/single/meeting-123') {
        return { data: { meeting } }
      }
      if (url === '/api/time-management/modes') {
        return {
          data: {
            modes: [
              { id: 'mode-work', name: 'Work' },
              { id: 'mode-personal', name: 'Personal' },
            ],
          },
        }
      }
      return { data: {} }
    })
    mockPost.mockResolvedValue({ data: { event: {} } })
  })

  it('adds the meeting to the selected Time Manager mode', async () => {
    renderMeetingPage()

    await screen.findByRole('heading', { name: 'Team planning' })
    fireEvent.click(screen.getByRole('button', { name: /time manager/i }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Work' }))

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith('/api/user-events', {
        title: 'Team planning',
        description: 'Review the next milestone.',
        meeting_link: 'https://example.com/meeting',
        location: 'Room 4',
        start_time: '2030-01-15T10:00:00.000Z',
        end_time: '2030-01-15T11:00:00.000Z',
        is_public: false,
        source_id: 'mode-work',
      })
    })
    expect(mockShowToast).toHaveBeenCalledWith('Added to Time Manager: Work.')
  })

  it('prompts signed-out visitors to sign in instead of loading modes', async () => {
    mockUseAuth.mockReturnValue({ isAuthenticated: false, login: mockLogin })
    renderMeetingPage()

    await screen.findByRole('heading', { name: 'Team planning' })
    fireEvent.click(screen.getByRole('button', { name: /time manager/i }))

    await waitFor(() => expect(mockLogin).toHaveBeenCalledOnce())
    expect(mockGet).not.toHaveBeenCalledWith('/api/time-management/modes')
  })

  it.each([
    { location: 'https://example.com/meeting', meeting_link: 'https://example.com/meeting' },
    { location: 'https://example.com/meeting', meeting_link: null },
    { location: null, meeting_link: 'https://example.com/meeting' },
  ])('renders the shared meeting location URL once: $location / $meeting_link', async (fields) => {
    mockGet.mockResolvedValue({ data: { meeting: { ...meeting, ...fields } } })
    renderMeetingPage()
    await screen.findByRole('heading', { name: 'Team planning' })
    expect(screen.getAllByRole('link', { name: 'https://example.com/meeting' })).toHaveLength(1)
    expect(screen.getAllByText('https://example.com/meeting')).toHaveLength(1)
  })

  it('supports keyboard navigation and returns focus to the trigger on Escape', async () => {
    renderMeetingPage()

    await screen.findByRole('heading', { name: 'Team planning' })
    const trigger = screen.getByRole('button', { name: /time manager/i })
    fireEvent.click(trigger)
    const workMode = await screen.findByRole('menuitem', { name: 'Work' })
    const personalMode = screen.getByRole('menuitem', { name: 'Personal' })

    await waitFor(() => expect(workMode).toHaveFocus())
    fireEvent.keyDown(workMode, { key: 'ArrowDown' })
    expect(personalMode).toHaveFocus()

    fireEvent.keyDown(personalMode, { key: 'Escape' })
    expect(trigger).toHaveFocus()
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('keeps the calendar actions aligned with larger icons', async () => {
    renderMeetingPage()

    await screen.findByRole('heading', { name: 'Team planning' })

    const actions = [
      screen.getByRole('link', { name: 'Google' }),
      screen.getByRole('link', { name: 'Outlook' }),
      screen.getByRole('button', { name: '.ics' }),
      screen.getByRole('button', { name: /time manager/i }),
    ]

    for (const action of actions) {
      expect(action).toHaveClass('min-h-12')
      expect(action.querySelector('svg')).toHaveClass('h-5', 'w-5')
    }

    const orderedActions = [actions[0], actions[1], actions[3], actions[2]]
    for (let index = 1; index < orderedActions.length; index += 1) {
      expect(orderedActions[index - 1].compareDocumentPosition(orderedActions[index]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }

    expect(document.querySelector('.max-w-4xl')).toBeInTheDocument()
  })

  it('refreshes a recurring meeting at its end without navigating away', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2030-01-15T10:59:55Z'))
    mockGet.mockResolvedValueOnce({ data: { meeting: { ...meeting, is_recurring: true } } })
      .mockResolvedValue({ data: { meeting: {
        ...meeting, is_recurring: true, title: 'Next meeting', description: 'New agenda',
        start_time: '2030-01-22T10:00:00Z', end_time: '2030-01-22T11:00:00Z',
      } } })
    await act(async () => { renderMeetingPage() })
    expect(screen.getByRole('heading', { name: 'Team planning' })).toBeInTheDocument()
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(screen.getByRole('heading', { name: 'Next meeting' })).toBeInTheDocument()
    expect(screen.getByText('New agenda')).toBeInTheDocument()
    expect(screen.queryByText('Meeting Over')).not.toBeInTheDocument()
    expect(mockGet).toHaveBeenCalledTimes(2)
  })

  it('refreshes a separately imported event at its end and explains a possible match', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2030-01-15T10:59:55Z'))
    mockGet.mockResolvedValueOnce({ data: { meeting } })
      .mockResolvedValue({ data: { meeting: {
        ...meeting, id: 'next', title: 'Different meeting', occurrence_resolution: 'location',
        start_time: '2030-01-22T10:00:00Z', end_time: '2030-01-22T11:00:00Z',
      } } })
    await act(async () => { renderMeetingPage() })
    expect(screen.getByRole('heading', { name: 'Team planning' })).toBeInTheDocument()
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(screen.getByRole('heading', { name: 'Different meeting' })).toBeInTheDocument()
    expect(screen.getByText(/possible upcoming match/i)).toBeInTheDocument()
  })

  it('explains when no upcoming match was found', async () => {
    mockGet.mockResolvedValue({ data: { meeting: {
      ...meeting, start_time: '2020-01-15T10:00:00Z', end_time: '2020-01-15T11:00:00Z',
      occurrence_resolution: 'none',
    } } })
    renderMeetingPage()
    expect(await screen.findByText(/no upcoming matching event was found/i)).toBeInTheDocument()
    expect(screen.getByText('Past Event')).toBeInTheDocument()
  })

  it('rechecks an ended event for newly published matches after five minutes', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2030-01-15T11:00:00Z'))
    mockGet.mockResolvedValue({ data: { meeting: { ...meeting, occurrence_resolution: 'none' } } })
    await act(async () => { renderMeetingPage() })
    await act(async () => { await vi.advanceTimersByTimeAsync(299_999) })
    expect(mockGet).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(mockGet).toHaveBeenCalledTimes(2)
  })

  it('keeps usable details and reports a failed background refresh', async () => {
    renderMeetingPage()
    await screen.findByRole('heading', { name: 'Team planning' })
    mockGet.mockRejectedValueOnce(new Error('Network unavailable'))
    fireEvent(window, new Event('focus'))
    await waitFor(() => expect(mockShowToast).toHaveBeenCalledWith(
      'Could not refresh meeting details. Showing the last available information.', 'error',
    ))
    expect(screen.getByRole('heading', { name: 'Team planning' })).toBeInTheDocument()
    expect(screen.queryByText('Meeting not found or no longer available.')).not.toBeInTheDocument()
  })

  it('does not claim a recurring meeting is over while resolving its next occurrence', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2030-01-15T10:59:55Z'))
    let completeRefresh!: (value: { data: { meeting: typeof meeting & { is_recurring: boolean } } }) => void
    const pendingRefresh = new Promise<{ data: { meeting: typeof meeting & { is_recurring: boolean } } }>(resolve => {
      completeRefresh = resolve
    })
    mockGet.mockResolvedValueOnce({ data: { meeting: { ...meeting, is_recurring: true } } })
      .mockReturnValueOnce(pendingRefresh)
    await act(async () => { renderMeetingPage() })
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(screen.queryByText('Meeting Over')).not.toBeInTheDocument()
    expect(screen.queryByText('Past Event')).not.toBeInTheDocument()
    await act(async () => { completeRefresh({ data: { meeting: { ...meeting, is_recurring: false } } }) })
    expect(screen.getByText('Meeting Over')).toBeInTheDocument()
  })

  it('leaves an ended one-off meeting over instead of inventing another occurrence', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2030-01-15T12:00:00Z'))
    mockGet.mockResolvedValue({ data: { meeting } })
    await act(async () => { renderMeetingPage() })
    expect(screen.getByText('Meeting Over')).toBeInTheDocument()
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000) })
    expect(mockGet).toHaveBeenCalledTimes(1)
  })
})
