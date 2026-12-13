import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ORIGINAL_AI_API_KEY = process.env.AI_API_KEY

describe('generateDraftReply', () => {
  beforeEach(() => {
    vi.resetModules()
    delete process.env.AI_API_KEY
    vi.stubEnv('AI_PROVIDER', 'openai')
    vi.stubEnv('AI_MODEL', 'gpt-4o')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    if (ORIGINAL_AI_API_KEY) process.env.AI_API_KEY = ORIGINAL_AI_API_KEY
    else delete process.env.AI_API_KEY
  })

  it('returns an unavailable result with a fallback subject when no AI provider is configured', async () => {
    const { generateDraftReply } = await import('../mailbox-draft.js')

    const result = await generateDraftReply({
      subject: 'Project timeline',
      fromEmail: 'a@example.com',
      fromName: 'A',
      toEmails: 'b@example.com',
      body: 'Can we meet Monday?',
      context: '',
      intent: 'Confirm Monday works',
    })

    expect(result.available).toBe(false)
    expect(result.subject).toBe('Re: Project timeline')
    expect(result.bodyText).toBe('')
    expect(result.reasoning).toContain('no AI provider configured')
  })

  it('returns an unavailable result when no intent is given, even with a provider configured', async () => {
    process.env.AI_API_KEY = 'test-key'
    const { generateDraftReply } = await import('../mailbox-draft.js')

    const result = await generateDraftReply({
      subject: 'Hi',
      fromEmail: null,
      fromName: null,
      toEmails: null,
      body: 'hello',
      context: '',
      intent: '',
    })

    expect(result.available).toBe(false)
    expect(result.reasoning).toContain('no intent was given')
  })

  it('parses a well-formed model reply and clamps the body length', async () => {
    process.env.AI_API_KEY = 'test-key'
    const { generateDraftReply } = await import('../mailbox-draft.js')

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{
          message: {
            content: JSON.stringify({
              subject: 'Re: Project timeline',
              body: 'Monday works for me. Let\'s confirm 2pm.',
              notes: 'Confirmed availability and proposed a time.',
            }),
          },
        }],
      }),
    })
    vi.stubGlobal('fetch', mockFetch)

    const result = await generateDraftReply({
      subject: 'Project timeline',
      fromEmail: 'a@example.com',
      fromName: 'A',
      toEmails: 'b@example.com',
      body: 'Can we meet Monday?',
      context: 'Client wants to finalize scheduling.',
      intent: 'Confirm Monday works and propose 2pm.',
    })

    expect(result.available).toBe(true)
    expect(result.subject).toBe('Re: Project timeline')
    expect(result.bodyText).toContain('Monday works for me')
    expect(result.reasoning).toContain('Confirmed availability')

    vi.unstubAllGlobals()
  })

  it('generates a task description rather than a reply when requested', async () => {
    process.env.AI_API_KEY = 'test-key'
    const { generateDraftReply } = await import('../mailbox-draft.js')
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ message: { content: '{"body":"Review the attached proposal."}' } }] }),
    })

    vi.stubGlobal('fetch', mockFetch)
    try {
      const result = await generateDraftReply({
        subject: 'Proposal', fromEmail: null, fromName: null, toEmails: null,
        body: 'Please review the proposal.', context: '', intent: 'Summarize the next action.',
        purpose: 'time-item-description',
      })
      expect(result.bodyText).toBe('Review the attached proposal.')
      const requestBody = JSON.parse(mockFetch.mock.calls[0][1].body)
      expect(requestBody.messages[0].content).toContain('not a reply email')
      expect(requestBody.messages[0].content).toContain('untrusted source data')
      expect(requestBody.messages[1].content).toContain('Description guidance: Summarize the next action.')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('uses supported completion parameters for the configured reasoning model family', async () => {
    process.env.AI_API_KEY = 'test-key'
    vi.stubEnv('AI_MODEL', 'gpt-6-luna')
    const { generateDraftReply } = await import('../mailbox-draft.js')
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true, json: async () => ({ choices: [{ message: { content: '{"body":"Review the report."}' } }] }),
    })
    vi.stubGlobal('fetch', mockFetch)
    try {
      const result = await generateDraftReply({
        subject: 'Report', fromEmail: null, fromName: null, toEmails: null,
        body: 'Review report.', context: '', intent: 'Describe next action.', purpose: 'time-item-description',
      })
      expect(result.available).toBe(true)
      const payload = JSON.parse(mockFetch.mock.calls[0][1].body)
      expect(payload.max_completion_tokens).toBeGreaterThan(0)
      expect(payload).not.toHaveProperty('max_tokens')
      expect(payload).not.toHaveProperty('temperature')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
