import '@testing-library/jest-dom/vitest'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { AiGuideSidePanel } from '../AiGuideSidePanel'
import { apiClient } from '../../lib/api-client'

const aiAssistantMock = vi.hoisted(() => ({ pageContext: null as unknown }))
const authMock = vi.hoisted(() => ({ refreshProfile: vi.fn() }))

vi.mock('../../lib/api-client', () => ({
  apiClient: { get: vi.fn().mockResolvedValue({ data: { available: true } }), post: vi.fn() },
}))

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({
    isAuthenticated: true,
    user: { themePreferences: null, roles: [] },
    refreshProfile: authMock.refreshProfile,
  }),
}))

vi.mock('../../contexts/AiAssistantContext', () => ({
  useAiAssistant: () => ({ pageContext: aiAssistantMock.pageContext, assistantHost: null }),
}))

vi.mock('../LearnerHelpIcon', () => ({ default: () => null }))
vi.mock('../SentimentGrid', () => ({ default: () => null }))
vi.mock('../MobilePanelSwitcher', () => ({ default: () => null }))
vi.mock('../CalendarQuickButtonToggle', () => ({ default: () => null }))

function CurrentPath() {
  return <output data-testid="current-path">{useLocation().pathname}{useLocation().search}</output>
}

describe('AiGuideSidePanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(apiClient.get).mockResolvedValue({ data: { available: true, remaining: 10, limit: 10 } })
    aiAssistantMock.pageContext = null
    sessionStorage.clear()
    sessionStorage.setItem('cm-ai-guide-messages', JSON.stringify([{
      role: 'assistant',
      content: 'Read [the guide](https://example.com/guide) and https://example.com/status.',
      timestamp: new Date().toISOString(),
    }]))
  })

  it('preserves and expands long multiline user messages', () => {
    const content = `  Heading\n\n${'  indented text\n'.repeat(12)}`
    sessionStorage.setItem('cm-ai-guide-messages', JSON.stringify([{
      role: 'user', content, timestamp: new Date().toISOString(),
    }]))
    const { container } = render(
      <MemoryRouter><AiGuideSidePanel isOpen onClose={vi.fn()} onPanelChange={vi.fn()} /></MemoryRouter>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    expect(container.querySelector('.whitespace-pre-wrap')?.textContent).toBe(content)
  })

  it('keeps an oversized draft and does not submit or spend a prompt', async () => {
    sessionStorage.clear()
    const onSubmit = vi.fn()
    aiAssistantMock.pageContext = { pageName: 'Assistant', placeholder: 'Ask', suggestions: [], onSubmit }
    render(
      <MemoryRouter><AiGuideSidePanel isOpen onClose={vi.fn()} onPanelChange={vi.fn()} /></MemoryRouter>,
    )
    const input = screen.getByRole('textbox', { name: 'Message to AI' })
    const content = 'x'.repeat(4001)
    fireEvent.change(input, { target: { value: content } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(input).toHaveValue(content)
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByText(/Your message is too long/)).toBeInTheDocument()
    expect(onSubmit).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.getByText('AI prompts left today: 10 of 10')).toBeInTheDocument())
  })

  it('shows a provider failure without reducing the displayed allowance', async () => {
    sessionStorage.clear()
    vi.mocked(apiClient.post).mockRejectedValue({
      response: { status: 429, data: {
        message: 'The selected model is unavailable because its provider is limiting requests.',
        remaining: 10, limit: 10,
      } },
    })
    render(
      <MemoryRouter><AiGuideSidePanel isOpen onClose={vi.fn()} onPanelChange={vi.fn()} /></MemoryRouter>,
    )
    const input = screen.getByRole('textbox', { name: 'Message to AI' })
    await waitFor(() => expect(screen.getByText('AI prompts left today: 10 of 10')).toBeInTheDocument())
    fireEvent.change(input, { target: { value: 'First message\n\n  keep this indent' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(await screen.findByText(/model is unavailable because its provider/)).toBeInTheDocument()
    expect(screen.getByText('AI prompts left today: 10 of 10')).toBeInTheDocument()
    expect(vi.mocked(apiClient.post).mock.calls[0][1]).toMatchObject({ message: 'First message\n\n  keep this indent' })
  })

  it('shows the configured model rather than a fixed default', async () => {
    vi.mocked(apiClient.get).mockResolvedValue({ data: { available: true, provider: 'openai', model: 'gpt-6-luna' } })
    render(<MemoryRouter><AiGuideSidePanel isOpen onClose={vi.fn()} onPanelChange={vi.fn()} /></MemoryRouter>)
    expect(await screen.findByText('OpenAI · gpt-6-luna')).toBeInTheDocument()
  })

  describe('approval-gated settings changes', () => {
    const proposalResponse = {
      data: {
        handled: true,
        message: 'Switch "Team sync" to Any Week',
        proposal: { token: 'signed-token', title: 'Switch "Team sync" to Any Week', details: ['Change: Dates -> Any Week'] },
        remaining: 9,
        limit: 10,
      },
    }

    function renderOnCalendar(onSubmit = vi.fn()) {
      sessionStorage.clear()
      aiAssistantMock.pageContext = { pageName: 'Availability Assistant', placeholder: 'Ask', suggestions: [], onSubmit }
      render(
        <MemoryRouter initialEntries={['/calendar/abc1234567']}>
          <AiGuideSidePanel isOpen onClose={vi.fn()} onPanelChange={vi.fn()} />
        </MemoryRouter>,
      )
      const input = screen.getByRole('textbox', { name: 'Message to AI' })
      fireEvent.change(input, { target: { value: 'update calendar type to any week' } })
      fireEvent.keyDown(input, { key: 'Enter' })
      return onSubmit
    }

    it('shows a proposal and changes the calendar only after approval', async () => {
      const applied = vi.fn()
      window.addEventListener('cm:ai-preference-applied', applied)
      vi.mocked(apiClient.post).mockImplementation(async (url: string) => {
        if (url === '/api/ai-chat/preference-actions/propose') return proposalResponse
        if (url === '/api/ai-chat/preference-actions/apply') {
          return { data: {
            message: '"Team sync" now uses Any Week. Availability for 2 participants was converted to weekly times.',
            applied: { type: 'set_calendar_type', calendarHash: 'abc1234567', anyWeek: true },
          } }
        }
        throw new Error(`Unexpected POST ${url}`)
      })
      const onSubmit = renderOnCalendar()

      expect(await screen.findByText(/Nothing is saved until you approve/)).toBeInTheDocument()
      expect(apiClient.post).toHaveBeenCalledWith('/api/ai-chat/preference-actions/propose', expect.objectContaining({
        message: 'update calendar type to any week',
        calendarHash: 'abc1234567',
      }))
      expect(apiClient.post).not.toHaveBeenCalledWith('/api/ai-chat/preference-actions/apply', expect.anything())
      expect(onSubmit).not.toHaveBeenCalled()

      fireEvent.click(screen.getByRole('button', { name: 'Approve change' }))

      expect(await screen.findByText(/now uses Any Week/)).toBeInTheDocument()
      expect(apiClient.post).toHaveBeenCalledWith('/api/ai-chat/preference-actions/apply', { token: 'signed-token' })
      expect(applied).toHaveBeenCalledOnce()
      expect((applied.mock.calls[0][0] as CustomEvent).detail).toEqual({ type: 'set_calendar_type', calendarHash: 'abc1234567', anyWeek: true })
      expect(screen.queryByRole('button', { name: 'Approve change' })).not.toBeInTheDocument()
      window.removeEventListener('cm:ai-preference-applied', applied)
    })

    it('discards a proposal on Cancel without applying it', async () => {
      vi.mocked(apiClient.post).mockResolvedValue(proposalResponse)
      renderOnCalendar()

      fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))

      expect(screen.getByText('Cancelled. Nothing was changed.')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Approve change' })).not.toBeInTheDocument()
      expect(apiClient.post).toHaveBeenCalledTimes(1)
    })

    it("hands the message to the page's assistant when it is not a supported settings change", async () => {
      vi.mocked(apiClient.post).mockResolvedValue({ data: { handled: false, quotaConsumed: false } })
      const onSubmit = vi.fn().mockResolvedValue({ message: 'Page assistant reply' })
      renderOnCalendar(onSubmit)

      expect(await screen.findByText('Page assistant reply')).toBeInTheDocument()
      expect(onSubmit).toHaveBeenCalledWith('update calendar type to any week', expect.any(Array))
    })
  })

  it('renders Markdown and bare URLs as safe external links', () => {
    render(
      <MemoryRouter>
        <AiGuideSidePanel isOpen onClose={vi.fn()} onPanelChange={vi.fn()} />
      </MemoryRouter>,
    )

    expect(screen.getByRole('link', { name: 'the guide' })).toHaveAttribute('href', 'https://example.com/guide')
    expect(screen.getByRole('link', { name: 'https://example.com/status' })).toHaveAttribute('href', 'https://example.com/status')
    expect(screen.getByRole('link', { name: 'the guide' })).toHaveAttribute('target', '_blank')
  })

  it('does not turn unsafe Markdown destinations into links', () => {
    sessionStorage.setItem('cm-ai-guide-messages', JSON.stringify([{
      role: 'assistant',
      content: '[unsafe](//example.com) [script](javascript:alert(1))',
      timestamp: new Date().toISOString(),
    }]))
    render(<MemoryRouter><AiGuideSidePanel isOpen onClose={vi.fn()} onPanelChange={vi.fn()} /></MemoryRouter>)
    expect(screen.queryByRole('link', { name: 'unsafe' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'script' })).not.toBeInTheDocument()
  })

  it('renders markup in link text and destinations without creating HTML elements or attributes', () => {
    sessionStorage.setItem('cm-ai-guide-messages', JSON.stringify([{
      role: 'assistant',
      content: '[<img src=x onerror=alert(1)>](https://example.com/"onmouseover="alert) <svg onload=alert(1)>',
      timestamp: new Date().toISOString(),
    }]))
    const { container } = render(<MemoryRouter><AiGuideSidePanel isOpen onClose={vi.fn()} onPanelChange={vi.fn()} /></MemoryRouter>)

    const link = screen.getByRole('link', { name: '<img src=x onerror=alert(1)>' })
    expect(link).toHaveAttribute('href', 'https://example.com/"onmouseover="alert')
    expect(link).not.toHaveAttribute('onmouseover')
    expect(container.querySelector('img, svg[onload]')).not.toBeInTheDocument()
    expect(screen.getByText(/<svg onload=alert\(1\)>/)).toBeInTheDocument()
  })

  it('opens the AI feedback list from the header shortcut', () => {
    const onClose = vi.fn()
    render(
      <MemoryRouter initialEntries={['/time-management']}>
        <AiGuideSidePanel isOpen onClose={onClose} onPanelChange={vi.fn()} />
        <CurrentPath />
      </MemoryRouter>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'View AI feedback' }))

    expect(onClose).toHaveBeenCalledOnce()
    expect(screen.getByTestId('current-path')).toHaveTextContent('/feedback?tab=ai')
  })

  it('renders page controls inline and links hover, focus and activation to the original', async () => {
    sessionStorage.clear()
    const originalClick = vi.fn()
    const importClick = vi.fn()
    const createClick = vi.fn()
    vi.mocked(apiClient.post).mockResolvedValue({
      data: { message: 'Open [GUIDE:networks]. If missing, use [GUIDE:import-events] or [GUIDE:create-event]. Find a meeting in [GUIDE:event-calendar].' },
    })
    render(
      <MemoryRouter initialEntries={['/coordinate-events']}>
        <button data-ai-guide-target="networks" onClick={originalClick}>Original Networks</button>
        <button data-ai-guide-target="import-events" onClick={importClick}>Original Import</button>
        <button data-ai-guide-target="create-event" onClick={createClick}>Original Create Event</button>
        <div data-ai-guide-target="event-calendar" tabIndex={-1}>Original calendar</div>
        <AiGuideSidePanel isOpen onClose={vi.fn()} onPanelChange={vi.fn()} />
      </MemoryRouter>,
    )
    fireEvent.change(screen.getByRole('textbox', { name: 'Message to AI' }), { target: { value: 'Add a network to the public list' } })
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message to AI' }), { key: 'Enter' })
    const networks = await screen.findByRole('button', { name: 'Networks' })
    expect(apiClient.post).toHaveBeenCalledWith('/api/ai-chat', expect.objectContaining({ guidePage: 'coordinate-events' }))
    const original = screen.getByRole('button', { name: 'Original Networks' })
    fireEvent.mouseEnter(networks)
    expect(networks.parentElement).toHaveClass('bg-feature-ai-subtle', 'ring-feature-ai')
    expect(original).toHaveClass('ring-feature-ai', 'bg-feature-ai-subtle!')
    fireEvent.mouseLeave(networks)
    expect(networks.parentElement).not.toHaveClass('bg-feature-ai-subtle')
    expect(original).not.toHaveClass('ring-feature-ai')
    fireEvent.focus(networks)
    expect(original).toHaveClass('ring-feature-ai')
    fireEvent.blur(networks)
    expect(original).not.toHaveClass('ring-feature-ai')
    fireEvent.click(networks)
    expect(originalClick).toHaveBeenCalledOnce()

    const importButton = screen.getByRole('button', { name: 'Import' })
    const originalImport = screen.getByRole('button', { name: 'Original Import' })
    fireEvent.mouseEnter(importButton)
    expect(importButton.parentElement).toHaveClass('bg-feature-ai-subtle')
    expect(originalImport).toHaveClass('bg-feature-ai-subtle!', 'ring-feature-ai')
    fireEvent.mouseLeave(importButton)
    expect(originalImport).not.toHaveClass('ring-feature-ai')
    fireEvent.click(importButton)
    expect(importClick).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: 'Create Event' }))
    expect(createClick).toHaveBeenCalledOnce()

    const calendar = screen.getByText('Original calendar')
    const calendarButton = screen.getByRole('button', { name: 'Event calendar' })
    fireEvent.mouseEnter(calendarButton)
    expect(calendarButton.parentElement).toHaveClass('bg-feature-ai-subtle')
    expect(calendar).toHaveClass('ring-feature-ai', 'bg-feature-ai-subtle!')
    fireEvent.mouseLeave(calendarButton)
    expect(calendar).not.toHaveClass('ring-feature-ai')
    fireEvent.click(calendarButton)
    expect(calendar).toHaveFocus()
  })

  it('reports unavailable and unknown targets instead of invoking another control', async () => {
    sessionStorage.setItem('cm-ai-guide-messages', JSON.stringify([{
      role: 'assistant',
      content: '[GUIDE:publish-network-events] [GUIDE:invented]',
      guidePath: '/coordinate-events',
      timestamp: new Date().toISOString(),
    }]))
    render(
      <MemoryRouter initialEntries={['/coordinate-events']}>
        <AiGuideSidePanel isOpen onClose={vi.fn()} onPanelChange={vi.fn()} />
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Make Network Events Public' }))
    expect(await screen.findByText(/Make Network Events Public is not available right now/)).toBeInTheDocument()
    expect(screen.getByText('[Guidance control unavailable on this page]')).toBeInTheDocument()
  })

  it('does not activate a disabled page control', async () => {
    sessionStorage.setItem('cm-ai-guide-messages', JSON.stringify([{
      role: 'assistant', content: '[GUIDE:import-events]', guidePath: '/coordinate-events', timestamp: new Date().toISOString(),
    }]))
    const originalClick = vi.fn()
    render(
      <MemoryRouter initialEntries={['/coordinate-events']}>
        <button data-ai-guide-target="import-events" disabled onClick={originalClick}>Original Import</button>
        <AiGuideSidePanel isOpen onClose={vi.fn()} onPanelChange={vi.fn()} />
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Import' }))
    expect(await screen.findByText(/Import is not available right now/)).toBeInTheDocument()
    expect(originalClick).not.toHaveBeenCalled()
  })

  it('closes the side panel on a phone after activating a page control', () => {
    vi.stubGlobal('innerWidth', 390)
    try {
      sessionStorage.setItem('cm-ai-guide-messages', JSON.stringify([{
        role: 'assistant', content: '[GUIDE:networks]', guidePath: '/coordinate-events', timestamp: new Date().toISOString(),
      }]))
      const onClose = vi.fn()
      const originalClick = vi.fn()
      render(
        <MemoryRouter initialEntries={['/coordinate-events']}>
          <button data-ai-guide-target="networks" onClick={originalClick}>Original Tools</button>
          <AiGuideSidePanel isOpen onClose={onClose} onPanelChange={vi.fn()} />
        </MemoryRouter>,
      )
      fireEvent.click(screen.getByRole('button', { name: 'Tools' }))
      expect(originalClick).toHaveBeenCalledOnce()
      expect(onClose).toHaveBeenCalledOnce()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('does not execute a stored control after navigating to a different page', () => {
    sessionStorage.setItem('cm-ai-guide-messages', JSON.stringify([{
      role: 'assistant', content: '[GUIDE:networks]', guidePath: '/coordinate-events', timestamp: new Date().toISOString(),
    }]))
    render(
      <MemoryRouter initialEntries={['/settings']}>
        <AiGuideSidePanel isOpen onClose={vi.fn()} onPanelChange={vi.fn()} />
      </MemoryRouter>,
    )
    expect(screen.getByText('[Guidance control unavailable on this page]')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Networks' })).not.toBeInTheDocument()
  })

  it('retries once with evaluation feedback when the page reports the change did not land', async () => {
    sessionStorage.clear()
    const onSubmit = vi.fn()
      .mockResolvedValueOnce({
        message: 'Created category Deep Work.',
        evaluation: { ok: false, issues: ['create_category "Deep Work" was rejected by the server: duplicate.'], applied: [] },
        retryToken: 'token-1',
      })
      .mockResolvedValueOnce({
        message: 'Created category Deep Work 2.',
        action: 'configure_time_management',
        evaluation: { ok: true, issues: [], applied: ['Created category "Deep Work 2"'] },
      })
    aiAssistantMock.pageContext = { pageName: 'Time Management Assistant', suggestions: [], placeholder: 'Ask', onSubmit }

    render(
      <MemoryRouter initialEntries={['/time-management']}>
        <AiGuideSidePanel isOpen onClose={vi.fn()} onPanelChange={vi.fn()} />
      </MemoryRouter>,
    )

    fireEvent.change(screen.getByPlaceholderText('Ask'), { target: { value: 'Create category Deep Work' } })
    fireEvent.keyDown(screen.getByPlaceholderText('Ask'), { key: 'Enter' })

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2))
    const retryArg = onSubmit.mock.calls[1][2] as { evaluationFeedback: string; retryToken: string }
    expect(retryArg.retryToken).toBe('token-1')
    expect(retryArg.evaluationFeedback).toContain('duplicate')
    expect(await screen.findByText(/Created category Deep Work 2\./)).toBeInTheDocument()
    expect(screen.getByText(/retried automatically/)).toBeInTheDocument()
  })

  it('shows actionable unresolved issues when the retry still fails', async () => {
    sessionStorage.clear()
    const failed = {
      message: 'Activated Focus.',
      evaluation: { ok: false, issues: ['activate_mode: no mode matches "Focus".'], applied: [] },
      retryToken: 'token-2',
    }
    const onSubmit = vi.fn()
      .mockResolvedValueOnce(failed)
      .mockResolvedValueOnce({ ...failed, retryToken: undefined })
    aiAssistantMock.pageContext = { pageName: 'Time Management Assistant', suggestions: [], placeholder: 'Ask', onSubmit }

    render(
      <MemoryRouter initialEntries={['/time-management']}>
        <AiGuideSidePanel isOpen onClose={vi.fn()} onPanelChange={vi.fn()} />
      </MemoryRouter>,
    )

    fireEvent.change(screen.getByPlaceholderText('Ask'), { target: { value: 'Activate Focus mode' } })
    fireEvent.keyDown(screen.getByPlaceholderText('Ask'), { key: 'Enter' })

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2))
    expect(await screen.findByText(/Not completed -- the self-check found/)).toBeInTheDocument()
  })

  it('sends a sendPrompt CTA as a follow-up message instead of navigating', async () => {
    sessionStorage.clear()
    const onSubmit = vi.fn()
      .mockResolvedValueOnce({
        message: 'Approval needed -- nothing is saved yet.',
        action: 'none',
        ctas: [
          { label: 'Approve and create', sendPrompt: 'Approve: create the proposed time item' },
          { label: 'Cancel', sendPrompt: 'Cancel: discard the proposed time item' },
        ],
      })
      .mockResolvedValueOnce({
        message: 'Created time item "Zoom Office Hours".',
        action: 'configure_time_management',
      })
    aiAssistantMock.pageContext = { pageName: 'Time Management Assistant', suggestions: [], placeholder: 'Ask', onSubmit }

    render(
      <MemoryRouter initialEntries={['/time-management']}>
        <AiGuideSidePanel isOpen onClose={vi.fn()} onPanelChange={vi.fn()} />
        <CurrentPath />
      </MemoryRouter>,
    )

    fireEvent.change(screen.getByPlaceholderText('Ask'), { target: { value: 'add a time item Thursday 4pm' } })
    fireEvent.keyDown(screen.getByPlaceholderText('Ask'), { key: 'Enter' })

    fireEvent.click(await screen.findByRole('button', { name: 'Approve and create' }))

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2))
    expect(onSubmit.mock.calls[1][0]).toBe('Approve: create the proposed time item')
    expect(await screen.findByText(/Created time item "Zoom Office Hours"\./)).toBeInTheDocument()
    expect(screen.getByTestId('current-path')).toHaveTextContent('/time-management')
  })
})