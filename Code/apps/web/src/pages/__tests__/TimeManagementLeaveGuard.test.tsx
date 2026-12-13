import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { startOfWeek } from 'date-fns'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom'
import {
  installDefaultApiMocks, installEditorDomPolyfills, mockDedupedGet, mockUseAuth,
} from './time-management-test-harness'
import { apiClient } from '../../lib/api-client'
import TimeManagementPage from '../TimeManagementPage'

describe('Time Management leave-page guard', () => {
  const originalWidth = window.innerWidth

  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    sessionStorage.clear()
    mockUseAuth.mockReturnValue({ isLoading: false, isAuthenticated: true, isTraveler: false })
    installDefaultApiMocks()
    installEditorDomPolyfills()
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
    localStorage.setItem('time-management-v1', JSON.stringify({ isLeftPanelOpen: false, expandedSections: [] }))
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth })
  })

  async function renderPageWithNav() {
    const week = startOfWeek(new Date(), { weekStartsOn: 1 })
    const start = new Date(Date.UTC(week.getFullYear(), week.getMonth(), week.getDate() + 2, 8))
    const event = {
      id: 'existing-item', title: 'Existing item', description: null, location: null,
      source_type: 'manual', source_id: 'mode-main',
      start_time: start.toISOString(), end_time: new Date(start.getTime() + 60 * 60000).toISOString(),
      category_ids: [], recurrence_rule: { type: 'none' },
    }
    const defaultGet = mockDedupedGet.getMockImplementation()
    mockDedupedGet.mockImplementation(async (url: string) => {
      if (url === '/api/time-management/modes') return { data: {
        activeModeId: 'mode-main',
        modes: [{
          id: 'mode-main', name: 'Main', main_color: '#2563eb', slot_minutes: 30,
          sync_calendars: [], time_backgrounds: [], collapsed_background_ids: [], quick_templates: [],
        }],
      } }
      if (url === '/api/user-events') return { data: { events: [event] } }
      return defaultGet?.(url)
    })
    render(
      <MemoryRouter initialEntries={['/time-management']}>
        <Routes>
          <Route path="/time-management" element={<><Link to="/coordinate-events">Go to Coordinate Events</Link><TimeManagementPage /></>} />
          <Route path="/coordinate-events" element={<p>Coordinate events page</p>} />
        </Routes>
      </MemoryRouter>
    )
    await screen.findAllByText('Existing item')
    const item = screen.getByTestId('calendar-day-column-2').querySelector<HTMLElement>('[data-time-management-item="true"]')
    if (!item) throw new Error('Expected the existing item in Wednesday column')
    return { item }
  }

  async function editAndLeave() {
    const { item } = await renderPageWithNav()
    fireEvent.click(item)
    fireEvent.change(screen.getByPlaceholderText('Type Title for Time Item'), { target: { value: 'Edited existing item' } })
    fireEvent.click(screen.getByRole('link', { name: 'Go to Coordinate Events' }))
  }

  it('navigates immediately when there are no unsaved edits', async () => {
    await renderPageWithNav()
    fireEvent.click(screen.getByRole('link', { name: 'Go to Coordinate Events' }))
    expect(await screen.findByText('Coordinate events page')).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Unsaved changes' })).not.toBeInTheDocument()
  })

  it('asks before leaving with unsaved edits and keeps them on Keep editing', async () => {
    await editAndLeave()
    expect(screen.getByRole('dialog', { name: 'Unsaved changes' })).toHaveTextContent('before leaving Time Management')
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }))
    expect(screen.queryByText('Coordinate events page')).not.toBeInTheDocument()
    expect(screen.getByPlaceholderText('Type Title for Time Item')).toHaveValue('Edited existing item')
    expect(apiClient.put).not.toHaveBeenCalledWith('/api/user-events/existing-item', expect.anything())
  })

  it('saves the pending edit and then leaves on Save and continue', async () => {
    await editAndLeave()
    fireEvent.click(screen.getByRole('button', { name: 'Save and continue' }))
    expect(await screen.findByText('Coordinate events page')).toBeInTheDocument()
    expect(apiClient.put).toHaveBeenCalledWith('/api/user-events/existing-item', expect.objectContaining({ title: 'Edited existing item' }))
  })

  it('leaves without saving when the user discards the edit', async () => {
    await editAndLeave()
    fireEvent.click(screen.getByRole('button', { name: 'Leave without saving' }))
    await waitFor(() => expect(screen.getByText('Coordinate events page')).toBeInTheDocument())
    expect(apiClient.put).not.toHaveBeenCalledWith('/api/user-events/existing-item', expect.anything())
  })
})
