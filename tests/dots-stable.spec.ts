// Regression guard: idle rows must stay still. Gray dots were seen "blinking" on a phone.
import { test, expect, boot, openDrawer } from './fixtures'

test('idle dots never animate, change class, or remount across status polls', async ({ page, mock }) => {
  const sessions = Array.from({ length: 25 }, (_, i) => ({ id: `s${i}`, title: `Chat ${i}`, unread: i === 3 }))
  await mock.reset(sessions, { s0: 'working' })
  await boot(page)
  await openDrawer(page)
  await expect(page.locator('.sdot.working')).toHaveCount(1)
  // Watch every dot for class flips and node replacement while several polls (2 s each) run,
  // including a status change elsewhere (which triggers a list refresh).
  await page.evaluate(() => {
    const w = window as any
    w.__dotEvents = []
    w.__dotNodes = new Map([...document.querySelectorAll('.s-item')].map(r => [r.querySelector('.s-title')!.textContent, r.querySelector('.sdot')]))
    new MutationObserver(ms => {
      for (const m of ms) {
        const t = m.target as HTMLElement
        if (m.type === 'attributes' && t.classList?.contains('sdot')) w.__dotEvents.push(['class', t.closest('.s-item')?.querySelector('.s-title')?.textContent, m.oldValue, t.className])
        if (m.type === 'childList') for (const n of m.removedNodes) if ((n as HTMLElement).querySelector?.('.sdot') || (n as HTMLElement).classList?.contains('sdot')) w.__dotEvents.push(['removed', (n as HTMLElement).textContent?.slice(0, 20)])
      }
    }).observe(document.querySelector('.d-list')!, { subtree: true, childList: true, attributes: true, attributeOldValue: true, attributeFilter: ['class'] })
  })
  await page.waitForTimeout(3000)
  await mock.live('s5', 'working')
  await page.waitForTimeout(3000)
  await mock.live('s5', 'idle')
  await page.waitForTimeout(3000)
  const report = await page.evaluate(() => {
    const w = window as any
    const remounted = [...document.querySelectorAll('.s-item')].filter(r => w.__dotNodes.get(r.querySelector('.s-title')!.textContent) !== r.querySelector('.sdot')).map(r => r.querySelector('.s-title')!.textContent)
    // Only Running (spinner) and Needs you (pulse) may move; idle and New reply must be still.
    const animatedIdle = [...document.querySelectorAll('.sdot.idle, .sdot.unread')].filter(d => getComputedStyle(d).animationName !== 'none').length
    return { events: w.__dotEvents, remounted, animatedIdle }
  })
  console.log(JSON.stringify(report, null, 1))
  expect(report.animatedIdle).toBe(0)
  // Only s5 (the one whose status really changed) may change class.
  expect(report.events.filter((e: any[]) => e[1] !== 'Chat 5')).toEqual([])
  expect(report.remounted).toEqual([])
})
