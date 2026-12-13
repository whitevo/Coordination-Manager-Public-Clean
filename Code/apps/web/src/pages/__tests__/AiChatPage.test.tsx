import '@testing-library/jest-dom/vitest'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import AiChatPage from '../AiChatPage'
import { apiClient } from '../../lib/api-client'
import { AiAssistantProvider, useAiAssistant } from '../../contexts/AiAssistantContext'
import { MemoryRouter, useLocation } from 'react-router-dom'

const auth = vi.hoisted(() => ({ admin: false }))
vi.mock('../../lib/api-client', () => ({
  apiClient: { get: vi.fn(), post: vi.fn() },
}))
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { roles: auth.admin ? ['admin'] : [], themePreferences: null } }),
}))
vi.mock('../../components/SentimentGrid', () => ({ default: () => null }))
vi.mock('../../components/LearnerHelpIcon', () => ({ default: () => null }))

function PrepareReplay() {
  const { setReplay } = useAiAssistant()
  return <button onClick={() => setReplay({ path: '/ai-chat', surface: 'chat', prompt: 'Replay prompt' })}>Prepare replay</button>
}

function HandoffState() {
  const { replay } = useAiAssistant()
  const location = useLocation()
  return <output data-testid="handoff">{JSON.stringify({ path: location.pathname, replay })}</output>
}

describe('AiChatPage message handling', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    auth.admin = false
    Element.prototype.scrollIntoView = vi.fn()
    vi.mocked(apiClient.get).mockResolvedValue({ data: { available: true, remaining: 10, limit: 10 } })
    vi.mocked(apiClient.post).mockResolvedValue({ data: { message: 'Hello', remaining: 9, limit: 10 } })
  })

  it('sends literal text and expands the complete submitted message', async () => {
    const content = `  **Heading**\n\n${'  item\n'.repeat(12)}`
    render(<AiChatPage />)
    const input = await screen.findByRole('textbox', { name: 'Message to AI' })
    fireEvent.change(input, { target: { value: content } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    await waitFor(() => expect(apiClient.post).toHaveBeenCalledWith('/api/ai-chat', expect.objectContaining({ message: content })))
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    expect(screen.getByText(/\*\*Heading\*\*/).textContent).toBe(content)
    expect(await screen.findByText('AI prompts left today: 9 of 10')).toBeInTheDocument()
  })

  it('shows the configured model in the header', async () => {
    vi.mocked(apiClient.get).mockResolvedValue({ data: { available: true, provider: 'openai', model: 'gpt-6-luna' } })
    render(<AiChatPage />)
    expect(await screen.findByText(/OpenAI · gpt-6-luna/)).toBeInTheDocument()
  })

  it('retains oversized drafts and explains the limit without submitting', async () => {
    render(<AiChatPage />)
    const input = await screen.findByRole('textbox', { name: 'Message to AI' })
    const content = 'x'.repeat(4001)
    fireEvent.change(input, { target: { value: content } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    expect(input).toHaveValue(content)
    expect(screen.getByText(/Your message is too long/)).toBeInTheDocument()
    expect(apiClient.post).not.toHaveBeenCalled()
  })

  it('keeps the server allowance on provider failure', async () => {
    vi.mocked(apiClient.post).mockRejectedValue({ response: { data: {
      message: 'The selected model is temporarily unavailable.', remaining: 10, limit: 10,
    } } })
    render(<AiChatPage />)
    const input = await screen.findByRole('textbox', { name: 'Message to AI' })
    fireEvent.change(input, { target: { value: 'Hello' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    expect(await screen.findByText('The selected model is temporarily unavailable.')).toBeInTheDocument()
    expect(screen.getByText('AI prompts left today: 10 of 10')).toBeInTheDocument()
  })

  it('prepares the saved prompt without sending and excludes prior chat history', async () => {
    render(<AiAssistantProvider><PrepareReplay /><AiChatPage /></AiAssistantProvider>)
    const input = await screen.findByRole('textbox', { name: 'Message to AI' })
    fireEvent.change(input, { target: { value: 'Previous question' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    await screen.findByText('Hello')
    vi.mocked(apiClient.post).mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Prepare replay' }))
    await waitFor(() => expect(input).toHaveValue('Replay prompt'))
    expect(apiClient.post).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    await waitFor(() => expect(apiClient.post).toHaveBeenCalledWith('/api/ai-chat', expect.objectContaining({
      message: 'Replay prompt', history: [],
    })))
  })

  it('records the AI Chat source when feedback is submitted', async () => {
    auth.admin = true
    render(<AiChatPage />)
    const input = await screen.findByRole('textbox', { name: 'Message to AI' })
    fireEvent.change(input, { target: { value: 'Question' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Sentiment Feedback' }))
    fireEvent.click(screen.getByRole('button', { name: 'Submit Feedback' }))
    await waitFor(() => expect(apiClient.post).toHaveBeenCalledWith('/api/ai-feedback', expect.objectContaining({
      user_prompt: 'Question', source_path: '/ai-chat', source_surface: 'chat',
    })))
  })

  it('offers a calendar handoff and protects an unsent chat draft', async () => {
    const prompt = 'I need a calendar 7 to 14 UTC Monday to Friday'
    vi.mocked(apiClient.post).mockResolvedValue({ data: {
      message: 'Open [Calendar](/calendar). [CREATE_CALENDAR_HANDOFF]',
    } })
    const opened = vi.fn()
    window.addEventListener('prepareAiReplay', opened)
    render(<MemoryRouter initialEntries={['/ai-chat']}><AiAssistantProvider><HandoffState /><AiChatPage /></AiAssistantProvider></MemoryRouter>)
    const input = await screen.findByRole('textbox', { name: 'Message to AI' })
    fireEvent.change(input, { target: { value: prompt } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    const handoff = await screen.findByRole('link', { name: 'Approve and prepare calendar' })
    expect(screen.getByRole('link', { name: 'Calendar' })).toHaveAttribute('href', '/calendar')
    expect(screen.queryByText(/CREATE_CALENDAR_HANDOFF/)).not.toBeInTheDocument()
    fireEvent.change(input, { target: { value: 'Another draft' } })
    fireEvent.click(handoff)
    expect(input).toHaveValue('Another draft')
    expect(screen.getByText(/Send or clear your current draft/)).toBeInTheDocument()
    expect(opened).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.click(handoff)
    expect(screen.getByTestId('handoff')).toHaveTextContent('/calendar')
    expect(screen.getByTestId('handoff')).toHaveTextContent(prompt)
    expect(screen.getByTestId('handoff')).toHaveTextContent('approved-calendar-handoff')
    expect(opened).toHaveBeenCalledOnce()
    expect(apiClient.post).toHaveBeenCalledTimes(1)
    window.removeEventListener('prepareAiReplay', opened)
  })

  it('cancels a calendar handoff without navigating or preparing a request', async () => {
    vi.mocked(apiClient.post).mockResolvedValue({ data: {
      message: 'Approve to prepare the calendar. [CREATE_CALENDAR_HANDOFF]',
    } })
    render(<MemoryRouter initialEntries={['/ai-chat']}><AiAssistantProvider><HandoffState /><AiChatPage /></AiAssistantProvider></MemoryRouter>)
    fireEvent.change(await screen.findByRole('textbox', { name: 'Message to AI' }), { target: { value: 'Create a Coordination Calendar' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('link', { name: 'Approve and prepare calendar' })).not.toBeInTheDocument()
    expect(screen.getByTestId('handoff')).toHaveTextContent('"path":"/ai-chat"')
    expect(screen.getByTestId('handoff')).toHaveTextContent('"replay":null')
    expect(apiClient.post).not.toHaveBeenCalled()
  })
})
