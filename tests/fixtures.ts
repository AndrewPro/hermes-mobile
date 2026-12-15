// Shared helpers: drive the mock gateway's control endpoints and read the drawer the way a user sees it.
import { test as base, expect, type Page, type APIRequestContext } from '@playwright/test'

export interface MockSession {
  id: string
  title: string
  pinned?: boolean
  unread?: boolean
  messages?: Array<{ role: 'user' | 'assistant'; text: string; row_id: number }>
}

export class Mock {
  constructor(private api: APIRequestContext) {}
  private async post(what: string, body: object = {}) {
    const r = await this.api.post(`/__mock/${what}`, { data: body })
    expect(r.ok(), `mock ${what}`).toBeTruthy()
  }
  reset(sessions: MockSession[], live: Record<string, string> = {}) {
    return this.post('reset', { sessions, live })
  }
  live(id: string, status: 'working' | 'waiting' | 'starting' | 'idle') {
    return this.post('live', { id, status })
  }
  unread(id: string, unread: boolean) {
    return this.post('unread', { id, unread })
  }
  ask(session_id: string, method = 'clarify', questions?: object[]) {
    return this.post('ask', { session_id, method, ...(questions ? { questions } : {}) })
  }
  /** Response frames the app sent to our server requests. */
  async answers(): Promise<Array<{ reply_to: string; result: any; session_id: string }>> {
    return (await this.api.get('/__mock/answers')).json()
  }
  messages(id: string, messages: object[]) {
    return this.post('messages', { id, messages })
  }
  reply(opts: { delay_ms?: number; text?: string; hold?: boolean; pre?: string }) {
    return this.post('reply', opts)
  }
  speak(mode: 'stream' | 'fallback' | 'slow') {
    return this.post('speak', { mode })
  }
  /** model.options usage: normal, or Codex in a 429 pool cooldown (no windows + row.limit). Set AFTER reset. */
  usage(mode: 'normal' | 'limited') {
    return this.post('usage', { mode })
  }
  /** Serve the app shell with this Content-Security-Policy (cleared by reset). */
  csp(policy: string) {
    return this.post('csp', { policy })
  }
  async calls(): Promise<Array<{ method?: string; params?: any; [k: string]: any }>> {
    return (await this.api.get('/__mock/calls')).json()
  }
  /** session.mutate calls carrying an `unread` flag, as [session_id, unread] pairs. */
  async unreadWrites(): Promise<Array<[string, boolean]>> {
    return (await this.calls())
      .filter(c => c.method === 'session.mutate' && c.params?.operation === 'sidebar' && 'unread' in (c.params.payload || {}))
      .map(c => [c.params.session_id, c.params.payload.unread])
  }
}

/** The model picker list every test sees, whatever public/models.json a local build ships. */
export const TEST_MODELS = [
  { id: 'opus', label: 'Opus 5.5', desc: 'Anthropic', model: 'claude-opus-5-5', provider: 'anthropic' },
  { id: 'sonnet', label: 'Sonnet 5', desc: 'Anthropic', model: 'claude-sonnet-5', provider: 'anthropic' },
  { id: 'local', label: 'Local model', desc: 'Self-hosted', model: 'test-local-model', provider: 'custom' },
  { id: 'gpt', label: 'GPT 6.3 Astra', desc: 'OpenAI Codex', model: 'gpt-6.3-astra', provider: 'openai-codex' }
]

export const test = base.extend<{ mock: Mock }>({
  context: async ({ context }, use) => {
    await context.route('**/m/models.json', r => r.fulfill({ contentType: 'application/json', body: JSON.stringify(TEST_MODELS) }))
    await use(context)
  },
  mock: async ({ request }, use) => {
    await use(new Mock(request))
  }
})
export { expect }

/** Load the app and wait until the session list has rendered from the gateway. */
export async function boot(page: Page, hash = '') {
  await page.goto('/m/' + (hash ? '#' + hash : ''))
  await expect(page.locator('.top')).toBeVisible()
}

export const row = (page: Page, title: string) => page.locator('.s-item', { has: page.locator('.s-title', { hasText: title }) })

export async function openDrawer(page: Page) {
  await page.locator('.menu-btn').tap()
  await expect(page.locator('.shell.drawer-open')).toBeVisible()
  // Wait out the slide-in so taps and screenshots land on the settled layout.
  await expect.poll(() => page.locator('.drawer').evaluate(el => Math.round(el.getBoundingClientRect().left))).toBe(0)
}

export async function closeDrawer(page: Page) {
  await page.locator('.scrim').click({ position: { x: 370, y: 400 }, force: true })
  await expect(page.locator('.shell.drawer-open')).toHaveCount(0)
}

/** The dot state a row paints: needs-input | working | unread | idle. */
export async function dotOf(page: Page, title: string): Promise<string> {
  const cls = (await row(page, title).locator('.sdot').getAttribute('class')) || ''
  return cls.replace('sdot', '').trim()
}

export async function send(page: Page, text: string) {
  await page.locator('textarea').fill(text)
  await page.locator('.send[aria-label="Send"]').tap()
}
