import rateLimit, { ipKeyGenerator } from 'express-rate-limit'
import type express from 'express'

type LimiterMethod = 'use' | 'get' | 'post'

interface LimiterMount {
  method: LimiterMethod
  path: string
}

interface LimiterDefinition {
  windowMs: number
  max: number
  message: { error: string }
  mounts: LimiterMount[]
}

interface RegisterRateLimitersOptions {
  app: express.Express
  skipLocalhost: (req: express.Request) => boolean
}

function getSocketAddress(req: express.Request): string | null {
  const socketAddress = req.socket?.remoteAddress
  if (typeof socketAddress === 'string' && socketAddress.length > 0) {
    return socketAddress
  }

  return null
}

/**
 * Per-client rate-limit key.
 *
 * Behind Railway the TCP peer (req.socket.remoteAddress) is the edge proxy, so
 * keying on it would put every user in one shared bucket. When Express trusts
 * the proxy (production: `trust proxy` = 1), req.ip is the client address the
 * proxy appended to X-Forwarded-For; earlier, client-supplied entries are
 * ignored, so it cannot be spoofed. Without a trusted proxy (local dev) the
 * socket address is the real client. ipKeyGenerator groups IPv6 by /56.
 */
export function getRateLimitKey(req: express.Request): string {
  const trustsProxy = Boolean(req.app?.get?.('trust proxy'))
  if (trustsProxy && req.ip) return ipKeyGenerator(req.ip)
  return getSocketAddress(req) ?? ipKeyGenerator(req.ip ?? '')
}

const stripLineBreaks = (value: string): string => value.replace(/[\r\n]+/g, ' ').slice(0, 200)

/** Security signal for a limit hit: limiter label, client key, method and path (no query, headers, or body). */
export function logRateLimitHit(label: string, req: express.Request): void {
  console.warn(`[rate-limit] ${stripLineBreaks(label)} key=${stripLineBreaks(getRateLimitKey(req))} ${req.method} ${stripLineBreaks(req.path)}`)
}

function applyLimiter(app: express.Express, limiter: ReturnType<typeof rateLimit>, mount: LimiterMount): void {
  if (mount.method === 'use') app.use(mount.path, limiter)
  if (mount.method === 'get') app.get(mount.path, limiter)
  if (mount.method === 'post') app.post(mount.path, limiter)
}

function createLimiter(
  definition: Omit<LimiterDefinition, 'mounts'>,
  skipLocalhost: (req: express.Request) => boolean
): ReturnType<typeof rateLimit> {
  return rateLimit({
    windowMs: definition.windowMs,
    max: definition.max,
    skip: skipLocalhost,
    keyGenerator: getRateLimitKey,
    standardHeaders: true,
    legacyHeaders: false,
    message: definition.message,
    handler: (req, res, _next, options) => {
      logRateLimitHit(definition.message.error, req)
      res.status(options.statusCode).json(options.message)
    },
  })
}

export function registerRateLimiters({ app, skipLocalhost }: RegisterRateLimitersOptions): void {
  const globalLimiter = createLimiter(
    {
      windowMs: 15 * 60 * 1000,
      max: 1200,
      message: { error: 'Too many requests, please try again later.' },
    },
    (req) => skipLocalhost(req) || req.path === '/health'
  )
  app.use(globalLimiter)

  const healthCheckLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    // 3 visible tabs polling every 30s ~= 90 requests per 15 minutes.
    // Keep a small safety margin for retries and clock skew.
    max: 110,
    skip: skipLocalhost,
    keyGenerator: getRateLimitKey,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res) => {
      logRateLimitHit('health', req)
      const rateLimitState = (req as express.Request & {
        rateLimit?: { limit?: number; current?: number }
      }).rateLimit
      const limit = typeof rateLimitState?.limit === 'number' ? rateLimitState.limit : 110
      const used = typeof rateLimitState?.current === 'number' ? rateLimitState.current : limit

      // Health checks poll every 30 seconds => about 30 requests per tab per 15-minute window.
      const estimatedActiveTabs = Math.max(1, Math.ceil(used / 30))

      res.status(429).json({
        error: 'Health check rate limit reached.',
        message: `Your session hit the health-check limit (${used}/${limit} requests in 15 minutes). This is typically caused by about ${estimatedActiveTabs} active tabs polling concurrently.`,
        statusCode: 429,
      })
    },
  })
  app.use('/health', healthCheckLimiter)

  const authActions: Array<{ path: string; label: string }> = [
    { path: '/api/auth/guest', label: 'login' },
    { path: '/api/auth/wallet', label: 'wallet' },
    { path: '/api/auth/logout', label: 'logout' },
    { path: '/api/auth/account', label: 'account' },
  ]

  authActions.forEach(({ path, label }) => {
    const limiter = createLimiter(
      {
        windowMs: 15 * 60 * 1000,
        max: 120,
        message: { error: `Too many ${label} attempts. Please wait 15 minutes before trying again.` },
      },
      skipLocalhost
    )
    app.use(path, limiter)
  })

  const limiterDefinitions: LimiterDefinition[] = [
    {
      windowMs: 15 * 60 * 1000,
      max: 120,
      message: { error: 'Too many oversight requests. Please wait before trying again.' },
      mounts: [
        { method: 'use', path: '/api/oversight' },
        { method: 'get', path: '/api/admin/oversight/health-signals' },
        { method: 'get', path: '/api/admin/oversight/interaction-timeseries' },
      ],
    },
    {
      windowMs: 15 * 60 * 1000,
      max: 8,
      message: { error: 'Too many event reports. Please wait before trying again.' },
      mounts: [{ method: 'post', path: '/api/event-flags' }],
    },
    {
      windowMs: 15 * 60 * 1000,
      max: 240,
      message: { error: 'Too many requests, please try again later.' },
      mounts: [
        { method: 'use', path: '/api/auth/me' },
        { method: 'use', path: '/api/auth/profile' },
      ],
    },
    {
      windowMs: 60 * 60 * 1000,
      max: 20,
      message: { error: 'Too many key generation attempts.' },
      mounts: [{ method: 'use', path: '/api/discord/generate-key' }],
    },
    {
      windowMs: 15 * 60 * 1000,
      max: 80,
      message: { error: 'Too many announcement requests.' },
      mounts: [
        { method: 'use', path: '/api/announcements/send-now' },
        { method: 'post', path: '/api/announcements/schedules' },
        { method: 'post', path: '/api/announcements/schedules/:id/delete-messages' },
      ],
    },
    {
      windowMs: 15 * 60 * 1000,
      max: 800,
      message: { error: 'Too many announcement status requests.' },
      mounts: [{ method: 'get', path: '/api/announcements/schedules/*splat' }],
    },
    {
      windowMs: 15 * 60 * 1000,
      max: 240,
      message: { error: 'Too many requests, please try again later.' },
      mounts: [
        { method: 'use', path: '/api/feedback' },
        { method: 'use', path: '/api/ai-feedback' },
      ],
    },
    {
      // Public external data submissions (e.g. Swarm Archive timeline change sets). Each side-panel save
      // or relation removal on the site is its own submission, so one editing session can send many.
      windowMs: 60 * 60 * 1000,
      max: 100,
      message: { error: 'Too many submissions. Please wait an hour before submitting again.' },
      mounts: [{ method: 'post', path: '/api/submissions' }],
    },
    {
      windowMs: 15 * 60 * 1000,
      max: 240,
      message: { error: 'Too many submission review requests, please try again later.' },
      mounts: [
        { method: 'get', path: '/api/submissions' },
        { method: 'get', path: '/api/submissions/facets' },
      ],
    },
    {
      windowMs: 15 * 60 * 1000,
      max: 480,
      message: { error: 'Too many AI chat requests, please try again later.' },
      mounts: [{ method: 'use', path: '/api/ai-chat' }],
    },
    {
      windowMs: 15 * 60 * 1000,
      max: 120,
      message: { error: 'Too many email requests, please try again later.' },
      mounts: [
        { method: 'use', path: '/api/email-contacts' },
        { method: 'use', path: '/api/smtp-config' },
        { method: 'use', path: '/api/verified-emails' },
      ],
    },
    {
      windowMs: 60 * 60 * 1000,
      max: 20,
      message: { error: 'Too many SMTP test attempts. Please wait before trying again.' },
      mounts: [{ method: 'use', path: '/api/smtp-config/test' }],
    },
    {
      windowMs: 15 * 60 * 1000,
      max: 400,
      message: { error: 'Too many email send requests.' },
      mounts: [{ method: 'use', path: '/api/internal/send-email' }],
    },
    {
      windowMs: 15 * 60 * 1000,
      max: 60,
      message: { error: 'Too many Discord channel requests.' },
      mounts: [
        { method: 'post', path: '/api/discord/channels' },
        { method: 'post', path: '/api/discord/refresh-guilds' },
        { method: 'use', path: '/api/discord/events' },
      ],
    },
    {
      windowMs: 15 * 60 * 1000,
      max: 60,
      message: { error: 'Too many Guardian undo requests, please try again later.' },
      mounts: [
        { method: 'post', path: '/api/guardian/flagged/:id/unban' },
        { method: 'post', path: '/api/guardian/flagged/:id/untimeout' },
      ],
    },
    {
      windowMs: 60 * 60 * 1000,
      max: 20,
      message: { error: 'Too many invite generation requests. Please wait before trying again.' },
      mounts: [{ method: 'post', path: '/api/connections/invites' }],
    },
    {
      windowMs: 15 * 60 * 1000,
      max: 20,
      message: { error: 'Too many Zoom meeting creation requests. Please wait before trying again.' },
      mounts: [{ method: 'post', path: '/api/zoom/create-meeting' }],
    },
    {
      windowMs: 15 * 60 * 1000,
      max: 240,
      message: { error: 'Too many time-management requests, please try again later.' },
      mounts: [{ method: 'use', path: '/api/time-management' }],
    },
    {
      windowMs: 15 * 60 * 1000,
      max: 600,
      message: { error: 'Too many mailbox requests, please try again later.' },
      mounts: [{ method: 'use', path: '/api/mailbox' }],
    },
    {
      windowMs: 15 * 60 * 1000,
      max: 20,
      message: { error: 'Too many mailbox import/sync requests. Please wait before importing again.' },
      mounts: [{ method: 'post', path: '/api/mailbox/accounts/:id/sync' }],
    },
    {
      windowMs: 15 * 60 * 1000,
      max: 40,
      message: { error: 'Too many outgoing mailbox messages. Please wait before sending more.' },
      mounts: [{ method: 'post', path: '/api/mailbox/drafts/:id/send' }],
    },
    {
      windowMs: 15 * 60 * 1000,
      max: 60,
      message: { error: 'Too many automation run requests, please try again later.' },
      mounts: [
        { method: 'post', path: '/api/mailbox/rules/run' },
        { method: 'post', path: '/api/mailbox/messages/bulk-action' },
      ],
    },
    {
      windowMs: 15 * 60 * 1000,
      max: 30,
      message: { error: 'Too many AI draft requests, please try again later.' },
      mounts: [
        { method: 'post', path: '/api/mailbox/messages/:id/draft-suggestion' },
        { method: 'post', path: '/api/mailbox/messages/:id/time-item-description' },
        { method: 'post', path: '/api/mailbox/messages/:id/time-item-retry' },
      ],
    },
  ]

  limiterDefinitions.forEach((definition) => {
    const limiter = createLimiter(definition, skipLocalhost)
    definition.mounts.forEach((mount) => applyLimiter(app, limiter, mount))
  })
}
