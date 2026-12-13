import '@testing-library/jest-dom/vitest'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import AiFeedbackPage from '../AiFeedbackPage'
import { apiClient } from '../../lib/api-client'
import { AiAssistantProvider, useAiAssistant } from '../../contexts/AiAssistantContext'

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { roles: ['admin'] } }),
}))
vi.mock('../../components/SentimentGrid', () => ({ default: () => null }))
vi.mock('../../lib/timezone-data', () => ({
  getPrimaryTimezone: () => 'UTC',
  formatDateInTimezone: () => 'Today',
}))
vi.mock('../../lib/api-client', () => ({
  apiClient: { get: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))

const source = '550e8400-e29b-41d4-a716-446655440001'
const target = '550e8400-e29b-41d4-a716-446655440002'
const item = {
  id: source, user_id: 'user', user_prompt: 'Source feedback', ai_answer: 'Answer',
  user_display_name: 'User', user_email: null, user_avatar_url: null,
  sentiment_valence: 0, sentiment_trust: 0, feedback_text: null,
  status: 'open', merged_into_id: null, admin_response: null, created_at: '2026-01-01T00:00:00Z',
}
const mainItem = { ...item, id: target, user_prompt: 'Main feedback' }
const closedItem = { ...item, id: '550e8400-e29b-41d4-a716-446655440003', user_prompt: 'Closed feedback', status: 'resolved' }

function ReplayState() {
  const { replay } = useAiAssistant()
  const location = useLocation()
  return <output data-testid="replay-state">{location.pathname}:{replay?.prompt}</output>
}

function renderPage() {
  return render(<MemoryRouter initialEntries={['/feedback']}><AiAssistantProvider><AiFeedbackPage embedded /><ReplayState /></AiAssistantProvider></MemoryRouter>)
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(apiClient.get).mockResolvedValue({
    data: { feedback: [item, mainItem, closedItem], total: 12, savedStatusOrder: null },
  })
  vi.mocked(apiClient.patch).mockResolvedValue({ data: {} })
  vi.mocked(apiClient.put).mockResolvedValue({ data: {} })
})

describe('AI feedback workflow', () => {
  it('groups visible merged cards after their main card while leaving unrelated cards separate', async () => {
    const anotherMerged = { ...item, id: 'merged-2', user_prompt: 'Another merged feedback', status: 'merged', merged_into_id: target }
    vi.mocked(apiClient.get).mockResolvedValue({
      data: { feedback: [{ ...item, status: 'merged', merged_into_id: target }, closedItem, mainItem, anotherMerged], total: 4 },
    })
    renderPage()
    const group = await screen.findByRole('group', { name: 'Merged feedback: Main feedback' })
    const headers = within(group).getAllByRole('button')
    expect(headers.map(header => header.textContent)).toEqual([
      expect.stringContaining('Main feedback'),
      expect.stringContaining('Source feedback'),
      expect.stringContaining('Another merged feedback'),
    ])
    expect(within(group).getByRole('img', { name: '2 merged items with this main feedback' }))
      .toHaveAttribute('title', '2 merged items with this main feedback')
    expect(within(group).queryByText('2 merged items with this main feedback')).not.toBeInTheDocument()
    expect(within(group).queryByText('Merged into main feedback')).not.toBeInTheDocument()
    expect(within(group).queryByText('Closed feedback')).not.toBeInTheDocument()
    fireEvent.click(within(group).getByText('Source feedback'))
    expect(within(group).getByText('User Prompt')).toBeInTheDocument()
  })

  it('groups sources with a hidden main item and explains the page or filter boundary', async () => {
    vi.mocked(apiClient.get).mockResolvedValue({
      data: { feedback: [{ ...item, status: 'merged', merged_into_id: target }, closedItem], total: 2 },
    })
    renderPage()
    const group = await screen.findByRole('group', { name: `Merged feedback: ${target}` })
    expect(within(group).getByRole('img', { name: `Main feedback is outside this page or filter (${target})` }))
      .toHaveAttribute('title', `Main feedback is outside this page or filter (${target})`)
    expect(screen.getAllByRole('group')).toHaveLength(1)
    expect(apiClient.get).toHaveBeenCalledWith('/api/ai-feedback', expect.objectContaining({
      params: expect.objectContaining({ page: '1', limit: '5' }),
    }))
  })

  it('merges into a visible eligible card without allowing self-selection', async () => {
    renderPage()
    fireEvent.click(await screen.findByText('Source feedback'))
    const merged = within(screen.getByRole('radiogroup', { name: 'Status' })).getByRole('radio', { name: 'Merged' })
    await waitFor(() => expect(merged).toBeEnabled())
    fireEvent.click(merged)
    expect(merged).toHaveAttribute('aria-checked', 'true')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Merge into Source feedback/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Merge into Closed feedback/ })).toBeDisabled()
    expect(apiClient.patch).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /Merge into Main feedback/ }))
    await waitFor(() => expect(apiClient.patch).toHaveBeenCalledWith(`/api/ai-feedback/${source}`, {
      status: 'merged', merged_into_id: target,
    }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Cancel merge' })).not.toBeInTheDocument())
  })

  it('cancels selection and restores the original status without a write', async () => {
    vi.mocked(apiClient.get).mockResolvedValue({
      data: { feedback: [{ ...item, status: 'moved_to_dev' }, mainItem], total: 2, savedStatusOrder: null },
    })
    renderPage()
    fireEvent.click(await screen.findByText('Source feedback'))
    const statuses = screen.getByRole('radiogroup', { name: 'Status' })
    const merged = within(statuses).getByRole('radio', { name: 'Merged' })
    await waitFor(() => expect(merged).toBeEnabled())
    fireEvent.click(merged)
    expect(merged).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel merge' }))
    expect(within(statuses).getByRole('radio', { name: 'Moved to Dev' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.queryByRole('button', { name: /Merge into Main feedback/ })).not.toBeInTheDocument()
    expect(apiClient.patch).not.toHaveBeenCalled()
  })

  it('saves an independent status order and changes the page size', async () => {
    renderPage()
    await screen.findByText('Source feedback')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Move Merged earlier' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Move Merged earlier' }))
    await waitFor(() => expect(apiClient.put).toHaveBeenCalledWith('/api/ai-feedback/order', {
      statusOrder: ['open', 'moved_to_dev', 'affirmed', 'resolved', 'merged', 'dismissed'],
    }))
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Items per page' })).getByRole('radio', { name: '10' }))
    await waitFor(() => expect(apiClient.put).toHaveBeenCalledWith('/api/ai-feedback/page-size', { pageSize: 10 }))
    await waitFor(() => expect(apiClient.get).toHaveBeenCalledWith('/api/ai-feedback', expect.objectContaining({
      params: expect.objectContaining({ page: '1', limit: '10' }),
    })))
  })

  it('restores saved ordering and page size after remounting', async () => {
    const savedOrder = ['open', 'moved_to_dev', 'affirmed', 'resolved', 'merged', 'dismissed']
    let accountOrder: string[] | null = null
    let accountPageSize: number | null = null
    vi.mocked(apiClient.get).mockImplementation(async () => ({
      data: { feedback: [item], total: 1, savedStatusOrder: accountOrder, savedPageSize: accountPageSize },
    }))
    vi.mocked(apiClient.put).mockImplementation(async url => {
      if (url === '/api/ai-feedback/order') accountOrder = savedOrder
      if (url === '/api/ai-feedback/page-size') accountPageSize = 10
      return { data: {} }
    })
    const first = renderPage()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Move Merged earlier' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Move Merged earlier' }))
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Items per page' })).getByRole('radio', { name: '10' }))
    await waitFor(() => expect(within(screen.getByRole('radiogroup', { name: 'Items per page' })).getByRole('radio', { name: '10' })).toHaveAttribute('aria-checked', 'true'))
    await waitFor(() => expect(apiClient.put).toHaveBeenCalledWith('/api/ai-feedback/order', { statusOrder: savedOrder }))
    first.unmount()
    vi.mocked(apiClient.get).mockClear()
    renderPage()
    await waitFor(() => expect(apiClient.get).toHaveBeenCalledWith('/api/ai-feedback', expect.objectContaining({
      params: expect.objectContaining({ limit: '10', statusOrder: JSON.stringify(savedOrder) }),
    })))
    expect(within(screen.getByRole('radiogroup', { name: 'Items per page' })).getByRole('radio', { name: '10' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('button', { name: 'Move Dismissed later' })).toBeDisabled()
  })

  it('keeps the previous page size and shows an error when saving fails', async () => {
    vi.mocked(apiClient.put).mockRejectedValue(new Error('Failed to save'))
    renderPage()
    const sizes = screen.getByRole('radiogroup', { name: 'Items per page' })
    const ten = within(sizes).getByRole('radio', { name: '10' })
    await waitFor(() => expect(ten).toBeEnabled())
    fireEvent.click(ten)
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save the AI feedback page size')
    expect(within(sizes).getByRole('radio', { name: '5' })).toHaveAttribute('aria-checked', 'true')
  })

  it('shows merge failures and keeps selection mode available for retry or cancellation', async () => {
    vi.mocked(apiClient.patch).mockRejectedValue({ response: { data: { error: 'Select an active main feedback item' } } })
    renderPage()
    fireEvent.click(await screen.findByText('Source feedback'))
    const merged = within(screen.getByRole('radiogroup', { name: 'Status' })).getByRole('radio', { name: 'Merged' })
    await waitFor(() => expect(merged).toBeEnabled())
    fireEvent.click(merged)
    fireEvent.click(screen.getByRole('button', { name: /Merge into Main feedback/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Select an active main feedback item')
    expect(screen.getByRole('button', { name: 'Cancel merge' })).toBeEnabled()
  })

  it('keeps the source selected while navigating to a target on another page', async () => {
    vi.mocked(apiClient.get).mockImplementation(async (_url, config) => ({
      data: { feedback: config?.params && typeof config.params === 'object' && 'page' in config.params && config.params.page === '2' ? [mainItem] : [item], total: 6, savedStatusOrder: null },
    }))
    renderPage()
    fireEvent.click(await screen.findByText('Source feedback'))
    const merged = within(screen.getByRole('radiogroup', { name: 'Status' })).getByRole('radio', { name: 'Merged' })
    await waitFor(() => expect(merged).toBeEnabled())
    fireEvent.click(merged)
    fireEvent.click(screen.getAllByRole('button', { name: 'Next' })[0])
    const targetButton = await screen.findByRole('button', { name: /Merge into Main feedback/ })
    await waitFor(() => expect(targetButton).toBeEnabled())
    expect(screen.getByText(/Select the main feedback to merge/)).toHaveTextContent('Source feedback')
    fireEvent.click(targetButton)
    await waitFor(() => expect(apiClient.patch).toHaveBeenCalledWith(`/api/ai-feedback/${source}`, {
      status: 'merged', merged_into_id: target,
    }))
  })

  it('disables visible merge targets while the next page is loading', async () => {
    let releasePage: () => void = () => { throw new Error('Page request was not started') }
    vi.mocked(apiClient.get).mockImplementation(async (_url, config) => {
      if (config?.params && typeof config.params === 'object' && 'page' in config.params && config.params.page === '2') {
        await new Promise<void>(resolve => { releasePage = resolve })
        return { data: { feedback: [closedItem], total: 6, savedStatusOrder: null } }
      }
      return { data: { feedback: [item, mainItem], total: 6, savedStatusOrder: null } }
    })
    renderPage()
    fireEvent.click(await screen.findByText('Source feedback'))
    const merged = within(screen.getByRole('radiogroup', { name: 'Status' })).getByRole('radio', { name: 'Merged' })
    await waitFor(() => expect(merged).toBeEnabled())
    fireEvent.click(merged)
    fireEvent.click(screen.getAllByRole('button', { name: 'Next' })[0])
    await waitFor(() => expect(screen.getByRole('button', { name: /Merge into Main feedback/ })).toBeDisabled())
    expect(apiClient.patch).not.toHaveBeenCalled()
    await act(async () => { releasePage() })
    expect(await screen.findByText('Closed feedback')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Merge into Closed feedback/ })).toBeDisabled()
  })

  it('disables replay for older feedback without a source', async () => {
    renderPage()
    fireEvent.click(await screen.findByText('Source feedback'))
    expect(screen.getByRole('button', { name: 'Replay scenario' })).toBeDisabled()
    expect(screen.getByText(/source page was not recorded/)).toBeInTheDocument()
  })

  it('explains why mailbox reply suggestions cannot be replayed as chat', async () => {
    vi.mocked(apiClient.get).mockResolvedValue({
      data: { feedback: [{ ...item, source_path: '/mailbox', source_surface: 'mailbox_reply' }], total: 1, savedStatusOrder: null },
    })
    renderPage()
    fireEvent.click(await screen.findByText('Source feedback'))
    expect(screen.getByRole('button', { name: 'Replay scenario' })).toBeDisabled()
    expect(screen.getByText(/require the original mailbox message/)).toBeInTheDocument()
  })

  it('groups replay and improvement prompt actions together', async () => {
    renderPage()
    fireEvent.click(await screen.findByText('Source feedback'))
    const actions = screen.getByRole('group', { name: 'Feedback actions' })
    expect(within(actions).getByRole('button', { name: 'Replay scenario' })).toBeDisabled()
    expect(within(actions).getByRole('button', { name: 'Copy Improvement Prompt' })).toBeEnabled()
  })

  it('navigates to the saved page and prepares the prompt without submitting', async () => {
    vi.mocked(apiClient.get).mockResolvedValue({
      data: { feedback: [{ ...item, source_path: '/time-management', source_surface: 'panel' }], total: 1, savedStatusOrder: null },
    })
    const open = vi.fn()
    window.addEventListener('prepareAiReplay', open)
    try {
      renderPage()
      fireEvent.click(await screen.findByText('Source feedback'))
      fireEvent.click(screen.getByRole('button', { name: 'Replay scenario' }))
      expect(screen.getByTestId('replay-state')).toHaveTextContent('/time-management:Source feedback')
      expect(open).toHaveBeenCalledOnce()
      expect(apiClient.patch).not.toHaveBeenCalled()
    } finally {
      window.removeEventListener('prepareAiReplay', open)
    }
  })
})
