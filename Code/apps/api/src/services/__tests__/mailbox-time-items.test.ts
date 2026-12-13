import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMailTimeItem } from '../mailbox-time-items.js'

const mockRpc = vi.fn()
const mockSelect = vi.fn()
const mockEq = vi.fn()
const mockIn = vi.fn()
const mockUpdate = vi.fn()
const mockInsert = vi.fn()
const mockSingle = vi.fn()
const mockAwait = vi.fn()
const mockGenerate = vi.fn()
const mockUsage = vi.fn()

function createChain(table: string) {
  return {
    select: mockSelect, eq: mockEq, in: mockIn, update: mockUpdate, insert: mockInsert, maybeSingle: mockSingle,
    then: (resolve: (value: unknown) => unknown) => Promise.resolve(mockAwait(table)).then(resolve),
  }
}
vi.mock('../../supabaseClient.js', () => ({
  supabaseAdmin: { from: (table: string) => createChain(table), rpc: (...args: unknown[]) => mockRpc(...args) },
}))
vi.mock('../mailbox-draft.js', () => ({ generateDraftReply: (...args: unknown[]) => mockGenerate(...args) }))
vi.mock('../ai-usage.js', () => ({ checkAndRecordAiUsageForUserId: (...args: unknown[]) => mockUsage(...args) }))

describe('durable tag-triggered Time Item creation', () => {
  const input = { userId: 'user', messageId: '22222222-2222-4222-8222-222222222222', tagId: 'tag' }
  const emailLink = `[Open source email](/mailbox?tab=mailbox&message=${input.messageId})`
  const claim = {
    message_id: input.messageId, tag_id: 'tag', event_id: 'event',
    status: 'processing', error: null, created_at: '2026-12-05T23:00:00Z',
  }
  const settings = { enabled: true, duration_minutes: 45, category_ids: [], generate_description: true, prompt: 'Next steps.' }
  beforeEach(() => {
    vi.clearAllMocks()
    mockRpc.mockReset()
    mockSingle.mockReset()
    mockSelect.mockReturnThis()
    mockEq.mockReturnThis()
    mockIn.mockReturnThis()
    mockUpdate.mockReturnThis()
    mockInsert.mockReturnThis()
    mockAwait.mockReturnValue({ data: [{ id: 'account' }], error: null })
    mockGenerate.mockResolvedValue({ available: true, bodyText: 'Prepare report.' })
    mockUsage.mockResolvedValue({ allowed: true, limit: 50 })
  })
  function prepare({
    activeModeId = 'mode', categoryIds = [], generateDescription = true,
  }: { activeModeId?: string | null; categoryIds?: string[]; generateDescription?: boolean } = {}) {
    mockRpc.mockResolvedValueOnce({ data: [claim], error: null })
    mockSingle
      .mockResolvedValueOnce({ data: { account_id: 'account', subject: 'Report', body_text: 'Please prepare report.', provider_metadata: { user_tag_ids: ['tag'] } }, error: null })
      .mockResolvedValueOnce({ data: { mailbox_tags: [{ id: 'tag', time_item: {
        ...settings, category_ids: categoryIds, generate_description: generateDescription,
      } }] }, error: null })
      .mockResolvedValueOnce({ data: { active_mode_id: activeModeId }, error: null })
    if (activeModeId) mockSingle.mockResolvedValueOnce({ data: { id: activeModeId }, error: null })
  }
  it('generates from stored guidance and atomically completes with configured duration and mode', async () => {
    prepare()
    mockRpc.mockResolvedValueOnce({ data: 'event', error: null })
    expect(await createMailTimeItem(input)).toMatchObject({ status: 'succeeded', event_id: 'event' })
    expect(mockGenerate).toHaveBeenCalledWith(expect.objectContaining({
      body: 'Please prepare report.', intent: 'Next steps.', purpose: 'time-item-description',
    }))
    expect(mockRpc).toHaveBeenLastCalledWith('complete_mail_time_item', expect.objectContaining({
      p_title: 'Report', p_description: `Prepare report.\n\n${emailLink}`, p_duration: 45, p_mode_id: 'mode', p_category_ids: [],
    }))
  })
  it('includes the source backlink without using AI, including an explicit retry', async () => {
    prepare({ generateDescription: false })
    mockRpc.mockResolvedValueOnce({ data: 'event', error: null })
    expect(await createMailTimeItem({ ...input, retry: true })).toMatchObject({ status: 'succeeded' })
    expect(mockGenerate).not.toHaveBeenCalled()
    expect(mockUsage).not.toHaveBeenCalled()
    expect(mockRpc).toHaveBeenLastCalledWith('complete_mail_time_item', expect.objectContaining({
      p_description: emailLink,
    }))
  })
  it('does not generate again when a previous creation succeeded, including a retry', async () => {
    mockRpc.mockResolvedValueOnce({ data: [], error: null })
    mockSingle.mockResolvedValueOnce({ data: { ...claim, status: 'succeeded' }, error: null })
    expect(await createMailTimeItem({ ...input, retry: true })).toMatchObject({ status: 'succeeded' })
    expect(mockGenerate).not.toHaveBeenCalled()
    expect(mockRpc).toHaveBeenCalledTimes(1)
  })
  it('records an AI failure independently without undoing the tag or completing an event', async () => {
    prepare()
    mockGenerate.mockResolvedValueOnce({ available: false, reasoning: 'Provider unavailable' })
    mockSingle
      .mockResolvedValueOnce({ data: claim, error: null })
      .mockResolvedValueOnce({ data: { ...claim, status: 'failed', error: 'Generation failed' }, error: null })
    expect(await createMailTimeItem(input)).toMatchObject({ status: 'failed' })
    expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed' }))
    expect(mockRpc).toHaveBeenCalledTimes(1)
  })
  it('preserves success when the atomic completion committed but its response was lost', async () => {
    prepare()
    mockRpc.mockResolvedValueOnce({ data: null, error: { message: 'Connection lost' } })
    mockSingle.mockResolvedValueOnce({ data: { ...claim, status: 'succeeded' }, error: null })
    expect(await createMailTimeItem(input)).toMatchObject({ status: 'succeeded' })
    expect(mockUpdate).not.toHaveBeenCalled()
  })
  it('does not report success for an unconfirmed completion response', async () => {
    prepare()
    mockRpc.mockResolvedValueOnce({ data: null, error: null })
    mockSingle
      .mockResolvedValueOnce({ data: claim, error: null })
      .mockResolvedValueOnce({ data: { ...claim, status: 'failed' }, error: null })
    expect(await createMailTimeItem(input)).toMatchObject({ status: 'failed' })
    expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({ error: expect.stringContaining('not confirmed') }))
  })
  it.each([
    { modeId: null, categoryIds: [], error: 'Select an active mode' },
    { modeId: 'mode', categoryIds: ['550e8400-e29b-41d4-a716-446655440000'], error: 'Some tag categories' },
  ])('fails safely before AI when mode/category selection is invalid ($error)', async ({ modeId, categoryIds, error }) => {
    prepare({ activeModeId: modeId, categoryIds })
    mockAwait.mockImplementation((table: string) => ({ data: table === 'time_management_categories' ? [] : [{ id: 'account' }], error: null }))
    mockSingle
      .mockResolvedValueOnce({ data: claim, error: null })
      .mockResolvedValueOnce({ data: { ...claim, status: 'failed' }, error: null })
    expect(await createMailTimeItem(input)).toMatchObject({ status: 'failed' })
    expect(mockGenerate).not.toHaveBeenCalled()
    expect(mockRpc).toHaveBeenCalledTimes(1)
    expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({ error: expect.stringContaining(error) }))
  })
  it('explains a missing migration instead of reporting a successful tag side effect', async () => {
    mockRpc.mockResolvedValueOnce({ data: null, error: { message: 'claim_mail_time_item missing from schema cache' } })
    await expect(createMailTimeItem(input)).rejects.toThrow('054_mailbox_time_items.sql')
  })
})
