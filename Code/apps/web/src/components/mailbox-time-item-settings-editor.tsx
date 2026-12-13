import { useEffect, useState } from 'react'
import { Button, Switch } from '@/components/ui'
import {
  loadMailboxTimeItemTargets,
  type MailboxTimeItemSettings,
  type MailboxTimeItemTargets,
} from '@/pages/mailbox-time-item'

interface MailboxTimeItemSettingsEditorProps {
  value: MailboxTimeItemSettings
  onChange: (value: MailboxTimeItemSettings) => void
  disabled?: boolean
}

export function MailboxTimeItemSettingsEditor({ value, onChange, disabled }: MailboxTimeItemSettingsEditorProps) {
  const [targets, setTargets] = useState<MailboxTimeItemTargets | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!value.enabled) return
    let cancelled = false
    setError(null)
    setTargets(null)
    const load = async () => {
      try {
        const next = await loadMailboxTimeItemTargets()
        if (!cancelled) setTargets(next)
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not load Time Management categories.')
      }
    }
    void load()
    return () => { cancelled = true }
  }, [value.enabled, attempt])

  return (
    <div className="space-y-2 border-t border-border pt-2 text-xs">
      <Switch
        variant="card"
        size="compact"
        label="Enable Time Item quick button"
        checked={value.enabled}
        disabled={disabled}
        onCheckedChange={(enabled) => onChange({ ...value, enabled })}
      >
        Create Time Item when this tag is applied
      </Switch>
      {value.enabled && (
        <>
          <label className="block space-y-1">
            <span>Duration (minutes)</span>
            <input
              type="number"
              min={1}
              max={1440}
              step={1}
              value={Number.isNaN(value.duration_minutes) ? '' : value.duration_minutes}
              disabled={disabled}
              onChange={(event) => onChange({ ...value, duration_minutes: event.target.valueAsNumber })}
              className="w-full rounded-md border border-border bg-background px-2 py-1.5"
            />
          </label>
          <p className="text-muted-foreground">
            Starts now in your active Time Management mode{targets ? ` (${targets.modeName})` : ''}.
            The email subject becomes the title.
            Quick buttons apply this tag. Applied tags hide the quick button.
          </p>
          {!targets && !error && <p role="status">Loading categories...</p>}
          {error && (
            <div role="alert" className="space-y-1 text-danger">
              <p>{error}</p>
              <Button size="compact" emphasis="outline" onClick={() => setAttempt((current) => current + 1)}>
                Retry categories
              </Button>
            </div>
          )}
          {targets && (
            <fieldset className="space-y-1" disabled={disabled}>
              <legend className="mb-1 font-medium">Time Item categories (optional)</legend>
              {targets.categories.length === 0 && <p className="text-muted-foreground">No categories in this mode.</p>}
              {[
                ...targets.categories,
                ...value.category_ids
                  .filter((id) => !targets.categories.some((category) => category.id === id))
                  .map((id) => ({ id, mode_id: '', label: 'Unavailable category - remove before creating items' })),
              ].map((category) => (
                <label key={category.id} className="flex items-center gap-2 py-1">
                  <input
                    type="checkbox"
                    checked={value.category_ids.includes(category.id)}
                    onChange={(event) => onChange({
                      ...value,
                      category_ids: event.target.checked
                        ? [...value.category_ids, category.id]
                        : value.category_ids.filter((id) => id !== category.id),
                    })}
                  />
                  {category.label}
                </label>
              ))}
            </fieldset>
          )}
          <Switch
            variant="card"
            size="compact"
            label="Generate Time Item description with AI"
            checked={value.generate_description}
            disabled={disabled}
            onCheckedChange={(generate_description) => onChange({ ...value, generate_description })}
          >
            Generate description with AI
          </Switch>
          {value.generate_description && (
            <>
              <label className="block space-y-1">
                <span>Description prompt</span>
                <textarea
                  value={value.prompt}
                  maxLength={1000}
                  rows={4}
                  disabled={disabled}
                  onChange={(event) => onChange({ ...value, prompt: event.target.value })}
                  placeholder="Extract the task, relevant details, and next steps from this email."
                  className="w-full rounded-md border border-border bg-background px-2 py-1.5"
                />
              </label>
              <p className="text-muted-foreground">
                Sends this email's stored text and your prompt to the configured AI provider.
                Uses your mailbox AI draft allowance. Without AI, the description is empty.
              </p>
            </>
          )}
        </>
      )}
    </div>
  )
}
