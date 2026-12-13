export interface AiGuideTarget {
  id: string
  label: string
  phoneLabel?: string
  kind: 'control' | 'area'
}

// Only explicitly registered page elements can be invoked from an AI response.
const PAGE_TARGETS: Record<string, AiGuideTarget[]> = {
  '/coordinate-events': [
    { id: 'networks', label: 'Networks', phoneLabel: 'Tools', kind: 'control' },
    { id: 'network-list', label: 'Network list', kind: 'area' },
    { id: 'publish-network-events', label: 'Make Network Events Public', kind: 'control' },
    { id: 'import-events', label: 'Import', kind: 'control' },
    { id: 'create-event', label: 'Create Event', kind: 'control' },
    { id: 'event-calendar', label: 'Event calendar', kind: 'area' },
  ],
}

export function getAiGuideTargets(path: string): AiGuideTarget[] {
  return PAGE_TARGETS[path] ?? []
}

export function findAiGuideElement(id: string): HTMLElement | null {
  return Array.from(document.querySelectorAll<HTMLElement>('[data-ai-guide-target]'))
    .find(element => {
      if (element.dataset.aiGuideTarget !== id || element.closest('[inert], [aria-hidden="true"], [hidden]')) return false
      for (let current: HTMLElement | null = element; current; current = current.parentElement) {
        const style = window.getComputedStyle(current)
        if (style.display === 'none' || style.visibility === 'hidden') return false
      }
      return true
    }) ?? null
}
