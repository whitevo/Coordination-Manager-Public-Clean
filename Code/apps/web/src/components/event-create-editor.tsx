import { useEffect, useRef, useState } from 'react'
import { isAxiosError } from 'axios'
import { Clock3, Loader2, MapPin, Save } from 'lucide-react'
import { MarkdownComposer } from '@/components/lazy-time-management-editor'
import { RecurrenceEditor } from '@/components/recurrence-editor'
import { Button, Disclosure, Switch, ToggleButton } from '@/components/ui'
import { Dialog } from '@/components/ui/Dialog'
import { useToast } from '@/components/Toast'
import { dedupedGet } from '@/lib/api-client'
import { buildEventLocationFields } from '@/lib/event-location'
import type { EventCreateRange } from '@/lib/event-create-range'
import type { RecurrenceRule } from '@/lib/recurrence'

export interface EventCreatePayload {
  title: string
  description: string | null
  location: string | null
  meeting_link: string | null
  start_time: string
  end_time: string
  is_public: boolean
  recurrence_rule: RecurrenceRule
  source_id: string
}

interface CalendarMode {
  id: string
  name: string
}

interface EventCreateEditorProps {
  range: EventCreateRange
  intervalMinutes: number
  isPhoneLayout: boolean
  onClose: () => void
  onSave: (payload: EventCreatePayload, modeName: string) => Promise<void>
}

function parseTime(date: string, time: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return null
  const value = new Date(`${date}T${time}:00Z`)
  return Number.isFinite(value.getTime()) && value.toISOString().slice(0, 16) === `${date}T${time}` ? value : null
}

export function EventCreateEditor({ range, intervalMinutes, isPhoneLayout, onClose, onSave }: EventCreateEditorProps) {
  const { showToast } = useToast()
  const titleRef = useRef<HTMLInputElement>(null)
  const savingRef = useRef(false)
  const [draft, setDraft] = useState({
    title: '', description: '', location: '',
    start_date: range.start.slice(0, 10), start_time: range.start.slice(11, 16),
    end_date: range.end.slice(0, 10), end_time: range.end.slice(11, 16),
    is_public: false,
  })
  const [recurrenceRule, setRecurrenceRule] = useState<RecurrenceRule>({ type: 'none' })
  const [showRecurrence, setShowRecurrence] = useState(false)
  const [showAdjuster, setShowAdjuster] = useState(true)
  const [showLocation, setShowLocation] = useState(false)
  const [step, setStep] = useState(1)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [modes, setModes] = useState<CalendarMode[]>([])
  const [modeId, setModeId] = useState('')
  const [modesLoading, setModesLoading] = useState(true)
  const [modesError, setModesError] = useState<string | null>(null)
  const [modesLoadAttempt, setModesLoadAttempt] = useState(0)
  useEffect(() => {
    let active = true
    const loadModes = async () => {
      setModesLoading(true)
      setModesError(null)
      try {
        const { data } = await dedupedGet<{ modes: CalendarMode[]; activeModeId?: string }>('/api/time-management/modes')
        if (!Array.isArray(data.modes) || data.modes.length === 0 || data.modes.some(mode => !mode.id || !mode.name)) {
          throw new Error('No Calendar Modes are available. Open Time Management to create one, then retry.')
        }
        if (!active) return
        setModes(data.modes)
        setModeId(previous => data.modes.some(mode => mode.id === previous) ? previous
          : data.modes.find(mode => mode.id === data.activeModeId)?.id || data.modes[0].id)
      } catch (err: unknown) {
        if (!active) return
        console.error('Failed to load Calendar Modes:', err)
        setModesError(err instanceof Error ? err.message : 'Failed to load Calendar Modes. Please retry.')
      } finally {
        if (active) setModesLoading(false)
      }
    }
    void loadModes()
    return () => { active = false }
  }, [modesLoadAttempt])
  const selectedMode = modes.find(mode => mode.id === modeId)
  const start = parseTime(draft.start_date, draft.start_time)
  const end = parseTime(draft.end_date, draft.end_time)
  const timeError = !start || !end ? 'Enter valid start and end dates and times.'
    : end <= start ? 'End time must be after start time.' : null
  const recurrenceError = recurrenceRule.type === 'none' ? null
    : recurrenceRule.endType === 'on' && (!recurrenceRule.endDate || recurrenceRule.endDate < draft.start_date)
      ? 'Choose a recurrence end date on or after the event start date.'
      : null
  const error = timeError || recurrenceError || saveError

  const adjustEdge = (edge: 'start' | 'end', direction: number) => {
    const current = edge === 'start' ? start : end
    if (!current) return
    const adjusted = new Date(current.getTime() + direction * intervalMinutes * step * 60_000)
    if ((edge === 'start' && end && adjusted >= end) || (edge === 'end' && start && adjusted <= start)) {
      setSaveError('End time must be after start time.')
      return
    }
    setSaveError(null)
    const iso = adjusted.toISOString()
    setDraft(previous => ({ ...previous, [`${edge}_date`]: iso.slice(0, 10), [`${edge}_time`]: iso.slice(11, 16) }))
  }

  const save = async () => {
    if (savingRef.current) return
    if (!draft.title.trim() || !start || !end || timeError || recurrenceError || !selectedMode || modesLoading || modesError) {
      setSaveError(timeError || recurrenceError || (!selectedMode ? 'Choose a Calendar Mode before creating the event.' : 'Enter an event title.'))
      return
    }
    savingRef.current = true
    setSaving(true)
    setSaveError(null)
    try {
      await onSave({
        title: draft.title.trim(),
        description: draft.description || null,
        ...buildEventLocationFields(draft.location),
        start_time: start.toISOString(),
        end_time: end.toISOString(),
        is_public: draft.is_public,
        recurrence_rule: recurrenceRule,
        source_id: selectedMode.id,
      }, selectedMode.name)
    } catch (err: unknown) {
      const data: unknown = isAxiosError(err) ? err.response?.data : null
      const message = data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
        ? data.error : 'Failed to create event. Your draft has been kept; please try again.'
      console.error('Failed to create event:', err)
      setSaveError(message)
      showToast(message, 'error')
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  const actions = (
    <div className="flex flex-wrap gap-2">
      <Button emphasis="outline" disabled={saving} onClick={onClose} className={isPhoneLayout ? 'min-h-11 flex-1' : undefined}>Cancel</Button>
      <Button
        intent="primary"
        disabled={saving || modesLoading || Boolean(modesError) || !selectedMode}
        onClick={() => { void save() }}
        className={isPhoneLayout ? 'min-h-11 flex-1' : undefined}
        icon={saving ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:[animation-duration:2s]" /> : <Save className="h-4 w-4" />}
      >
        {saving ? 'Saving...' : 'Create'}
      </Button>
    </div>
  )

  return (
    <Dialog
      open
      title="Create Event"
      description={`${draft.start_date} ${draft.start_time} - ${draft.end_date} ${draft.end_time} (UTC)`}
      kind="focusModal"
      size="3xl"
      scrollBody
      initialFocusRef={titleRef}
      onClose={() => { if (!savingRef.current) onClose() }}
      dismissible={!saving}
      closeOnScrimClick={false}
      headerActions={isPhoneLayout ? undefined : actions}
      footer={isPhoneLayout ? actions : undefined}
    >
      <fieldset disabled={saving} className="min-w-0 space-y-3">
        <div>
          {modesLoading ? <p role="status" className="text-sm text-muted-foreground">Loading Calendar Modes...</p>
            : modesError ? (
              <div className="space-y-2">
                <p role="alert" className="text-sm text-danger">{modesError}</p>
                <Button emphasis="outline" size="compact" onClick={() => setModesLoadAttempt(previous => previous + 1)}>Retry Calendar Modes</Button>
              </div>
            ) : modes.length > 1 ? (
              <>
                <label htmlFor="create-event-mode" className="mb-1 block text-xs font-semibold text-muted-foreground">Calendar Mode</label>
                <select id="create-event-mode" value={modeId} onChange={event => setModeId(event.target.value)}
                  className="w-full rounded-md border border-border bg-background px-2.5 py-2 text-sm">
                  {modes.map(mode => <option key={mode.id} value={mode.id}>{mode.name}</option>)}
                </select>
                <p className="mt-1 text-xs text-muted-foreground">Choose where to create this event. This does not switch your active Time Management mode.</p>
              </>
            ) : <p className="text-sm text-muted-foreground">Calendar Mode: {selectedMode?.name}</p>}
        </div>
        <div className="overflow-hidden rounded-lg border border-border bg-card">
          <Disclosure title="Adjust selection time" size="compact" icon={<Clock3 />} expanded={showAdjuster} onToggle={setShowAdjuster}>
            <div className="space-y-3 p-3">
              <p className="text-xs text-muted-foreground">Times use the grid's UTC dates. You can extend the event across days here.</p>
              <div className="grid grid-cols-2 gap-3">
                {(['start', 'end'] as const).map(edge => (
                  <div key={edge} className="space-y-2">
                    <label className="block text-xs font-semibold" htmlFor={`create-event-${edge}-date`}>{edge === 'start' ? 'Start Date' : 'End Date'}</label>
                    <input id={`create-event-${edge}-date`} type="date" value={draft[`${edge}_date`]}
                      onChange={event => { setSaveError(null); setDraft(previous => ({ ...previous, [`${edge}_date`]: event.target.value })) }}
                      className="w-full min-w-0 rounded-md border border-border bg-background px-2.5 py-2 text-sm" />
                    <label className="block text-xs font-semibold" htmlFor={`create-event-${edge}-time`}>{edge === 'start' ? 'Start Time' : 'End Time'} (UTC)</label>
                    <input id={`create-event-${edge}-time`} type="time" value={draft[`${edge}_time`]}
                      onChange={event => { setSaveError(null); setDraft(previous => ({ ...previous, [`${edge}_time`]: event.target.value })) }}
                      className="w-full min-w-0 rounded-md border border-border bg-background px-2.5 py-2 text-sm" />
                  </div>
                ))}
              </div>
              <div>
                <span className="mb-1 block text-xs font-semibold">Step interval</span>
                <div className="grid grid-cols-3 gap-1">
                  {[1, 2, 4].map(multiplier => (
                    <ToggleButton key={multiplier} size="compact" pressed={step === multiplier} onPressedChange={() => setStep(multiplier)}>
                      {intervalMinutes * multiplier}m
                    </ToggleButton>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {(['start', 'end'] as const).flatMap(edge => [-1, 1].map(direction => (
                  <Button key={`${edge}-${direction}`} emphasis="outline" size="compact" onClick={() => adjustEdge(edge, direction)}>
                    {edge === 'start' ? 'Start' : 'End'} {direction < 0 ? '-' : '+'}{intervalMinutes * step}m
                  </Button>
                )))}
              </div>
            </div>
          </Disclosure>
        </div>
        <div>
          <label htmlFor="create-event-title" className="mb-1 block text-xs font-semibold text-muted-foreground">Event title</label>
          <input id="create-event-title" ref={titleRef} value={draft.title} placeholder="Type Title for Event"
            onChange={event => { setSaveError(null); setDraft(previous => ({ ...previous, title: event.target.value })) }}
            className="w-full rounded-md border border-border bg-background px-2.5 py-2 text-sm" />
        </div>
        <RecurrenceEditor value={recurrenceRule} onChange={setRecurrenceRule} expanded={showRecurrence}
          onExpandedChange={setShowRecurrence} dateSeed={start?.toISOString() || range.start} readOnly={saving} />
        {showLocation && (
          <div>
            <label htmlFor="create-event-location" className="mb-1 block text-xs font-semibold text-muted-foreground">Location / meeting link</label>
            <input id="create-event-location" value={draft.location} placeholder="Add a location or meeting link"
              onChange={event => setDraft(previous => ({ ...previous, location: event.target.value }))}
              className="w-full rounded-md border border-border bg-background px-2.5 py-2 text-sm" />
          </div>
        )}
        <MarkdownComposer value={draft.description} onChange={description => setDraft(previous => ({ ...previous, description }))}
          placeholder="Write notes, paste documents, and organize them with markdown."
          compact={isPhoneLayout} readOnly={saving}
          toolbarExtra={<ToggleButton size="compact" pressed={showLocation} onPressedChange={setShowLocation} disabled={saving}>
            <MapPin className="h-3.5 w-3.5" />Location
          </ToggleButton>} />
        <Switch checked={draft.is_public} onCheckedChange={is_public => setDraft(previous => ({ ...previous, is_public }))}
          label="Publish to Events Calendar" variant="card" disabled={saving}>Publish to Events Calendar</Switch>
      </fieldset>
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
    </Dialog>
  )
}
