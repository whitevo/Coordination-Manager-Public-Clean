import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { User as SupabaseUser } from '@supabase/supabase-js'

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
}))

vi.mock('../supabase', () => ({
  setAuthPersistence: vi.fn(),
  supabase: {},
}))

vi.mock('../api-client', () => ({
  apiClient: { get: mocks.get },
  clearInflightRequests: vi.fn(),
}))

import { fetchUserProfile, mapSupabaseUser } from '../auth-service'

describe('Oversight defaults in authenticated profiles', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('defaults an unset preference on without replacing other AI settings', async () => {
    mocks.get.mockResolvedValue({
      data: {
        user: {
          id: 'user-1',
          accountType: 'google',
          themePreferences: {
            mode: 'dark',
            darkThemeId: null,
            lightThemeId: null,
            customThemes: [],
            aiSettings: { preferredModel: 'asi1-mini' },
          },
        },
      },
    })

    const user = await fetchUserProfile('test-token')

    expect(user.themePreferences?.aiSettings).toMatchObject({
      preferredModel: 'asi1-mini',
      sentimentToolEnabled: true,
    })
  })

  it('preserves an explicit Oversight opt-out', async () => {
    mocks.get.mockResolvedValue({
      data: {
        user: {
          id: 'user-1',
          accountType: 'google',
          themePreferences: {
            mode: 'dark',
            darkThemeId: null,
            lightThemeId: null,
            customThemes: [],
            aiSettings: { preferredModel: 'openai', sentimentToolEnabled: false },
          },
        },
      },
    })

    const user = await fetchUserProfile('test-token')

    expect(user.themePreferences?.aiSettings?.sentimentToolEnabled).toBe(false)
  })

  it('does not default Oversight on for traveler accounts or profile-fetch fallback users', () => {
    const traveler = mapSupabaseUser({
      id: 'traveler-1',
      email: 'traveler@example.test',
      app_metadata: {},
      aud: 'authenticated',
      created_at: '2026-01-01T00:00:00Z',
      user_metadata: { account_type: 'traveler' },
    } as SupabaseUser)
    const regularUser = mapSupabaseUser({
      id: 'user-1',
      email: 'user@example.test',
      app_metadata: {},
      aud: 'authenticated',
      created_at: '2026-01-01T00:00:00Z',
      user_metadata: { account_type: 'google' },
    } as SupabaseUser)

    expect(traveler.themePreferences?.aiSettings?.sentimentToolEnabled).toBeUndefined()
    expect(regularUser.themePreferences?.aiSettings?.sentimentToolEnabled).toBe(true)
  })
})
