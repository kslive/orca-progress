import { tr } from '../shared/i18n.ts'
// Markdown для панели (вопросы, «Подробнее», превью .md): заголовки, абзацы, списки (вложенные,
// с номерами и галочками), цитаты, линии, блоки кода, таблицы GFM, `код`, **жирный**, *курсив*,
// ~~зачёркнутый~~, ссылки и картинки. Текст всегда экранируется; ссылки — кнопки панели
// (data-act), а не переходы: веб-ссылку открывает Orca, ссылку на файл рядом — воркер.
import { INLINE_MAX, MD_IMAGE, MD_LINK } from '../shared/opening.ts'
import { esc } from './ui/orca-ui.ts'

export type MarkdownContext = {
  // Картинки файла по их пути в тексте → data URL (их подгружает воркер).
  images?: Record<string, string>
  // Вложение, от которого считаются относительные ссылки («D3», «T03.source»); без него ссылки на
  // файлы остаются текстом.
  linkRef?: string
}

const FENCE = /^\s{0,3}(`{3,}|~{3,})/
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/
const RULE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/
const QUOTE = /^\s{0,3}>\s?/
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/

export function markdown(text: string, ctx: MarkdownContext = {}): string {
  return `<div class="md">${blocks(text.replace(/\r\n?/g, '\n').split('\n'), ctx, 0)}</div>`
}

function startsBlock(line: string, next: string | undefined): boolean {
  return FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || ITEM.test(line) || isTableStart(line, next)
}

function isTableStart(line: string, next: string | undefined): boolean {
  return line.includes('|') && next !== undefined && next.includes('-') && TABLE_RULE.test(next)
}

function blocks(lines: string[], ctx: MarkdownContext, depth: number): string {
  if (depth > 6) return `<p>${esc(lines.join('\n'))}</p>`
  const out: string[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) {
      i++
      continue
    }
    const fence = FENCE.exec(line)
    if (fence) {
      const marker = fence[1]
      const body: string[] = []
      i++
      while (i < lines.length && !new RegExp(`^\\s{0,3}${marker[0] === '`' ? '`' : '~'}{${marker.length},}\\s*$`).test(lines[i])) body.push(lines[i++])
      i++
      out.push(`<pre><code>${esc(body.join('\n'))}</code></pre>`)
      continue
    }
    const heading = HEADING.exec(line)
    if (heading) {
      out.push(`<p class="md-h md-h${Math.min(3, heading[1].length)}">${inline(heading[2], ctx)}</p>`)
      i++
      continue
    }
    if (RULE.test(line)) {
      out.push('<hr>')
      i++
      continue
    }
    if (QUOTE.test(line)) {
      const inner: string[] = []
      while (i < lines.length && lines[i].trim() && (QUOTE.test(lines[i]) || !startsBlock(lines[i], lines[i + 1]))) inner.push(lines[i++].replace(QUOTE, ''))
      out.push(`<blockquote>${blocks(inner, ctx, depth + 1)}</blockquote>`)
      continue
    }
    if (isTableStart(line, lines[i + 1])) {
      const rule = lines[i + 1]
      const rows: string[] = [line]
      i += 2
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(lines[i++])
      out.push(table(rows, alignments(rule), ctx))
      continue
    }
    const item = ITEM.exec(line)
    if (item) {
      const parsed = list(lines, i, ctx, depth)
      out.push(parsed.html)
      i = parsed.next
      continue
    }
    const para: string[] = []
    while (i < lines.length && lines[i].trim() && !(para.length && startsBlock(lines[i], lines[i + 1]))) para.push(lines[i++].trim())
    out.push(`<p>${para.map((entry) => inline(entry, ctx)).join('<br>')}</p>`)
  }
  return out.join('')
}

function cells(row: string): string[] {
  const trimmed = row.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '')
  const parts: string[] = []
  let current = ''
  let code = false
  for (let index = 0; index < trimmed.length; index++) {
    const char = trimmed[index]
    if (char === '\\' && trimmed[index + 1] === '|') {
      current += '|'
      index++
    } else if (char === '`') {
      code = !code
      current += char
    } else if (char === '|' && !code) {
      parts.push(current.trim())
      current = ''
    } else current += char
  }
  parts.push(current.trim())
  return parts
}

function alignments(rule: string): ('left' | 'center' | 'right' | '')[] {
  return cells(rule).map((cell) => (/^:-+:$/.test(cell) ? 'center' : /^-+:$/.test(cell) ? 'right' : /^:-+$/.test(cell) ? 'left' : ''))
}

function table(rows: string[], align: ('left' | 'center' | 'right' | '')[], ctx: MarkdownContext): string {
  const [head, ...body] = rows.map(cells)
  const width = head.length
  const cell = (tag: 'th' | 'td', value: string, index: number) => `<${tag}${align[index] ? ` class="a-${align[index]}"` : ''}>${inline(value, ctx)}</${tag}>`
  const fit = (row: string[]) => Array.from({ length: width }, (_, index) => row[index] ?? '')
  return `<div class="md-table"><table><thead><tr>${head.map((value, index) => cell('th', value, index)).join('')}</tr></thead><tbody>${body
    .map((row) => `<tr>${fit(row).map((value, index) => cell('td', value, index)).join('')}</tr>`)
    .join('')}</tbody></table></div>`
}

// Список с этой строки: пункты одного уровня, их продолжения и вложенные списки (отступ больше).
function list(lines: string[], start: number, ctx: MarkdownContext, depth: number): { html: string; next: number } {
  const first = ITEM.exec(lines[start])!
  const indent = first[1].length
  const ordered = /\d/.test(first[2])
  const items: { text: string; sub: string[] }[] = []
  let i = start
  while (i < lines.length) {
    const line = lines[i]
    const match = ITEM.exec(line)
    if (match && match[1].length <= indent + 1 && /\d/.test(match[2]) === ordered) {
      items.push({ text: match[3], sub: [] })
      i++
      continue
    }
    if (!line.trim()) {
      // Пустая строка, за которой идёт продолжение с отступом, остаётся в пункте; иначе список кончился.
      const next = lines[i + 1]
      if (next !== undefined && next.trim() && leading(next) > indent && items.length) {
        items[items.length - 1].sub.push('')
        i++
        continue
      }
      break
    }
    if (leading(line) > indent && items.length) {
      items[items.length - 1].sub.push(line)
      i++
      continue
    }
    if (match) break
    // Ленивое продолжение пункта без отступа.
    if (items.length && !startsBlock(line, lines[i + 1])) {
      items[items.length - 1].text += `\n${line.trim()}`
      i++
      continue
    }
    break
  }
  const startAt = ordered ? Number.parseInt(first[2], 10) : 1
  const html = items
    .map((entry) => {
      const task = /^\[([ xX])\]\s+(.*)$/s.exec(entry.text)
      const body = (task ? task[2] : entry.text)
        .split('\n')
        .map((part) => inline(part, ctx))
        .join('<br>')
      const box = task ? `<span class="md-task${task[1] === ' ' ? '' : ' on'}" aria-hidden="true"></span>` : ''
      const sub = entry.sub.length ? blocks(dedent(entry.sub), ctx, depth + 1) : ''
      return `<li${task ? ' class="task"' : ''}>${box}${body}${sub}</li>`
    })
    .join('')
  const tag = ordered ? 'ol' : 'ul'
  return { html: `<${tag}${ordered && startAt !== 1 ? ` start="${startAt}"` : ''}>${html}</${tag}>`, next: i }
}

function leading(line: string): number {
  return /^\s*/.exec(line)![0].replace(/\t/g, '    ').length
}

function dedent(lines: string[]): string[] {
  const min = Math.min(...lines.filter((line) => line.trim()).map(leading))
  return lines.map((line) => line.replace(/\t/g, '    ').slice(Math.min(min, leading(line))))
}

// ── строчная разметка ───────────────────────────────────────────────────────────────────────
const ESCAPABLE = /[\\`*_{}[\]()#+\-.!~|<>]/

export function inline(src: string, ctx: MarkdownContext = {}): string {
  // Огромная строка без переносов (лог, base64) — простым текстом: разбор занял бы секунды.
  if (src.length > INLINE_MAX) return esc(src)
  let out = ''
  let i = 0
  while (i < src.length) {
    const char = src[i]
    const rest = src.slice(i)
    let match: RegExpExecArray | null
    if (char === '\\' && i + 1 < src.length && ESCAPABLE.test(src[i + 1])) {
      out += esc(src[i + 1])
      i += 2
      continue
    }
    if (char === '`' && (match = /^(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/.exec(rest))) {
      out += `<code>${esc(match[2].trim())}</code>`
      i += match[0].length
      continue
    }
    if (rest.startsWith('![') && (match = MD_IMAGE.exec(rest))) {
      out += image(match[1], match[2], ctx)
      i += match[0].length
      continue
    }
    if (char === '[' && (match = MD_LINK.exec(rest))) {
      out += link(inline(match[1], ctx), match[2], match[3], ctx)
      i += match[0].length
      continue
    }
    if (char === '<' && (match = /^<(https?:\/\/[^>\s]+)>/i.exec(rest))) {
      out += link(esc(match[1]), match[1], undefined, ctx)
      i += match[0].length
      continue
    }
    if ((char === 'h' || char === 'H') && (i === 0 || /[\s(«"]/.test(src[i - 1])) && (match = /^https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"»]/i.exec(rest))) {
      out += link(esc(match[0]), match[0], undefined, ctx)
      i += match[0].length
      continue
    }
    const pair = rest.slice(0, 2)
    if (pair === '**' || pair === '__' || pair === '~~') {
      const end = src.indexOf(pair, i + 2)
      if (end > i + 2 && src[i + 2] !== ' ' && src[end - 1] !== ' ' && (pair !== '__' || !/\w/.test(src[end + 2] ?? ''))) {
        const tag = pair === '~~' ? 's' : 'b'
        out += `<${tag}>${inline(src.slice(i + 2, end), ctx)}</${tag}>`
        i = end + 2
        continue
      }
    }
    if ((char === '*' || (char === '_' && (i === 0 || !/[\p{L}\p{N}]/u.test(src[i - 1])))) && src[i + 1] && src[i + 1] !== ' ' && src[i + 1] !== char) {
      let end = i + 1
      while ((end = src.indexOf(char, end)) !== -1) {
        if (src[end - 1] !== ' ' && src[end + 1] !== char && (char === '*' || !/[\p{L}\p{N}]/u.test(src[end + 1] ?? ''))) break
        end++
      }
      if (end > i + 1) {
        out += `<i>${inline(src.slice(i + 1, end), ctx)}</i>`
        i = end + 1
        continue
      }
    }
    out += esc(char)
    i++
  }
  return out
}

function link(labelHtml: string, href: string, title: string | undefined, ctx: MarkdownContext): string {
  const tip = esc(title ?? href)
  if (/^https?:\/\//i.test(href)) return `<a href="#" class="md-a" data-act="open-url" data-url="${esc(href)}" title="${tip}">${labelHtml}</a>`
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#') || !ctx.linkRef) return `<span class="md-a-off" title="${tip}">${labelHtml}</span>`
  return `<a href="#" class="md-a" data-act="open-link" data-ref="${esc(ctx.linkRef)}" data-href="${esc(href)}" title="${tip}">${labelHtml}</a>`
}

function image(alt: string, src: string, ctx: MarkdownContext): string {
  const loaded = ctx.images?.[src]
  if (loaded && /^data:image\//.test(loaded)) return `<img class="md-img" alt="${esc(alt)}" src="${esc(loaded)}">`
  // Картинку из сети панель не грузит (у неё нет доступа в сеть): ссылка вместо неё.
  const label = esc(alt || src.split('/').pop() || src)
  if (/^https?:\/\//i.test(src)) return `<a href="#" class="md-a md-img-link" data-act="open-url" data-url="${esc(src)}" title="${esc(src)}">${tr('Картинка: {0}', label)}</a>`
  return `<span class="md-img-off" title="${esc(src)}">${tr('Картинка: {0}', label)}</span>`
}
