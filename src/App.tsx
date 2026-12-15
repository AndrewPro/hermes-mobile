import { signal, useComputed, useSignal, useSignalEffect } from '@preact/signals'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { authLost, connState, goToLogin, gwFetch, signOut, withProfile, handoffs } from './gateway'
import { UsageButton } from './SubscriptionUsage'
import { renderMarkdown } from './markdown'
import {
  projects, startInProject, moreChats, thinkingOptions, effort, effortName,
  answerClarify,
  answerApproval,
  answering,
  clarifyQuestions,
  RECOMMENDED,
  type ClarifyQuestion,
  attention,
  dotState,
  type DotState,
  addFiles,
  approvalMode,
  approvalSheetOpen,
  attachments,
  currentModel,
  isCurrentChoice,
  modelChoices,
  type ModelChoice,
  modelBusy,
  modelConfirm,
  modelLabel,
  modelSheetOpen,
  pendingModel,
  pickModel,
  compactAt,
  contextUse,
  cacheWarmUntil,
  cancelDictation,
  dictation,
  finishDictation,
  startDictation,
  currentId,
  currentTitle,
  deleteSession,
  drawerOpen,
  live,
  liveId,
  liveToRows,
  loadingThread,
  newChat,
  openSession,
  pendingAsk,
  profile,
  profiles,
  profileSheetOpen,
  queuedRows,
  removeAttachment,
  renameSession,
  rows,
  runSearch,
  running,
  searchQuery,
  searchResults,
  send,
  sessions,
  setApprovalMode,
  sessionsLoaded,
  setPinned,
  speak,
  speaking,
  stop,
  switchProfile,
  toast,
  type ApprovalMode,
  type Row,
  type SessionRow,
  type ToolItem
} from './store'

// ---- icons (inline, stroke-based) ------------------------------------------------------------
const I = {
  menu: <path d="M3 8h18M3 16h11" />,
  more: <path d="M12 5h.01M12 12h.01M12 19h.01" stroke-width="3.3" />,
  edit: (
    <>
      <path d="M11 5H6a3 3 0 0 0-3 3v10a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3v-5" />
      <path d="m10 14 1-4 7.5-7.5a2.1 2.1 0 0 1 3 3L14 13Z" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  up: <path d="M12 19V5M5 12l7-7 7 7" />,
  stop: <rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" stroke="none" />,
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </>
  ),
  x: <path d="M6 6l12 12M18 6 6 18" />,
  pin: <path d="M9 4h6l-1 6 4 3v2H6v-2l4-3-1-6Zm3 11v6" />,
  trash: <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />,
  chev: <path d="m9 6 6 6-6 6" />,
  down: <path d="M12 5v14M5 12l7 7 7-7" />,
  file: <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Zm0 0v5h5" />,
  clip: <path d="m20 11.5-8.2 8.2a5 5 0 0 1-7.1-7.1l8.6-8.6a3.4 3.4 0 0 1 4.8 4.8l-8.6 8.6a1.7 1.7 0 0 1-2.4-2.4l7.9-7.9" />,
  speaker: (
    <>
      <path d="M11 5 6 9H3v6h3l5 4Z" />
      <path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" />
    </>
  ),
  copy: (
    <>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15V6a2 2 0 0 1 2-2h9" />
    </>
  ),
  check: <path d="m5 12 5 5 9-10" />,
  square: <rect x="7" y="7" width="10" height="10" rx="1.5" />,
  caret: <path d="m7 10 5 5 5-5" />,
  zap: <path d="M13 2 4 14h7l-1 8 9-12h-7Z" />,
  cpu: <path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3M7 6h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1ZM10 10h4v4h-4Z" />,
  flame: <path d="M12 22c4 0 7-3 7-7 0-4.5-4-7.5-5-11-2.5 2-3.5 4.5-3 7-1.2-.6-2-1.8-2.2-3C6.5 10 5 12.5 5 15c0 4 3 7 7 7Z" />,
  snow: <path d="M12 2v20M4.9 6.5l14.2 11M4.9 17.5l14.2-11M9 4l3 3 3-3M9 20l3-3 3 3" />,
  mic: (
    <>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
    </>
  ),
  logout: <path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 16l-4-4 4-4M6 12h10" />,
  tool: <path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4Z" />
}

function Icon({ name, size = 22 }: { name: keyof typeof I; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      {I[name]}
    </svg>
  )
}

// ---- profiles ---------------------------------------------------------------------------------
/** Cream monogram: warm paper disc, serif initial in terracotta, hairline ring (styles: .avatar). */
function Avatar({ name, size = 28 }: { name: string; size?: number }) {
  return (
    <span class="avatar" style={{ width: `${size}px`, minWidth: `${size}px`, height: `${size}px`, fontSize: `${Math.round(size * 0.52)}px` }} aria-hidden="true">
      {name.slice(0, 1).toUpperCase()}
    </span>
  )
}

function ProfileSheet({ onChat }: { onChat: (s: SessionRow) => void }) {
  if (!profileSheetOpen.value) return null
  const active = sessions.value.find(s => s.id === currentId.value)
    ?? projects.value.flatMap(p => p.chats).find(s => s.id === currentId.value)
  const current = profile.value || 'default'
  const list = profiles.value.length ? profiles.value : [{ name: current, label: current, isDefault: current === 'default' }]
  return (
    <div class="sheet-wrap" onClick={() => (profileSheetOpen.value = false)}>
      <div class="sheet" onClick={e => e.stopPropagation()} role="dialog" aria-label="More options">
        <div class="grabber" />
        {active && <button class="sheet-btn" onClick={() => {
          profileSheetOpen.value = false
          onChat(active)
        }}><Icon name="edit" size={20} /> Chat actions</button>}
        <div class="sheet-title">Switch profile</div>
        <div class="profile-list">
          {list.map(p => (
            <button key={p.name} class={'sheet-btn profile' + (p.name === current ? ' current' : '')} onClick={() => switchProfile(p.isDefault ? null : p.name)}>
              <Avatar name={p.name} />
              <span class="p-name">{p.label}</span>
              {p.name === current ? <Icon name="check" size={20} /> : null}
            </button>
          ))}
        </div>
        <button class="sheet-btn sign-out" onClick={() => signOut()}><Icon name="logout" size={20} /> Sign out</button>
      </div>
    </div>
  )
}

// ---- top bar ----------------------------------------------------------------------------------
function TopBar() {
  return (
    <header class="top">
      <button
        class="icon-btn menu-btn"
        aria-label={attention.value ? `Open chats · ${attention.value.count} ${DOT_LABEL[attention.value.state].toLowerCase()}` : 'Open chats'}
        onClick={() => (drawerOpen.value = true)}
      >
        <Icon name="menu" />
        {attention.value ? <span class={'menu-badge ' + attention.value.state} /> : null}
      </button>
      <div class="top-title">
        <span class="t1">{currentTitle.value}</span>
      </div>
      <UsageButton />
      <div class="top-actions">
        <button class="icon-btn" aria-label="New chat" onClick={newChat}>
          <Icon name="edit" />
        </button>
        <button class="icon-btn" aria-label="More options" aria-haspopup="dialog" onClick={() => (profileSheetOpen.value = true)}>
          <Icon name="more" />
        </button>
      </div>
    </header>
  )
}

function Banner() {
  if (authLost.value)
    return (
      <button class="banner" onClick={goToLogin}>
        Signed out · tap to sign in
      </button>
    )
  if (connState.value === 'offline') return <div class="banner subtle">Reconnecting…</div>
  return null
}

// ---- drawer -----------------------------------------------------------------------------------
function dayBucket(ts: number): string {
  if (!ts) return 'Older'
  const d = new Date(ts * 1000)
  const now = new Date()
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const t = d.getTime()
  if (t >= start) return 'Today'
  if (t >= start - 86400000) return 'Yesterday'
  if (t >= start - 7 * 86400000) return 'Previous 7 days'
  if (t >= start - 30 * 86400000) return 'Previous 30 days'
  return 'Older'
}

function groupSessions(list: SessionRow[]): Array<[string, SessionRow[]]> {
  const groups = new Map<string, SessionRow[]>()
  const pinned = list.filter(s => s.pinned)
  if (pinned.length) groups.set('Pinned', pinned)
  for (const s of list) {
    if (s.pinned) continue
    const b = dayBucket(s.lastActive)
    if (!groups.has(b)) groups.set(b, [])
    groups.get(b)!.push(s)
  }
  return [...groups]
}

const DOT_LABEL: Record<DotState, string> = {
  'needs-input': 'Needs you',
  working: 'Running',
  unread: 'New reply',
  idle: ''
}

function StatusDot({ state }: { state: DotState }) {
  return <span class={'sdot ' + state} aria-hidden="true" />
}

function SessionItem({ s, onLong }: { s: SessionRow; onLong: (s: SessionRow) => void }) {
  const state = dotState(s)
  const timer = useRef(0)
  const fired = useRef(false)
  const startXY = useRef<[number, number]>([0, 0])
  const active = currentId.value === s.id
  return (
    <button
      class={'s-item' + (active ? ' active' : '')}
      onTouchStart={e => {
        fired.current = false
        startXY.current = [e.touches[0].clientX, e.touches[0].clientY]
        timer.current = window.setTimeout(() => {
          fired.current = true
          navigator.vibrate?.(10)
          onLong(s)
        }, 480)
      }}
      onTouchMove={e => {
        const [x, y] = startXY.current
        if (Math.abs(e.touches[0].clientX - x) > 8 || Math.abs(e.touches[0].clientY - y) > 8) clearTimeout(timer.current)
      }}
      onTouchEnd={e => {
        clearTimeout(timer.current)
        // Swallow the synthetic click after a long-press so it can't land on the sheet's backdrop.
        if (fired.current && e.cancelable) e.preventDefault()
      }}
      onContextMenu={e => {
        e.preventDefault()
        if (!fired.current) onLong(s)
      }}
      onClick={() => {
        if (fired.current) return
        void openSession(s.id)
      }}
    >
      <span class="s-line">
        <StatusDot state={state} />
        <span class={'s-title' + (state !== 'idle' ? ' live' : '')}>{s.title}</span>
        {state !== 'idle' ? <span class={'s-state ' + state}>{DOT_LABEL[state]}</span> : null}
      </span>
      {s.snippet ? <span class="s-snip">{s.snippet.replace(/<\/?[^>]+>/g, '').replace(/>>>|<<</g, '')}</span> : null}
    </button>
  )
}

function ProjectList({onLong}: {onLong:(s:SessionRow)=>void}) {
  const [visible, setVisible] = useState(true)
  const [expanded, setExpanded] = useState('')
  if (!projects.value.length) return null
  const recent = new Map(sessions.value.map(s => [s.id,s]))
  return <section class="project-list">
    <button class="project-heading" aria-expanded={visible} onClick={() => setVisible(!visible)}>Projects <span aria-hidden="true">{visible ? '⌄' : '›'}</span></button>
    {visible && projects.value.map(p => {
      const open = expanded === p.id
      return <div key={p.id}>
        <button class="project-toggle" aria-label={p.label} aria-expanded={open} onClick={() => { setExpanded(open ? '' : p.id); if (!open) void moreChats(p, true) }}>
          <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M3 6a2 2 0 0 1 2-2h5l3 3h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>
          <span>{p.label}</span><span aria-hidden="true">{open ? '⌄' : '›'}</span>
        </button>
        {open && <div class="project-chats">
          {(!p.isAuto || p.path) && <button class="project-action" aria-label={`New chat in ${p.label}`} onClick={() => startInProject(p)}>＋ New chat</button>}
          {p.chats.map(s => <SessionItem key={s.id} s={recent.get(s.id) ?? s} onLong={onLong} />)}
          {p.cursor && <button class="project-action" onClick={() => void moreChats(p)}>Older chats</button>}
        </div>}
      </div>
    })}
  </section>
}

function Drawer({ onLong }: { onLong: (s: SessionRow) => void }) {
  const list = searchResults.value ?? sessions.value
  const groups = searchResults.value ? ([['Results', list]] as Array<[string, SessionRow[]]>) : groupSessions(list)
  return (
    <nav class="drawer-inner" aria-label="Chats">
      <div class="d-head">
        <label class="search">
          <Icon name="search" size={18} />
          <input
            type="search"
            placeholder="Search"
            value={searchQuery.value}
            onInput={e => void runSearch((e.target as HTMLInputElement).value)}
            enterKeyHint="search"
          />
          {searchQuery.value ? (
            <button class="clear" aria-label="Clear search" onClick={() => void runSearch('')}>
              <Icon name="x" size={16} />
            </button>
          ) : null}
        </label>
        <button class="icon-btn" aria-label="New chat" onClick={newChat}>
          <Icon name="edit" />
        </button>
      </div>
      <div class="d-list">
        {!sessionsLoaded.value ? <div class="d-empty">Loading…</div> : null}
        {sessionsLoaded.value && !list.length ? <div class="d-empty">{searchResults.value ? 'No matches' : 'No chats yet'}</div> : null}
        {!searchQuery.value && <ProjectList onLong={onLong} />}
        {groups.map(([label, items]) => (
          <section key={label}>
            <h3>{label}</h3>
            {items.map(s => (
              <SessionItem key={s.id} s={s} onLong={onLong} />
            ))}
          </section>
        ))}
      </div>
    </nav>
  )
}

/** Drawer that follows the finger: swipe right anywhere on the chat to open, left to close. */
function useDrawerGesture(shell: { current: HTMLDivElement | null }, panel: { current: HTMLDivElement | null }) {
  useEffect(() => {
    const el = shell.current
    const drawer = panel.current
    if (!el || !drawer) return
    let sx = 0,
      sy = 0,
      st = 0,
      dragging = false,
      decided = false,
      startOpen = false,
      dx = 0
    const width = () => drawer.getBoundingClientRect().width || 320
    const setPos = (x: number) => {
      el.style.setProperty('--drag', String(Math.max(0, Math.min(1, x / width()))))
    }
    const down = (e: TouchEvent) => {
      const t = e.target as HTMLElement
      if (t.closest('pre, .table, textarea, input, .sheet, .att-row')) return
      sx = e.touches[0].clientX
      sy = e.touches[0].clientY
      st = performance.now()
      startOpen = drawerOpen.value
      decided = false
      dragging = false
      dx = 0
    }
    const move = (e: TouchEvent) => {
      if (!sx && !sy) return
      const x = e.touches[0].clientX - sx
      const y = e.touches[0].clientY - sy
      if (!decided) {
        if (Math.abs(x) < 10 && Math.abs(y) < 10) return
        decided = true
        dragging = Math.abs(x) > Math.abs(y) * 1.4 && (startOpen ? x < 0 : x > 0)
        if (dragging) el.classList.add('dragging')
      }
      if (!dragging) return
      e.preventDefault()
      dx = x
      setPos(startOpen ? width() + x : x)
    }
    const up = () => {
      if (dragging) {
        const v = dx / Math.max(1, performance.now() - st)
        const w = width()
        const open = startOpen ? !(dx < -w / 3 || v < -0.4) : dx > w / 3 || v > 0.4
        el.classList.remove('dragging')
        el.style.removeProperty('--drag')
        drawerOpen.value = open
      }
      sx = sy = 0
      dragging = false
    }
    el.addEventListener('touchstart', down, { passive: true })
    el.addEventListener('touchmove', move, { passive: false })
    el.addEventListener('touchend', up)
    el.addEventListener('touchcancel', up)
    return () => {
      el.removeEventListener('touchstart', down)
      el.removeEventListener('touchmove', move)
      el.removeEventListener('touchend', up)
      el.removeEventListener('touchcancel', up)
    }
  }, [])
}

// ---- long-press sheet -------------------------------------------------------------------------
function Sheet({ s, onClose }: { s: SessionRow; onClose: () => void }) {
  const mode = useSignal<'menu' | 'rename' | 'delete'>('menu')
  const name = useSignal(s.title)
  const input = useRef<HTMLInputElement>(null)
  const openedAt = useRef(Date.now())
  const close = () => {
    if (Date.now() - openedAt.current > 500) onClose()
  }
  useEffect(() => {
    if (mode.value === 'rename') input.current?.select()
  }, [mode.value])
  return (
    <div class="sheet-wrap" onClick={close}>
      <div class="sheet" onClick={e => e.stopPropagation()} role="dialog" aria-label="Chat options">
        <div class="grabber" />
        <div class="sheet-title">{s.title}</div>
        {mode.value === 'menu' ? (
          <>
            <button class="sheet-btn" onClick={() => (mode.value = 'rename')}>
              <Icon name="edit" size={20} /> Rename
            </button>
            <button
              class="sheet-btn"
              onClick={() => {
                void setPinned(s.id, !s.pinned)
                onClose()
              }}
            >
              <Icon name="pin" size={20} /> {s.pinned ? 'Unpin' : 'Pin'}
            </button>
            <button class="sheet-btn danger" onClick={() => (mode.value = 'delete')}>
              <Icon name="trash" size={20} /> Delete
            </button>
          </>
        ) : null}
        {mode.value === 'rename' ? (
          <form
            class="rename"
            onSubmit={e => {
              e.preventDefault()
              void renameSession(s.id, name.value)
              onClose()
            }}
          >
            <input ref={input} value={name.value} onInput={e => (name.value = (e.target as HTMLInputElement).value)} enterKeyHint="done" />
            <button class="pill-btn" type="submit">
              Save
            </button>
          </form>
        ) : null}
        {mode.value === 'delete' ? (
          <>
            <p class="sheet-note">Delete this chat for good? This also removes it from the desktop app.</p>
            <button
              class="sheet-btn danger solid"
              onClick={() => {
                void deleteSession(s.id)
                onClose()
              }}
            >
              Delete chat
            </button>
            <button class="sheet-btn" onClick={() => (mode.value = 'menu')}>
              Cancel
            </button>
          </>
        ) : null}
      </div>
    </div>
  )
}

// ---- thread -----------------------------------------------------------------------------------
function prettyTool(name: string): string {
  return name.replace(/^mcp__/, '').replace(/__/g, ' · ').replace(/_/g, ' ')
}

function Tools({ items }: { items: ToolItem[] }) {
  const open = useSignal(false)
  const busy = items.some(t => !t.done)
  const errs = items.filter(t => t.error).length
  const label = busy
    ? `${prettyTool(items.find(t => !t.done)!.name)}…`
    : `Used ${items.length} tool${items.length === 1 ? '' : 's'}${errs ? ` · ${errs} failed` : ''}`
  return (
    <div class={'tools' + (open.value ? ' open' : '')}>
      <button class="tools-h" onClick={() => (open.value = !open.value)} aria-expanded={open.value}>
        <span class={busy ? 'spin' : ''}>
          <Icon name="tool" size={15} />
        </span>
        <span class={busy ? 'shimmer' : ''}>{label}</span>
        <Icon name="chev" size={15} />
      </button>
      {open.value ? (
        <ul>
          {items.map((t, i) => (
            <li key={i} class={t.error ? 'err' : ''}>
              <b>{prettyTool(t.name)}</b>
              {t.context ? <span>{t.context}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

function Actions({ id, text }: { id: string; text: string }) {
  const copied = useSignal(false)
  const sp = speaking.value?.key === id ? speaking.value.state : null
  return (
    <div class="actions">
      <button
        class="act"
        aria-label="Copy reply"
        onClick={() =>
          void navigator.clipboard?.writeText(text).then(() => {
            copied.value = true
            setTimeout(() => (copied.value = false), 1500)
          })
        }
      >
        <Icon name={copied.value ? 'check' : 'copy'} size={18} />
      </button>
      <button class={'act' + (sp ? ' on' : '')} aria-label={sp ? 'Stop reading' : 'Read aloud'} onClick={() => void speak(id, text)}>
        {sp === 'preparing' ? <span class="act-spin" /> : <Icon name={sp ? 'square' : 'speaker'} size={18} />}
      </button>
    </div>
  )
}

/** Key of the last assistant row of each finished turn → that turn's full reply text. */
function turnEnds(list: Row[]): Map<string, string> {
  const out = new Map<string, string>()
  let texts: string[] = []
  let lastKey: string | null = null
  const close = () => {
    if (lastKey && texts.length) out.set(lastKey, texts.join('\n\n'))
    texts = []
    lastKey = null
  }
  for (const r of list) {
    if (r.kind === 'user') close()
    else if (r.kind === 'assistant' && !r.error) {
      texts.push(r.text)
      lastKey = r.key
    }
  }
  close()
  return out
}

const viewing = signal<{ url: string; chat: string | null } | null>(null)

function Photo({ src }: { src: string }) {
  const [url, setUrl] = useState(src.startsWith('blob:') ? src : '')
  const [failed, fail] = useState(false)
  const [retry, reload] = useState(0)
  useEffect(() => {
    if (src.startsWith('blob:')) return
    const controller = new AbortController()
    const path = withProfile('/api/fs/read-data-url?path=' + encodeURIComponent(src))
    gwFetch(path, { signal: controller.signal }).then(async response => {
      const data = response.ok && (await response.json()).dataUrl
      if (!/^data:image\/(png|jpeg|webp|gif|avif|heic|heif);base64,/i.test(data)) throw Error()
      if (!controller.signal.aborted) setUrl(data)
    }).catch(() => { if (!controller.signal.aborted) fail(true) })
    return () => controller.abort()
  }, [src, retry])
  if (failed) return <button class="photo-open" onClick={() => { fail(false); reload(retry + 1) }}>Photo unavailable · Retry</button>
  return (
    <button class="photo-open" disabled={!url} aria-label="Open photo" onClick={() => { viewing.value = { url, chat: currentId.value } }}>
      {url ? <img src={url} alt="Attached photo" onError={() => fail(true)} /> : 'Loading photo…'}
    </button>
  )
}

// Keep the full-size view mounted across transcript refreshes, independently of the thumbnail.
function PhotoViewer({ url }: { url: string }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [zoom, enlarge] = useState(false)
  useLayoutEffect(() => { dialog.current?.showModal() }, [])
  return (
    <dialog ref={dialog} class="photo-view" aria-label="Photo" onClose={() => { viewing.value = null }} onTouchStart={e => e.stopPropagation()}>
      <button class="photo-close" aria-label="Close photo" onClick={() => dialog.current?.close()}>×</button>
      <div class="photo-pan">
        <button aria-label={zoom ? 'Zoom out' : 'Zoom in'} aria-pressed={zoom} onClick={() => enlarge(!zoom)}>
          {url && <img src={url} alt="Attached photo" />}
        </button>
      </div>
    </dialog>
  )
}

function Message({ row, actions }: { row: Row; actions?: string }) {
  if (row.kind === 'user')
    return (
      <div class="msg user">
        {row.images?.length ? (
          <div class="thumbs">
            {row.images.map(src => (
              <Photo key={src} src={src} />
            ))}
          </div>
        ) : null}
        {row.files?.length ? (
          <div class="files">
            {row.files.map(f => (
              <span class="file-chip" key={f}>
                <Icon name="file" size={14} /> {f}
              </span>
            ))}
          </div>
        ) : null}
        {row.text ? <div class="bubble">{row.text}</div> : null}
      </div>
    )
  if (row.kind === 'tools') return <Tools items={row.items} />
  if (row.kind === 'notice')
    return (
      <div class="notice" role="note">
        <span class="notice-dot" aria-hidden="true" />
        <span class="notice-text">{row.text}</span>
      </div>
    )
  // Safe: renderMarkdown() runs every reply through DOMPurify before it reaches the DOM.
  return (
    <div class="bot-wrap">
      <div class={'msg bot md' + (row.error ? ' error' : '')} dangerouslySetInnerHTML={{ __html: renderMarkdown(row.text) }} />
      {actions ? <Actions id={row.key} text={actions} /> : null}
    </div>
  )
}

function Thread() {
  const scroller = useRef<HTMLDivElement>(null)
  const pinnedBottom = useRef(true)
  const showJump = useSignal(false)
  const liveRows = useComputed(() => (live.value ? liveToRows(live.value) : []))
  // While a turn streams, its finished rows belong to the open turn: no actions until it completes.
  const ends = useComputed(() => {
    const m = turnEnds(rows.value)
    if (running.value) {
      const last = [...rows.value].reverse().find(r => r.kind === 'assistant')
      if (last && rows.value[rows.value.length - 1]?.kind !== 'user') m.delete(last.key)
    }
    return m
  })

  const toBottom = (smooth = false) => {
    const el = scroller.current
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
  }
  // Stick to the bottom while streaming unless the reader scrolled up.
  useLayoutEffect(() => {
    if (pinnedBottom.current) toBottom()
  })
  useSignalEffect(() => {
    currentId.value
    pinnedBottom.current = true
    showJump.value = false
  })

  const onScroll = () => {
    const el = scroller.current!
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight
    pinnedBottom.current = gap < 80
    showJump.value = gap > 400
  }

  const onClick = (e: MouseEvent) => {
    const btn = (e.target as HTMLElement).closest('[data-copy]') as HTMLButtonElement | null
    if (!btn) return
    const code = btn.closest('.code')?.querySelector('code')?.textContent || ''
    void navigator.clipboard?.writeText(code).then(() => {
      btn.textContent = 'Copied'
      setTimeout(() => (btn.textContent = 'Copy'), 1500)
    })
  }

  const empty = !rows.value.length && !live.value && !loadingThread.value
  const t = live.value
  return (
    <main class="thread" ref={scroller} onScroll={onScroll} onClick={onClick}>
      {empty ? (
        <div class="hello">
          <div class="logo">☤</div>
          <h1>What can I help with?</h1>
        </div>
      ) : null}
      {loadingThread.value ? <div class="loading"><span class="dot" /><span class="dot" /><span class="dot" /></div> : null}
      <div class="msgs">
        {rows.value.map(r => (
          <Message key={r.key} row={r} actions={ends.value.get(r.key)} />
        ))}
        {liveRows.value.map(r => (
          <Message key={r.key} row={r} />
        ))}
        {t && t.thinking && !t.tools.some(x => !x.done) ? <div class="thinking shimmer">Thinking…</div> : null}
        {t && !t.thinking && !t.buf && !t.tools.length ? <div class="loading inline"><span class="dot" /><span class="dot" /><span class="dot" /></div> : null}
        {queuedRows.value.map(r => (
          <div class="queued" key={r.key}>
            <Message row={r} />
            <span class="queued-tag">Queued · sends after this reply</span>
          </div>
        ))}
      </div>
      {showJump.value ? (
        <button
          class="jump"
          aria-label="Scroll to latest"
          onClick={() => {
            pinnedBottom.current = true
            toBottom(true)
          }}
        >
          <Icon name="down" size={18} />
        </button>
      ) : null}
    </main>
  )
}

// ---- composer ---------------------------------------------------------------------------------
interface Pick {
  picked: string[]
  other: string
  otherOn: boolean
}

function seedPicks(qs: ClarifyQuestion[], locked: any): Record<string, Pick> {
  const out: Record<string, Pick> = {}
  for (const q of qs) {
    const prev = locked && typeof locked[q.qid] === 'string' ? (locked[q.qid] as string) : null
    let picked: string[] = []
    let other = ''
    if (prev != null) {
      let vals: string[] = [prev]
      if (q.multi) {
        try {
          const parsed = JSON.parse(prev)
          if (Array.isArray(parsed)) vals = parsed.map(String)
        } catch {
          /* a typed answer */
        }
      }
      picked = vals.filter(v => q.choices.includes(v))
      other = vals.filter(v => !q.choices.includes(v)).join(', ')
    }
    out[q.qid] = { picked, other, otherOn: !!other || !q.choices.length }
  }
  return out
}

function answerOf(q: ClarifyQuestion, p: Pick): string | null {
  const typed = p.otherOn ? p.other.trim() : ''
  if (q.multi) {
    const vals = [...p.picked, ...(typed ? [typed] : [])]
    return vals.length ? JSON.stringify(vals) : null
  }
  return typed || p.picked[0] || null
}

/** The clarify tool's question card: choices as big tap targets, "Other" free text, multi-select. */
function ClarifyCard({ id, params }: { id: string | number; params: any }) {
  const qs = clarifyQuestions(params)
  const [picks, setPicks] = useState<Record<string, Pick>>(() => seedPicks(qs, params?.answers))
  // A new request (different id) starts fresh.
  const seededFor = useRef(id)
  if (seededFor.current !== id) {
    seededFor.current = id
    setPicks(seedPicks(qs, params?.answers))
  }
  if (!qs.length) return null
  const set = (qid: string, next: Partial<Pick>) => setPicks(p => ({ ...p, [qid]: { ...p[qid], ...next } }))
  const answers = Object.fromEntries(qs.map(q => [q.qid, answerOf(q, picks[q.qid] || { picked: [], other: '', otherOn: false })]))
  const answered = Object.values(answers).filter(v => v != null).length
  return (
    <div class="clarify" role="group" aria-label="Hermes has a question">
      <div class="clarify-head">
        <span class="clarify-badge">Needs your answer</span>
        {qs.length > 1 ? <span class="clarify-count">{answered}/{qs.length} answered</span> : null}
      </div>
      <div class="clarify-body">
        {qs.map(q => {
          const p = picks[q.qid] || { picked: [], other: '', otherOn: !q.choices.length }
          return (
            <div class="cq" key={q.qid}>
              <div class="cq-text">{q.question}</div>
              {q.multi ? <div class="cq-hint">Pick any that apply</div> : null}
              {q.choices.map(c => {
                const on = p.picked.includes(c)
                const rec = c.endsWith(RECOMMENDED)
                const label = rec ? c.slice(0, -RECOMMENDED.length).trim() : c
                return (
                  <button
                    key={c}
                    class={'choice' + (on ? ' on' : '') + (q.multi ? ' multi' : '')}
                    aria-pressed={on}
                    onClick={() =>
                      q.multi
                        ? set(q.qid, { picked: on ? p.picked.filter(x => x !== c) : [...p.picked, c] })
                        : set(q.qid, { picked: on ? [] : [c], otherOn: false })
                    }
                  >
                    <span class="choice-mark" aria-hidden="true" />
                    <span class="choice-label">{label}</span>
                    {rec ? <span class="choice-rec">Recommended</span> : null}
                  </button>
                )
              })}
              {q.choices.length ? (
                <button
                  class={'choice other' + (p.otherOn ? ' on' : '') + (q.multi ? ' multi' : '')}
                  aria-pressed={p.otherOn}
                  onClick={() => set(q.qid, q.multi ? { otherOn: !p.otherOn } : { otherOn: !p.otherOn, picked: [] })}
                >
                  <span class="choice-mark" aria-hidden="true" />
                  <span class="choice-label">Other…</span>
                </button>
              ) : null}
              {p.otherOn ? (
                <textarea
                  class="cq-other"
                  rows={2}
                  placeholder={q.choices.length ? 'Type your answer' : 'Your answer'}
                  value={p.other}
                  onInput={e => set(q.qid, { other: (e.target as HTMLTextAreaElement).value })}
                />
              ) : null}
            </div>
          )
        })}
      </div>
      <div class="clarify-actions">
        <button class="pill-btn ghost" disabled={answering.value} onClick={() => answerClarify(null)}>
          Skip
        </button>
        <button class="pill-btn solid" disabled={!answered || answering.value} onClick={() => answerClarify(answers)}>
          {qs.length > 1 && answered < qs.length ? `Send ${answered} of ${qs.length}` : 'Send answer'}
        </button>
      </div>
    </div>
  )
}

function Ask() {
  const ask = pendingAsk.value
  if (!ask) return null
  if (ask.kind === 'clarify' && clarifyQuestions(ask.params).length) return <ClarifyCard id={ask.id} params={ask.params} />
  const p = ask.params ?? {}
  const scope = p.kind === 'access' ? `Folder (${p.access || 'access'})` : p.kind === 'network' ? 'Site' : 'Command'
  const subject = p.kind === 'access' ? p.path : p.kind === 'network' ? p.host : p.command
  const labels: Record<string, string> = { deny: 'Deny', once: scope === 'Command' ? 'Allow once' : 'Allow until sandbox stops', session: 'Allow this session' }
  const choices = Object.keys(labels).filter(key => Array.isArray(p.choices) && p.choices.includes(key) &&
    (key !== 'session' || (p.allow_session !== false && !p.smart_denied)))
  const href = `/#/${encodeURIComponent(currentId.value || '')}` + (profile.value ? `?profile=${encodeURIComponent(profile.value)}` : '')
  // Edits need the diff viewer. Persistent permissions stay in the full review UI.
  if (ask.kind === 'approval' && !p.edit && typeof subject === 'string' && subject.trim() && choices.length) {
    return <section class="clarify" aria-label="Review permission">
      <div class="clarify-head"><b>{scope} permission</b></div>
      <div class="clarify-body permission-detail">
        <pre>{subject}</pre>
        {p.description && <p>{String(p.description)}</p>}
        {p.risk && <p>{String(p.risk)}</p>}
        <a href={href} target="_blank" rel="noopener">Review in Webapp</a>
      </div>
      <div class="clarify-actions permission-buttons">
        {choices.map(choice => <button key={choice} class="pill-btn ghost" disabled={answering.value}
          onClick={() => answerApproval(choice)}>{labels[choice]}</button>)}
      </div>
    </section>
  }
  const what = handoffs[ask.kind] ? `${handoffs[ask.kind]} · Continue in Webapp or Desktop.`
    : ask.kind === 'approval' ? (p.edit ? 'Review the proposed edit.' : 'Hermes wants approval to run a command.') : 'Hermes has a question for you.'
  return (
    <div class="ask">
      <div>
        <b>Needs your answer</b>
        <span>{what}</span>
      </div>
      <a class="pill-btn" href={href} target="_blank" rel="noopener">
        Open in Webapp
      </a>
    </div>
  )
}

// ---- status chips: approval mode + prompt cache (the desktop status bar's equivalents) ----------
const MODE_COPY: Record<ApprovalMode, { label: string; desc: string }> = {
  manual: { label: 'Manual', desc: 'Ask before actions that require approval' },
  smart: { label: 'Smart', desc: 'Automatically assess actions and ask when needed' },
  off: { label: 'Full access', desc: 'Run without approval prompts' }
}

function ApprovalSheet() {
  if (!approvalSheetOpen.value) return null
  const current = approvalMode.value
  return (
    <div class="sheet-wrap" onClick={() => (approvalSheetOpen.value = false)}>
      <div class="sheet" onClick={e => e.stopPropagation()} role="dialog" aria-label="Approval mode">
        <div class="grabber" />
        <div class="sheet-title">Approval mode · {profile.value || 'default'}</div>
        {(['manual', 'smart', 'off'] as const).map(m => (
          <button key={m} class={'sheet-btn mode' + (m === current ? ' current' : '') + (m === 'off' ? ' full' : '')} onClick={() => void setApprovalMode(m)}>
            <span class="m-text">
              <span class="m-label">{MODE_COPY[m].label}</span>
              <span class="m-desc">{MODE_COPY[m].desc}</span>
            </span>
            {m === current ? <Icon name="check" size={20} /> : null}
          </button>
        ))}
      </div>
    </div>
  )
}

function cacheTimeLeft(warmUntil: number, nowMs: number): string {
  const remaining = Math.floor(warmUntil - nowMs / 1000)
  if (remaining < 60) return '<1m'
  const minutes = Math.floor(remaining / 60) % 60
  const hours = Math.floor(remaining / 3600)
  return hours ? (minutes ? `${hours}h ${minutes}m` : `${hours}h`) : `${minutes}m`
}

function fmtTokens(n: number): string {
  return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0)}M` : n >= 1000 ? `${Math.round(n / 1000)}K` : String(n)
}

function ContextChip() {
  const c = contextUse.value
  if (!c) return null
  const at = compactAt.value
  // Warn relative to when Hermes compacts the chat (compression.threshold in config.yaml), else near the hard limit.
  const red = at ? c.pct >= at * 100 : c.pct >= 95
  const amber = at ? c.pct >= at * 100 - 10 : c.pct >= 80
  const title = `${fmtTokens(c.used)} / ${fmtTokens(c.max)} tokens${c.estimated ? ' (estimated)' : ''}` +
    (at ? ` · compacts at ${Math.round(at * 100)}%` : '')
  return (
    <span class={'chip ctx' + (red ? ' red' : amber ? ' amber' : '')} title={title} aria-label={`Context ${c.pct}% full. ${title}`}>
      Ctx {c.estimated ? '~' : ''}{c.pct}%
    </span>
  )
}

function CacheChip() {
  const now = useSignal(Date.now())
  const warm = cacheWarmUntil.value
  const live = typeof warm === 'number' ? now.value < warm * 1000 : undefined
  useEffect(() => {
    if (!live) return
    const id = setInterval(() => (now.value = Date.now()), 15000)
    return () => clearInterval(id)
  }, [live, warm])
  useEffect(() => {
    // Re-judge on wake: a backgrounded phone tab's timers stall.
    const wake = () => (now.value = Date.now())
    document.addEventListener('visibilitychange', wake)
    return () => document.removeEventListener('visibilitychange', wake)
  }, [])
  useEffect(() => void (now.value = Date.now()), [warm])
  if (live === undefined) return null
  const until = new Date(warm! * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  return (
    <span
      class={'chip cache ' + (live ? 'live' : 'cold')}
      title={live ? `Prompt cache live until ${until}` : 'Prompt cache is cold — the next message re-processes the whole prompt'}
    >
      <Icon name={live ? 'flame' : 'snow'} size={13} />
      <span class="chip-text">{live ? `Cache live · ${cacheTimeLeft(warm!, now.value)}` : 'Cache cold'}</span>
    </span>
  )
}

// ---- model picker: per chat (session.mutate `model`), or carried into session.create --------------
function ModelSheet() {
  if (!modelSheetOpen.value) return null
  return <ModelMenu />
}

function ModelMenu() {
  const [choice, select] = useState<ModelChoice | null>(null)
  if (choice) {
    const {levels, declared} = thinkingOptions(choice)
    const active = isCurrentChoice(choice) ? effort.value : ''
    return <div class="sheet-wrap" onClick={() => (modelSheetOpen.value = false)}>
      <div class="sheet model-menu" role="dialog" aria-label="Thinking effort" onClick={e => e.stopPropagation()}>
        <div class="grabber" />
        <button class="effort-back" onClick={() => select(null)}>‹ Models</button>
        <div class="sheet-title">{choice.label} · Thinking</div>
        {['', ...levels].map(key => <button key={key} class="sheet-btn mode effort-choice" aria-pressed={key === active}
          onClick={() => void pickModel({...choice, reasoning:key})}>
          {effortName(key)}{key === active && <Icon name="check" size={19} />}
        </button>)}
        <div class="sheet-hint">{declared ? 'For this chat only.' : 'Hermes levels. This provider may map or ignore some settings.'} Higher effort can take longer and use more tokens.</div>
      </div>
    </div>
  }
  const started = !!liveId.value
  const cur = currentModel.value
  const known = modelChoices.value.some(isCurrentChoice)
  return (
    <div class="sheet-wrap" onClick={() => (modelSheetOpen.value = false)}>
      <div class="sheet model-menu" onClick={e => e.stopPropagation()} role="dialog" aria-label="Model">
        <div class="grabber" />
        <div class="sheet-title">Model · {started ? 'this chat' : 'new chat'}</div>
        {modelChoices.value.map(c => {
          const on = isCurrentChoice(c)
          return (
            <div class="model-row" key={c.id}>
            <button class={'sheet-btn mode' + (on ? ' current' : '')} onClick={() => on ? (modelSheetOpen.value = false) : void pickModel(c)}>
              <span class="m-text">
                <span class="m-label">{c.label}</span>
                <span class="m-desc">{c.desc}{on && effort.value ? ` · ${effortName(effort.value)}` : ''}</span>
              </span>
              {on ? <Icon name="check" size={20} /> : null}
            </button>
            {thinkingOptions(c).levels.length > 0 && <button class="model-options" aria-label={`Options for ${c.label}`} aria-haspopup="dialog" onClick={() => select(c)}>⋯</button>}
            </div>
          )
        })}
        {!known && cur ? <div class="sheet-hint">Currently {cur.model}{cur.provider ? ` · ${cur.provider}` : ''}</div> : null}
        <div class="sheet-hint">
          {running.value && started ? 'A reply is running: the switch applies from your next message.' : 'Applies to this chat only. Your profile default is unchanged.'}
        </div>
      </div>
    </div>
  )
}

function ModelConfirmSheet() {
  const ask = modelConfirm.value
  if (!ask) return null
  return (
    <div class="sheet-wrap" onClick={() => (modelConfirm.value = null)}>
      <div class="sheet" onClick={e => e.stopPropagation()} role="dialog" aria-label="Confirm model switch">
        <div class="grabber" />
        <div class="sheet-title">Switch to {modelLabel(ask.choice)}?</div>
        <div class="confirm-msg">{ask.message}</div>
        <button class="sheet-btn solid accent" onClick={() => void pickModel(ask.choice, ask.token)}>
          Switch anyway
        </button>
        <button class="sheet-btn center" onClick={() => (modelConfirm.value = null)}>
          Cancel
        </button>
      </div>
    </div>
  )
}

function ModelChip() {
  const label = modelLabel(currentModel.value)
  const queued = !!pendingModel.value
  return (
    <button
      class={'chip mode model' + (queued ? ' queued' : '') + (modelBusy.value ? ' busy' : '')}
      aria-label={`Model: ${label}${queued ? ' (from next message)' : ''}`}
      disabled={modelBusy.value || loadingThread.value} onClick={() => (modelSheetOpen.value = true)}
    >
      <Icon name="cpu" size={13} />
      <span class="chip-label">{label}</span>
      <Icon name="caret" size={12} />
    </button>
  )
}

function StatusChips() {
  const mode = approvalMode.value
  return (
    <div class="chips">
      <ModelChip />
      <button
        class={'chip mode' + (mode === 'off' ? ' full' : '')}
        aria-label={`Approval mode: ${mode ? MODE_COPY[mode].label : 'loading'}`}
        onClick={() => (approvalSheetOpen.value = true)}
      >
        <Icon name="zap" size={13} />
        {mode ? MODE_COPY[mode].label : '…'}
        <Icon name="caret" size={12} />
      </button>
      <span class="chips-right">
        <CacheChip />
        <ContextChip />
      </span>
    </div>
  )
}

function Composer() {
  const text = useSignal('')
  const ta = useRef<HTMLTextAreaElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const photoInput = useRef<HTMLInputElement>(null)
  const canSend = useComputed(() => !!text.value.trim() || attachments.value.some(a => a.status === 'ready'))

  const grow = () => {
    const el = ta.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = Math.min(el.scrollHeight, 200) + 'px'
  }
  useEffect(grow, [text.value])

  const dict = dictation.value
  const tick = useSignal(0)
  useEffect(() => {
    if (dict?.state !== 'recording') return
    const id = setInterval(() => (tick.value = Date.now()), 500)
    return () => clearInterval(id)
  }, [dict?.state])
  useEffect(() => () => cancelDictation(), [])

  const finish = async () => {
    const said = await finishDictation()
    if (!said) return
    const cur = text.value
    text.value = cur && !/\s$/.test(cur) ? `${cur} ${said}` : cur + said
    requestAnimationFrame(() => {
      const el = ta.current
      if (!el) return
      el.focus({ preventScroll: true })
      el.setSelectionRange(el.value.length, el.value.length)
    })
  }
  const mic = () => void startDictation(() => void finish())
  const elapsed = dict ? Math.max(0, Math.floor(((tick.value || Date.now()) - dict.startedAt) / 1000)) : 0
  const clock = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')}`

  const pick = (e: Event) => {
    const input = e.target as HTMLInputElement
    if (input.files?.length) void addFiles(input.files)
    input.value = ''
  }

  const submit = async () => {
    const value = text.value
    text.value = ''
    const ok = await send(value)
    if (!ok && !text.value) text.value = value
  }

  return (
    <footer class="composer">
      <Ask />
      {attachments.value.length ? (
        <div class="att-row">
          {attachments.value.map(a => (
            <div class={'att ' + a.status} key={a.key}>
              {a.preview ? <img src={a.preview} alt="" /> : <Icon name="file" size={18} />}
              <span>{a.name}</span>
              <button aria-label={`Remove ${a.name}`} onClick={() => removeAttachment(a.key)}>
                <Icon name="x" size={14} />
              </button>
            </div>
          ))}
        </div>
      ) : null}
      {dict ? (
        <div class={'box dictating ' + dict.state}>
          <button class="icon-btn attach" aria-label="Cancel recording" disabled={dict.state !== 'recording'} onClick={cancelDictation}>
            <Icon name="x" />
          </button>
          <div class="rec">
            {dict.state === 'recording' ? (
              <>
                <span class="rec-dot" />
                <span class="rec-label">Listening</span>
                <span class="rec-time">{clock}</span>
              </>
            ) : (
              <>
                <span class="dot" />
                <span class="dot" />
                <span class="dot" />
                <span class="rec-label">Transcribing…</span>
              </>
            )}
          </div>
          <button class="send" aria-label="Stop and transcribe" disabled={dict.state !== 'recording'} onClick={() => void finish()}>
            <Icon name="check" size={20} />
          </button>
        </div>
      ) : (
      <div class="box">
        {/* accept=image/* only: Android Chrome then opens the system Photo Picker instead of the generic chooser. */}
        <button class="icon-btn attach" aria-label="Add photos" onClick={() => photoInput.current?.click()}>
          <Icon name="plus" />
        </button>
        <button class="icon-btn files-btn" aria-label="Attach files" onClick={() => fileInput.current?.click()}>
          <Icon name="clip" size={19} />
        </button>
        <input ref={photoInput} type="file" accept="image/*" multiple hidden onChange={pick} />
        <input ref={fileInput} type="file" multiple hidden onChange={pick} />
        <textarea
          ref={ta}
          rows={1}
          placeholder={running.value ? 'Add to this reply…' : 'Ask Hermes'}
          value={text.value}
          onInput={e => (text.value = (e.target as HTMLTextAreaElement).value)}
        />
        {running.value && canSend.value ? (
          <>
            <button class="icon-btn stop-mini" aria-label="Stop" onClick={() => void stop()}>
              <Icon name="stop" size={16} />
            </button>
            <button class="send" aria-label={attachments.value.length ? 'Queue' : 'Steer'} onClick={() => void submit()}>
              <Icon name="up" size={20} />
            </button>
          </>
        ) : running.value ? (
          <button class="send stop" aria-label="Stop" onClick={() => void stop()}>
            <Icon name="stop" size={18} />
          </button>
        ) : canSend.value ? (
          <button class="send" aria-label="Send" onClick={() => void submit()}>
            <Icon name="up" size={20} />
          </button>
        ) : (
          <button class="icon-btn mic" aria-label="Dictate" onClick={mic}>
            <Icon name="mic" />
          </button>
        )}
      </div>
      )}
      <StatusChips />
    </footer>
  )
}

// ---- shell ------------------------------------------------------------------------------------
export function App() {
  const shell = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const sheet = useSignal<SessionRow | null>(null)
  useDrawerGesture(shell, panel)
  useSignalEffect(() => { if (viewing.value && viewing.value.chat !== currentId.value) viewing.value = null })

  // Android back button closes the drawer instead of leaving the app.
  useSignalEffect(() => {
    if (drawerOpen.value) {
      history.pushState({ drawer: true }, '')
      const onPop = () => (drawerOpen.value = false)
      window.addEventListener('popstate', onPop, { once: true })
      return () => {
        window.removeEventListener('popstate', onPop)
        if (history.state?.drawer) history.back()
      }
    }
  })

  return (
    <div class={'shell' + (drawerOpen.value ? ' drawer-open' : '')} ref={shell}>
      <div class="drawer" ref={panel}>
        <Drawer onLong={s => (sheet.value = s)} />
      </div>
      <div class="scrim" onClick={() => (drawerOpen.value = false)} />
      <div class="main">
        <TopBar />
        <Banner />
        <div class="conversation">
          <Thread />
          <Composer />
        </div>
      </div>
      {sheet.value ? <Sheet s={sheet.value} onClose={() => (sheet.value = null)} /> : null}
      <ProfileSheet onChat={s => (sheet.value = s)} />
      <ApprovalSheet />
      <ModelSheet />
      <ModelConfirmSheet />
      {viewing.value && <PhotoViewer url={viewing.value.url} />}
      {toast.value ? <div class="toast">{toast.value}</div> : null}
    </div>
  )
}