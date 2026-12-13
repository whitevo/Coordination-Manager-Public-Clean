import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PublicEventOccurrence } from '../public-event-occurrence.js'

type Row = Record<string, unknown>
const tables = new Map<string, Row[]>()

class Query {
  private filters: Array<(row: Row) => boolean> = []
  constructor(private table: string) {}
  select() { return this }
  eq(key: string, value: unknown) {
    this.filters.push(row => {
      if (key === 'calendars.visibility') {
        const calendar = row.calendars as { visibility?: string } | undefined
        return calendar?.visibility === value
      }
      return row[key] === value
    })
    return this
  }
  order() { return this }
  async range(start: number, end: number) {
    return { data: this.rows().slice(start, end + 1), error: null }
  }
  async in(key: string, values: unknown[]) {
    return { data: this.rows().filter(row => values.includes(row[key])), error: null }
  }
  async maybeSingle() { return { data: this.rows()[0] || null, error: null } }
  private rows() { return (tables.get(this.table) || []).filter(row => this.filters.every(filter => filter(row))) }
}

vi.mock('../../supabaseClient.js', () => ({
  supabaseAdmin: { from: (table: string) => new Query(table) },
}))

import { findPublicEventSuccessor } from '../public-event-successor.js'

const original: PublicEventOccurrence = {
  id: '11111111-1111-4111-8111-111111111111',
  user_id: 'owner', title: 'Meeting', description: null, meeting_link: null, location: null,
  start_time: '2026-10-29T11:15:00Z', end_time: '2026-10-29T12:15:00Z',
  source_type: 'google_public_url', source_id: 'source', is_public: true,
  recurrence_rule: null, recurrence_id: null, series_id: null, original_start_time: null,
  external_event_id: 'external-uid_2026-10-29T11:15:00.000Z',
}
const now = new Date('2026-11-18T18:00:00Z')

describe('public event successor', () => {
  beforeEach(() => tables.clear())

  it('uses the imported series identity even when location and link change', async () => {
    const source = { ...original, location: 'Shared room' }
    const next = {
      ...original, id: '22222222-2222-4222-8222-222222222222',
      start_time: '2026-11-26T11:30:00Z', end_time: '2026-11-26T12:30:00Z',
      external_event_id: 'external-uid_2026-11-26T11:30:00.000Z',
      location: 'Changed room',
    }
    const unrelated = {
      ...next, id: '33333333-3333-4333-8333-333333333333', source_type: 'manual', external_event_id: null,
      location: 'Shared room', start_time: '2026-11-19T10:00:00Z', end_time: '2026-11-19T11:00:00Z',
    }
    tables.set('user_events', [source, next, unrelated, { ...next, id: 'other-owner', user_id: 'other' }])
    const result = await findPublicEventSuccessor({ id: source.id, location: source.location, meeting_link: null, event: source }, now)
    expect(result).toMatchObject({ kind: 'event', match: 'series', event: { id: next.id } })
  })

  it('matches either location field, expands a recurring candidate, and skips private or suspended events', async () => {
    const base = { ...original, source_type: 'manual', source_id: null, external_event_id: null, location: 'Room 4' }
    const next = {
      ...base, id: '22222222-2222-4222-8222-222222222222', title: 'Different title',
      location: null, meeting_link: 'Room 4', start_time: '2026-11-12T10:00:00Z',
      end_time: '2026-11-12T11:00:00Z', recurrence_rule: { type: 'weekly', endType: 'never' },
    }
    const suspended = { ...next, id: '33333333-3333-4333-8333-333333333333', recurrence_rule: null, start_time: '2026-11-18T19:00:00Z', end_time: '2026-11-18T20:00:00Z' }
    const privateEvent = { ...suspended, id: '44444444-4444-4444-8444-444444444444', is_public: false }
    tables.set('user_events', [base, next, suspended, privateEvent])
    tables.set('public_event_moderation_state', [{ target_type: 'user_event', target_id: suspended.id, is_suspended: true }])
    const result = await findPublicEventSuccessor({ id: base.id, location: base.location, meeting_link: null, event: base }, now)
    expect(result).toMatchObject({ kind: 'event', match: 'location', event: { id: next.id, start_time: '2026-11-19T10:00:00.000Z' } })
  })

  it('chooses the earliest ongoing or future public calendar meeting and ignores unlisted calendars', async () => {
    const link = 'https://example.com/room'
    const calendar = { hash: 'public', title: 'Public', visibility: 'public' }
    tables.set('meetings', [
      { id: '22222222-2222-4222-8222-222222222222', title: 'Ongoing', meeting_link: link, start_time: '2026-11-18T17:00:00Z', end_time: '2026-11-18T19:00:00Z', recurrence_rule: null, calendars: calendar },
      { id: '33333333-3333-4333-8333-333333333333', title: 'Unlisted', meeting_link: link, start_time: '2026-11-18T16:00:00Z', end_time: '2026-11-18T19:00:00Z', recurrence_rule: null, calendars: { ...calendar, visibility: 'unlisted' } },
    ])
    const result = await findPublicEventSuccessor({ id: original.id, meeting_link: link, location: null }, now)
    expect(result).toMatchObject({ kind: 'calendar', meeting: { title: 'Ongoing' } })
  })

  it('does not match empty locations or invent future occurrences', async () => {
    tables.set('user_events', [original])
    await expect(findPublicEventSuccessor({ id: original.id, meeting_link: null, location: null }, now)).resolves.toBeNull()
  })
})
