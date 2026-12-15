// Session status dots (v0.5.0). Mapping: gray = idle, spinner = running,
// green = finished with a reply the user hasn't read, blue = waiting on the user (approval / clarify).
import { test, expect, boot, openDrawer, closeDrawer, row, dotOf, send } from './fixtures'

const SESSIONS = [
  { id: 'idle1', title: 'Idle chat' },
  { id: 'done1', title: 'Finished chat', unread: true },
  { id: 'run1', title: 'Running chat' },
  { id: 'ask1', title: 'Question chat' }
]

test.beforeEach(async ({ mock }) => {
  await mock.reset(SESSIONS, { run1: 'working', ask1: 'waiting' })
})

test('each row shows its state with a dot and a label', async ({ page }) => {
  await boot(page)
  await openDrawer(page)
  await expect.poll(() => dotOf(page, 'Question chat')).toBe('needs-input')
  expect(await dotOf(page, 'Running chat')).toBe('working')
  expect(await dotOf(page, 'Finished chat')).toBe('unread')
  expect(await dotOf(page, 'Idle chat')).toBe('idle')
  await expect(row(page, 'Question chat').locator('.s-state')).toHaveText('Needs you')
  await expect(row(page, 'Running chat').locator('.s-state')).toHaveText('Running')
  await expect(row(page, 'Finished chat').locator('.s-state')).toHaveText('New reply')
  await expect(row(page, 'Idle chat').locator('.s-state')).toHaveCount(0)
  await page.screenshot({ path: 'test-results/dots-drawer.png' })
})

test('menu badge shows the loudest state while the drawer is closed', async ({ page, mock }) => {
  await boot(page)
  await expect(page.locator('.menu-badge')).toHaveClass(/needs-input/)
  await mock.live('ask1', 'idle')
  await expect(page.locator('.menu-badge')).toHaveClass(/unread/, { timeout: 8000 })
  await mock.unread('done1', false)
  await expect(page.locator('.menu-badge')).toHaveClass(/working/, { timeout: 8000 })
  await mock.live('run1', 'idle')
  await expect(page.locator('.menu-badge')).toHaveCount(0, { timeout: 8000 })
})

test('a background turn that finishes flips Running to New reply', async ({ page, mock }) => {
  await boot(page)
  await openDrawer(page)
  await expect.poll(() => dotOf(page, 'Running chat')).toBe('working')
  await mock.live('run1', 'idle')
  await mock.unread('run1', true)
  await expect.poll(() => dotOf(page, 'Running chat'), { timeout: 6000 }).toBe('unread')
})

test('opening an unread chat marks it read on the gateway', async ({ page, mock }) => {
  await boot(page)
  await openDrawer(page)
  await row(page, 'Finished chat').tap()
  await expect(page.locator('.msg.bot').last()).toContainText('Reply in done1')
  await expect.poll(() => mock.unreadWrites()).toContainEqual(['done1', false])
  await openDrawer(page)
  expect(await dotOf(page, 'Finished chat')).toBe('idle')
})

test('the open chat: running while its turn streams, then idle (not unread) once read', async ({ page, mock }) => {
  await boot(page, 'idle1')
  await expect(page.locator('.msg.bot').last()).toContainText('Reply in idle1')
  await mock.reply({ hold: true, delay_ms: 50 })
  await send(page, 'long job')
  await openDrawer(page)
  await expect.poll(() => dotOf(page, 'Idle chat')).toBe('working')
  await closeDrawer(page)
  await mock.reply({ hold: false })
  await expect(page.locator('.msg.bot').last()).toContainText('mock reply: long job')
  // The mock marks the turn unread (as the real watermark does); it's on screen, so the app clears it.
  await expect.poll(() => mock.unreadWrites(), { timeout: 6000 }).toContainEqual(['idle1', false])
  await openDrawer(page)
  expect(await dotOf(page, 'Idle chat')).toBe('idle')
})

test('a question on the open chat marks it Needs you', async ({ page, mock }) => {
  await boot(page, 'idle1')
  await expect(page.locator('.msg.bot').last()).toContainText('Reply in idle1')
  await mock.ask('idle1')
  await expect(page.getByText('Needs your answer')).toBeVisible()
  await openDrawer(page)
  expect(await dotOf(page, 'Idle chat')).toBe('needs-input')
})
