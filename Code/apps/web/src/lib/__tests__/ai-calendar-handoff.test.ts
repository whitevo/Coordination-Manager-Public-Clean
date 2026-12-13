import { describe, expect, it } from 'vitest'
import { isCoordinationCalendarCreationRequest } from '../ai-calendar-handoff'

describe('Coordination Calendar creation intent', () => {
  it.each([
    'Create a new Coordination Calendar between 7 UTC to 14 UTC from Monday to Friday',
    'Please create a shared Coordination Calendar for our team',
    'Set up a new shared coordination calendar',
    'Make for me a new shared coordination calendar',
  ])('recognizes %s', (message) => {
    expect(isCoordinationCalendarCreationRequest(message)).toBe(true)
  })

  it.each([
    'Create a new Coordination Calendar meeting tomorrow',
    'Create a meeting in a new Coordination Calendar',
    'Create a Coordination Calendar event',
    'Do not create a shared Coordination Calendar',
    "Don't create a new Coordination Calendar",
    'Mark availability on a Coordination Calendar',
    'How do I create a shared Coordination Calendar?',
    'Show me how to create a Coordination Calendar',
  ])('does not redirect %s', (message) => {
    expect(isCoordinationCalendarCreationRequest(message)).toBe(false)
  })
})
