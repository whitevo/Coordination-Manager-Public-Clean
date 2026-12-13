import { expect, test } from '@playwright/test'

for (const mode of ['light', 'dark'] as const) {
  for (const width of [390, 1280, 2560]) {
    test(`public Oversight: ${mode}, ${width}px, equal-valued adjacent lines`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 900 })
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.addInitScript((theme) => {
        localStorage.setItem('theme-preferences', JSON.stringify({
          mode: theme, darkThemeId: null, lightThemeId: null, customThemes: [],
        }))
      }, mode)
      const privateRequests: string[] = []
      page.on('request', req => {
        if (req.url().includes('/api/admin/oversight/')) privateRequests.push(req.url())
      })
      await page.route('**/api/**', async route => {
        const url = new URL(route.request().url())
        if (url.pathname === '/api/oversight/health-signals') {
          const bucket = { total: 21, last24h: 3, last7d: 21, last30d: 21 }
          await route.fulfill({ json: {
            users: bucket, calendars: bucket, meetings: bucket, availability: bucket,
            announcements: bucket, feedback: bucket, accountDeletions: bucket,
          } })
        } else if (url.pathname === '/api/oversight/interaction-timeseries') {
          await route.fulfill({ json: { series: Array.from({ length: 7 }, (_, index) => ({
            date: `2026-11-0${index + 1}`, users: 3, calendars: 3, meetings: 3,
            availability: 3, announcements: 3, feedback: 3, account_deletions: 3,
          })) } })
        } else {
          await route.fulfill({ json: {} })
        }
      })

      await page.goto('/admin/oversight')
      await expect(page.getByRole('heading', { name: 'Platform Oversight' })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Announcements', exact: true })).toBeVisible()
      await expect(page.getByText('Account Creation Log', { exact: true })).toHaveCount(0)
      await expect(page.getByText('Captcha Mode Control', { exact: true })).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'Show tip', exact: true })).toHaveCount(8)

      const lines = page.locator('.recharts-line-curve')
      await expect(lines).toHaveCount(7)
      await expect(page.locator('.recharts-area-area')).toHaveCount(0)
      const tops = await lines.evaluateAll(elements => elements.map(element =>
        Math.round(element.getBoundingClientRect().top * 10) / 10,
      ))
      expect(new Set(tops).size).toBe(7)
      const sortedTops = [...tops].sort((a, b) => a - b)
      expect(sortedTops[6] - sortedTops[0]).toBeLessThanOrEqual(14)
      for (const fill of await lines.evaluateAll(elements => elements.map(element => getComputedStyle(element).fill))) {
        expect(fill).toBe('none')
      }

      const frame = await page.getByTestId('interaction-chart-frame').boundingBox()
      expect(frame?.height).toBeGreaterThanOrEqual(288)
      if (width >= 1280) {
        expect(frame?.width).toBeGreaterThan(width * 0.85)
      }

      await page.locator('.recharts-wrapper').hover()
      await expect(page.locator('.recharts-tooltip-item-value')).toHaveText(Array(7).fill('3'))
      await page.getByRole('button', { name: 'Show tip', exact: true }).nth(5).click()
      await expect(page.getByText(/Successfully executed immediate or scheduled announcements/)).toBeVisible()
      await page.getByRole('button', { name: 'Unpin tip' }).click()
      await page.getByRole('button', { name: 'Users', exact: true }).click()
      await expect(lines).toHaveCount(6)
      await page.getByRole('button', { name: 'Users', exact: true }).click()
      await expect(lines).toHaveCount(7)

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
      expect(overflow).toBe(false)
      expect(privateRequests).toEqual([])
      await testInfo.attach(`oversight-${mode}-${width}`, {
        body: await page.screenshot({ fullPage: true }),
        contentType: 'image/png',
      })
      if (width < 768) {
        await page.getByRole('button', { name: 'Open navigation menu' }).click()
      } else {
        await page.getByRole('button', { name: 'Tools', exact: true }).hover()
      }
      await expect(page.getByRole('link', { name: /Platform Oversight/ }).last()).toBeVisible()
    })
  }
}
