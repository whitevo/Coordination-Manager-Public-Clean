import { useEffect, useRef } from 'react'
import { apiClient } from '../lib/api-client'
import { getSessionCacheValue, setSessionCacheValue } from '../lib/session-data-cache'
import { normalizeMailboxTags } from '../pages/mailbox-tags'
import {
  MAILBOX_FILTERS_STATE_KEY_PREFIX,
  MAILBOX_PRIMARY_FILTER_KEY_PREFIX,
  readMailboxFilterState,
  readMailboxPrimaryFilterId,
  resolveEffectiveTagModes,
} from '../pages/mailbox-filters'
import { isMailboxMessageJunk } from '../pages/mailbox-page-helpers'
import { isMessageVisible, type MailboxSortableMessage } from '../pages/mailbox-sort'

const IDLE_MS = 5_000
const REFRESH_MS = 3 * 60_000
const FIRST_PAGE_SIZE = 30
const NEXT_CHUNK_SIZE = 15
const MAX_SCAN_MESSAGES = 180

interface CachedMessage extends MailboxSortableMessage {
  id: string
  account_id: string
  from_email: string | null
  account: { identity_group: string } | null
  [key: string]: unknown
}

function readMessages(value: unknown): CachedMessage[] {
  if (!Array.isArray(value)) throw new Error('Invalid mailbox message list')
  return value.map((message: unknown) => {
    if (!message || typeof message !== 'object' || !('id' in message) || typeof message.id !== 'string'
      || !('account_id' in message) || typeof message.account_id !== 'string'
      || !('is_read' in message) || typeof message.is_read !== 'boolean'
      || !('is_archived' in message) || typeof message.is_archived !== 'boolean'
      || !('has_attachments' in message) || typeof message.has_attachments !== 'boolean'
      || !('is_provider_trashed' in message) || typeof message.is_provider_trashed !== 'boolean'
      || !('is_provider_junk' in message) || typeof message.is_provider_junk !== 'boolean'
      || !('is_provider_sent' in message) || typeof message.is_provider_sent !== 'boolean') {
      throw new Error('Invalid mailbox message')
    }
    const tagIds = 'user_tag_ids' in message ? message.user_tag_ids : undefined
    return {
      ...message,
      id: message.id,
      account_id: message.account_id,
      is_read: message.is_read,
      is_archived: message.is_archived,
      has_attachments: message.has_attachments,
      is_provider_trashed: message.is_provider_trashed,
      is_provider_junk: message.is_provider_junk,
      is_provider_sent: message.is_provider_sent,
      received_at: 'received_at' in message && typeof message.received_at === 'string' ? message.received_at : null,
      from_email: 'from_email' in message && typeof message.from_email === 'string' ? message.from_email : null,
      account: 'account' in message && message.account && typeof message.account === 'object'
        && 'identity_group' in message.account && typeof message.account.identity_group === 'string'
        ? { ...message.account, identity_group: message.account.identity_group }
        : null,
      user_tag_ids: Array.isArray(tagIds) ? tagIds.filter((id): id is string => typeof id === 'string') : [],
    }
  })
}

function hasVisibleMessage(messages: CachedMessage[], userId: string): boolean {
  const tags = getSessionCacheValue<Array<{ id: string }>>(`mailbox:tags:${userId}`) ?? []
  const tagIds = tags.map(tag => tag.id)
  const state = readMailboxFilterState(`${MAILBOX_FILTERS_STATE_KEY_PREFIX}${userId}`, tagIds)
  const primaryId = readMailboxPrimaryFilterId(
    `${MAILBOX_PRIMARY_FILTER_KEY_PREFIX}${userId}`, state.filters.map(filter => filter.id)
  )
  const modes = resolveEffectiveTagModes(primaryId ? { ...state, activeFilterId: primaryId } : state, tagIds)
  let excludedAccounts: string[] = []
  let excludedGroups: string[] = []
  let junkEntries: string[] = []
  try {
    const additional: unknown = JSON.parse(localStorage.getItem(`mailbox:additional-filters:v1:${userId}`) || '{}')
    if (additional && typeof additional === 'object') {
      if ('excludedAccountIds' in additional && Array.isArray(additional.excludedAccountIds)) {
        excludedAccounts = additional.excludedAccountIds.filter((id): id is string => typeof id === 'string')
      }
      if ('excludedGroups' in additional && Array.isArray(additional.excludedGroups)) {
        excludedGroups = additional.excludedGroups.filter((id): id is string => typeof id === 'string')
      }
    }
    const junk: unknown = JSON.parse(localStorage.getItem(`mailbox:junk-domains:v1:${userId}`) || '[]')
    if (Array.isArray(junk)) junkEntries = junk.filter((entry): entry is string => typeof entry === 'string')
  } catch (error) {
    console.warn('[Mailbox] Could not read cached inbox preferences:', error)
  }
  const junk = new Set(junkEntries.map(entry => entry.trim().toLowerCase()))
  return messages.some(message =>
    !excludedAccounts.includes(message.account_id)
    && (!message.account?.identity_group || !excludedGroups.includes(message.account.identity_group))
    && isMessageVisible(message, modes, candidate => isMailboxMessageJunk(candidate, junk))
  )
}

export function useMailboxPrewarm(userId: string | undefined, enabled: boolean, pathname: string): void {
  const activityRef = useRef<(() => void) | null>(null)
  const eligible = enabled && pathname !== '/mailbox'

  useEffect(() => {
    activityRef.current?.()
  }, [pathname])

  useEffect(() => {
    if (!eligible || !userId) return

    let disposed = false
    let running = false
    let stage = 0
    let nextCycleAt = 0
    let lastActivityAt = Date.now()
    let timer: ReturnType<typeof setTimeout> | undefined
    let idleCallback: number | undefined
    let controller: AbortController | undefined
    let firstPage: CachedMessage[] = []
    let total = 0
    let hasMatch = false
    let syncInProgress = false
    const accountsKey = `mailbox:accounts:${userId}`
    const messagesKey = `mailbox:messages:${userId}`
    const tagsKey = `mailbox:tags:${userId}`

    const schedule = () => {
      if (disposed || running || timer !== undefined || document.visibilityState !== 'visible') return
      const delay = Math.max(0, lastActivityAt + IDLE_MS - Date.now(), nextCycleAt - Date.now())
      timer = setTimeout(() => {
        timer = undefined
        const run = () => { idleCallback = undefined; void runStage() }
        if (typeof window.requestIdleCallback === 'function') {
          idleCallback = window.requestIdleCallback(run)
        } else {
          run()
        }
      }, delay)
    }

    const runStage = async () => {
      if (disposed || document.visibilityState !== 'visible') return
      if (Date.now() - lastActivityAt < IDLE_MS || Date.now() < nextCycleAt) {
        schedule()
        return
      }
      running = true
      const current = new AbortController()
      controller = current
      try {
        if (stage === 1) {
          const { data } = await apiClient.get<{ accounts: unknown }>('/api/mailbox/accounts', { signal: current.signal })
          if (!Array.isArray(data.accounts)) throw new Error('Invalid mailbox account list')
          if (!current.signal.aborted && !disposed) {
            syncInProgress = data.accounts.some((account: unknown) =>
              !!account && typeof account === 'object' && 'status' in account && account.status === 'syncing'
            )
            setSessionCacheValue(accountsKey, data.accounts)
          }
        } else if (stage === 2) {
          const { data } = await apiClient.get<{ tags: unknown }>('/api/mailbox/preferences/tags', { signal: current.signal })
          const tags = normalizeMailboxTags(data.tags)
          if (!current.signal.aborted && !disposed) setSessionCacheValue(tagsKey, tags)
        } else if (stage === 0) {
          const { data } = await apiClient.get<{ messages: unknown; total: number }>('/api/mailbox/messages', {
            params: { page: 1, limit: FIRST_PAGE_SIZE, includeArchived: true },
            signal: current.signal,
          })
          const page = readMessages(data.messages)
          if (!Number.isFinite(data.total) || data.total < 0) throw new Error('Invalid mailbox message total')
          if (!current.signal.aborted && !disposed) {
            const previous = getSessionCacheValue<CachedMessage[]>(messagesKey) ?? []
            const byId = new Map(previous.map(message => [message.id, message]))
            for (const message of page) byId.set(message.id, message)
            firstPage = page
            total = data.total
            hasMatch = false
            setSessionCacheValue(messagesKey, Array.from(byId.values()))
          }
        } else if (stage === 3) {
          hasMatch = hasVisibleMessage(firstPage, userId)
          if (!hasMatch && firstPage.length >= FIRST_PAGE_SIZE
            && firstPage.length < total && firstPage.length < MAX_SCAN_MESSAGES) {
            const offset = firstPage.length
            const { data } = await apiClient.get<{ messages: unknown }>('/api/mailbox/messages', {
              params: { offset, limit: NEXT_CHUNK_SIZE, includeArchived: true },
              signal: current.signal,
            })
            const page = readMessages(data.messages)
            if (!current.signal.aborted && !disposed) {
              const byId = new Map((getSessionCacheValue<CachedMessage[]>(messagesKey) ?? []).map(message => [message.id, message]))
              for (const message of page) byId.set(message.id, message)
              firstPage = [...firstPage, ...page]
              hasMatch = page.length === 0 || hasVisibleMessage(page, userId)
              setSessionCacheValue(messagesKey, Array.from(byId.values()))
            }
          }
        } else if (stage === 4) {
          await import('../pages/MailboxPage')
        }
        if (!current.signal.aborted && !disposed) {
          lastActivityAt = Date.now()
          if (stage !== 3 || hasMatch || firstPage.length < FIRST_PAGE_SIZE
            || firstPage.length >= total || firstPage.length >= MAX_SCAN_MESSAGES) stage += 1
          if (stage > 4) {
            stage = 0
            nextCycleAt = Date.now() + (syncInProgress ? 15_000 : REFRESH_MS)
          }
        }
      } catch (error) {
        if (!current.signal.aborted && !disposed) {
          console.warn('[Mailbox] Background preparation failed:', error)
          if (stage === 0) {
            firstPage = []
            total = 0
          }
          lastActivityAt = Date.now()
          stage += 1
          if (stage > 4) {
            stage = 0
            nextCycleAt = Date.now() + REFRESH_MS
          }
        }
      } finally {
        running = false
        controller = undefined
        schedule()
      }
    }

    const onActivity = () => {
      lastActivityAt = Date.now()
      controller?.abort()
      if (idleCallback !== undefined && typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(idleCallback)
        idleCallback = undefined
      }
      schedule()
    }
    const events = ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll', 'focusin', 'popstate'] as const
    activityRef.current = onActivity
    for (const event of events) window.addEventListener(event, onActivity, { passive: true, capture: true })
    document.addEventListener('visibilitychange', onActivity)
    schedule()
    return () => {
      disposed = true
      activityRef.current = null
      controller?.abort()
      clearTimeout(timer)
      if (idleCallback !== undefined && typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(idleCallback)
      for (const event of events) window.removeEventListener(event, onActivity, { capture: true })
      document.removeEventListener('visibilitychange', onActivity)
    }
  }, [eligible, userId])
}
