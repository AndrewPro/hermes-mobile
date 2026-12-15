import { useEffect, useState } from 'preact/hooks'
import './updates.css'

type Release = { code: number; notes: string; sha256: string }
const launch = new URLSearchParams(location.search).get('apk')
if (launch && /^\d+$/.test(launch)) sessionStorage.setItem('apk', launch)
const installed = Number(sessionStorage.getItem('apk'))
if (installed > 0) document.documentElement.classList.add('android-app')
const bundle = (doc: Document) => doc.querySelector('script[type="module"][src]')?.getAttribute('src')

async function get(path: string) {
  const res = await fetch('/m/' + path, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(30000) })
  if (!res.ok) throw new Error('Unavailable')
  return res
}

export function Updates() {
  const [web, setWeb] = useState('')
  const [apk, setApk] = useState<Release>()
  const [status, setStatus] = useState('')
  const [dismissed, dismiss] = useState('')
  useEffect(() => {
    const check = () => {
      if (document.hidden) return
      get('index.html').then(r => r.text()).then(html => {
        const next = bundle(new DOMParser().parseFromString(html, 'text/html'))
        setWeb(next?.startsWith('/m/assets/index-') && next !== bundle(document) ? next : '')
      }).catch(() => {}) // Offline or redirected to sign-in: keep the current chat.
      if (installed > 0) get('android/latest.json').then(r => r.json()).then((r: Release) => {
        if (Number.isSafeInteger(r.code) && r.code > installed && typeof r.notes === 'string' && /^[a-f0-9]{64}$/.test(r.sha256)) setApk(r)
      }).catch(() => {})
    }
    check()
    const timer = setInterval(check, 300000)
    document.addEventListener('visibilitychange', check)
    window.addEventListener('online', check)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('online', check)
    }
  }, [])

  async function download(release: Release) {
    setStatus('Verifying…')
    try {
      const name = `Hermes-${release.code}.apk`
      const bytes = await (await get('android/' + name)).arrayBuffer()
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
      if (Array.from(digest, b => b.toString(16).padStart(2, '0')).join('') !== release.sha256) {
        setStatus('Verification failed')
        return
      }
      const a = document.createElement('a')
      a.download = name
      a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.android.package-archive' }))
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 60000)
      setStatus('Open the downloaded APK to install.')
    } catch { setStatus('Download failed. Try again.') }
  }
  const key = apk?.sha256 || web
  if (!key || dismissed === key) return null
  return <aside class="hm-update" aria-live="polite">
    <strong>{apk ? `Android update · build ${apk.code}` : 'Hermes Mobile update ready'}</strong>
    {apk && <div>{apk.notes}</div>}
    {status && <div>{status}</div>}
    <button onClick={() => dismiss(key)}>Later</button>
    {apk ? <button disabled={status === 'Verifying…'} onClick={() => download(apk)}>Download APK</button>
      : <button onClick={() => location.reload()}>Refresh</button>}
  </aside>
}
