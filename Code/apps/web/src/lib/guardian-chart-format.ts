export type GuardianChartMode = 'hourly' | 'multi-hour' | 'daily'

/**
 * Format a guardian chart bucket label. `time` is the bucket-start instant
 * (full ISO, UTC). Format it in the browser's local timezone, which matches
 * the bucket boundaries computed from local midnight in resolveDateBounds.
 * Re-parsing a sliced date string here previously shifted daily labels an
 * extra day behind.
 */
export function formatLabel(time: string, mode: GuardianChartMode): string {
  const d = new Date(time)
  if (isNaN(d.getTime())) return time
  const day = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  const clock = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true })
  if (mode === 'daily') return day
  if (mode === 'hourly') return clock
  return `${day} ${clock}`
}
