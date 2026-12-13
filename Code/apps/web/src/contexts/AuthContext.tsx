import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react'
import { isAuthPersistenceRemembered, setAuthPersistence, supabase } from '../lib/supabase'
import {
  signInWithGoogle,
  signInAsTraveler,
  registerWithManagedWallet,
  signOut,
  fetchUserProfile,
  updateUserProfile,
  mapSupabaseUser,
  type AuthUser,
} from '../lib/auth-service'
import { signInWithCardanoWallet } from '../lib/cardano-wallet'
import { STORAGE_KEY as TZ_STORAGE_KEY } from '../lib/use-timezones'
import { recordActivity, hasExceededInactivityLimit, clearActivity } from '../lib/session-activity'
import type { CardanoWalletId } from '../lib/cardano-types'
import type { Session } from '@supabase/supabase-js'
import { isTransientRecoveryError, withRecoveryTimeout } from '@/lib/recovery'

interface AuthContextType {
  user: AuthUser | null
  session: Session | null
  isLoading: boolean
  isAuthenticated: boolean
  isTraveler: boolean
  isCardano: boolean
  initializationError: string | null
  retrySession: () => void
  login: (rememberMe?: boolean) => Promise<void>
  loginAsTraveler: (captchaToken?: string, rememberMe?: boolean) => Promise<void>
  loginWithCardano: (walletId: CardanoWalletId, captchaToken?: string, rememberMe?: boolean) => Promise<void>
  registerWithManagedWallet: (wallet: { address: string; encryptedBlob: string; publicKeyHex: string }) => Promise<void>
  logout: () => Promise<void>
  updateProfile: (updates: { displayName?: string; timezone?: string; defaultReminderMinutes?: number }) => Promise<void>
  refreshProfile: () => Promise<void>
}

const AuthContext = createContext<AuthContextType | undefined>(undefined)

async function getInitialSessionWithTimeout(deadline: number): Promise<Session | null> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const result = await withRecoveryTimeout(supabase.auth.getSession(), Math.min(1500, Math.max(1, deadline - Date.now())))
      if (result.error) throw result.error
      return result.data.session
    } catch (error) {
      if (!isTransientRecoveryError(error) || attempt >= 2 || Date.now() >= deadline) throw error
      await new Promise<void>((resolve) => setTimeout(resolve, Math.min((attempt + 1) * 500, deadline - Date.now())))
    }
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null)
  const [session, setSession] = useState<Session | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [initializationError, setInitializationError] = useState<string | null>(null)
  const [restoreAttempt, setRestoreAttempt] = useState(0)
  const sessionRef = useRef<Session | null>(null)
  const userRef = useRef<AuthUser | null>(null)
  const profileRequestRef = useRef(0)
  const authRevisionRef = useRef(0)
  const mountedRef = useRef(false)

  // Suppress onAuthStateChange user-clearing during wallet login flow
  const walletLoginInProgressRef = useRef(false)
  const logoutInProgressRef = useRef(false)
  const lastProfileFallbackWarnAtRef = useRef(0)
  const setCurrentUser = useCallback((currentUser: AuthUser | null) => {
    userRef.current = currentUser
    setUser(currentUser)
  }, [])

  /**
   * Load user profile from our backend using the Supabase access token
   */
  const loadUserProfile = useCallback(async (currentSession: Session, timeoutMs = 5000) => {
    const request = ++profileRequestRef.current
    const isCurrent = () => mountedRef.current && request === profileRequestRef.current &&
      sessionRef.current?.access_token === currentSession.access_token
    try {
      const profile = await withRecoveryTimeout(fetchUserProfile(currentSession.access_token), timeoutMs)
      if (!isCurrent()) return
      setCurrentUser(profile)
      // Sync account timezone from DB into localStorage so useTimezones() picks it up
      if (profile.timezone) {
        try {
          const raw = localStorage.getItem(TZ_STORAGE_KEY)
          const current = raw ? JSON.parse(raw) as { primary?: string; additional?: string[] } : null
          const additional = current?.additional ?? []
          localStorage.setItem(TZ_STORAGE_KEY, JSON.stringify({ primary: profile.timezone, additional }))
        } catch {
          // ignore localStorage errors
        }
      }
    } catch (error) {
      if (!isCurrent()) return
      if (!isTransientRecoveryError(error)) throw error
      const now = Date.now()
      const WARN_COOLDOWN_MS = 60_000
      if (now - lastProfileFallbackWarnAtRef.current >= WARN_COOLDOWN_MS) {
        console.warn('Backend profile fetch failed, keeping available user data:', error instanceof Error ? error.name : 'Profile request failed')
        lastProfileFallbackWarnAtRef.current = now
      }
      // A stale request must never restore a user after logout or account switch.
      setCurrentUser(userRef.current ?? mapSupabaseUser(currentSession.user))
    }
  }, [setCurrentUser])

  /**
   * Initialize: check for existing session and listen for auth changes
   */
  useEffect(() => {
    mountedRef.current = true
    let active = true
    let restoring = false
    const profileRequests = profileRequestRef
    const authRevisions = authRevisionRef

    const applySession = async (currentSession: Session | null, deadline: number) => {
      const currentRevision = ++authRevisionRef.current
      ++profileRequestRef.current
      const previousSession = sessionRef.current
      sessionRef.current = currentSession
      setSession(currentSession)
      setInitializationError(null)
      if (!currentSession || previousSession?.user.id !== currentSession.user.id) {
        setCurrentUser(null)
        if (currentSession) setIsLoading(true)
      }
      try {
        if (currentSession) {
          if (isAuthPersistenceRemembered()) recordActivity()
          await loadUserProfile(currentSession, Math.max(1, deadline - Date.now()))
        }
      } catch (error) {
        if (active && currentRevision === authRevisionRef.current) {
          console.warn('User profile initialization failed:', error instanceof Error ? error.name : 'Profile request rejected')
          setInitializationError('Your account could not be loaded. Try again, or reload this page.')
        }
      } finally {
        if (active && currentRevision === authRevisionRef.current) setIsLoading(false)
      }
    }

    const restoreSession = async () => {
      if (restoring || walletLoginInProgressRef.current || logoutInProgressRef.current) return
      restoring = true
      const currentRevision = ++authRevisionRef.current
      const deadline = Date.now() + 5000
      if (!userRef.current) setIsLoading(true)
      setInitializationError(null)
      try {
        let currentSession = await getInitialSessionWithTimeout(deadline)
        if (!active || currentRevision !== authRevisionRef.current) return
        if (currentSession && isAuthPersistenceRemembered() && hasExceededInactivityLimit()) {
          clearActivity()
          const { error } = await withRecoveryTimeout(supabase.auth.signOut({ scope: 'local' }), Math.max(1, deadline - Date.now()))
          if (error) throw error
          currentSession = null
        }
        if (!active || currentRevision !== authRevisionRef.current) return
        await applySession(currentSession, deadline)
      } catch (error) {
        if (!active || currentRevision !== authRevisionRef.current) return
        console.warn('Supabase session initialization failed:', error)
        setInitializationError('Your session could not be restored. Check your connection and try again.')
        setIsLoading(false)
      } finally {
        restoring = false
      }
    }

    void restoreSession()

    // Listen for auth state changes (login, logout, token refresh)
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (event, currentSession) => {
        // During a wallet login flow, signOut({scope:'local'}) fires SIGNED_OUT
        // followed immediately by setSession() firing SIGNED_IN. Skip these
        // intermediate events — handleLoginWithCardano will set state directly.
        if (walletLoginInProgressRef.current || logoutInProgressRef.current) return

        if (!active || (event === 'INITIAL_SESSION' && restoring)) return
        // Return immediately: awaiting profile/refresh work here can hold Supabase's auth lock.
        void applySession(currentSession, Date.now() + 5000)
      }
    )

    const resume = () => { void restoreSession() }
    const onPageShow = (event: PageTransitionEvent) => { if (event.persisted) resume() }
    const onVisibilityChange = () => { if (document.visibilityState === 'visible') resume() }
    window.addEventListener('pageshow', onPageShow)
    window.addEventListener('online', resume)
    document.addEventListener('visibilitychange', onVisibilityChange)

    return () => {
      active = false
      mountedRef.current = false
      ++profileRequests.current
      ++authRevisions.current
      window.removeEventListener('pageshow', onPageShow)
      window.removeEventListener('online', resume)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      subscription.unsubscribe()
    }
  }, [loadUserProfile, restoreAttempt, setCurrentUser])

  const retrySession = useCallback(() => setRestoreAttempt((attempt) => attempt + 1), [])

  const handleLogin = useCallback(async (rememberMe?: boolean) => {
    try {
      if (typeof rememberMe === 'boolean') setAuthPersistence(rememberMe)
      await signInWithGoogle()
    } catch (err) {
      // AbortError is expected: signInWithOAuth redirects the page, which
      // aborts any in-flight fetch/promise. Ignore it silently.
      if (err instanceof Error && err.name === 'AbortError') return
      throw err
    }
  }, [])

  const handleLoginAsTraveler = useCallback(async (captchaToken?: string, rememberMe?: boolean) => {
    ++authRevisionRef.current
    if (typeof rememberMe === 'boolean') setAuthPersistence(rememberMe)
    const { session: travelerSession, user: travelerUser } = await signInAsTraveler(captchaToken)
    ++profileRequestRef.current
    ++authRevisionRef.current
    sessionRef.current = travelerSession
    setSession(travelerSession)
    setCurrentUser(travelerUser)
    setIsLoading(false)
    setInitializationError(null)
  }, [setCurrentUser])

  const handleRegisterWithManagedWallet = useCallback(async (
    wallet: { address: string; encryptedBlob: string; publicKeyHex: string }
  ) => {
    ++authRevisionRef.current
    const { session: newSession, user: newUser } = await registerWithManagedWallet(wallet)
    ++profileRequestRef.current
    ++authRevisionRef.current
    sessionRef.current = newSession
    setSession(newSession)
    setCurrentUser(newUser)
    setIsLoading(false)
    setInitializationError(null)
  }, [setCurrentUser])

  const handleLoginWithCardano = useCallback(async (walletId: CardanoWalletId, captchaToken?: string, rememberMe?: boolean) => {
    // Suppress onAuthStateChange events during the login flow to prevent
    // the intermediate signOut({scope:'local'}) from clearing user/session
    // state and causing a flash of unauthenticated UI or a crash.
    walletLoginInProgressRef.current = true
    ++profileRequestRef.current
    ++authRevisionRef.current
    try {
      if (typeof rememberMe === 'boolean') setAuthPersistence(rememberMe)
      const { session: cardanoSession, user: cardanoUser } = await signInWithCardanoWallet(walletId, captchaToken)
      sessionRef.current = cardanoSession
      ++authRevisionRef.current
      setSession(cardanoSession)
      setCurrentUser(cardanoUser)
      setIsLoading(false)
      setInitializationError(null)
    } finally {
      walletLoginInProgressRef.current = false
    }
  }, [setCurrentUser])

  const handleLogout = useCallback(async () => {
    logoutInProgressRef.current = true
    ++profileRequestRef.current
    ++authRevisionRef.current
    sessionRef.current = null
    setCurrentUser(null)
    setSession(null)
    setInitializationError(null)
    setIsLoading(false)
    try {
      await signOut()
    } catch (err) {
      console.error('Logout failed, forcing local cleanup:', err)
    } finally {
      logoutInProgressRef.current = false
    }
    clearActivity()
    // Always clear local state, even if the server-side signOut failed
    setCurrentUser(null)
    setSession(null)
  }, [setCurrentUser])

  const handleUpdateProfile = useCallback(async (
    updates: { displayName?: string; timezone?: string; defaultReminderMinutes?: number }
  ) => {
    if (!session?.access_token) {
      throw new Error('Not authenticated')
    }
    const revision = authRevisionRef.current
    ++profileRequestRef.current
    const updatedUser = await updateUserProfile(session.access_token, updates)
    if (mountedRef.current && revision === authRevisionRef.current && sessionRef.current?.access_token === session.access_token) {
      ++profileRequestRef.current
      setCurrentUser(updatedUser)
    }
  }, [session, setCurrentUser])

  const handleRefreshProfile = useCallback(async () => {
    if (session) {
      await loadUserProfile(session)
    }
  }, [session, loadUserProfile])

  return (
    <AuthContext.Provider
      value={{
        user,
        session,
        isLoading,
        isAuthenticated: !!user && !!session,
        isTraveler: user?.accountType === 'traveler',
        isCardano: user?.accountType === 'cardano' || user?.accountType === 'managed_cardano',
        initializationError,
        retrySession,
        login: handleLogin,
        loginAsTraveler: handleLoginAsTraveler,
        loginWithCardano: handleLoginWithCardano,
        registerWithManagedWallet: handleRegisterWithManagedWallet,
        logout: handleLogout,
        updateProfile: handleUpdateProfile,
        refreshProfile: handleRefreshProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  )
}

// eslint-disable-next-line react-refresh/only-export-components -- hook intentionally co-located with its provider
export function useAuth(): AuthContextType {
  const context = useContext(AuthContext)
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider')
  }
  return context
}
