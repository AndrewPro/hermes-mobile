// App state + session/turn logic. UI components only read signals and call the actions below.
import { batch, computed, signal } from '@preact/signals'
import { sanitizeTextForSpeech } from '@hermes/speech-text'
import { gateway, gwFetch, handoffs, profile, RpcError, withProfile, type GwEvent, type ServerRequest } from './gateway'
import { EXCLUDED_SOURCES } from './generated/excluded-sources'

const EXCLUDE_PARAM = encodeURIComponent(EXCLUDED_SOURCES.join(','))

export const APP_VERSION = '0.6.1'

export interface SessionRow {
  id: string
  title: string
  pinned: boolean
  lastActive: number
  source: string
  snippet?: string
  unread: boolean
}

export interface ToolItem {
  name: string
  context?: string
  done: boolean
  error?: boolean
}

export type Row =
  | { kind: 'user'; key: string; text: string; files?: string[]; images?: string[] }
  | { kind: 'assistant'; key: string; text: string; error?: boolean }
  | { kind: 'tools'; key: string; items: ToolItem[] }
  /** Machinery the gateway injected (background job finished, cron delivery…): a muted one-liner, not a bubble. */
  | { kind: 'notice'; key: string; text: string }

interface LiveTool extends ToolItem {
  pos: number
}

export interface LiveTurn {
  buf: string
  tools: LiveTool[]
  thinking: boolean
  /** Gateway offset where `buf` starts: a steer seals the text before it into finished rows. */
  base?: number
}

export interface Attachment {
  key: string
  name: string
  kind: 'image' | 'file'
  status: 'uploading' | 'ready' | 'error'
  preview?: string
  path?: string
  mime?: string
  ref?: string
}

// ---- signals ---------------------------------------------------------------------------------
export const sessions = signal<SessionRow[]>([])
export const sessionsLoaded = signal(false)
export const searchQuery = signal('')
export const searchResults = signal<SessionRow[] | null>(null)

export const currentId = signal<string | null>(null) // stored id (list/URL identity)
export const liveId = signal<string | null>(null) // gateway session id for this attachment
export const rows = signal<Row[]>([])
export const live = signal<LiveTurn | null>(null)
export const running = signal(false)
export const loadingThread = signal(false)
interface Ask { kind: string; id: string | number; params: any; canonical?: boolean }
const questions = signal<Ask[]>([])
export const pendingAsk = computed(() => questions.value[0] ?? null)
export const answering = signal(false)

function offer(ask: Ask) {
  if (ask.id == null || !['clarify', 'approval'].includes(ask.kind) && !Object.hasOwn(handoffs, ask.kind)) return
  if (questions.value.some(q => q.id === ask.id)) return
  ++syncSeq
  questions.value = [...questions.value, ask]
}
function settle(id: unknown) {
  ++syncSeq
  questions.value = questions.value.filter(q => q.id !== id)
}
function offerPrompt(p: any, kind = p.kind) {
  if (typeof p.prompt_id !== 'string') return
  const params = kind === 'clarify' && !Array.isArray(p.questions)
    ? { ...p, questions: [{ ...p, qid: p.prompt_id }] } : p
  offer({ kind, id: p.prompt_id, params, canonical: true })
}
function restoreQuestions(snapshot: any) {
  batch(() => {
    questions.value = []
    for (const o of snapshot.open_requests || []) offer({ kind: o.method || o.kind || o.type, id: o.id ?? o.request_id, params: o.params })
    for (const p of snapshot.prompts || []) offerPrompt(p)
    const c = snapshot.pending_connection
    if (c?.op_id && !c.settled) offer({ kind: 'connection', id: c.op_id, params: c })
  })
}
export const attachments = signal<Attachment[]>([])
/** Messages sent mid-turn that wait for the next turn (attachments can't steer): shown under the live reply. */
export const queuedRows = signal<Row[]>([])
export const drawerOpen = signal(false)
export const toast = signal<string | null>(null)

let generation: number | null = null
let revision: number | null = null
// session.detach requires the subscription_id that resume/create handed this viewer.
let subscription: string | null = null
let keySeq = 0
const k = (p: string) => `${p}${++keySeq}`

interface Project {
  id: string; label: string; path?: string; isAuto: boolean; chats: SessionRow[]; cursor?: string
}
export const projects = signal<Project[]>([])
const draftProject = signal<Project | null>(null)
const projectRow = (id: string) => projects.value.flatMap(p => p.chats).find(s => s.id === id)
let treeSeq = 0
let treeTimer = 0
function projectPage(node: any, previous: SessionRow[] = []): Project {
  const lanes = (node.repos ?? []).flatMap((repo: any) => repo.groups ?? [])
  const rows = [...(node.previewSessions ?? []), ...(node.shelfSessions ?? []), ...lanes.flatMap((lane: any) => lane.sessions ?? [])]
  const unique = new Map(previous.map(s => [s.id,s]))
  for (const row of rows) {
    if (row.profile && row.profile !== (profile.value || 'default')) continue
    const s = toRow(row)
    if (s.id && !EXCLUDED_SOURCES.includes(s.source)) unique.set(s.id, s)
  }
  const chats = [...unique.values()].sort((a,b) => Number(b.pinned)-Number(a.pinned) || b.lastActive-a.lastActive)
  return {id:node.id, label:node.label, path:node.path, isAuto:!!node.isAuto, chats, cursor:node.nextCursor}
}
async function refreshProjects() {
  const seq = ++treeSeq
  try {
    const tree = await gateway.rpc('projects.tree', scoped({per_project_limit:25}))
    if (seq !== treeSeq) return
    projects.value = tree.projects.filter((p:any) => !p.isNoProject && !p.isAuto)
      .map((p:any) => projectPage(p))
  } catch { if (seq === treeSeq && drawerOpen.value) showToast('Could not refresh projects') }
}
export async function moreChats(p: Project, first = false) {
  if (!first && !p.cursor) return
  const owner = profile.value
  try {
    const {project} = await gateway.rpc('projects.project_sessions', scoped({project_id:p.id, limit:25, ...(first ? {} : {cursor:p.cursor})}))
    if (owner !== profile.value || !projects.value.includes(p)) return
    if (project?.id !== p.id) throw new Error('Project unavailable')
    projects.value = projects.value.map(old => old === p ? projectPage(project,first ? [] : p.chats) : old)
  } catch { if (owner === profile.value) showToast(first ? 'Could not refresh project chats' : 'Could not load older chats') }
}
export function startInProject(p: Project) {
  newChat()
  draftProject.value = p
}

export const currentTitle = computed(() => {
  const id = currentId.value
  if (!id) return draftProject.value?.label || 'New chat'
  return sessions.value.find(s => s.id === id)?.title || projectRow(id)?.title || 'Chat'
})

export function showToast(msg: string) {
  toast.value = msg
  setTimeout(() => {
    if (toast.value === msg) toast.value = null
  }, 3500)
}

// ---- session list ----------------------------------------------------------------------------
function toRow(x: any): SessionRow {
  return {
    id: x.id || x.session_id,
    title: (x.title || x.preview || '').trim() || 'New chat',
    pinned: !!x.pinned,
    lastActive: Number(x.last_active || x.last_active_at || x.started_at || x.session_started || 0),
    source: x.source || '',
    snippet: x.snippet,
    unread: x.unread === true
  }
}

export async function refreshSessions() {
  try {
    // Same rows as the Webapp sidebar's recents: only chats the user started (see scripts/sync-sources.mjs).
    const res = await gwFetch(withProfile(`/api/sessions?limit=60&order=recent&min_messages=1&exclude_sources=${EXCLUDE_PARAM}`))
    const body = await res.json()
    const before = sessions.value.find(s => s.id === currentId.value)
    sessions.value = (body.sessions || []).map(toRow)
    const after = sessions.value.find(s => s.id === currentId.value)
    if (before && after && after.lastActive > before.lastActive && !running.value) syncThread()
    sessionsLoaded.value = true
    const cur = currentId.value
    if (cur && liveId.value && !running.value && document.visibilityState === 'visible') void markRead(cur)
  } catch {
    /* offline or signed out; banner handles it */
  }
}

// ---- session status (dots) -------------------------------------------------------------------
// Same semantics as the Webapp sidebar (desktop store/session-dot-state.ts), from the same backend
// facts: `session.active_list` is the gateway's in-memory answer to "which turns are live, and is
// one holding on a question" (working | waiting | starting | idle); `row.unread` is the persisted
// read-state watermark (a reply landed after the chat was last read). Priority: a question for
// the user > a running turn > an unread reply > idle.
export type DotState = 'needs-input' | 'working' | 'unread' | 'idle'
type LiveStatus = 'working' | 'waiting' | 'starting' | 'idle'

export const liveStatus = signal<Record<string, LiveStatus>>({})

export function dotState(s: SessionRow): DotState {
  const isCurrent = s.id === currentId.value
  if (isCurrent && pendingAsk.value) return 'needs-input'
  const st = liveStatus.value[s.id]
  if (st === 'waiting') return 'needs-input'
  if (st === 'working' || st === 'starting') return 'working'
  if (isCurrent && running.value) return 'working'
  // The chat on screen is being read; its reply isn't "unread" while it's on screen.
  if (s.unread && !(isCurrent && document.visibilityState === 'visible')) return 'unread'
  return 'idle'
}

/** What the ☰ badge shows while the drawer is closed: the loudest state among the other chats. */
export const attention = computed<{ state: DotState; count: number } | null>(() => {
  const counts: Record<DotState, number> = { 'needs-input': 0, working: 0, unread: 0, idle: 0 }
  for (const s of sessions.value) {
    if (s.id === currentId.value) continue
    counts[dotState(s)]++
  }
  for (const state of ['needs-input', 'unread', 'working'] as DotState[]) {
    if (counts[state]) return { state, count: counts[state] }
  }
  return null
})

let statusSeq = 0
export async function refreshLiveStatus() {
  const mine = ++statusSeq
  try {
    const params = profile.value ? { profile: profile.value } : {}
    const r = await gateway.rpc<{ sessions?: any[] }>('session.active_list', params, 15000)
    if (mine !== statusSeq) return
    const next: Record<string, LiveStatus> = {}
    for (const row of r.sessions || []) {
      const id = String(row.id || row.session_key || '')
      const st = String(row.status || 'idle') as LiveStatus
      if (id && st !== 'idle') next[id] = st
    }
    const prev = liveStatus.value
    // A turn that ended (or started) elsewhere moves the unread watermark: re-read the list.
    const changed = Object.keys(prev).length !== Object.keys(next).length || Object.keys(next).some(id => prev[id] !== next[id])
    if (changed) {
      const id = currentId.value
      if (id && next[id] !== prev[id] && (next[id] === 'waiting' || !running.value || remoteTurn)) syncThread()
      liveStatus.value = next
      refreshSessionsSoon()
    }
  } catch {
    /* offline; the next tick retries */
  }
}

let statusTimer = 0
function scheduleStatusPoll() {
  clearTimeout(statusTimer)
  if (document.visibilityState !== 'visible') return
  // Faster while the list is open; still cheap (one in-memory gateway read).
  statusTimer = window.setTimeout(async () => {
    await refreshLiveStatus()
    scheduleStatusPoll()
  }, drawerOpen.value ? 2000 : 5000)
}

/** Clear the persisted unread flag for the chat being read (Webapp does the same on open). */
async function markRead(id: string) {
  const row = sessions.value.find(s => s.id === id) ?? projectRow(id)
  if (!row?.unread) return
  sessions.value = sessions.value.map(s => (s.id === id ? { ...s, unread: false } : s))
  projects.value = projects.value.map(p => ({...p, chats:p.chats.map(s => s.id === id ? {...s, unread:false} : s)}))
  try {
    await mutate(id, 'sidebar', { unread: false })
  } catch {
    /* best effort; the next list refresh shows the honest value */
  }
}

let listTimer = 0
function refreshSessionsSoon() {
  clearTimeout(listTimer)
  listTimer = window.setTimeout(() => void refreshSessions(), 800)
}

let searchSeq = 0
export async function runSearch(q: string) {
  searchQuery.value = q
  const query = q.trim()
  if (!query) {
    searchResults.value = null
    return
  }
  const mine = ++searchSeq
  try {
    const res = await gwFetch(withProfile(`/api/sessions/search?q=${encodeURIComponent(query)}&limit=30&exclude_sources=${EXCLUDE_PARAM}`))
    const body = await res.json()
    if (mine !== searchSeq) return
    const seen = new Set<string>()
    const out: SessionRow[] = []
    for (const r of body.results || []) {
      const row = toRow(r)
      if (!row.id || seen.has(row.id)) continue
      seen.add(row.id)
      const known = sessions.value.find(s => s.id === row.id)
      out.push(known ? { ...known, snippet: row.snippet } : row)
    }
    searchResults.value = out
  } catch {
    /* ignore */
  }
}

// ---- transcript projection -------------------------------------------------------------------
// Only resolve gateway-staged photos, never arbitrary paths pasted into a chat.
function savedUser(m: any) {
  const images = new Set<string>(), files: string[] = []
  function photo(path: unknown): path is string {
    if (typeof path !== 'string' || path.split('/').includes('..')) return false
    const image = '[^/\\n]+\\.(?:png|jpe?g|webp|gif|avif|heic|heif)$'
    // Staged uploads, plus the gateway's content-addressed retained inputs
    // (`cache/documents/native-inputs/<sha256>/<name>`), where sent photos end up.
    return new RegExp('^/[^\\n]*/(?:cache/images|image_cache|uploads)/' + image, 'i').test(path) ||
      new RegExp('^/[^\\n]*/cache/documents/native-inputs/[0-9a-f]{64}/' + image, 'i').test(path)
  }
  const atts = m.attachments ?? m.display_metadata?.attachments
  if (Array.isArray(atts)) for (const a of atts) {
    if (photo(a?.path)) images.add(a.path)
    else files.push(String(a?.name || a?.filename || a?.path?.split('/').pop() || 'file'))
  }
  let text = String(m.text ?? m.content ?? '')
  text = text.replace(/(?:^|\n\n)((?:\[Image attached(?: at)?: [^\n]+\]\n)+)((?:\[screenshot\](?:\n|$))+)$/, (raw, hints, shots) => {
    const paths = Array.from(String(hints).matchAll(/^\[Image attached(?: at)?: (.+)\]$/gm), x => x[1])
    if (paths.length !== shots.split('[screenshot]').length - 1 || !paths.every(photo)) return raw
    paths.forEach(path => images.add(path))
    return ''
  })
  text = text.split('\n').filter(line => {
    const path = /^@image:(.+)$/.exec(line.trim())?.[1].replace(/^("|'|`)(.*)\1$/, '$2')
    if (!photo(path)) return true
    images.add(path)
    return false
  }).join('\n').trim()
  return { text, files, images: [...images] }
}


// ---- machine rows --------------------------------------------------------------------------------
// The gateway persists some role=user rows nobody typed: background-process and subagent completions,
// cron deliveries, model-switch notes. They're addressed to the agent, so they never render as the user's
// own bubble. Same classification as the Webapp (desktop lib/chat-messages/hydration.ts
// NOTICE_DISPLAY_KINDS), plus gateway/response_filters.py's internal_notification.
const HIDDEN_KINDS = new Set(['hidden'])
const NOTICE_KINDS = new Set([
  'internal_notification',
  'process_complete',
  'async_delegation_complete',
  'model_switch',
  'auto_continue',
  'personality_switch'
])
const NOTICE_LABEL: Record<string, string> = {
  process_complete: 'Background process finished',
  async_delegation_complete: 'Background task finished',
  model_switch: 'Model changed',
  auto_continue: 'Resumed interrupted turn',
  personality_switch: 'Personality changed'
}
// Rows written before the backend typed them (no display_kind): recognise the machine provenance.
const INTERNAL_FOOTER = '[INTERNAL NOTIFICATION'
const LEGACY_MACHINE_RE =
  /^\[(IMPORTANT: (Background process|\d+ background process|You are running as a scheduled)|ASYNC DELEGATION COMPLETE|System note:|Note: model was just switched)/
const LEGACY_HEARTBEAT_RE = /^\[Background process \S+ heartbeat #\d+ /

function metaText(m: any): string {
  let md = m.display_metadata
  if (typeof md === 'string') {
    try {
      md = JSON.parse(md)
    } catch {
      md = null
    }
  }
  return md && typeof md.display_text === 'string' ? md.display_text.trim() : ''
}

function firstLine(text: string): string {
  const line = text.replace(/\[INTERNAL NOTIFICATION[\s\S]*$/, '').trim().split('\n').find(l => l.trim()) || ''
  const clean = line.replace(/^\[|\]$/g, '').replace(/^IMPORTANT:\s*/, '').trim()
  return clean.length > 120 ? clean.slice(0, 117) + '…' : clean
}

/** null = drop the row; a string = render it as a notice; undefined = an ordinary user message. */
export function machineNotice(m: any): string | null | undefined {
  const kind = typeof m.display_kind === 'string' ? m.display_kind : ''
  const text = String(m.text ?? m.content ?? '')
  if (HIDDEN_KINDS.has(kind)) return null
  if (NOTICE_KINDS.has(kind)) return metaText(m) || NOTICE_LABEL[kind] || firstLine(text) || 'Hermes notification'
  if (kind) return undefined // steer, content_refused, …: the user's own words
  const t = text.trim()
  if (LEGACY_HEARTBEAT_RE.test(t)) return null
  if (t.includes(INTERNAL_FOOTER) || LEGACY_MACHINE_RE.test(t)) return firstLine(t) || 'Hermes notification'
  return undefined
}

export function projectMessages(msgs: any[]): Row[] {
  const out: Row[] = []
  for (const m of msgs || []) {
    if (m.role === 'user') {
      const notice = machineNotice(m)
      if (notice === null) continue
      if (notice !== undefined) {
        out.push({ kind: 'notice', key: k('n'), text: notice })
        continue
      }
      const user = savedUser(m)
      if (!user.text && !user.files.length && !user.images.length) continue
      out.push({ kind: 'user', key: k('u'), ...user })
    } else if (m.role === 'assistant') {
      if (m.display_kind === 'hidden') continue
      const text = String(m.text ?? m.content ?? '')
      if (!text.trim()) continue
      out.push({ kind: 'assistant', key: k('a'), text })
    } else if (m.role === 'tool') {
      const item: ToolItem = { name: String(m.name || 'tool'), context: m.context || undefined, done: true, error: !!m.is_error }
      const last = out[out.length - 1]
      if (last && last.kind === 'tools') last.items.push(item)
      else out.push({ kind: 'tools', key: k('t'), items: [item] })
    }
  }
  return out
}

/** Split a live turn into rows: text segments interleaved with tool groups at their buffer positions. */
export function liveToRows(t: LiveTurn, prefix = 'L'): Row[] {
  const out: Row[] = []
  let cursor = 0
  let group: ToolItem[] | null = null
  const flushText = (end: number) => {
    const text = t.buf.slice(cursor, end)
    cursor = end
    if (text.trim()) {
      group = null
      out.push({ kind: 'assistant', key: `${prefix}a${out.length}`, text })
    }
  }
  for (const tool of t.tools) {
    flushText(Math.min(tool.pos, t.buf.length))
    if (!group) {
      group = []
      out.push({ kind: 'tools', key: `${prefix}t${out.length}`, items: group })
    }
    group.push({ name: tool.name, context: tool.context, done: tool.done, error: tool.error })
  }
  flushText(t.buf.length)
  return out
}

function finalizeLive() {
  const t = live.value
  if (!t) return
  const done = liveToRows(t, k('F')).map(r => ({ ...r, key: k('f') }))
  batch(() => {
    rows.value = [...rows.value, ...done, ...queuedRows.value]
    queuedRows.value = []
    live.value = null
  })
}

/** An accepted steer: freeze the reply so far, place the user's note after it, keep streaming below it.
 *  Tools still running stay live so their completion lands; later deltas keep the turn's offsets. */
function sealLiveWith(user: Row) {
  const t = live.value
  if (!t) {
    rows.value = [...rows.value, user]
    return
  }
  const done = liveToRows({ ...t, tools: t.tools.filter(x => x.done) }, k('F')).map(r => ({ ...r, key: k('f') }))
  batch(() => {
    rows.value = [...rows.value, ...done, user]
    live.value = {
      buf: '',
      tools: t.tools.filter(x => !x.done).map(x => ({ ...x, pos: 0 })),
      thinking: true,
      base: (t.base || 0) + t.buf.length
    }
  })
}

// ---- opening / switching sessions --------------------------------------------------------------
let openSeq = 0
let syncSeq = 0
let syncTimer = 0
let remoteTurn = false

// Ordinary message.start carries no user text. Read the shared projection without
// resetting the composer, changing the route, or interrupting an active stream.
function syncThread(delay = 100) {
  const id = currentId.value, sid = liveId.value, epoch = openSeq
  if (!sid || !id || document.hidden) return
  const mine = ++syncSeq
  clearTimeout(syncTimer)
  syncTimer = window.setTimeout(async () => {
    if (epoch !== openSeq || sid !== liveId.value) return
    try {
      const snapshot = await gateway.rpc('session.resume', { session_id: id, display_projection: true }, 60000)
      if (mine !== syncSeq || epoch !== openSeq || sid !== liveId.value) return
      subscription = snapshot.subscription_id ?? subscription
      if (snapshot.revision != null && revision != null && snapshot.revision < revision) return
      if (!running.value && !snapshot.running) {
        applySnapshot(snapshot)
        remoteTurn = false
      } else if (remoteTurn || !running.value) {
        restoreQuestions(snapshot)
        const saved = projectMessages(snapshot.display_messages ?? snapshot.messages ?? [])
        if (saved.at(-1)?.kind === 'user') rows.value = saved
        if (!running.value && snapshot.running) applySnapshot(snapshot)
      } else if (snapshot.running) restoreQuestions(snapshot)
    } catch { /* reconnect and visibility changes request a fresh projection */ }
  }, delay)
}

function detachCurrent() {
  const sid = liveId.value
  const sub = subscription
  subscription = null
  if (sid && sub) void gateway.rpc('session.detach', { session_id: sid, subscription_id: sub }).catch(() => {})
}

function applySnapshot(r: any) {
  remoteTurn = !!r.running
  liveId.value = r.session_id
  subscription = r.subscription_id ?? null
  revision = r.revision ?? r.info?.revision ?? null
  generation = r.execution_generation ?? r.info?.execution_generation ?? null
  rows.value = projectMessages(r.display_messages || r.messages || [])
  queuedRows.value = [] // the gateway persists queued messages at accept time: the snapshot has them
  const isRunning = !!(r.running ?? r.info?.running)
  running.value = isRunning
  const inflight = r.inflight
  if (isRunning) {
    const text = String(inflight?.text ?? inflight?.assistant_text ?? inflight?.partial_text ?? '')
    live.value = { buf: text, tools: [], thinking: !text }
  } else {
    live.value = null
  }
  restoreQuestions(r)
  takeUsage(r.info ?? r)
  takeModel(r.info)
  if (typeof r.info?.approval_mode === 'string') approvalMode.value = normalizeMode(r.info.approval_mode)
}

export async function openSession(id: string) {
  drawerOpen.value = false
  if (id === currentId.value && liveId.value) return
  const mine = ++openSeq
  detachCurrent()
  batch(() => {
    currentId.value = id
    liveId.value = null
    rows.value = []
    live.value = null
    running.value = false
    questions.value = []
    attachments.value = []
    queuedRows.value = []
    loadingThread.value = true
    cacheWarmUntil.value = undefined
    contextUse.value = null
    resetModelState()
  })
  history.replaceState(null, '', `/m/#${encodeURIComponent(id)}`)
  try {
    const r = await gateway.rpc('session.resume', { session_id: id, display_projection: true }, 60000)
    if (mine !== openSeq) return
    applySnapshot(r)
    void markRead(id)
  } catch (err) {
    if (mine !== openSeq) return
    showToast(`Couldn't open chat: ${(err as Error).message}`)
  } finally {
    if (mine === openSeq) loadingThread.value = false
  }
}

export function newChat() {
  drawerOpen.value = false
  ++openSeq
  detachCurrent()
  batch(() => {
    currentId.value = null
    liveId.value = null
    rows.value = []
    live.value = null
    running.value = false
    questions.value = []
    attachments.value = []
    queuedRows.value = []
    loadingThread.value = false
    cacheWarmUntil.value = undefined
    contextUse.value = null
    resetModelState()
  })
  history.replaceState(null, '', '/m/')
}

async function ensureSession(): Promise<string> {
  if (liveId.value) return liveId.value
  const pick = newChatPick.value
  const project = draftProject.value
  const r = await gateway.rpc('session.create', {
    source: 'gui',
    ...(project && !project.isAuto ? {project_id: project.id} : {}),
    ...(project?.path ? {cwd: project.path, cwd_explicit: true} : {}),
    ...(effort.value ? {reasoning:effort.value} : {}),
    client: { name: 'hermes-mobile', version: APP_VERSION },
    // Per-session override only; the profile's default stays as configured.
    ...(pick ? { model: pick.model, provider: pick.provider } : {})
  })
  const sid = r.session_id || r.id
  newChatPick.value = null
  draftProject.value = null
  generation = r.execution_generation ?? r.info?.execution_generation ?? null
  takeModel(r.info ?? (pick ? { model: pick.model, provider: pick.provider } : defaultModel.value))
  liveId.value = sid
  subscription = r.subscription_id ?? null
  currentId.value = r.stored_session_id || sid
  revision = r.revision ?? r.info?.revision ?? revision
  history.replaceState(null, '', `/m/#${encodeURIComponent(currentId.value!)}`)
  return sid
}

// ---- sending ----------------------------------------------------------------------------------
export async function send(text: string): Promise<boolean> {
  const body = text.trim()
  const atts = attachments.value
  if (atts.some(a => a.status === 'uploading')) {
    showToast('Still uploading…')
    return false
  }
  const ready = atts.filter(a => a.status === 'ready')
  if (!body && !ready.length) return false
  if (running.value && liveId.value) return sendWhileRunning(body, ready)
  try {
    const sid = await ensureSession()
    const refs = ready.filter(a => a.kind === 'file' && a.ref).map(a => a.ref!)
    const images = ready.filter(a => a.kind === 'image' && a.path).map(a => ({ path: a.path!, mime: a.mime }))
    const fullText = [body, ...refs].filter(Boolean).join('\n\n')
    ++syncSeq
    remoteTurn = false
    batch(() => {
      rows.value = [
        ...rows.value,
        {
          kind: 'user',
          key: k('u'),
          text: body,
          images: ready.filter(a => a.preview).map(a => a.preview!),
          files: ready.filter(a => !a.preview).map(a => a.name)
        }
      ]
      attachments.value = []
      running.value = true
      live.value = { buf: '', tools: [], thinking: true }
    })
    await gateway.rpc('prompt.submit', {
      session_id: sid,
      text: fullText,
      input_id: crypto.randomUUID(),
      ...(images.length ? { attachments: images } : {})
    })
    refreshSessionsSoon()
    return true
  } catch (err) {
    batch(() => {
      running.value = false
      live.value = null
    })
    showToast(`Send failed: ${(err as Error).message}`)
    return false
  }
}

/** Mid-turn send. Text alone steers into the running reply (it lands after the current tool, no restart);
 *  anything with attachments, or a steer the gateway can't take, queues as the next turn. */
async function sendWhileRunning(body: string, ready: Attachment[]): Promise<boolean> {
  const sid = liveId.value!
  const userRow = (): Row => ({
    kind: 'user',
    key: k('u'),
    text: body,
    images: ready.filter(a => a.preview).map(a => a.preview!),
    files: ready.filter(a => !a.preview).map(a => a.name)
  })
  if (!ready.length) {
    try {
      const r = await gateway.rpc('session.steer', { session_id: sid, text: body })
      if (r?.status === 'queued') {
        sealLiveWith(userRow())
        return true
      }
      // 'rejected' = the turn ended while the steer was in flight: prompt.submit below then
      // starts a normal turn on the idle session (status 'streaming').
    } catch {
      // 4010 (agent mid-build / no steer support): fall through to the next-turn queue.
    }
  }
  const refs = ready.filter(a => a.kind === 'file' && a.ref).map(a => a.ref!)
  const images = ready.filter(a => a.kind === 'image' && a.path).map(a => ({ path: a.path!, mime: a.mime }))
  const fullText = [body, ...refs].filter(Boolean).join('\n\n')
  try {
    const res = await gateway.rpc('prompt.submit', {
      session_id: sid,
      text: fullText,
      input_id: crypto.randomUUID(),
      queued: true, // a "run after" message must never become a live correction
      ...(images.length ? { attachments: images } : {})
    })
    batch(() => {
      attachments.value = []
      if (res?.status === 'queued') queuedRows.value = [...queuedRows.value, userRow()]
      else {
        rows.value = [...rows.value, userRow()]
        running.value = true
        if (!live.value) live.value = { buf: '', tools: [], thinking: true }
      }
    })
    return true
  } catch (err) {
    showToast(`Send failed: ${(err as Error).message}`)
    return false
  }
}

export async function stop() {
  const sid = liveId.value
  if (!sid) return
  try {
    await gateway.rpc('session.interrupt', { session_id: sid, ...(generation != null ? { execution_generation: generation } : {}) })
  } catch (err) {
    showToast(`Stop failed: ${(err as Error).message}`)
  }
}

// ---- attachments ------------------------------------------------------------------------------
function readAsDataURL(blob: Blob): Promise<string> {
  return new Promise((res, rej) => {
    const r = new FileReader()
    r.onload = () => res(String(r.result))
    r.onerror = () => rej(r.error)
    r.readAsDataURL(blob)
  })
}

/** Phone photos are huge; send at most 2048px JPEG (keeps the socket frame sane). */
async function shrinkImage(file: File): Promise<{ blob: Blob; name: string }> {
  if (!/^image\/(jpeg|png|webp|heic|heif)$/.test(file.type) || file.size < 600_000) return { blob: file, name: file.name }
  try {
    const bmp = await createImageBitmap(file)
    const scale = Math.min(1, 2048 / Math.max(bmp.width, bmp.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(bmp.width * scale)
    canvas.height = Math.round(bmp.height * scale)
    canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>(r => canvas.toBlob(r, 'image/jpeg', 0.85))
    if (!blob) return { blob: file, name: file.name }
    return { blob, name: file.name.replace(/\.[^.]+$/, '') + '.jpg' }
  } catch {
    return { blob: file, name: file.name }
  }
}

function patchAttachment(key: string, patch: Partial<Attachment>) {
  attachments.value = attachments.value.map(a => (a.key === key ? { ...a, ...patch } : a))
}

export function removeAttachment(key: string) {
  attachments.value = attachments.value.filter(a => a.key !== key)
}

export async function addFiles(files: FileList | File[]) {
  for (const file of Array.from(files)) {
    if (file.size > 25 * 1024 * 1024) {
      showToast(`${file.name} is over 25 MB`)
      continue
    }
    const isImage = file.type.startsWith('image/') && file.type !== 'image/svg+xml'
    const key = k('att')
    attachments.value = [
      ...attachments.value,
      { key, name: file.name, kind: isImage ? 'image' : 'file', status: 'uploading', preview: isImage ? URL.createObjectURL(file) : undefined }
    ]
    void (async () => {
      try {
        const sid = await ensureSession()
        if (isImage) {
          const { blob, name } = await shrinkImage(file)
          const dataUrl = await readAsDataURL(blob)
          const r = await gateway.rpc('image.attach_bytes', { session_id: sid, content_base64: dataUrl.split(',')[1], filename: name }, 120000)
          patchAttachment(key, { status: 'ready', path: r.path, mime: r.mime })
        } else {
          const dataUrl = await readAsDataURL(file)
          const r = await gateway.rpc('file.attach', { session_id: sid, data_url: dataUrl, name: file.name }, 120000)
          patchAttachment(key, { status: 'ready', ref: r.ref_text || r.ref })
        }
      } catch (err) {
        patchAttachment(key, { status: 'error' })
        showToast(`Upload failed: ${(err as Error).message}`)
      }
    })()
  }
}

// ---- session actions (rename / pin / delete) ---------------------------------------------------
const GENERATION_OPS = new Set(['delete', 'rewind', 'reset', 'branch', 'model', 'reasoning', 'compress'])
async function mutate(id: string, operation: string, payload: object) {
  const isCurrent = id === currentId.value && liveId.value
  let sid = liveId.value!
  let rev = revision
  let gen = generation
  let sub: string | null = null
  if (!isCurrent) {
    const r = await gateway.rpc('session.resume', { session_id: id }, 60000)
    sid = r.session_id
    rev = r.revision ?? r.info?.revision ?? 0
    gen = r.execution_generation ?? r.info?.execution_generation ?? null
    sub = r.subscription_id ?? null
  }
  try {
    // The gateway refuses delete/reset/rewind/branch/model/compress with `invalid_params` unless
    // they carry the session's current execution generation (persistence _GENERATION_REQUIRED).
    const res = await gateway.rpc('session.mutate', {
      session_id: sid,
      request_id: crypto.randomUUID(),
      expected_revision: rev ?? 0,
      ...(GENERATION_OPS.has(operation) ? { expected_generation: gen ?? 0 } : {}),
      operation,
      payload
    })
    if (isCurrent && res?.revision != null) revision = res.revision
    // A committed model pick bumps the execution generation; a stale one would make the next
    // delete/model/stop fence fail.
    if (isCurrent && res?.execution_generation != null) generation = res.execution_generation
    return res
  } finally {
    if (!isCurrent && sub) void gateway.rpc('session.detach', { session_id: sid, subscription_id: sub }).catch(() => {})
  }
}

export async function renameSession(id: string, title: string) {
  const t = title.trim()
  if (!t) return
  try {
    await mutate(id, 'rename', { title: t })
    sessions.value = sessions.value.map(s => (s.id === id ? { ...s, title: t } : s))
  } catch (err) {
    showToast(`Rename failed: ${(err as Error).message}`)
  }
}

export async function setPinned(id: string, pinned: boolean) {
  try {
    await mutate(id, 'sidebar', { pinned })
    sessions.value = sessions.value.map(s => (s.id === id ? { ...s, pinned } : s))
  } catch (err) {
    showToast(`Pin failed: ${(err as Error).message}`)
  }
}

export async function deleteSession(id: string) {
  try {
    await mutate(id, 'delete', {})
    sessions.value = sessions.value.filter(s => s.id !== id)
    if (id === currentId.value) newChat()
  } catch (err) {
    const why = (err as Error).message
    showToast(
      /session_busy|unknown_execution/.test(why)
        ? "Can't delete a chat while it's running. Stop it or wait for it to finish."
        : `Delete failed: ${why}`
    )
  }
}

// ---- model picker -----------------------------------------------------------------------------
// The picker's shortlist. The pick is per chat, like the Webapp composer: an open chat switches via
// session.mutate `model`; an unstarted chat carries it into session.create. Neither path touches the
// profile's config.yaml default. Ids must match the gateway's model.options catalog.
// The built-in list is only an example: deployments replace it with /m/models.json (public/models.json
// at build time, see models.example.json), read once at startup.
export interface ModelChoice {
  id: string
  label: string
  desc: string
  model: string
  provider: string
}

export const DEFAULT_MODEL_CHOICES: ModelChoice[] = [
  { id: 'opus', label: 'Opus 5.5', desc: 'Anthropic', model: 'claude-opus-5-5', provider: 'anthropic' },
  { id: 'sonnet', label: 'Sonnet 5', desc: 'Anthropic', model: 'claude-sonnet-5', provider: 'anthropic' },
  { id: 'gpt', label: 'GPT 6.3 Astra', desc: 'OpenAI Codex', model: 'gpt-6.3-astra', provider: 'openai-codex' },
  { id: 'kimi', label: 'Kimi K3', desc: 'OpenRouter', model: 'moonshotai/kimi-k3', provider: 'openrouter' }
]

export const modelChoices = signal<ModelChoice[]>(DEFAULT_MODEL_CHOICES)

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

/** Replace the built-in shortlist with /m/models.json when the deployment ships one. */
export async function loadModelChoices() {
  try {
    const r = await fetch(`${import.meta.env.BASE_URL}models.json`, { cache: 'no-cache', credentials: 'same-origin' })
    if (!r.ok || !/json/.test(r.headers.get('content-type') || '')) return
    const raw = await r.json()
    if (!Array.isArray(raw)) return
    const list = raw
      .map((x: any, i: number): ModelChoice => ({
        id: str(x?.id) || `m${i}`, label: str(x?.label) || str(x?.model), desc: str(x?.desc),
        model: str(x?.model), provider: str(x?.provider)
      }))
      .filter(c => c.model && c.provider)
    if (list.length) modelChoices.value = list
  } catch {
    /* keep the built-in list */
  }
}

export const effort = signal('')
type Caps = { reasoning?: boolean; can_disable_reasoning?: boolean; reasoning_efforts?: string[] }
const capabilities = signal<Record<string,Record<string,Caps>>>({})
const names: Record<string,string> = { '':'Default', none:'Off', minimal:'Minimal', low:'Low', medium:'Medium', high:'High', xhigh:'Extra high', max:'Max', ultra:'Ultra' }
export const effortName = (key:string) => names[key] ?? key
export function thinkingOptions(m:ModelRef) {
  const caps = capabilities.value[m.provider]?.[m.model]
  const declared = caps?.reasoning_efforts
  // As on desktop, an undeclared ladder uses Hermes levels, not a promise of native support.
  const levels = Object.keys(names).filter(k => k && (!declared?.length || declared.includes(k)) &&
    (k !== 'none' || caps?.can_disable_reasoning !== false))
  return { levels:caps?.reasoning === false ? [] : levels, declared:!!declared?.length }
}

export interface ModelRef {
  reasoning?: string
  model: string
  provider: string
}

/** The open chat's model (session.info / resume snapshot). */
export const sessionModel = signal<ModelRef | null>(null)
/** The active profile's configured default (config.get full → model). */
export const defaultModel = signal<ModelRef | null>(null)
/** A pick made before the chat exists; rides into session.create. */
export const newChatPick = signal<ModelChoice | null>(null)
export const modelSheetOpen = signal(false)
export const modelBusy = signal(false)
/** A guarded switch (cost / large-context) waiting for the user's OK. */
export const modelConfirm = signal<{ choice: ModelRef; token: string; message: string } | null>(null)
/** A pick made mid-turn: the gateway queues it for the next turn, so show it until it lands. */
export const pendingModel = signal<ModelRef | null>(null)

export const currentModel = computed<ModelRef | null>(() =>
  liveId.value ? pendingModel.value ?? sessionModel.value : newChatPick.value ?? defaultModel.value
)

function resetModelState(keepPick = false) {
  draftProject.value = null
  effort.value = ''
  modelSheetOpen.value = false
  sessionModel.value = null
  pendingModel.value = null
  modelConfirm.value = null
  if (!keepPick) newChatPick.value = null
}

export function modelLabel(m: ModelRef | null): string {
  if (!m?.model) return '…'
  const hit = modelChoices.value.find(c => c.model === m.model && (!m.provider || c.provider === m.provider))
    ?? modelChoices.value.find(c => c.model === m.model)
  if (hit) return hit.label
  return m.model.split('/').pop()!.replace(/^claude-/, '')
}

export function isCurrentChoice(c: ModelChoice): boolean {
  const m = currentModel.value
  return !!m && m.model === c.model && (!m.provider || m.provider === c.provider)
}

function takeModel(p: any) {
  if (typeof p?.reasoning_effort === 'string') effort.value = p.reasoning_effort
  const model = p?.model
  if (typeof model === 'string' && model.trim()) {
    sessionModel.value = { model, provider: typeof p.provider === 'string' ? p.provider : sessionModel.value?.provider ?? '' }
    const pend = pendingModel.value
    if (pend && pend.model === model) pendingModel.value = null
  }
}

/** The profile's default route (what a new chat gets). model.options without a session answers it. */
export async function refreshDefaultModel() {
  try {
    const owner = profile.value
    const r = await gateway.rpc('model.options', scoped({ explicit_only: true }))
    if (owner !== profile.value) return
    capabilities.value = Object.fromEntries((r.providers ?? []).map((p:any) => [p.slug, p.capabilities ?? {}]))
    if (typeof r?.model === 'string' && r.model) defaultModel.value = { model: r.model, provider: String(r.provider || '') }
  } catch {
    /* chip shows … until a session reports its model */
  }
}

export async function pickModel(choice: ModelRef, confirm?: string) {
  modelSheetOpen.value = false
  modelConfirm.value = null
  if (!liveId.value || !currentId.value) {
    // Unstarted chat: nothing to mutate yet; the pick rides into session.create.
    const c = modelChoices.value.find(x => x.model === choice.model && x.provider === choice.provider)
    effort.value = choice.reasoning || ''
    const def = defaultModel.value
    newChatPick.value = c && !(def && def.model === c.model && def.provider === c.provider) ? c : null
    return
  }
  const cur = currentModel.value
  const same = !confirm && cur && cur.model === choice.model && cur.provider === choice.provider
  const level = choice.reasoning || ''
  if (same && level === effort.value) return
  const owner = liveId.value
  modelBusy.value = true
  try {
    const res = same && !pendingModel.value
      ? await mutate(currentId.value, 'reasoning', {effort:level || null})
      : await mutate(currentId.value, 'model', {model:choice.model, provider:choice.provider,
          ...(level ? {reasoning:level} : {}), ...(confirm ? {confirm} : {})})
    if (owner !== liveId.value) return
    if (res.status === 'refused') throw new Error(res.reason || 'Change refused')
    if (same && !pendingModel.value) {
      effort.value = level
      showToast(`Thinking: ${effortName(level)}${res.status === 'deferred' ? ' · next message' : ''}`)
      return
    }
    if (res?.status === 'confirmation_required' && res.confirm) {
      modelConfirm.value = { choice, token: String(res.confirm), message: String(res.confirm_message || 'This switch needs confirmation.') }
    } else if (res?.status === 'deferred' || !res?.model) {
      // Mid-turn: the gateway queues the pick for the next turn. Its receipt is
      // {status:'deferred', model, ...}, so check status before treating `model` as applied.
      effort.value = level
      pendingModel.value = { ...choice }
      showToast(`${modelLabel(choice)} applies from your next message`)
    } else {
      effort.value = level
      takeModel(res)
      showToast(`Switched to ${modelLabel(sessionModel.value)}`)
    }
  } catch (err) {
    showToast(`Couldn't switch model: ${(err as Error).message}`)
  } finally {
    modelBusy.value = false
  }
}

// ---- profiles ---------------------------------------------------------------------------------
export interface ProfileRow {
  name: string
  label: string
  isDefault: boolean
}

export const profiles = signal<ProfileRow[]>([])
export const profileSheetOpen = signal(false)
export { profile }

// ---- approval mode + prompt cache (the desktop status bar's two chips) -------------------------
export type ApprovalMode = 'manual' | 'smart' | 'off'
const APPROVAL_MODES: ApprovalMode[] = ['manual', 'smart', 'off']
/** The active profile's `approvals.mode`; null until the gateway has answered. */
export const approvalMode = signal<ApprovalMode | null>(null)
export const approvalSheetOpen = signal(false)
/** When the open session's prompt cache goes cold (epoch seconds); undefined = unknown / no session. */
export const cacheWarmUntil = signal<number | undefined>(undefined)
/** How full the open session's context window is (last prompt vs the model's window); null = unknown. */
export const contextUse = signal<{ pct: number; used: number; max: number; estimated: boolean } | null>(null)
/** The profile's compaction trigger as a share of the window (compression.threshold); null = off/unknown. */
export const compactAt = signal<number | null>(null)

function normalizeMode(v: unknown): ApprovalMode {
  const m = String(v ?? '').trim().toLowerCase() as ApprovalMode
  return APPROVAL_MODES.includes(m) ? m : 'manual' // same fallback as the desktop app
}

// config.get/set are profile-scoped: name the profile, or the gateway answers for its launch profile.
function scoped(params: Record<string, unknown>): Record<string, unknown> {
  return profile.value ? { ...params, profile: profile.value } : params
}

export async function refreshCompactAt() {
  try {
    const r = await gateway.rpc('config.get', scoped({ key: 'full' }))
    const c = r?.config?.compression
    const t = c?.threshold == null ? 0.5 : Number(c.threshold) // Hermes default: compact at 50%
    compactAt.value = c?.enabled === false || !Number.isFinite(t) || t <= 0 ? null : t
  } catch {
    compactAt.value = null
  }
}

let modeSeq = 0
export async function refreshApprovalMode() {
  const mine = ++modeSeq
  try {
    const r = await gateway.rpc('config.get', scoped({ key: 'approvals.mode' }))
    if (mine === modeSeq) approvalMode.value = normalizeMode(r?.value)
  } catch {
    /* leave the chip as-is; the next session.info reconciles it */
  }
}

export async function setApprovalMode(mode: ApprovalMode) {
  approvalSheetOpen.value = false
  const prev = approvalMode.value
  if (mode === prev) return
  const mine = ++modeSeq
  approvalMode.value = mode
  try {
    const r = await gateway.rpc('config.set', scoped({ key: 'approvals.mode', value: mode }))
    if (mine === modeSeq) approvalMode.value = normalizeMode(r?.value ?? mode)
  } catch (err) {
    if (mine === modeSeq) approvalMode.value = prev
    showToast(`Couldn't change approval mode: ${(err as Error).message}`)
  }
}

/** Pull `cache_warm_until` out of a usage payload (session.info / session.usage / message.complete). */
function takeUsage(p: any) {
  const u = p?.usage
  const w = u?.cache_warm_until ?? p?.prompt_cache_warm_until ?? p?.cache_warm_until
  if (typeof w === 'number' && Number.isFinite(w)) cacheWarmUntil.value = w
  // Context fill: nested usage (session.info / message.complete) or a mid-turn tick's raw counters.
  let used = Number(u?.context_used) || 0
  let max = Number(u?.context_max) || 0
  let estimated = !!u?.context_estimated
  if (!used || !max) {
    used = Number(p?.last_prompt_tokens) || 0
    max = Number(p?.context_length) || 0
    estimated = (p?.context_source || 'provider_usage') !== 'provider_usage'
  }
  if (used > 0 && max > 0) {
    const clamped = Math.min(used, max)
    const pct = typeof u?.context_percent === 'number' ? u.context_percent : Math.round((clamped / max) * 100)
    contextUse.value = { pct: Math.max(0, Math.min(100, pct)), used: clamped, max, estimated }
  }
}

// ---- dictation (mic → backend STT: POST /api/audio/transcribe, the host's configured provider) ----
export const dictation = signal<{ state: 'recording' | 'transcribing'; startedAt: number } | null>(null)
const MAX_RECORDING_MS = 120_000 // voice.max_recording_seconds
let recorder: MediaRecorder | null = null
let chunks: Blob[] = []
let stream: MediaStream | null = null
let capTimer: ReturnType<typeof setTimeout> | null = null
let onCapped: (() => void) | null = null

function pickMime(): string {
  for (const m of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported?.(m)) return m
  }
  return ''
}

function releaseMic() {
  if (capTimer) clearTimeout(capTimer)
  capTimer = null
  stream?.getTracks().forEach(t => t.stop())
  stream = null
  recorder = null
}

/** Open the mic and start recording. `capped` fires if the 2-minute limit stops it. */
export async function startDictation(capped?: () => void): Promise<boolean> {
  if (dictation.value) return false
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    showToast('This browser can\'t record audio')
    return false
  }
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
  } catch (err) {
    const name = (err as DOMException)?.name
    showToast(name === 'NotAllowedError' ? 'Microphone access is blocked for this site' : `Couldn't open the mic: ${(err as Error).message}`)
    return false
  }
  const mime = pickMime()
  recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined)
  chunks = []
  recorder.ondataavailable = e => e.data.size && chunks.push(e.data)
  recorder.start(1000)
  dictation.value = { state: 'recording', startedAt: Date.now() }
  onCapped = capped || null
  capTimer = setTimeout(() => onCapped?.(), MAX_RECORDING_MS)
  // Warm the STT model while the user is still talking (a cold local model load is slow). Never blocks.
  void gwFetch(withProfile('/api/audio/stt-lease'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ active: true, lease: 'hermes-mobile:voice-input' })
  }).catch(() => {})
  return true
}

export function cancelDictation() {
  const r = recorder
  if (r && r.state !== 'inactive') {
    r.ondataavailable = null
    r.onstop = null
    r.stop()
  }
  chunks = []
  releaseMic()
  dictation.value = null
}

function blobToDataUrl(b: Blob): Promise<string> {
  return new Promise((res, rej) => {
    const fr = new FileReader()
    fr.onload = () => res(String(fr.result))
    fr.onerror = () => rej(fr.error)
    fr.readAsDataURL(b)
  })
}

/** Stop recording and transcribe. Resolves to the transcript ('' = nothing heard or failed). */
export async function finishDictation(): Promise<string> {
  const r = recorder
  if (!r || !dictation.value) return ''
  const mime = (r.mimeType || 'audio/webm').split(';')[0]
  await new Promise<void>(res => {
    r.onstop = () => res()
    if (r.state !== 'inactive') r.stop()
    else res()
  })
  const blob = new Blob(chunks, { type: mime })
  chunks = []
  releaseMic()
  if (!blob.size) {
    dictation.value = null
    return ''
  }
  dictation.value = { state: 'transcribing', startedAt: dictation.value?.startedAt ?? Date.now() }
  try {
    const res = await gwFetch(withProfile('/api/audio/transcribe'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data_url: await blobToDataUrl(blob), mime_type: mime })
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(body.detail || `HTTP ${res.status}`)
    const text = String(body.transcript || '').trim()
    if (!text) showToast('Didn\'t catch that, try again')
    return text
  } catch (err) {
    showToast(`Transcription failed: ${(err as Error).message}`)
    return ''
  } finally {
    dictation.value = null
  }
}


export async function refreshProfiles() {
  try {
    const r = await gateway.rpc('profiles.list', {})
    const list = (r.profiles || []) as any[]
    profiles.value = list
      .map(p => {
        const name = String(p.name ?? p.id ?? p.profile ?? '')
        return {
          name,
          label: String(p.display_name || p.label || name),
          isDefault: !!(p.is_default ?? p.default ?? name === 'default')
        }
      })
      .filter(p => p.name)
  } catch {
    /* older gateway: switcher just shows the current profile */
  }
}

export function switchProfile(name: string | null) {
  profileSheetOpen.value = false
  const target = name && name !== 'default' ? name : null
  if (target === profile.value) return
  stopSpeaking()
  newChat()
  batch(() => {
    profile.value = target
    ++treeSeq
    projects.value = []
    capabilities.value = {}
    sessions.value = []
    liveStatus.value = {}
    sessionsLoaded.value = false
    searchResults.value = null
    searchQuery.value = ''
    approvalMode.value = null
    defaultModel.value = null
  })
  try {
    if (target) localStorage.setItem('hm.profile', target)
    else localStorage.removeItem('hm.profile')
  } catch {
    /* ignore */
  }
  gateway.redial()
}

// ---- read aloud -------------------------------------------------------------------------------
// Ladder (mirrors desktop lib/voice-playback.ts): the gateway's /api/audio/speak-stream socket cuts the
// text into sentences and streams int16 PCM per sentence, so speech starts in ~1-2 s instead of after
// the whole reply is synthesized (a long reply took 15-48 s on POST /api/audio/speak and looked like a
// dead button). The POST stays as the fallback. Audio is unlocked synchronously inside the tap: an
// AudioContext resumed there stays running for every later chunk, which is what mobile browsers need.
export const speaking = signal<{ key: string; state: 'preparing' | 'playing' } | null>(null)
let ctx: AudioContext | null = null
let audio: HTMLAudioElement | null = null
let speakSeq = 0
let liveWs: WebSocket | null = null
let sources: AudioBufferSourceNode[] = []
let drainTimer = 0
const FIRST_AUDIO_MS = 20_000 // no PCM by then: give up on the stream and use the POST

/** 0.1 s of real silence (800 unsigned 8-bit samples at 8 kHz) for the <audio> element unlock. */
function silentWav(): string {
  const n = 800
  const b = new Uint8Array(44 + n)
  const v = new DataView(b.buffer)
  const str = (o: number, s: string) => [...s].forEach((c, i) => (b[o + i] = c.charCodeAt(0)))
  str(0, 'RIFF'); v.setUint32(4, 36 + n, true); str(8, 'WAVE'); str(12, 'fmt ')
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true)
  v.setUint32(24, 8000, true); v.setUint32(28, 8000, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true)
  str(36, 'data'); v.setUint32(40, n, true); b.fill(128, 44)
  let bin = ''
  b.forEach(x => (bin += String.fromCharCode(x)))
  return 'data:audio/wav;base64,' + btoa(bin)
}
let silence: string | null = null

/** Must run synchronously inside the tap handler (before any await). */
function unlockAudio() {
  const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (Ctor) {
    try {
      ctx ??= new Ctor()
      if (ctx.state !== 'running') void ctx.resume().catch(() => {})
      const b = ctx.createBuffer(1, 1, 22050)
      const s = ctx.createBufferSource()
      s.buffer = b
      s.connect(ctx.destination)
      s.start(0)
    } catch {
      ctx = null
    }
  }
  audio ??= new Audio()
  audio.src = silence ??= silentWav()
  void audio.play().catch(() => {})
}

export function stopSpeaking() {
  speakSeq++
  if (liveWs) {
    try {
      if (liveWs.readyState === WebSocket.OPEN) liveWs.send(JSON.stringify({ stop: true }))
      liveWs.close()
    } catch {
      /* already closed */
    }
    liveWs = null
  }
  for (const s of sources.splice(0)) {
    try {
      s.stop()
    } catch {
      /* not started */
    }
  }
  window.clearTimeout(drainTimer)
  if (audio) {
    audio.onended = audio.onerror = null
    audio.pause()
    audio.removeAttribute('src')
    audio.load()
  }
  speaking.value = null
}

export async function speak(key: string, text: string) {
  if (speaking.value?.key === key) {
    stopSpeaking()
    return
  }
  stopSpeaking()
  const spoken = sanitizeTextForSpeech(text)
  if (!spoken) {
    showToast('Nothing to read aloud')
    return
  }
  unlockAudio() // inside the tap, before the first await
  const mine = ++speakSeq
  speaking.value = { key, state: 'preparing' }
  try {
    const outcome = await speakStream(mine, key, spoken)
    if (mine !== speakSeq || outcome === 'done') return
    await speakPost(mine, key, spoken)
  } catch (err) {
    if (mine !== speakSeq) return
    speaking.value = null
    showToast(`Read aloud failed: ${(err as Error).message}`)
  }
}

function speakStream(mine: number, key: string, text: string): Promise<'done' | 'fallback'> {
  const c = ctx
  if (!c) return Promise.resolve('fallback')
  return (async () => {
    let ticket: string
    try {
      const res = await gwFetch(withProfile('/api/webapp/socket-ticket?socket=speak-stream'), { method: 'POST' })
      if (!res.ok) return 'fallback'
      ticket = (await res.json()).ticket
    } catch {
      return 'fallback'
    }
    if (mine !== speakSeq) return 'done'
    return new Promise<'done' | 'fallback'>(resolve => {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws'
      const q = profile.value ? `?profile=${encodeURIComponent(profile.value)}` : ''
      // Ticket as a subprotocol (like /api/ws), never in the URL, so it stays out of access logs.
      const ws = new WebSocket(`${proto}://${location.host}/api/audio/speak-stream${q}`, [
        'hermes-gateway-v1',
        'hermes-gateway-ticket.' + ticket
      ])
      ws.binaryType = 'arraybuffer'
      liveWs = ws
      let rate = 24_000
      let nextAt = 0
      let carry: Uint8Array | null = null
      let started = false
      let settled = false
      const firstAudio = window.setTimeout(() => settle('fallback'), FIRST_AUDIO_MS)
      const settle = (v: 'done' | 'fallback') => {
        if (settled) return
        settled = true
        window.clearTimeout(firstAudio)
        if (liveWs === ws) liveWs = null
        try {
          ws.close()
        } catch {
          /* closed */
        }
        resolve(v)
      }
      const drain = () => {
        const ms = Math.max(0, nextAt - c.currentTime) * 1000
        window.clearTimeout(drainTimer)
        drainTimer = window.setTimeout(() => {
          if (mine === speakSeq) {
            sources = []
            speaking.value = null
          }
        }, ms + 150)
      }
      const schedule = (data: ArrayBuffer) => {
        let bytes = new Uint8Array(data)
        if (carry) {
          const j = new Uint8Array(carry.length + bytes.length)
          j.set(carry)
          j.set(bytes, carry.length)
          bytes = j
          carry = null
        }
        const usable = bytes.length - (bytes.length % 2)
        if (bytes.length !== usable) carry = bytes.slice(usable)
        if (!usable) return
        const pcm = new Int16Array(bytes.slice(0, usable).buffer)
        const buf = c.createBuffer(1, pcm.length, rate)
        const ch = buf.getChannelData(0)
        for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 32768
        const src = c.createBufferSource()
        src.buffer = buf
        src.connect(c.destination)
        const at = Math.max(c.currentTime + 0.05, nextAt)
        src.start(at)
        nextAt = at + buf.duration
        sources.push(src)
        src.onended = () => (sources = sources.filter(s => s !== src))
        if (!started) {
          started = true
          window.clearTimeout(firstAudio)
          if (c.state !== 'running') void c.resume().catch(() => {})
          speaking.value = { key, state: 'playing' }
          // The context should be running: it was resumed inside the tap. If the browser still holds it
          // suspended, say so instead of buffering silence (the original "nothing happens" failure).
          window.setTimeout(() => {
            if (mine === speakSeq && c.state !== 'running') {
              stopSpeaking()
              showToast('The browser blocked audio. Tap the speaker again.')
            }
          }, 1500)
        }
      }
      ws.onopen = () => ws.send(JSON.stringify({ text, done: true }))
      ws.onmessage = e => {
        if (mine !== speakSeq) return settle('done')
        if (typeof e.data !== 'string') return schedule(e.data as ArrayBuffer)
        let f: { type?: string; sample_rate?: number }
        try {
          f = JSON.parse(e.data)
        } catch {
          return
        }
        if (f.type === 'start') rate = f.sample_rate || 24_000
        else if (f.type === 'end') {
          drain()
          settle('done')
        } else if (f.type === 'fallback') settle(started ? 'done' : 'fallback')
      }
      ws.onclose = () => {
        if (settled) return
        if (started) {
          drain()
          settle('done')
        } else settle('fallback')
      }
    })
  })()
}

async function speakPost(mine: number, key: string, text: string) {
  const res = await gwFetch(withProfile('/api/audio/speak'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text })
  })
  if (!res.ok) {
    const detail = await res.json().catch(() => ({}))
    throw new Error(detail.detail || `HTTP ${res.status}`)
  }
  const body = await res.json()
  if (mine !== speakSeq) return
  audio ??= new Audio()
  const el = audio
  await new Promise<void>((resolve, reject) => {
    el.onended = () => {
      if (mine === speakSeq) speaking.value = null
      resolve()
    }
    el.onerror = () => reject(new Error('this browser could not play the audio'))
    el.src = body.data_url
    el.play().then(() => {
      if (mine === speakSeq) speaking.value = { key, state: 'playing' }
    }, reject)
  })
}

// ---- gateway wiring ---------------------------------------------------------------------------
function onEvent(e: GwEvent) {
  const p = e.payload || {}
  if (drawerOpen.value && (e.type === 'projects.changed' || e.type === 'sessions.changed')) {
    clearTimeout(treeTimer)
    treeTimer = window.setTimeout(() => { if (drawerOpen.value) void refreshProjects() }, 500)
  }
  if (e.type === 'sessions.changed') {
    refreshSessionsSoon()
    void refreshLiveStatus()
    return
  }
  if (!e.session_id || e.session_id !== liveId.value) return
  switch (e.type) {
    case 'message.start':
      if (!live.value) { remoteTurn = true; syncThread() }
      running.value = true
      if (!live.value) live.value = { buf: '', tools: [], thinking: true }
      break
    case 'reasoning.delta':
    case 'thinking.delta':
      if (live.value && !live.value.thinking) live.value = { ...live.value, thinking: true }
      break
    case 'message.delta': {
      if (p.text == null) break
      const t = live.value || { buf: '', tools: [], thinking: false }
      const text = String(p.text)
      const off = typeof p.offset === 'number' ? p.offset - (t.base || 0) : t.buf.length
      if (off < 0) break // text from before a steer: already sealed into rows
      const buf = off >= t.buf.length ? t.buf + text : t.buf.slice(0, off) + text + t.buf.slice(off + text.length)
      live.value = { ...t, buf, thinking: false }
      running.value = true
      break
    }
    case 'tool.start': {
      const t = live.value || { buf: '', tools: [], thinking: false }
      live.value = { ...t, thinking: false, tools: [...t.tools, { name: String(p.name || 'tool'), context: p.context || undefined, done: false, pos: t.buf.length }] }
      break
    }
    case 'tool.complete': {
      const t = live.value
      if (!t) break
      const idx = t.tools.findIndex(x => !x.done && (!p.name || x.name === p.name))
      if (idx < 0) break
      const tools = t.tools.slice()
      tools[idx] = { ...tools[idx], done: true, error: !!p.is_error }
      live.value = { ...t, tools }
      break
    }
    case 'session.usage':
      takeUsage(p)
      break
    case 'message.complete': {
      takeUsage(p)
      const t = live.value
      // After a steer the full text would repeat the sealed part: the deltas already carried it.
      if (t && !t.buf.trim() && p.text && !t.base) live.value = { ...t, buf: String(p.text) }
      else if (!t && p.text) live.value = { buf: String(p.text), tools: [], thinking: false }
      finalizeLive()
      break
    }
    case 'error': {
      const msg = String(p.message || p.error || 'Something went wrong')
      finalizeLive()
      rows.value = [...rows.value, { kind: 'assistant', key: k('e'), text: msg, error: true }]
      break
    }
    case 'session.info': {
      takeUsage(p)
      takeModel(p)
      if (typeof p.approval_mode === 'string') approvalMode.value = normalizeMode(p.approval_mode)
      if (p.execution_generation != null) generation = p.execution_generation
      if (p.revision != null) revision = p.revision
      if (p.running === false) {
        finalizeLive()
        running.value = false
        if (remoteTurn) syncThread(0)
        questions.value = []
        refreshSessionsSoon()
      } else if (p.running === true) {
        running.value = true
      }
      break
    }
    case 'clarify.request':
    case 'approval.request':
      offerPrompt(p, e.type.split('.')[0])
      break
    case 'connection.request':
      offer({ kind: 'connection', id: p.op_id, params: p })
      break
    case 'connection.update':
      if (p.settled) settle(p.op_id)
      break
    case 'approval.cancelled':
      for (const ask of questions.value) {
        if (ask.kind === 'approval' && (!p.request_ids?.length || p.request_ids.includes(ask.params?.request_id ?? ask.id))) settle(ask.id)
      }
      break
    case 'approval.settled':
    case 'clarify.settled':
    case 'request.cancel':
      settle(p.prompt_id ?? p.id)
      break
    case 'session.updated': {
      // Outcome of a pick queued mid-turn, published when the turn settles.
      if (p.operation && p.operation !== 'model') break
      if (p.status === 'confirmation_required' && p.confirm && p.payload?.model) {
        const queued = pendingModel.value
        pendingModel.value = null
        modelConfirm.value = {
          choice: { reasoning:p.payload.reasoning ?? queued?.reasoning, model: String(p.payload.model), provider: String(p.payload.provider || '') },
          token: String(p.confirm),
          message: String(p.confirm_message || 'This switch needs confirmation.')
        }
      } else if (p.status === 'refused' && p.target_model) {
        pendingModel.value = null
        takeModel(p)
        showToast(`Couldn't switch to ${modelLabel({ model: String(p.target_model), provider: '' })}: ${p.reason || 'refused'}`)
      }
      break
    }
  }
}

function onRequest(r: ServerRequest) {
  if (r.session_id && r.session_id !== liveId.value) return
  offer({ kind: r.method, id: r.id, params: r.params })
}

// ---- clarify (the agent's multiple-choice / open questions) ------------------------------------
// Wire: server request `clarify {questions:[{qid, question, choices?, multi_select?}], answers?}`,
// answered with one response frame `{answers: {qid: value | null}, outcome}` (null = skipped; a
// multi-select value is a JSON array string). No answers + outcome 'cancelled' = skip all.
// Contract: tui_gateway/contracts/server_requests.py ClarifyRequestParams / ClarifyResult.
export interface ClarifyQuestion {
  qid: string
  question: string
  choices: string[]
  multi: boolean
}

export const RECOMMENDED = '(Recommended)'

export function clarifyQuestions(params: any): ClarifyQuestion[] {
  const qs = Array.isArray(params?.questions) ? params.questions : []
  return qs
    .filter((q: any) => q && typeof q.qid === 'string' && typeof q.question === 'string')
    .map((q: any) => {
      const choices = Array.isArray(q.choices) ? q.choices.filter((c: unknown) => typeof c === 'string' && c.trim()) : []
      return { qid: q.qid, question: q.question, choices, multi: q.multi_select === true && choices.length > 0 }
    })
}

async function replyTo(ask: Ask, result: object, field: object) {
  if (answering.value || !liveId.value || pendingAsk.value !== ask) return
  answering.value = true
  const epoch = openSeq
  try {
    if (ask.canonical) {
      const response = await gateway.rpc(`${ask.kind}.respond`, {
        session_id: liveId.value, prompt_id: ask.id, execution_generation: ask.params.execution_generation, ...field
      })
      if (!['resolved', 'already_resolved'].includes(response?.status)) throw Error()
      if (response.status === 'already_resolved') showToast('Already answered on another device.')
    } else if (!gateway.respond(ask.id, result)) throw Error()
    if (epoch === openSeq) settle(ask.id)
  } catch {
    if (epoch === openSeq) showToast('Could not confirm your answer. Check the chat and try again.')
  } finally { answering.value = false }
}

export function answerClarify(answers: Record<string, string | null> | null) {
  const ask = pendingAsk.value
  if (!ask || ask.kind !== 'clarify') return
  const result = answers ? { answers, outcome: 'submitted' } : { outcome: 'cancelled' }
  const key = clarifyQuestions(ask.params)[0]?.qid
  return replyTo(ask, result, { answer: answers?.[key] ?? '' })
}

export function answerApproval(choice: string) {
  const ask = pendingAsk.value
  if (ask?.kind !== 'approval' || !ask.params?.choices?.includes(choice)) return
  return replyTo(ask, { choice }, { choice })
}

export function boot() {
  void loadModelChoices()
  gateway.onEvent(onEvent)
  gateway.onRequest(onRequest)
  gateway.onReady(reconnect => {
    void refreshSessions()
    void refreshLiveStatus()
    scheduleStatusPoll()
    if (drawerOpen.value) void refreshProjects()
    void refreshProfiles()
    void refreshApprovalMode()
    void refreshCompactAt()
    void refreshDefaultModel()
    const id = currentId.value
    if (reconnect && id) {
      // Re-attach and re-sync after the phone dropped the socket.
      liveId.value = null
      void openSession(id)
    }
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      syncThread()
      void refreshLiveStatus()
      refreshSessionsSoon()
    }
    scheduleStatusPoll()
  })
  // Opening the list should show fresh state immediately, then poll faster while it's open.
  drawerOpen.subscribe(open => {
    if (open) { void refreshLiveStatus(); void refreshProjects() }
    scheduleStatusPoll()
  })
  const initial = decodeURIComponent(location.hash.slice(1))
  if (initial) void openSession(initial)
  gateway.start()
}

export { RpcError }