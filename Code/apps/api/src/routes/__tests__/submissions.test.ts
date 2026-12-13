import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import express from 'express'
import request from 'supertest'
import { errorHandler, UnauthorizedError } from '../../middleware/error-handler.js'

interface MockResult {
  data: unknown
  error: { message: string } | null
  count?: number | null
}

const resultQueues = new Map<string, MockResult[]>()
const operations: Array<{ table: string; operation: string; args: unknown[] }> = []

function queueResult(table: string, result: MockResult) {
  const queue = resultQueues.get(table) || []
  queue.push(result)
  resultQueues.set(table, queue)
}

function takeResult(table: string): MockResult {
  return resultQueues.get(table)?.shift() || { data: null, error: null }
}

function createChain(table: string) {
  const record = (operation: string) => (...args: unknown[]) => {
    operations.push({ table, operation, args })
    return chain
  }
  const chain = {
    select: vi.fn(record('select')),
    insert: vi.fn(record('insert')),
    update: vi.fn(record('update')),
    delete: vi.fn(record('delete')),
    eq: vi.fn(record('eq')),
    gte: vi.fn(record('gte')),
    lte: vi.fn(record('lte')),
    or: vi.fn(record('or')),
    order: vi.fn(record('order')),
    range: vi.fn(record('range')),
    limit: vi.fn(record('limit')),
    single: vi.fn(async () => takeResult(table)),
    maybeSingle: vi.fn(async () => takeResult(table)),
    then: (resolve: (result: MockResult) => void) => resolve(takeResult(table)),
  }
  return chain
}

vi.mock('../../supabaseClient.js', () => ({
  supabaseAdmin: {
    from: (table: string) => createChain(table),
  },
}))

const mockVerifyCaptcha = vi.fn(async (_token: string | undefined, _ip?: string) => undefined)
vi.mock('../../services/captcha.js', () => ({
  verifyCaptcha: (token: string | undefined, ip?: string) => mockVerifyCaptcha(token, ip),
}))

let mockUser: { userId: string; userEmail: string; roles: string[] } | null = null

vi.mock('../../middleware/auth.js', () => {
  type Req = express.Request & { userId?: string; userEmail?: string; userRoles?: string[] }
  const attach = (req: Req) => {
    if (mockUser && req.headers.authorization === 'Bearer user-jwt') {
      req.userId = mockUser.userId
      req.userEmail = mockUser.userEmail
      req.userRoles = mockUser.roles
      return true
    }
    return false
  }
  return {
    optionalAuthMiddleware: (req: Req, _res: express.Response, next: express.NextFunction) => {
      attach(req)
      next()
    },
    authMiddleware: async (req: Req, _res: express.Response, next: express.NextFunction) => {
      if (!attach(req)) {
        next(new UnauthorizedError('Missing authentication token'))
        return
      }
      next()
    },
    hasRole: (req: Req, role: string) => req.userRoles?.includes(role) ?? false,
  }
})

const ADMIN = { userId: '11111111-1111-4111-8111-111111111111', userEmail: 'admin@example.com', roles: ['user', 'admin'] }
const PLAIN_USER = { userId: '22222222-2222-4222-8222-222222222222', userEmail: 'user@example.com', roles: ['user'] }
const SUBMISSION_ID = '33333333-3333-4333-8333-333333333333'

const validBody = {
  source: 'swarm-archive',
  kind: 'timeline-change-set',
  schemaVersion: 1,
  target: '2026-10',
  payload: {
    changes: [
      { op: 'edit-initiative', id: 'swarm-sessions', fields: { title: 'Swarm Sessions' }, reason: 'Official name' },
      { op: 'add-relation', from: 'swarm-sessions', to: 'deep-funding', type: 'funded-by' },
    ],
  },
  note: 'Two fixes',
}

async function createApp() {
  const { default: submissionsRouter } = await import('../submissions.js')
  const app = express()
  app.use(express.json())
  app.use('/api/submissions', submissionsRouter)
  app.use(errorHandler)
  return app
}

function insertedValue(): Record<string, unknown> {
  const insert = operations.find((op) => op.table === 'data_submissions' && op.operation === 'insert')
  return insert?.args[0] as Record<string, unknown>
}

describe('submissions routes', () => {
  beforeEach(() => {
    resultQueues.clear()
    operations.length = 0
    mockUser = null
    vi.clearAllMocks()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  describe('POST /api/submissions', () => {
    it('stores an anonymous change set and returns 201 with id and status', async () => {
      queueResult('data_submissions', { data: { id: SUBMISSION_ID, status: 'new' }, error: null })
      const app = await createApp()

      const res = await request(app).post('/api/submissions').send({ ...validBody, captchaToken: 'tok' })

      expect(res.status).toBe(201)
      expect(res.body).toEqual({ id: SUBMISSION_ID, status: 'new' })
      expect(mockVerifyCaptcha).toHaveBeenCalledWith('tok', expect.anything())
      const inserted = insertedValue()
      expect(inserted).toMatchObject({
        source: 'swarm-archive',
        kind: 'timeline-change-set',
        schema_version: 1,
        target: '2026-10',
        note: 'Two fixes',
        contact: null,
        submitter_user_id: null,
        submitter_name: null,
        status: 'new',
      })
      expect(inserted).not.toHaveProperty('ip')
      expect(inserted).not.toHaveProperty('captchaToken')
    })

    it('stores the normalised payload, not the raw one', async () => {
      queueResult('data_submissions', { data: { id: SUBMISSION_ID, status: 'new' }, error: null })
      const app = await createApp()

      const res = await request(app).post('/api/submissions').send({
        ...validBody,
        payload: { changes: [{ op: 'edit-initiative', id: 'x', fields: { title: '  Padded\u0001  ' }, reason: '   ' }] },
      })

      expect(res.status).toBe(201)
      expect(insertedValue().payload).toEqual({
        changes: [{ op: 'edit-initiative', id: 'x', fields: { title: 'Padded' } }],
      })
    })

    it('sets submitter from the verified session and ignores body identity', async () => {
      mockUser = PLAIN_USER
      queueResult('users', { data: { display_name: 'Ada' }, error: null })
      queueResult('data_submissions', { data: { id: SUBMISSION_ID, status: 'new' }, error: null })
      const app = await createApp()

      const res = await request(app)
        .post('/api/submissions')
        .set('Authorization', 'Bearer user-jwt')
        .send(validBody)

      expect(res.status).toBe(201)
      expect(insertedValue()).toMatchObject({ submitter_user_id: PLAIN_USER.userId, submitter_name: 'Ada' })
    })

    it('rejects client-supplied submitter fields', async () => {
      const app = await createApp()
      const res = await request(app).post('/api/submissions').send({ ...validBody, submitterName: 'Mallory' })
      expect(res.status).toBe(400)
      expect(res.body.error).toBe('VALIDATION_ERROR')
      expect(insertedValue()).toBeUndefined()
    })

    it('rejects unregistered source/kind/version combinations', async () => {
      const app = await createApp()
      const res = await request(app).post('/api/submissions').send({ ...validBody, schemaVersion: 2 })
      expect(res.status).toBe(400)
      expect(res.body).toMatchObject({ error: 'VALIDATION_ERROR', statusCode: 400 })
      expect(res.body.message).toContain('Unsupported submission type')
      expect(mockVerifyCaptcha).not.toHaveBeenCalled()
    })

    it('rejects payloads that fail the schema with a path in the message', async () => {
      const app = await createApp()
      const res = await request(app).post('/api/submissions').send({
        ...validBody,
        payload: { changes: [{ op: 'add-relation', from: 'a', to: 'b', type: 'likes' }] },
      })
      expect(res.status).toBe(400)
      expect(res.body.message).toContain('payload.changes[0].type')
      expect(insertedValue()).toBeUndefined()
    })

    it('rejects a missing target for the timeline schema', async () => {
      const app = await createApp()
      const { target: _omit, ...withoutTarget } = validBody
      const res = await request(app).post('/api/submissions').send(withoutTarget)
      expect(res.status).toBe(400)
      expect(res.body.message).toContain('target')
    })

    it('rejects an over-long note', async () => {
      const app = await createApp()
      const res = await request(app).post('/api/submissions').send({ ...validBody, note: 'n'.repeat(2001) })
      expect(res.status).toBe(400)
      expect(res.body.message).toContain('note')
    })

    it('returns the captcha error when verification fails', async () => {
      const { ApplicationError } = await import('../../middleware/error-handler.js')
      mockVerifyCaptcha.mockRejectedValueOnce(new ApplicationError('Captcha verification is required', 400, 'CAPTCHA_ERROR'))
      const app = await createApp()
      const res = await request(app).post('/api/submissions').send(validBody)
      expect(res.status).toBe(400)
      expect(res.body.error).toBe('CAPTCHA_ERROR')
      expect(insertedValue()).toBeUndefined()
    })

    it('returns 500 with a safe code when storage fails', async () => {
      queueResult('data_submissions', { data: null, error: { message: 'relation does not exist' } })
      const app = await createApp()
      const res = await request(app).post('/api/submissions').send(validBody)
      expect(res.status).toBe(500)
      expect(res.body.error).toBe('SUBMISSION_STORAGE_ERROR')
      expect(JSON.stringify(res.body)).not.toContain('relation does not exist')
    })
  })

  describe('GET /api/submissions', () => {
    const row = {
      id: SUBMISSION_ID,
      source: 'swarm-archive',
      kind: 'timeline-change-set',
      schema_version: 1,
      target: '2026-10',
      payload: { changes: [] },
      note: null,
      contact: null,
      submitter_user_id: null,
      submitter_name: null,
      status: 'new',
      reviewer_note: null,
      reviewed_by: null,
      reviewed_at: null,
      created_at: '2026-11-01T10:00:00.000Z',
    }

    it('returns 401 without credentials', async () => {
      const app = await createApp()
      const res = await request(app).get('/api/submissions')
      expect(res.status).toBe(401)
    })

    it('returns 403 for a non-admin user', async () => {
      mockUser = PLAIN_USER
      const app = await createApp()
      const res = await request(app).get('/api/submissions').set('Authorization', 'Bearer user-jwt')
      expect(res.status).toBe(403)
      expect(res.body.error).toBe('FORBIDDEN')
    })

    it('lists submissions for admins with filters and camelCase items', async () => {
      mockUser = ADMIN
      queueResult('data_submissions', { data: [row], error: null, count: 1 })
      const app = await createApp()

      const res = await request(app)
        .get('/api/submissions')
        .query({ source: 'swarm-archive', status: 'new', q: 'fix,(x)', from: '2026-11-01', to: '2026-11-30', limit: '999', page: '1' })
        .set('Authorization', 'Bearer user-jwt')

      expect(res.status).toBe(200)
      expect(res.body).toMatchObject({ total: 1, page: 1, limit: 200 })
      expect(res.body.items[0]).toMatchObject({ id: SUBMISSION_ID, schemaVersion: 1, createdAt: row.created_at })
      const orCall = operations.find((op) => op.operation === 'or')
      expect(orCall?.args[0]).toBe('note.ilike.%fix x%,target.ilike.%fix x%,submitter_name.ilike.%fix x%')
      expect(operations).toContainEqual(expect.objectContaining({ operation: 'gte', args: ['created_at', '2026-11-01T00:00:00.000Z'] }))
      expect(operations).toContainEqual(expect.objectContaining({ operation: 'lte', args: ['created_at', '2026-11-30T23:59:59.999Z'] }))
      expect(operations).toContainEqual(expect.objectContaining({ operation: 'range', args: [0, 199] }))
    })

    it('rejects invalid filters', async () => {
      mockUser = ADMIN
      const app = await createApp()
      const badStatus = await request(app).get('/api/submissions?status=pending').set('Authorization', 'Bearer user-jwt')
      expect(badStatus.status).toBe(400)
      const badDate = await request(app).get('/api/submissions?from=yesterday').set('Authorization', 'Bearer user-jwt')
      expect(badDate.status).toBe(400)
    })

    it('accepts the machine API key when configured', async () => {
      vi.stubEnv('SUBMISSIONS_API_KEY', 'machine-key-123')
      queueResult('data_submissions', { data: [row], error: null, count: 1 })
      const app = await createApp()
      const res = await request(app).get('/api/submissions').set('Authorization', 'Bearer machine-key-123')
      expect(res.status).toBe(200)
      expect(res.body.total).toBe(1)
    })

    it('rejects a wrong machine key and disables key access when unset', async () => {
      vi.stubEnv('SUBMISSIONS_API_KEY', 'machine-key-123')
      const app = await createApp()
      const wrong = await request(app).get('/api/submissions').set('Authorization', 'Bearer machine-key-124')
      expect(wrong.status).toBe(401)

      vi.stubEnv('SUBMISSIONS_API_KEY', '')
      const unset = await request(app).get('/api/submissions').set('Authorization', 'Bearer ')
      expect(unset.status).toBe(401)
    })

    it('does not let the machine key update submissions', async () => {
      vi.stubEnv('SUBMISSIONS_API_KEY', 'machine-key-123')
      const app = await createApp()
      const res = await request(app)
        .patch(`/api/submissions/${SUBMISSION_ID}`)
        .set('Authorization', 'Bearer machine-key-123')
        .send({ status: 'accepted' })
      expect(res.status).toBe(401)
    })
  })

  describe('GET /api/submissions/facets', () => {
    it('aggregates sources, kinds, and statuses', async () => {
      mockUser = ADMIN
      queueResult('data_submissions', {
        data: [
          { source: 'swarm-archive', kind: 'timeline-change-set', status: 'new' },
          { source: 'swarm-archive', kind: 'timeline-change-set', status: 'accepted' },
          { source: 'other-site', kind: 'survey', status: 'new' },
        ],
        error: null,
      })
      const app = await createApp()
      const res = await request(app).get('/api/submissions/facets').set('Authorization', 'Bearer user-jwt')
      expect(res.status).toBe(200)
      expect(res.body.sources).toEqual([
        { value: 'swarm-archive', count: 2 },
        { value: 'other-site', count: 1 },
      ])
      expect(res.body.statuses).toContainEqual({ value: 'new', count: 2 })
      expect(res.body.truncated).toBe(false)
    })
  })

  describe('PATCH /api/submissions/:id', () => {
    it('updates status and reviewer note and stamps the reviewer', async () => {
      mockUser = ADMIN
      queueResult('data_submissions', {
        data: {
          id: SUBMISSION_ID, source: 's', kind: 'k', schema_version: 1, target: null, payload: {}, note: null,
          contact: null, submitter_user_id: null, submitter_name: null, status: 'accepted',
          reviewer_note: 'Merged', reviewed_by: ADMIN.userId, reviewed_at: '2026-11-14T00:00:00.000Z',
          created_at: '2026-11-01T00:00:00.000Z',
        },
        error: null,
      })
      const app = await createApp()
      const res = await request(app)
        .patch(`/api/submissions/${SUBMISSION_ID}`)
        .set('Authorization', 'Bearer user-jwt')
        .send({ status: 'accepted', reviewerNote: 'Merged' })

      expect(res.status).toBe(200)
      expect(res.body.item).toMatchObject({ status: 'accepted', reviewerNote: 'Merged' })
      const update = operations.find((op) => op.operation === 'update')
      expect(update?.args[0]).toMatchObject({ status: 'accepted', reviewer_note: 'Merged', reviewed_by: ADMIN.userId })
    })

    it('validates id, status, and body', async () => {
      mockUser = ADMIN
      const app = await createApp()
      const badId = await request(app).patch('/api/submissions/not-a-uuid').set('Authorization', 'Bearer user-jwt').send({ status: 'new' })
      expect(badId.status).toBe(400)
      const badStatus = await request(app).patch(`/api/submissions/${SUBMISSION_ID}`).set('Authorization', 'Bearer user-jwt').send({ status: 'done' })
      expect(badStatus.status).toBe(400)
      const empty = await request(app).patch(`/api/submissions/${SUBMISSION_ID}`).set('Authorization', 'Bearer user-jwt').send({})
      expect(empty.status).toBe(400)
    })

    it('returns 404 when the submission does not exist', async () => {
      mockUser = ADMIN
      queueResult('data_submissions', { data: null, error: null })
      const app = await createApp()
      const res = await request(app).patch(`/api/submissions/${SUBMISSION_ID}`).set('Authorization', 'Bearer user-jwt').send({ status: 'reviewed' })
      expect(res.status).toBe(404)
      expect(res.body.error).toBe('NOT_FOUND')
    })

    it('returns 403 for non-admins', async () => {
      mockUser = PLAIN_USER
      const app = await createApp()
      const res = await request(app).patch(`/api/submissions/${SUBMISSION_ID}`).set('Authorization', 'Bearer user-jwt').send({ status: 'reviewed' })
      expect(res.status).toBe(403)
    })
  })

  describe('DELETE /api/submissions/:id', () => {
    it('deletes for admins', async () => {
      mockUser = ADMIN
      queueResult('data_submissions', { data: { id: SUBMISSION_ID }, error: null })
      const app = await createApp()
      const res = await request(app).delete(`/api/submissions/${SUBMISSION_ID}`).set('Authorization', 'Bearer user-jwt')
      expect(res.status).toBe(200)
      expect(res.body).toEqual({ success: true })
    })
  })
})
