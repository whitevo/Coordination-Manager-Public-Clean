import '@testing-library/jest-dom/vitest'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { StrictMode } from 'react'
import type { AuthChangeEvent, Session } from '@supabase/supabase-js'
import { AuthProvider, useAuth } from '../AuthContext'

const mockGetSession = vi.fn()
const mockOnAuthStateChange = vi.fn()
const mockUnsubscribe = vi.fn()
const mockFetchUserProfile = vi.fn()
const mockSignOut = vi.fn()
let authStateChange: (event: AuthChangeEvent, session: Session | null) => void

function sessionFor(id: string, token = id): Session {
  return {
    access_token: token,
    refresh_token: `refresh-${id}`,
    expires_in: 3600,
    token_type: 'bearer',
    user: { id, email: `${id}@example.com`, app_metadata: {}, user_metadata: {}, aud: 'authenticated', created_at: '' },
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((settle) => { resolve = settle })
  return { promise, resolve }
}

vi.mock('../../lib/supabase', () => ({
  isAuthPersistenceRemembered: () => false,
  setAuthPersistence: vi.fn(),
  supabase: {
    auth: {
      getSession: () => mockGetSession(),
      onAuthStateChange: (...args: unknown[]) => mockOnAuthStateChange(...args),
    },
  },
}))

vi.mock('../../lib/auth-service', () => ({
  signInWithGoogle: vi.fn(),
  signInAsTraveler: vi.fn(),
  registerWithManagedWallet: vi.fn(),
  signOut: () => mockSignOut(),
  fetchUserProfile: (...args: unknown[]) => mockFetchUserProfile(...args),
  updateUserProfile: vi.fn(),
  mapSupabaseUser: (user: Session['user']) => ({ id: user.id, email: user.email ?? '' }),
}))

vi.mock('../../lib/cardano-wallet', () => ({
  signInWithCardanoWallet: vi.fn(),
}))

vi.mock('../../lib/use-timezones', () => ({
  STORAGE_KEY: 'test-timezones',
}))
vi.mock('../../lib/session-activity', () => ({
  recordActivity: vi.fn(),
  hasExceededInactivityLimit: () => false,
  clearActivity: vi.fn(),
}))

function AuthProbe() {
  const { user, session, isLoading, isAuthenticated, initializationError, retrySession, logout } = useAuth()

  return (
    <div>
      <span data-testid="loading">{String(isLoading)}</span>
      <span data-testid="authenticated">{String(isAuthenticated)}</span>
      <span data-testid="user">{user?.id ?? 'none'}</span>
      <span data-testid="token">{session?.access_token ?? 'none'}</span>
      <span data-testid="error">{initializationError ?? 'none'}</span>
      <button onClick={retrySession}>Retry session</button>
      <button onClick={() => { void logout() }}>Logout</button>
    </div>
  )
}

describe('AuthProvider', () => {
  beforeEach(() => {
    mockGetSession.mockReset()
    mockOnAuthStateChange.mockReset()
    mockUnsubscribe.mockReset()
    mockFetchUserProfile.mockReset()
    mockSignOut.mockReset().mockResolvedValue(undefined)
    mockGetSession.mockResolvedValue({ data: { session: null }, error: null })
    mockOnAuthStateChange.mockImplementation((callback: typeof authStateChange) => {
      authStateChange = callback
      return { data: { subscription: { unsubscribe: mockUnsubscribe } } }
    })
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('clears loading state when Supabase session initialization fails', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    mockGetSession.mockRejectedValue(new Error('Invalid session configuration'))

    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    )

    await waitFor(() => {
      expect(screen.getByTestId('loading')).toHaveTextContent('false')
    })

    expect(screen.getByTestId('authenticated')).toHaveTextContent('false')
    expect(warnSpy).toHaveBeenCalledWith(
      'Supabase session initialization failed:',
      expect.any(Error),
    )
    expect(screen.getByTestId('error')).not.toHaveTextContent('none')
  })

  it('retries a temporary session failure before exposing account data', async () => {
    vi.useFakeTimers()
    mockGetSession.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue({ data: { session: sessionFor('current') }, error: null })
    mockFetchUserProfile.mockResolvedValue({ id: 'current', email: 'current@example.com' })
    render(<AuthProvider><AuthProbe /></AuthProvider>)
    await act(() => vi.advanceTimersByTimeAsync(499))
    expect(screen.getByTestId('loading')).toHaveTextContent('true')
    expect(screen.getByTestId('user')).toHaveTextContent('none')
    await act(() => vi.advanceTimersByTimeAsync(1))
    expect(screen.getByTestId('authenticated')).toHaveTextContent('true')
    expect(mockGetSession).toHaveBeenCalledTimes(2)
  })

  it('stops a hanging session lookup at five seconds without treating it as signed out, and allows retry', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    mockGetSession.mockReturnValue(new Promise(() => {}))
    render(<AuthProvider><AuthProbe /></AuthProvider>)
    await act(() => vi.advanceTimersByTimeAsync(4999))
    expect(screen.getByTestId('loading')).toHaveTextContent('true')
    await act(() => vi.advanceTimersByTimeAsync(1))
    expect(screen.getByTestId('loading')).toHaveTextContent('false')
    expect(screen.getByTestId('error')).toHaveTextContent('could not be restored')
    expect(mockGetSession).toHaveBeenCalledTimes(3)
    mockGetSession.mockResolvedValue({ data: { session: null }, error: null })
    await act(async () => { fireEvent.click(screen.getByText('Retry session')) })
    expect(screen.getByTestId('error')).toHaveTextContent('none')
    expect(screen.getByTestId('authenticated')).toHaveTextContent('false')
  })

  it('ignores a profile response that arrives after logout', async () => {
    const profile = deferred<{ id: string; email: string }>()
    mockGetSession.mockResolvedValue({ data: { session: sessionFor('old') }, error: null })
    mockFetchUserProfile.mockReturnValue(profile.promise)
    render(<AuthProvider><AuthProbe /></AuthProvider>)
    await waitFor(() => expect(mockFetchUserProfile).toHaveBeenCalledOnce())
    await act(async () => { fireEvent.click(screen.getByText('Logout')) })
    await act(async () => { profile.resolve({ id: 'old', email: 'old@example.com' }) })
    expect(screen.getByTestId('user')).toHaveTextContent('none')
    expect(screen.getByTestId('token')).toHaveTextContent('none')
  })

  it('does not restore an old account while logout is still completing', async () => {
    const logout = deferred<void>()
    mockSignOut.mockReturnValue(logout.promise)
    mockGetSession.mockResolvedValue({ data: { session: sessionFor('old') }, error: null })
    mockFetchUserProfile.mockResolvedValue({ id: 'old', email: 'old@example.com' })
    render(<AuthProvider><AuthProbe /></AuthProvider>)
    await waitFor(() => expect(screen.getByTestId('authenticated')).toHaveTextContent('true'))
    await act(async () => {
      fireEvent.click(screen.getByText('Logout'))
      window.dispatchEvent(new Event('online'))
      authStateChange('TOKEN_REFRESHED', sessionFor('old'))
    })
    expect(mockGetSession).toHaveBeenCalledOnce()
    expect(screen.getByTestId('user')).toHaveTextContent('none')
    await act(async () => { logout.resolve() })
    expect(screen.getByTestId('authenticated')).toHaveTextContent('false')
  })

  it('does not overwrite a new account with an old profile response', async () => {
    const oldProfile = deferred<{ id: string; email: string }>()
    mockGetSession.mockResolvedValue({ data: { session: sessionFor('old') }, error: null })
    mockFetchUserProfile.mockReturnValueOnce(oldProfile.promise)
      .mockResolvedValue({ id: 'new', email: 'new@example.com' })
    render(<AuthProvider><AuthProbe /></AuthProvider>)
    await waitFor(() => expect(mockFetchUserProfile).toHaveBeenCalledOnce())
    await act(async () => { authStateChange('SIGNED_IN', sessionFor('new')) })
    await act(async () => { oldProfile.resolve({ id: 'old', email: 'old@example.com' }) })
    expect(screen.getByTestId('user')).toHaveTextContent('new')
    expect(screen.getByTestId('token')).toHaveTextContent('new')
  })

  it('does not overwrite a login with an older initial session lookup', async () => {
    const initialSession = deferred<{ data: { session: Session | null }; error: null }>()
    mockGetSession.mockReturnValue(initialSession.promise)
    mockFetchUserProfile.mockResolvedValue({ id: 'new', email: 'new@example.com' })
    render(<AuthProvider><AuthProbe /></AuthProvider>)
    await act(async () => { authStateChange('SIGNED_IN', sessionFor('new')) })
    await act(async () => { initialSession.resolve({ data: { session: null }, error: null }) })
    expect(screen.getByTestId('user')).toHaveTextContent('new')
    expect(screen.getByTestId('authenticated')).toHaveTextContent('true')
  })

  it('ignores results from the discarded StrictMode initialization', async () => {
    const oldSession = deferred<{ data: { session: Session | null }; error: null }>()
    mockGetSession.mockReturnValueOnce(oldSession.promise)
      .mockResolvedValue({ data: { session: sessionFor('new') }, error: null })
    mockFetchUserProfile.mockResolvedValue({ id: 'new', email: 'new@example.com' })
    render(<StrictMode><AuthProvider><AuthProbe /></AuthProvider></StrictMode>)
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('new'))
    await act(async () => { oldSession.resolve({ data: { session: sessionFor('old') }, error: null }) })
    expect(screen.getByTestId('user')).toHaveTextContent('new')
    expect(mockFetchUserProfile).toHaveBeenCalledOnce()
  })

  it('revalidates a restored mobile tab without replacing usable content', async () => {
    mockGetSession.mockResolvedValueOnce({ data: { session: sessionFor('current', 'old-token') }, error: null })
      .mockResolvedValue({ data: { session: sessionFor('current', 'new-token') }, error: null })
    mockFetchUserProfile.mockResolvedValue({ id: 'current', email: 'current@example.com' })
    render(<AuthProvider><AuthProbe /></AuthProvider>)
    await waitFor(() => expect(screen.getByTestId('authenticated')).toHaveTextContent('true'))
    const event = new Event('pageshow')
    Object.defineProperty(event, 'persisted', { value: true })
    await act(async () => { window.dispatchEvent(event) })
    expect(screen.getByTestId('token')).toHaveTextContent('new-token')
    expect(screen.getByTestId('loading')).toHaveTextContent('false')
    expect(mockGetSession).toHaveBeenCalledTimes(2)
  })

  it('keeps a known account available when background revalidation temporarily fails', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    mockGetSession.mockResolvedValueOnce({ data: { session: sessionFor('current') }, error: null })
      .mockRejectedValue(new TypeError('Failed to fetch'))
    mockFetchUserProfile.mockResolvedValue({ id: 'current', email: 'current@example.com' })
    render(<AuthProvider><AuthProbe /></AuthProvider>)
    await act(() => vi.advanceTimersByTimeAsync(0))
    await act(async () => { window.dispatchEvent(new Event('online')) })
    await act(() => vi.advanceTimersByTimeAsync(1500))
    expect(screen.getByTestId('user')).toHaveTextContent('current')
    expect(screen.getByTestId('authenticated')).toHaveTextContent('true')
    expect(screen.getByTestId('error')).toHaveTextContent('could not be restored')
  })

  it('does not turn a rejected account profile into an authenticated fallback', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    mockGetSession.mockResolvedValue({ data: { session: sessionFor('current') }, error: null })
    mockFetchUserProfile.mockRejectedValue({ response: { status: 401 } })
    render(<AuthProvider><AuthProbe /></AuthProvider>)
    await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'))
    expect(screen.getByTestId('authenticated')).toHaveTextContent('false')
    expect(screen.getByTestId('error')).toHaveTextContent('account could not be loaded')
    const retry = deferred<{ data: { session: Session | null }; error: null }>()
    mockGetSession.mockReturnValue(retry.promise)
    mockFetchUserProfile.mockResolvedValue({ id: 'current', email: 'current@example.com' })
    await act(async () => { fireEvent.click(screen.getByText('Retry session')) })
    expect(screen.getByTestId('loading')).toHaveTextContent('true')
    expect(screen.getByTestId('user')).toHaveTextContent('none')
    await act(async () => { retry.resolve({ data: { session: sessionFor('current') }, error: null }) })
    expect(screen.getByTestId('authenticated')).toHaveTextContent('true')
  })

  it('bounds a hanging profile load and preserves a loaded profile on a later temporary failure', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    mockGetSession.mockResolvedValue({ data: { session: sessionFor('current') }, error: null })
    mockFetchUserProfile.mockReturnValueOnce(new Promise(() => {}))
    render(<AuthProvider><AuthProbe /></AuthProvider>)
    await act(() => vi.advanceTimersByTimeAsync(5000))
    expect(screen.getByTestId('authenticated')).toHaveTextContent('true')
    expect(screen.getByTestId('loading')).toHaveTextContent('false')
    mockFetchUserProfile.mockResolvedValueOnce({ id: 'merged-profile', email: 'current@example.com' })
    await act(async () => { authStateChange('TOKEN_REFRESHED', sessionFor('current')) })
    mockFetchUserProfile.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await act(async () => { authStateChange('TOKEN_REFRESHED', sessionFor('current')) })
    expect(screen.getByTestId('user')).toHaveTextContent('merged-profile')
  })
})