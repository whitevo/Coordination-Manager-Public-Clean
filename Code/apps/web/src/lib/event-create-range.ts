export interface EventCreateRange {
  start: string
  end: string
}

export function getEventCreateRange(cells: Set<string>, intervalMinutes: number): EventCreateRange | null {
  const sorted = [...cells].sort()
  if (sorted.length === 0) return null
  const date = sorted[0].split('_')[0]
  const starts = sorted.map(cell => {
    const [cellDate, time] = cell.split('_')
    if (cellDate !== date || !/^\d{4}-\d{2}-\d{2}_\d{2}:\d{2}$/.test(cell)) return NaN
    const start = new Date(`${cellDate}T${time}:00Z`)
    return Number.isFinite(start.getTime()) && start.toISOString().slice(0, 16) === `${cellDate}T${time}`
      ? start.getTime() : NaN
  })
  const interval = intervalMinutes * 60_000
  if (!Number.isFinite(interval) || interval <= 0 || starts.some((start, index) =>
    !Number.isFinite(start) || (index > 0 && start - starts[index - 1] !== interval)
  )) return null
  return {
    start: new Date(starts[0]).toISOString(),
    end: new Date(starts[starts.length - 1] + interval).toISOString(),
  }
}
