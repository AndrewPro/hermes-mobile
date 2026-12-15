import { test, expect, boot, send, openDrawer, row } from './fixtures'

test.beforeEach(async ({ mock, page }) => {
  await mock.reset([{ id: 's1', title: 'First' }, { id: 's2', title: 'Second' }])
  await boot(page, 's1')
  await expect(page.locator('.msg.bot').last()).toContainText('Reply in s1')
})

test('another viewer sends, both see one copy of each turn', async ({ page, context, mock }) => {
  const other = await context.newPage()
  await boot(other, 's1')
  await expect(other.locator('.msg.bot').last()).toContainText('Reply in s1')
  await mock.reply({ text: 'Received' })
  for (const [sender, text] of [[page, 'From phone'], [other, 'From web']] as const) {
    await send(sender, text)
    for (const viewer of [page, other]) {
      await expect(viewer.locator('.msg.user', { hasText: text })).toHaveCount(1)
      await expect(viewer.locator('.send.stop')).toHaveCount(0)
    }
  }
  for (const viewer of [page, other]) await expect(viewer.locator('.msg.bot', { hasText: 'Received' })).toHaveCount(2)
})
test('phone upload reopens as a zoomable photo after switching and reloading', async ({ page, mock }) => {
  await mock.reply({ text: 'Photo saved' })
  await page.locator('input[accept="image/*"]').setInputFiles({ name: 'shot.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64') })
  await send(page, 'Look here')
  await expect(page.getByText('Photo saved')).toBeVisible()
  await page.getByRole('button', { name: 'Open photo' }).tap()
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect.poll(async () => (await mock.calls()).filter(c => c.method === 'session.resume').length).toBeGreaterThan(1)
  await expect(page.getByRole('dialog', { name: 'Photo' })).toBeVisible()
  await page.keyboard.press('Escape')
  for (const title of ['Second', 'First']) {
    await openDrawer(page)
    await row(page, title).tap()
    await expect(page.locator('.shell.drawer-open')).toHaveCount(0)
  }
  const photo = page.locator('.photo-open img')
  await expect(photo).toBeVisible()
  await page.reload()
  await expect.poll(() => photo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1)
  await expect(page.locator('.msg.user .bubble').last()).toHaveText('Look here')
  await photo.tap()
  const viewer = page.getByRole('dialog', { name: 'Photo' })
  await expect(viewer).toBeVisible()
  await page.screenshot({ path: 'test-results/mobile-photo.png' })
  await viewer.getByRole('button', { name: 'Zoom in' }).tap()
  await viewer.getByRole('button', { name: 'Close photo' }).tap()
  await expect(viewer).toBeHidden()
})

test('shared question uses the prompt generation, not a local RPC reply', async ({ page, request, mock }) => {
  const prompt = { kind: 'clarify', prompt_id: 'q7', execution_generation: 7, question: 'Which target?', choices: ['Stage', 'Prod'] }
  await request.post('/__mock/emit', { data: { type: 'clarify.request', session_id: 's1', payload: prompt } })
  await expect(page.getByText('Which target?')).toBeVisible()
  await page.getByText('Stage', { exact: true }).tap()
  await page.getByRole('button', { name: 'Send answer' }).tap()
  await expect.poll(async () => (await mock.calls()).find(c => c.method === 'clarify.respond')?.params)
    .toEqual({ session_id: 's1', prompt_id: 'q7', execution_generation: 7, answer: 'Stage' })
  await expect(page.locator('.clarify')).toHaveCount(0)
})

test('retained approvals offer only the allowed choices and survive unrelated cancellation', async ({ page, request, mock }) => {
  const prompt = { kind: 'approval', prompt_id: 'a1', execution_generation: 9, command: 'make test', choices: ['once', 'deny'] }
  await request.post('/__mock/emit', { data: { type: 'approval.request', session_id: 's1', payload: prompt } })
  await page.reload()
  await expect(page.getByText('make test')).toBeVisible()
  await page.screenshot({ path: 'test-results/mobile-permission.png' })
  await request.post('/__mock/emit', { data: { type: 'request.cancel', session_id: 's1', payload: { id: 'other' } } })
  await expect(page.getByRole('button', { name: 'Always allow' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Allow once' }).tap()
  await expect.poll(async () => (await mock.calls()).find(c => c.method === 'approval.respond')?.params)
    .toEqual({ session_id: 's1', prompt_id: 'a1', execution_generation: 9, choice: 'once' })
})

test('sensitive requests stay open for Web without a reply or a chat input for secrets', async ({ page, mock }) => {
  await mock.ask('s1', 'secret')
  await expect(page.getByText(/Secure input/)).toBeVisible()
  await expect(page.getByRole('link', { name: 'Open in Webapp' })).toHaveAttribute('href', '/#/s1')
  expect(await mock.answers()).toEqual([])
})

test('batch negotiation covers sends and another viewer can settle a waiting form', async ({ page, mock, context }) => {
  const other = await context.newPage()
  await boot(other, 's1')
  await expect(other.locator('.msg.bot').last()).toContainText('Reply in s1')
  await mock.reply({ hold: true })
  await send(page, 'Question please')
  await expect.poll(async () => (await mock.calls()).find(c => c.method === 'prompt.submit')?.params.clarify_batch).toBe(true)
  await mock.ask('s1')
  await expect(page.locator('.clarify')).toBeVisible()
  await other.locator('.choice').first().tap()
  await other.getByRole('button', { name: 'Send answer' }).tap()
  await expect(page.locator('.clarify')).toHaveCount(0)
  expect(await mock.answers()).toHaveLength(1)
  await mock.reply({ hold: false })
})

test('pending connection then another question: settle only the matching request', async ({ page, request, mock }) => {
  const emit = (type: string, payload: object) => request.post('/__mock/emit', { data: { type, session_id: 's1', payload } })
  await emit('connection.request', { op_id: 'op', seq: 1 })
  await expect(page.getByText(/Account connection/)).toBeVisible()
  await mock.ask('s1')
  await emit('connection.update', { op_id: 'op', seq: 2, settled: true })
  await expect(page.getByText('Red or blue?')).toBeVisible()
  await page.getByRole('button', { name: 'Skip' }).tap()
  await expect(page.locator('.ask')).toHaveCount(0)
})

test('history handles native attachment suffix but never fetches arbitrary paths', async ({ page, mock }) => {
  const reads: string[] = []
  await page.route('**/api/fs/read-data-url?*', route => {
    reads.push(new URL(route.request().url()).searchParams.get('path')!)
    return route.fulfill({ status: 404, json: {} })
  })
  await mock.messages('s1', [
    { role: 'user', text: '@image:/etc/private.png' },
    { role: 'user', text: 'Photo only\n\n[Image attached at: /home/test/cache/images/img.png]\n[screenshot]' },
    // Gateway-retained input (content-addressed): the form phone uploads persist as today.
    { role: 'user', text: `Retained\n\n[Image attached at: /home/test/cache/documents/native-inputs/${'ab'.repeat(32)}/upload_x1.png]\n[screenshot]` },
    { role: 'user', text: '[Image attached at: /home/test/cache/documents/native-inputs/notahash/upload_x2.png]\n[screenshot]' }
  ])
  await page.reload()
  await expect(page.getByText('Photo unavailable · Retry')).toHaveCount(2)
  await expect(page.locator('.msg.user .bubble')).toHaveText([
    '@image:/etc/private.png',
    'Photo only',
    'Retained',
    '[Image attached at: /home/test/cache/documents/native-inputs/notahash/upload_x2.png]\n[screenshot]'
  ])
  expect(reads).toEqual(['/home/test/cache/images/img.png', `/home/test/cache/documents/native-inputs/${'ab'.repeat(32)}/upload_x1.png`])
})

