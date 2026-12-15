// The Content-Security-Policy from deploy/nginx.conf must let the app reach its own gateway:
// connect-src 'self' has to cover the same-origin WebSocket (CSP Level 3) with no hostname in it.
import { readFileSync } from 'node:fs'
import { test, expect, boot } from './fixtures'

const conf = readFileSync(new URL('../deploy/nginx.conf', import.meta.url), 'utf8')
const policies = [...conf.matchAll(/add_header Content-Security-Policy "([^"]+)"/g)].map(m => m[1])

test('nginx CSP is host-agnostic and allows the same-origin socket', async ({ page, mock }) => {
  expect(policies.length).toBeGreaterThan(0)
  for (const p of policies) expect(p).toMatch(/connect-src 'self';/)
  const csp = policies[policies.length - 1]
  await mock.reset([{ id: 's1', title: 'First chat' }])
  const violations: string[] = []
  page.on('console', m => { if (/Content Security Policy/i.test(m.text())) violations.push(m.text()) })
  await mock.csp(csp)
  await boot(page)
  await expect(page.locator('.s-title', { hasText: 'First chat' })).toHaveCount(1)
  await expect.poll(async () => (await mock.calls()).some(c => c.method === 'client.capabilities')).toBeTruthy()
  expect(violations).toEqual([])
})

test('control: the mock really enforces the policy (connect-src none blocks the socket)', async ({ page, mock }) => {
  await mock.reset([{ id: 's1', title: 'First chat' }])
  await mock.csp(policies[0].replace("connect-src 'self';", "connect-src 'none';"))
  const violations: string[] = []
  page.on('console', m => { if (/Content Security Policy/i.test(m.text())) violations.push(m.text()) })
  await boot(page)
  await expect.poll(() => violations.length).toBeGreaterThan(0)
})
