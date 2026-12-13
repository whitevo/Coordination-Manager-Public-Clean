import '@testing-library/jest-dom/vitest'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import SwarmArchivePage from '../SwarmArchivePage'
import { apiClient } from '../../lib/api-client'

const { showToast, auth, navigateMock } = vi.hoisted(() => ({
  showToast: vi.fn(),
  auth: { roles: ['user', 'admin'] as string[] },
  navigateMock: vi.fn(),
}))

vi.mock('../../lib/api-client', () => {
  const client = { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }
  return { apiClient: client, dedupedGet: client.get }
})
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'admin-1', roles: auth.roles }, isAuthenticated: true }) }))
vi.mock('../../components/Toast', () => ({ useToast: () => ({ showToast }) }))
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>()
  return { ...actual, useNavigate: () => navigateMock }
})

const item = {
  id: '33333333-3333-4333-8333-333333333333',
  source: 'swarm-archive',
  kind: 'timeline-change-set',
  schemaVersion: 1,
  target: '2026-10',
  payload: {
    changes: [
      { op: 'edit-initiative', id: 'swarm-sessions', fields: { title: '<img src=x onerror=alert(1)>', status: 'active' }, reason: 'rename' },
      { op: 'delete-relation', from: 'a', to: 'b' },
    ],
  },
  note: null,
  contact: 'tevo@example.test',
  submitterUserId: null,
  submitterName: null,
  status: 'new',
  reviewerNote: null,
  reviewedBy: null,
  reviewedAt: null,
  createdAt: '2026-11-01T10:00:00.000Z',
}

const secondItem = {
  ...item,
  id: '44444444-4444-4444-8444-444444444444',
  reviewerNote: 'Keep this note',
  payload: { changes: [{ op: 'edit-initiative', id: 'second-initiative', fields: { title: 'Second' } }] },
}

async function renderPage() {
  await act(async () => { render(<MemoryRouter><SwarmArchivePage /></MemoryRouter>) })
}

beforeEach(() => {
  vi.clearAllMocks()
  auth.roles = ['user', 'admin']
  vi.mocked(apiClient.get).mockResolvedValue({ data: { items: [item], total: 1, page: 1, limit: 200 } })
  vi.mocked(apiClient.patch).mockResolvedValue({ data: { item: { ...item, status: 'accepted', reviewerNote: 'Merged' } } })
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn(async () => undefined) }, configurable: true })
})

describe('SwarmArchivePage', () => {
  it('redirects non-admins away', async () => {
    auth.roles = ['user']
    await renderPage()
    expect(navigateMock).toHaveBeenCalledWith('/settings?tab=profile')
    expect(apiClient.get).not.toHaveBeenCalled()
  })

  it('loads only Swarm Archive change sets and shows one row per change', async () => {
    await renderPage()
    const table = await screen.findByRole('table')
    expect(apiClient.get).toHaveBeenCalledWith('/api/submissions', expect.objectContaining({
      params: expect.objectContaining({ source: 'swarm-archive', kind: 'timeline-change-set', limit: '200' }),
    }))
    const rows = within(table).getAllByRole('row')
    expect(rows).toHaveLength(3)
    expect(within(rows[1]).getByText('Edit initiative')).toBeInTheDocument()
    expect(within(rows[1]).getByText('active')).toBeInTheDocument()
    expect(within(rows[2]).getByText('Remove relation')).toBeInTheDocument()
    expect(screen.getByText('(2 changes)')).toBeInTheDocument()
  })

  it('renders payload content as text, never as HTML', async () => {
    await renderPage()
    expect(await screen.findByText('<img src=x onerror=alert(1)>')).toBeInTheDocument()
    expect(document.querySelector('img[src="x"]')).toBeNull()
  })

  it('filters rows by change type and search', async () => {
    await renderPage()
    await screen.findByRole('table')
    fireEvent.change(screen.getByLabelText('Change'), { target: { value: 'delete-relation' } })
    expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(2)
    expect(screen.getByText('(1 of 2 changes)')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Change'), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'rename' } })
    await waitFor(() => expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(2))
  })

  it('saves a review for the request a row came in', async () => {
    await renderPage()
    fireEvent.click((await screen.findAllByRole('button', { name: 'Show review' }))[0])
    expect(screen.getByText(/sent in one save with 1 other change/)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Review status'), { target: { value: 'accepted' } })
    fireEvent.change(screen.getByLabelText('Reviewer note (optional)'), { target: { value: 'Merged' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save review' })) })
    expect(apiClient.patch).toHaveBeenCalledWith(`/api/submissions/${item.id}`, { status: 'accepted', reviewerNote: 'Merged' })
    expect(showToast).toHaveBeenCalledWith('Review saved', 'success')
  })

  it('selects shared requests together and select-all affects shown rows only', async () => {
    vi.mocked(apiClient.get).mockResolvedValue({ data: { items: [item, secondItem], total: 2, page: 1, limit: 200 } })
    await renderPage()
    const all = await screen.findByRole('checkbox', { name: 'Select all shown rows' })
    const first = screen.getByRole('checkbox', { name: 'Select change swarm-sessions' })
    const related = screen.getByRole('checkbox', { name: 'Select change a' })
    const second = screen.getByRole('checkbox', { name: 'Select change second-initiative' })

    fireEvent.click(first)
    expect(related).toBeChecked()
    expect(all).toBePartiallyChecked()
    expect(screen.getByText('1 request selected (2 changes)')).toBeInTheDocument()
    fireEvent.click(all)
    expect(second).toBeChecked()
    fireEvent.click(all)
    expect(first).not.toBeChecked()
    expect(second).not.toBeChecked()

    fireEvent.change(screen.getByLabelText('Change'), { target: { value: 'delete-relation' } })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all shown rows' }))
    expect(screen.getByText('1 request selected (2 changes)')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Change'), { target: { value: '' } })
    expect(screen.getByRole('checkbox', { name: 'Select change swarm-sessions' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Select change second-initiative' })).not.toBeChecked()
  })

  it('updates each selected request once, preserving notes and showing hidden selections', async () => {
    vi.mocked(apiClient.get).mockResolvedValue({ data: { items: [item, secondItem], total: 2, page: 1, limit: 200 } })
    vi.mocked(apiClient.patch).mockImplementation(async (url) => ({
      data: { item: { ...(url.includes(secondItem.id) ? secondItem : item), status: 'accepted' } },
    }))
    await renderPage()
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select all shown rows' }))
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'second-initiative' } })
    await waitFor(() => expect(screen.getByText(/1 selected request is hidden by filters/)).toBeInTheDocument())
    fireEvent.change(screen.getByLabelText('Status for selected requests'), { target: { value: 'accepted' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Update selected statuses' })) })
    expect(apiClient.patch).toHaveBeenCalledTimes(2)
    expect(apiClient.patch).toHaveBeenCalledWith(`/api/submissions/${item.id}`, { status: 'accepted' })
    expect(apiClient.patch).toHaveBeenCalledWith(`/api/submissions/${secondItem.id}`, { status: 'accepted' })
    expect(showToast).toHaveBeenCalledWith('Updated 2 requests', 'success')
    expect(screen.getByText('0 requests selected (0 changes)')).toBeInTheDocument()
    expect(within(screen.getByRole('table')).getByText('Accepted')).toBeInTheDocument()
  })

  it('keeps failed requests selected and reports partial updates for retry', async () => {
    vi.mocked(apiClient.get).mockResolvedValue({ data: { items: [item, secondItem], total: 2, page: 1, limit: 200 } })
    vi.mocked(apiClient.patch)
      .mockResolvedValueOnce({ data: { item: { ...item, status: 'reviewed' } } })
      .mockRejectedValueOnce({ response: { data: { message: 'Please retry' } } })
    await renderPage()
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select all shown rows' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Update selected statuses' })) })
    expect(showToast).toHaveBeenCalledWith('Updated 1 of 2 requests. 1 remain selected. Please retry', 'error')
    expect(screen.getByRole('checkbox', { name: 'Select change swarm-sessions' })).not.toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Select change second-initiative' })).toBeChecked()
    expect(screen.getByText('1 request selected (1 change)')).toBeInTheDocument()
  })

  it('stops after rate limiting and retains failed and unattempted requests', async () => {
    const thirdItem = { ...secondItem, id: '55555555-5555-4555-8555-555555555555' }
    vi.mocked(apiClient.get).mockResolvedValue({ data: { items: [item, secondItem, thirdItem], total: 3, page: 1, limit: 200 } })
    vi.mocked(apiClient.patch).mockRejectedValueOnce({ response: { status: 429, data: { message: 'Too many requests' } } })
    await renderPage()
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select all shown rows' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Update selected statuses' })) })
    expect(apiClient.patch).toHaveBeenCalledTimes(1)
    expect(showToast).toHaveBeenCalledWith('Updated 0 of 3 requests. 3 remain selected. Too many requests', 'error')
    expect(screen.getByText('3 requests selected (4 changes)')).toBeInTheDocument()
  })

  it('copies only the selected requests as a tab-separated table and as JSON', async () => {
    vi.mocked(apiClient.get).mockResolvedValue({ data: { items: [item, secondItem], total: 2, page: 1, limit: 200 } })
    await renderPage()
    await screen.findByRole('table')
    expect(screen.getByRole('button', { name: 'Copy as table' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Copy as JSON' })).toBeDisabled()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select change second-initiative' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy as table' })) })
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalled())
    const text = vi.mocked(navigator.clipboard.writeText).mock.calls[0][0]
    expect(text.split('\n')).toHaveLength(2)
    expect(text).toContain('second-initiative')
    expect(text).not.toContain('swarm-sessions')
    expect(showToast).toHaveBeenCalledWith('Copied 1 change as a table', 'success')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy as JSON' })) })
    const copied = JSON.parse(vi.mocked(navigator.clipboard.writeText).mock.calls[1][0]) as Array<{ id: string }>
    expect(copied.map((entry) => entry.id)).toEqual([secondItem.id])
  })

  it('copies every change of a selected request, including changes hidden by filters', async () => {
    await renderPage()
    await screen.findByRole('table')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select change swarm-sessions' }))
    fireEvent.change(screen.getByPlaceholderText('Initiative, value, reason, contact'), { target: { value: 'swarm-sessions' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy as table' })) })
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalled())
    const text = vi.mocked(navigator.clipboard.writeText).mock.calls[0][0]
    expect(text.split('\n')).toHaveLength(4)
    expect(text.split('\n')[3]).toContain('delete-relation\ta\tb')
  })

  it('shows API access instructions', async () => {
    await renderPage()
    fireEvent.click(screen.getByRole('button', { name: /API access/ }))
    expect(screen.getByText(/Authorization: Bearer <SUBMISSIONS_API_KEY>/)).toBeInTheDocument()
  })
})
