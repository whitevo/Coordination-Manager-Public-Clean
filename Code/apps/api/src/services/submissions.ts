/**
 * Data access for external data submissions (table: data_submissions).
 * Service-role only; RLS denies all direct client access.
 */

import { supabaseAdmin } from '../supabaseClient.js'
import { ApplicationError, ValidationError } from '../middleware/error-handler.js'

export const SUBMISSION_STATUSES = ['new', 'reviewed', 'accepted', 'rejected'] as const
export type SubmissionStatus = typeof SUBMISSION_STATUSES[number]

export const SUBMISSION_LIST_MAX_LIMIT = 200
export const SUBMISSION_LIST_DEFAULT_LIMIT = 50
/** Facets are aggregated from at most this many most-recent rows. */
export const SUBMISSION_FACET_SCAN_LIMIT = 5000

const SUBMISSION_COLUMNS =
  'id, source, kind, schema_version, target, payload, note, contact, submitter_user_id, submitter_name, status, reviewer_note, reviewed_by, reviewed_at, created_at'

interface SubmissionRow {
  id: string
  source: string
  kind: string
  schema_version: number
  target: string | null
  payload: unknown
  note: string | null
  contact: string | null
  submitter_user_id: string | null
  submitter_name: string | null
  status: string
  reviewer_note: string | null
  reviewed_by: string | null
  reviewed_at: string | null
  created_at: string
}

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

export interface NewSubmission {
  source: string
  kind: string
  schemaVersion: number
  target: string | null
  payload: Record<string, unknown>
  note: string | null
  contact: string | null
  submitterUserId: string | null
  submitterName: string | null
}

export interface SubmissionListFilters {
  source?: string
  kind?: string
  status?: SubmissionStatus
  target?: string
  q?: string
  from?: string
  to?: string
  page: number
  limit: number
}

export interface SubmissionFacetCount {
  value: string
  count: number
}

export interface SubmissionFacets {
  sources: SubmissionFacetCount[]
  kinds: SubmissionFacetCount[]
  sourceKinds: Array<{ source: string; kind: string; count: number }>
  statuses: SubmissionFacetCount[]
  scanned: number
  truncated: boolean
}

export function isSubmissionStatus(value: unknown): value is SubmissionStatus {
  return typeof value === 'string' && (SUBMISSION_STATUSES as readonly string[]).includes(value)
}

function toItem(row: SubmissionRow): SubmissionItem {
  return {
    id: row.id,
    source: row.source,
    kind: row.kind,
    schemaVersion: row.schema_version,
    target: row.target,
    payload: row.payload,
    note: row.note,
    contact: row.contact,
    submitterUserId: row.submitter_user_id,
    submitterName: row.submitter_name,
    status: row.status,
    reviewerNote: row.reviewer_note,
    reviewedBy: row.reviewed_by,
    reviewedAt: row.reviewed_at,
    createdAt: row.created_at,
  }
}

function storageError(action: string): ApplicationError {
  return new ApplicationError(`Failed to ${action}`, 500, 'SUBMISSION_STORAGE_ERROR')
}

/** Look up the display name for a server-verified user id (never from the request body). */
export async function resolveSubmitterName(userId: string, fallbackEmail: string | undefined): Promise<string | null> {
  const { data } = await supabaseAdmin
    .from('users')
    .select('display_name')
    .eq('id', userId)
    .maybeSingle()
  const displayName = (data as { display_name?: unknown } | null)?.display_name
  if (typeof displayName === 'string' && displayName.trim()) return displayName.trim().slice(0, 200)
  return fallbackEmail ? fallbackEmail.slice(0, 200) : null
}

export async function createSubmission(input: NewSubmission): Promise<{ id: string; status: string }> {
  const { data, error } = await supabaseAdmin
    .from('data_submissions')
    .insert({
      source: input.source,
      kind: input.kind,
      schema_version: input.schemaVersion,
      target: input.target,
      payload: input.payload,
      note: input.note,
      contact: input.contact,
      submitter_user_id: input.submitterUserId,
      submitter_name: input.submitterName,
      status: 'new',
    })
    .select('id, status')
    .single()

  if (error || !data) throw storageError('store submission')
  const row = data as { id: string; status: string }
  return { id: row.id, status: row.status }
}

/**
 * Reduce free text to characters that are safe inside a PostgREST `or()` ilike
 * filter (no commas, parentheses, quotes, wildcards, or backslashes).
 */
export function sanitizeSearchText(raw: string): string {
  return raw
    .replace(/[^\p{L}\p{N}\s@._-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100)
}

export async function listSubmissions(filters: SubmissionListFilters): Promise<{ items: SubmissionItem[]; total: number }> {
  const offset = (filters.page - 1) * filters.limit

  let query = supabaseAdmin
    .from('data_submissions')
    .select(SUBMISSION_COLUMNS, { count: 'exact' })

  if (filters.source) query = query.eq('source', filters.source)
  if (filters.kind) query = query.eq('kind', filters.kind)
  if (filters.status) query = query.eq('status', filters.status)
  if (filters.target) query = query.eq('target', filters.target)
  if (filters.from) query = query.gte('created_at', filters.from)
  if (filters.to) query = query.lte('created_at', filters.to)
  if (filters.q) {
    const q = filters.q
    query = query.or(`note.ilike.%${q}%,target.ilike.%${q}%,submitter_name.ilike.%${q}%`)
  }

  const { data, error, count } = await query
    .order('created_at', { ascending: false })
    .range(offset, offset + filters.limit - 1)

  if (error) throw storageError('load submissions')
  const rows = (data ?? []) as unknown as SubmissionRow[]
  return { items: rows.map(toItem), total: typeof count === 'number' ? count : rows.length }
}

function sortedCounts(counts: Map<string, number>): SubmissionFacetCount[] {
  return [...counts.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
}

export async function getSubmissionFacets(): Promise<SubmissionFacets> {
  const { data, error } = await supabaseAdmin
    .from('data_submissions')
    .select('source, kind, status')
    .order('created_at', { ascending: false })
    .limit(SUBMISSION_FACET_SCAN_LIMIT)

  if (error) throw storageError('load submission facets')

  const rows = (data ?? []) as Array<{ source: string; kind: string; status: string }>
  const sources = new Map<string, number>()
  const kinds = new Map<string, number>()
  const statuses = new Map<string, number>()
  const pairs = new Map<string, { source: string; kind: string; count: number }>()

  for (const row of rows) {
    sources.set(row.source, (sources.get(row.source) ?? 0) + 1)
    kinds.set(row.kind, (kinds.get(row.kind) ?? 0) + 1)
    statuses.set(row.status, (statuses.get(row.status) ?? 0) + 1)
    const pairKey = `${row.source}|${row.kind}`
    const pair = pairs.get(pairKey) ?? { source: row.source, kind: row.kind, count: 0 }
    pair.count += 1
    pairs.set(pairKey, pair)
  }

  return {
    sources: sortedCounts(sources),
    kinds: sortedCounts(kinds),
    sourceKinds: [...pairs.values()].sort((a, b) => b.count - a.count),
    statuses: sortedCounts(statuses),
    scanned: rows.length,
    truncated: rows.length >= SUBMISSION_FACET_SCAN_LIMIT,
  }
}

export async function updateSubmissionReview(
  id: string,
  update: { status?: SubmissionStatus; reviewerNote?: string | null },
  reviewerId: string | undefined
): Promise<SubmissionItem | null> {
  const patch: Record<string, unknown> = {
    reviewed_by: reviewerId ?? null,
    reviewed_at: new Date().toISOString(),
  }
  if (update.status !== undefined) patch.status = update.status
  if (update.reviewerNote !== undefined) patch.reviewer_note = update.reviewerNote
  if (update.status === undefined && update.reviewerNote === undefined) {
    throw new ValidationError('Provide status or reviewerNote')
  }

  const { data, error } = await supabaseAdmin
    .from('data_submissions')
    .update(patch)
    .eq('id', id)
    .select(SUBMISSION_COLUMNS)
    .maybeSingle()

  if (error) throw storageError('update submission')
  return data ? toItem(data as unknown as SubmissionRow) : null
}

export async function deleteSubmission(id: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from('data_submissions')
    .delete()
    .eq('id', id)
    .select('id')
    .maybeSingle()

  if (error) throw storageError('delete submission')
  return Boolean(data)
}
