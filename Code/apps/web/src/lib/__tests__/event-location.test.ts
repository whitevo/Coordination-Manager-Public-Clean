import { describe, expect, it } from 'vitest'
import { buildEventLocationFields, getEventLocationDisplay } from '../event-location'

describe('shared event location value', () => {
  it('stores a URL in both compatibility fields', () => {
    expect(buildEventLocationFields(' https://example.com/meeting ')).toEqual({
      location: 'https://example.com/meeting', meeting_link: 'https://example.com/meeting',
    })
  })

  it('stores a physical location without treating it as a meeting link', () => {
    expect(buildEventLocationFields(' Room A ')).toEqual({ location: 'Room A', meeting_link: null })
    expect(buildEventLocationFields(' ')).toEqual({ location: null, meeting_link: null })
  })

  it.each([
    { location: 'https://example.com/meeting', meeting_link: 'https://example.com/meeting' },
    { location: 'https://example.com/meeting', meeting_link: null },
    { location: null, meeting_link: 'https://example.com/meeting' },
  ])('renders a shared URL only once for $location / $meeting_link', (event) => {
    expect(getEventLocationDisplay(event)).toEqual({ location: null, meeting_link: 'https://example.com/meeting' })
  })

  it('preserves distinct legacy physical and online locations', () => {
    expect(getEventLocationDisplay({ location: 'Room A', meeting_link: 'https://example.com/meeting' })).toEqual({
      location: 'Room A', meeting_link: 'https://example.com/meeting',
    })
  })

  it('prefers an edited canonical URL over a stale legacy link', () => {
    expect(getEventLocationDisplay({ location: 'https://example.com/new', meeting_link: 'https://example.com/old' })).toEqual({
      location: null, meeting_link: 'https://example.com/new',
    })
  })

  it('does not render unsafe schemes as join links', () => {
    expect(getEventLocationDisplay({ location: 'javascript:alert(1)', meeting_link: 'javascript:alert(1)' })).toEqual({
      location: 'javascript:alert(1)', meeting_link: null,
    })
  })
})
