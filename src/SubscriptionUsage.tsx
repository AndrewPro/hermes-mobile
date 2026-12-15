import { useEffect, useRef, useState } from 'preact/hooks'
import { authLost, connState, gateway, profile } from './gateway'

type Window = { label: string; used_percent: number; resets_at?: string; limited?: boolean; saved_at?: number }
type Account = { windows?: Window[] }
type Limit = { scope?: string; resets_at?: string }
type Provider = { slug: string; authenticated?: boolean; is_user_defined?: boolean; limit?: Limit; usage?: Account & { accounts?: Account[]; unavailable?: boolean; on_demand?: boolean } }
const providers = [{ slug: 'openai-codex', name: 'Codex' }, { slug: 'anthropic', name: 'Claude' }]
const list = <T,>(v: T[] | undefined): T[] => Array.isArray(v) ? v : []
const relevant = (rows: Provider[] | undefined) => list(rows).filter(p => providers.some(x => x.slug === p?.slug) && p.authenticated !== false && !p.is_user_defined)
const windows = (account: Account | undefined, now: number) => list(account?.windows).filter(w => w && typeof w.label === 'string' && Number.isFinite(w.used_percent) && w.used_percent >= 0 && w.used_percent <= 100 && !(Date.parse(w.resets_at ?? '') <= now))
const fmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })
const label = (s: string) => s === 'Session' || s === 'Current session' ? '5-hour window' : s === 'Weekly' || s === 'Current week' ? 'Weekly window' : s
const pct = (n: number) => Number(n.toFixed(1))
const FIVE_HOURS = 5 * 3600_000

/** While a provider's credential pool is cooling down after a 429, Hermes refuses to fetch usage
 *  (windows come back empty) but the row carries `limit: {scope:'account', resets_at}`
 *  (hermes_cli/inventory.py::_apply_limits). Show that as an exhausted window instead of "unavailable":
 *  a reset within 5 h is the 5-hour window, otherwise the weekly one. */
export function withLimit(p: Provider, now: number): Provider {
  const reset = Date.parse(p.limit?.resets_at ?? '')
  if (p.limit?.scope !== 'account' || !Number.isFinite(reset) || reset <= now || list(p.usage?.accounts).length) return p
  const which = reset - now <= FIVE_HOURS + 60_000 ? '5-hour window' : 'Weekly window'
  const kept = list(p.usage?.windows).filter(w => label(w.label) !== which)
  const hit: Window = { label: which === '5-hour window' ? 'Session' : 'Weekly', used_percent: 100, resets_at: p.limit.resets_at, limited: true }
  return { ...p, usage: { ...(p.usage ?? {}), unavailable: false, windows: [hit, ...kept] } }
}

/** Last live 5h/weekly windows per provider, kept in localStorage per profile. While a provider is
 *  locked out (a synthesized `limited` window), Hermes returns no numbers for its other window, so the
 *  last real reading is shown (marked `saved_at`) until it resets or live data comes back. */
const SAVE_KEY = (prof: string | null | undefined) => `hm.usage.saved.v1:${prof || 'default'}`
type Saved = Record<string, Record<string, { window: Window; at: number }>>
function readSaved(prof: string | null | undefined): Saved {
  try { const v = JSON.parse(localStorage.getItem(SAVE_KEY(prof)) || '{}'); return v && typeof v === 'object' ? v : {} } catch { return {} }
}
export function withSaved(rows: Provider[], prof: string | null | undefined, now: number): Provider[] {
  const saved = readSaved(prof)
  let dirty = false
  const out = rows.map(p => {
    if (list(p.usage?.accounts).length) return p
    const ws = windows(p.usage, now).filter(w => ['5-hour window', 'Weekly window'].includes(label(w.label)))
    const locked = ws.some(w => w.limited)
    if (!locked) {
      for (const w of ws) { (saved[p.slug] ??= {})[label(w.label)] = { window: { ...w, saved_at: undefined }, at: now }; dirty = true }
      return p
    }
    const have = new Set(ws.map(w => label(w.label)))
    const fill = Object.entries(saved[p.slug] ?? {})
      .filter(([k, v]) => !have.has(k) && Date.parse(v.window.resets_at ?? '') > now)
      .map(([, v]) => ({ ...v.window, saved_at: v.at }))
    return fill.length ? { ...p, usage: { ...(p.usage ?? {}), windows: [...list(p.usage?.windows), ...fill] } } : p
  })
  if (dirty) try { localStorage.setItem(SAVE_KEY(prof), JSON.stringify(saved)) } catch { /* private mode: no persistence */ }
  return out
}
const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })

function countdown(reset: number, now: number) {
  const m = Math.floor((reset - now) / 60_000)
  if (m < 1) return '<1m remaining'
  const h = Math.floor(m / 60)
  return h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h remaining` : h ? `${h}h ${m % 60}m remaining` : `${m}m remaining`
}
// Remaining-quota tone: green >= 50% left, orange 20-49.9% left, red < 20% left (same as the Webapp strip).
export const tone = (remaining: number) => remaining < 20 ? 'red' : remaining < 50 ? 'orange' : 'green'
// Compact countdown: 45m · 2h14m · 3d4h.
export function shortCountdown(reset: number, now: number) {
  if (!Number.isFinite(reset)) return null
  const m = Math.floor((reset - now) / 60_000)
  if (m < 1) return '<1m'
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  return h < 24 ? `${h}h${m % 60}m` : `${Math.floor(h / 24)}d${h % 24}h`
}

function RingSvg({ mark, used, size = 20 }: { mark?: string; used: number | null; size?: number }) {
  const t = used === null ? 'unknown' : tone(100 - used)
  const color = used === null ? 'currentColor' : `var(--quota-${t})`
  return <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden="true" data-quota-ring={mark ?? 'all'} data-quota-tone={t}>
    <circle cx="10" cy="10" r="8" pathLength="100" fill="none" stroke={color} stroke-width={mark ? 1.8 : 2.2} opacity={used === null ? .48 : .3} stroke-dasharray={used === null ? '7 5.5' : undefined} />
    {used !== null && used > 0 && <circle cx="10" cy="10" r="8" pathLength="100" fill="none" stroke={color} stroke-width={mark ? 1.8 : 2.2} stroke-linecap={mark ? undefined : 'round'} stroke-dasharray={`${used} ${pct(100 - used)}`} transform="rotate(-90 10 10)" data-quota-used={used} />}
    {mark && <text x="10" y="10" dy=".34em" text-anchor="middle" font-size="10" font-weight="650" fill={color}>{mark}</text>}
  </svg>
}
function Ring({ mark, window, now }: { mark: string; window?: Window; now: number }) {
  const resetIn = window ? shortCountdown(Date.parse(window.resets_at ?? ''), now) : null
  return <span class="quota-ring">
    <RingSvg mark={mark} used={window ? pct(window.used_percent) : null} />
    {resetIn && <span class="quota-reset" data-quota-reset={mark}>{resetIn}</span>}
  </span>
}

/** Two half-rings: left = Claude 5h, right = Codex 5h. Each fills from the top down by % used,
 *  colored by % left; a dashed half means unknown. */
const HALF = { right: 'M12.205 2.31 A8 8 0 0 1 12.205 17.69', left: 'M7.795 2.31 A8 8 0 0 0 7.795 17.69' }
function SplitRing({ left, right }: { left?: Window; right?: Window }) {
  const half = (side: 'left' | 'right', w: Window | undefined, who: string) => {
    const used = w ? pct(w.used_percent) : null
    const t = used === null ? 'unknown' : tone(100 - used)
    const color = used === null ? 'currentColor' : `var(--quota-${t})`
    return <g data-quota-half={who} data-quota-tone={t}>
      <path d={HALF[side]} pathLength="100" fill="none" stroke={color} stroke-width="2.4" stroke-linecap="round" opacity={used === null ? .45 : .28} stroke-dasharray={used === null ? '9 9' : undefined} />
      {used !== null && used > 0 && <path d={HALF[side]} pathLength="100" fill="none" stroke={color} stroke-width="2.4" stroke-linecap="round" stroke-dasharray={`${used} 200`} data-quota-used={used} />}
    </g>
  }
  return <svg width="26" height="26" viewBox="0 0 20 20" aria-hidden="true" data-quota-ring="split">
    {half('left', left, 'anthropic')}
    {half('right', right, 'openai-codex')}
  </svg>
}

/** Top-bar usage button: split ring (left half Claude 5h, right half Codex 5h), each half colored
 *  green/orange/red by % left. Tap opens a bottom sheet with every ring, % left and reset time. */
export function UsageButton() {
  const activeProfile = profile.value
  const connected = connState.value === 'open' && !authLost.value
  const [visible, setVisible] = useState(!document.hidden)
  const [revision, refresh] = useState(0)
  const [now, setNow] = useState(Date.now)
  const [open, setOpen] = useState(false)
  const [state, setState] = useState<{ profile: typeof activeProfile; rows: Provider[]; pending: boolean; error?: boolean }>()
  const dialog = useRef<HTMLDialogElement>(null)
  const current = connected && state?.profile === activeProfile ? state : undefined
  useEffect(() => {
    const sync = () => setVisible(!document.hidden)
    document.addEventListener('visibilitychange', sync)
    return () => document.removeEventListener('visibilitychange', sync)
  }, [])
  useEffect(() => {
    if (!connected || !visible) { setState(undefined); return }
    let live = true
    let next: ReturnType<typeof setTimeout>
    let retry: ReturnType<typeof setTimeout>
    let wake: (() => void) | undefined
    async function load() {
      setState(s => ({ profile: activeProfile, rows: s?.profile === activeProfile ? s.rows : [], pending: true }))
      const params = { explicit_only: true, ...(activeProfile ? { profile: activeProfile } : {}) }
      try {
        let rows: Provider[] = []
        for (const delay of [0, 900, 1800, 3000]) {
          if (delay) await new Promise<void>(resolve => { wake = resolve; retry = setTimeout(resolve, delay) })
          if (!live) return
          rows = relevant((await gateway.rpc('model.options', params))?.providers)
          if (rows.some(p => p.usage?.on_demand)) {
            const extra = await gateway.rpc('model.options', { ...params, picker_usage: true }).catch(() => null)
            const details = relevant(extra?.providers)
            rows = rows.map(p => p.usage?.on_demand ? { ...p, usage: details.find(d => d.slug === p.slug)?.usage } : p)
          }
          rows = withSaved(rows.map(p => withLimit(p, Date.now())), activeProfile, Date.now())
          if (!live) return
          if (rows.length === providers.length && rows.every(p => p.usage?.windows?.length || p.usage?.accounts?.length)) break
        }
        setNow(Date.now())
        setState({ profile: activeProfile, rows, pending: false })
      } catch {
        if (live) setState({ profile: activeProfile, rows: [], pending: false, error: true })
      } finally {
        if (live) next = setTimeout(load, 5 * 60_000)
      }
    }
    void load()
    return () => { live = false; clearTimeout(next); clearTimeout(retry); wake?.() }
  }, [activeProfile, connected, visible, revision])
  useEffect(() => {
    if (!visible) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), open ? 15_000 : 30_000)
    return () => clearInterval(id)
  }, [open, visible])
  // Re-read ~10 s after the earliest window resets so the ring refills without waiting for the 5-min poll.
  const resets = (current?.rows ?? []).flatMap(r => [...list(r.usage?.windows), ...list(r.usage?.accounts).flatMap(a => list(a.windows))])
    .map(w => Date.parse(w.resets_at ?? '')).filter(t => Number.isFinite(t) && t > Date.now())
  const upcoming = resets.length ? Math.min(...resets) : 0
  useEffect(() => {
    if (!upcoming || !visible) return
    const delay = upcoming - Date.now() + 10_000
    if (delay > 5 * 60_000) return
    const id = setTimeout(() => refresh(n => n + 1), Math.max(delay, 1_000))
    return () => clearTimeout(id)
  }, [upcoming, visible])
  const groups = providers.map(p => {
    const u = current?.rows.find(r => r.slug === p.slug)?.usage
    const pool = list(u?.accounts)
    const accounts = u && !u.unavailable ? (pool.length ? pool : [u]) : []
    return { ...p, accounts }
  })
  // Top-bar ring: left half = Claude 5-hour, right half = Codex 5-hour.
  const fiveHour = (slug: string) => {
    const g = groups.find(x => x.slug === slug)!
    return g.accounts.length === 1 ? windows(g.accounts[0], now).find(w => label(w.label) === '5-hour window') : undefined
  }
  const claude5 = fiveHour('anthropic'), codex5 = fiveHour('openai-codex')
  const say = (name: string, w?: Window) => `${name} 5-hour ${!w ? 'unknown' : w.limited ? 'limit reached' : `${pct(100 - w.used_percent)}% left`}`
  const aria = `Subscription usage: ${say('Claude', claude5)}, ${say('Codex', codex5)}`
  const show = () => { setNow(Date.now()); dialog.current?.showModal(); setOpen(true) }
  return <>
    <button class="icon-btn quota-btn" aria-label={aria} aria-haspopup="dialog" aria-expanded={open} data-subscription-usage="" onClick={show}>
      <SplitRing left={claude5} right={codex5} />
    </button>
    <dialog ref={dialog} class="quota-dialog" aria-labelledby="quota-title" onClose={() => setOpen(false)} onClick={e => { if (e.target === e.currentTarget) dialog.current?.close() }}>
      <div class="quota-panel">
        <header><h2 id="quota-title">Subscription usage</h2><button aria-label="Close" class="quota-close" onClick={() => dialog.current?.close()}>×</button></header>
        <div class="quota-actions"><span role="status">{!connected ? 'Gateway not connected' : current?.error ? 'Could not read usage' : !current || current.pending ? 'Checking usage…' : <span class="quota-legend"><i style={{ background: 'var(--quota-green)' }} />≥50% <i style={{ background: 'var(--quota-orange)' }} />20–49% <i style={{ background: 'var(--quota-red)' }} />&lt;20% left</span>}</span>
          <button disabled={!connected || !current || current.pending} onClick={() => refresh(n => n + 1)}>Refresh</button></div>
        {groups.map(({ slug, name, accounts }) => {
          const single = accounts.length === 1 ? windows(accounts[0], now) : []
          return <section key={slug} class="quota-provider" data-quota-provider={slug}>
            <div class="quota-head"><h3>{name}</h3>
              {accounts.length <= 1 && <span class="quota-rings">
                <Ring mark="5" now={now} window={single.find(w => label(w.label) === '5-hour window')} />
                <Ring mark="7" now={now} window={single.find(w => label(w.label) === 'Weekly window')} />
              </span>}
            </div>
            {(accounts.length ? accounts : [undefined]).map((a, i) => {
              const ww = windows(a, now)
              return <div key={i}>{accounts.length > 1 && <small>Account {i + 1}</small>}
                {ww.length ? ww.map((w, j) => {
                  const reset = Date.parse(w.resets_at ?? '')
                  const left = pct(100 - w.used_percent)
                  return <div class="quota-window" key={j}><div><span>{label(w.label)}</span><strong class={w.limited ? 'quota-hit' : undefined}>{w.limited ? 'Limit reached' : `${left}% left`}</strong></div>
                    <i class="quota-bar" aria-hidden="true"><b data-quota-bar={tone(left)} style={{ width: `${left}%`, background: `var(--quota-${tone(left)})` }} /></i>
                    <small>{Number.isFinite(reset) ? `Resets ${fmt.format(reset)} (${countdown(reset, now)})` : 'Reset time unavailable'}</small>
                    {w.saved_at && <small class="quota-saved" data-quota-saved="">Last reading {clock.format(w.saved_at)} · live numbers return when the limit resets</small>}</div>
                }) : <div class="quota-unavailable">Usage unavailable</div>}
              </div>
            })}
          </section>
        })}
      </div>
    </dialog>
  </>
}
