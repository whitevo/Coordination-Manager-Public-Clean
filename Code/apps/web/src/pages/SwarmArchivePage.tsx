import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { format } from 'date-fns'
import { Archive, ChevronDown, ChevronRight, Copy, Loader2, RefreshCw, Search, Table as TableIcon, X } from 'lucide-react'
import { useAuth } from '../contexts/AuthContext'
import { useToast } from '../components/Toast'
import { Button, CategoryTag, Disclosure, IconButton, StatusBadge } from '../components/ui'
import type { StatusTone } from '../lib/design-tokens'
import {
  EMPTY_SUBMISSION_FILTERS,
  SUBMISSION_STATUSES,
  TIMELINE_CHANGE_LABEL,
  asText,
  changeRowSearchText,
  changeRowsToTable,
  fetchAllSubmissions,
  flattenChangeRows,
  isSubmissionStatus,
  submissionsToJson,
  updateSubmissionStatus,
  type ChangeRow,
  type SubmissionItem,
  type SubmissionStatus,
} from '../lib/submissions'

const SOURCE = 'swarm-archive'
const KIND = 'timeline-change-set'
const SEARCH_DEBOUNCE_MS = 200

const STATUS_TONE: Record<SubmissionStatus, StatusTone> = {
  new: 'info',
  reviewed: 'pending',
  accepted: 'success',
  rejected: 'error',
}

const STATUS_LABEL: Record<SubmissionStatus, string> = {
  new: 'New',
  reviewed: 'Reviewed',
  accepted: 'Accepted',
  rejected: 'Rejected',
}

const FIELD_CLASS =
  'w-full rounded-lg border border-border bg-background px-3 py-1.5 text-sm text-foreground ' +
  'focus:outline-hidden focus:ring-2 focus:ring-ring'

function readErrorMessage(err: unknown, fallback: string): string {
  if (typeof err === 'object' && err !== null && 'response' in err) {
    const data = (err as { response?: { data?: { message?: unknown; error?: unknown } } }).response?.data
    if (typeof data?.message === 'string' && data.message) return data.message
    if (typeof data?.error === 'string' && data.error) return data.error
  }
  return fallback
}

function formatCreated(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : format(date, 'yyyy-MM-dd HH:mm')
}

function formatValue(value: unknown): string {
  if (Array.isArray(value)) {
    return value
      .map((entry) => {
        if (typeof entry === 'object' && entry !== null && 'url' in entry) {
          const link = entry as { label?: unknown; url?: unknown }
          return `${asText(link.label)} (${asText(link.url)})`
        }
        return asText(entry)
      })
      .join(', ')
  }
  return asText(value) || '(empty)'
}

/** Which initiative (or relation) a row is about. */
function RowSubject({ row }: { row: ChangeRow }) {
  if (row.op === 'add-initiative') {
    const title = row.fields.find(([key]) => key === 'title')?.[1]
    return <span className="font-medium">{asText(title) || 'Untitled'}</span>
  }
  if (row.to) {
    return (
      <span className="font-mono text-xs">
        {row.idOrFrom} <span className="text-muted-foreground">-&gt;</span> {row.to}
      </span>
    )
  }
  return <span className="font-mono text-xs">{row.idOrFrom}</span>
}

/** What the change asks for: the field values, or the relation type. */
function RowDetails({ row }: { row: ChangeRow }) {
  if (row.fields.length > 0) {
    return (
      <dl className="space-y-0.5">
        {row.fields.map(([key, value]) => (
          <div key={key} className="break-words">
            <dt className="inline text-muted-foreground">{key}: </dt>
            <dd className="inline">{formatValue(value)}</dd>
          </div>
        ))}
      </dl>
    )
  }
  if (row.type) return <span>Type: {row.type}</span>
  return <span className="text-muted-foreground">-</span>
}

interface ReviewEditorProps {
  item: SubmissionItem
  changeCount: number
  onSaved: (item: SubmissionItem) => void
  onSavingChange: (delta: number) => void
  batchSaving: boolean
}

function ReviewEditor({ item, changeCount, onSaved, onSavingChange, batchSaving }: ReviewEditorProps) {
  const { showToast } = useToast()
  const [status, setStatus] = useState<SubmissionStatus>(isSubmissionStatus(item.status) ? item.status : 'new')
  const [note, setNote] = useState(item.reviewerNote ?? '')
  const [saving, setSaving] = useState(false)
  const dirty = status !== item.status || note.trim() !== (item.reviewerNote ?? '')

  const save = async () => {
    setSaving(true)
    onSavingChange(1)
    try {
      const updated = await updateSubmissionStatus(item.id, { status, reviewerNote: note.trim() ? note.trim() : null })
      onSaved(updated)
      showToast('Review saved', 'success')
    } catch (err) {
      showToast(readErrorMessage(err, 'Failed to save the review'), 'error')
    } finally {
      setSaving(false)
      onSavingChange(-1)
    }
  }

  return (
    <div className="space-y-2">
      <h4 className="text-sm font-semibold text-foreground">Review</h4>
      {changeCount > 1 && (
        <p className="text-xs text-muted-foreground">
          This change was sent in one save with {changeCount - 1} other change{changeCount === 2 ? '' : 's'}; the review applies to all of them.
        </p>
      )}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <label className="flex flex-col gap-1 text-xs text-muted-foreground sm:w-40">
          Review status
          <select
            value={status}
            onChange={(event) => { if (isSubmissionStatus(event.target.value)) setStatus(event.target.value) }}
            className={FIELD_CLASS}
            disabled={saving || batchSaving}
          >
            {SUBMISSION_STATUSES.map((value) => (
              <option key={value} value={value}>{STATUS_LABEL[value]}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-1 flex-col gap-1 text-xs text-muted-foreground">
          Reviewer note (optional)
          <textarea
            value={note}
            onChange={(event) => setNote(event.target.value)}
            maxLength={2000}
            rows={2}
            className={FIELD_CLASS}
            disabled={saving || batchSaving}
          />
        </label>
        <Button intent="primary" size="compact" loading={saving} disabled={!dirty || batchSaving} onClick={() => { void save() }}>
          Save review
        </Button>
      </div>
      {item.reviewedAt && (
        <p className="text-xs text-muted-foreground">Last reviewed {formatCreated(item.reviewedAt)}</p>
      )}
    </div>
  )
}

export default function SwarmArchivePage() {
  const navigate = useNavigate()
  const { user } = useAuth()
  const { showToast } = useToast()
  const isAdmin = user?.roles?.includes('admin') ?? false

  const [items, setItems] = useState<SubmissionItem[]>([])
  const [loaded, setLoaded] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState('')
  const [op, setOp] = useState('')
  const [searchDraft, setSearchDraft] = useState('')
  const [search, setSearch] = useState('')
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [batchStatus, setBatchStatus] = useState<SubmissionStatus>('reviewed')
  const [batchSaving, setBatchSaving] = useState(false)
  const [reviewSaving, setReviewSaving] = useState(0)
  const [copying, setCopying] = useState<'json' | 'table' | null>(null)
  const requestSeq = useRef(0)

  useEffect(() => {
    if (!isAdmin) navigate('/settings?tab=profile')
  }, [isAdmin, navigate])

  useEffect(() => {
    const handle = setTimeout(() => setSearch(searchDraft.trim().toLowerCase()), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(handle)
  }, [searchDraft])

  const load = useCallback(async () => {
    const seq = ++requestSeq.current
    setLoading(true)
    try {
      const all = await fetchAllSubmissions({ ...EMPTY_SUBMISSION_FILTERS, source: SOURCE, kind: KIND })
      if (seq !== requestSeq.current) return
      setItems(all)
      const loadedIds = new Set(all.map((item) => item.id))
      setSelected((prev) => new Set([...prev].filter((id) => loadedIds.has(id))))
      setError(null)
      setLoaded(true)
    } catch (err) {
      if (seq !== requestSeq.current) return
      // Keep any rows already shown; surface the error above them.
      setError(readErrorMessage(err, 'Failed to load change requests'))
    } finally {
      if (seq === requestSeq.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (isAdmin) void load()
  }, [isAdmin, load])

  const allRows = useMemo(() => flattenChangeRows(items), [items])
  const rows = useMemo(
    () => allRows.filter((row) =>
      (!status || row.submission.status === status) &&
      (!op || row.op === op) &&
      (!search || changeRowSearchText(row).includes(search))),
    [allRows, status, op, search],
  )
  const changeCount = useMemo(() => {
    const counts = new Map<string, number>()
    for (const row of allRows) counts.set(row.submission.id, (counts.get(row.submission.id) ?? 0) + 1)
    return counts
  }, [allRows])
  const statusCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const row of allRows) counts.set(row.submission.status, (counts.get(row.submission.status) ?? 0) + 1)
    return counts
  }, [allRows])
  const visibleIds = useMemo(() => new Set(rows.map((row) => row.submission.id)), [rows])
  const visibleSelectedCount = [...visibleIds].filter((id) => selected.has(id)).length
  const allVisibleSelected = visibleIds.size > 0 && visibleSelectedCount === visibleIds.size
  const selectedChangeCount = allRows.filter((row) => selected.has(row.submission.id)).length
  const hiddenSelectedCount = [...selected].filter((id) => !visibleIds.has(id)).length

  const hasFilters = Boolean(status || op || searchDraft)
  const resetFilters = () => {
    setStatus('')
    setOp('')
    setSearchDraft('')
  }

  const toggleExpanded = (key: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const handleSaved = (updated: SubmissionItem) => {
    setItems((prev) => prev.map((item) => (item.id === updated.id ? updated : item)))
  }

  const toggleSelection = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleAllVisible = () => {
    setSelected((prev) => {
      const next = new Set(prev)
      for (const id of visibleIds) {
        if (allVisibleSelected) next.delete(id)
        else next.add(id)
      }
      return next
    })
  }

  const saveSelected = async () => {
    setBatchSaving(true)
    const ids = [...selected]
    let updatedCount = 0
    let firstError: string | null = null
    try {
      for (const id of ids) {
        try {
          const updated = await updateSubmissionStatus(id, { status: batchStatus })
          handleSaved(updated)
          setSelected((prev) => {
            const next = new Set(prev)
            next.delete(id)
            return next
          })
          updatedCount += 1
        } catch (err) {
          firstError ??= readErrorMessage(err, 'Failed to update a request')
          if (typeof err === 'object' && err !== null && 'response' in err &&
            (err as { response?: { status?: number } }).response?.status === 429) break
        }
      }
      const remaining = ids.length - updatedCount
      if (remaining > 0) {
        showToast(`Updated ${updatedCount} of ${ids.length} requests. ${remaining} remain selected. ${firstError}`, 'error')
      } else {
        showToast(`Updated ${updatedCount} request${updatedCount === 1 ? '' : 's'}`, 'success')
      }
    } finally {
      setBatchSaving(false)
    }
  }

  // Copy takes every change of the selected requests, including changes hidden by filters,
  // matching how status updates apply to whole requests.
  const copyAs = async (mode: 'json' | 'table') => {
    setCopying(mode)
    try {
      const selectedRows = allRows.filter((row) => selected.has(row.submission.id))
      const text = mode === 'table'
        ? changeRowsToTable(selectedRows)
        : submissionsToJson(items.filter((item) => selected.has(item.id)))
      await navigator.clipboard.writeText(text)
      showToast(`Copied ${selectedRows.length} change${selectedRows.length === 1 ? '' : 's'} as ${mode === 'json' ? 'JSON' : 'a table'}`, 'success')
    } catch {
      showToast('Copy failed. Check clipboard permissions and try again.', 'error')
    } finally {
      setCopying(null)
    }
  }

  if (!isAdmin) return null

  const apiBase = (import.meta.env.VITE_API_URL as string | undefined) || ''

  return (
    <div className="container mx-auto max-w-7xl px-4 py-8">
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <Archive className="h-7 w-7 text-primary" />
        <h1 className="text-2xl font-bold">Swarm Archive</h1>
        <span className="text-sm text-muted-foreground">
          ({rows.length === allRows.length ? `${allRows.length} changes` : `${rows.length} of ${allRows.length} changes`})
        </span>
        <IconButton label="Refresh" className="ml-auto" icon={<RefreshCw />} loading={loading} disabled={batchSaving} onClick={() => { void load() }} />
      </div>

      <p className="mb-4 text-sm text-muted-foreground">
        Changes people asked for on the Swarm Archive timeline, one row per change. Each save on the site is stored as
        one request, so a review applies to every change that was sent with it.
      </p>

      <section aria-label="Filters" className="mb-4 grid grid-cols-1 gap-3 rounded-lg border border-border bg-card p-3 sm:grid-cols-3">
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Status
          <select value={status} onChange={(event) => setStatus(event.target.value)} className={FIELD_CLASS}>
            <option value="">All statuses</option>
            {SUBMISSION_STATUSES.map((value) => (
              <option key={value} value={value}>{STATUS_LABEL[value]} ({statusCounts.get(value) ?? 0})</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Change
          <select value={op} onChange={(event) => setOp(event.target.value)} className={FIELD_CLASS}>
            <option value="">All changes</option>
            {Object.entries(TIMELINE_CHANGE_LABEL).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Search
          <span className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input
              type="search"
              value={searchDraft}
              onChange={(event) => setSearchDraft(event.target.value)}
              placeholder="Initiative, value, reason, contact"
              maxLength={100}
              className={`${FIELD_CLASS} pl-8`}
            />
          </span>
        </label>
        {hasFilters && (
          <div className="sm:col-span-3">
            <Button emphasis="ghost" size="compact" icon={<X className="h-4 w-4" />} onClick={resetFilters}>
              Clear filters
            </Button>
          </div>
        )}
      </section>

      <section aria-label="Batch review" className="mb-3 rounded-lg border border-border bg-card p-3">
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            Status for selected requests
            <select value={batchStatus} onChange={(event) => {
              if (isSubmissionStatus(event.target.value)) setBatchStatus(event.target.value)
            }} className={FIELD_CLASS} disabled={batchSaving}>
              {SUBMISSION_STATUSES.map((value) => (
                <option key={value} value={value}>{STATUS_LABEL[value]}</option>
              ))}
            </select>
          </label>
          <Button intent="primary" size="compact" loading={batchSaving}
            disabled={selected.size === 0 || loading || reviewSaving > 0}
            onClick={() => { void saveSelected() }}>
            Update selected statuses
          </Button>
          <Button emphasis="ghost" size="compact" disabled={selected.size === 0 || batchSaving}
            onClick={() => setSelected(new Set())}>
            Clear selection
          </Button>
          <span className="text-sm text-muted-foreground" aria-live="polite">
            {selected.size} request{selected.size === 1 ? '' : 's'} selected ({selectedChangeCount} change{selectedChangeCount === 1 ? '' : 's'})
            {hiddenSelectedCount > 0 && `; ${hiddenSelectedCount} selected request${hiddenSelectedCount === 1 ? ' is' : 's are'} hidden by filters`}
          </span>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          Selecting a change selects its whole request. Updates apply to every change in that request, including changes hidden by filters.
          Select all affects shown rows; selections remain when filters change.
        </p>
      </section>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <span className="text-sm text-muted-foreground">Copy uses the selected requests, with all their changes</span>
        <div className="flex flex-wrap gap-2 sm:ml-auto">
          <Button
            emphasis="outline"
            size="compact"
            icon={<TableIcon className="h-4 w-4" />}
            loading={copying === 'table'}
            disabled={copying !== null || selected.size === 0}
            onClick={() => { void copyAs('table') }}
          >
            Copy as table
          </Button>
          <Button
            emphasis="outline"
            size="compact"
            icon={<Copy className="h-4 w-4" />}
            loading={copying === 'json'}
            disabled={copying !== null || selected.size === 0}
            onClick={() => { void copyAs('json') }}
          >
            Copy as JSON
          </Button>
        </div>
      </div>

      {error && (
        <p role="alert" className="mb-3 rounded-lg border border-danger-muted bg-danger-subtle p-3 text-sm text-danger">{error}</p>
      )}

      {!loaded && loading && (
        <div className="flex items-center justify-center py-20" role="status">
          <Loader2 className="h-8 w-8 animate-spin text-muted-foreground motion-reduce:[animation-duration:2s]" />
          <span className="sr-only">Loading change requests</span>
        </div>
      )}

      {loaded && rows.length === 0 && !error && (
        <p className="rounded-lg border border-border bg-card p-6 text-center text-sm text-muted-foreground">
          {hasFilters ? 'No changes match these filters.' : 'No change requests yet.'}
        </p>
      )}

      {rows.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-border bg-card">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Requested timeline changes</caption>
            <thead className="text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="p-2">
                  <input type="checkbox" aria-label="Select all shown rows" checked={allVisibleSelected}
                    ref={(element) => { if (element) element.indeterminate = visibleSelectedCount > 0 && !allVisibleSelected }}
                    onChange={toggleAllVisible} disabled={batchSaving}
                    className="h-4 w-4 accent-primary" />
                </th>
                <th scope="col" className="p-2"><span className="sr-only">Expand</span></th>
                <th scope="col" className="whitespace-nowrap p-2">Sent</th>
                <th scope="col" className="p-2">Change</th>
                <th scope="col" className="p-2">Initiative</th>
                <th scope="col" className="p-2">Details</th>
                <th scope="col" className="hidden p-2 md:table-cell">Reason</th>
                <th scope="col" className="hidden p-2 lg:table-cell">Contact</th>
                <th scope="col" className="p-2">Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const isOpen = expanded.has(row.key)
                const rowStatus = isSubmissionStatus(row.submission.status) ? row.submission.status : null
                return (
                  <Fragment key={row.key}>
                    <tr className="border-t border-border align-top text-foreground">
                      <td className="p-2">
                        <input type="checkbox" aria-label={`Select change ${row.idOrFrom || row.op}`}
                          checked={selected.has(row.submission.id)} onChange={() => toggleSelection(row.submission.id)}
                          disabled={batchSaving} className="h-4 w-4 accent-primary" />
                      </td>
                      <td className="p-1">
                        <IconButton
                          size="micro"
                          label={isOpen ? 'Hide review' : 'Show review'}
                          aria-expanded={isOpen}
                          onClick={() => toggleExpanded(row.key)}
                          icon={isOpen ? <ChevronDown /> : <ChevronRight />}
                        />
                      </td>
                      <td className="whitespace-nowrap p-2">
                        <time dateTime={row.submission.createdAt}>{formatCreated(row.submission.createdAt)}</time>
                      </td>
                      <td className="whitespace-nowrap p-2"><CategoryTag>{TIMELINE_CHANGE_LABEL[row.op] ?? row.op}</CategoryTag></td>
                      <td className="p-2"><RowSubject row={row} /></td>
                      <td className="max-w-md p-2 text-xs"><RowDetails row={row} /></td>
                      <td className="hidden max-w-xs whitespace-pre-wrap break-words p-2 text-xs text-muted-foreground md:table-cell">{row.reason}</td>
                      <td className="hidden max-w-[12rem] break-words p-2 text-xs lg:table-cell">{row.submission.contact ?? ''}</td>
                      <td className="p-2">
                        {rowStatus
                          ? <StatusBadge tone={STATUS_TONE[rowStatus]}>{STATUS_LABEL[rowStatus]}</StatusBadge>
                          : <StatusBadge tone="neutral">{row.submission.status}</StatusBadge>}
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="bg-muted/40">
                        <td colSpan={9} className="space-y-3 p-3">
                          <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-xs sm:grid-cols-2">
                            <div><dt className="inline text-muted-foreground">Request: </dt><dd className="inline font-mono break-all">{row.submission.id}</dd></div>
                            <div><dt className="inline text-muted-foreground">Snapshot: </dt><dd className="inline">{row.submission.target ?? '-'}</dd></div>
                            {row.reason && <div className="sm:col-span-2 md:hidden"><dt className="inline text-muted-foreground">Reason: </dt><dd className="inline whitespace-pre-wrap break-words">{row.reason}</dd></div>}
                            {row.submission.contact && <div className="lg:hidden"><dt className="inline text-muted-foreground">Contact: </dt><dd className="inline break-all">{row.submission.contact}</dd></div>}
                          </dl>
                          <ReviewEditor
                            key={`${row.submission.id}:${row.submission.status}:${row.submission.reviewerNote ?? ''}`}
                            item={row.submission}
                            changeCount={changeCount.get(row.submission.id) ?? 1}
                            onSaved={handleSaved}
                            onSavingChange={(delta) => setReviewSaving((count) => count + delta)}
                            batchSaving={batchSaving}
                          />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      <Disclosure title="API access" size="standard" className="mt-8" headingLevel={2}>
        <div className="space-y-2 px-2 pb-2 text-sm text-muted-foreground">
          <p>
            Scripts can read the requests without a browser session. Send the server key configured in
            <code className="mx-1 rounded bg-muted px-1 text-xs text-foreground">SUBMISSIONS_API_KEY</code>
            as a bearer token. Key access is read-only and disabled while the variable is unset.
          </p>
          <pre className="overflow-x-auto rounded-lg border border-border bg-muted p-3 text-xs text-foreground">{`GET ${apiBase}/api/submissions?source=${SOURCE}&kind=${KIND}&status=new&limit=200
Authorization: Bearer <SUBMISSIONS_API_KEY>`}</pre>
          <p>
            Query filters: source, kind, status, target, q, from, to (YYYY-MM-DD or ISO date-time), page, limit (max 200).
            The response is <code className="rounded bg-muted px-1 text-xs text-foreground">{'{ items, total, page, limit }'}</code>.
          </p>
        </div>
      </Disclosure>
    </div>
  )
}
