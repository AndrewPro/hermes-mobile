// Model picker: every configured choice is listed, and a pick on a new chat rides into session.create.
import { test, expect, boot, send, TEST_MODELS } from './fixtures'

test.beforeEach(async ({ mock }) => {
  await mock.reset([{ id: 's1', title: 'Weekly backups' }])
})

test('models.json choices are offered and a pick is carried into a new chat', async ({ page, mock }) => {
  await boot(page)
  await page.locator('.chip.model').tap()
  const sheet = page.getByRole('dialog', { name: 'Model' })
  await page.screenshot({path:test.info().outputPath('models.png'),scale:'css',animations:'disabled'})
  for (const { label } of TEST_MODELS)
    await expect(sheet.locator('.m-label', { hasText: label })).toHaveCount(1)
  await expect(sheet.locator('.m-label')).toHaveCount(TEST_MODELS.length)
  await sheet.locator('.sheet-btn', { hasText: 'GPT 6.3 Astra' }).tap()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('.chip.model')).toContainText('GPT 6.3 Astra')
  await mock.reply({ delay_ms: 50, text: 'ok' })
  await send(page, 'hi')
  await expect(page.locator('.msg.bot').last()).toContainText('ok')
  const create = (await mock.calls()).find(c => c.method === 'session.create')
  expect(create?.params).toMatchObject({ model: 'gpt-6.3-astra', provider: 'openai-codex' })
  // 360px: the longer label still fits the sheet without horizontal overflow.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  expect(overflow).toBeLessThanOrEqual(0)
})

test('without models.json the built-in example list is shown', async ({ page }) => {
  await page.route('**/m/models.json', r => r.fulfill({ status: 404, body: 'not found' }))
  await boot(page)
  await page.locator('.chip.model').tap()
  const sheet = page.getByRole('dialog', { name: 'Model' })
  await expect(sheet.locator('.m-label', { hasText: 'Opus 5.5' })).toHaveCount(1)
  await expect(sheet.locator('.m-label', { hasText: 'Local model' })).toHaveCount(0)
})
