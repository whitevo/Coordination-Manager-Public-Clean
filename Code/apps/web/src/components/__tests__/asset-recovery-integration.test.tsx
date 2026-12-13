import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ErrorBoundary from '../ErrorBoundary'
import AppWithRecovery from '../app-with-recovery'

vi.mock('@/App', () => ({ default: () => <div>Application content</div> }))
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => mockAuth,
}))

const mockAuth = {
  user: null as { id: string } | null,
  isLoading: false,
  initializationError: null as string | null,
  retrySession: vi.fn(),
}

function BrokenPage(): never {
  throw new Error('Failed to fetch dynamically imported module: /assets/page-old.js')
}

describe('React asset recovery integration', () => {
  beforeEach(() => {
    sessionStorage.clear()
    mockAuth.user = null
    mockAuth.isLoading = false
    mockAuth.initializationError = null
    mockAuth.retrySession.mockClear()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    delete window.__assetRecovery
    vi.restoreAllMocks()
  })

  it('marks the app ready after mounting, disabling automatic asset reloads', () => {
    const markReady = vi.fn()
    window.__assetRecovery = { markReady, handleError: vi.fn() }
    render(<AppWithRecovery />)
    expect(screen.getByText('Application content')).not.toBeNull()
    expect(markReady).toHaveBeenCalledOnce()
  })

  it('does not invoke the generic crash auto-reload for an asset failure', () => {
    const handleError = vi.fn().mockReturnValue(true)
    window.__assetRecovery = { markReady: vi.fn(), handleError }
    render(<ErrorBoundary><BrokenPage /></ErrorBoundary>)
    expect(handleError).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Failed to fetch dynamically imported module: /assets/page-old.js',
    }))
    expect(sessionStorage.getItem('errorBoundaryAutoReload')).toBeNull()
    expect(screen.getByRole('button', { name: 'Reload' })).not.toBeNull()
  })

  it('keeps the crash fallback usable after bounded retries if the early script is unavailable', async () => {
    vi.useFakeTimers()
    sessionStorage.setItem('errorBoundaryAutoReload', '1')
    render(<ErrorBoundary><BrokenPage /></ErrorBoundary>)
    await act(() => vi.advanceTimersByTimeAsync(1000))
    await act(() => vi.advanceTimersByTimeAsync(2000))
    await act(() => vi.advanceTimersByTimeAsync(2000))
    expect(screen.getByRole('heading', { name: 'Something went wrong' })).not.toBeNull()
  })

  it('recovers a transient render failure without reloading', async () => {
    vi.useFakeTimers()
    let failing = true
    function Page() {
      if (failing) throw new Error('Network Error')
      return <div>Recovered page</div>
    }
    render(<ErrorBoundary><Page /></ErrorBoundary>)
    expect(screen.getByRole('status').textContent).toContain('Trying to recover')
    expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull()
    failing = false
    await act(() => vi.advanceTimersByTimeAsync(1000))
    expect(screen.getByText('Recovered page')).not.toBeNull()
    expect(sessionStorage.getItem('errorBoundaryAutoReload')).toBeNull()
  })

  it('stops transient retries after five seconds and allows another manual attempt', async () => {
    vi.useFakeTimers()
    let failing = true
    function Page() {
      if (failing) throw new Error('Network Error')
      return <div>Recovered page</div>
    }
    render(<ErrorBoundary><Page /></ErrorBoundary>)
    await act(() => vi.advanceTimersByTimeAsync(1000))
    await act(() => vi.advanceTimersByTimeAsync(2000))
    await act(() => vi.advanceTimersByTimeAsync(1999))
    expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull()
    await act(() => vi.advanceTimersByTimeAsync(1))
    expect(screen.getByRole('button', { name: 'Reload' })).not.toBeNull()
    failing = false
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(screen.getByText('Recovered page')).not.toBeNull()
  })

  it('does not automatically retry programming errors', () => {
    function Page(): never { throw new TypeError('Cannot read properties of undefined') }
    render(<ErrorBoundary><Page /></ErrorBoundary>)
    expect(screen.getByRole('button', { name: 'Try again' })).not.toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('does not start another retry window when a suspended tab resumes after the deadline', async () => {
    vi.useFakeTimers()
    function Page(): never { throw new Error('Network Error') }
    render(<ErrorBoundary><Page /></ErrorBoundary>)
    vi.setSystemTime(Date.now() + 10_000)
    await act(() => vi.advanceTimersByTimeAsync(1000))
    expect(screen.getByRole('button', { name: 'Try again' })).not.toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('waits for authentication before mounting account-dependent pages', () => {
    const markReady = vi.fn()
    window.__assetRecovery = { markReady, handleError: vi.fn() }
    mockAuth.isLoading = true
    const { rerender } = render(<AppWithRecovery />)
    expect(screen.queryByText('Application content')).toBeNull()
    expect(markReady).not.toHaveBeenCalled()
    mockAuth.isLoading = false
    mockAuth.initializationError = 'Session timed out'
    rerender(<AppWithRecovery />)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(mockAuth.retrySession).toHaveBeenCalledOnce()
    mockAuth.initializationError = null
    rerender(<AppWithRecovery />)
    expect(screen.getByText('Application content')).not.toBeNull()
    expect(markReady).toHaveBeenCalledOnce()
  })

  it('preserves mounted content when background session recovery fails', () => {
    mockAuth.user = { id: 'current-user' }
    const { rerender } = render(<AppWithRecovery />)
    const content = screen.getByText('Application content')
    mockAuth.initializationError = 'Connection unavailable'
    rerender(<AppWithRecovery />)
    expect(screen.getByText('Application content')).toBe(content)
    mockAuth.initializationError = null
    rerender(<AppWithRecovery />)
    expect(screen.getByText('Application content')).toBe(content)
  })
})
