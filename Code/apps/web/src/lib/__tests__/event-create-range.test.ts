import { describe, expect, it } from 'vitest'
import { getEventCreateRange } from '../event-create-range'

describe('event creation grid range', () => {
  it('orders reversed selections and includes the whole final slot', () => {
    expect(getEventCreateRange(new Set(['2026-06-10_11:00', '2026-06-10_10:00']), 60)).toEqual({
      start: '2026-06-10T10:00:00.000Z', end: '2026-06-10T12:00:00.000Z',
    })
  })

  it('includes the final slot across midnight', () => {
    expect(getEventCreateRange(new Set(['2026-06-10_23:30']), 30)).toEqual({
      start: '2026-06-10T23:30:00.000Z', end: '2026-06-11T00:00:00.000Z',
    })
  })

  it.each([
    [], ['2026-06-10_10:00', '2026-06-11_10:00'],
    ['2026-06-10_10:00', '2026-06-10_12:00'], ['invalid'],
  ].map(cells => ({ cells })))('rejects an empty, multi-day, discontinuous, or invalid selection: $cells', ({ cells }) => {
    expect(getEventCreateRange(new Set(cells), 60)).toBeNull()
  })
})
