// The clarify tool's questions ("A, B, C or Other") answered in-app. Wire shapes follow
// tui_gateway/contracts/server_requests.py: ClarifyRequestParams in, ClarifyResult back.
import { test, expect, boot } from './fixtures'

test.beforeEach(async ({ mock }) => {
  await mock.reset([{ id: 'c1', title: 'Question chat' }])
})

const card = '.clarify'

test('single choice: shows options with Recommended badge, sends the picked raw choice', async ({ page, mock }) => {
  await boot(page, 'c1')
  await expect(page.locator('.msg.bot').last()).toContainText('Reply in c1')
  await mock.ask('c1', 'clarify', [
    { qid: 'q0', question: 'Which backup target?', choices: ['TrueNAS (Recommended)', 'Backblaze B2', 'Both'] }
  ])
  await expect(page.locator(card)).toBeVisible()
  await expect(page.locator('.cq-text')).toHaveText('Which backup target?')
  await expect(page.locator('.choice:not(.other) .choice-label')).toHaveText(['TrueNAS', 'Backblaze B2', 'Both'])
  await expect(page.locator('.choice').first().locator('.choice-rec')).toHaveText('Recommended')
  await expect(page.locator('.choice.other')).toBeVisible()
  const send = page.getByRole('button', { name: 'Send answer' })
  await expect(send).toBeDisabled()
  await page.locator('.choice', { hasText: 'Backblaze B2' }).tap()
  await expect(page.locator('.choice.on')).toHaveCount(1)
  await page.screenshot({ path: 'test-results/clarify-single.png' })
  await send.tap()
  await expect(page.locator(card)).toHaveCount(0)
  await expect.poll(() => mock.answers()).toEqual([
    expect.objectContaining({ session_id: 'c1', result: { answers: { q0: 'Backblaze B2' }, outcome: 'submitted' } })
  ])
})

test('Other: typed free text replaces the choice', async ({ page, mock }) => {
  await boot(page, 'c1')
  await mock.ask('c1')
  await page.locator('.choice', { hasText: 'Red' }).tap()
  await page.locator('.choice.other').tap()
  await expect(page.locator('.choice.on')).toHaveCount(1) // Other deselects Red
  await page.locator('.cq-other').fill('  Green, actually  ')
  await page.getByRole('button', { name: 'Send answer' }).tap()
  await expect.poll(async () => (await mock.answers())[0]?.result).toEqual({ answers: { q0: 'Green, actually' }, outcome: 'submitted' })
})

test('multi-select + open question + partial send', async ({ page, mock }) => {
  await boot(page, 'c1')
  await mock.ask('c1', 'clarify', [
    { qid: 'q0', question: 'Which hosts?', choices: ['web1', 'web2', 'db1'], multi_select: true },
    { qid: 'q1', question: 'Any notes for the run?' },
    { qid: 'q2', question: 'Reboot after?', choices: ['Yes', 'No'] }
  ])
  await expect(page.locator('.cq')).toHaveCount(3)
  await expect(page.locator('.cq').nth(0).locator('.cq-hint')).toHaveText('Pick any that apply')
  await page.locator('.cq').nth(0).locator('.choice', { hasText: 'web1' }).tap()
  await page.locator('.cq').nth(0).locator('.choice', { hasText: 'db1' }).tap()
  await expect(page.locator('.cq').nth(0).locator('.choice.on')).toHaveCount(2)
  // An open question (no choices) shows its text box straight away.
  await page.locator('.cq').nth(1).locator('.cq-other').fill('after 2am')
  await expect(page.locator('.clarify-count')).toHaveText('2/3 answered')
  await page.screenshot({ path: 'test-results/clarify-multi.png' })
  await page.getByRole('button', { name: 'Send 2 of 3' }).tap()
  await expect.poll(async () => (await mock.answers())[0]?.result).toEqual({
    answers: { q0: JSON.stringify(['web1', 'db1']), q1: 'after 2am', q2: null },
    outcome: 'submitted'
  })
})

test('Skip cancels the whole question set', async ({ page, mock }) => {
  await boot(page, 'c1')
  await mock.ask('c1')
  await page.getByRole('button', { name: 'Skip' }).tap()
  await expect(page.locator(card)).toHaveCount(0)
  await expect.poll(async () => (await mock.answers())[0]?.result).toEqual({ outcome: 'cancelled' })
})

test('a question asked while the chat was closed appears on open (open_requests replay)', async ({ page, mock }) => {
  await boot(page)
  await mock.ask('c1', 'clarify', [{ qid: 'q0', question: 'Deploy now?', choices: ['Yes', 'No'] }])
  await page.goto('/m/#c1')
  await page.reload()
  await expect(page.locator('.cq-text')).toHaveText('Deploy now?')
  await page.locator('.choice', { hasText: 'Yes' }).tap()
  await page.getByRole('button', { name: 'Send answer' }).tap()
  await expect.poll(async () => (await mock.answers())[0]?.result).toEqual({ answers: { q0: 'Yes' }, outcome: 'submitted' })
})

test('approvals still hand off to the Webapp (not answered here)', async ({ page, mock }) => {
  await boot(page, 'c1')
  await mock.ask('c1', 'approval')
  await expect(page.getByText('Hermes wants approval to run a command.')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Open in Webapp' })).toBeVisible()
  await page.waitForTimeout(500)
  expect(await mock.answers()).toEqual([])
})
