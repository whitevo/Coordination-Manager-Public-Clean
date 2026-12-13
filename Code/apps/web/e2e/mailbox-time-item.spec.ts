import { expect, test, type Page } from '@playwright/test'
import { signInMailboxTest } from './mailbox-test-auth'

const MESSAGE_ID = '22222222-2222-4222-8222-222222222222'
const tags = [
  { id: '55555555-5555-4555-8555-555555555555', label: 'Action', color: '#123456', sort_order: 0,
    time_item: { enabled: true, duration_minutes: 45, category_ids: [], generate_description: false, prompt: '' } },
  { id: '66666666-6666-4666-8666-666666666666', label: 'AI task', color: '#654321', sort_order: 1,
    time_item: { enabled: true, duration_minutes: 30, category_ids: [], generate_description: true, prompt: 'Extract next steps.' } },
  { id: '77777777-7777-4777-8777-777777777777', label: 'Disabled', color: '#123456', sort_order: 2,
    time_item: { enabled: false, duration_minutes: 30, category_ids: [], generate_description: false, prompt: '' } },
]

for (const dark of [false, true]) {
  test(`tag-triggered items, hidden quick buttons, durable retry and re-tagging (${dark ? 'dark' : 'light'})`, async ({ page }) => {
    const account = { id: '11111111-1111-4111-8111-111111111111', provider: 'gmail',
      address: 'me@example.com', display_name: 'Test mailbox', identity_group: 'personal',
      status: 'connected', connected_at: new Date().toISOString(), last_synced_at: new Date().toISOString(), sync_error: null }
    const message = {
      id: MESSAGE_ID, account_id: account.id, account, thread_id: 'thread-report',
      subject: 'Quarterly report', from_name: 'Report sender', from_email: 'sender@example.com',
      to_emails: 'me@example.com', received_at: new Date().toISOString(), preview: 'Prepare report.',
      body_text: 'Prepare report.', is_read: false, is_archived: false, is_provider_trashed: false,
      is_provider_junk: false, is_provider_sent: false, has_attachments: false, user_tag_ids: [] as string[],
    }
    const actions = new Map<string, { message_id: string; tag_id: string; status: string; error: string | null }>()
    let created = 0
    let failAi = true
    let releaseFirst: () => void = () => {}
    const firstCreation = new Promise<void>((resolve) => { releaseFirst = resolve })
    function create(tagId: string, retry = false) {
      const existing = actions.get(tagId)
      if (existing?.status === 'succeeded' || (existing && !retry)) return existing!
      const failed = failAi && tagId === tags[1].id
      const action = { message_id: MESSAGE_ID, tag_id: tagId,
        status: failed ? 'failed' : 'succeeded', error: failed ? 'Description generation failed' : null }
      if (!failed) created += 1
      actions.set(tagId, action)
      return action
    }
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.route(/\/health(\?|$)/, (route) => route.fulfill({ json: { status: 'ok' } }))
    await page.route('**/api/**', async (route) => {
      const path = new URL(route.request().url()).pathname
      if (!path.startsWith('/api/')) return route.continue()
      if (path === '/api/mailbox/accounts') return route.fulfill({ json: { accounts: [account] } })
      if (path === '/api/mailbox/messages') return route.fulfill({ json: { messages: [message], total: 1 } })
      if (path.endsWith(`/messages/${MESSAGE_ID}/thread`)) {
        return route.fulfill({ json: { thread: { id: 'thread-report' }, messages: [message] } })
      }
      if (path === '/api/mailbox/preferences/tags') return route.fulfill({ json: { tags } })
      if (path === '/api/mailbox/time-item-actions') {
        return route.fulfill({ json: { actions: [...actions.values()].filter((action) => action.status !== 'succeeded') } })
      }
      if (path.endsWith(`/messages/${MESSAGE_ID}/tags`)) {
        const previous = message.user_tag_ids
        message.user_tag_ids = route.request().postDataJSON().tag_ids
        const added = message.user_tag_ids.filter((id) => !previous.includes(id))
        const results = added.filter((id) => tags.find((tag) => tag.id === id)?.time_item.enabled).map((id) => create(id))
        if (created === 1 && added.includes(tags[0].id)) await firstCreation
        return route.fulfill({ json: { success: true, tag_ids: message.user_tag_ids, time_item_actions: results } })
      }
      if (path.endsWith('/time-item-retry')) {
        return route.fulfill({ json: { action: create(route.request().postDataJSON().tag_id, true) } })
      }
      if (path === '/api/user-events' || path.endsWith('/time-item-description')) {
        throw new Error('Tag creation must not use a separate client-side event/AI request')
      }
      if (path.endsWith('/people')) return route.fulfill({ json: { people: [] } })
      if (path.endsWith('/invitations')) return route.fulfill({ json: { invitations: [] } })
      if (path.endsWith('/rules')) return route.fulfill({ json: { rules: [] } })
      if (path.endsWith('/drafts')) return route.fulfill({ json: { drafts: [] } })
      return route.fulfill({ json: {} })
    })
    if (!(await signInMailboxTest(page))) test.skip(true, 'No local Supabase URL for mocked authentication')
    await page.goto('/mailbox?tab=mailbox')
    const row = page.getByTestId('mailbox-message-row').filter({ hasText: 'Quarterly report' })
    await expect(row).toBeVisible()
    await page.evaluate((enabled) => document.documentElement.classList.toggle('dark', enabled), dark)
    const quick = row.getByRole('button', { name: 'Apply Action and create Time Item' })
    await expect(quick).toBeVisible()
    await expect(quick).toHaveText('')
    await expect(quick).toHaveCSS('background-color', 'rgb(18, 52, 86)')
    await expect(quick).toHaveCSS('color', 'rgb(255, 255, 255)')
    await expect(row.getByRole('button', { name: 'Apply Disabled and create Time Item' })).toHaveCount(0)
    if (dark) await quick.press('Enter')
    else await quick.click()
    await expect(quick).toBeDisabled()
    await expect.poll(() => created).toBe(1)
    releaseFirst()
    await expect(quick).toHaveCount(0)
    expect(message.user_tag_ids).toContain(tags[0].id)
    await expect(page.getByTestId('mailbox-thread-message-reply')).toHaveCount(0)
    await row.getByText('Quarterly report', { exact: true }).click()
    await expect(page.getByTestId('mailbox-thread-message-reply')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Apply Action and create Time Item' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Apply AI task and create Time Item', exact: true })).toHaveCount(2)
    await expect(page.getByTestId('mailbox-thread-message').getByRole('button', {
      name: 'Apply AI task and create Time Item', exact: true,
    })).toBeVisible()

    await page.getByRole('button', { name: 'Open mailbox tag library' }).click()
    const panel = page.getByTestId('mailbox-tags-side-panel')
    await panel.getByRole('checkbox', { name: 'AI task', exact: true }).check()
    await expect(page.getByRole('button', { name: 'Retry Time Item using AI task' }).last()).toBeVisible()
    await expect(page.getByRole('button', { name: 'Retry Time Item using AI task', exact: true }).last()).toHaveText('')
    await expect(page.getByRole('button', { name: 'Retry Time Item using AI task', exact: true }).last()).toHaveCSS('background-color', 'rgb(101, 67, 33)')
    expect(message.user_tag_ids).toContain(tags[1].id)
    expect(created).toBe(1)
    await expect(page.getByRole('button', { name: 'Apply AI task and create Time Item' })).toHaveCount(0)
    await panel.getByRole('button', { name: 'Close side panel' }).click()
    await page.reload()
    await expect(row.getByRole('button', { name: 'Retry Time Item using AI task' })).toBeVisible()
    failAi = false
    await row.getByRole('button', { name: 'Retry Time Item using AI task' }).click()
    await expect(row.getByRole('button', { name: 'Retry Time Item using AI task' })).toHaveCount(0)
    expect(created).toBe(2)
    await row.getByText('Quarterly report', { exact: true }).click()
    await page.getByRole('button', { name: 'Open mailbox tag library' }).click()
    await panel.getByRole('checkbox', { name: 'Action', exact: true }).uncheck()
    await expect(panel.getByRole('checkbox', { name: 'Action', exact: true })).not.toBeChecked()
    await panel.getByRole('checkbox', { name: 'Action', exact: true }).check()
    await expect(page.getByRole('button', { name: 'Apply Action and create Time Item' })).toHaveCount(0)
    expect(created).toBe(2)
  })
}

interface LinkedEmailOptions {
  mobile?: boolean
  unloaded?: boolean
  failure?: 'missing' | 'wrong-thread'
}

async function mockLinkedEmailFlow(page: Page, options: LinkedEmailOptions = {}) {
  const account = {
    id: '11111111-1111-4111-8111-111111111111', provider: 'gmail', address: 'me@example.com',
    display_name: 'Mailbox fixture', status: 'connected',
  }
  const source = {
    id: MESSAGE_ID, account_id: account.id, account, thread_id: 'linked-thread',
    subject: 'Source email', body_text: 'The specific linked email body.', preview: 'Source preview',
    from_email: 'sender@example.com', received_at: new Date().toISOString(),
    is_read: false, is_archived: false, is_provider_trashed: false, is_provider_junk: false,
    is_provider_sent: false, has_attachments: false, user_tag_ids: [],
  }
  const reply = {
    ...source, id: '99999999-9999-4999-8999-999999999999',
    subject: 'Later reply', body_text: 'The later email must not become the selected source.',
  }
  const unrelated = {
    ...source, id: '88888888-8888-4888-8888-888888888888', thread_id: 'unrelated-thread',
    subject: 'Unrelated unread email', body_text: 'Unrelated email body.',
  }
  const inbox = options.mobile ? [source] : options.unloaded || options.failure ? [unrelated] : [source, unrelated]
  const filterKey = 'mailbox:filters:v5:e2e-user'
  const filter = {
    filters: [{
      id: 'preset-hide-read', name: 'Hide Read',
      sort: { order: ['date', 'group:system', 'group:user'], dateEnabled: true, dateDirection: 'newest',
        systemTags: [{ id: 'system:unread', mode: 'only' }], userTags: [] },
    }],
    activeFilterId: 'preset-hide-read',
  }
  const context = page.context()
  await context.addInitScript(({ key, value }) => localStorage.setItem(key, JSON.stringify(value)), { key: filterKey, value: filter })
  await context.route(/\/health(\?|$)/, (route) => route.fulfill({ json: { status: 'ok' } }))
  const user = { id: 'e2e-user', email: 'e2e@example.com', aud: 'authenticated', role: 'authenticated',
    app_metadata: { provider: 'google' }, user_metadata: {} }
  await context.route('**/auth/v1/**', (route) => route.fulfill({ json: user }))
  await context.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (!path.startsWith('/api/')) return route.continue()
    if (path === '/api/auth/me') return route.fulfill({ json: { user: { ...user, accountType: 'google', roles: [] } } })
    if (path === '/api/mailbox/accounts') return route.fulfill({ json: { accounts: [account] } })
    if (path === '/api/mailbox/messages') return route.fulfill({ json: { messages: inbox, total: inbox.length } })
    if (path === '/api/mailbox/preferences/tags') return route.fulfill({ json: { tags } })
    if (path.endsWith(`/messages/${MESSAGE_ID}/thread`)) {
      if (options.failure === 'missing') return route.fulfill({ status: 404, json: { error: 'Linked message not found' } })
      return route.fulfill({ json: { thread: { id: 'linked-thread' },
        messages: options.failure === 'wrong-thread' ? [reply] : [source, reply] } })
    }
    if (path.endsWith(`/messages/${unrelated.id}/thread`)) {
      return route.fulfill({ json: { thread: { id: unrelated.thread_id }, messages: [unrelated] } })
    }
    if (path.endsWith('/read')) {
      const id = path.split('/').at(-2)
      const message = [source, reply, unrelated].find((entry) => entry.id === id)
      if (message) message.is_read = route.request().postDataJSON().is_read
      return route.fulfill({ json: { success: true } })
    }
    if (path === '/api/mailbox/time-item-actions') return route.fulfill({ json: { actions: [] } })
    if (path.endsWith('/people')) return route.fulfill({ json: { people: [] } })
    if (path.endsWith('/invitations')) return route.fulfill({ json: { invitations: [] } })
    if (path.endsWith('/rules')) return route.fulfill({ json: { rules: [] } })
    if (path.endsWith('/drafts')) return route.fulfill({ json: { drafts: [] } })
    if (path === '/api/time-management/modes') return route.fulfill({ json: {
      activeModeId: 'mode-main', modes: [{ id: 'mode-main', name: 'Main', main_color: '#123456',
        main_label: 'Main', slot_minutes: 30, sync_calendars: [], time_backgrounds: [],
        collapsed_background_ids: [], quick_templates: [], show_quick_templates_in_main: false }],
    } })
    if (path === '/api/time-management/categories') return route.fulfill({ json: { categories: [] } })
    if (path === '/api/calendar-sources') return route.fulfill({ json: { sources: [] } })
    if (path === '/api/user-events') {
      const start = new Date()
      start.setUTCHours(12, 0, 0, 0)
      return route.fulfill({ json: { events: [{
        id: 'event-source', user_id: user.id, source_type: 'manual', source_id: 'mode-main',
        title: 'Email-derived Time Item', description: `Next action.\n\n[Open source email](/mailbox?tab=mailbox&message=${MESSAGE_ID})`,
        start_time: start.toISOString(), end_time: new Date(start.getTime() + 30 * 60_000).toISOString(),
        category_ids: [], is_public: false, location: null, meeting_link: null,
      }] } })
    }
    return route.fulfill({ json: {} })
  })
  if (!(await signInMailboxTest(page))) test.skip(true, 'No local Supabase URL for mocked authentication')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  return { filterKey, source }
}

const linkedEmailCases: LinkedEmailOptions[] = [{}, { mobile: true }, { unloaded: true }]
for (const options of linkedEmailCases) {
  test(`source-email URL preserves filters and focuses the exact email (${options.mobile ? 'mobile' : options.unloaded ? 'outside loaded inbox' : 'desktop'})`, async ({ page }) => {
    await page.setViewportSize(options.mobile ? { width: 390, height: 844 } : { width: 1600, height: 1000 })
    const { filterKey, source } = await mockLinkedEmailFlow(page, options)
    await page.goto(`/mailbox?tab=mailbox&message=${MESSAGE_ID}`)
    const selected = page.getByTestId('mailbox-thread-message').filter({ hasText: 'Source email' })
    await expect(selected.getByText('Selected message', { exact: true })).toBeVisible()
    await expect(selected.getByText('The specific linked email body.', { exact: true })).toBeVisible()
    await expect(page.getByTestId('mailbox-linked-email')).toBeVisible()
    await expect.poll(() => source.is_read).toBe(true)
    await expect(page.getByTestId('mailbox-message-row').filter({ hasText: 'Source email' })).toHaveCount(0)
    if (options.mobile) await expect(page.getByTestId('mailbox-message-row')).toHaveCount(0)
    else await expect(page.getByTestId('mailbox-message-row').filter({ hasText: 'Unrelated unread email' })).toBeVisible()
    expect(await page.evaluate((key) => JSON.parse(localStorage.getItem(key) || '{}').activeFilterId, filterKey)).toBe('preset-hide-read')
    await page.reload()
    await expect(selected.getByText('Selected message', { exact: true })).toBeVisible()
    await expect(selected.getByText('The specific linked email body.', { exact: true })).toBeVisible()
    expect(await page.evaluate((key) => JSON.parse(localStorage.getItem(key) || '{}').activeFilterId, filterKey)).toBe('preset-hide-read')
    if (options.mobile) {
      await page.getByRole('button', { name: 'Back to Inbox', exact: true }).click()
      await expect(page).not.toHaveURL(/message=/)
      await expect(page.getByTestId('mailbox-linked-email')).not.toBeVisible()
    } else {
      await page.getByTestId('mailbox-message-row').filter({ hasText: 'Unrelated unread email' })
        .getByText('Unrelated unread email', { exact: true }).click()
      await expect(page).not.toHaveURL(/message=/)
    }
  })
}

for (const failure of ['missing', 'wrong-thread'] as const) {
  test(`source-email links report ${failure} without selecting another email`, async ({ page }) => {
    await mockLinkedEmailFlow(page, { failure })
    await page.goto(`/mailbox?tab=mailbox&message=${MESSAGE_ID}`)
    await expect(page.getByText(failure === 'missing' ? /Linked message not found/ : /The linked email is no longer available/)).toBeVisible()
    await expect(page.getByTestId('mailbox-thread-message')).toHaveCount(0)
  })
}

test('a Time Item backlink opens its filtered-out source email in a new tab', async ({ page, context }) => {
  await mockLinkedEmailFlow(page, { unloaded: true })
  await page.goto('/time-management')
  await page.locator('[data-time-management-item="true"]').filter({ hasText: 'Email-derived Time Item' }).first()
    .click({ position: { x: 10, y: 20 } })
  await page.getByRole('button', { name: 'Show left panel', exact: true }).click()
  await expect(page.getByTestId('time-management-left-panel')).toHaveAttribute('data-open', 'true')
  await page.getByRole('button', { name: 'Edit Time Item', exact: true }).click()
  await expect(page.getByPlaceholder('Type Title for Time Item')).toHaveValue('Email-derived Time Item')
  await page.getByRole('button', { name: 'Full view', exact: true }).click()
  const editor = page.getByTestId('full-editor-overlay')
  const link = editor.getByRole('link', { name: 'Open source email', exact: true })
  await expect(link).toHaveAttribute('href', `/mailbox?tab=mailbox&message=${MESSAGE_ID}`)
  await expect(link).toHaveAttribute('target', '_blank')
  const auth = await page.evaluate(() => Object.entries(sessionStorage).filter(([key]) => key.startsWith('sb-') && key.endsWith('-auth-token')))
  await context.addInitScript((entries) => {
    for (const [key, value] of entries) sessionStorage.setItem(key, value)
  }, auth)
  const opened = context.waitForEvent('page', { timeout: 10_000 })
  await link.click()
  const mailbox = await opened
  await expect(mailbox).toHaveURL(new RegExp(`/mailbox\\?tab=mailbox&message=${MESSAGE_ID}`))
  await expect(mailbox.getByTestId('mailbox-linked-email')).toBeVisible()
  const selected = mailbox.getByTestId('mailbox-thread-message').filter({ hasText: 'Source email' })
  await expect(selected.getByText('Selected message', { exact: true })).toBeVisible()
  await expect(selected.getByText('The specific linked email body.', { exact: true })).toBeVisible()
  await expect(page.getByTestId('full-editor-overlay')).toBeVisible()
})
