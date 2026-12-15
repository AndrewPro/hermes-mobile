import DOMPurify from 'dompurify'
import hljs from 'highlight.js/lib/common'
import { Marked } from 'marked'

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

const marked = new Marked({
  gfm: true,
  breaks: false,
  renderer: {
    code({ text, lang }) {
      const language = (lang || '').trim().split(/\s+/)[0]
      let html: string
      try {
        html = language && hljs.getLanguage(language) ? hljs.highlight(text, { language }).value : esc(text)
      } catch {
        html = esc(text)
      }
      return (
        `<div class="code"><div class="code-h"><span>${esc(language || 'text')}</span>` +
        `<button type="button" class="copy" data-copy>Copy</button></div>` +
        `<pre><code class="hljs">${html}</code></pre></div>`
      )
    },
    table(token) {
      // Wide tables scroll sideways instead of blowing out the thread width.
      const head = token.header.map(c => `<th>${this.parser.parseInline(c.tokens)}</th>`).join('')
      const body = token.rows.map(r => `<tr>${r.map(c => `<td>${this.parser.parseInline(c.tokens)}</td>`).join('')}</tr>`).join('')
      return `<div class="table"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`
    }
  }
})

DOMPurify.addHook('afterSanitizeAttributes', node => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank')
    node.setAttribute('rel', 'noopener noreferrer')
  }
})

const cache = new Map<string, string>()

export function renderMarkdown(src: string): string {
  const hit = cache.get(src)
  if (hit) return hit
  // Hermes inline media directives aren't renderable here; show them as plain file names.
  const text = src.replace(/^MEDIA:(\S+)$/gm, (_m, p: string) => `📎 \`${p.split('/').pop()}\``)
  const html = DOMPurify.sanitize(marked.parse(text, { async: false }) as string, { ADD_ATTR: ['target', 'data-copy'] })
  if (cache.size > 400) cache.clear()
  cache.set(src, html)
  return html
}
