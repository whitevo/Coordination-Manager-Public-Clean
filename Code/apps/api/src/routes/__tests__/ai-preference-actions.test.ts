import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import express, { type NextFunction, type Response as ExpressResponse } from 'express'
import request from 'supertest'
import type { AuthenticatedRequest } from '../../middleware/auth.js'
import type { ChatQuota } from '../../services/ai-chat-quota.js'
import { errorHandler } from '../../middleware/error-handler.js'

const db = vi.hoisted(() => ({
  user: { timezone: 'UTC' } as Record<string, unknown> | null,
  calendar: null as Record<string, unknown> | null,
  canEdit: true,
  updates: [] as Array<{ table: string; values: Record<string, unknown> }>,
  rpc: (() => undefined) as (...args: unknown[]) => unknown,
}))
const mocks = vi.hoisted(() => ({ reserve: vi.fn(), release: vi.fn(), count: vi.fn(), fetch: vi.fn(), rpc: vi.fn() }))

vi.mock('../../services/ai-chat-quota.js', () => ({
  reserveChatQuota: mocks.reserve,
  releaseChatQuota: mocks.release,
  getChatUsageCount: mocks.count,
}))
vi.mock('../../supabaseClient.js', () => ({
  supabaseAdmin: {
    from: (table: string) => {
      const read = async () => ({ data: table === 'users' ? db.user : db.calendar, error: null })
      const chain = {
        select: () => chain,
        eq: () => chain,
        single: read,
        maybeSingle: read,
        update: (values: Record<string, unknown>) => {
          db.updates.push({ table, values })
          return { eq: async () => ({ error: null }) }
        },
      }
      return chain
    },
    rpc: (...args: unknown[]) => mocks.rpc(...args),
  },
}))
vi.mock('../../middleware/auth.js', () => ({
  authMiddleware: (req: AuthenticatedRequest, _res: ExpressResponse, next: NextFunction) => {
    req.userId = 'user-1'
    req.userEmail = 'editor@example.com'
    next()
  },
  hasRole: () => false,
  hasCalendarEditPermission: () => ({ isCreator: false, canEdit: db.canEdit }),
  hasCalendarEditPermissionAsync: async () => ({ isCreator: false, canEdit: db.canEdit }),
}))
vi.mock('../../services/local-config.js', () => ({ getDisabledFeatures: () => ({ ai: false }) }))

let app: express.Express

function modelReplies(json: Record<string, unknown>) {
  mocks.fetch.mockImplementation(async () => new Response(JSON.stringify({
    choices: [{ message: { content: JSON.stringify(json) } }],
  }), { status: 200 }))
}

const anyWeekCalendar = {
  id: 'cal-1',
  hash: 'abc1234567',
  title: 'Team sync',
  created_by: 'owner@example.com',
  permissions: { canEdit: ['editor@example.com'] },
  config: { hideDateNumbers: true, archived: true, customStartDate: '2026-05-04', customEndDate: '2026-05-31' },
}

async function propose(message: string, calendarHash?: string) {
  return request(app).post('/api/ai-chat/preference-actions/propose').send({ message, calendarHash })
}

async function apply(token: unknown) {
  return request(app).post('/api/ai-chat/preference-actions/apply').send({ token })
}

describe('AI preference actions', () => {
  beforeAll(async () => {
    vi.stubEnv('AI_API_KEY', 'test-key-not-a-secret')
    vi.stubGlobal('fetch', mocks.fetch)
    const { default: router } = await import('../ai-chat.js')
    app = express()
    app.use(express.json())
    app.use('/api/ai-chat', router)
    app.use(errorHandler)
  })
  afterAll(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })
  beforeEach(() => {
    vi.clearAllMocks()
    db.user = { timezone: 'UTC' }
    db.calendar = null
    db.canEdit = true
    db.updates = []
    mocks.reserve.mockImplementation(async () => ({ limit: 10, remaining: 9, reservationId: 'usage-1' }))
    mocks.release.mockImplementation(async (_userId: string, quota: ChatQuota) => {
      quota.reservationId = undefined
      quota.remaining = 10
    })
    mocks.count.mockResolvedValue(1)
  })

  it('refunds the prompt and hands back to the page assistant when no supported change is requested', async () => {
    modelReplies({ action: 'none' })
    const res = await propose('How do I change my timezone?')
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ handled: false, quotaConsumed: false, remaining: 10 })
    expect(mocks.release).toHaveBeenCalledOnce()
  })

  it('proposes a timezone change, applies it once on approval, and rejects a replay', async () => {
    modelReplies({ action: 'set_timezone', timezone: 'Europe/Tallinn' })
    const proposal = await propose('Set my timezone to Tallinn')
    expect(proposal.status).toBe(200)
    expect(proposal.body.proposal.details).toEqual(expect.arrayContaining(['From: UTC', 'To: Europe/Tallinn']))
    expect(db.updates).toEqual([])
    expect(mocks.release).not.toHaveBeenCalled()

    const applied = await apply(proposal.body.proposal.token)
    expect(applied.status).toBe(200)
    expect(applied.body.applied).toEqual({ type: 'set_timezone', timezone: 'Europe/Tallinn' })
    expect(db.updates).toEqual([{ table: 'users', values: expect.objectContaining({ timezone: 'Europe/Tallinn' }) }])

    const replay = await apply(proposal.body.proposal.token)
    expect(replay.status).toBe(400)
    expect(replay.body.error).toBe('INVALID_PROPOSAL')
    expect(db.updates).toHaveLength(1)
  })

  it('does not apply a timezone proposal after the timezone changed elsewhere', async () => {
    modelReplies({ action: 'set_timezone', timezone: 'Europe/Tallinn' })
    const proposal = await propose('Set my timezone to Tallinn')
    db.user = { timezone: 'America/New_York' }

    const res = await apply(proposal.body.proposal.token)
    expect(res.status).toBe(409)
    expect(res.body.error).toBe('PROPOSAL_STALE')
    expect(db.updates).toEqual([])
  })

  it('rejects an invalid timezone from the model without proposing anything', async () => {
    modelReplies({ action: 'set_timezone', timezone: 'Mars/Olympus' })
    const res = await propose('Set my timezone to Mars')
    expect(res.body.handled).toBe(true)
    expect(res.body.proposal).toBeUndefined()
    expect(res.body.message).toContain('No changes made')
  })

  it('tells users without edit access that only editors can change the calendar type', async () => {
    db.calendar = anyWeekCalendar
    db.canEdit = false
    modelReplies({ action: 'set_calendar_type', calendarType: 'dates' })
    const res = await propose('Switch this calendar to dates', 'abc1234567')
    expect(res.body.proposal).toBeUndefined()
    expect(res.body.message).toContain('only people with edit access')
  })

  it('switches an Any Week calendar to Dates atomically after approval', async () => {
    db.calendar = anyWeekCalendar
    modelReplies({ action: 'set_calendar_type', calendarType: 'dates', startDate: '2026-06-01', endDate: '2026-06-28' })
    const proposal = await propose('Switch this calendar to dates for June', 'abc1234567')
    expect(proposal.body.proposal.title).toBe('Switch "Team sync" to Dates')
    expect(mocks.rpc).not.toHaveBeenCalled()

    mocks.rpc.mockResolvedValueOnce({
      data: { calendar: { id: 'cal-1' }, availability: [{ username: 'Alex', time_slots: ['2026-06-03_09:00'] }] },
      error: null,
    })
    const res = await apply(proposal.body.proposal.token)

    expect(res.status).toBe(200)
    expect(mocks.rpc).toHaveBeenCalledWith('change_calendar_slot_format', {
      p_calendar_id: 'cal-1',
      p_expected_config: anyWeekCalendar.config,
      p_config: { hideDateNumbers: false, customStartDate: '2026-06-01', customEndDate: '2026-06-28' },
      p_changes: { archived_at: null, listing_expires_at: null },
    })
    expect(res.body.applied).toEqual({ type: 'set_calendar_type', calendarHash: 'abc1234567', anyWeek: false })
    expect(res.body.message).toContain('1 participant')
  })

  it('rechecks edit access and calendar settings before applying a calendar type proposal', async () => {
    db.calendar = anyWeekCalendar
    modelReplies({ action: 'set_calendar_type', calendarType: 'dates' })
    const proposal = await propose('Switch to specific dates', 'abc1234567')
    const token = proposal.body.proposal.token

    db.canEdit = false
    const forbidden = await apply(token)
    expect(forbidden.status).toBe(403)

    db.canEdit = true
    db.calendar = { ...anyWeekCalendar, config: { ...anyWeekCalendar.config, customEndDate: '2026-07-31' } }
    const stale = await apply(token)
    expect(stale.status).toBe(409)
    expect(stale.body.error).toBe('PROPOSAL_STALE')
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('rejects forged or tampered proposal tokens', async () => {
    modelReplies({ action: 'set_timezone', timezone: 'Europe/Tallinn' })
    const proposal = await propose('Set my timezone to Tallinn')
    const [payload, signature] = String(proposal.body.proposal.token).split('.')
    const forgedPayload = Buffer.from(JSON.stringify({
      ...JSON.parse(Buffer.from(payload, 'base64url').toString('utf-8')),
      p: { action: { type: 'set_timezone', timezone: 'Asia/Tokyo', previousTimezone: 'UTC' } },
    })).toString('base64url')

    expect((await apply(`${forgedPayload}.${signature}`)).status).toBe(400)
    expect((await apply('not-a-token')).status).toBe(400)
    expect(db.updates).toEqual([])
  })
})
