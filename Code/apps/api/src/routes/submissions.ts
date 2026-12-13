import { createHash, timingSafeEqual } from 'crypto'
import { NextFunction, Response, Router } from 'express'
import {
  authMiddleware,
  AuthenticatedRequest,
  hasRole,
  optionalAuthMiddleware,
} from '../middleware/auth.js'
import { ApplicationError, ValidationError } from '../middleware/error-handler.js'
import { sanitizeString, sanitizeUUID } from '../middleware/validation.js'
import { verifyCaptcha } from '../services/captcha.js'
import { getSubmissionSchema, SUBMISSION_PAYLOAD_MAX_BYTES } from '../services/submission-schemas.js'
import {
  createSubmission,
  deleteSubmission,
  getSubmissionFacets,
  isSubmissionStatus,
  listSubmissions,
  resolveSubmitterName,
  sanitizeSearchText,
  SUBMISSION_LIST_DEFAULT_LIMIT,
  SUBMISSION_LIST_MAX_LIMIT,
  SUBMISSION_STATUSES,
  updateSubmissionReview,
  type SubmissionListFilters,
} from '../services/submissions.js'

const router: ReturnType<typeof Router> = Router()

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/
const NOTE_MAX_LENGTH = 2000
const CONTACT_MAX_LENGTH = 200
const TARGET_MAX_LENGTH = 200
const REVIEWER_NOTE_MAX_LENGTH = 2000
const CAPTCHA_TOKEN_MAX_LENGTH = 4096
const POST_BODY_KEYS = ['source', 'kind', 'schemaVersion', 'target', 'payload', 'note', 'contact', 'captchaToken']

interface SubmissionAccessRequest extends AuthenticatedRequest {
  submissionsMachineAccess?: boolean
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function slug(value: unknown, field: string): string {
  if (typeof value !== 'string' || !SLUG_PATTERN.test(value)) {
    throw new ValidationError(`${field} must match ^[a-z0-9][a-z0-9-]{0,63}$`)
  }
  return value
}

/** Optional free text: undefined/null/empty -> null; otherwise sanitised and length-capped. */
function optionalText(value: unknown, field: string, maxLength: number): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw new ValidationError(`${field} must be a string`)
  if (value.trim().length === 0) return null
  const cleaned = sanitizeString(value, maxLength)
  if (cleaned === null) throw new ValidationError(`${field} must be at most ${maxLength} characters`)
  return cleaned
}

function firstQueryValue(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0]
  return undefined
}

// --- Machine key access -----------------------------------------------------

const BEARER_PATTERN = /^Bearer\s+(\S+)$/i

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest()
}

/** Timing-safe check of the Authorization bearer against SUBMISSIONS_API_KEY. Disabled when unset. */
export function matchesSubmissionsApiKey(authorization: string | undefined): boolean {
  const expected = process.env.SUBMISSIONS_API_KEY?.trim()
  if (!expected || !authorization) return false
  const match = BEARER_PATTERN.exec(authorization.trim())
  const provided = match?.[1]
  if (!provided) return false
  // Hash both sides so the comparison is constant-length regardless of input length.
  return timingSafeEqual(sha256(provided), sha256(expected))
}

/** Admin session OR (read-only) machine key. */
function requireReadAccess(req: SubmissionAccessRequest, res: Response, next: NextFunction): void {
  if (matchesSubmissionsApiKey(req.headers.authorization)) {
    req.submissionsMachineAccess = true
    next()
    return
  }
  void authMiddleware(req, res, (err?: unknown) => {
    if (err) {
      next(err)
      return
    }
    if (!hasRole(req, 'admin')) {
      next(new ApplicationError('Admin access required', 403, 'FORBIDDEN'))
      return
    }
    next()
  })
}

/** Admin session only (writes). */
function requireAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  void authMiddleware(req, res, (err?: unknown) => {
    if (err) {
      next(err)
      return
    }
    if (!hasRole(req, 'admin')) {
      next(new ApplicationError('Admin access required', 403, 'FORBIDDEN'))
      return
    }
    next()
  })
}

// --- POST /api/submissions (public) ------------------------------------------

router.post('/', optionalAuthMiddleware, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const body: unknown = req.body
    if (!isPlainObject(body)) throw new ValidationError('Request body must be a JSON object')
    for (const key of Object.keys(body)) {
      if (!POST_BODY_KEYS.includes(key)) throw new ValidationError(`Unknown field "${key.slice(0, 64)}"`)
    }

    const source = slug(body.source, 'source')
    const kind = slug(body.kind, 'kind')
    const schemaVersion = body.schemaVersion
    if (typeof schemaVersion !== 'number' || !Number.isInteger(schemaVersion) || schemaVersion < 1 || schemaVersion > 1000) {
      throw new ValidationError('schemaVersion must be a positive integer')
    }

    const schema = getSubmissionSchema(source, kind, schemaVersion)
    if (!schema) {
      throw new ValidationError(`Unsupported submission type ${source}/${kind} v${schemaVersion}`)
    }

    if (body.payload === undefined) throw new ValidationError('payload is required')
    const rawTarget = body.target === undefined || body.target === null
      ? null
      : optionalText(body.target, 'target', TARGET_MAX_LENGTH)
    const note = optionalText(body.note, 'note', NOTE_MAX_LENGTH)
    const contact = optionalText(body.contact, 'contact', CONTACT_MAX_LENGTH)

    const captchaToken = body.captchaToken
    if (captchaToken !== undefined && captchaToken !== null &&
      (typeof captchaToken !== 'string' || captchaToken.length > CAPTCHA_TOKEN_MAX_LENGTH)) {
      throw new ValidationError('captchaToken must be a string')
    }

    // Validate before spending a captcha round trip on malformed input.
    const validated = schema.validate({ payload: body.payload, target: rawTarget })
    if (Buffer.byteLength(JSON.stringify(validated.payload), 'utf8') > SUBMISSION_PAYLOAD_MAX_BYTES) {
      throw new ApplicationError('payload is too large', 413, 'PAYLOAD_TOO_LARGE')
    }

    await verifyCaptcha(typeof captchaToken === 'string' && captchaToken ? captchaToken : undefined, req.ip)

    let submitterUserId: string | null = null
    let submitterName: string | null = null
    if (req.userId) {
      submitterUserId = req.userId
      submitterName = await resolveSubmitterName(req.userId, req.userEmail)
    }

    const created = await createSubmission({
      source,
      kind,
      schemaVersion,
      target: validated.target,
      payload: validated.payload,
      note,
      contact,
      submitterUserId,
      submitterName,
    })

    res.status(201).json(created)
  } catch (err) {
    next(err)
  }
})

// --- GET /api/submissions/facets (admin or key) ------------------------------

router.get('/facets', requireReadAccess, async (_req: SubmissionAccessRequest, res: Response, next: NextFunction) => {
  try {
    res.json(await getSubmissionFacets())
  } catch (err) {
    next(err)
  }
})

// --- GET /api/submissions (admin or key) -------------------------------------

function parseDateBound(raw: string | undefined, field: string, endOfDay: boolean): string | undefined {
  if (raw === undefined || raw === '') return undefined
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(raw)
  const isoDateTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/.test(raw)
  if (!dateOnly && !isoDateTime) throw new ValidationError(`${field} must be an ISO date (YYYY-MM-DD) or date-time`)
  const value = dateOnly ? `${raw}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z` : raw
  const time = Date.parse(value)
  if (Number.isNaN(time)) throw new ValidationError(`${field} is not a valid date`)
  return new Date(time).toISOString()
}

function parseListFilters(query: Record<string, unknown>): SubmissionListFilters {
  const source = firstQueryValue(query.source)
  const kind = firstQueryValue(query.kind)
  const status = firstQueryValue(query.status)
  const target = firstQueryValue(query.target)
  const q = firstQueryValue(query.q)
  const pageRaw = firstQueryValue(query.page)
  const limitRaw = firstQueryValue(query.limit)

  const filters: SubmissionListFilters = {
    page: 1,
    limit: SUBMISSION_LIST_DEFAULT_LIMIT,
  }

  if (source) filters.source = slug(source, 'source')
  if (kind) filters.kind = slug(kind, 'kind')
  if (status) {
    if (!isSubmissionStatus(status)) throw new ValidationError(`status must be one of ${SUBMISSION_STATUSES.join(', ')}`)
    filters.status = status
  }
  if (target) {
    const cleanTarget = sanitizeString(target, TARGET_MAX_LENGTH)
    if (!cleanTarget) throw new ValidationError(`target must be at most ${TARGET_MAX_LENGTH} characters`)
    filters.target = cleanTarget
  }
  if (q) {
    const cleanQ = sanitizeSearchText(q)
    if (cleanQ) filters.q = cleanQ
  }
  filters.from = parseDateBound(firstQueryValue(query.from), 'from', false)
  filters.to = parseDateBound(firstQueryValue(query.to), 'to', true)
  if (filters.from && filters.to && filters.from > filters.to) throw new ValidationError('from must not be after to')

  if (pageRaw !== undefined) {
    const page = Number(pageRaw)
    if (!Number.isInteger(page) || page < 1 || page > 100000) throw new ValidationError('page must be a positive integer')
    filters.page = page
  }
  if (limitRaw !== undefined) {
    const limit = Number(limitRaw)
    if (!Number.isInteger(limit) || limit < 1) throw new ValidationError('limit must be a positive integer')
    filters.limit = Math.min(limit, SUBMISSION_LIST_MAX_LIMIT)
  }
  return filters
}

router.get('/', requireReadAccess, async (req: SubmissionAccessRequest, res: Response, next: NextFunction) => {
  try {
    const filters = parseListFilters(req.query as Record<string, unknown>)
    const { items, total } = await listSubmissions(filters)
    res.json({ items, total, page: filters.page, limit: filters.limit })
  } catch (err) {
    next(err)
  }
})

// --- PATCH /api/submissions/:id (admin) --------------------------------------

router.patch('/:id', requireAdmin, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const id = sanitizeUUID(req.params.id)
    if (!id) throw new ValidationError('Invalid submission id')

    const body: unknown = req.body
    if (!isPlainObject(body)) throw new ValidationError('Request body must be a JSON object')
    for (const key of Object.keys(body)) {
      if (key !== 'status' && key !== 'reviewerNote') throw new ValidationError(`Unknown field "${key.slice(0, 64)}"`)
    }

    const update: { status?: (typeof SUBMISSION_STATUSES)[number]; reviewerNote?: string | null } = {}
    if (body.status !== undefined) {
      if (!isSubmissionStatus(body.status)) throw new ValidationError(`status must be one of ${SUBMISSION_STATUSES.join(', ')}`)
      update.status = body.status
    }
    if (body.reviewerNote !== undefined) {
      update.reviewerNote = optionalText(body.reviewerNote, 'reviewerNote', REVIEWER_NOTE_MAX_LENGTH)
    }
    if (update.status === undefined && update.reviewerNote === undefined) {
      throw new ValidationError('Provide status or reviewerNote')
    }

    const item = await updateSubmissionReview(id, update, req.userId)
    if (!item) throw new ApplicationError('Submission not found', 404, 'NOT_FOUND')
    res.json({ item })
  } catch (err) {
    next(err)
  }
})

// --- DELETE /api/submissions/:id (admin) -------------------------------------

router.delete('/:id', requireAdmin, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const id = sanitizeUUID(req.params.id)
    if (!id) throw new ValidationError('Invalid submission id')
    const deleted = await deleteSubmission(id)
    if (!deleted) throw new ApplicationError('Submission not found', 404, 'NOT_FOUND')
    res.json({ success: true })
  } catch (err) {
    next(err)
  }
})

export default router
