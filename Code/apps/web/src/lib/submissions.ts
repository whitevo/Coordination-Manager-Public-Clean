/**
 * Swarm Archive admin page data layer: API calls and pure helpers for
 * rendering and exporting external data submissions (/api/submissions).
 */

import { apiClient, dedupedGet } from './api-client'

export const SUBMISSION_STATUSES = ['new', 'reviewed', 'accepted', 'rejected'] as const
export type SubmissionStatus = typeof SUBMISSION_STATUSES[number]

export interface SubmissionItem {
  id: string
  source: string
  kind: string
  schemaVersion: number
  target: string | null
  payload: unknown
  note: string | null
  contact: string | null
  submitterUserId: string | null
  submitterName: string | null
  status: string
  reviewerNote: string | null
  reviewedBy: string | null
  reviewedAt: string | null
  createdAt: string
}

export interface SubmissionListResponse {
  items: SubmissionItem[]
  total: number
  page: number
  limit: number
}

export interface SubmissionFilters {
  source: string
  kind: string
  status: string
  from: string
  to: string
  q: string
}

export const EMPTY_SUBMISSION_FILTERS: SubmissionFilters = {
  source: '',
  kind: '',
  status: '',
  from: '',
  to: '',
  q: '',
}

export function isSubmissionStatus(value: unknown): value is SubmissionStatus {
  return typeof value === 'string' && (SUBMISSION_STATUSES as readonly string[]).includes(value)
}

function buildQueryParams(filters: SubmissionFilters, page: number, limit: number): Record<string, string> {
  const params: Record<string, string> = { page: String(page), limit: String(limit) }
  if (filters.source) params.source = filters.source
  if (filters.kind) params.kind = filters.kind
  if (filters.status) params.status = filters.status
  if (filters.from) params.from = filters.from
  if (filters.to) params.to = filters.to
  if (filters.q.trim()) params.q = filters.q.trim()
  return params
}

export async function fetchSubmissions(filters: SubmissionFilters, page: number, limit: number): Promise<SubmissionListResponse> {
  const res = await dedupedGet<SubmissionListResponse>('/api/submissions', { params: buildQueryParams(filters, page, limit) })
  return res.data
}

/** Fetch every submission matching the filters (paged at the API maximum of 200). */
export async function fetchAllSubmissions(filters: SubmissionFilters, maxItems = 5000): Promise<SubmissionItem[]> {
  const items: SubmissionItem[] = []
  let page = 1
  for (;;) {
    const res = await fetchSubmissions(filters, page, 200)
    items.push(...res.items)
    if (res.items.length < 200 || items.length >= res.total || items.length >= maxItems) break
    page += 1
  }
  return items.slice(0, maxItems)
}

export async function updateSubmissionStatus(
  id: string,
  update: { status?: SubmissionStatus; reviewerNote?: string | null },
): Promise<SubmissionItem> {
  const res = await apiClient.patch<{ item: SubmissionItem }>(`/api/submissions/${encodeURIComponent(id)}`, update)
  return res.data.item
}

// --- Payload helpers ---------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Changes array from a change-set payload, or null when the payload has none. */
export function getPayloadChanges(payload: unknown): Array<Record<string, unknown>> | null {
  if (!isRecord(payload) || !Array.isArray(payload.changes)) return null
  return payload.changes.filter(isRecord)
}

export function asText(value: unknown): string {
  if (value === undefined) return ''
  if (value === null) return 'null'
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return JSON.stringify(value)
}

export const TIMELINE_CHANGE_LABEL: Record<string, string> = {
  'edit-initiative': 'Edit initiative',
  'add-initiative': 'New initiative',
  'add-relation': 'Add relation',
  'change-relation': 'Change relation',
  'delete-relation': 'Remove relation',
}

/** One requested change, with the stored submission (one site save) it came in. */
export interface ChangeRow {
  key: string
  submission: SubmissionItem
  index: number
  op: string
  /** Initiative id for edits, the earlier initiative for relations, empty for new initiatives. */
  idOrFrom: string
  to: string
  type: string
  fields: Array<[string, unknown]>
  reason: string
}

/** Flatten submissions into one row per change (submissions without changes are skipped). */
export function flattenChangeRows(items: SubmissionItem[]): ChangeRow[] {
  const rows: ChangeRow[] = []
  for (const submission of items) {
    const changes = getPayloadChanges(submission.payload) ?? []
    changes.forEach((change, index) => {
      rows.push({
        key: `${submission.id}:${index}`,
        submission,
        index,
        op: asText(change.op),
        idOrFrom: asText(change.id ?? change.from),
        to: asText(change.to),
        type: asText(change.type),
        fields: isRecord(change.fields) ? Object.entries(change.fields) : [],
        reason: asText(change.reason),
      })
    })
  }
  return rows
}

/** Lowercase text of a row for the page's free-text search. */
export function changeRowSearchText(row: ChangeRow): string {
  return [
    row.op, row.idOrFrom, row.to, row.type, row.reason,
    row.submission.contact ?? '', row.submission.note ?? '',
    ...row.fields.map(([key, value]) => `${key} ${asText(value)}`),
  ].join(' ').toLowerCase()
}

// --- Clipboard exports ---------------------------------------------------------

export function submissionsToJson(items: SubmissionItem[]): string {
  return JSON.stringify(items, null, 2)
}

export const TABLE_EXPORT_COLUMNS = [
  'submission_id', 'created', 'op', 'id_or_from', 'to', 'type', 'field', 'value', 'reason',
] as const

/**
 * Make a cell safe for TSV + spreadsheet paste: no tabs/newlines, and values
 * that a spreadsheet would treat as a formula are prefixed with a quote.
 */
export function toSpreadsheetCell(value: string): string {
  const flat = value.replace(/[\t\r\n]+/g, ' ')
  return /^[=+\-@]/.test(flat) ? `'${flat}` : flat
}

/** Tab-separated rows: one row per change (one per field for initiative edits and new initiatives). */
export function changeRowsToTable(rows: ChangeRow[]): string {
  const out: string[][] = [[...TABLE_EXPORT_COLUMNS]]
  for (const row of rows) {
    const base = [row.submission.id, row.submission.createdAt, row.op, row.idOrFrom, row.to, row.type]
    if (row.fields.length === 0) {
      out.push([...base, '', '', row.reason])
      continue
    }
    for (const [field, value] of row.fields) out.push([...base, field, asText(value), row.reason])
  }
  return out.map((cells) => cells.map(toSpreadsheetCell).join('\t')).join('\n')
}
