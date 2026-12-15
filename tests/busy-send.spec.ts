// Sending while a reply runs: text steers into the live turn, attachments queue for the next one.
// Plus the attach buttons: + = Photo Picker (image-only input), paperclip = generic file chooser.
import { test, expect, boot, send } from './fixtures'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
)

test.beforeEach(async ({ mock }) => {
  await mock.reset([{ id: 's1', title: 'Weekly backups' }])
})

test('typing mid-reply steers it: note lands after the text so far, reply continues below, no restart', async ({ page, mock }) => {
  await boot(page, 's1')
  await mock.reply({ delay_ms: 50, pre: 'Checking disks. ', text: 'All healthy.', hold: true })
  await send(page, 'check the NAS')
  await expect(page.locator('.msg.bot').last()).toContainText('Checking disks.')

  // Empty composer mid-turn: one big Stop, nothing else.
  await expect(page.locator('.send.stop')).toBeVisible()
  await expect(page.locator('textarea')).toHaveAttribute('placeholder', 'Add to this reply…')

  await page.locator('textarea').fill('also check RAM')
  await expect(page.locator('.stop-mini')).toBeVisible()
  await page.locator('.send[aria-label="Steer"]').tap()
  await expect(page.locator('.msg.user').last()).toContainText('also check RAM')
  await expect(page.locator('textarea')).toHaveValue('')

  const calls = await mock.calls()
  expect(calls.filter(c => c.method === 'session.steer').map(c => c.params.text)).toEqual(['also check RAM'])
  expect(calls.filter(c => c.method === 'session.interrupt')).toHaveLength(0)
  expect(calls.filter(c => c.method === 'prompt.submit')).toHaveLength(1)

  await mock.reply({ hold: false })
  await expect(page.locator('.msg.bot').last()).toContainText('All healthy. (steered: also check RAM)')
  await expect(page.locator('.send.stop')).toHaveCount(0)

  // Order: bot "Checking disks." → user note → bot continuation; the sealed text is not repeated.
  const order = await page.locator('.msgs .msg').evaluateAll(els =>
    els.map(e => (e.classList.contains('user') ? 'U:' : 'B:') + (e.textContent || '').trim().slice(0, 40))
  )
  const last3 = order.slice(-3)
  expect(last3[0]).toMatch(/^B:Checking disks\./)
  expect(last3[1]).toMatch(/^U:also check RAM/)
  expect(last3[2]).toMatch(/^B:All healthy\./)
  expect(order.filter(o => o.includes('Checking disks.'))).toHaveLength(1)
})

test('an attachment sent mid-reply queues for the next turn, then runs', async ({ page, mock }) => {
  await boot(page, 's1')
  await mock.reply({ delay_ms: 50, hold: true })
  await send(page, 'first')
  await expect(page.locator('.send.stop')).toBeVisible()

  await page.locator('input[type=file][accept="image/*"]').setInputFiles({ name: 'shot.png', mimeType: 'image/png', buffer: PNG })
  await expect(page.locator('.att.ready')).toHaveCount(1)
  await page.locator('textarea').fill('look at this')
  await page.locator('.send[aria-label="Queue"]').tap()

  await expect(page.locator('.queued')).toContainText('look at this')
  await expect(page.locator('.queued-tag')).toBeVisible()
  const submits = (await mock.calls()).filter(c => c.method === 'prompt.submit')
  expect(submits).toHaveLength(2)
  expect(submits[1].params.queued).toBe(true)
  expect(submits[1].params.attachments?.[0]?.path).toContain('shot')
  expect((await mock.calls()).filter(c => c.method === 'session.steer')).toHaveLength(0)

  await mock.reply({ hold: false })
  await expect(page.locator('.msg.bot').last()).toContainText('mock reply: look at this')
  await expect(page.locator('.queued')).toHaveCount(0)
  await expect(page.locator('.msg.user').last()).toContainText('look at this')
})

test('+ opens the image-only picker (Android Photo Picker); the paperclip opens the generic chooser', async ({ page }) => {
  await boot(page, 's1')
  const [photos] = await Promise.all([page.waitForEvent('filechooser'), page.locator('.box .attach').tap()])
  expect(await photos.element().getAttribute('accept')).toBe('image/*')
  expect(photos.isMultiple()).toBe(true)
  const [files] = await Promise.all([page.waitForEvent('filechooser'), page.locator('.files-btn').tap()])
  expect(await files.element().getAttribute('accept')).toBeNull()
})

test('mid-turn composer (+, clip, text, stop, steer) fits a 360px phone', async ({ page, mock }) => {
  await page.setViewportSize({ width: 360, height: 760 })
  await boot(page, 's1')
  await mock.reply({ delay_ms: 50, hold: true })
  await send(page, 'go')
  await page.locator('textarea').fill('more')
  for (const sel of ['.box .attach', '.files-btn', 'textarea', '.stop-mini', '.send[aria-label="Steer"]']) {
    const b = (await page.locator(sel).boundingBox())!
    expect(b.x, sel).toBeGreaterThanOrEqual(0)
    expect(b.x + b.width, sel).toBeLessThanOrEqual(360)
  }
  expect((await page.locator('textarea').boundingBox())!.width).toBeGreaterThan(150)
  await page.screenshot({ path: 'test-results/busy-composer-360.png' })
  await mock.reply({ hold: false })
})
