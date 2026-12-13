import { useState, useEffect, useRef, useCallback } from 'react'
import { subscribeAiAssistantMessages } from '@/lib/ai-assistant-message-events'
import { createPortal } from 'react-dom'
import { useLocation, Link, useNavigate } from 'react-router-dom'
import { X, Sparkles, Send, Loader2, Trash2, MessageSquare, CheckCircle, AlertTriangle, Info, Compass, Eye, ExternalLink } from 'lucide-react'
import { apiClient } from '../lib/api-client'
import { useAuth } from '../contexts/AuthContext'
import { useAiAssistant, type AiAssistantCta } from '../contexts/AiAssistantContext'
import type { AiModelId } from '../lib/theme-types'
import { AI_MODEL_OPTIONS, AI_ROLE_OPTIONS, resolveAiRole } from '../lib/theme-types'
import SentimentGrid from './SentimentGrid'
import LearnerHelpIcon from './LearnerHelpIcon'
import MobilePanelSwitcher from './MobilePanelSwitcher'
import CalendarQuickButtonToggle from './CalendarQuickButtonToggle'
import type { PanelId } from './panel-types'
import { buildEvaluationFeedback, formatUnresolvedIssues } from '../lib/ai-evaluation'
import { SHELL_LAYER_CLASS } from '../lib/overlay-layers'
import { Button, Disclosure, IconButton } from './ui'
import { AiUserMessage } from '@/components/ai-user-message'
import { AI_MESSAGE_MAX_LENGTH, getAiMessageError } from '@/lib/ai-message'
import { isReplayContextReady, isReplayPath } from '@/lib/ai-feedback-replay'
import { findAiGuideElement, getAiGuideTargets, type AiGuideTarget } from '@/lib/ai-guide-targets'
import {
  announcePreferenceApplied,
  applyPreferenceProposal,
  requestPreferenceProposal,
  shouldTryPreferenceAction,
} from '@/lib/ai-preference-actions'
import { setStoredPrimaryTimezone } from '@/lib/use-timezones'
import { CALENDAR_HANDOFF_APPROVED_EVENT, calendarCreationProposal, extractCalendarHandoff, isCoordinationCalendarCreationRequest } from '@/lib/ai-calendar-handoff'
import { renderAiMessageLinks } from '@/components/ai-message-links'

// ── Types ───────────────────────────────────────────────────────────────────────

interface ChatMessage {
  role: 'user' | 'assistant' | 'system'
  content: string
  timestamp: Date
  action?: string
  cta?: { label: string; to: string }
  ctas?: AiAssistantCta[]
  guidePath?: string
}

function GuideTargetButton({ target, active, onUnavailable, onClose }: {
  target: AiGuideTarget
  active: boolean
  onUnavailable: (message: string) => void
  onClose: () => void
}) {
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [phoneView, setPhoneView] = useState(() => window.innerWidth < 768)
  const label = phoneView ? target.phoneLabel ?? target.label : target.label

  useEffect(() => {
    const updateViewport = () => setPhoneView(window.innerWidth < 768)
    window.addEventListener('resize', updateViewport)
    return () => window.removeEventListener('resize', updateViewport)
  }, [])

  useEffect(() => {
    if (!active || (!hovered && !focused)) return
    const element = findAiGuideElement(target.id)
    if (!element) return
    const classes = ['ring-2', 'ring-feature-ai', 'bg-feature-ai-subtle!']
    const added = classes.filter(name => !element.classList.contains(name))
    element.classList.add(...added)
    return () => element.classList.remove(...added)
  }, [active, hovered, focused, target.id])

  const activate = () => {
    const element = findAiGuideElement(target.id)
    if (!element || (element instanceof HTMLButtonElement && element.disabled) || element.getAttribute('aria-disabled') === 'true') {
      onUnavailable(`${label} is not available right now. Complete the earlier steps or return to the relevant page.`)
      return
    }
    if (target.kind === 'control') {
      element.click()
    } else {
      element.scrollIntoView?.({ block: 'center', behavior: 'auto' })
      element.focus({ preventScroll: true })
    }
    if (window.innerWidth < 640) onClose()
  }

  return (
    <span className={`inline-flex rounded-md ${hovered || focused ? 'bg-feature-ai-subtle ring-2 ring-feature-ai' : ''}`}>
      <Button
        emphasis="outline"
        size="micro"
        onClick={activate}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
      >
        {label}
      </Button>
    </span>
  )
}

const getActionLabel = (action?: string) => {
  if (!action || action === 'none') return null
  if (action === 'set_availability') return 'Applied'
  if (action === 'clear_availability') return 'Cleared'
  if (action === 'configure') return 'Configured'
  if (action === 'configure_time_management') return 'Updated'
  return action
}

interface SentimentState {
  valence: number
  trust: number
  feedbackText: string
  submitted: boolean
  submitting: boolean
}

interface AiStatus {
  available: boolean
  provider: string
  model: string
}

interface AiGuideSidePanelProps {
  isOpen: boolean
  onClose: () => void
  onPanelChange: (panel: Exclude<PanelId, null>) => void
}

const SESSION_KEY = 'cm-ai-guide-messages'
// Exported so pages (e.g. SettingsPage) can read/consume a pending retry
// stashed by a CTA click before navigating here.
export const PENDING_RETRY_KEY = 'cm-ai-guide-pending-retry'

function loadMessages(): ChatMessage[] {
  try {
    const saved = sessionStorage.getItem(SESSION_KEY)
    if (!saved) return []
    return (JSON.parse(saved) as ChatMessage[]).map(m => ({
      ...m,
      timestamp: new Date(m.timestamp),
    }))
  } catch {
    return []
  }
}

// ── Component ───────────────────────────────────────────────────────────────────

// ── Page-aware suggestion defaults ──────────────────────────────────────────────

const PAGE_SUGGESTIONS: Record<string, { suggestions: string[]; placeholder: string; description: string }> = {
  '/distribute': {
    suggestions: [
      'Help me draft a team message',
      'Improve the tone of my message',
      'Make this message more concise',
      'Translate my message to a friendlier tone',
    ],
    placeholder: 'Ask for help with your message...',
    description: 'I can help you draft, refine, and improve your messages. On this page, I can also apply changes directly to the compose form.',
  },
  '/feedback': {
    suggestions: [
      'How do I give constructive feedback?',
      'Help me phrase this feedback positively',
      'What makes good feedback?',
      'Summarise feedback best practices',
    ],
    placeholder: 'Ask about feedback...',
    description: 'I can help with feedback best practices and phrasing.',
  },
  '/mailbox': {
    suggestions: [
      'Based on this email, trash future messages like it and tag them Auto-delete',
      'Tag every email from this sender as Newsletter and archive it',
      'Preview a rule for invoices with PDF attachments',
      'Apply this rule to newly imported mail too',
    ],
    placeholder: 'e.g. "based on current email, trash these and apply the auto-delete tag"',
    description: 'I can read the email you have open and configure an automation rule for you -- conditions, actions, and tags -- then preview it against the emails currently visible. Active rules process newly synced messages once; use Run on all visible to reprocess existing messages.',
  },
  '/settings': {
    suggestions: [
      'What settings are available?',
      'How do I connect Discord?',
      'Explain AI model options',
      'How do notifications work?',
    ],
    placeholder: 'Ask about settings...',
    description: 'I can help you understand and configure your settings.',
  },
  '/coordinate-events': {
    suggestions: [
      'How does event coordination work?',
      'Best practices for scheduling group events',
      'How to create a coordination calendar',
      'Tips for finding optimal meeting times',
    ],
    placeholder: 'Ask about event coordination...',
    description: 'I can help with event coordination and scheduling. For poll/channel auto-fill, use AI on the Distribute Messages page.',
  },
  '/time-management': {
    suggestions: [
      'Create a Sleepz background from 01:00 to 08:00 Estonian time and keep UTC primary',
      'Set slot width to 15 minutes',
      'Create category Deep Work in blue',
      'Open mode settings and export mode JSON',
    ],
    placeholder: 'Ask me to update Time Management tools...',
    description: 'I can operate Time Management left-panel tools directly: open sections, set slot width, manage recurring backgrounds, categories, modes, and timezone-related updates. I preserve your current primary timezone unless you explicitly ask to change it. Saying "apply X timezone" adds it for scheduling context.',
  },
}

const DEFAULT_SUGGESTIONS = [
  'What is coordination philosophy?',
  'How do shared calendars work?',
  'Best practices for inclusive meetings',
  'Help me draft a team announcement',
]

const DEFAULT_PLACEHOLDER = 'Ask me anything...'
const DEFAULT_DESCRIPTION = 'I can help with app features, coordination philosophy, meeting best practices, and more. Form auto-fill is available on the Distribute Messages page.'

export function AiGuideSidePanel({ isOpen, onClose, onPanelChange }: AiGuideSidePanelProps) {
  const { user, isAuthenticated, refreshProfile } = useAuth()
  const { pageContext, assistantHost, replay, setReplay } = useAiAssistant()
  const location = useLocation()
  const navigate = useNavigate()
  const [messages, setMessages] = useState<ChatMessage[]>(loadMessages)
  const [input, setInput] = useState('')
  const [replayReady, setReplayReady] = useState(false)
  const [calendarHandoffReady, setCalendarHandoffReady] = useState(false)
  const [replayStart, setReplayStart] = useState<number | null>(null)
  const [replayPath, setReplayPath] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [sendingLabel, setSendingLabel] = useState('Thinking...')
  const [error, setError] = useState('')
  const [status, setStatus] = useState<AiStatus | null>(null)
  const [remaining, setRemaining] = useState<number | null>(null)
  const [limit, setLimit] = useState<number | null>(null)
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const autoSubmittedReplayRef = useRef<typeof replay>(null)

  // Resolve page-aware suggestions, placeholder, and description
  const pagePath = location.pathname
  const pageDefaults = PAGE_SUGGESTIONS[pagePath]
  const activeSuggestions = pageContext?.suggestions ?? pageDefaults?.suggestions ?? DEFAULT_SUGGESTIONS
  const activePlaceholder = pageContext?.placeholder ?? pageDefaults?.placeholder ?? DEFAULT_PLACEHOLDER
  const activeDescription = pageDefaults?.description ?? DEFAULT_DESCRIPTION
  const activePageName = pageContext?.pageName ?? null
  const replayContextReady = location.pathname === replayPath && isReplayContextReady(location.pathname, activePageName)
  const activeRole = resolveAiRole(activePageName)

  // Oversight — determines system-prompt transparency + sentiment tools
  const isOversight = user?.themePreferences?.aiSettings?.sentimentToolEnabled === true
    || user?.roles?.includes('admin')

  // Collapsible system prompt state per-message
  const [expandedSystemIdx, setExpandedSystemIdx] = useState<Set<number>>(new Set())

  // Sentiment state
  const sentimentToolEnabled = isOversight
  const [expandedFeedbackIdx, setExpandedFeedbackIdx] = useState<number | null>(null)
  const [sentimentStates, setSentimentStates] = useState<Record<number, SentimentState>>({})

  // Persist messages (exclude system prompts — they are large and session-only)
  useEffect(() => {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(messages.filter(m => m.role !== 'system')))
  }, [messages])

  // Lets a page post a written result (e.g. an automation run explanation) into the chat.
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ content?: string; action?: string; ctas?: AiAssistantCta[] }>).detail
      const content = typeof detail?.content === 'string' ? detail.content.trim() : ''
      if (!content) return
      setMessages(prev => [...prev, {
        role: 'assistant',
        content,
        timestamp: new Date(),
        action: typeof detail?.action === 'string' ? detail.action : undefined,
        ctas: Array.isArray(detail?.ctas) ? detail.ctas : undefined,
      }])
    }
    return subscribeAiAssistantMessages(handler)
  }, [])

  // Auto-focus input when panel opens
  useEffect(() => {
    if (isOpen) {
      setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 350)
    }
  }, [isOpen])

  useEffect(() => {
    if (!isOpen || !replay || replay.kind === 'approved-calendar-handoff' || replay.surface !== 'panel' || replay.path !== location.pathname || input || sending) return
    setInput(replay.prompt)
    setReplayStart(messages.length)
    setReplayPath(replay.path)
    setReplayReady(true)
    setCalendarHandoffReady(replay.kind === 'calendar-handoff')
    setReplay(null)
  }, [isOpen, replay, location.pathname, input, sending, messages.length, setReplay])

  // Auto-grow the input textarea so text remains visible while typing.
  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = '0px'
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`
  }, [input, isOpen])

  // Check AI status when panel opens (only for authenticated users)
  useEffect(() => {
    if (!isOpen || !isAuthenticated) return
    const checkStatus = async () => {
      try {
        const { data } = await apiClient.get('/api/ai-chat/status')
        setStatus(data)
        if (typeof data.remaining === 'number') setRemaining(data.remaining)
        if (typeof data.limit === 'number') setLimit(data.limit)
      } catch (statusError) {
        console.error('Unable to check AI availability and allowance:', statusError)
        setError('Unable to check AI availability or your daily allowance. Please refresh the page and try again.')
      }
    }
    checkStatus()
  }, [isOpen, isAuthenticated])

  // Scroll to bottom on new messages (within the panel only, not the page)
  useEffect(() => {
    const container = scrollContainerRef.current
    if (container) {
      container.scrollTop = container.scrollHeight
    }
  }, [messages])

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      handleSend()
    }
  }

  const autoGrowTextarea = (el: HTMLTextAreaElement | null) => {
    if (!el) return
    el.style.height = '0px'
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`
  }

  // Core send logic — accepts explicit text so suggestion buttons can bypass stale state
  const doSend = useCallback(async (text: string, freshConversation = false) => {
    if (!text.trim() || sending) return
    if (!freshConversation && replayReady && !replayContextReady) {
      setError('The page assistant is not ready. Wait for the page to load before sending the replay.')
      return
    }
    const messageError = getAiMessageError(text)
    if (messageError) {
      setError(messageError)
      return
    }

    setError('')
    const historyMessages = freshConversation || replayReady ? [] : replayStart === null ? messages : messages.slice(replayStart)
    if (freshConversation) setReplayStart(messages.length)
    setReplayReady(false)
    setCalendarHandoffReady(false)
    const userMessage: ChatMessage = { role: 'user', content: text, timestamp: new Date() }
    setMessages(prev => [...prev, userMessage])
    setInput('')
    setSendingLabel('Thinking...')
    setSending(true)

    try {
      // Supported settings changes (account timezone, current calendar type)
      // get an approval-gated proposal on every page; anything else continues
      // to the page's own assistant or the general chat below.
      if (isAuthenticated && shouldTryPreferenceAction(text, location.pathname)) {
        const preferenceReply = await requestPreferenceProposal({
          message: text,
          pathname: location.pathname,
          preferredModel: user?.themePreferences?.aiSettings?.preferredModel || 'openai',
        })
        if (preferenceReply) {
          setMessages(prev => [...prev, {
            role: 'assistant',
            content: preferenceReply.message,
            timestamp: new Date(),
            ctas: preferenceReply.ctas,
            guidePath: location.pathname,
          }])
          if (typeof preferenceReply.remaining === 'number') setRemaining(preferenceReply.remaining)
          if (typeof preferenceReply.limit === 'number') setLimit(preferenceReply.limit)
          return
        }
      }

      if (!pageContext?.onSubmit && isCoordinationCalendarCreationRequest(text)) {
        const proposal = calendarCreationProposal(text)
        setMessages(prev => [...prev, {
          role: 'assistant', content: proposal.message, timestamp: new Date(),
          ctas: proposal.ctas, guidePath: location.pathname,
        }])
        return
      }

      // If a page has registered a custom handler, use it
      if (pageContext?.onSubmit) {
        const history = historyMessages
          .filter((m): m is ChatMessage & { role: 'user' | 'assistant' } => m.role !== 'system')
          .map(m => ({ role: m.role, content: m.content }))
        let result = await pageContext.onSubmit(text, history)

        // Evaluate -> retry: if the page reports the change did not land, re-ask once with what went wrong.
        let selfCorrected = false
        const firstEvaluation = result.evaluation
        if (firstEvaluation && !firstEvaluation.ok && result.retryToken) {
          setSendingLabel('Change not confirmed -- retrying with self-check feedback...')
          try {
            const retried = await pageContext.onSubmit(text, history, {
              evaluationFeedback: buildEvaluationFeedback(result.message, firstEvaluation),
              retryToken: result.retryToken,
            })
            result = { ...retried, systemPrompt: retried.systemPrompt ?? result.systemPrompt }
            selfCorrected = true
          } catch (retryErr) {
            console.error('AI evaluated retry failed:', retryErr)
          }
        }

        const firstApplied = selfCorrected ? firstEvaluation?.applied ?? [] : []
        let content = result.message
        if (firstApplied.length > 0) {
          content += `\n\nAlso applied on the first attempt:\n- ${firstApplied.join('\n- ')}`
        }
        if (result.evaluation && !result.evaluation.ok) {
          content += formatUnresolvedIssues(result.evaluation.issues)
        } else if (selfCorrected) {
          content += '\n\n(Self-check: the first attempt did not fully apply, so I retried automatically.)'
        }

        const newMessages: ChatMessage[] = []
        if (result.systemPrompt) {
          newMessages.push({
            role: 'system',
            content: result.systemPrompt,
            timestamp: new Date(),
          })
        }
        newMessages.push({
          role: 'assistant',
          content,
          timestamp: new Date(),
          action: firstApplied.length > 0 && (!result.action || result.action === 'none') ? 'Updated' : result.action,
          cta: result.cta,
          ctas: result.ctas,
          guidePath: location.pathname,
        })
        setMessages(prev => [...prev, ...newMessages])
        if (typeof result.remaining === 'number') setRemaining(result.remaining)
        if (typeof result.limit === 'number') setLimit(result.limit)
      } else {
        // Default: general AI chat
        const history = historyMessages
          .filter(m => m.role !== 'system')
          .map(m => ({ role: m.role, content: m.content }))
        const preferredModel: AiModelId = user?.themePreferences?.aiSettings?.preferredModel || 'openai'

        const { data } = await apiClient.post('/api/ai-chat', {
          message: text,
          history,
          preferredModel,
          ...(location.pathname === '/coordinate-events' ? { guidePage: 'coordinate-events' } : {}),
        })

        // Insert a system-prompt bubble before the assistant reply (Oversight only)
        const newMessages: ChatMessage[] = []
        if (data.systemPrompt) {
          newMessages.push({
            role: 'system',
            content: data.systemPrompt,
            timestamp: new Date(),
          })
        }
        const handoff = extractCalendarHandoff(data.message)
        newMessages.push({
          role: 'assistant',
          content: handoff.message,
          timestamp: new Date(),
          guidePath: location.pathname,
          ctas: handoff.handoff
            ? [
                { label: 'Approve and prepare calendar', to: '/calendar', prefillPrompt: text, autoSubmitCalendarHandoff: true },
                { label: 'Cancel', dismissProposal: true },
              ]
            : undefined,
        })
        setMessages(prev => [...prev, ...newMessages])
        if (typeof data.remaining === 'number') setRemaining(data.remaining)
        if (typeof data.limit === 'number') setLimit(data.limit)

        if (data.feedbackSubmitted?.submitted) {
          const fbCat = data.feedbackSubmitted.category || 'general'
          const feedbackNote: ChatMessage = {
            role: 'assistant',
            content: `✅ Feedback submitted (category: ${fbCat}). You can view it on the Feedback page.`,
            timestamp: new Date(),
          }
          setMessages(prev => [...prev, feedbackNote])
        }
      }
    } catch (err) {
      const status = (err as { response?: { status?: number } }).response?.status
      const responseData = (err as { response?: { data?: { message?: string; remaining?: number; limit?: number } } }).response?.data
      if (typeof responseData?.remaining === 'number') setRemaining(responseData.remaining)
      if (typeof responseData?.limit === 'number') setLimit(responseData.limit)
      if (typeof responseData?.remaining !== 'number') {
        try {
          const { data } = await apiClient.get('/api/ai-chat/status')
          if (typeof data.remaining === 'number') setRemaining(data.remaining)
          if (typeof data.limit === 'number') setLimit(data.limit)
        } catch (statusError) {
          console.error('Unable to refresh AI allowance after a failed request:', statusError)
        }
      }
      // apiClient already retries once with a refreshed token on 401; reaching here
      // means the session genuinely could not be refreshed -- surface a friendly
      // prompt instead of the raw backend auth message (e.g. "Missing authentication token").
      const errorMsg = status === 401
        ? 'Your session has expired. Please refresh the page and sign in again.'
        : responseData?.message || 'Failed to get a response. Please try again.'
      setError(errorMsg)
      if (freshConversation) setInput(prev => prev || text)
    } finally {
      setSending(false)
      setTimeout(() => inputRef.current?.focus(), 100)
    }
  }, [sending, messages, user, pageContext, location.pathname, isAuthenticated, replayReady, replayContextReady, replayStart])

  const handleSend = useCallback(() => {
    doSend(input)
  }, [input, doSend])

  useEffect(() => {
    if (!isOpen || !replay || replay.kind !== 'approved-calendar-handoff' || replay.surface !== 'panel'
      || replay.path !== location.pathname || input || sending || pageContext?.pageName !== 'Calendar Assistant') return
    if (autoSubmittedReplayRef.current === replay) return
    autoSubmittedReplayRef.current = replay
    setReplay(null)
    window.dispatchEvent(new Event(CALENDAR_HANDOFF_APPROVED_EVENT))
    void doSend(replay.prompt, true)
  }, [isOpen, replay, location.pathname, input, sending, pageContext, setReplay, doSend])

  useEffect(() => {
    if (!pageContext?.onSubmit || sending || replay || replayReady || replayStart !== null) return
    const raw = sessionStorage.getItem(PENDING_RETRY_KEY)
    if (!raw) return

    try {
      const pending = JSON.parse(raw) as { path?: string; prompt?: string }
      if (pending.path !== location.pathname || !pending.prompt) return
      sessionStorage.removeItem(PENDING_RETRY_KEY)
      void doSend(pending.prompt)
    } catch {
      sessionStorage.removeItem(PENDING_RETRY_KEY)
    }
  }, [doSend, location.pathname, pageContext, sending, replay, replayReady, replayStart])

  const setMessageCtas = useCallback((messageIndex: number, ctas: AiAssistantCta[] | undefined) => {
    setMessages(prev => prev.map((message, index) => (index === messageIndex ? { ...message, ctas } : message)))
  }, [])

  const handleCtaClick = useCallback(async (cta: AiAssistantCta, messageIndex: number) => {
    if (cta.autoSubmitCalendarHandoff && sending) return
    if (cta.dismissProposal) {
      setMessageCtas(messageIndex, undefined)
      setMessages(prev => [...prev, { role: 'assistant', content: 'Cancelled. Nothing was changed.', timestamp: new Date() }])
      return
    }
    if (cta.applyProposal) {
      if (sending) return
      const originalCtas = messages[messageIndex]?.ctas
      // Remove the buttons first so the same proposal cannot be approved twice.
      setMessageCtas(messageIndex, undefined)
      setSendingLabel('Applying change...')
      setSending(true)
      try {
        const outcome = await applyPreferenceProposal(cta.applyProposal)
        if (outcome.ok && outcome.applied) {
          if (outcome.applied.type === 'set_timezone') {
            setStoredPrimaryTimezone(outcome.applied.timezone)
            try {
              await refreshProfile()
            } catch (refreshError) {
              console.error('Profile refresh after AI timezone change failed:', refreshError)
            }
          }
          announcePreferenceApplied(outcome.applied)
        } else if (!outcome.ok && outcome.retryable) {
          setMessageCtas(messageIndex, originalCtas)
        }
        setMessages(prev => [...prev, {
          role: 'assistant',
          content: outcome.message,
          timestamp: new Date(),
          action: outcome.ok ? 'Updated' : undefined,
        }])
      } finally {
        setSending(false)
      }
      return
    }
    // A sendPrompt CTA posts a follow-up message (e.g. approving a proposed
    // change) into this chat instead of navigating away.
    if (cta.sendPrompt) {
      void doSend(cta.sendPrompt)
      return
    }
    if (!cta.to) return
    if (pageContext?.beforeNavigate) {
      try {
        const canNavigate = await pageContext.beforeNavigate()
        if (!canNavigate) {
          if (cta.autoSubmitCalendarHandoff) setError('Could not save the open Time Management edit. Stay on this page and try again.')
          return
        }
      } catch (err) {
        if (cta.autoSubmitCalendarHandoff) {
          console.error('Unable to save before calendar handoff:', err)
          setError('Could not save the open Time Management edit. Stay on this page and try again.')
          return
        }
        // A failed pre-navigation save must never trap the user on the current page.
        console.error('beforeNavigate failed; navigating anyway:', err)
      }
    }
    if (cta.retryPrompt) {
      const targetPath = cta.to.split('?')[0]
      sessionStorage.setItem(PENDING_RETRY_KEY, JSON.stringify({ path: targetPath, prompt: cta.retryPrompt }))
    }
    if (cta.prefillPrompt && cta.to === '/calendar') {
      if (cta.autoSubmitCalendarHandoff) setMessageCtas(messageIndex, undefined)
      setReplay({
        path: '/calendar', surface: 'panel', prompt: cta.prefillPrompt,
        kind: cta.autoSubmitCalendarHandoff ? 'approved-calendar-handoff' : 'calendar-handoff',
      })
      window.dispatchEvent(new Event('prepareAiReplay'))
    }
    navigate(cta.to)
  }, [navigate, pageContext, doSend, messages, refreshProfile, sending, setMessageCtas, setReplay])

  const clearChat = () => {
    setMessages([])
    setReplayStart(null)
    setReplayReady(false)
    setCalendarHandoffReady(false)
    setReplayPath(null)
    setError('')
    setSentimentStates({})
    setExpandedFeedbackIdx(null)
    setExpandedSystemIdx(new Set())
    sessionStorage.removeItem(SESSION_KEY)
  }

  // Sentiment feedback helpers
  const _getSentimentState = (idx: number): SentimentState =>
    sentimentStates[idx] || { valence: 0, trust: 0, feedbackText: '', submitted: false, submitting: false }

  const toggleFeedback = (idx: number) => {
    setExpandedFeedbackIdx(prev => prev === idx ? null : idx)
    if (!sentimentStates[idx]) {
      setSentimentStates(prev => ({
        ...prev,
        [idx]: { valence: 0, trust: 0, feedbackText: '', submitted: false, submitting: false },
      }))
    }
  }

  const handleSubmitFeedback = async (idx: number) => {
    const assistantMsg = messages[idx]
    const state = sentimentStates[idx]
    if (!assistantMsg || !state || state.submitted || state.submitting) return

    let userPrompt = ''
    for (let i = idx - 1; i >= 0; i--) {
      if (messages[i].role === 'user') {
        userPrompt = messages[i].content
        break
      }
    }
    if (!userPrompt) return

    setSentimentStates(prev => ({ ...prev, [idx]: { ...prev[idx], submitting: true } }))

    try {
      await apiClient.post('/api/ai-feedback', {
        user_prompt: userPrompt,
        ai_answer: assistantMsg.content,
        sentiment_valence: state.valence,
        sentiment_trust: state.trust,
        feedback_text: state.feedbackText || null,
        ...(isReplayPath(assistantMsg.guidePath)
          ? { source_path: assistantMsg.guidePath, source_surface: 'panel' }
          : {}),
      })
      setSentimentStates(prev => ({ ...prev, [idx]: { ...prev[idx], submitted: true, submitting: false } }))
    } catch {
      setSentimentStates(prev => ({ ...prev, [idx]: { ...prev[idx], submitting: false } }))
    }
  }

  // Basic markdown-like rendering for assistant messages
  const formatMessage = (text: string, guidePath?: string, calendarCta?: AiAssistantCta, messageIndex?: number) => {
    const renderGuideText = (value: string, keyPrefix: string) =>
      value.split(/(\[GUIDE:[a-z0-9-]+\])/g).map((part, index) => {
        const match = /^\[GUIDE:([a-z0-9-]+)\]$/.exec(part)
        if (!match) return <span key={index}>{renderAiMessageLinks(part, `${keyPrefix}-${index}`, calendarCta && messageIndex !== undefined ? (event) => {
          event.preventDefault()
          void handleCtaClick({ ...calendarCta, autoSubmitCalendarHandoff: false }, messageIndex)
        } : undefined)}</span>
        const target = guidePath === location.pathname
          ? getAiGuideTargets(guidePath).find(item => item.id === match[1])
          : undefined
        if (!target) return <span key={index}>[Guidance control unavailable on this page]</span>
        return <GuideTargetButton key={index} target={target} active={isOpen} onUnavailable={setError} onClose={onClose} />
      })
    const parts = text.split(/(```[\s\S]*?```)/g)
    return parts.map((part, i) => {
      if (part.startsWith('```') && part.endsWith('```')) {
        const code = part.slice(3, -3)
        const firstNewline = code.indexOf('\n')
        const codeContent = firstNewline > -1 ? code.slice(firstNewline + 1) : code
        return (
          <pre key={i} className="bg-muted rounded-lg p-2 my-1.5 overflow-x-auto text-[11px]">
            <code>{codeContent}</code>
          </pre>
        )
      }
      const inlineParts = part.split(/(`[^`]+`)/g)
      return (
        <span key={i}>
          {inlineParts.map((ip, j) => {
            if (ip.startsWith('`') && ip.endsWith('`')) {
              return (
                <code key={j} className="bg-muted px-1 py-0.5 rounded text-[11px] font-mono">
                  {ip.slice(1, -1)}
                </code>
              )
            }
            const boldParts = ip.split(/(\*\*[^*]+\*\*)/g)
            return boldParts.map((bp, k) => {
              if (bp.startsWith('**') && bp.endsWith('**')) {
                return <strong key={`${j}-${k}`}>{renderGuideText(bp.slice(2, -2), `${i}-${j}-${k}`)}</strong>
              }
              return <span key={`${j}-${k}`}>{renderGuideText(bp, `${i}-${j}-${k}`)}</span>
            })
          })}
        </span>
      )
    })
  }

  const modelLabel = (() => {
    const preferredId = user?.themePreferences?.aiSettings?.preferredModel || 'openai'
    const opt = AI_MODEL_OPTIONS.find(m => m.id === preferredId)
    if (!opt) return ''
    if (preferredId === 'openai') {
      const provider = status?.provider && status.provider !== 'openai' ? status.provider : opt.provider
      return status?.model ? `${provider} · ${status.model}` : provider
    }
    return `${opt.provider} · ${opt.label}`
  })()

  const panelBody = (
    <>
        {/* Header */}
        <div className="px-4 py-3 border-b border-border shrink-0">
          <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-feature-ai" />
            <div>
              <span className="text-sm font-semibold text-foreground">AI Assistant</span>
              <LearnerHelpIcon size={4} description={<><p className="font-semibold text-info mb-1">Side Panel - AI Assistant</p><p className="mb-1.5">Side panels slide in from the right on every page, giving you quick access to conversational tools without leaving what you're doing.</p><p className="mb-1.5">The AI Assistant adapts its <strong>role</strong> based on which page you are on. There are three roles:</p><ul className="list-disc pl-4 mb-1.5 space-y-1"><li><strong>Guider</strong> - General-purpose guide. Explains features, answers questions about coordination philosophy, and helps with onboarding. Active on most pages.</li><li><strong>Composer</strong> - Message specialist. Helps draft messages, configure distribution targets, create polls, and refine content. Active on the Distribute Messages page.</li><li><strong>Operator</strong> - Operational assistant for Calendar and Time Management. Interprets natural-language commands to set availability, adjust time ranges, configure calendar parameters, and update left-side Time Management tools.</li></ul><p>The current role is highlighted in the header. The role switches automatically when you navigate between pages.</p></>} />
              {(activePageName || modelLabel) && (
                <p className="text-[10px] text-muted-foreground">
                  {activePageName ? `${activePageName}` : ''}
                  {activePageName && modelLabel ? ' · ' : ''}
                  {modelLabel}
                </p>
              )}
            </div>
          </div>
            <div className="flex items-center gap-1">
              <CalendarQuickButtonToggle toolKey="ai" label="AI Assistant" />
              <IconButton
                label="View AI feedback"
                icon={<ExternalLink />}
                onClick={() => {
                  onClose()
                  navigate('/feedback?tab=ai')
                }}
              />
              {messages.length > 0 && (
                <IconButton label="Clear history" icon={<Trash2 />} onClick={clearChat} />
              )}
              <IconButton label="Close" icon={<X />} onClick={onClose} />
            </div>
          </div>

          {/* AI Role pills */}
          <div className="flex items-center gap-1.5 mt-2">
            {AI_ROLE_OPTIONS.map(role => {
              const isActive = role.id === activeRole
              const colorMap: Record<string, { active: string; inactive: string }> = {
                purple: {
                  active: 'bg-feature-ai-subtle text-feature-ai border-feature-ai-muted',
                  inactive: 'bg-muted/40 text-muted-foreground border-transparent hover:bg-muted/70',
                },
                sky: {
                  active: 'bg-info-subtle text-info border-info-muted',
                  inactive: 'bg-muted/40 text-muted-foreground border-transparent hover:bg-muted/70',
                },
                emerald: {
                  active: 'bg-success-subtle text-success border-success-muted',
                  inactive: 'bg-muted/40 text-muted-foreground border-transparent hover:bg-muted/70',
                },
              }
              const colors = colorMap[role.color] || colorMap.purple
              return (
                <span
                  key={role.id}
                  title={role.description}
                  className={`px-2 py-0.5 rounded-full text-[10px] font-medium border transition-colors ${
                    isActive ? colors.active : colors.inactive
                  }`}
                >
                  {role.tag}
                </span>
              )
            })}
          </div>
        </div>
        <MobilePanelSwitcher activePanel="ai" onPanelChange={onPanelChange} />

        {/* Service unavailable warning */}
        {isAuthenticated && status && !status.available && (
          <div className="px-4 py-2 bg-warning-subtle border-b border-warning-muted shrink-0">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-3.5 h-3.5 text-warning mt-0.5 shrink-0" />
              <p className="text-[11px] text-warning">AI service not configured. Contact your administrator.</p>
            </div>
          </div>
        )}

        {/* Sign-in prompt for unauthenticated users */}
        {!isAuthenticated ? (
          <div className="flex-1 flex flex-col items-center justify-center px-6 py-8">
            <Sparkles className="w-10 h-10 text-feature-ai mb-4" />
            <h3 className="text-sm font-semibold mb-2">Sign in to use AI Assistant</h3>
            <p className="text-xs text-muted-foreground text-center mb-6">Create an account or continue as a traveler to chat with the AI assistant.</p>
            <div className="w-full max-w-[220px] space-y-2">
              <Link
                to="/auth/login"
                state={{ from: { pathname: location.pathname } }}
                className="w-full flex items-center justify-center gap-2 px-3 py-2.5 border border-border rounded-lg hover:bg-muted transition-colors text-sm"
              >
                <svg className="w-4 h-4" viewBox="0 0 24 24">
                  <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                  <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                  <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
                  <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
                </svg>
                <span className="font-medium">Continue with Google</span>
              </Link>
              <Link
                to="/auth/login"
                state={{ from: { pathname: location.pathname } }}
                className="w-full flex items-center justify-center gap-2 px-3 py-2.5 bg-warning-subtle border border-warning-muted rounded-lg hover:bg-warning-muted transition-colors text-sm"
              >
                <Compass className="w-4 h-4 text-warning" />
                <span className="font-medium text-warning">Continue as Traveler</span>
              </Link>
            </div>
            <div className="flex items-start gap-1.5 mt-4 text-[10px] text-muted-foreground max-w-[220px]">
              <Info className="w-3 h-3 mt-0.5 shrink-0" />
              <span>Traveler: no email needed, random identity, expires in 64 days</span>
            </div>
          </div>
        ) : (
        <>
        <div ref={scrollContainerRef} className="flex-1 overflow-y-auto px-4 py-4 flex flex-col">
          <div className="mt-auto space-y-3">
          {messages.length === 0 ? (
            <div className="space-y-3">
              <div className="text-center py-6">
                <Sparkles className="w-8 h-8 text-feature-ai mx-auto mb-3" />
                <p className="text-sm font-medium text-foreground mb-1">
                  {activePageName ? `${activePageName} Assistant` : 'AI Assistant'}
                </p>
                <p className="text-xs text-muted-foreground">
                  {activeDescription}
                </p>
              </div>
              <div className="space-y-1.5">
                <p className="text-[10px] text-muted-foreground font-medium uppercase tracking-wider px-1">
                  {pageContext ? 'Try saying:' : 'Try asking:'}
                </p>
                {activeSuggestions.map((q) => (
                  <button
                    key={q}
                    onClick={() => doSend(q)}
                    className="w-full text-left text-xs px-3 py-2 rounded-lg border border-border text-muted-foreground
                               hover:border-feature-ai-muted hover:text-foreground transition-colors"
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((msg, idx) => (
              <div key={idx} className="space-y-2">
                {msg.role === 'system' ? (
                  /* System prompt bubble — Oversight only */
                  <div className="rounded-lg border border-warning-muted bg-warning-subtle mr-6">
                    <Disclosure
                      size="compact"
                      icon={<Eye />}
                      title="System Prompt"
                      expanded={expandedSystemIdx.has(idx)}
                      onToggle={() => setExpandedSystemIdx(prev => {
                        const next = new Set(prev)
                        if (next.has(idx)) next.delete(idx); else next.add(idx)
                        return next
                      })}
                      panelClassName="px-3 pb-3 border-t border-warning-muted"
                    >
                      <pre className="text-[10px] text-muted-foreground whitespace-pre-wrap mt-2 max-h-80 overflow-y-auto font-mono leading-relaxed">{msg.content}</pre>
                    </Disclosure>
                  </div>
                ) : msg.role === 'user' ? (
                  /* User prompt */
                  <div className="min-w-0 rounded-lg p-3 bg-feature-ai-subtle border border-feature-ai-muted ml-6">
                    <div className="flex items-center gap-1.5 mb-1">
                      <MessageSquare className="w-3 h-3 text-feature-ai" />
                      <span className="text-[10px] font-medium text-muted-foreground uppercase tracking-wider">You</span>
                    </div>
                    <div className="text-xs text-foreground"><AiUserMessage content={msg.content} /></div>
                  </div>
                ) : (
                  /* AI Response */
                  <div className="rounded-lg p-3 bg-muted/50 border border-border mr-6">
                    <div className="flex items-center gap-1.5 mb-1">
                      <Sparkles className="w-3 h-3 text-feature-ai" />
                      <span className="text-[10px] font-medium text-muted-foreground uppercase tracking-wider">AI</span>
                      {getActionLabel(msg.action) && (
                        <span className="ml-auto text-[9px] font-medium text-success bg-success-subtle px-1.5 py-0.5 rounded">
                          {getActionLabel(msg.action)}
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-foreground whitespace-pre-wrap">{formatMessage(msg.content, msg.guidePath, msg.ctas?.find(cta => cta.to === '/calendar' && cta.prefillPrompt), idx)}</div>
                    {(msg.ctas || (msg.cta ? [msg.cta] : [])).length > 0 && (
                      <div className="mt-3 flex flex-wrap gap-2">
                        {(msg.ctas || (msg.cta ? [msg.cta] : [])).map((cta, ctaIdx) => (
                          <Button
                            key={`${cta.label}-${ctaIdx}`}
                            emphasis="outline"
                            size="compact"
                            onClick={() => { void handleCtaClick(cta, idx) }}
                            disabled={sending && (
                              ('applyProposal' in cta && Boolean(cta.applyProposal))
                              || ('autoSubmitCalendarHandoff' in cta && Boolean(cta.autoSubmitCalendarHandoff))
                            )}
                          >
                            {cta.label}
                          </Button>
                        ))}
                      </div>
                    )}

                    {/* Sentiment feedback — oversight/admin only */}
                    {sentimentToolEnabled && (
                      <>
                        <Disclosure
                          size="compact"
                          className="mt-2"
                          title={sentimentStates[idx]?.submitted ? 'Feedback submitted' : 'Give feedback'}
                          expanded={expandedFeedbackIdx === idx}
                          onToggle={() => toggleFeedback(idx)}
                          panelId={`ai-guide-feedback-${idx}`}
                        />

                        {expandedFeedbackIdx === idx && sentimentStates[idx] && (
                          <div id={`ai-guide-feedback-${idx}`} className="mt-2 pt-2 border-t border-border space-y-2">
                            {sentimentStates[idx].submitted ? (
                              <div className="flex items-center gap-1.5 text-xs text-success">
                                <CheckCircle className="w-3.5 h-3.5" />
                                Thank you for your feedback!
                              </div>
                            ) : (
                              <>
                                <div className="flex justify-center">
                                  <SentimentGrid
                                    valence={sentimentStates[idx].valence}
                                    trust={sentimentStates[idx].trust}
                                    onChange={(v, t) =>
                                      setSentimentStates(prev => ({
                                        ...prev,
                                        [idx]: { ...prev[idx], valence: v, trust: t },
                                      }))
                                    }
                                    size={160}
                                    disabled={sentimentStates[idx].submitting}
                                  />
                                </div>
                                <textarea
                                  ref={(el) => autoGrowTextarea(el)}
                                  value={sentimentStates[idx].feedbackText}
                                  onChange={(e) =>
                                    {
                                      autoGrowTextarea(e.currentTarget)
                                      setSentimentStates(prev => ({
                                        ...prev,
                                        [idx]: { ...prev[idx], feedbackText: e.target.value },
                                      }))
                                    }
                                  }
                                  onFocus={(e) => autoGrowTextarea(e.currentTarget)}
                                  placeholder="Optional: any additional thoughts..."
                                  rows={2}
                                  disabled={sentimentStates[idx].submitting}
                                  className="w-full px-2 py-1.5 border border-border rounded text-xs bg-background text-foreground resize-none overflow-hidden focus:ring-1 focus:ring-feature-ai outline-hidden disabled:opacity-50 leading-5"
                                />
                                <div className="flex items-start gap-1.5 text-[10px] text-muted-foreground">
                                  <Info className="h-3 w-3 shrink-0 mt-0.5" />
                                  <span>Prompt, AI answer, sentiment data, and the source page will be stored and visible to admins.</span>
                                </div>
                                <Button
                                  intent="primary"
                                  size="compact"
                                  fullWidth
                                  onClick={() => handleSubmitFeedback(idx)}
                                  loading={sentimentStates[idx].submitting}
                                  icon={<Send className="w-3 h-3" />}
                                >
                                  Submit Feedback
                                </Button>
                              </>
                            )}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            ))
          )}

          {sending && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground px-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-feature-ai" />
              {sendingLabel}
            </div>
          )}

          <div ref={messagesEndRef} />
          </div>
        </div>

        {/* Error bar */}
        {error && (
          <div className="px-4 py-2 bg-danger-subtle border-y border-danger-muted shrink-0">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs text-danger flex-1">{error}</p>
              <IconButton label="Dismiss error" icon={<X />} intent="danger" size="micro" onClick={() => setError('')} />
            </div>
          </div>
        )}

        {/* Input bar */}
        <div className="px-3 py-3 border-t border-border shrink-0">
          {replay?.surface === 'panel' && replay.path === location.pathname && input && (
            <div className="mb-2 text-xs text-warning" role="status">
              Your draft is unchanged. Send or clear it to load the {replay.kind?.includes('calendar-handoff') ? 'calendar request' : 'replay prompt'}.
              <Button emphasis="ghost" size="micro" onClick={() => setReplay(null)}>Cancel {replay.kind?.includes('calendar-handoff') ? 'request' : 'replay'}</Button>
            </div>
          )}
          {replayReady && (
            <p className="mb-2 text-xs text-info" role="status">
              {calendarHandoffReady ? 'Calendar request ready.' : 'Replay ready.'} Review the prompt and send when ready; earlier chat history will not be sent.
              {!replayContextReady && ' Waiting for the page assistant to load.'}
            </p>
          )}
          {remaining !== null && limit !== null && (
            <p className="text-[10px] text-muted-foreground mb-1.5 px-1">
              AI prompts left today: {remaining} of {limit}
            </p>
          )}
          <div className="flex gap-2 items-end border border-border rounded-lg px-3 py-2
                          focus-within:border-feature-ai-muted transition-colors bg-background">
            <textarea
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              rows={1}
              aria-label="Message to AI"
              aria-describedby="ai-panel-message-length"
              aria-invalid={input.length > AI_MESSAGE_MAX_LENGTH || undefined}
              placeholder={
                remaining === 0
                  ? 'Daily AI limit reached'
                  : status && !status.available
                    ? 'AI service not configured'
                    : activePlaceholder
              }
              disabled={remaining === 0 || (status !== null && !status.available)}
              className="min-w-0 flex-1 max-h-40 bg-transparent outline-hidden text-xs text-foreground placeholder-muted-foreground/50 disabled:opacity-50 resize-none overflow-y-auto leading-5"
            />
            <span className={replayReady ? 'rounded-md ring-2 ring-feature-ai motion-safe:animate-pulse motion-reduce:animate-none' : ''}>
            <button
              onClick={handleSend}
              aria-label="Send message"
              disabled={!input.trim() || sending || remaining === 0 || (status !== null && !status.available) || (replayReady && !replayContextReady)}
              className="p-1.5 rounded-md bg-linear-to-br from-feature-ai to-info text-info-foreground disabled:opacity-40 disabled:cursor-not-allowed transition-colors shrink-0"
            >
              {sending ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Send className="w-3.5 h-3.5" />
              )}
            </button>
            </span>
          </div>
          <p id="ai-panel-message-length" className={input.length > AI_MESSAGE_MAX_LENGTH ? 'text-[10px] text-danger mt-1.5' : 'text-[10px] text-muted-foreground mt-1.5'}>
            {input.length} / {AI_MESSAGE_MAX_LENGTH} characters
          </p>
          <p className="text-[9px] text-muted-foreground mt-1.5 text-center">AI responses may be inaccurate.</p>
        </div>
        </>
        )}
    </>
  )

  // When a host is registered (mailbox automation stack), the single panel instance
  // portals into it so it renders below the configuration instead of on the far right.
  if (assistantHost && isOpen) {
    return createPortal(
      <div className="flex h-full min-h-0 w-full flex-col bg-card">{panelBody}</div>,
      assistantHost,
    )
  }

  return (
    <aside
      data-testid="ai-guide-side-panel"
      className={`
        fixed inset-y-0 right-0 ${SHELL_LAYER_CLASS.sidePanel} w-screen transition-transform duration-300 ease-in-out
        ${isOpen ? 'translate-x-0 pointer-events-auto sm:w-88 md:w-96' : 'translate-x-full pointer-events-none sm:w-0'}
        sm:sticky sm:top-0 sm:h-screen sm:shrink-0 sm:overflow-hidden sm:translate-x-0 sm:pointer-events-auto
      `}
    >
      <div className="ml-auto h-full w-screen flex flex-col bg-card border-l border-border shadow-xl sm:w-88 sm:min-w-88 md:w-96 md:min-w-[24rem]">
        {panelBody}
      </div>
    </aside>
  )
}
