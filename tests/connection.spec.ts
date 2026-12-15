// Cold start with a chat in the URL: exactly one gateway socket and no error toast.
// Regression: pageshow fired during startup while the first dial was still minting its ticket, so a
// second socket was dialed and the first one's onopen released waiting calls onto the unopened one
// ("Couldn't open chat: Not connected").
import { test, expect, boot } from './fixtures'

test('cold start opens one socket and the chat, with no error toast', async ({ page, mock }) => {
  await mock.reset([{ id: 'c1', title: 'Cold start chat' }])
  let sockets = 0
  page.on('websocket', ws => {
    if (ws.url().includes('/api/ws')) sockets++
  })
  await boot(page, 'c1')
  await expect(page.locator('.msg.bot').last()).toContainText('Reply in c1')
  await page.waitForTimeout(800)
  expect(sockets).toBe(1)
  await expect(page.locator('.toast')).toHaveCount(0)
})

test('returning to the tab (pageshow / visible) does not dial a second socket', async ({ page, mock }) => {
  await mock.reset([{ id: 'c1', title: 'Cold start chat' }])
  let sockets = 0
  page.on('websocket', ws => {
    if (ws.url().includes('/api/ws')) sockets++
  })
  await boot(page, 'c1')
  await expect(page.locator('.msg.bot').last()).toContainText('Reply in c1')
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pageshow'))
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('online'))
  })
  await page.waitForTimeout(800)
  expect(sockets).toBe(1)
  await expect(page.locator('.toast')).toHaveCount(0)
})
