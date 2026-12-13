import { expect, test } from '@playwright/test'
import { signInMailboxTest } from './mailbox-test-auth'
import type { EventCreatePayload } from '../src/components/event-create-editor'

interface TestEvent extends EventCreatePayload {
  id: string
  user_id: string
  source_type: 'manual'
  external_event_id: null
  created_at: string
  updated_at: string
}

for (const phone of [false, true]) {
  test(`hidden creation offers view-only updates [${phone ? 'phone-dark' : 'desktop-light'}]`, async ({ page }) => {
    const theme = phone ? 'dark' : 'light'
    await page.clock.setFixedTime(new Date('2026-06-10T12:00:00Z'))
    await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1440, height: 1000 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.addInitScript(() => {
      localStorage.setItem('coordination-timezones', JSON.stringify({ primary: 'UTC', additional: [] }))
    })
    const events: TestEvent[] = []
    const eventWrites: string[] = []
    await page.route('**/api/**', async route => {
      const request = route.request()
      const pathname = new URL(request.url()).pathname
      if (pathname === '/api/user-events' && request.method() === 'POST') {
        eventWrites.push(pathname)
        const event: TestEvent = {
          ...request.postDataJSON() as EventCreatePayload,
          id: 'hidden-event', user_id: 'e2e-user', source_type: 'manual', external_event_id: null,
          created_at: '2026-06-10T12:00:00Z', updated_at: '2026-06-10T12:00:00Z',
        }
        events.push(event)
        await route.fulfill({ status: 201, json: { event } })
        return
      }
      if (pathname.startsWith('/api/user-events/') && pathname !== '/api/user-events/sync-prefs' && request.method() !== 'GET') {
        eventWrites.push(pathname)
      }
      const responses: Record<string, unknown> = {
        '/api/user-events': { events },
        '/api/time-management/modes': { activeModeId: 'mode-main', modes: [{ id: 'mode-main', name: 'Main' }] },
        '/api/calendar-sources': { sources: [] },
        '/api/calendar-subscriptions': { subscriptions: [] },
        '/api/calendar-subscriptions/meetings': { meetings: [] },
        '/api/user-events/sync-prefs': { prefs: [] },
      }
      await route.fulfill({ json: responses[pathname] || {} })
    })
    test.skip(!await signInMailboxTest(page), 'Local Supabase URL or E2E login configuration is required.')
    await page.route('**/api/auth/me', route => route.fulfill({ json: {
      user: {
        id: 'e2e-user', email: 'e2e@example.com', accountType: 'google', roles: [],
        themePreferences: { mode: theme, darkThemeId: null, lightThemeId: null, customThemes: [] },
      },
    } }))
    await page.goto('/coordinate-events')
    if (phone) await page.getByRole('button', { name: /^Tools/ }).click()
    else await page.getByTitle('Show networks').click()
    await page.getByRole('checkbox', { name: 'Show Only Public' }).check()
    if (phone) await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Create Event', exact: true }).click()
    await page.getByRole('button', { name: 'Select 2026-06-10 10:00 UTC' }).focus()
    await page.keyboard.press('Enter')
    const editor = page.getByRole('dialog', { name: 'Create Event' })
    await editor.getByLabel('Event title').fill('Hidden event')
    await expect(editor.getByText('Calendar Mode: Main')).toBeVisible()
    await expect(editor.getByRole('combobox', { name: 'Calendar Mode' })).toHaveCount(0)
    await editor.getByRole('button', { name: 'Create', exact: true }).click()
    const question = page.getByRole('dialog', { name: 'Event created, but hidden from your current view' })
    await expect(question).toBeVisible()
    await expect(question).toContainText('View status: Hide')
    await expect(question).toContainText('this event is private')
    await expect(question.getByRole('button', { name: 'Keep current view', exact: true })).toBeFocused()
    await expect(question).toMatchAriaSnapshot({ name: `coordinate-create-visibility-${phone ? 'phone' : 'desktop'}.aria.yml` })
    await expect(question).toHaveScreenshot(`coordinate-create-visibility-${phone ? 'phone' : 'desktop'}.png`, { animations: 'disabled' })
    await question.getByRole('button', { name: /^Pin network/ }).click()
    await expect(question).toContainText('View status: Pin')
    await question.getByRole('button', { name: /^Show private events/ }).click()
    await expect(question).toHaveCount(0)
    await expect(page.getByTitle('Hidden event', { exact: true })).toBeVisible()
    expect(events[0]).toMatchObject({ is_public: false, source_id: 'mode-main' })
    expect(eventWrites).toEqual(['/api/user-events'])
    if (phone) await page.getByRole('button', { name: /^Tools/ }).click()
    else await page.getByTitle('Show networks').click()
    await expect(page.getByRole('checkbox', { name: 'Show Only Public' })).not.toBeChecked()
    await page.getByRole('button', { name: 'Secret Swarm filter Pin', exact: true }).click()
    await page.getByRole('button', { name: 'Secret Swarm filter Only', exact: true }).click()
    await expect(page.getByTitle('Hidden event', { exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: 'Secret Swarm filter Hide', exact: true }).click()
    await expect(page.getByTitle('Hidden event', { exact: true })).toHaveCount(1)
  })
}

for (const theme of ['light', 'dark'] as const) {
  for (const phone of [false, true]) {
    test(`grid-first event editor [${theme}, ${phone ? 'phone' : 'desktop'}]`, async ({ page, context }) => {
      await page.clock.setFixedTime(new Date('2026-06-10T12:00:00Z'))
      await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1440, height: 1000 })
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.addInitScript(mode => {
        localStorage.setItem('theme-preferences', JSON.stringify({
          mode, darkThemeId: null, lightThemeId: null, customThemes: [],
        }))
        localStorage.setItem('coordination-timezones', JSON.stringify({ primary: 'UTC', additional: [] }))
        localStorage.setItem('coordinateEventsNetworkFilterModes', JSON.stringify({ 'Secret Swarm': 'all' }))
      }, theme)
      const events: TestEvent[] = []
      await page.route('**/api/**', async route => {
        const request = route.request()
        const pathname = new URL(request.url()).pathname
        if (pathname === '/api/user-events' && request.method() === 'POST') {
          const payload = request.postDataJSON() as EventCreatePayload
          const event: TestEvent = {
            ...payload, id: 'created-event', user_id: 'e2e-user', source_type: 'manual',
            external_event_id: null,
            created_at: '2026-06-10T12:00:00Z', updated_at: '2026-06-10T12:00:00Z',
          }
          events.push(event)
          await route.fulfill({ status: 201, json: { event } })
          return
        }
        const responses: Record<string, unknown> = {
          '/api/user-events': { events },
          '/api/user-events/public': { events },
          '/api/network-relations/networks': { networks: [] },
          '/api/network-relations/mappings': { mappings: [] },
          '/api/network-relations/rules': { rules: [] },
          '/api/network-relations/assignments': { assignments: [], sources: [] },
          '/api/calendar-sources': { sources: [] },
          '/api/calendar-subscriptions': { subscriptions: [] },
          '/api/calendar-subscriptions/meetings': { meetings: [] },
          '/api/user-events/sync-prefs': { prefs: [] },
          '/api/time-management/modes': { activeModeId: 'mode-main', modes: [
            { id: 'mode-main', name: 'Main' }, { id: 'mode-work', name: 'Work' },
          ] },
        }
        await route.fulfill({ json: responses[pathname] || {} })
      })
      test.skip(!await signInMailboxTest(page), 'Local Supabase URL or E2E login configuration is required.')
      await page.route('**/api/auth/me', route => route.fulfill({ json: {
        user: {
          id: 'e2e-user', email: 'e2e@example.com', accountType: 'google', roles: [],
          themePreferences: { mode: theme, darkThemeId: null, lightThemeId: null, customThemes: [] },
        },
      } }))
      await page.goto('/coordinate-events')
      await expect.poll(() => page.locator('html').evaluate(element => element.classList.contains('dark'))).toBe(theme === 'dark')
      await page.getByRole('button', { name: 'Create Event', exact: true }).click()
      await expect(page.getByRole('button', { name: 'Cancel selection' })).toBeVisible()
      await expect(page.getByRole('dialog', { name: 'Create Event' })).toHaveCount(0)
      const first = page.locator('[data-event-cell="2026-06-10_10:00"]')
      const last = page.locator('[data-event-cell="2026-06-10_11:00"]')
      await first.scrollIntoViewIfNeeded()
      const startBox = await first.boundingBox()
      const endBox = await last.boundingBox()
      if (!startBox || !endBox) throw new Error('Grid range is not visible')
      const x = startBox.x + startBox.width / 2
      const startY = startBox.y + 5
      const endY = endBox.y + 5
      if (phone) {
        const cdp = await context.newCDPSession(page)
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: startY }] })
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: endY }] })
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        await cdp.detach()
      } else {
        await page.mouse.move(x, startY)
        await page.mouse.down()
        await page.mouse.move(x, endY, { steps: 5 })
        await page.mouse.up()
      }
      const dialog = page.getByRole('dialog', { name: 'Create Event' })
      await expect(dialog).toBeVisible()
      await expect(dialog.getByLabel('Start Time (UTC)')).toHaveValue('10:00')
      await expect(dialog.getByLabel('End Time (UTC)')).toHaveValue('12:00')
      await expect(dialog.getByLabel('Event title')).toBeFocused()
      await expect(dialog.getByRole('combobox', { name: 'Calendar Mode' })).toHaveValue('mode-main')
      await dialog.getByRole('combobox', { name: 'Calendar Mode' }).selectOption('mode-work')
      const composer = dialog.locator('.tiptap[contenteditable="true"]')
      await expect(composer).toBeVisible()
      await dialog.getByLabel('Event title').fill('Formatted planning meeting')
      await composer.fill('Agenda')
      await composer.press('Control+a')
      await dialog.getByRole('button', { name: 'B', exact: true }).click()
      await expect(composer.locator('strong')).toHaveText('Agenda')
      await dialog.getByRole('button', { name: 'Location', exact: true }).click()
      await dialog.getByLabel('Location / meeting link', { exact: true }).fill('https://example.com/meet')
      await expect(dialog.getByLabel('Meeting Link', { exact: true })).toHaveCount(0)
      await dialog.getByRole('button', { name: 'Recurrence', exact: true }).click()
      await dialog.getByRole('button', { name: 'Weekly', exact: true }).click()
      await dialog.getByRole('switch', { name: 'Publish to Events Calendar' }).click()
      await dialog.getByRole('button', { name: 'Adjust selection time', exact: true }).click()
      await dialog.getByLabel('Event title').scrollIntoViewIfNeeded()
      await expect(dialog.getByRole('button', { name: 'Create', exact: true })).toBeVisible()
      expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
      await expect(dialog).toMatchAriaSnapshot({ name: `coordinate-create-${theme}-${phone ? 'phone' : 'desktop'}.aria.yml` })
      await expect(dialog).toHaveScreenshot(`coordinate-create-${theme}-${phone ? 'phone' : 'desktop'}.png`, { animations: 'disabled' })
      await dialog.getByRole('button', { name: 'Create', exact: true }).click()
      await expect(dialog).toHaveCount(0)
      expect(events).toHaveLength(1)
      expect(events[0]).toMatchObject({
        description: '**Agenda**', location: 'https://example.com/meet', meeting_link: 'https://example.com/meet',
        start_time: '2026-06-10T10:00:00.000Z', end_time: '2026-06-10T12:00:00.000Z',
        recurrence_rule: { type: 'weekly' }, is_public: true, source_id: 'mode-work',
      })
      await page.reload()
      await page.getByTitle('Formatted planning meeting', { exact: true }).click()
      await expect(page.getByRole('dialog').locator('strong')).toHaveText('Agenda')
      await expect(page.getByRole('dialog').getByRole('link', { name: 'Meeting Link', exact: true })).toHaveCount(1)
      await expect(page.getByRole('dialog').getByRole('link', { name: 'https://example.com/meet', exact: true })).toHaveCount(0)
      const networkResponses = ['networks', 'mappings', 'rules', 'assignments'].map(endpoint =>
        page.waitForResponse(response => new URL(response.url()).pathname === `/api/network-relations/${endpoint}`)
      )
      await page.goto('/events-calendar')
      await Promise.all(networkResponses)
      await page.getByRole('button', { name: /Formatted planning meeting/ }).click()
      await expect(page.getByRole('alert').filter({ hasText: 'Network filters could not be loaded' })).toHaveCount(0)
      await expect(page.getByRole('dialog').locator('strong')).toHaveText('Agenda')
      await expect(page.getByRole('dialog').getByRole('link', { name: 'Join Meeting', exact: true })).toHaveCount(1)
      await expect(page.getByRole('dialog').getByRole('link', { name: 'https://example.com/meet', exact: true })).toHaveCount(0)
    })
  }
}
