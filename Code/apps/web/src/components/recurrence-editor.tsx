import { useId, type ReactNode } from 'react'
import { Repeat2 } from 'lucide-react'
import { Disclosure, ToggleButton } from '@/components/ui'
import { formatRecurrenceSummary, getWeekOfMonth } from '@/lib/recurrence'
import type { RecurrenceRule, RecurrenceType, RecurrenceUnit, RecurrenceEndType } from '@/lib/recurrence'

function getRecurrenceWeekdayIndex(date: Date): number {
  const jsDay = date.getUTCDay()
  return jsDay === 0 ? 6 : jsDay - 1
}

interface RecurrenceEndOptionsProps {
  rule: RecurrenceRule
  updateRule: (patch: Partial<RecurrenceRule>) => void
  readOnly?: boolean
  conditionalSeries?: boolean
}

function RecurrenceEndOptions({ rule, updateRule, readOnly = false, conditionalSeries = false }: RecurrenceEndOptionsProps) {
  return (
    <div>
      <label className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Ends</label>
      <div className="grid grid-cols-2 gap-1.5">
        {(['never', 'on', 'after', 'whenCompleted'] as RecurrenceEndType[]).map((endType) => (
          <ToggleButton
            key={endType}
            size="compact"
            disabled={readOnly || (conditionalSeries && endType !== 'whenCompleted')}
            pressed={(rule.endType || 'never') === endType}
            onPressedChange={() => updateRule({ endType })}
          >
            {endType === 'never' ? 'Never' : endType === 'on' ? 'On date' : endType === 'after' ? 'After #' : 'When marked as completed'}
          </ToggleButton>
        ))}
      </div>

      {(rule.endType || 'never') === 'on' && (
        <div className="mt-2">
          <input
            type="date"
            aria-label="Recurrence end date"
            value={rule.endDate || ''}
            disabled={readOnly}
            onChange={(event) => updateRule({ endDate: event.target.value })}
            className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-xs text-foreground"
          />
        </div>
      )}

      {(rule.endType || 'never') === 'after' && (
        <div className="mt-2 flex items-center gap-1.5">
          <span className="text-[11px] text-muted-foreground">After</span>
          <input
            type="number"
            aria-label="Recurrence occurrence count"
            min={1}
            max={500}
            value={rule.endCount || 1}
            disabled={readOnly}
            onChange={(event) => updateRule({ endCount: Math.max(1, Number.parseInt(event.target.value, 10) || 1) })}
            className="w-20 rounded-md border border-border bg-background px-2 py-1.5 text-xs text-foreground"
          />
          <span className="text-[11px] text-muted-foreground">occurrences</span>
        </div>
      )}
    </div>
  )
}

interface RecurrenceEditorProps {
  value: RecurrenceRule
  onChange: (nextRule: RecurrenceRule) => void
  expanded: boolean
  onExpandedChange: (nextExpanded: boolean) => void
  dateSeed: string
  readOnly?: boolean
  compact?: boolean
  conditionalSeries?: boolean
  headerAction?: ReactNode
  leadingControl?: ReactNode
  leadingContent?: ReactNode
  stackHeaderAction?: boolean
}

export function RecurrenceEditor({ value, onChange, expanded, onExpandedChange, dateSeed, readOnly = false, compact = false, conditionalSeries = false, headerAction, leadingControl, leadingContent, stackHeaderAction = false }: RecurrenceEditorProps) {
  const updateRule = (patch: Partial<RecurrenceRule>) => onChange({ ...value, ...patch })
  const seedDate = new Date(dateSeed)
  const recurrencePanelId = `${useId()}-recurrence-panel`

  return (
    <div className={`overflow-hidden rounded-lg border border-border ${compact ? 'bg-background' : 'bg-card'}`}>
      <div className={leadingControl ? 'grid grid-cols-2 items-start gap-2 p-1' : 'bg-muted/50'}>
        {leadingControl && <div className="rounded-md bg-muted/50">{leadingControl}</div>}
        <div className={`flex min-w-0 items-center ${leadingControl ? 'rounded-md bg-muted/50' : ''}`}>
          {headerAction && !stackHeaderAction && <div className="max-w-[60%] shrink-0 py-1 pl-2">{headerAction}</div>}
          <Disclosure
            size="compact"
            className="min-w-0 flex-1"
            title="Recurrence"
            icon={headerAction && !stackHeaderAction ? undefined : <Repeat2 />}
            trailing={value.type !== 'none' ? (
              <>
                {leadingControl && (
                  <span className={`h-2 w-2 rounded-full bg-primary ${headerAction ? '' : 'sm:hidden'}`} title={formatRecurrenceSummary(value)} aria-label={formatRecurrenceSummary(value)} />
                )}
                <span className={`${leadingControl ? headerAction ? 'hidden' : 'hidden max-w-24 sm:inline-block' : ''} truncate rounded-full bg-primary-subtle px-1.5 py-0.5 text-[10px] font-semibold text-primary`}>
                  {formatRecurrenceSummary(value)}
                </span>
              </>
            ) : undefined}
            expanded={expanded}
            onToggle={(next) => onExpandedChange(next)}
            panelId={recurrencePanelId}
          />
        </div>
      </div>

      {stackHeaderAction && headerAction && <div className="px-3 py-1">{headerAction}</div>}
      {leadingContent}
      {expanded && (
        <div id={recurrencePanelId} className="space-y-3 p-3">
          <div className="grid grid-cols-3 gap-1">
            {(['none', 'weekly', 'biweekly', 'monthly', 'monthlyWeek', 'custom'] as RecurrenceType[]).map((type) => (
              <ToggleButton
                key={type}
                size="compact"
                disabled={readOnly || (conditionalSeries && type === 'none')}
                pressed={value.type === type}
                onPressedChange={() => {
                  const nextRule: RecurrenceRule = {
                    ...value,
                    type,
                    ...(type === 'custom'
                      ? {
                          interval: value.interval || 1,
                          unit: value.unit || 'week',
                          weekDays: value.weekDays || [getRecurrenceWeekdayIndex(seedDate)],
                          endType: value.endType || 'never',
                        }
                      : {}),
                    ...(type === 'monthlyWeek'
                      ? {
                          monthWeeks: value.monthWeeks && value.monthWeeks.length > 0 ? value.monthWeeks : [getWeekOfMonth(seedDate)],
                          endType: value.endType || 'never',
                        }
                      : {}),
                  }
                  onChange(nextRule)
                }}
              >
                {type === 'none' ? 'None' : type === 'weekly' ? 'Weekly' : type === 'biweekly' ? 'Bi-wkly' : type === 'monthly' ? 'Monthly' : type === 'monthlyWeek' ? 'Month wk' : 'Custom'}
              </ToggleButton>
            ))}
          </div>

          {value.type === 'monthlyWeek' && (() => {
            const weekLabels = ['1st', '2nd', '3rd', '4th']
            const selectedWeekday = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'][getRecurrenceWeekdayIndex(seedDate)]
            return (
              <div className="space-y-2 border-t border-border pt-2">
                <p className="text-[11px] text-muted-foreground">
                  Repeats on the selected occurrence(s) of {selectedWeekday} in the month (e.g. "2nd" = the 2nd {selectedWeekday} of that month).
                </p>
                <div className="grid grid-cols-4 gap-1">
                  {weekLabels.map((label, index) => {
                    const weekNumber = index + 1
                    const selected = (value.monthWeeks || []).includes(weekNumber)
                    return (
                      <ToggleButton
                        key={weekNumber}
                        size="compact"
                        disabled={readOnly}
                        title={`${label} ${selectedWeekday} of the month`}
                        pressed={selected}
                        onPressedChange={() => {
                          const current = value.monthWeeks || []
                          const next = selected ? current.filter((entry) => entry !== weekNumber) : [...current, weekNumber].sort((a, b) => a - b)
                          updateRule({ monthWeeks: next.length > 0 ? next : [weekNumber] })
                        }}
                      >
                        {label}
                      </ToggleButton>
                    )
                  })}
                </div>
              </div>
            )
          })()}


          {value.type === 'custom' && (
            <div className="space-y-2 border-t border-border pt-2">
              <div className="flex items-center gap-1.5">
                <span className="whitespace-nowrap text-[11px] text-muted-foreground">Every</span>
                <input
                  type="number"
                  aria-label="Recurrence interval"
                  min={1}
                  max={99}
                  value={value.interval || 1}
                  disabled={readOnly}
                  onChange={(event) => updateRule({ interval: Math.max(1, Number.parseInt(event.target.value, 10) || 1) })}
                  className="w-12 rounded-md border border-border bg-background px-1 py-0.5 text-center text-[11px] text-foreground"
                />
                <select
                  aria-label="Recurrence unit"
                  value={value.unit || 'week'}
                  disabled={readOnly}
                  onChange={(event) => updateRule({ unit: event.target.value as RecurrenceUnit })}
                  className="min-w-0 flex-1 rounded-md border border-border bg-background px-1 py-0.5 text-[11px] text-foreground"
                >
                  <option value="day">day</option>
                  <option value="week">week</option>
                  <option value="month">month</option>
                </select>
              </div>

              {value.unit === 'week' && (
                <div>
                  <p className="mb-1 text-[11px] text-muted-foreground">On</p>
                  <div className="flex gap-0.5">
                    {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((label, index) => {
                      const selected = (value.weekDays || []).includes(index)
                      return (
                        <ToggleButton
                          key={`${label}-${index}`}
                          size="compact"
                          disabled={readOnly}
                          title={['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'][index]}
                          pressed={selected}
                          onPressedChange={() => {
                            const current = value.weekDays || []
                            const next = selected ? current.filter((entry) => entry !== index) : [...current, index].sort((a, b) => a - b)
                            updateRule({ weekDays: next.length > 0 ? next : [index] })
                          }}
                        >
                          {label}
                        </ToggleButton>
                      )
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          <RecurrenceEndOptions rule={value} updateRule={updateRule} readOnly={readOnly} conditionalSeries={conditionalSeries} />
        </div>
      )}
    </div>
  )
}
