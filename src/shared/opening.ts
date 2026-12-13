// Как открывается вложение прогона в Orca. Общее для воркера (что делать) и панели (какой значок и
// куда ведёт строка): страницы, PDF, видео, звук и картинки — во вкладке браузера Orca, текст и код —
// в редакторе Orca, папка — списком в панели, остальное — в Finder (ничего не запуская).
import { imageMimeType, previewKind, textFormat } from './attachments.ts'

export type OpenWay = 'tab' | 'editor' | 'finder'

const AUDIO = /\.(mp3|m4a|aac|wav|flac|ogg|oga|opus)$/i
// Что редактор Orca показывает текстом (и подсвечивает).
const CODE =
  /\.(md|markdown|mdx|txt|log|json|jsonl|ya?ml|toml|csv|tsv|ts|tsx|js|jsx|mjs|cjs|css|scss|less|html?|svg|sh|zsh|bash|py|go|rs|swift|kt|kts|java|rb|php|c|h|cc|cpp|hpp|m|mm|sql|xml|plist|diff|patch|ini|conf|env|gradle|dart|lua|vue|svelte)$/i

// source: «открыть как код» — HTML и SVG в редакторе, а не страницей.
export function openWay(path: string, opts: { folder?: boolean; source?: boolean } = {}): OpenWay {
  if (opts.folder) return 'tab'
  if (opts.source && CODE.test(path)) return 'editor'
  const kind = previewKind(path)
  if (kind === 'html' || kind === 'pdf' || kind === 'video' || kind === 'image' || AUDIO.test(path)) return 'tab'
  if (textFormat(path) || CODE.test(path)) return 'editor'
  return 'finder'
}

// Страница или SVG: у них есть и вид, и исходник.
export function hasSource(path: string): boolean {
  return /\.(html?|svg)$/i.test(path)
}

// Картинка, которую панель показывает сама (миниатюрой и в превью с листанием).
export function isPanelImage(path: string | undefined): boolean {
  return Boolean(path && imageMimeType(path) && !/\.svg$/i.test(path))
}

// Путь внутри папки-вложения («D3/sub/a.png» → «sub/a.png»): только вниз, без «..» и абсолютных путей.
export function safeInner(inner: string): boolean {
  if (!inner || inner.length > 1024 || /^[\\/]/.test(inner) || /^[A-Za-z]:/.test(inner)) return false
  return inner.split(/[\\/]/).every((part) => part !== '' && part !== '.' && part !== '..' && !/[\u0000-\u001f]/.test(part))
}

// Ссылки и картинки Markdown: одни и те же выражения для разметки в панели и для проверки, что воркер
// открывает только ссылку, которая правда есть в файле. Длины ограничены, чтобы строка из тысяч «[»
// разбиралась за линейное время.
const LINK_TAIL = String.raw`\(\s*<?([^)\s>]{1,2048})>?(?:\s+"([^"\n]{0,500})")?\s*\)`
// ![подпись](путь "заголовок"): 1 — подпись, 2 — путь, 3 — заголовок.
export const MD_IMAGE = new RegExp(String.raw`^!\[([^\]\n]{0,1000})\]` + LINK_TAIL)
// [текст](адрес "заголовок"): 1 — текст (с одной вложенной парой скобок), 2 — адрес, 3 — заголовок.
export const MD_LINK = new RegExp(String.raw`^\[((?:[^[\]\n]|\[[^\]\n]{0,200}\]){1,1000})\]` + LINK_TAIL)
// Строки длиннее разбираются как простой текст: и в панели, и при поиске ссылок.
export const INLINE_MAX = 20_000

// Все ссылки и картинки файла, как их видит разметка панели.
export function markdownTargets(text: string, max = 1000): { href: string; image: boolean }[] {
  const found: { href: string; image: boolean }[] = []
  for (const line of text.split('\n')) {
    if (line.length > INLINE_MAX) continue
    for (let at = line.indexOf('['); at !== -1 && found.length < max; at = line.indexOf('[', at + 1)) {
      const image = at > 0 && line[at - 1] === '!' ? MD_IMAGE.exec(line.slice(at - 1)) : null
      const match = image ?? MD_LINK.exec(line.slice(at))
      if (match) found.push({ href: match[2], image: Boolean(image) })
    }
  }
  return found
}

// Относительная ссылка из Markdown на файл рядом («../img/a.png», «docs/b.md#раздел») → путь без якоря
// и параметров, или null, если это не файл (веб-ссылка, почта, якорь на той же странице, путь от корня).
export function linkTarget(href: string): string | null {
  const raw = href.trim()
  if (!raw || raw.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith('//')) return null
  const path = raw.replace(/[?#].*$/, '')
  if (!path || /[\u0000-\u001f]/.test(path)) return null
  let decoded = path
  try {
    decoded = decodeURI(path)
  } catch {}
  if (/^[\\/]/.test(decoded) || /^[A-Za-z]:/.test(decoded) || /[\u0000-\u001f]/.test(decoded)) return null
  return decoded
}

// Картинки Markdown-файла, которые панель может подгрузить: относительные пути из ![…](путь).
export function markdownImageSources(text: string, max = 12): string[] {
  const found: string[] = []
  for (const { href, image } of markdownTargets(text)) {
    if (!image) continue
    const target = linkTarget(href)
    if (target && isPanelImage(target) && !found.includes(href)) found.push(href)
    if (found.length >= max) break
  }
  return found
}
