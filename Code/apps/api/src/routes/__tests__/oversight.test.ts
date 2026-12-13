import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import express, { type NextFunction, type Response } from 'express'
import request from 'supertest'
import type { AuthenticatedRequest } from '../../middleware/auth.js'
import { errorHandler } from '../../middleware/error-handler.js'

type Row = Record<string, string | null>
const { rows, failures, authCalls } = vi.hoisted(() => ({
  rows: {} as Record<string, Row[]>,
  failures: {} as Record<string, { message: string }>,
  authCalls: vi.fn(),
}))

vi.mock('../../supabaseClient.js', () => ({
  supabaseAdmin: {
    from: (table: string) => {
      let selected = ''
      let head = false
      let offset = 0
      let end = Infinity
      const filters: Array<(row: Row) => boolean> = []
      const chain = {
        select: vi.fn((column: string, options?: { head?: boolean }) => {
          selected = column
          head = options?.head ?? false
          return chain
        }),
        returns: vi.fn(() => chain),
        gte: vi.fn((column: string, value: string) => {
          filters.push(row => row[column] !== null && row[column] >= value)
          return chain
        }),
        lte: vi.fn((column: string, value: string) => {
          filters.push(row => row[column] !== null && row[column] <= value)
          return chain
        }),
        neq: vi.fn((column: string, value: string) => {
          filters.push(row => row[column] !== null && row[column] !== value)
          return chain
        }),
        in: vi.fn((column: string, values: string[]) => {
          filters.push(row => values.includes(row[column] ?? ''))
          return chain
        }),
        not: vi.fn((column: string, _operator: string, _value: null) => {
          filters.push(row => row[column] !== null)
          return chain
        }),
        order: vi.fn(() => chain),
        range: vi.fn((start: number, finish: number) => {
          offset = start
          end = finish
          return chain
        }),
        then: (resolve: (result: {
          data: Row[] | null; count: number; error: { message: string } | null
        }) => unknown) => {
          const matching = (rows[table] ?? []).filter(row => filters.every(filter => filter(row)))
          return Promise.resolve(resolve({
            data: head ? null : matching.slice(offset, end + 1).map(row => ({ [selected]: row[selected] })),
            count: matching.length,
            error: failures[table] ?? null,
          }))
        },
      }
      return chain
    },
  },
}))

vi.mock('../../middleware/auth.js', () => ({
  authMiddleware: (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    authCalls()
    if (!req.headers.authorization) {
      res.status(401).json({ error: 'Authentication required' })
      return
    }
    req.userRoles = req.headers.authorization.includes('admin') ? ['admin'] : ['user']
    req.authAal = req.headers.authorization.includes('mfa') ? 'aal2' : 'aal1'
    next()
  },
  hasRole: (req: AuthenticatedRequest, role: string) => req.userRoles?.includes(role) ?? false,
  hasMfaAssurance: (req: AuthenticatedRequest) => req.authAal === 'aal2',
}))

vi.mock('../../services/signup-rate-tracker.js', () => ({
  getCaptchaStatus: vi.fn(() => ({ required: false, manualOverride: null, elevatedUntil: null })),
  setCaptchaOverride: vi.fn(),
  getSignupTimestamps: vi.fn(() => []),
}))

import adminRoutes, { oversightRoutes } from '../admin.js'

const app = express()
app.use(express.json())
app.use('/api/oversight', oversightRoutes)
app.use('/api/admin', adminRoutes)
app.use(errorHandler)

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-07T16:00:00Z'))
  for (const key of Object.keys(rows)) delete rows[key]
  for (const key of Object.keys(failures)) delete failures[key]
})

afterEach(() => { vi.useRealTimers() })

describe('Public oversight', () => {
  it.each(['health-signals', 'interaction-timeseries'])('serves anonymous aggregate %s without auth or private data', async (path) => {
    const res = await request(app).get(`/api/oversight/${path}`)
    expect(res.status).toBe(200)
    expect(authCalls).not.toHaveBeenCalled()
    expect(JSON.stringify(res.body)).not.toMatch(/email|wallet_address|manualOverride/)
  })

  it('counts successful immediate/scheduled executions once, by sent_at rather than creation time', async () => {
    rows.announcement_schedules = [
      { id: 'immediate', status: 'sent', created_at: '2026-10-01T10:00:00Z', sent_at: '2026-11-07T10:00:00Z' },
      { id: 'scheduled', status: 'partially_sent', created_at: '2026-10-01T10:00:00Z', sent_at: '2026-11-06T18:00:00Z' },
      { id: 'older', status: 'sent', sent_at: '2026-10-01T10:00:00Z' },
      { id: 'failed', status: 'failed', sent_at: '2026-11-07T10:00:00Z' },
      { id: 'pending', status: 'pending', sent_at: null },
      { id: 'cancelled', status: 'cancelled', sent_at: null },
      { id: 'missing-time', status: 'sent', sent_at: null },
    ]
    rows.announcements = [{ id: 'legacy', created_at: '2026-11-07T10:00:00Z' }]
    const health = await request(app).get('/api/oversight/health-signals')
    expect(health.body.announcements).toEqual({ total: 3, last24h: 2, last7d: 2, last30d: 2 })
    const chart = await request(app).get('/api/oversight/interaction-timeseries?days=7')
    expect(chart.body.series.find((point: { date: string }) => point.date === '2026-11-07').announcements).toBe(1)
    expect(chart.body.series.find((point: { date: string }) => point.date === '2026-11-06').announcements).toBe(1)
  })

  it('includes the whole first UTC day and pages beyond 1000 records', async () => {
    rows.calendars = Array.from({ length: 1001 }, (_, index) => ({
      id: String(index), created_at: '2026-11-01T01:00:00Z',
    }))
    const res = await request(app).get('/api/oversight/interaction-timeseries?days=7')
    expect(res.status).toBe(200)
    expect(res.body.series).toHaveLength(7)
    expect(res.body.series[0]).toMatchObject({ date: '2026-11-01', calendars: 1001 })
  })

  it('applies localhost exclusion only to accounts and deletion events', async () => {
    rows.users = [
      { id: 'prod', signup_source: 'production', created_at: '2026-11-07T10:00:00Z' },
      { id: 'local', signup_source: 'localhost', created_at: '2026-11-07T10:00:00Z' },
    ]
    rows.account_deletion_events = [
      { id: 'local', signup_source: 'localhost', deleted_at: '2026-11-07T10:00:00Z' },
    ]
    const health = await request(app).get('/api/oversight/health-signals?excludeLocalhost=true')
    expect(health.body.users.total).toBe(1)
    expect(health.body.accountDeletions.total).toBe(0)
    const chart = await request(app).get('/api/oversight/interaction-timeseries?excludeLocalhost=true')
    expect(chart.body.series.at(-1)).toMatchObject({ users: 1, account_deletions: 0 })
  })

  it.each(['health-signals', 'interaction-timeseries'])('surfaces database failure instead of false zeroes for %s', async (path) => {
    failures.announcement_schedules = { message: 'Database unavailable' }
    const res = await request(app).get(`/api/oversight/${path}`)
    expect(res.status).toBe(500)
  })

  it.each(['days=abc', 'days=91', 'days=0', 'days=1.5', 'days=7&days=8', 'excludeLocalhost=invalid'])('rejects invalid query %s', async (query) => {
    expect((await request(app).get(`/api/oversight/interaction-timeseries?${query}`)).status).toBe(400)
  })

  it.each(['account-log', 'captcha'])('keeps private %s inaccessible through the public router', async (path) => {
    expect((await request(app).get(`/api/oversight/${path}`)).status).toBe(404)
  })
})

describe('Private oversight authorization', () => {
  it.each([
    ['get', 'account-log'], ['get', 'captcha'], ['post', 'captcha'],
  ] as const)('requires admin and MFA for %s %s', async (method, path) => {
    const url = `/api/admin/oversight/${path}`
    expect((await request(app)[method](url)).status).toBe(401)
    expect((await request(app)[method](url).set('Authorization', 'Bearer member')).status).toBe(403)
    const noMfa = await request(app)[method](url).set('Authorization', 'Bearer admin')
    expect(noMfa.status).toBe(403)
    expect(noMfa.body.error).toBe('ADMIN_MFA_REQUIRED')
  })

  it('allows an MFA-authenticated admin to read captcha status', async () => {
    expect((await request(app).get('/api/admin/oversight/captcha').set('Authorization', 'Bearer admin-mfa')).status).toBe(200)
  })

  it('preserves the authenticated legacy aggregate URL', async () => {
    expect((await request(app).get('/api/admin/oversight/health-signals').set('Authorization', 'Bearer member')).status).toBe(200)
  })
})
