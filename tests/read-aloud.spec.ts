// Read aloud: the speaker button under a reply must make sound quickly. Regression for "I press the
// speaker and hear nothing": the old path waited for the whole reply to synthesize (15-48 s) before
// playing, so a second tap (= stop) cancelled it silently. Now it streams PCM per sentence.
import { test, expect, boot } from './fixtures'

const REPLY = 'First sentence of the reply. Second sentence follows here. And a **third** one.'

async function setup(page, mock, mode: 'stream' | 'fallback' | 'slow') {
  await mock.reset([{ id: 'r1', title: 'Read chat' }])
  await mock.speak(mode)
  await mock.messages('r1', [
    { role: 'user', text: 'Say something', row_id: 1 },
    { role: 'assistant', text: REPLY, row_id: 2 }
  ])
  await boot(page, 'r1')
  await expect(page.locator('.msg.bot').last()).toContainText('Second sentence')
  return page.locator('.act[aria-label="Read aloud"]').last()
}

test('streams speech over speak-stream with a subprotocol ticket, then returns to idle', async ({ page, mock }) => {
  const btn = await setup(page, mock, 'stream')
  await btn.tap()
  await expect(page.locator('.act[aria-label="Stop reading"]')).toBeVisible()
  await expect(page.locator('.act[aria-label="Read aloud"]')).toBeVisible({ timeout: 4000 })
  expect(await page.evaluate(() => document.querySelector('.toast')?.textContent || '')).toBe('')
  const calls = await mock.calls()
  expect(calls.some(c => c.ticket === 'speak-stream')).toBeTruthy()
  const st = calls.find(c => 'speak_stream' in c)!
  expect(st.ticket_proto).toBe(true)
  expect(st.url).not.toContain('ticket=')
  expect(st.speak_stream).toContain('Second sentence')
  expect(st.speak_stream).not.toContain('**') // sanitized before sending
  expect(calls.some(c => 'speak_post' in c)).toBe(false)
})

test('falls back to POST /api/audio/speak when the stream has no audio', async ({ page, mock }) => {
  const btn = await setup(page, mock, 'fallback')
  await btn.tap()
  await expect.poll(async () => (await mock.calls()).some(c => 'speak_post' in c)).toBe(true)
  await expect(page.locator('.act[aria-label="Read aloud"]')).toBeVisible({ timeout: 4000 })
  expect(await page.evaluate(() => document.querySelector('.toast')?.textContent || '')).toBe('')
})

test('second tap stops playback and closes the stream', async ({ page, mock }) => {
  const btn = await setup(page, mock, 'slow')
  await btn.tap()
  const stop = page.locator('.act[aria-label="Stop reading"]')
  await expect(stop).toBeVisible()
  await expect(stop.locator('.act-spin')).toHaveCount(0) // audio is actually playing, not preparing
  await stop.tap()
  await expect(page.locator('.act[aria-label="Read aloud"]')).toBeVisible()
  await expect.poll(async () => (await mock.calls()).find(c => 'speak_stream' in c)?.stopped).toBe(true)
})
