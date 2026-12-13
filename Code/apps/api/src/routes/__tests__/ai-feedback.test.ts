import { beforeEach, describe, expect, it, vi } from 'vitest'
import express from 'express'
import request from 'supertest'

const mockRpc = vi.fn()
const mockRpcSingle = vi.fn()
const mockSelect = vi.fn()
const mockUpdate = vi.fn()
const mockInsert = vi.fn()
const mockEq = vi.fn()
const mockSingle = vi.fn()
const mockOrder = vi.fn()
const mockRange = vi.fn()
const mockIn = vi.fn()
const mockIs = vi.fn()
const mockNeq = vi.fn()
const mockIlike = vi.fn()
const countResults: Array<{ count: number | null; error: { message: string } | null }> = []
let isAdmin = true
let authenticatedUserId = '550e8400-e29b-41d4-a716-446655440000'

vi.mock('../../supabaseClient.js', () => ({
  supabaseAdmin: {
    rpc: (...args: unknown[]) => mockRpc(...args),
    from: () => ({
      select: mockSelect, update: mockUpdate, insert: mockInsert, eq: mockEq, single: mockSingle,
      order: mockOrder, range: mockRange, in: mockIn, is: mockIs, neq: mockNeq, ilike: mockIlike,
      then: (resolve: (value: { count: number | null; error: { message: string } | null }) => void) =>
        Promise.resolve(countResults.shift() ?? { count: 0, error: null }).then(resolve),
    }),
  },
}))
vi.mock('../../middleware/auth.js', () => ({
  authMiddleware: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    Object.assign(req, { userId: authenticatedUserId })
    next()
  },
  hasRole: (_req: express.Request, role: string) => role === 'admin' && isAdmin,
}))

const id = '550e8400-e29b-41d4-a716-446655440001'
const target = '550e8400-e29b-41d4-a716-446655440002'
let app: express.Express

beforeEach(async () => {
  vi.clearAllMocks()
  isAdmin = true
  authenticatedUserId = '550e8400-e29b-41d4-a716-446655440000'
  mockSelect.mockReturnThis()
  mockRpc.mockReturnValue({ single: mockRpcSingle })
  mockUpdate.mockReturnThis()
  mockInsert.mockReturnThis()
  mockEq.mockReturnThis()
  mockOrder.mockReturnThis()
  mockIn.mockReturnThis()
  mockIs.mockReturnThis()
  mockNeq.mockReturnThis()
  mockIlike.mockReturnThis()
  countResults.length = 0
  const { default: router } = await import('../ai-feedback.js')
  app = express()
  app.use(express.json())
  app.use('/api/ai-feedback', router)
})

describe('AI feedback workflow', () => {
  it('stores the source path and surface for new feedback', async () => {
    mockSingle.mockResolvedValue({ data: { id }, error: null })
    const response = await request(app).post('/api/ai-feedback').send({
      user_prompt: 'Question', ai_answer: 'Answer', sentiment_valence: 0, sentiment_trust: 0,
      source_path: '/time-management', source_surface: 'panel',
    })
    expect(response.status).toBe(201)
    expect(mockInsert).toHaveBeenCalledWith(expect.objectContaining({
      source_path: '/time-management', source_surface: 'panel',
    }))
  })

  it('rejects external or mismatched replay destinations', async () => {
    const base = { user_prompt: 'Question', ai_answer: 'Answer', sentiment_valence: 0, sentiment_trust: 0 }
    expect((await request(app).post('/api/ai-feedback').send({ ...base, source_path: '//evil.example', source_surface: 'panel' })).status).toBe(400)
    expect((await request(app).post('/api/ai-feedback').send({ ...base, source_path: '/mailbox', source_surface: 'chat' })).status).toBe(400)
    expect(mockInsert).not.toHaveBeenCalled()
  })

  it('requires an admin and a valid target for merging', async () => {
    isAdmin = false
    expect((await request(app).patch(`/api/ai-feedback/${id}`).send({ status: 'merged', merged_into_id: target })).status).toBe(403)
    isAdmin = true
    expect((await request(app).patch(`/api/ai-feedback/${id}`).send({ status: 'merged' })).status).toBe(400)
    expect(mockRpc).not.toHaveBeenCalled()
  })

  it('sends merges and terminal status changes through the atomic function', async () => {
    mockRpcSingle.mockResolvedValue({ data: { id }, error: null })
    expect((await request(app).patch(`/api/ai-feedback/${id}`).send({ status: 'merged', merged_into_id: target })).status).toBe(200)
    expect(mockRpc).toHaveBeenLastCalledWith('set_ai_feedback_status', expect.objectContaining({
      p_id: id, p_status: 'merged', p_merged_into_id: target,
    }))
    expect((await request(app).patch(`/api/ai-feedback/${target}`).send({ status: 'resolved', admin_response: 'Done' })).status).toBe(200)
    expect(mockRpc).toHaveBeenLastCalledWith('set_ai_feedback_status', expect.objectContaining({
      p_id: target, p_status: 'resolved', p_admin_response: 'Done', p_update_response: true,
    }))
  })

  it('returns a conflict when the selected main item is no longer eligible', async () => {
    mockRpcSingle.mockResolvedValue({ data: null, error: { code: 'CM409', message: 'Select an active main feedback item' } })
    const response = await request(app).patch(`/api/ai-feedback/${id}`).send({ status: 'merged', merged_into_id: target })
    expect(response.status).toBe(409)
    expect(response.body.error).toContain('active main')
  })

  it('rejects outdated or incomplete orders rather than hiding statuses', async () => {
    mockSingle.mockResolvedValue({ data: { ai_feedback_status_order: null }, error: null })
    const response = await request(app).get('/api/ai-feedback').query({ statusOrder: JSON.stringify(['open', 'reviewed']) })
    expect(response.status).toBe(400)
    expect((await request(app).put('/api/ai-feedback/order').send({ statusOrder: ['open', 'merged'] })).status).toBe(400)
  })

  it('does not expose merge target search to non-admin users', async () => {
    isAdmin = false
    expect((await request(app).get('/api/ai-feedback/merge-targets').query({ exclude: id })).status).toBe(403)
  })

  it('searches and paginates only active, unlinked merge targets', async () => {
    mockRange.mockResolvedValue({ data: [{ id: target, user_prompt: 'Main', status: 'open' }], count: 21, error: null })
    const response = await request(app).get('/api/ai-feedback/merge-targets').query({ exclude: id, search: 'Main', page: 2 })
    expect(response.status).toBe(200)
    expect(response.body.total).toBe(21)
    expect(mockIn).toHaveBeenCalledWith('status', ['open', 'moved_to_dev'])
    expect(mockIs).toHaveBeenCalledWith('merged_into_id', null)
    expect(mockNeq).toHaveBeenCalledWith('id', id)
    expect(mockIlike).toHaveBeenCalledWith('user_prompt', '%Main%')
    expect(mockRange).toHaveBeenCalledWith(20, 39)
  })

  it('uses the saved order across status groups and paginates without dropping entries', async () => {
    mockSingle.mockResolvedValue({ data: { ai_feedback_status_order: ['merged', 'open', 'moved_to_dev', 'affirmed', 'resolved', 'dismissed'], ai_feedback_page_size: 10 }, error: null })
    countResults.push(
      { count: 3, error: null }, { count: 2, error: null },
      ...Array.from({ length: 4 }, () => ({ count: 0, error: null })),
    )
    mockRange.mockResolvedValueOnce({ data: [{ id: 'm2', status: 'merged' }], error: null })
      .mockResolvedValueOnce({ data: [{ id: 'o1', status: 'open' }], error: null })
    const response = await request(app).get('/api/ai-feedback').query({ page: 2, limit: 2 })
    expect(response.status).toBe(200)
    expect(response.body.total).toBe(5)
    expect(response.body.savedPageSize).toBe(10)
    expect(response.body.savedStatusOrder[0]).toBe('merged')
    expect(response.body.feedback.map((item: { id: string }) => item.id)).toEqual(['m2', 'o1'])
    expect(mockRange).toHaveBeenNthCalledWith(1, 2, 2)
    expect(mockRange).toHaveBeenNthCalledWith(2, 0, 0)
  })

  it('saves only valid page sizes to the authenticated account', async () => {
    expect((await request(app).put('/api/ai-feedback/page-size')).status).toBe(400)
    for (const pageSize of [0, 7, 51, '10', null]) {
      expect((await request(app).put('/api/ai-feedback/page-size').send({ pageSize })).status).toBe(400)
    }
    expect(mockUpdate).not.toHaveBeenCalled()
    const response = await request(app).put('/api/ai-feedback/page-size').send({ pageSize: 10 })
    expect(response.status).toBe(200)
    expect(mockUpdate).toHaveBeenCalledWith({ ai_feedback_page_size: 10 })
    expect(mockEq).toHaveBeenCalledWith('id', '550e8400-e29b-41d4-a716-446655440000')
  })

  it('uses the authenticated account for preference reads and writes', async () => {
    const anotherUser = '550e8400-e29b-41d4-a716-446655440004'
    mockSingle.mockResolvedValue({ data: { ai_feedback_status_order: null, ai_feedback_page_size: 25 }, error: null })
    authenticatedUserId = anotherUser
    const response = await request(app).get('/api/ai-feedback')
    expect(response.body.savedPageSize).toBe(25)
    expect(mockEq).toHaveBeenCalledWith('id', anotherUser)
    mockEq.mockClear()
    expect((await request(app).put('/api/ai-feedback/page-size').send({ pageSize: 5 })).status).toBe(200)
    expect(mockEq).toHaveBeenCalledWith('id', anotherUser)
  })

  it('reports an error if saving the page size fails', async () => {
    mockEq.mockResolvedValueOnce({ error: { message: 'Database failed' } })
    expect((await request(app).put('/api/ai-feedback/page-size').send({ pageSize: 10 })).status).toBe(500)
  })

  it('reports a count error instead of returning an incomplete list', async () => {
    mockSingle.mockResolvedValue({ data: { ai_feedback_status_order: null }, error: null })
    countResults.push({ count: null, error: { message: 'Database failed' } })
    const response = await request(app).get('/api/ai-feedback')
    expect(response.status).toBe(500)
  })
})
