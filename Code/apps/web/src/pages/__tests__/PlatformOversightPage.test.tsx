import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { ReactNode } from 'react'
import PlatformOversightPage, { InteractionTimeseries } from '../PlatformOversightPage'

const { account, get, post } = vi.hoisted(() => ({
  account: {
    user: null as { roles: string[] } | null,
    session: null as { access_token: string } | null,
    isAuthenticated: false,
    learnerMode: false,
  },
  get: vi.fn(),
  post: vi.fn(),
}))

vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => account }))
vi.mock('../../contexts/LearnerModeContext', () => ({
  useLearnerMode: () => ({ learnerMode: account.learnerMode }),
}))
vi.mock('../../lib/api-client', () => ({
  dedupedGet: get,
  apiClient: { post },
}))
vi.mock('../../components/AdminMfaPrompt', () => ({
  AdminMfaPrompt: ({ onVerified, onCancel }: { onVerified: () => void; onCancel: () => void }) => (
    <div>
      Admin MFA required
      <button onClick={onVerified}>Verify MFA</button>
      <button onClick={onCancel}>Cancel MFA</button>
    </div>
  ),
}))
vi.mock('recharts', () => ({
  ResponsiveContainer: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  LineChart: ({ children, data }: { children: ReactNode; data: unknown }) => (
    <div data-testid="chart" data-values={JSON.stringify(data)}>{children}</div>
  ),
  Line: ({ dataKey, stackId, type, isAnimationActive, className, fill }: {
    dataKey: string; stackId?: string; type: string; isAnimationActive: boolean; className?: string; fill?: string
  }) => (
    <div
      data-testid={`line-${dataKey}`}
      data-stack={stackId ?? ''}
      data-type={type}
      data-animated={String(isAnimationActive)}
      data-fill={fill ?? ''}
      className={className}
    />
  ),
  Tooltip: () => null,
  XAxis: () => null,
  YAxis: () => null,
  CartesianGrid: () => null,
}))

const bucket = { total: 8, last24h: 1, last7d: 3, last30d: 5 }
const health = {
  users: bucket, calendars: bucket, meetings: bucket, availability: bucket,
  announcements: bucket, feedback: bucket, accountDeletions: bucket,
}
const points = [{
  date: '2026-11-07', users: 3, calendars: 3, meetings: 3, availability: 3,
  announcements: 3, feedback: 3, account_deletions: 0,
}]

function renderPage() {
  return render(<MemoryRouter><PlatformOversightPage /></MemoryRouter>)
}

beforeEach(() => {
  vi.clearAllMocks()
  account.user = null
  account.session = null
  account.isAuthenticated = false
  account.learnerMode = false
  get.mockImplementation(async (url: string) => {
    if (url.endsWith('health-signals')) return { data: health }
    if (url.endsWith('interaction-timeseries')) return { data: { series: points } }
    if (url.endsWith('account-log')) return { data: { accounts: [], dailyCounts: {} } }
    if (url.endsWith('captcha')) return { data: { required: false, manualOverride: null, elevatedUntil: null } }
    throw new Error(`Unexpected URL: ${url}`)
  })
})

afterEach(cleanup)

describe('Public Platform Oversight', () => {
  it.each(['anonymous', 'member'])('shows metrics but never loads or renders private sections for %s', async (role) => {
    if (role === 'member') {
      account.user = { roles: ['user'] }
      account.session = { access_token: 'member-token' }
      account.isAuthenticated = true
    }
    renderPage()
    await screen.findByRole('button', { name: 'Announcements' })
    expect(screen.queryByText('Account Creation Log')).not.toBeInTheDocument()
    expect(screen.queryByText('Captcha Mode Control')).not.toBeInTheDocument()
    expect(get.mock.calls.every(([url]) => !url.includes('/api/admin/'))).toBe(true)
    expect(screen.getByText('Public platform activity and health signals')).toBeInTheDocument()
  })

  it('loads both private sections for admins without needing local block power', async () => {
    account.user = { roles: ['admin'] }
    account.session = { access_token: 'admin-token' }
    renderPage()
    expect(await screen.findByText('Account Creation Log')).toBeInTheDocument()
    expect(screen.getByText('Captcha Mode Control')).toBeInTheDocument()
  })

  it('keeps the public dashboard visible when private reads need MFA', async () => {
    account.user = { roles: ['admin'] }
    account.session = { access_token: 'admin-token' }
    const defaultGet = get.getMockImplementation()!
    get.mockImplementation((url: string, config: unknown) => {
      if (url.includes('/api/admin/')) return Promise.reject({ response: { data: { error: 'ADMIN_MFA_REQUIRED' } } })
      return defaultGet(url, config)
    })
    renderPage()
    await screen.findByText('Admin MFA required')
    expect(await screen.findByRole('button', { name: 'Users' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel MFA' }))
    expect(screen.getByRole('button', { name: 'Users' })).toBeInTheDocument()
    expect(screen.queryByText('Captcha Mode Control')).not.toBeInTheDocument()
  })

  it('preserves usable metrics during refresh and displays refresh errors', async () => {
    renderPage()
    await screen.findByRole('button', { name: 'Users' })
    get.mockRejectedValue(new Error('Refresh failed'))
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    expect(screen.getByRole('button', { name: 'Users' })).toBeInTheDocument()
    expect(await screen.findByRole('alert')).toHaveTextContent('Refresh failed')
    expect(screen.getByRole('button', { name: 'Users' })).toBeInTheDocument()
  })

  it('shows successful metric reads even when the chart fails, without silently hiding the error', async () => {
    const defaultGet = get.getMockImplementation()!
    get.mockImplementation((url: string, config: unknown) => {
      if (url.endsWith('interaction-timeseries')) return Promise.reject(new Error('Chart unavailable'))
      return defaultGet(url, config)
    })
    renderPage()
    expect(await screen.findByRole('alert')).toHaveTextContent('Chart: Chart unavailable')
    expect(screen.getByText('Calendars Created')).toBeInTheDocument()
    expect(screen.queryByTestId('chart')).not.toBeInTheDocument()
  })

  it('shows all eight question-mark tips for visitors and explains announcement execution', async () => {
    renderPage()
    await screen.findByRole('button', { name: 'Users' })
    const tips = screen.getAllByRole('button', { name: 'Show tip' })
    expect(tips).toHaveLength(8)
    fireEvent.click(tips[5])
    expect(screen.getByText(/Successfully executed immediate or scheduled announcements/)).toBeInTheDocument()
  })

  it('respects the signed-in User Guide setting', async () => {
    account.isAuthenticated = true
    account.user = { roles: ['user'] }
    const view = renderPage()
    await screen.findByRole('button', { name: 'Users' })
    expect(screen.queryByRole('button', { name: 'Show tip' })).not.toBeInTheDocument()
    account.learnerMode = true
    view.rerender(<MemoryRouter><PlatformOversightPage /></MemoryRouter>)
    expect(screen.getAllByRole('button', { name: 'Show tip' })).toHaveLength(8)
  })

  it('surfaces captcha mutation failure without removing the public metrics', async () => {
    account.user = { roles: ['admin'] }
    account.session = { access_token: 'admin-token' }
    post.mockRejectedValue(new Error('Captcha update failed'))
    renderPage()
    fireEvent.click(await screen.findByText('Captcha Mode Control'))
    fireEvent.click(await screen.findByRole('radio', { name: 'Force ON' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Captcha update failed')
    expect(screen.getByRole('button', { name: 'Users' })).toBeInTheDocument()
  })
})

describe('Interaction line chart', () => {
  it('draws smooth unfilled, unstacked lines with distinct pixel offsets and unmodified data', () => {
    render(<InteractionTimeseries data={points} />)
    expect(screen.getByTestId('chart')).toHaveAttribute('data-values', JSON.stringify(points))
    const offsets = new Set<string>()
    for (const key of ['users', 'calendars', 'meetings', 'availability', 'announcements', 'feedback', 'account_deletions']) {
      const line = screen.getByTestId(`line-${key}`)
      expect(line).toHaveAttribute('data-stack', '')
      expect(line).toHaveAttribute('data-fill', '')
      expect(line).toHaveAttribute('data-type', 'monotone')
      expect(line).toHaveAttribute('data-animated', 'false')
      expect(line.className).toMatch(/translate-y-/)
      offsets.add(line.className)
    }
    expect(offsets.size).toBe(7)
  })

  it('scales the chart frame with the viewport height', () => {
    render(<InteractionTimeseries data={points} />)
    expect(screen.getByTestId('interaction-chart-frame').className).toContain('h-[clamp(18rem,45vh,45rem)]')
  })

  it('toggles series through the legend without changing stored values', async () => {
    render(<InteractionTimeseries data={points} />)
    fireEvent.click(screen.getByRole('button', { name: 'Users' }))
    await waitFor(() => expect(screen.queryByTestId('line-users')).not.toBeInTheDocument())
    expect(screen.getByTestId('line-calendars')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Users' }))
    expect(screen.getByTestId('line-users')).toBeInTheDocument()
    expect(screen.getByTestId('chart')).toHaveAttribute('data-values', JSON.stringify(points))
  })
})
