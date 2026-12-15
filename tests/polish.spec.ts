import { test, expect, openDrawer } from './fixtures'

for (const mode of ['dark', 'light'] as const) test(`Conversation layout in ${mode} mode`, async ({page, mock}, info) => {
  await page.setViewportSize({width: 412, height: 915})
  await page.emulateMedia({colorScheme: mode})
  await mock.reset([{id: 'a', title: 'Choosing a GPU for local models'}, {id: 'b', title: 'Android build and automatic updates'}, {id: 'c', title: 'Storage and backup planning'}])
  await mock.messages('a', [
    {role: 'user', text: 'What should I check before buying a GPU for local models?', row_id: 1},
    {role: 'assistant', text: 'Start with **the model you want to run** and how much context you actually use. Those two choices determine how much memory you need.\n\n### What to compare\n\n- **VRAM:** Leave room for the context cache, not just the weights.\n- **Speed:** Compare tokens per second with the same model and settings.\n- **Power:** Check the power supply and available space in the case.\n\nIf your current card fits the model, try a longer conversation before you upgrade. That’s where memory pressure often shows up.', row_id: 2}
  ])
  await page.goto('/m/?apk=4#a')
  await expect(page.locator('.msg.bot')).toContainText('VRAM')
  await page.waitForTimeout(450)
  await page.screenshot({path:info.outputPath(`${mode}.png`),scale:'css'})
  await openDrawer(page)
  await page.screenshot({path:info.outputPath(`${mode}-drawer.png`),scale:'css'})
  await page.goBack()
  await expect(page.getByPlaceholder('Ask Hermes')).toBeVisible({timeout:1000})
  const input = page.getByPlaceholder('Ask Hermes')
  await input.fill('first\nsecond\nthird')
  await expect(input).toHaveCSS('height', '84px')
  await input.fill('')
  await expect(input).toHaveCSS('height', '40px')
  await page.getByRole('button',{name:'More options'}).tap()
  await page.getByText('Chat actions',{exact:true}).tap()
  await expect(page.getByText('Rename',{exact:true})).toBeVisible()
})
