import { Link } from 'react-router-dom'
import type { MouseEvent, ReactNode } from 'react'

const LINK_PATTERN = /\[([^\]]+)\]\((https?:\/\/[^\s)]+|\/(?!\/)[^\s)\\]*)\)|(https?:\/\/[^\s<]+)/g

export function renderAiMessageLinks(text: string, keyPrefix: string, onCalendarLink?: (event: MouseEvent<HTMLAnchorElement>) => void): ReactNode[] {
  const parts: ReactNode[] = []
  let lastIndex = 0
  for (const match of text.matchAll(LINK_PATTERN)) {
    parts.push(text.slice(lastIndex, match.index))
    const url = match[2] ?? match[3]
    const punctuation = match[3] ? url.match(/[.,!?;:]+$/)?.[0] ?? '' : ''
    const href = punctuation ? url.slice(0, -punctuation.length) : url
    const label = match[1] ?? href
    parts.push(href.startsWith('/')
      ? <Link key={`${keyPrefix}-${match.index}`} to={href} onClick={href === '/calendar' ? onCalendarLink : undefined} className="text-primary underline underline-offset-2 hover:text-primary/80">{label}</Link>
      : <a key={`${keyPrefix}-${match.index}`} href={href} target="_blank" rel="noopener noreferrer" className="text-primary underline underline-offset-2 hover:text-primary/80">{label}</a>)
    if (punctuation) parts.push(punctuation)
    lastIndex = match.index + match[0].length
  }
  parts.push(text.slice(lastIndex))
  return parts
}
