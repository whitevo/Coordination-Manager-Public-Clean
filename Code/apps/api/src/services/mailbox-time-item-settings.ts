import { ValidationError } from '../middleware/error-handler.js'
import { sanitizeString, sanitizeUUID } from '../middleware/validation.js'

export interface MailboxTimeItemSettings {
  enabled: boolean
  duration_minutes: number
  category_ids: string[]
  generate_description: boolean
  prompt: string
}

export function parseMailboxTimeItemSettings(input: unknown): MailboxTimeItemSettings {
  if (input === undefined) {
    return { enabled: false, duration_minutes: 30, category_ids: [], generate_description: false, prompt: '' }
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ValidationError('Time Item settings must be an object')
  }
  const value = input as Record<string, unknown>
  if (typeof value.enabled !== 'boolean' || typeof value.generate_description !== 'boolean') {
    throw new ValidationError('Time Item toggles must be boolean')
  }
  if (typeof value.duration_minutes !== 'number' || !Number.isInteger(value.duration_minutes) ||
      value.duration_minutes < 1 || value.duration_minutes > 1440) {
    throw new ValidationError('Time Item duration must be 1-1440 whole minutes')
  }
  if (!Array.isArray(value.category_ids) || value.category_ids.length > 100 ||
      value.category_ids.some((id: unknown) => !sanitizeUUID(id))) {
    throw new ValidationError('Time Item categories must be valid UUIDs (maximum 100)')
  }
  if (typeof value.prompt !== 'string' || value.prompt.length > 1000) {
    throw new ValidationError('Time Item prompt must be text of at most 1000 characters')
  }
  const prompt = sanitizeString(value.prompt, 1000) || ''
  if (value.enabled && value.generate_description && !prompt) {
    throw new ValidationError('Enter a prompt for the AI-generated Time Item description')
  }
  return {
    enabled: value.enabled,
    duration_minutes: value.duration_minutes,
    category_ids: Array.from(new Set(value.category_ids as string[])),
    generate_description: value.generate_description,
    prompt,
  }
}
