import { test, expect } from './fixtures'


for (const valid of [true, false]) test(`APK download hash valid: ${valid}`, async ({ page, mock }) => {
  await mock.reset([])
  const sha256 = 'f16d05ec6b29248d2c61adb1e9263f78e4f7bace1b955014a2d17872cfe4064d'
  await page.route('**/m/android/latest.json', r => r.fulfill({ json: { code: 2, notes: 'Better launch', sha256 } }))
  await page.route('**/m/android/Hermes-2.apk', r => r.fulfill({ body: valid ? 'fixture' : 'bad' }))
  await page.goto('/m/?apk=1')
  await expect(page.getByText('Better launch')).toBeVisible({ timeout: 2000 })
  const download = valid && page.waitForEvent('download')
  await page.getByText('Download APK').click()
  if (download) expect((await download).suggestedFilename()).toBe('Hermes-2.apk')
  else await expect(page.getByText('Verification failed')).toBeVisible()
})

test('a web deployment offers refresh without discarding text', async ({ page, mock }) => {
  await mock.reset([])
  await page.goto('/m/')
  await page.locator('textarea').first().fill('draft')
  await page.route('**/m/index.html', r => r.fulfill({ contentType: 'text/html', body: '<script type="module" src="/m/assets/index-new.js"></script>' }))
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(page.locator('.hm-update').getByText('Refresh')).toBeVisible({ timeout: 2000 })
  await expect(page.locator('textarea').first()).toHaveValue('draft')
})
