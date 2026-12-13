import type express from 'express'
import type { CorsOptions } from 'cors'

/**
 * Per-route CORS allowance for public data submissions.
 *
 * External sites (for example the Swarm Archive static site) post to
 * POST /api/submissions from their own origin. Their origins come from
 * SUBMISSION_ALLOWED_ORIGINS and are allowed ONLY for that route and method
 * (plus its preflight). Every other route keeps the global allowlist.
 */

export const SUBMISSIONS_PATH = '/api/submissions'

/** Parse a comma-separated origin list. Drops wildcards, paths, and malformed values. */
export function parseOriginList(raw: string | undefined): string[] {
  if (!raw) return []
  const origins: string[] = []
  for (const part of raw.split(',')) {
    const candidate = part.trim().replace(/\/+$/, '')
    if (!candidate || candidate.includes('*')) continue
    try {
      const parsed = new URL(candidate)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue
      // Only bare origins are accepted (no path, query, or credentials).
      if (parsed.origin !== candidate) continue
      if (!origins.includes(parsed.origin)) origins.push(parsed.origin)
    } catch {
      // ignore malformed entry
    }
  }
  return origins
}

function requestPath(req: express.Request): string {
  const url = req.originalUrl || req.url || ''
  const queryIndex = url.indexOf('?')
  const path = queryIndex >= 0 ? url.slice(0, queryIndex) : url
  return path.length > 1 ? path.replace(/\/+$/, '') : path
}

/** True for POST /api/submissions and its CORS preflight. */
export function isSubmissionCorsRequest(req: express.Request): boolean {
  if (requestPath(req) !== SUBMISSIONS_PATH) return false
  const method = (req.method || '').toUpperCase()
  if (method === 'POST') return true
  if (method === 'OPTIONS') {
    const requested = req.headers['access-control-request-method']
    return typeof requested === 'string' && requested.toUpperCase() === 'POST'
  }
  return false
}

interface CorsDelegateOptions {
  allowedOrigins: readonly string[]
  submissionAllowedOrigins: readonly string[]
  onBlockedOrigin?: (origin: string) => void
}

type CorsDelegateCallback = (err: Error | null, options?: CorsOptions) => void

/**
 * Build the global CORS options delegate. Origins in the main allowlist get the
 * normal credentialed policy everywhere. Submission-only origins get a narrow
 * policy (POST, no credentials) on POST /api/submissions and nothing elsewhere.
 */
export function createCorsOptionsDelegate({
  allowedOrigins,
  submissionAllowedOrigins,
  onBlockedOrigin,
}: CorsDelegateOptions): (req: express.Request, callback: CorsDelegateCallback) => void {
  const baseOptions: CorsOptions = {
    origin: (origin, callback) => {
      // Allow requests with no origin (e.g., mobile apps, curl, health checks)
      if (!origin) return callback(null, true)
      if (allowedOrigins.includes(origin)) return callback(null, true)
      onBlockedOrigin?.(origin.replace(/[\r\n]/g, ''))
      callback(null, false)
    },
    credentials: true,
    maxAge: 86400, // Cache preflight OPTIONS responses for 24 hours
    exposedHeaders: ['X-RateLimit-Warn'], // Allow frontend to read soft-limit warning
  }

  const submissionOptions: CorsOptions = {
    origin: true, // reflect: only reached after the origin matched the submission allowlist
    credentials: false,
    methods: ['POST'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    maxAge: 86400,
    exposedHeaders: ['X-RateLimit-Warn', 'RateLimit-Limit', 'RateLimit-Remaining', 'RateLimit-Reset'],
  }

  return (req, callback) => {
    const origin = req.headers.origin
    if (
      typeof origin === 'string' &&
      !allowedOrigins.includes(origin) &&
      submissionAllowedOrigins.includes(origin) &&
      isSubmissionCorsRequest(req)
    ) {
      return callback(null, submissionOptions)
    }
    callback(null, baseOptions)
  }
}
