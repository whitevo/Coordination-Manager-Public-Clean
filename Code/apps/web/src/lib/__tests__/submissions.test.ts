import { describe, expect, it } from 'vitest'
import {
  changeRowSearchText,
  changeRowsToTable,
  flattenChangeRows,
  submissionsToJson,
  toSpreadsheetCell,
  type SubmissionItem,
} from '../submissions'

function makeItem(overrides: Partial<SubmissionItem> = {}): SubmissionItem {
  return {
    id: 'sub-1',
    source: 'swarm-archive',
    kind: 'timeline-change-set',
    schemaVersion: 1,
    target: '2026-10',
    payload: {
      changes: [
        { op: 'edit-initiative', id: 'swarm-sessions', fields: { title: 'Swarm Sessions', areas: ['education'] }, reason: 'rename' },
        { op: 'add-relation', from: 'a', to: 'b', type: 'funded-by' },
      ],
    },
    note: null,
    contact: null,
    submitterUserId: null,
    submitterName: null,
    status: 'new',
    reviewerNote: null,
    reviewedBy: null,
    reviewedAt: null,
    createdAt: '2026-11-01T10:00:00.000Z',
    ...overrides,
  }
}

describe('submission helpers', () => {
  it('flattens submissions into one row per change', () => {
    const rows = flattenChangeRows([makeItem(), makeItem({ id: 'sub-2', payload: { other: true } })])
    expect(rows.map((row) => [row.key, row.op, row.idOrFrom, row.to, row.type])).toEqual([
      ['sub-1:0', 'edit-initiative', 'swarm-sessions', '', ''],
      ['sub-1:1', 'add-relation', 'a', 'b', 'funded-by'],
    ])
    expect(rows[0].fields).toEqual([['title', 'Swarm Sessions'], ['areas', ['education']]])
    expect(rows[0].reason).toBe('rename')
  })

  it('builds search text from values, reason and contact', () => {
    const [row] = flattenChangeRows([makeItem({ contact: 'Tevo@Example.test' })])
    const text = changeRowSearchText(row)
    expect(text).toContain('swarm sessions')
    expect(text).toContain('rename')
    expect(text).toContain('tevo@example.test')
  })

  it('exports JSON as a pretty-printed array', () => {
    const parsed = JSON.parse(submissionsToJson([makeItem()])) as SubmissionItem[]
    expect(parsed[0].id).toBe('sub-1')
  })

  it('exports one TSV row per changed field or relation change', () => {
    const lines = changeRowsToTable(flattenChangeRows([makeItem()])).split('\n')
    expect(lines[0]).toBe('submission_id\tcreated\top\tid_or_from\tto\ttype\tfield\tvalue\treason')
    expect(lines.slice(1)).toEqual([
      'sub-1\t2026-11-01T10:00:00.000Z\tedit-initiative\tswarm-sessions\t\t\ttitle\tSwarm Sessions\trename',
      'sub-1\t2026-11-01T10:00:00.000Z\tedit-initiative\tswarm-sessions\t\t\tareas\t["education"]\trename',
      'sub-1\t2026-11-01T10:00:00.000Z\tadd-relation\ta\tb\tfunded-by\t\t\t',
    ])
  })

  it('neutralises tabs, newlines, and spreadsheet formulas in cells', () => {
    expect(toSpreadsheetCell('a\tb\nc')).toBe('a b c')
    expect(toSpreadsheetCell('=HYPERLINK("x")')).toBe('\'=HYPERLINK("x")')
    const table = changeRowsToTable(flattenChangeRows([makeItem({ payload: { changes: [{ op: 'delete-relation', from: 'a', to: 'b', reason: '@cmd\tx' }] } })]))
    expect(table.split('\n')[1].split('\t')).toHaveLength(9)
    expect(table).toContain('\'@cmd x')
  })
})
