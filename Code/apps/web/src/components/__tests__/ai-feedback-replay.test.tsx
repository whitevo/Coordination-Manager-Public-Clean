import '@testing-library/jest-dom/vitest'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { AiAssistantProvider, useAiAssistant } from '../../contexts/AiAssistantContext'
import type { AiPageContext } from '../../contexts/AiAssistantContext'
import { AiGuideSidePanel } from '../AiGuideSidePanel'
import { apiClient } from '../../lib/api-client'

vi.mock('../../lib/api-client', () => ({
  apiClient: { get: vi.fn(), post: vi.fn() },
}))
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true, user: { roles: ['admin'], themePreferences: null }, refreshProfile: vi.fn() }),
}))
vi.mock('../LearnerHelpIcon', () => ({ default: () => null }))
vi.mock('../SentimentGrid', () => ({ default: () => null }))
vi.mock('../MobilePanelSwitcher', () => ({ default: () => null }))
vi.mock('../CalendarQuickButtonToggle', () => ({ default: () => null }))

function PrepareReplay() {
  const { setReplay } = useAiAssistant()
  return <button onClick={() => setReplay({ path: '/calendars', surface: 'panel', prompt: 'Replay this prompt' })}>Prepare</button>
}

function renderPanel() {
  return render(
    <MemoryRouter initialEntries={['/calendars']}>
      <AiAssistantProvider>
        <PrepareReplay />
        <AiGuideSidePanel isOpen onClose={vi.fn()} onPanelChange={vi.fn()} />
      </AiAssistantProvider>
    </MemoryRouter>,
  )
}

function PreparePageReplay() {
  const { setReplay, setPageContext } = useAiAssistant()
  return <>
    <button onClick={() => setReplay({ path: '/time-management', surface: 'panel', prompt: 'Replay on page' })}>Prepare page replay</button>
    <button onClick={() => setPageContext({
      pageName: 'Time Management Assistant', placeholder: 'Ask', suggestions: [],
      onSubmit: async () => ({ message: 'Done' }),
    })}>Load page assistant</button>
  </>
}

function CalendarAssistantControls({ onSubmit }: { onSubmit: AiPageContext['onSubmit'] }) {
  const { setPageContext } = useAiAssistant()
  const location = useLocation()
  return <>
    <output data-testid="path">{location.pathname}</output>
    <button onClick={() => setPageContext({
      pageName: 'Calendar Assistant', placeholder: 'Calendar request', suggestions: [], onSubmit,
    })}>Load calendar assistant</button>
    <button onClick={() => setPageContext({
      pageName: 'Availability Assistant', placeholder: 'Availability request', suggestions: [], onSubmit,
    })}>Load availability assistant</button>
  </>
}

function TimeManagementAssistantControls({ prompt, beforeNavigate }: { prompt: string; beforeNavigate?: AiPageContext['beforeNavigate'] }) {
  const { setPageContext } = useAiAssistant()
  return <button onClick={() => setPageContext({
    pageName: 'Time Management Assistant', placeholder: 'Time Management request', suggestions: [], beforeNavigate,
    onSubmit: async () => ({
      message: 'Approve to prepare the calendar.',
      ctas: [
        { label: 'Approve and prepare calendar', to: '/calendar', prefillPrompt: prompt, autoSubmitCalendarHandoff: true },
        { label: 'Cancel', dismissProposal: true },
      ],
    }),
  })}>Load Time Management assistant</button>
}

beforeEach(() => {
  vi.clearAllMocks()
  sessionStorage.clear()
  sessionStorage.setItem('cm-ai-guide-messages', JSON.stringify([
    { role: 'user', content: 'Old prompt', timestamp: new Date().toISOString() },
    { role: 'assistant', content: 'Old answer', guidePath: '/time-management', timestamp: new Date().toISOString() },
  ]))
  vi.mocked(apiClient.get).mockResolvedValue({ data: { available: true, remaining: 10, limit: 10 } })
  vi.mocked(apiClient.post).mockResolvedValue({ data: { message: 'New answer' } })
})

describe('prepared AI feedback replay', () => {
  it('prefills without sending and submits without the previous conversation', async () => {
    renderPanel()
    fireEvent.click(screen.getByRole('button', { name: 'Prepare' }))
    const input = screen.getByRole('textbox', { name: 'Message to AI' })
    await waitFor(() => expect(input).toHaveValue('Replay this prompt'))
    expect(apiClient.post).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Send message' }).parentElement).toHaveClass('motion-reduce:animate-none')
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    await waitFor(() => expect(apiClient.post).toHaveBeenCalledWith('/api/ai-chat', expect.objectContaining({
      message: 'Replay this prompt', history: [],
    })))
  })

  it('keeps an existing draft until the user clears it', async () => {
    renderPanel()
    const input = screen.getByRole('textbox', { name: 'Message to AI' })
    fireEvent.change(input, { target: { value: 'My draft' } })
    fireEvent.click(screen.getByRole('button', { name: 'Prepare' }))
    expect(input).toHaveValue('My draft')
    expect(screen.getByText(/Your draft is unchanged/)).toBeInTheDocument()
    expect(apiClient.post).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: '' } })
    await waitFor(() => expect(input).toHaveValue('Replay this prompt'))
  })

  it('records the answer source rather than the page currently displaying it', async () => {
    renderPanel()
    fireEvent.click(screen.getByRole('button', { name: 'Give feedback' }))
    fireEvent.click(screen.getByRole('button', { name: 'Submit Feedback' }))
    await waitFor(() => expect(apiClient.post).toHaveBeenCalledWith('/api/ai-feedback', expect.objectContaining({
      user_prompt: 'Old prompt', source_path: '/time-management', source_surface: 'panel',
    })))
  })

  it('waits for the correct page assistant and does not run an old retry', async () => {
    sessionStorage.setItem('cm-ai-guide-pending-retry', JSON.stringify({ path: '/time-management', prompt: 'Old retry' }))
    render(
      <MemoryRouter initialEntries={['/time-management']}>
        <AiAssistantProvider>
          <PreparePageReplay />
          <AiGuideSidePanel isOpen onClose={vi.fn()} onPanelChange={vi.fn()} />
        </AiAssistantProvider>
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Prepare page replay' }))
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message to AI' })).toHaveValue('Replay on page'))
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Load page assistant' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled())
    expect(apiClient.post).not.toHaveBeenCalled()
    expect(sessionStorage.getItem('cm-ai-guide-pending-retry')).not.toBeNull()
  })

  it('navigates and prepares a calendar request without overwriting a draft or sending', async () => {
    sessionStorage.clear()
    const prompt = 'I need a calendar between 7 UTC to 14 UTC from Monday to Friday'
    const onSubmit = vi.fn().mockResolvedValue({ message: 'What date range should this cover?' })
    vi.mocked(apiClient.post).mockResolvedValue({ data: {
      message: 'Open [Calendar](/calendar). [CREATE_CALENDAR_HANDOFF]',
    } })
    render(
      <MemoryRouter initialEntries={['/calendars']}>
        <AiAssistantProvider>
          <CalendarAssistantControls onSubmit={onSubmit} />
          <AiGuideSidePanel isOpen onClose={vi.fn()} onPanelChange={vi.fn()} />
        </AiAssistantProvider>
      </MemoryRouter>,
    )
    const input = screen.getByRole('textbox', { name: 'Message to AI' })
    fireEvent.change(input, { target: { value: prompt } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(await screen.findByRole('link', { name: 'Calendar' })).toHaveAttribute('href', '/calendar')
    expect(screen.queryByText(/CREATE_CALENDAR_HANDOFF/)).not.toBeInTheDocument()
    fireEvent.change(input, { target: { value: 'Unsent draft' } })
    fireEvent.click(screen.getByRole('link', { name: 'Calendar' }))
    expect(screen.getByTestId('path')).toHaveTextContent('/calendar')
    expect(input).toHaveValue('Unsent draft')
    expect(screen.getByText(/Your draft is unchanged/)).toBeInTheDocument()
    fireEvent.change(input, { target: { value: '' } })
    await waitFor(() => expect(input).toHaveValue(prompt))
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Send message' }).parentElement).toHaveClass('ring-feature-ai', 'motion-reduce:animate-none')
    expect(onSubmit).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Load availability assistant' }))
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Load calendar assistant' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(prompt, []))
  })

  it('submits an approved calendar request only when the calendar assistant is ready and the draft is clear', async () => {
    const prompt = 'Create a new Coordination Calendar between 7 UTC to 14 UTC from Monday to Friday'
    const onSubmit = vi.fn().mockResolvedValue({ message: 'What title and date range?' })
    render(
      <MemoryRouter initialEntries={['/time-management']}>
        <AiAssistantProvider>
          <TimeManagementAssistantControls prompt={prompt} />
          <CalendarAssistantControls onSubmit={onSubmit} />
          <AiGuideSidePanel isOpen onClose={vi.fn()} onPanelChange={vi.fn()} />
        </AiAssistantProvider>
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Load Time Management assistant' }))
    const input = screen.getByRole('textbox', { name: 'Message to AI' })
    fireEvent.change(input, { target: { value: prompt } })
    fireEvent.keyDown(input, { key: 'Enter' })
    const approve = await screen.findByRole('button', { name: 'Approve and prepare calendar' })
    fireEvent.change(input, { target: { value: 'Unsent draft' } })
    fireEvent.click(approve)
    expect(screen.getByTestId('path')).toHaveTextContent('/calendar')
    expect(input).toHaveValue('Unsent draft')
    fireEvent.click(screen.getByRole('button', { name: 'Load calendar assistant' }))
    expect(onSubmit).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: '' } })
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    expect(onSubmit).toHaveBeenCalledWith(prompt, [])
    expect(await screen.findByText('What title and date range?')).toBeInTheDocument()
    fireEvent.change(input, { target: { value: 'Team planning, November 2 to November 15' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2))
    expect(onSubmit).toHaveBeenLastCalledWith('Team planning, November 2 to November 15', [
      { role: 'user', content: prompt },
      { role: 'assistant', content: 'What title and date range?' },
    ])
  })

  it('offers approval from the general guide and submits only after the calendar assistant loads', async () => {
    const prompt = 'Create a shared Coordination Calendar from 7 to 14 UTC on weekdays'
    const onSubmit = vi.fn().mockResolvedValue({ message: 'What title and date range?' })
    render(
      <MemoryRouter initialEntries={['/calendars']}>
        <AiAssistantProvider>
          <CalendarAssistantControls onSubmit={onSubmit} />
          <AiGuideSidePanel isOpen onClose={vi.fn()} onPanelChange={vi.fn()} />
        </AiAssistantProvider>
      </MemoryRouter>,
    )
    const input = screen.getByRole('textbox', { name: 'Message to AI' })
    fireEvent.change(input, { target: { value: prompt } })
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.click(await screen.findByRole('button', { name: 'Approve and prepare calendar' }))
    expect(apiClient.post).not.toHaveBeenCalled()
    expect(screen.getByTestId('path')).toHaveTextContent('/calendar')
    expect(onSubmit).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Load calendar assistant' }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(prompt, []))
  })

  it('cancels the calendar proposal without navigating or submitting it', async () => {
    const prompt = 'Create a Coordination Calendar'
    const onSubmit = vi.fn()
    render(
      <MemoryRouter initialEntries={['/time-management']}>
        <AiAssistantProvider>
          <TimeManagementAssistantControls prompt={prompt} />
          <CalendarAssistantControls onSubmit={onSubmit} />
          <AiGuideSidePanel isOpen onClose={vi.fn()} onPanelChange={vi.fn()} />
        </AiAssistantProvider>
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Load Time Management assistant' }))
    const input = screen.getByRole('textbox', { name: 'Message to AI' })
    fireEvent.change(input, { target: { value: prompt } })
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    expect(screen.getByTestId('path')).toHaveTextContent('/time-management')
    expect(screen.queryByRole('button', { name: 'Approve and prepare calendar' })).not.toBeInTheDocument()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('does not navigate when the Time Management edit cannot be saved', async () => {
    const prompt = 'Create a Coordination Calendar'
    const onSubmit = vi.fn()
    render(
      <MemoryRouter initialEntries={['/time-management']}>
        <AiAssistantProvider>
          <TimeManagementAssistantControls prompt={prompt} beforeNavigate={() => false} />
          <CalendarAssistantControls onSubmit={onSubmit} />
          <AiGuideSidePanel isOpen onClose={vi.fn()} onPanelChange={vi.fn()} />
        </AiAssistantProvider>
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Load Time Management assistant' }))
    const input = screen.getByRole('textbox', { name: 'Message to AI' })
    fireEvent.change(input, { target: { value: prompt } })
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.click(await screen.findByRole('button', { name: 'Approve and prepare calendar' }))
    expect(await screen.findByText(/Could not save the open Time Management edit/)).toBeInTheDocument()
    expect(screen.getByTestId('path')).toHaveTextContent('/time-management')
    expect(screen.getByRole('button', { name: 'Approve and prepare calendar' })).toBeInTheDocument()
    expect(onSubmit).not.toHaveBeenCalled()
  })
})
