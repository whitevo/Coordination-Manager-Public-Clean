import { createHash } from 'node:crypto'
import type { MatchResult } from './rule-engine.js'

export const IMAGE_SPAM_GROUP_ID = 'a0420000-0000-4000-8000-000000000001'
export const IMAGE_SPAM_GROUP_NAME = 'Cross-channel image spam'
export const IMAGE_SPAM_EXPLANATION = 'Identical image posted across multiple channels within 60 seconds.'
export const IMAGE_SPAM_WINDOW_MS = 60_000
const IMAGE_RETENTION_MS = IMAGE_SPAM_WINDOW_MS * 2
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const MAX_TRACKED_IMAGES = 10_000
const MAX_DOWNLOADS = 4
const MAX_WAITING_DOWNLOADS = 200
const DOWNLOAD_TIMEOUT_MS = 5_000

export function imageSpamMatch(timeoutSeconds: number, timeout: boolean, hashes: string[] = []): MatchResult {
  return {
    rule: {
      id: null,
      groupId: IMAGE_SPAM_GROUP_ID,
      groupName: IMAGE_SPAM_GROUP_NAME,
      regex: /(?:)/,
      originalPattern: 'Byte-identical images in multiple channels within 60 seconds',
      actionDeleteMessage: true,
      actionTimeoutMember: timeout,
      actionTimeoutDuration: timeoutSeconds,
      actionBanMember: false,
    },
    matchedText: hashes.length
      ? `${IMAGE_SPAM_EXPLANATION} SHA-256: ${hashes.join(', ')}`
      : 'Duplicate image inspection',
    sourceType: 'embed',
    content: IMAGE_SPAM_EXPLANATION,
  }
}

export interface ImageAttachment {
  id: string
  url: string
  size: number
  contentType: string | null
  name: string | null
  width: number | null
  height: number | null
}

export function isImageAttachment(attachment: ImageAttachment): boolean {
  return attachment.contentType?.startsWith('image/') === true ||
    (attachment.width !== null && attachment.height !== null) ||
    /\.(?:png|jpe?g|gif|webp|avif|bmp|tiff?)$/i.test(attachment.name || '')
}

export function needsImageSpamTimeout(timeoutUntil: number | null | undefined, durationSeconds: number, now = Date.now()): boolean {
  return (timeoutUntil ?? 0) < now + durationSeconds * 1000
}

export class DiscordImageHasher {
  private active = 0
  private waiting = new Set<() => void>()

  async hash(attachment: ImageAttachment): Promise<string> {
    const url = new URL(attachment.url)
    if (url.protocol !== 'https:' || url.port || url.username || url.password ||
      !['cdn.discordapp.com', 'media.discordapp.net'].includes(url.hostname) ||
      !/^\/attachments\/\d+\/\d+\//.test(url.pathname)) {
      throw new Error('Image URL is not a Discord attachment CDN URL')
    }
    if (!Number.isFinite(attachment.size) || attachment.size <= 0 || attachment.size > MAX_IMAGE_BYTES) {
      throw new Error('Image must be between 1 byte and 10 MiB')
    }

    const signal = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)
    if (this.active >= MAX_DOWNLOADS) {
      if (this.waiting.size >= MAX_WAITING_DOWNLOADS) throw new Error('Image download queue is full')
      await new Promise<void>((resolve, reject) => {
        const resume = () => {
          signal.removeEventListener('abort', abort)
          resolve()
        }
        const abort = () => {
          this.waiting.delete(resume)
          reject(new Error('Image download queue timed out'))
        }
        this.waiting.add(resume)
        signal.addEventListener('abort', abort, { once: true })
      })
    } else {
      this.active += 1
    }

    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
    try {
      const response = await fetch(url, { signal, redirect: 'error' })
      reader = response.body?.getReader()
      if (!response.ok) throw new Error(`Image download failed with HTTP ${response.status}`)
      if (!response.headers.get('content-type')?.toLowerCase().startsWith('image/')) {
        throw new Error('Discord attachment response is not an image')
      }
      if (Number(response.headers.get('content-length')) > MAX_IMAGE_BYTES) {
        throw new Error('Image response exceeds 10 MiB')
      }
      if (!reader) throw new Error('Image response has no body')
      const hash = createHash('sha256')
      let bytes = 0
      while (true) {
        const chunk = await reader.read()
        if (chunk.done) break
        bytes += chunk.value.byteLength
        if (bytes > MAX_IMAGE_BYTES) throw new Error('Image response exceeds 10 MiB')
        hash.update(chunk.value)
      }
      if (bytes === 0) throw new Error('Image response is empty')
      return hash.digest('hex')
    } finally {
      try {
        if (reader) await reader.cancel()
      } finally {
        const next = this.waiting.values().next().value
        if (next) {
          this.waiting.delete(next)
          next()
        } else {
          this.active -= 1
        }
      }
    }
  }
}

export interface ImagePost {
  guildId: string
  userId: string
  channelId: string
  messageId: string
  timestamp: number
}

interface TrackedImage<T> {
  post: T
  claimed: boolean
}

export interface ImageSpamIncident<T> {
  posts: T[]
  hashes: string[]
  timeout: boolean
}

export class ImageSpamTracker<T extends ImagePost> {
  private images = new Map<string, TrackedImage<T>[]>()
  private timeouts = new Map<string, number>()
  private claimedPosts = new Map<string, number>()
  private count = 0

  prune(now = Date.now()): void {
    for (const [key, entries] of this.images) {
      const recent = entries.filter(entry => now - entry.post.timestamp <= IMAGE_RETENTION_MS)
      this.count -= entries.length - recent.length
      if (recent.length) this.images.set(key, recent)
      else this.images.delete(key)
    }
    for (const [key, timestamp] of this.timeouts) {
      if (now - timestamp > IMAGE_SPAM_WINDOW_MS) this.timeouts.delete(key)
    }
    for (const [key, timestamp] of this.claimedPosts) {
      if (now - timestamp > IMAGE_RETENTION_MS) this.claimedPosts.delete(key)
    }
  }

  clearGuild(guildId: string): void {
    for (const [key, entries] of this.images) {
      if (key.startsWith(`${guildId}:`)) {
        this.count -= entries.length
        this.images.delete(key)
      }
    }
    for (const key of this.timeouts.keys()) {
      if (key.startsWith(`${guildId}:`)) this.timeouts.delete(key)
    }
    for (const key of this.claimedPosts.keys()) {
      if (key.startsWith(`${guildId}:`)) this.claimedPosts.delete(key)
    }
  }

  record(post: T, hashes: string[], now = Date.now()): ImageSpamIncident<T> | null {
    this.prune(now)
    if (!Number.isFinite(post.timestamp) || post.timestamp > now ||
      now - post.timestamp > IMAGE_RETENTION_MS) return null
    const uniqueHashes = [...new Set(hashes)]
    const userKey = `${post.guildId}:${post.userId}`
    const additions = uniqueHashes.filter(hash =>
      !this.images.get(`${userKey}:${hash}`)?.some(entry => entry.post.messageId === post.messageId))
    if (this.count + additions.length > MAX_TRACKED_IMAGES) {
      throw new Error('Image spam tracking capacity exceeded')
    }
    const matchedHashes: string[] = []
    const posts = new Map<string, T>()
    for (const hash of uniqueHashes) {
      const key = `${userKey}:${hash}`
      const entries = this.images.get(key) || []
      if (!entries.some(entry => entry.post.messageId === post.messageId)) {
        entries.push({ post, claimed: false })
        this.count += 1
        this.images.set(key, entries)
      }
      const candidates = entries.filter(entry =>
        Math.abs(entry.post.timestamp - post.timestamp) <= IMAGE_SPAM_WINDOW_MS)
      const latestTimestamp = Math.max(...candidates.map(entry => entry.post.timestamp))
      const matching = candidates.filter(entry =>
        latestTimestamp - entry.post.timestamp <= IMAGE_SPAM_WINDOW_MS)
      if (new Set(matching.map(entry => entry.post.channelId)).size < 2) continue
      matchedHashes.push(hash)
      for (const entry of matching) {
        if (!entry.claimed) {
          const postKey = `${userKey}:${entry.post.messageId}`
          if (!this.claimedPosts.has(postKey)) {
            posts.set(entry.post.messageId, entry.post)
            this.claimedPosts.set(postKey, now)
          }
          entry.claimed = true
        }
      }
    }
    if (!posts.size) return null
    const timeout = !this.timeouts.has(userKey)
    if (timeout) this.timeouts.set(userKey, now)
    return { posts: [...posts.values()], hashes: matchedHashes, timeout }
  }
}
