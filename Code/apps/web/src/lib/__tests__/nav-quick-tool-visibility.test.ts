import { describe, expect, it } from 'vitest'
import { isNavQuickToolVisible } from '../nav-quick-tool-visibility'

describe('nav quick-tool visibility', () => {
  it.each(['admin-users'])('hides %s without admin block power', (key) => {
    expect(isNavQuickToolVisible(key, false)).toBe(false)
    expect(isNavQuickToolVisible(key, true)).toBe(true)
  })

  it('keeps Guardian visible like its existing menu entry and preserves hidden saved preferences', () => {
    const saved = ['guardian', 'admin-users', 'calendars', 'admin-oversight']
    expect(saved.filter(key => isNavQuickToolVisible(key, false))).toEqual(['guardian', 'calendars', 'admin-oversight'])
    expect(saved.filter(key => isNavQuickToolVisible(key, true))).toEqual(saved)
    expect(saved).toEqual(['guardian', 'admin-users', 'calendars', 'admin-oversight'])
  })

  it('makes Oversight visible without admin powers', () => {
    expect(isNavQuickToolVisible('admin-oversight', false)).toBe(true)
  })

  it('shows Submissions to admins only, independent of block power', () => {
    expect(isNavQuickToolVisible('admin-swarm-archive', true)).toBe(false)
    expect(isNavQuickToolVisible('admin-swarm-archive', false, true)).toBe(true)
  })
})
