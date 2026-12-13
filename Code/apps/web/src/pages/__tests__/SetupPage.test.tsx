import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const { mockSetup } = vi.hoisted(() => ({
  mockSetup: {
    status: {
      environment: 'development',
      canConfigure: true,
      isApiConfigured: true,
      probes: { database: { ok: true, detail: 'HTTP 200' } },
    },
    loading: false,
    error: null,
    refresh: vi.fn(),
  },
}))

vi.mock('../../contexts/SetupContext', () => ({
  useSetup: () => mockSetup,
}))

import SetupPage from '../SetupPage'

interface MaskedTestEntry {
  set: boolean
  masked: string
  isSecret: boolean
  isPlaceholder?: boolean
  runtime?: string
}

let apiValues: Record<string, MaskedTestEntry>

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  mockSetup.status.environment = 'development'
  mockSetup.status.probes.database = { ok: true, detail: 'HTTP 200' }
  apiValues = {
    NODE_ENV: { set: false, masked: '', isSecret: false, runtime: 'development' },
    SUPABASE_URL: { set: true, masked: 'https://project.example.test', isSecret: false },
    SUPABASE_KEY: { set: true, masked: '******', isSecret: true },
    SUPABASE_SECRET_KEY_LOCALHOST: { set: true, masked: '******', isSecret: true },
  }
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    if (input.endsWith('/api/setup/values')) {
      return new Response(JSON.stringify({ api: apiValues, web: {} }))
    }
    if (input.endsWith('/health')) return new Response(JSON.stringify({ status: 'ok' }))
    throw new Error(`Unexpected request: ${input}`)
  }))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

async function renderSetup() {
  render(<MemoryRouter initialEntries={['/setup']}><SetupPage /></MemoryRouter>)
  await screen.findByText('https://project.example.test')
  await waitFor(() => expect(
    screen.getByRole('button', { name: /^Database \(Supabase\)/ }),
  ).toHaveTextContent(/live \(HTTP 200\)|down: HTTP 503/))
  return screen.getByRole('button', { name: /^Database \(Supabase\)/ })
}

describe('SetupPage database status', () => {
  it('shows a complete local database without production or legacy keys', async () => {
    const header = await renderSetup()
    expect(within(header).queryByText('needs setup')).not.toBeInTheDocument()
    expect(header.parentElement).toHaveClass('border-success-muted')
    expect(within(header).queryByText('SUPABASE_SERVICE_ROLE_KEY')).not.toBeInTheDocument()
    expect(screen.getByText('Supabase (PostgreSQL) - live (HTTP 200)')).toBeInTheDocument()
  })

  it('uses the production key when the runtime environment is production', async () => {
    mockSetup.status.environment = 'production'
    apiValues.NODE_ENV = { set: true, masked: 'production', isSecret: false }
    delete apiValues.SUPABASE_SECRET_KEY_LOCALHOST
    apiValues.SUPABASE_SECRET_KEY_PRODUCTION = { set: true, masked: '******', isSecret: true }
    const header = await renderSetup()
    expect(within(header).queryByText('needs setup')).not.toBeInTheDocument()
    expect(header.parentElement).toHaveClass('border-success-muted')
  })

  it('still warns about a missing local admin key despite a successful probe', async () => {
    delete apiValues.SUPABASE_SECRET_KEY_LOCALHOST
    const header = await renderSetup()
    expect(within(header).getByText('needs setup')).toBeInTheDocument()
    expect(within(header).getByText('live (HTTP 200)')).toBeInTheDocument()
    expect(header.parentElement).toHaveClass('border-danger-muted')
  })

  it('does not count production or legacy keys as a replacement for the local key', async () => {
    delete apiValues.SUPABASE_SECRET_KEY_LOCALHOST
    apiValues.SUPABASE_SECRET_KEY_PRODUCTION = { set: true, masked: '******', isSecret: true }
    apiValues.SUPABASE_SERVICE_ROLE_KEY = { set: true, masked: '******', isSecret: true }
    const header = await renderSetup()
    expect(within(header).getByText('needs setup')).toBeInTheDocument()
  })

  it.each(['SUPABASE_KEY', 'SUPABASE_SECRET_KEY_LOCALHOST'])(
    'does not count a placeholder %s as configured',
    async key => {
      apiValues[key].isPlaceholder = true
      const header = await renderSetup()
      expect(within(header).getByText('needs setup')).toBeInTheDocument()
    },
  )

  it('reports a failed probe separately from complete configuration', async () => {
    mockSetup.status.probes.database = { ok: false, detail: 'HTTP 503' }
    const header = await renderSetup()
    expect(within(header).queryByText('needs setup')).not.toBeInTheDocument()
    expect(within(header).getByText('down: HTTP 503')).toBeInTheDocument()
    const databaseStatus = screen.getByText('Supabase (PostgreSQL) - down: HTTP 503')
    expect(databaseStatus.parentElement).toHaveClass('border-danger-muted')
  })
})
