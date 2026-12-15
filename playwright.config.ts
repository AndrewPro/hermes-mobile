// Tier-1 UI tests: Hermes Mobile against dev/mockgw.py (no real gateway, no models, no credentials).
// `npm test` builds nothing: run `npm run build` first (or `npm run check`, which does both).
// Playwright owns the mock server's process: it is started per run on a free port and killed when
// the run ends, even on failure or Ctrl-C, so nothing is left behind.
import { defineConfig, devices } from '@playwright/test'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir } from 'node:os'

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as { port: number }
      srv.close(() => resolve(port))
    })
  })
}

// Workers re-load this config; the env var pins every one of them to the runner's port.
process.env.MOCKGW_PORT ||= String(await freePort())
const port = Number(process.env.MOCKGW_PORT)
// Any Python 3 with aiohttp runs the mock. Default: the Hermes Agent venv when installed, else python3.
const hermesVenv = `${homedir()}/.hermes/hermes-agent/venv/bin/python`
const python = process.env.HERMES_PY || (existsSync(hermesVenv) ? hermesVenv : 'python3')

export default defineConfig({
  testDir: 'tests',
  // One mock = one shared state; tests reset it, so run them one at a time (the whole suite is seconds).
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 20_000,
  expect: { timeout: 5_000 },
  reporter: [['list']],
  outputDir: 'test-results',
  use: {
    ...devices['Pixel 7'],
    viewport: { width: 390, height: 844 },
    colorScheme: 'dark',
    baseURL: `http://127.0.0.1:${port}`,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure'
  },
  // System Google Chrome by default (no per-version browser download). Set PW_CHANNEL=chromium to use
  // Playwright's bundled Chromium instead (`npx playwright install chromium`).
  projects: [{ name: 'phone', use: { browserName: 'chromium', channel: process.env.PW_CHANNEL || 'chrome' } }],
  webServer: {
    command: `${python} dev/mockgw.py --port ${port}`,
    url: `http://127.0.0.1:${port}/m/`,
    reuseExistingServer: false,
    timeout: 15_000,
    stdout: 'ignore',
    stderr: 'pipe'
  }
})
