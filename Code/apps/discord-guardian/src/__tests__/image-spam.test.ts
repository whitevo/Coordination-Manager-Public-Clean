import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DiscordImageHasher, ImageSpamTracker, isImageAttachment, needsImageSpamTimeout, IMAGE_SPAM_WINDOW_MS,
  MAX_IMAGE_BYTES, type ImageAttachment, type ImagePost,
  imageSpamMatch, IMAGE_SPAM_GROUP_ID, IMAGE_SPAM_GROUP_NAME, IMAGE_SPAM_EXPLANATION,
} from '../image-spam.js'

const NOW = 1_800_000_000_000
function post(messageId: string, channelId = 'channel-a', timestamp = NOW): ImagePost {
  return { guildId: 'guild-a', userId: 'user-a', channelId, messageId, timestamp }
}
function image(overrides: Partial<ImageAttachment> = {}): ImageAttachment {
  return {
    id: '123456789012345678',
    url: 'https://cdn.discordapp.com/attachments/123456789012345678/223456789012345678/picture.png',
    size: 3, contentType: 'image/png', name: 'picture.png', width: 1, height: 1,
    ...overrides,
  }
}

describe('cross-channel image spam tracking', () => {
  it('assigns the dedicated persisted group and explains the trigger without changing actions', () => {
    const match = imageSpamMatch(300, true, ['image-hash'])
    expect(match.rule).toMatchObject({
      id: null, groupId: IMAGE_SPAM_GROUP_ID, groupName: IMAGE_SPAM_GROUP_NAME,
      actionDeleteMessage: true, actionTimeoutMember: true, actionTimeoutDuration: 300, actionBanMember: false,
    })
    expect(match.matchedText).toBe(`${IMAGE_SPAM_EXPLANATION} SHA-256: image-hash`)
    expect(imageSpamMatch(300, false, ['image-hash']).rule.actionTimeoutMember).toBe(false)
    expect(imageSpamMatch(300, false).matchedText).toBe('Duplicate image inspection')
  })
  it('does not replace an existing longer timeout with a shorter image spam timeout', () => {
    expect(needsImageSpamTimeout(NOW + 600_000, 60, NOW)).toBe(false)
    expect(needsImageSpamTimeout(NOW + 60_000, 60, NOW)).toBe(false)
    expect(needsImageSpamTimeout(NOW + 30_000, 60, NOW)).toBe(true)
    expect(needsImageSpamTimeout(null, 60, NOW)).toBe(true)
  })
  it('requires two distinct channels and returns all matching posts, including the first', () => {
    const tracker = new ImageSpamTracker<ImagePost>()
    expect(tracker.record(post('1'), ['same'], NOW)).toBeNull()
    expect(tracker.record(post('2'), ['same'], NOW)).toBeNull()
    const incident = tracker.record(post('3', 'channel-b'), ['same'], NOW)
    expect(incident).toEqual({
      posts: [post('1'), post('2'), post('3', 'channel-b')],
      hashes: ['same'], timeout: true,
    })
  })

  it.each([59_999, 60_000, 60_001])('checks the exact rolling boundary at %s ms', offset => {
    const tracker = new ImageSpamTracker<ImagePost>()
    tracker.record(post('1'), ['same'], NOW)
    const incident = tracker.record(post('2', 'channel-b', NOW + offset), ['same'], NOW + offset)
    expect(incident !== null).toBe(offset <= IMAGE_SPAM_WINDOW_MS)
  })

  it('matches across a clock-minute boundary', () => {
    const tracker = new ImageSpamTracker<ImagePost>()
    tracker.record(post('1', 'channel-a', 119_000), ['same'], 119_000)
    expect(tracker.record(post('2', 'channel-b', 121_000), ['same'], 121_000)?.posts).toHaveLength(2)
  })

  it('uses posting timestamps despite download delays and out-of-order completion', () => {
    const tracker = new ImageSpamTracker<ImagePost>()
    tracker.record(post('2', 'channel-b', NOW + 59_000), ['same'], NOW + 64_000)
    expect(tracker.record(post('1'), ['same'], NOW + 65_000)?.posts).toHaveLength(2)
  })

  it('does not combine different users, guilds, or image bytes', () => {
    const tracker = new ImageSpamTracker<ImagePost>()
    tracker.record(post('1'), ['same'], NOW)
    expect(tracker.record({ ...post('2', 'channel-b'), userId: 'user-b' }, ['same'], NOW)).toBeNull()
    expect(tracker.record({ ...post('3', 'channel-b'), guildId: 'guild-b' }, ['same'], NOW)).toBeNull()
    expect(tracker.record(post('4', 'channel-b'), ['different'], NOW)).toBeNull()
  })

  it('does not count duplicate events or duplicate attachments as more posts', () => {
    const tracker = new ImageSpamTracker<ImagePost>()
    tracker.record(post('1'), ['same', 'same'], NOW)
    expect(tracker.record(post('1'), ['same'], NOW)).toBeNull()
    expect(tracker.record(post('2', 'channel-b'), ['same'], NOW)?.posts).toHaveLength(2)
    expect(tracker.record(post('2', 'channel-b'), ['same'], NOW)).toBeNull()
  })

  it('deletes later copies without claiming another timeout or already claimed messages', () => {
    const tracker = new ImageSpamTracker<ImagePost>()
    tracker.record(post('1'), ['same'], NOW)
    tracker.record(post('2', 'channel-b'), ['same'], NOW)
    expect(tracker.record(post('3', 'channel-c'), ['same'], NOW)).toEqual({
      posts: [post('3', 'channel-c')], hashes: ['same'], timeout: false,
    })
  })

  it('does not double-moderate a multi-image message when another image matches later', () => {
    const tracker = new ImageSpamTracker<ImagePost>()
    tracker.record(post('1'), ['a', 'b'], NOW)
    tracker.record(post('2', 'channel-b'), ['a'], NOW)
    expect(tracker.record(post('3', 'channel-c'), ['b'], NOW)?.posts).toEqual([post('3', 'channel-c')])
  })

  it('clears tracking when a server disables protection', () => {
    const tracker = new ImageSpamTracker<ImagePost>()
    tracker.record(post('1'), ['same'], NOW)
    tracker.clearGuild('guild-a')
    expect(tracker.record(post('2', 'channel-b'), ['same'], NOW)).toBeNull()
  })

  it('prunes old history and allows a new incident after the window', () => {
    const tracker = new ImageSpamTracker<ImagePost>()
    tracker.record(post('1'), ['same'], NOW)
    tracker.record(post('2', 'channel-b'), ['same'], NOW)
    const later = NOW + 120_001
    tracker.prune(later)
    expect(tracker.record(post('3', 'channel-a', later), ['same'], later)).toBeNull()
    expect(tracker.record(post('4', 'channel-b', later), ['same'], later)?.timeout).toBe(true)
  })

  it.each([Number.NaN, NOW + 1, NOW - 120_001])('rejects invalid/stale timestamp %s', timestamp => {
    expect(new ImageSpamTracker<ImagePost>().record(post('1', 'a', timestamp), ['same'], NOW)).toBeNull()
  })
})

describe('bounded Discord image hashing', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('recognizes image metadata or filename, but not a non-image attachment', () => {
    expect(isImageAttachment(image())).toBe(true)
    expect(isImageAttachment(image({ contentType: null, width: null, height: null }))).toBe(true)
    expect(isImageAttachment(image({ contentType: 'text/plain', name: 'a.txt', width: null, height: null }))).toBe(false)
  })

  it('hashes identical bytes identically despite differing attachment IDs and URLs', async () => {
    const fetchMock = vi.fn(async () => new Response('abc', { headers: { 'content-type': 'image/png' } }))
    vi.stubGlobal('fetch', fetchMock)
    const hasher = new DiscordImageHasher()
    const first = await hasher.hash(image())
    const second = await hasher.hash(image({
      id: '333456789012345678',
      url: 'https://media.discordapp.net/attachments/123456789012345678/333456789012345678/other.png',
    }))
    expect(first).toBe(createHash('sha256').update('abc').digest('hex'))
    expect(second).toBe(first)
    expect(fetchMock).toHaveBeenCalledWith(expect.any(URL), expect.objectContaining({ redirect: 'error' }))
  })

  it('does not match different bytes', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response('abc', { headers: { 'content-type': 'image/png' } }))
      .mockResolvedValueOnce(new Response('xyz', { headers: { 'content-type': 'image/png' } })))
    const hasher = new DiscordImageHasher()
    expect(await hasher.hash(image())).not.toBe(await hasher.hash(image()))
  })

  it.each([
    'https://example.com/attachments/123/456/a.png',
    'http://cdn.discordapp.com/attachments/123/456/a.png',
    'https://cdn.discordapp.com:8443/attachments/123/456/a.png',
    'https://user:pass@cdn.discordapp.com/attachments/123/456/a.png',
    'https://cdn.discordapp.com/not-an-attachment/a.png',
  ])('rejects non-attachment URL %s before fetching', async url => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await expect(new DiscordImageHasher().hash(image({ url }))).rejects.toThrow('Discord attachment CDN')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects oversized declared files and streamed responses', async () => {
    const hasher = new DiscordImageHasher()
    await expect(hasher.hash(image({ size: MAX_IMAGE_BYTES + 1 }))).rejects.toThrow('10 MiB')
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array(MAX_IMAGE_BYTES + 1), {
      headers: { 'content-type': 'image/png' },
    })))
    await expect(hasher.hash(image())).rejects.toThrow('exceeds 10 MiB')
  })

  it('accepts the exact 10 MiB limit', async () => {
    const bytes = new Uint8Array(MAX_IMAGE_BYTES)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(bytes, {
      headers: { 'content-type': 'image/png', 'content-length': String(MAX_IMAGE_BYTES) },
    })))
    expect(await new DiscordImageHasher().hash(image({ size: MAX_IMAGE_BYTES })))
      .toBe(createHash('sha256').update(bytes).digest('hex'))
  })

  it.each([
    [new Response('fail', { status: 429 }), 'HTTP 429'],
    [new Response('not image', { headers: { 'content-type': 'text/html' } }), 'not an image'],
    [new Response('', { headers: { 'content-type': 'image/png' } }), 'empty'],
    [new Response('x', { headers: { 'content-type': 'image/png', 'content-length': String(MAX_IMAGE_BYTES + 1) } }), 'exceeds 10 MiB'],
  ])('reports rejected HTTP/body responses', async (response, message) => {
    vi.stubGlobal('fetch', vi.fn(async () => response))
    await expect(new DiscordImageHasher().hash(image())).rejects.toThrow(message)
  })

  it('limits simultaneous downloads to four and releases slots after failures', async () => {
    const pending: Array<(response: Response) => void> = []
    const fetchMock = vi.fn(() => new Promise<Response>(resolve => pending.push(resolve)))
    vi.stubGlobal('fetch', fetchMock)
    const hasher = new DiscordImageHasher()
    const jobs = Array.from({ length: 5 }, () => hasher.hash(image()))
    expect(fetchMock).toHaveBeenCalledTimes(4)
    pending[0](new Response('fail', { status: 429 }))
    await expect(jobs[0]).rejects.toThrow('HTTP 429')
    expect(fetchMock).toHaveBeenCalledTimes(5)
    for (const resolve of pending.slice(1)) resolve(new Response('abc', { headers: { 'content-type': 'image/png' } }))
    expect(await Promise.all(jobs.slice(1))).toHaveLength(4)
  })

  it('enforces the five-second deadline for active and queued downloads', async () => {
    const controller = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal)
    vi.stubGlobal('fetch', vi.fn((_url: URL, options: { signal: AbortSignal }) =>
      new Promise<Response>((_resolve, reject) => {
        options.signal.addEventListener('abort', () => reject(new Error('Download aborted')), { once: true })
      })))
    try {
      const hasher = new DiscordImageHasher()
      const jobs = Array.from({ length: 5 }, () => hasher.hash(image()))
      const results = Promise.allSettled(jobs)
      expect(timeout).toHaveBeenCalledTimes(5)
      expect(timeout).toHaveBeenCalledWith(5_000)
      controller.abort()
      const settled = await results
      expect(settled.every(result => result.status === 'rejected')).toBe(true)
      expect(settled[4]).toMatchObject({ status: 'rejected', reason: expect.objectContaining({ message: 'Image download queue timed out' }) })
    } finally {
      timeout.mockRestore()
    }
  })
})
