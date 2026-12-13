import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'

const { authState, supportState, mockDedupedGet } = vi.hoisted(() => ({
  authState: { roles: [] as string[] },
  supportState: { count: 0 },
  mockDedupedGet: vi.fn(),
}))

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'user-1', roles: authState.roles, displayName: 'Robin' },
    isAuthenticated: true,
    isLoading: false,
    isTraveler: false,
    login: vi.fn(),
    loginAsTraveler: vi.fn(),
    registerWithManagedWallet: vi.fn(),
    logout: vi.fn(),
    refreshProfile: vi.fn(),
  }),
}))

vi.mock('../../contexts/ThemeContext', () => ({
  useTheme: () => ({
    mode: 'dark' as const,
    isDark: true,
    activeThemeId: 'preset-forest',
    customThemes: [],
    setMode: vi.fn(),
    applyTheme: vi.fn(),
    toggleDark: vi.fn(),
    showNavThemeToggle: true,
    setShowNavThemeToggle: vi.fn(),
  }),
}))

vi.mock('../../contexts/SetupContext', () => ({
  useSetup: () => ({ status: null, shouldTakeOver: false }),
}))

vi.mock('../../contexts/LearnerModeContext', () => ({
  useLearnerMode: () => ({ learnerMode: false, setLearnerMode: vi.fn() }),
}))

vi.mock('../../lib/use-captcha-mode', () => ({
  useCaptchaMode: () => ({ captchaMode: 'off' }),
}))

vi.mock('../../lib/api-client', () => ({
  RATE_LIMIT_WARN_EVENT: 'rate-limit-warn',
  RATE_LIMIT_WARN_TTL_MS: 120_000,
  getPersistedRateLimitWarn: vi.fn(() => ({ active: false, since: null })),
  apiClient: {
    get: vi.fn(async () => ({ data: {} })),
    put: vi.fn(async () => ({ data: {} })),
    post: vi.fn(async () => ({ data: {} })),
    delete: vi.fn(async () => ({ data: {} })),
  },
  dedupedGet: mockDedupedGet,
}))

import Layout from '../Layout'

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  Object.defineProperty(window, 'scrollTo', { configurable: true, value: vi.fn() })
  authState.roles = []
  supportState.count = 0
  mockDedupedGet.mockImplementation(async (url: string) =>
    url === '/api/feedback/support/open-count'
      ? { data: { count: supportState.count } }
      : { data: {} }
  )
})

afterEach(() => cleanup())

function LocationProbe() {
  const location = useLocation()
  return <output data-testid="location">{`${location.pathname}${location.search}`}</output>
}

const renderLayout = () => render(
  <MemoryRouter>
    <Layout />
    <LocationProbe />
  </MemoryRouter>
)

const getAssistanceButton = () => screen.getByRole('button', { name: 'Assistance' })

describe('Layout open support request badge', { timeout: 15000 }, () => {
  it('shows a red dot on the Assistance trigger for admins with open support requests', async () => {
    authState.roles = ['admin']
    supportState.count = 2
    renderLayout()

    await waitFor(() => expect(getAssistanceButton().querySelector('.bg-danger')).not.toBeNull())
  })

  it('sends admins straight to the support request list when the badged Support item is clicked', async () => {
    authState.roles = ['admin']
    supportState.count = 1
    renderLayout()

    const assistanceButton = getAssistanceButton()
    await waitFor(() => expect(assistanceButton.querySelector('.bg-danger')).not.toBeNull())

    fireEvent.focus(assistanceButton)
    const supportItem = await screen.findByRole('menuitem', { name: /Support/ })
    expect(supportItem.querySelector('.bg-danger')).not.toBeNull()

    fireEvent.click(supportItem)
    expect(screen.getByTestId('location')).toHaveTextContent('/feedback?tab=support')
  })

  it('never polls or shows the badge for non-admins', async () => {
    supportState.count = 5
    renderLayout()

    // Other background polls (e.g. mailbox) still fire; the support poll must not.
    await waitFor(() => expect(mockDedupedGet).toHaveBeenCalled())
    expect(mockDedupedGet).not.toHaveBeenCalledWith('/api/feedback/support/open-count')
    expect(getAssistanceButton().querySelector('.bg-danger')).toBeNull()
  })

  it('keeps normal Support panel behaviour for admins when no requests are open', async () => {
    authState.roles = ['admin']
    supportState.count = 0
    renderLayout()

    await waitFor(() => expect(mockDedupedGet).toHaveBeenCalledWith('/api/feedback/support/open-count'))
    const assistanceButton = getAssistanceButton()
    expect(assistanceButton.querySelector('.bg-danger')).toBeNull()

    fireEvent.focus(assistanceButton)
    const supportItem = await screen.findByRole('menuitem', { name: /Support/ })
    fireEvent.click(supportItem)

    expect(screen.getByTestId('location')).not.toHaveTextContent('/feedback?tab=support')
  })
})
