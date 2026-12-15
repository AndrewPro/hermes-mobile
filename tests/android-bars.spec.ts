import { test, expect, openDrawer } from './fixtures'

for (const mode of ['dark', 'light'] as const) test(`Android drawer blends into system bars: ${mode}`, async ({ page, mock }, info) => {
  await mock.reset([{ id: 'test', title: 'Android launcher' }])
  await page.emulateMedia({ colorScheme: mode })
  await page.goto('/m/?apk=3')
  await openDrawer(page)
  const color = mode === 'dark' ? 'rgb(26, 26, 26)' : 'rgb(255, 255, 255)'
  await expect(page.locator('.top')).toHaveCSS('background-color', mode === 'dark' ? 'rgb(12, 12, 12)' : color)
  for (const part of ['body', '.drawer', '.composer']) {
    await expect(page.locator(part)).toHaveCSS('background-color', color, { timeout: 1000 })
  }
  await page.screenshot({ path: info.outputPath('drawer.png') })
})
