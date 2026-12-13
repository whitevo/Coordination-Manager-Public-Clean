import { describe, expect, it } from 'vitest'
import { resolveConditionalPublicOccurrence, resolveCurrentOccurrence, resolvePublicSeriesOccurrence, type PublicEventOccurrence, type PublicTimeItemSeries } from '../public-event-occurrence.js'

const base: PublicEventOccurrence = {
  id: 'base',
  user_id: 'owner',
  title: 'Weekly meeting',
  description: 'Original details',
  meeting_link: 'https://example.com/original',
  location: 'Original room',
  start_time: '2026-09-07T10:00:00Z',
  end_time: '2026-09-07T11:00:00Z',
  source_type: 'manual',
  source_id: null,
  is_public: true,
  recurrence_rule: { type: 'weekly', endType: 'never' },
  recurrence_id: null,
  series_id: null,
  original_start_time: null,
}

describe('public event occurrence resolution', () => {
  it('preserves an ongoing occurrence and advances at its exact end', () => {
    expect(resolveCurrentOccurrence(base.start_time, base.end_time, base.recurrence_rule, new Date('2026-09-14T10:30:00Z')))
      .toEqual({ start: '2026-09-14T10:00:00.000Z', end: '2026-09-14T11:00:00.000Z' })
    expect(resolveCurrentOccurrence(base.start_time, base.end_time, base.recurrence_rule, new Date('2026-09-14T11:00:00Z')))
      .toEqual({ start: '2026-09-21T10:00:00.000Z', end: '2026-09-21T11:00:00.000Z' })
  })

  it('resolves recurring events with negative timezone offsets', () => {
    expect(resolveCurrentOccurrence('2026-09-07T10:00:00-05:00', '2026-09-07T11:00:00-05:00',
      base.recurrence_rule, new Date('2026-09-14T15:30:00Z')))
      .toEqual({ start: '2026-09-14T15:00:00.000Z', end: '2026-09-14T16:00:00.000Z' })
  })

  it('uses the last valid occurrence when a finite series ends, not a cancelled final date', () => {
    expect(resolveCurrentOccurrence(base.start_time, base.end_time, {
      type: 'weekly', endType: 'after', endCount: 3, exceptions: ['2026-09-21'],
    }, new Date('2026-09-28T12:00:00Z')))
      .toEqual({ start: '2026-09-14T10:00:00.000Z', end: '2026-09-14T11:00:00.000Z' })
  })

  it('does not resurrect a series with every occurrence cancelled', () => {
    expect(resolveCurrentOccurrence(base.start_time, base.end_time, {
      type: 'weekly', endType: 'after', endCount: 1, exceptions: ['2026-09-07'],
    }, new Date('2026-09-01T12:00:00Z'))).toBeNull()
  })

  const override: PublicEventOccurrence = {
    ...base,
    id: 'override',
    series_id: base.id,
    original_start_time: '2026-09-14T10:00:00Z',
    start_time: '2026-09-15T13:00:00Z',
    end_time: '2026-09-15T14:30:00Z',
    title: 'Moved meeting',
    description: 'Updated agenda',
    location: 'New room',
    meeting_link: 'https://example.com/updated',
    recurrence_rule: null,
  }

  it('uses the upcoming replacement date and all its details', () => {
    expect(resolvePublicSeriesOccurrence(base, [override], new Date('2026-09-13T12:00:00Z'))).toEqual(override)
  })

  it('keeps a moved occurrence in progress, then resumes the regular series', () => {
    expect(resolvePublicSeriesOccurrence(base, [override], new Date('2026-09-15T13:30:00Z'))).toEqual(override)
    expect(resolvePublicSeriesOccurrence(base, [override], new Date('2026-09-15T14:30:00Z')))
      .toMatchObject({ id: base.id, start_time: '2026-09-21T10:00:00.000Z' })
  })

  const series: PublicTimeItemSeries = {
    id: 'recurrence',
    user_id: 'owner',
    status: 'active',
    anchor_start: base.start_time,
    latest_event_id: 'latest',
    recurrence_rule: { type: 'weekly', endType: 'whenCompleted' },
  }
  const latest = { ...base, id: 'latest', recurrence_id: series.id }

  it('projects the next conditional window without creating rows or backfilling an elapsed start', () => {
    expect(resolveConditionalPublicOccurrence(latest, series, new Date('2026-09-14T10:30:00Z')))
      .toMatchObject({ id: 'latest', start_time: '2026-09-21T10:00:00.000Z', end_time: '2026-09-21T11:00:00.000Z' })
  })

  it('preserves a generated ongoing window, historical items and completed series', () => {
    expect(resolveConditionalPublicOccurrence(latest, series, new Date('2026-09-07T10:30:00Z'))).toEqual(latest)
    expect(resolveConditionalPublicOccurrence(base, series, new Date('2026-09-14T12:00:00Z'))).toEqual(base)
    expect(resolveConditionalPublicOccurrence(latest, { ...series, status: 'completed' }, new Date('2026-09-14T12:00:00Z'))).toEqual(latest)
  })
})
