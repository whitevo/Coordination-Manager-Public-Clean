/**
 * Registry of validators for external data submissions.
 *
 * Every (source, kind, schemaVersion) accepted by POST /api/submissions must be
 * registered here. A validator receives the untrusted payload and target and
 * returns a normalised copy (unknown keys rejected, strings trimmed, control
 * characters stripped). Only the normalised payload is stored.
 */

import { ValidationError } from '../middleware/error-handler.js'

export interface SubmissionValidationInput {
  payload: unknown
  target: unknown
}

export interface SubmissionValidationResult {
  payload: Record<string, unknown>
  target: string | null
}

export interface SubmissionSchema {
  source: string
  kind: string
  schemaVersion: number
  description: string
  validate: (input: SubmissionValidationInput) => SubmissionValidationResult
}

/** Max serialized payload size, matching the database CHECK constraint. */
export const SUBMISSION_PAYLOAD_MAX_BYTES = 65536

// ---------------------------------------------------------------------------
// Generic helpers
// ---------------------------------------------------------------------------

// C0/C1 control characters except tab and newline; CR is stripped too.
// eslint-disable-next-line no-control-regex -- intentional: remove control chars from untrusted input
const CONTROL_CHARS = /[\x00-\x08\x0B\x0C\x0D\x0E-\x1F\x7F-\x9F]/g

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function fail(path: string, message: string): never {
  throw new ValidationError(`${path}: ${message}`)
}

/** Strip control characters and trim; enforce max length. Empty strings are rejected unless allowEmpty. */
function cleanString(value: unknown, path: string, maxLength: number, allowEmpty = false): string {
  if (typeof value !== 'string') fail(path, 'must be a string')
  const cleaned = value.replace(CONTROL_CHARS, '').trim()
  if (!allowEmpty && cleaned.length === 0) fail(path, 'must not be empty')
  if (cleaned.length > maxLength) fail(path, `must be at most ${maxLength} characters`)
  return cleaned
}

function rejectUnknownKeys(value: Record<string, unknown>, allowed: readonly string[], path: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) fail(path, `unknown key "${key.slice(0, 64)}"`)
  }
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], path: string): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    fail(path, `must be one of ${allowed.join(', ')}`)
  }
  return value as T
}

// ---------------------------------------------------------------------------
// swarm-archive / timeline-change-set / v1
// ---------------------------------------------------------------------------

export const TIMELINE_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/
const YEAR_MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/
const MAX_CHANGES = 100
const MAX_REASON_LENGTH = 1000

export const TIMELINE_RELATION_TYPES = [
  'grew-out-of',
  'same-format',
  'partnered-with',
  'funded-by',
  'run-by',
  'continued-as',
] as const
type TimelineRelationType = typeof TIMELINE_RELATION_TYPES[number]

export const TIMELINE_CHANGE_OPS = [
  'edit-initiative',
  'add-initiative',
  'add-relation',
  'delete-relation',
  'change-relation',
] as const
type TimelineChangeOp = typeof TIMELINE_CHANGE_OPS[number]

const INITIATIVE_KINDS = ['initiative', 'partnership', 'meetup', 'proposal'] as const
const INITIATIVE_THREADS = ['sessions', 'education', 'governance', 'operations', 'singularitynet', 'network'] as const
const INITIATIVE_STATUSES = ['active', 'archived'] as const
const INITIATIVE_RECORDS = ['documented', 'pending', 'on-request', 'internal'] as const

const INITIATIVE_FIELD_KEYS = [
  'title', 'short', 'summary', 'kind', 'thread', 'areas', 'start', 'end',
  'approx', 'status', 'records', 'funding', 'links',
] as const

function timelineId(value: unknown, path: string): string {
  if (typeof value !== 'string' || !TIMELINE_ID_PATTERN.test(value)) {
    fail(path, 'must match ^[a-z0-9][a-z0-9-]{0,63}$')
  }
  return value
}

function yearMonth(value: unknown, path: string): string {
  if (typeof value !== 'string' || !YEAR_MONTH_PATTERN.test(value)) fail(path, 'must be YYYY-MM')
  return value
}

function httpUrl(value: unknown, path: string): string {
  const cleaned = cleanString(value, path, 500)
  let parsed: URL
  try {
    parsed = new URL(cleaned)
  } catch {
    fail(path, 'must be an absolute http(s) URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') fail(path, 'must use http or https')
  if (!parsed.hostname) fail(path, 'must include a host')
  return cleaned
}

function validateInitiativeField(key: string, value: unknown, path: string): unknown {
  switch (key) {
    case 'title':
      return cleanString(value, path, 200)
    case 'short':
      return cleanString(value, path, 80)
    case 'summary':
      return cleanString(value, path, 2000)
    case 'funding':
      return cleanString(value, path, 300, true)
    case 'kind':
      return oneOf(value, INITIATIVE_KINDS, path)
    case 'thread':
      return oneOf(value, INITIATIVE_THREADS, path)
    case 'status':
      return oneOf(value, INITIATIVE_STATUSES, path)
    case 'records':
      return oneOf(value, INITIATIVE_RECORDS, path)
    case 'start':
      return yearMonth(value, path)
    case 'end':
      return value === null ? null : yearMonth(value, path)
    case 'approx':
      if (typeof value !== 'boolean') fail(path, 'must be a boolean')
      return value
    case 'areas': {
      if (!Array.isArray(value)) fail(path, 'must be an array')
      if (value.length > 10) fail(path, 'must have at most 10 items')
      return value.map((item, index) => timelineId(item, `${path}[${index}]`))
    }
    case 'links': {
      if (!Array.isArray(value)) fail(path, 'must be an array')
      if (value.length > 20) fail(path, 'must have at most 20 items')
      return value.map((item, index) => {
        const itemPath = `${path}[${index}]`
        if (!isPlainObject(item)) fail(itemPath, 'must be an object')
        rejectUnknownKeys(item, ['label', 'url'], itemPath)
        return {
          label: cleanString(item.label, `${itemPath}.label`, 120),
          url: httpUrl(item.url, `${itemPath}.url`),
        }
      })
    }
    default:
      return fail(path, `unknown field "${key.slice(0, 64)}"`)
  }
}

function validateInitiativeFields(value: unknown, path: string): Record<string, unknown> {
  if (!isPlainObject(value)) fail(path, 'must be an object')
  rejectUnknownKeys(value, INITIATIVE_FIELD_KEYS, path)
  const keys = Object.keys(value)
  if (keys.length === 0) fail(path, 'must contain at least one field')
  const result: Record<string, unknown> = {}
  for (const key of INITIATIVE_FIELD_KEYS) {
    if (key in value) result[key] = validateInitiativeField(key, value[key], `${path}.${key}`)
  }
  return result
}

function validateReason(change: Record<string, unknown>, path: string, out: Record<string, unknown>): void {
  if (change.reason === undefined || change.reason === null) return
  const reason = cleanString(change.reason, `${path}.reason`, MAX_REASON_LENGTH, true)
  if (reason.length > 0) out.reason = reason
}

function validateTimelineChange(change: unknown, path: string): Record<string, unknown> {
  if (!isPlainObject(change)) fail(path, 'must be an object')
  const op: TimelineChangeOp = oneOf(change.op, TIMELINE_CHANGE_OPS, `${path}.op`)
  const out: Record<string, unknown> = { op }

  switch (op) {
    case 'edit-initiative':
      rejectUnknownKeys(change, ['op', 'id', 'fields', 'reason'], path)
      out.id = timelineId(change.id, `${path}.id`)
      out.fields = validateInitiativeFields(change.fields, `${path}.fields`)
      break
    case 'add-initiative':
      rejectUnknownKeys(change, ['op', 'fields', 'reason'], path)
      out.fields = validateInitiativeFields(change.fields, `${path}.fields`)
      break
    case 'add-relation':
    case 'change-relation': {
      rejectUnknownKeys(change, ['op', 'from', 'to', 'type', 'reason'], path)
      out.from = timelineId(change.from, `${path}.from`)
      out.to = timelineId(change.to, `${path}.to`)
      const type: TimelineRelationType = oneOf(change.type, TIMELINE_RELATION_TYPES, `${path}.type`)
      out.type = type
      break
    }
    case 'delete-relation':
      rejectUnknownKeys(change, ['op', 'from', 'to', 'reason'], path)
      out.from = timelineId(change.from, `${path}.from`)
      out.to = timelineId(change.to, `${path}.to`)
      break
  }

  validateReason(change, path, out)
  return out
}

const swarmArchiveTimelineChangeSetV1: SubmissionSchema = {
  source: 'swarm-archive',
  kind: 'timeline-change-set',
  schemaVersion: 1,
  description: 'Proposed edits to the Swarm Archive initiatives timeline (target = snapshot YYYY-MM).',
  validate: ({ payload, target }) => {
    const normalisedTarget = yearMonth(target, 'target')
    if (!isPlainObject(payload)) fail('payload', 'must be an object')
    rejectUnknownKeys(payload, ['changes'], 'payload')
    const { changes } = payload
    if (!Array.isArray(changes)) fail('payload.changes', 'must be an array')
    if (changes.length < 1 || changes.length > MAX_CHANGES) {
      fail('payload.changes', `must contain between 1 and ${MAX_CHANGES} changes`)
    }
    return {
      target: normalisedTarget,
      payload: {
        changes: changes.map((change, index) => validateTimelineChange(change, `payload.changes[${index}]`)),
      },
    }
  },
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

const REGISTERED_SCHEMAS: readonly SubmissionSchema[] = [swarmArchiveTimelineChangeSetV1]

function registryKey(source: string, kind: string, schemaVersion: number): string {
  return `${source}|${kind}|${schemaVersion}`
}

const SCHEMA_REGISTRY = new Map<string, SubmissionSchema>(
  REGISTERED_SCHEMAS.map((schema) => [registryKey(schema.source, schema.kind, schema.schemaVersion), schema])
)

export function getSubmissionSchema(source: string, kind: string, schemaVersion: number): SubmissionSchema | null {
  return SCHEMA_REGISTRY.get(registryKey(source, kind, schemaVersion)) ?? null
}

export function listSubmissionSchemas(): Array<Pick<SubmissionSchema, 'source' | 'kind' | 'schemaVersion' | 'description'>> {
  return REGISTERED_SCHEMAS.map(({ source, kind, schemaVersion, description }) => ({ source, kind, schemaVersion, description }))
}
