// Gateway WebSocket client: /api/ws, protocol hermes-gateway-v1, one single-use ticket per dial.
import { signal } from '@preact/signals'

export interface GwEvent {
  type: string
  session_id?: string
  payload?: any
}

export interface ServerRequest {
  id: string | number
  method: string
  session_id?: string
  params: any
}

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void; timer: number }

const TOKEN_PREFIX = 'hermes.webapp.session.v1:'
// Keep human requests open for a capable viewer. Never collect credentials in chat.
export const handoffs: Record<string, string> = {
  sudo: 'Administrator authentication', secret: 'Secure input', 'display.install.sudo': 'Display installation',
  'vault.code': 'Verification code', 'vault.save_login': 'Save login', 'vault.unlock_prompt': 'Unlock vault',
  'device.authorize': 'Device authorization', setup_beat: 'Setup', 'theme.pick': 'Theme selection',
  tour: 'Guided tour', 'plugin.request': 'Desktop plugin', connection: 'Account connection'
}
const DEFERRED_REQUESTS = new Set(['approval', 'clarify', ...Object.keys(handoffs)])

export class RpcError extends Error {
  constructor(message: string, readonly code?: number, readonly data?: unknown) {
    super(message)
  }
}

/** Sandbox/launch-link sessions carry a token in sessionStorage; production uses the sign-in cookie. */
export function authHeaders(): Record<string, string> {
  try {
    const key = Object.keys(sessionStorage).find(k => k.startsWith(TOKEN_PREFIX))
    const token = key ? sessionStorage.getItem(key) : null
    if (token) return { 'X-Hermes-Session-Token': token }
  } catch {
    /* storage blocked */
  }
  return {}
}

/** Sign out of Hermes, then (when configured) of the identity provider too, so "Sign out" doesn't bounce
 * straight back in while the provider's own session is alive. VITE_LOGOUT_URL is the provider's
 * end-session URL, e.g. https://auth.example.com/application/o/hermes/end-session/ for Authentik.
 * No post_logout_redirect_uri: providers require an id_token_hint for that, and the gateway keeps the
 * ID token server-side, so the provider shows its own "signed out" / sign-in page instead. */
export async function signOut(): Promise<void> {
  try {
    await fetch('/auth/logout', { method: 'POST', credentials: 'same-origin', redirect: 'manual' })
  } catch {
    /* offline: the provider logout below still ends the sign-in */
  }
  try {
    sessionStorage.removeItem('hm.autologin')
  } catch {
    /* storage blocked */
  }
  location.href = import.meta.env.VITE_LOGOUT_URL || import.meta.env.BASE_URL
}

export function goToLogin(): void {
  const next = location.pathname + location.search + location.hash
  location.href = '/login?next=' + encodeURIComponent(next)
}

/** First 401 bounces straight to sign-in (like the official Webapp); a repeat within 30s shows the banner instead of looping. */
function autoLogin() {
  try {
    const last = Number(sessionStorage.getItem('hm.autologin') || 0)
    if (Date.now() - last < 30000) return
    sessionStorage.setItem('hm.autologin', String(Date.now()))
  } catch {
    return
  }
  goToLogin()
}

/** fetch() against the gateway with auth; bounces to sign-in when the session is gone.
 *
 * Only definitive signals count as "signed out": a gateway 401, or a redirect (the Authentik
 * forward-auth outpost 302s an expired perimeter session; `redirect: 'manual'` turns that into an
 * `opaqueredirect` instead of an ambiguous CORS failure). A plain network error — the phone waking
 * from background before its radio is up, a Wi-Fi/cell handoff — is NOT an auth loss: the caller
 * retries, and any later successful response clears a stale banner. */
export async function gwFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(path, {
    credentials: 'same-origin',
    redirect: 'manual',
    ...init,
    headers: { ...authHeaders(), ...(init.headers as Record<string, string> | undefined) }
  })
  if (res.status === 401 || res.type === 'opaqueredirect') {
    authLost.value = true
    autoLogin()
    throw new RpcError('Signed out', 401)
  }
  const type = res.headers.get('content-type') || ''
  if (res.ok && !type.includes('json') && path.startsWith('/api/')) {
    authLost.value = true
    autoLogin()
    throw new RpcError('Unexpected response (signed out?)', res.status)
  }
  if (res.ok) authLost.value = false
  return res
}

export const authLost = signal(false)

/** Active Hermes profile (null = the gateway's default). Persisted per device. */
export const profile = signal<string | null>((() => {
  try {
    return localStorage.getItem('hm.profile') || null
  } catch {
    return null
  }
})())

/** Append ?profile= / &profile= for REST calls scoped to the active profile. */
export function withProfile(path: string, name: string | null = profile.value): string {
  if (!name) return path
  return path + (path.includes('?') ? '&' : '?') + 'profile=' + encodeURIComponent(name)
}
export const connState = signal<'connecting' | 'open' | 'offline'>('connecting')

export class Gateway {
  private batchQuestions = false
  private ws: WebSocket | null = null
  private nextId = 1
  private pending = new Map<number, Pending>()
  private retry = 0
  private retryTimer = 0
  private eventListeners = new Set<(e: GwEvent) => void>()
  private requestListeners = new Set<(r: ServerRequest) => void>()
  private readyListeners = new Set<(reconnect: boolean) => void>()
  private everOpened = false
  private openWaiters: Array<() => void> = []

  onEvent(fn: (e: GwEvent) => void) {
    this.eventListeners.add(fn)
  }
  onRequest(fn: (r: ServerRequest) => void) {
    this.requestListeners.add(fn)
  }
  onReady(fn: (reconnect: boolean) => void) {
    this.readyListeners.add(fn)
  }

  start() {
    void this.dial()
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') this.kick()
    })
    window.addEventListener('online', () => this.kick())
    window.addEventListener('pageshow', () => this.kick())
  }

  /** Reconnect right away if the phone killed the socket while backgrounded. */
  kick() {
    // A dial still minting its ticket has no socket yet: don't start a second one (pageshow fires
    // during cold start, and two sockets meant calls released onto the one that wasn't open).
    if (this.dialing) return
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return
    clearTimeout(this.retryTimer)
    this.retry = 0
    void this.dial()
  }

  /** Drop the socket and dial again (e.g. after a profile switch: tickets are minted per profile). */
  redial() {
    const old = this.ws
    this.ws = null
    if (old) {
      old.onclose = null
      old.close()
    }
    for (const [, p] of this.pending) {
      clearTimeout(p.timer)
      p.reject(new RpcError('Switching profile'))
    }
    this.pending.clear()
    clearTimeout(this.retryTimer)
    this.retry = 0
    this.everOpened = false
    void this.dial()
  }

  private dialing = false
  private dialSeq = 0

  private async dial() {
    connState.value = 'connecting'
    const mine = ++this.dialSeq
    this.dialing = true
    let ticket: string
    try {
      const res = await gwFetch(withProfile('/api/webapp/socket-ticket?socket=gateway'), { method: 'POST' })
      if (!res.ok) throw new RpcError(`ticket ${res.status}`, res.status)
      ticket = (await res.json()).ticket
    } catch {
      if (mine !== this.dialSeq) return
      this.dialing = false
      // Keep retrying even while the banner shows: a transient failure heals itself, and a real
      // sign-out clears as soon as the cookie is back (e.g. signed in from another tab).
      this.scheduleRetry()
      return
    } finally {
      if (mine === this.dialSeq) this.dialing = false
    }
    // A redial (profile switch) started while this ticket was in flight: it owns the connection now.
    if (mine !== this.dialSeq) return
    const proto = location.protocol === 'https:' ? 'wss' : 'ws'
    const ws = new WebSocket(`${proto}://${location.host}/api/ws?native_dial=browser`, [
      'hermes-gateway-v1',
      'hermes-gateway-ticket.' + ticket
    ])
    this.ws = ws
    ws.onopen = async () => {
      if (this.ws !== ws) {
        ws.onclose = null
        ws.close() // superseded while connecting
        return
      }
      this.retry = 0
      connState.value = 'open'
      try {
        this.batchQuestions = false
        const caps = await this.call('client.capabilities', { server_requests: true })
        this.batchQuestions = caps?.canonical_clarify_batch === true
      } catch {
        /* older gateway: approvals simply won't route here */
      }
      const reconnect = this.everOpened
      this.everOpened = true
      this.openWaiters.splice(0).forEach(fn => fn())
      this.readyListeners.forEach(fn => fn(reconnect))
    }
    ws.onmessage = e => this.handle(e.data)
    ws.onclose = () => {
      if (this.ws !== ws) return
      this.ws = null
      connState.value = 'offline'
      for (const [, p] of this.pending) {
        clearTimeout(p.timer)
        p.reject(new RpcError('Connection lost'))
      }
      this.pending.clear()
      this.scheduleRetry()
    }
  }

  private scheduleRetry() {
    connState.value = 'offline'
    const delay = Math.min(15000, 500 * 2 ** this.retry++)
    clearTimeout(this.retryTimer)
    this.retryTimer = window.setTimeout(() => void this.dial(), delay)
  }

  private handle(raw: string) {
    let msg: any
    try {
      msg = JSON.parse(raw)
    } catch {
      return
    }
    if (msg.id != null && (('result' in msg) || ('error' in msg)) && !msg.method) {
      const p = this.pending.get(msg.id)
      if (!p) return
      this.pending.delete(msg.id)
      clearTimeout(p.timer)
      if (msg.error) p.reject(new RpcError(msg.error.message || 'Request failed', msg.error.code, msg.error.data))
      else p.resolve(msg.result)
      return
    }
    if (msg.method === 'event') {
      const params = msg.params || {}
      this.eventListeners.forEach(fn => fn(params))
      return
    }
    if (msg.method && msg.id != null) {
      const req: ServerRequest = { id: msg.id, method: msg.method, session_id: msg.params?.session_id, params: msg.params }
      if (DEFERRED_REQUESTS.has(msg.method)) {
        this.requestListeners.forEach(fn => fn(req))
      } else {
        this.send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Not supported by Hermes Mobile' } })
      }
    }
  }

  /** Answer a server→client request (JSON-RPC response frame: same id, no method). */
  respond(id: string | number, result: unknown): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false
    this.send({ jsonrpc: '2.0', id, result })
    return true
  }

  private send(obj: unknown) {
    this.ws?.send(JSON.stringify(obj))
  }

  private whenOpen(): Promise<void> {
    if (this.ws?.readyState === WebSocket.OPEN && connState.value === 'open') return Promise.resolve()
    return new Promise(res => this.openWaiters.push(res))
  }

  /** Raw call; assumes the socket is open. */
  private call<T = any>(method: string, params: object = {}, timeoutMs = 30000): Promise<T> {
    const ws = this.ws
    if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.reject(new RpcError('Not connected'))
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pending.delete(id)
        reject(new RpcError(`${method} timed out`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      this.send({ jsonrpc: '2.0', id, method, params })
    })
  }

  /** Call once connected (waits through a reconnect). */
  async rpc<T = any>(method: string, params: object = {}, timeoutMs = 30000): Promise<T> {
    await this.whenOpen()
    if (method === 'prompt.submit' && this.batchQuestions) params = { ...params, clarify_batch: true }
    return this.call<T>(method, params, timeoutMs)
  }
}

export const gateway = new Gateway()
