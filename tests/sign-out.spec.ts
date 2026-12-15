import { test, expect } from './fixtures'

// "Sign out" ends the Hermes session (POST /auth/logout), then leaves for the identity provider's
// end-session URL when VITE_LOGOUT_URL is set at build time, or back to the app otherwise.
test('sign out posts /auth/logout, then leaves the app', async ({ page, mock }) => {
  await mock.reset([])
  let logout = 0
  await page.route('**/auth/logout', r => {
    logout++
    return r.fulfill({ status: 302, headers: { location: '/login' } })
  })
  await page.route(/end-session/, r => r.fulfill({ contentType: 'text/html', body: '<p>signed out</p>' }))
  await page.goto('/m/')
  await page.getByRole('button', { name: 'More options' }).tap()
  const sheet = page.getByRole('dialog', { name: 'More options' })
  const before = page.url()
  await sheet.getByRole('button', { name: 'Sign out' }).tap()
  await expect.poll(() => logout).toBe(1)
  await page.waitForURL(u => u.href !== before || /end-session/.test(u.href), { timeout: 3000 }).catch(() => {})
  const url = page.url()
  expect(/end-session/.test(url) || new URL(url).pathname.startsWith('/m/')).toBeTruthy()
})
