import { useState, useEffect, useCallback, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../contexts/AuthContext'
import { useAiAssistant } from '../contexts/AiAssistantContext'
import { canReplayFeedback, isReplayPath } from '../lib/ai-feedback-replay'
import { apiClient } from '../lib/api-client'
import { getPrimaryTimezone, formatDateInTimezone } from '../lib/timezone-data'
import SentimentGrid from '../components/SentimentGrid'
import { Button, IconButton, SegmentedControl, ToggleButton } from '../components/ui'
import {
  MessageSquare,
  Shield,
  Filter,
  Circle,
  CheckCircle2,
  XCircle,
  GitMerge,
  Code2,
  ArrowLeft,
  ArrowRight,
  UserCheck,
  ChevronDown,
  ChevronUp,
  Loader2,
  Bot,
  Sparkles,
  Reply,
  AlertTriangle,
  ClipboardCopy,
  Check,
  Trash2,
  Play,
} from 'lucide-react'

interface AiFeedbackItem {
  id: string
  user_id: string
  user_display_name: string | null
  user_email: string | null
  user_avatar_url: string | null
  user_prompt: string
  ai_answer: string
  sentiment_valence: number
  sentiment_trust: number
  feedback_text: string | null
  status: string
  merged_into_id: string | null
  admin_response: string | null
  source_path: string | null
  source_surface: string | null
  created_at: string
}

const STATUS_CONFIG: Record<string, { label: string; icon: typeof Circle; color: string }> = {
  open: { label: 'Open', icon: Circle, color: 'text-info' },
  moved_to_dev: { label: 'Moved to Dev', icon: Code2, color: 'text-warning' },
  affirmed: { label: 'Affirmed', icon: UserCheck, color: 'text-success' },
  resolved: { label: 'Resolved', icon: CheckCircle2, color: 'text-success' },
  dismissed: { label: 'Dismissed', icon: XCircle, color: 'text-muted-foreground' },
  merged: { label: 'Merged', icon: GitMerge, color: 'text-muted-foreground' },
}

const VALID_STATUSES = ['open', 'moved_to_dev', 'resolved', 'dismissed', 'affirmed', 'merged'] as const
const DEFAULT_STATUS_ORDER = ['open', 'moved_to_dev', 'affirmed', 'resolved', 'dismissed', 'merged']
const PAGE_SIZES = [5, 10, 25, 50]

interface MergeSource {
  id: string
  user_prompt: string
}

export default function AiFeedbackPage({ embedded = false }: { embedded?: boolean }) {
  const { user } = useAuth()
  const { setReplay } = useAiAssistant()
  const navigate = useNavigate()
  const isAdmin = user?.roles?.includes('admin')

  const [feedbackList, setFeedbackList] = useState<AiFeedbackItem[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(5)
  const [statusOrder, setStatusOrder] = useState<string[] | null>(null)
  const [statusFilter, setStatusFilter] = useState<string>('all')
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [adminResponse, setAdminResponse] = useState('')
  const [updatingId, setUpdatingId] = useState<string | null>(null)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [actionError, setActionError] = useState('')
  const [savingOrder, setSavingOrder] = useState(false)
  const [savingPageSize, setSavingPageSize] = useState(false)
  const [mergeSource, setMergeSource] = useState<MergeSource | null>(null)
  const [mergeTargetId, setMergeTargetId] = useState<string | null>(null)
  const requestId = useRef(0)
  const preferencesInitialized = useRef(false)

  const prepareReplay = (item: AiFeedbackItem) => {
    if (!isReplayPath(item.source_path) || !canReplayFeedback(item.source_path, item.source_surface)) return
    setReplay({ path: item.source_path, surface: item.source_surface, prompt: item.user_prompt })
    navigate(item.source_path)
    if (item.source_surface === 'panel') window.dispatchEvent(new Event('prepareAiReplay'))
  }

  const fetchFeedback = useCallback(async () => {
    const request = ++requestId.current
    let refetchForPreferences = false
    setLoading(true)
    setLoadError('')
    try {
      const params: Record<string, string> = { page: String(page), limit: String(pageSize) }
      if (statusFilter !== 'all') params.status = statusFilter
      if (statusOrder?.length) params.statusOrder = JSON.stringify(statusOrder)
      const { data } = await apiClient.get('/api/ai-feedback', { params })
      if (request !== requestId.current) return
      if (!preferencesInitialized.current) {
        preferencesInitialized.current = true
        if (!statusOrder) setStatusOrder(data.savedStatusOrder || DEFAULT_STATUS_ORDER)
        if (PAGE_SIZES.includes(data.savedPageSize) && data.savedPageSize !== pageSize) {
          refetchForPreferences = true
          setPageSize(data.savedPageSize)
          return
        }
      }
      const lastPage = Math.max(1, Math.ceil(data.total / pageSize))
      if (page > lastPage) {
        setPage(lastPage)
        return
      }
      setFeedbackList(data.feedback || [])
      setTotal(data.total || 0)
    } catch (err) {
      if (request === requestId.current) setLoadError((err as { response?: { data?: { error?: string } } }).response?.data?.error || 'Failed to load AI feedback')
    } finally {
      if (request === requestId.current && !refetchForPreferences) setLoading(false)
    }
  }, [page, pageSize, statusFilter, statusOrder])

  useEffect(() => {
    fetchFeedback()
  }, [fetchFeedback])

  const handleStatusChange = async (id: string, newStatus: string, targetId?: string) => {
    if (!isAdmin) return
    if (newStatus !== 'merged' && feedbackList.find(item => item.id === id)?.status === newStatus) return
    if (newStatus === 'merged' && !targetId) {
      const source = feedbackList.find(item => item.id === id)
      if (!source) {
        setActionError('Could not find the feedback item. Please refresh and try again.')
        return
      }
      setActionError('')
      setMergeSource({ id: source.id, user_prompt: source.user_prompt })
      return
    }
    if (newStatus === 'merged' && targetId === id) {
      setActionError('Choose a different feedback item.')
      return
    }
    setUpdatingId(id)
    requestId.current += 1
    setActionError('')
    try {
      await apiClient.patch(`/api/ai-feedback/${id}`, { status: newStatus, ...(targetId ? { merged_into_id: targetId } : {}) })
      setMergeSource(null)
      await fetchFeedback()
    } catch (err) {
      setActionError((err as { response?: { data?: { error?: string } } }).response?.data?.error || 'Could not update AI feedback status.')
      setLoading(false)
    } finally {
      setUpdatingId(null)
    }
  }

  const handleMergeTarget = async (item: AiFeedbackItem) => {
    if (!mergeSource || updatingId || loading || item.id === mergeSource.id ||
      item.merged_into_id || !['open', 'moved_to_dev'].includes(item.status)) return
    setMergeTargetId(item.id)
    try {
      await handleStatusChange(mergeSource.id, 'merged', item.id)
    } finally {
      setMergeTargetId(null)
    }
  }

  const moveStatus = async (status: string, direction: -1 | 1) => {
    if (!statusOrder || savingOrder) return
    const index = statusOrder.indexOf(status)
    const other = index + direction
    if (other < 0 || other >= statusOrder.length) return
    const next = [...statusOrder]
    ;[next[index], next[other]] = [next[other], next[index]]
    setActionError('')
    setSavingOrder(true)
    try {
      await apiClient.put('/api/ai-feedback/order', { statusOrder: next })
      setStatusOrder(next)
      setPage(1)
    } catch {
      setActionError('Could not save the AI feedback order. Please try again.')
    } finally {
      setSavingOrder(false)
    }
  }

  const changePageSize = async (size: number) => {
    if (savingPageSize || size === pageSize) return
    setActionError('')
    setSavingPageSize(true)
    try {
      await apiClient.put('/api/ai-feedback/page-size', { pageSize: size })
      setPageSize(size)
      setPage(1)
    } catch {
      setActionError('Could not save the AI feedback page size. Please try again.')
    } finally {
      setSavingPageSize(false)
    }
  }

  const handleAdminRespond = async (id: string) => {
    if (!isAdmin || !adminResponse.trim()) return
    setUpdatingId(id)
    setActionError('')
    try {
      await apiClient.patch(`/api/ai-feedback/${id}`, { admin_response: adminResponse.trim() })
      setFeedbackList(prev =>
        prev.map(f => (f.id === id ? { ...f, admin_response: adminResponse.trim() } : f)),
      )
      setAdminResponse('')
    } catch {
      setActionError('Could not submit the admin response. Please try again.')
    } finally {
      setUpdatingId(null)
    }
  }

  const handleDeleteFeedback = async (id: string) => {
    setUpdatingId(id)
    setActionError('')
    requestId.current += 1
    try {
      await apiClient.delete(`/api/ai-feedback/${id}`)
      setConfirmDeleteId(null)
      if (expandedId === id) setExpandedId(null)
      await fetchFeedback()
    } catch (err) {
      setActionError((err as { response?: { data?: { error?: string } } }).response?.data?.error || 'Could not delete AI feedback.')
      setLoading(false)
    } finally {
      setUpdatingId(null)
    }
  }

  const buildImprovementPrompt = (item: AiFeedbackItem) => {
    const sentimentLabel = getSentimentLabel(item.sentiment_valence, item.sentiment_trust)
    return [
      'COORDINATION MANAGER -- AI FEEDBACK IMPROVEMENT REQUEST',
      '========================================================',
      '',
      `FEEDBACK ID     : ${item.id}`,
      `SUBMITTED       : ${item.created_at}`,
      `STATUS          : ${item.status}`,
      '',
      '--- SENTIMENT SCORES ---',
      `Valence (quality)  : ${item.sentiment_valence > 0 ? '+' : ''}${item.sentiment_valence}   (negative = bad answer, positive = good)`,
      `Trust (reliability) : ${item.sentiment_trust > 0 ? '+' : ''}${item.sentiment_trust}   (negative = distrust, positive = trust)`,
      `Sentiment Label    : ${sentimentLabel}`,
      '',
      '--- CONVERSATION CONTEXT ---',
      'USER PROMPT:',
      item.user_prompt,
      '',
      'AI ANSWER:',
      item.ai_answer,
      '',
      '--- USER FEEDBACK ---',
      item.feedback_text || '(none)',
      '',
      '--- ADMIN RESPONSE ---',
      item.admin_response || '(none)',
      '',
      '========================================================',
      'TASK: Use the ai-feedback-loop skill to analyse this feedback and propose concrete improvements to AI behaviour, prompts, documentation, or UI copy in the Coordination Manager codebase.',
    ].join('\n')
  }

  const handleCopyPrompt = async (item: AiFeedbackItem) => {
    const prompt = buildImprovementPrompt(item)
    try {
      await navigator.clipboard.writeText(prompt)
      setCopiedId(item.id)
      setTimeout(() => setCopiedId(null), 2000)
    } catch {
      // Fallback for non-secure contexts
      const textarea = document.createElement('textarea')
      textarea.value = prompt
      textarea.style.position = 'fixed'
      textarea.style.opacity = '0'
      document.body.appendChild(textarea)
      textarea.select()
      document.execCommand('copy')
      document.body.removeChild(textarea)
      setCopiedId(item.id)
      setTimeout(() => setCopiedId(null), 2000)
    }
  }

  const handleItemHeaderClick = (event: React.MouseEvent<HTMLButtonElement>, id: string, isExpanded: boolean) => {
    const selectedText = window.getSelection()?.toString().trim()
    if (selectedText) return
    setExpandedId(isExpanded ? null : id)
  }

  // Sentiment position label
  const getSentimentLabel = (valence: number, trust: number) => {
    const yLabels = ['Good', 'Positive', 'Unknown', 'Negative', 'Bad']
    const xLabels = ['Untrust', 'Doubt', "Don't know", 'Believe', 'Trust']
    const yIdx = Math.round((1 - valence) * 2)
    const xIdx = Math.round((trust + 1) * 2)
    const y = yLabels[Math.max(0, Math.min(4, yIdx))]
    const x = xLabels[Math.max(0, Math.min(4, xIdx))]
    return `${y} · ${x}`
  }

  // Sentiment colour class
  const getSentimentColor = (valence: number, trust: number) => {
    const avg = (valence + trust) / 2
    if (avg > 0.3) return 'text-success'
    if (avg < -0.3) return 'text-danger'
    return 'text-warning'
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  const feedbackGroups = new Map<string, AiFeedbackItem[]>()
  for (const item of feedbackList) {
    const groupId = item.merged_into_id || item.id
    const group = feedbackGroups.get(groupId)
    if (group) group.push(item)
    else feedbackGroups.set(groupId, [item])
  }

  const content = (
    <>
      {/* Header — hide when embedded in FeedbackPage */}
      {!embedded && (
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-feature-feedback-subtle text-feature-feedback">
              <MessageSquare className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-xl font-semibold">AI Feedback</h1>
              <p className="text-xs text-muted-foreground">
                {isAdmin ? 'All sentiment feedback from AI chat' : 'Your sentiment feedback on AI responses'}
              </p>
            </div>
          </div>

          {/* Status filter */}
          <div className="flex items-center gap-2">
            <Filter className="h-4 w-4 text-muted-foreground" />
            <select
              value={statusFilter}
              disabled={Boolean(mergeSource && updatingId)}
              onChange={(e) => { setStatusFilter(e.target.value); setPage(1) }}
              className="text-sm border border-border rounded-lg px-3 py-1.5 bg-background text-foreground focus:ring-2 focus:ring-ring"
            >
              <option value="all">All Statuses</option>
              {VALID_STATUSES.map(s => (
                <option key={s} value={s}>{STATUS_CONFIG[s]?.label || s}</option>
              ))}
            </select>
          </div>
        </div>
      )}

      {/* Embedded status filter */}
      {embedded && (
        <div className="flex items-center justify-end gap-2 mb-4">
          <Filter className="h-4 w-4 text-muted-foreground" />
          <select
            value={statusFilter}
            disabled={Boolean(mergeSource && updatingId)}
            onChange={(e) => { setStatusFilter(e.target.value); setPage(1) }}
            className="text-sm border border-border rounded-lg px-3 py-1.5 bg-background text-foreground focus:ring-2 focus:ring-ring"
          >
            <option value="all">All Statuses</option>
            {VALID_STATUSES.map(s => (
              <option key={s} value={s}>{STATUS_CONFIG[s]?.label || s}</option>
            ))}
          </select>
        </div>
      )}

      <div className="flex items-center gap-2 mb-3 flex-wrap">
        <span className="text-xs text-muted-foreground">Order by:</span>
        {(statusOrder || DEFAULT_STATUS_ORDER).map((status, index, order) => (
          <div key={status} className="flex items-center rounded-md border border-border bg-card text-xs">
            <IconButton label={`Move ${STATUS_CONFIG[status].label} earlier`} icon={<ArrowLeft />} size="micro"
              disabled={!statusOrder || savingOrder || Boolean(mergeSource && updatingId) || index === 0} onClick={() => moveStatus(status, -1)} />
            <span>{STATUS_CONFIG[status].label}</span>
            <IconButton label={`Move ${STATUS_CONFIG[status].label} later`} icon={<ArrowRight />} size="micro"
              disabled={!statusOrder || savingOrder || Boolean(mergeSource && updatingId) || index === order.length - 1} onClick={() => moveStatus(status, 1)} />
          </div>
        ))}
      </div>

      <div className="flex items-center justify-between mb-3 flex-wrap gap-2">
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <span>Show:</span>
          <SegmentedControl label="Items per page" size="micro" value={String(pageSize)}
            onChange={size => { void changePageSize(Number(size)) }}
            options={PAGE_SIZES.map(size => ({ value: String(size), label: String(size), disabled: !statusOrder || savingPageSize || Boolean(mergeSource && updatingId) }))} />
          <span>per page</span>
          <span className="ml-2">{total} total</span>
        </div>
        {totalPages > 1 && (
          <div className="flex items-center gap-2">
            <Button emphasis="outline" size="compact" onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page <= 1 || Boolean(mergeSource && updatingId)}>Previous</Button>
            <span className="text-sm text-muted-foreground">{page} / {totalPages}</span>
            <Button emphasis="outline" size="compact" onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={page >= totalPages || Boolean(mergeSource && updatingId)}>Next</Button>
          </div>
        )}
      </div>

      {mergeSource && (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-info-muted bg-info-subtle p-3 text-sm" role="status">
          <span className="flex-1 min-w-0">
            Select the main feedback to merge &quot;{mergeSource.user_prompt.slice(0, 80)}&quot; into.
            The status will not change until you select a target.
          </span>
          <Button emphasis="outline" size="compact" disabled={updatingId !== null} onClick={() => {
            setMergeSource(null)
            setActionError('')
          }}>Cancel merge</Button>
        </div>
      )}
      {actionError && <div role="alert" className="mb-3 text-sm text-danger">{actionError}</div>}

      {/* Loading */}
      {loading && feedbackList.length === 0 && (
        <div className="flex items-center justify-center py-20">
          <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
        </div>
      )}

      {/* Error */}
      {loadError && (
        <div className="flex items-start gap-2 p-4 bg-danger-subtle border border-danger-muted rounded-lg text-sm text-danger mb-4">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          {loadError}
        </div>
      )}

      {/* Empty state */}
      {!loading && !loadError && feedbackList.length === 0 && (
        <div className="flex flex-col items-center justify-center py-20 text-center text-muted-foreground">
          <Bot className="h-16 w-16 mb-4 opacity-30" />
          <p className="text-lg font-medium mb-1">No AI Feedback Yet</p>
          <p className="text-sm max-w-md">
            {isAdmin
              ? 'No sentiment feedback has been submitted yet. Oversight and admin users can submit feedback from the AI Chat page.'
              : 'Use the sentiment tool on AI Chat responses to submit detailed feedback about AI answer quality.'}
          </p>
        </div>
      )}

      {/* Feedback list */}
      {feedbackList.length > 0 && (
        <div className="space-y-3">
          {Array.from(feedbackGroups, ([groupId, items]) => {
            const mainItem = items.find(item => item.id === groupId)
            const isLinkedGroup = items.some(item => item.merged_into_id !== null)
            const orderedItems = mainItem
              ? [mainItem, ...items.filter(item => item.id !== groupId)]
              : items
            const mergeDescription = mainItem
              ? `${items.length - 1} merged ${items.length === 2 ? 'item' : 'items'} with this main feedback`
              : `Main feedback is outside this page or filter (${groupId})`
            return (
              <div key={groupId} role={isLinkedGroup ? 'group' : undefined}
                aria-label={isLinkedGroup ? `Merged feedback: ${mainItem?.user_prompt || groupId}` : undefined}>
                <div className="space-y-3">
          {orderedItems.map((item, index) => {
            const isExpanded = expandedId === item.id
            const isMergeSource = mergeSource?.id === item.id
            const canMergeInto = (item.status === 'open' || item.status === 'moved_to_dev') && !item.merged_into_id
            const statusCfg = STATUS_CONFIG[isMergeSource ? 'merged' : item.status] || STATUS_CONFIG.open
            const StatusIcon = statusCfg.icon

            return (
              <div key={item.id} className={isLinkedGroup ? 'relative pl-6' : undefined}>
                {isLinkedGroup && index === 0 && (
                  <span role="img" aria-label={mergeDescription} title={mergeDescription}
                    className="absolute -left-1 top-3 text-feature-feedback">
                    <GitMerge className="h-4 w-4" aria-hidden="true" />
                  </span>
                )}
                {isLinkedGroup && (
                  <div aria-hidden="true" className="pointer-events-none">
                    <div className={`absolute left-0 w-1.5 bg-feature-feedback ${
                      index === 0 ? 'top-7 rounded-t-full' : 'top-0'
                    } ${index === orderedItems.length - 1 ? 'h-7 rounded-b-full' : '-bottom-3'}`} />
                    <div className="absolute left-0 top-7 h-1.5 w-6 rounded-r-full bg-feature-feedback" />
                  </div>
                )}
              <div
                className="rounded-xl border border-border bg-card overflow-hidden relative"
              >
                <div className="flex flex-col sm:flex-row sm:items-center sm:gap-2 sm:pr-3">
                {/* Header row */}
                <button
                  onClick={(event) => handleItemHeaderClick(event, item.id, isExpanded)}
                  className="w-full sm:w-auto min-w-0 flex-1 flex flex-wrap sm:flex-nowrap items-center gap-3 p-4 text-left hover:bg-accent/30 transition-colors select-text"
                >
                  {/* Status icon */}
                  <StatusIcon className={`h-4 w-4 shrink-0 ${statusCfg.color}`} />

                  {/* User info (admin view) */}
                  {isAdmin && (
                    <div className="flex items-center gap-2 shrink-0">
                      {item.user_avatar_url ? (
                        <img src={item.user_avatar_url} alt="" className="w-6 h-6 rounded-full object-cover" referrerPolicy="no-referrer" />
                      ) : (
                        <div className="w-6 h-6 rounded-full bg-muted flex items-center justify-center text-[10px] font-bold text-muted-foreground">
                          {(item.user_display_name || '?').charAt(0).toUpperCase()}
                        </div>
                      )}
                      <span className="text-xs text-muted-foreground max-w-[120px] truncate">
                        {item.user_display_name || item.user_email || 'Unknown'}
                      </span>
                    </div>
                  )}

                  {/* Prompt preview */}
                  <span className="order-2 basis-full sm:order-none sm:basis-auto min-w-0 flex-1 text-sm truncate select-text">
                    {item.user_prompt.length > 80
                      ? item.user_prompt.slice(0, 80) + '…'
                      : item.user_prompt}
                  </span>

                  {/* Sentiment badge */}
                  <span className={`order-3 sm:order-none text-xs font-medium shrink-0 ${getSentimentColor(item.sentiment_valence, item.sentiment_trust)}`}>
                    {getSentimentLabel(item.sentiment_valence, item.sentiment_trust)}
                  </span>

                  {/* Timestamp */}
                  <span className="order-4 sm:order-none text-xs text-muted-foreground shrink-0">
                    {formatDateInTimezone(item.created_at, getPrimaryTimezone())}
                  </span>

                  {isExpanded ? <ChevronUp className="order-1 sm:order-none ml-auto sm:ml-0 h-4 w-4 text-muted-foreground" /> : <ChevronDown className="order-1 sm:order-none ml-auto sm:ml-0 h-4 w-4 text-muted-foreground" />}
                </button>
                {mergeSource && (
                  isMergeSource ? (
                    <span className="px-4 pb-3 sm:p-0 text-xs text-info shrink-0">Merge source</span>
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-1 px-4 pb-3 sm:p-0 sm:flex-col sm:items-end">
                      <ToggleButton
                        size="compact"
                        pressed={mergeTargetId === item.id}
                        onPressedChange={() => { void handleMergeTarget(item) }}
                        disabled={!canMergeInto || loading || updatingId !== null}
                        aria-label={`Merge into ${item.user_prompt} (${item.id})`}
                        title={canMergeInto ? 'Merge into this feedback' : 'Only unlinked Open or Moved to Dev feedback can be a main item'}
                        icon={<GitMerge className="h-3.5 w-3.5" />}
                      >
                        {mergeTargetId === item.id ? 'Merging...' : 'Merge into this'}
                      </ToggleButton>
                      {!canMergeInto && <span className="text-xs text-muted-foreground">Not an active main item</span>}
                    </div>
                  )
                )}
                </div>

                {/* Expanded details */}
                {isExpanded && (
                  <div className="p-4 border-t border-border space-y-4">
                    {item.merged_into_id && (
                      <p className="text-xs text-muted-foreground">Linked to main feedback: {item.merged_into_id}</p>
                    )}
                    {/* User prompt */}
                    <div>
                      <h4 className="text-xs font-medium text-muted-foreground mb-1">User Prompt</h4>
                      <div className="p-3 rounded-lg bg-primary/10 text-sm whitespace-pre-wrap">
                        {item.user_prompt}
                      </div>
                    </div>

                    {/* AI Answer */}
                    <div>
                      <h4 className="text-xs font-medium text-muted-foreground mb-1 flex items-center gap-1">
                        <Sparkles className="h-3 w-3" /> AI Answer
                      </h4>
                      <div className="p-3 rounded-lg bg-card border border-border text-sm whitespace-pre-wrap max-h-60 overflow-y-auto">
                        {item.ai_answer}
                      </div>
                    </div>

                    {/* Sentiment — visual grid + values */}
                    <div className="space-y-2">
                      <h4 className="text-xs font-medium text-muted-foreground">Sentiment</h4>
                      <div className="flex items-start gap-4">
                        <SentimentGrid
                          valence={item.sentiment_valence}
                          trust={item.sentiment_trust}
                          onChange={() => {}}
                          size={160}
                          disabled
                        />
                        <div className="space-y-2 pt-1">
                          <div>
                            <span className="text-xs text-muted-foreground">Valence:</span>{' '}
                            <span className="font-medium">{item.sentiment_valence > 0 ? '+' : ''}{item.sentiment_valence}</span>
                          </div>
                          <div>
                            <span className="text-xs text-muted-foreground">Trust:</span>{' '}
                            <span className="font-medium">{item.sentiment_trust > 0 ? '+' : ''}{item.sentiment_trust}</span>
                          </div>
                          <div className={`font-medium ${getSentimentColor(item.sentiment_valence, item.sentiment_trust)}`}>
                            {getSentimentLabel(item.sentiment_valence, item.sentiment_trust)}
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Written feedback */}
                    {item.feedback_text && (
                      <div>
                        <h4 className="text-xs font-medium text-muted-foreground mb-1">Feedback</h4>
                        <div className="p-3 rounded-lg bg-warning-subtle border border-warning-muted text-sm">
                          {item.feedback_text}
                        </div>
                      </div>
                    )}

                    <div role="group" aria-label="Feedback actions" className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Button emphasis="outline" size="compact" icon={<Play className="h-3.5 w-3.5" />}
                          disabled={!canReplayFeedback(item.source_path, item.source_surface)}
                          onClick={() => prepareReplay(item)}>
                          Replay scenario
                        </Button>
                        {!canReplayFeedback(item.source_path, item.source_surface) && (
                          <span className="text-xs text-muted-foreground">
                            {item.source_surface === 'mailbox_reply'
                              ? 'Reply suggestions require the original mailbox message and cannot be replayed in chat.'
                              : 'Replay unavailable: the source page was not recorded or is unsupported.'}
                          </span>
                        )}
                      </div>

                      {/* Copy Improvement Prompt */}
                      {isAdmin && (
                        <Button
                          emphasis="outline"
                          size="compact"
                          onClick={() => handleCopyPrompt(item)}
                          icon={copiedId === item.id
                            ? <Check className="h-3.5 w-3.5 text-success" />
                            : <ClipboardCopy className="h-3.5 w-3.5" />}
                        >
                          {copiedId === item.id ? 'Copied!' : 'Copy Improvement Prompt'}
                        </Button>
                      )}
                    </div>

                    {/* Admin response (if exists) */}
                    {item.admin_response && (
                      <div className="p-3 rounded-lg bg-info-subtle border border-info-muted">
                        <div className="flex items-center gap-1.5 mb-1">
                          <Shield className="h-3.5 w-3.5 text-info" />
                          <span className="text-xs font-medium text-info">Admin Response</span>
                        </div>
                        <p className="text-sm">{item.admin_response}</p>
                      </div>
                    )}

                    {/* Admin controls */}
                    {isAdmin && (
                      <div className="pt-3 border-t border-border space-y-3">
                        {/* Status selector */}
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-medium text-muted-foreground">Status:</span>
                          <SegmentedControl<string>
                            label="Status"
                            size="micro"
                            value={isMergeSource ? 'merged' : item.status}
                            onChange={s => handleStatusChange(item.id, s)}
                            options={VALID_STATUSES.map(s => {
                              const cfg = STATUS_CONFIG[s]
                              const Icon = cfg.icon
                              return {
                                value: s,
                                label: cfg.label,
                                icon: <Icon className="h-3 w-3" />,
                                disabled: updatingId !== null || mergeSource !== null || loading,
                              }
                            })}
                          />
                        </div>

                        {/* Admin response input */}
                        <div className="flex gap-2">
                          <textarea
                            value={expandedId === item.id ? adminResponse : ''}
                            onChange={(e) => setAdminResponse(e.target.value)}
                            placeholder="Write an admin response..."
                            rows={2}
                            className="flex-1 resize-none rounded-lg border border-border bg-background px-3 py-2 text-sm placeholder:text-muted-foreground focus:outline-hidden focus:ring-2 focus:ring-ring"
                          />
                          <Button
                            intent="primary"
                            className="self-end"
                            onClick={() => handleAdminRespond(item.id)}
                            disabled={!adminResponse.trim() || mergeSource !== null}
                            loading={updatingId === item.id}
                            icon={<Reply className="h-4 w-4" />}
                          >
                            Respond
                          </Button>
                        </div>

                        {/* Delete controls */}
                        <div className="flex items-center justify-end gap-2 pt-1 border-t border-border">
                          {confirmDeleteId === item.id ? (
                            <>
                              <span className="text-xs text-danger">Delete permanently? Linked merged feedback will reopen.</span>
                              <Button
                                intent="danger"
                                size="micro"
                                onClick={() => handleDeleteFeedback(item.id)}
                                disabled={updatingId === item.id || mergeSource !== null}
                              >
                                {updatingId === item.id ? 'Deleting...' : 'Delete'}
                              </Button>
                              <Button
                                emphasis="outline"
                                size="micro"
                                onClick={() => setConfirmDeleteId(null)}
                              >
                                Cancel
                              </Button>
                            </>
                          ) : (
                            <Button
                              emphasis="ghost"
                              intent="danger"
                              size="micro"
                              onClick={() => setConfirmDeleteId(item.id)}
                              disabled={mergeSource !== null}
                              title="Delete this entry"
                              icon={<Trash2 className="h-3.5 w-3.5" />}
                            >
                              Delete
                            </Button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
              </div>
            )
          })}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-center gap-2 mt-6">
          <Button
            emphasis="outline"
            size="compact"
            onClick={() => setPage(p => Math.max(1, p - 1))}
            disabled={page === 1 || Boolean(mergeSource && updatingId)}
          >
            Previous
          </Button>
          <span className="text-sm text-muted-foreground">
            Page {page} of {totalPages}
          </span>
          <Button
            emphasis="outline"
            size="compact"
            onClick={() => setPage(p => Math.min(totalPages, p + 1))}
            disabled={page === totalPages || Boolean(mergeSource && updatingId)}
          >
            Next
          </Button>
        </div>
      )}

    </>
  )

  if (embedded) return content

  return (
    <div className="container mx-auto px-4 py-8 max-w-4xl">
      {content}
    </div>
  )
}
