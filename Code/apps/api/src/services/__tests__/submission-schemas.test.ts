import { describe, expect, it } from 'vitest'
import { ValidationError } from '../../middleware/error-handler.js'
import { getSubmissionSchema, listSubmissionSchemas } from '../submission-schemas.js'

function timelineSchema() {
  const schema = getSubmissionSchema('swarm-archive', 'timeline-change-set', 1)
  if (!schema) throw new Error('schema not registered')
  return schema
}

function validate(payload: unknown, target: unknown = '2026-10') {
  return timelineSchema().validate({ payload, target })
}

function expectInvalid(payload: unknown, messagePart: string, target: unknown = '2026-10') {
  let caught: unknown
  try {
    validate(payload, target)
  } catch (err) {
    caught = err
  }
  expect(caught).toBeInstanceOf(ValidationError)
  expect((caught as Error).message).toContain(messagePart)
}

describe('submission schema registry', () => {
  it('registers swarm-archive/timeline-change-set v1 only', () => {
    expect(listSubmissionSchemas().map((s) => `${s.source}/${s.kind}/${s.schemaVersion}`))
      .toEqual(['swarm-archive/timeline-change-set/1'])
    expect(getSubmissionSchema('swarm-archive', 'timeline-change-set', 2)).toBeNull()
    expect(getSubmissionSchema('other', 'timeline-change-set', 1)).toBeNull()
  })
})

describe('swarm-archive timeline-change-set v1', () => {
  it('accepts every op and normalises strings', () => {
    const result = validate({
      changes: [
        {
          op: 'edit-initiative',
          id: 'swarm-sessions',
          fields: { title: '  New title\u0007 ', end: null, approx: true, areas: ['education'] },
          reason: ' typo ',
        },
        {
          op: 'add-initiative',
          fields: {
            title: 'Fresh',
            kind: 'meetup',
            thread: 'network',
            start: '2025-03',
            links: [{ label: 'Site', url: 'https://example.com/a' }],
          },
        },
        { op: 'add-relation', from: 'a', to: 'b', type: 'funded-by' },
        { op: 'change-relation', from: 'a', to: 'b', type: 'run-by', reason: '' },
        { op: 'delete-relation', from: 'a', to: 'b' },
      ],
    })

    expect(result.target).toBe('2026-10')
    const changes = result.payload.changes as Array<Record<string, unknown>>
    expect(changes).toHaveLength(5)
    expect(changes[0]).toEqual({
      op: 'edit-initiative',
      id: 'swarm-sessions',
      fields: { title: 'New title', areas: ['education'], end: null, approx: true },
      reason: 'typo',
    })
    expect(changes[3]).toEqual({ op: 'change-relation', from: 'a', to: 'b', type: 'run-by' })
  })

  it('requires a YYYY-MM target', () => {
    expectInvalid({ changes: [{ op: 'delete-relation', from: 'a', to: 'b' }] }, 'target', null)
    expectInvalid({ changes: [{ op: 'delete-relation', from: 'a', to: 'b' }] }, 'target', '2026-13')
  })

  it('rejects empty and oversized change lists', () => {
    expectInvalid({ changes: [] }, 'between 1 and 100')
    const many = Array.from({ length: 101 }, () => ({ op: 'delete-relation', from: 'a', to: 'b' }))
    expectInvalid({ changes: many }, 'between 1 and 100')
  })

  it('rejects unknown ops, keys, and fields', () => {
    expectInvalid({ changes: [{ op: 'drop-table' }] }, 'payload.changes[0].op')
    expectInvalid({ changes: [{ op: 'delete-relation', from: 'a', to: 'b', type: 'run-by' }] }, 'unknown key "type"')
    expectInvalid({ changes: [{ op: 'edit-initiative', id: 'a', fields: { color: 'red' } }] }, 'unknown key "color"')
    expectInvalid({ changes: [], extra: 1 }, 'unknown key "extra"')
  })

  it('requires at least one field on edit-initiative', () => {
    expectInvalid({ changes: [{ op: 'edit-initiative', id: 'a', fields: {} }] }, 'at least one field')
  })

  it('validates ids, enums, dates, lengths, and links', () => {
    expectInvalid({ changes: [{ op: 'edit-initiative', id: 'Bad_Id', fields: { approx: false } }] }, '.id')
    expectInvalid({ changes: [{ op: 'add-relation', from: 'a', to: 'b', type: 'likes' }] }, '.type')
    expectInvalid({ changes: [{ op: 'add-initiative', fields: { kind: 'party' } }] }, 'fields.kind')
    expectInvalid({ changes: [{ op: 'add-initiative', fields: { start: '2025-3' } }] }, 'fields.start')
    expectInvalid({ changes: [{ op: 'add-initiative', fields: { short: 'x'.repeat(81) } }] }, 'at most 80')
    expectInvalid({ changes: [{ op: 'add-initiative', fields: { approx: 'yes' } }] }, 'boolean')
    expectInvalid({ changes: [{ op: 'add-initiative', fields: { areas: Array.from({ length: 11 }, () => 'a') } }] }, 'at most 10')
    expectInvalid(
      { changes: [{ op: 'add-initiative', fields: { links: [{ label: 'x', url: 'javascript:alert(1)' }] } }] },
      'links[0].url'
    )
    expectInvalid(
      { changes: [{ op: 'delete-relation', from: 'a', to: 'b', reason: 'r'.repeat(1001) }] },
      'at most 1000'
    )
  })
})
