// Pure helpers for moving the Thread Viewer to the next email after a removal, and for choosing
// which conversations to warm in the cache while the user reads.

export interface ThreadAdvanceRow {
  id: string
  thread_id?: string | null
  is_draft?: boolean
  is_read?: boolean
  is_provider_trashed?: boolean | null
}

export interface ThreadAdvanceAnchor {
  /** Ids of the rows rendered below the removed row(s) at the moment of removal, in display order. */
  afterIds: string[]
  /** Conversations the removal touched; reopening them would show the removed email again. */
  removedThreadIds: Set<string>
}

/** Captures what was below the removed rows so the viewer can advance to "the next email". */
export function buildThreadAdvanceAnchor(
  orderedRows: ThreadAdvanceRow[],
  removedIds: string[]
): ThreadAdvanceAnchor {
  const removed = new Set(removedIds)
  const removedThreadIds = new Set<string>()
  let firstRemovedIndex = -1
  orderedRows.forEach((row, index) => {
    if (!removed.has(row.id)) return
    if (firstRemovedIndex < 0) firstRemovedIndex = index
    if (row.thread_id) removedThreadIds.add(row.thread_id)
  })
  const afterIds = firstRemovedIndex < 0
    ? []
    : orderedRows.slice(firstRemovedIndex + 1).filter((row) => !removed.has(row.id)).map((row) => row.id)
  return { afterIds, removedThreadIds }
}

/**
 * Picks the email to open after a removal: the first eligible row that was below the removed one,
 * else the top eligible row. Rows from a conversation the removal touched are used only as a last resort.
 */
export function pickNextMessageAfterRemoval<T extends ThreadAdvanceRow>(
  eligibleRows: T[],
  anchor: ThreadAdvanceAnchor | null
): T | null {
  if (eligibleRows.length === 0) return null
  const removedThreadIds = anchor?.removedThreadIds ?? new Set<string>()
  const isFresh = (row: T) => !row.thread_id || !removedThreadIds.has(row.thread_id)
  const freshRows = eligibleRows.filter(isFresh)

  if (anchor && anchor.afterIds.length > 0) {
    const byId = new Map(freshRows.map((row) => [row.id, row]))
    for (const id of anchor.afterIds) {
      const row = byId.get(id)
      if (row) return row
    }
  }
  return freshRows[0] ?? eligibleRows[0] ?? null
}

/**
 * Message ids worth prefetching: rows directly below the open conversation first (the likely next
 * read, and what opens after a delete), then unread rows. One per conversation.
 */
export function selectThreadPrefetchCandidates(
  displayedRows: ThreadAdvanceRow[],
  openThreadId: string | null,
  limit: number
): string[] {
  if (limit <= 0) return []
  const openIndex = openThreadId
    ? displayedRows.findIndex((row) => row.thread_id === openThreadId)
    : -1
  const below = openIndex >= 0 ? displayedRows.slice(openIndex + 1) : displayedRows
  const unread = displayedRows.filter((row) => !row.is_read)

  const candidates: string[] = []
  const seenThreads = new Set<string>()
  for (const row of [...below, ...unread]) {
    const threadId = row.thread_id
    if (!threadId || row.is_draft || row.is_provider_trashed || threadId === openThreadId) continue
    if (seenThreads.has(threadId)) continue
    seenThreads.add(threadId)
    candidates.push(row.id)
    if (candidates.length >= limit) break
  }
  return candidates
}
