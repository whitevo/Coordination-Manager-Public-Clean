import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import {
  installDefaultApiMocks,
  installEditorDomPolyfills,
  mockDedupedGet,
  mockUseAuth,
} from './time-management-test-harness'
import TimeManagementPage from '../TimeManagementPage'

describe('TimeManagement Full View labels', () => {
  const originalWidth = window.innerWidth

  beforeEach(() => {
    vi.clearAllMocks()
    mockUseAuth.mockReturnValue({ isLoading: false, isAuthenticated: true, isTraveler: false })
    installDefaultApiMocks()
    installEditorDomPolyfills()
    const defaultGet = mockDedupedGet.getMockImplementation()
    mockDedupedGet.mockImplementation(async (url: string) => {
      if (url === '/api/time-management/categories') {
        return {
          data: {
            categories: [{
              id: 'cat-focus',
              label: 'Focus',
              color: '#16a34a',
              font_color: '#ffffff',
              background_opacity: 1,
              item_opacity: 1,
              sort_order: 0,
              source_id: 'mode-main',
            }],
          },
        }
      }
      return defaultGet?.(url)
    })
  })

  afterEach(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth })
  })

  async function openFullView() {
    render(<MemoryRouter><TimeManagementPage /></MemoryRouter>)
    fireEvent.click(await screen.findByTitle('Open full view editor'))
    await screen.findByRole('button', {
      name: window.innerWidth < 768 ? 'Reveal more tools' : 'Collapse',
    }, { timeout: 5000 })
    return within(await screen.findByTestId('full-editor-overlay'))
  }

  it('shows expandable colored labels in desktop Full View', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 })
    const editor = await openFullView()

    expect(editor.getByTestId('full-view-labels-disclosure')).toHaveAttribute('aria-expanded', 'false')
    expect(editor.getByTestId('full-view-labels-disclosure').parentElement?.parentElement)
      .toBe(editor.getByRole('button', { name: 'Add Location' }).parentElement)

    fireEvent.click(editor.getByTestId('full-view-labels-disclosure'))
    const labels = document.getElementById(editor.getByTestId('full-view-labels-disclosure').getAttribute('aria-controls') || '')
    expect(labels).not.toBeNull()
    if (!labels) return
    expect(labels).toHaveClass('basis-full')
    const toolbarButtons = editor.getByRole('button', { name: 'Add Location' }).parentElement
    expect(toolbarButtons).not.toContainElement(labels)
    expect(toolbarButtons?.parentElement).toContainElement(labels)

    const focusLabel = within(labels).getByRole('button', { name: 'Focus' })
    fireEvent.click(focusLabel)
    expect(focusLabel).toHaveAttribute('aria-pressed', 'true')
    expect(focusLabel).toHaveStyle({ backgroundColor: '#16a34a' })
    fireEvent.click(editor.getByTestId('full-view-labels-disclosure'))
    expect(editor.queryByRole('region', { name: 'Labels' })).not.toBeInTheDocument()
    fireEvent.click(editor.getByTestId('full-view-labels-disclosure'))
    expect(editor.getByRole('button', { name: 'Focus' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('places expandable labels under the mobile Reveal more tools control', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    const editor = await openFullView()

    expect(editor.queryByTestId('full-view-labels-disclosure')).not.toBeInTheDocument()
    fireEvent.click(await editor.findByRole('button', { name: 'Reveal more tools' }))

    const labelsDisclosure = editor.getByTestId('full-view-labels-disclosure')
    expect(labelsDisclosure).toHaveAttribute('aria-expanded', 'false')
    expect(labelsDisclosure.parentElement?.parentElement)
      .toBe(editor.getByRole('button', { name: 'Add Location' }).parentElement)
    fireEvent.click(labelsDisclosure)
    const labels = document.getElementById(labelsDisclosure.getAttribute('aria-controls') || '')
    expect(labels).not.toBeNull()
    if (!labels) return
    const toolbarButtons = editor.getByRole('button', { name: 'Add Location' }).parentElement
    expect(toolbarButtons).not.toContainElement(labels)
    expect(toolbarButtons?.parentElement).toContainElement(labels)

    const focusLabel = within(labels).getByRole('button', { name: 'Focus' })
    expect(focusLabel).toHaveClass('min-h-11')
    fireEvent.click(focusLabel)
    expect(focusLabel).toHaveAttribute('aria-pressed', 'true')
  })
})
