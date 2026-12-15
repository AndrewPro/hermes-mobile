// Core flows: the app boots, lists chats, opens one, and streams a reply. Guards against harness rot too.
import { test, expect, boot, openDrawer, row, send } from './fixtures'

test.beforeEach(async ({ mock }) => {
  await mock.reset([
    { id: 's1', title: 'Weekly backups', pinned: true },
    { id: 's2', title: 'Router settings' }
  ])
})

test('boots, lists chats grouped with Pinned first, no horizontal overflow', async ({ page }) => {
  await boot(page)
  await openDrawer(page)
  await expect(page.locator('.d-list h3').first()).toHaveText('Pinned')
  await expect(row(page, 'Weekly backups')).toBeVisible()
  await expect(row(page, 'Router settings')).toBeVisible()
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  expect(overflow).toBeLessThanOrEqual(0)
})

test('opens a chat and closes the drawer', async ({ page }) => {
  await boot(page)
  await openDrawer(page)
  await row(page, 'Router settings').tap()
  await expect(page.locator('.shell.drawer-open')).toHaveCount(0)
  await expect(page.locator('.msg.bot').last()).toContainText('Reply in s2')
  await expect(page.locator('.top .t1')).toHaveText('Router settings')
})

test('sends a prompt and renders the streamed reply', async ({ page, mock }) => {
  await boot(page, 's1')
  await mock.reply({ delay_ms: 100, text: 'All **green**.' })
  await send(page, 'status?')
  await expect(page.locator('.msg.user').last()).toContainText('status?')
  await expect(page.locator('.msg.bot').last()).toContainText('All green.')
  // Turn over: Stop goes away (an empty composer shows the mic, not Send).
  await expect(page.locator('.send.stop')).toHaveCount(0)
})
