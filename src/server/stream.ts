import { language, tr } from '../shared/i18n.ts'
// Вкладка подключается к 127.0.0.1 на том Маке, где работает её браузер.
// Если файл на этом же Маке, читаем с диска. Иначе получаем куски через progress.snapshot.
// Ссылка — случайный токен на одно вложение; у папки — список её файлов и файлы внутри.
import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { imageMimeType } from '../shared/attachments.ts'
import { safeInner } from '../shared/opening.ts'

export type Chunk = { name: string; size: number; mtimeMs?: number; offset: number; bytes: Buffer; path?: string }
export type Listing = { entries: { name: string; folder: boolean }[]; truncated: boolean }
// ref — вложение прогона («D3», «D3/sub/a.png»); folder — ссылка на папку; asText — показать текстом
// (код, «Открыть как код»), а не запускать страницу.
export type StreamSource = { environment: string | null; sessionId: string; ref: string; href?: string; folder: boolean; asText: boolean }
export type StreamDeps = {
  // Кусок файла: inner — путь внутри папки-вложения.
  chunk(source: StreamSource, inner: string | null, offset: number, length: number): Promise<Chunk>
  list(source: StreamSource, inner: string | null): Promise<Listing>
}

export const STREAM_CHUNK = 512 * 1024
// Сколько кусков просить у того Мака одновременно: каждый — отдельный запрос через Orca.
const PARALLEL = 4
const IDLE_MS = 12 * 60 * 60 * 1000
const LINKS_MAX = 500

type Link = { source: StreamSource; name: string; used: number }

// С другого Мака принимаем только адрес его однофайлового сервера, сверяя имя с ответом fetch.
export function isStreamUrl(url: unknown, name: string, folder: boolean): url is string {
  if (typeof url !== 'string') return false
  const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})\/[A-Za-z0-9_-]{32}\/(.*)$/.exec(url)
  return Boolean(match && +match[1] >= 1024 && +match[1] <= 65535 && match[2] === (folder ? '' : encodeURIComponent(name)))
}

const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  pdf: 'application/pdf',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  wav: 'audio/wav',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  woff2: 'font/woff2',
  woff: 'font/woff',
  ttf: 'font/ttf'
}
const TEXT = 'text/plain; charset=utf-8'

export function contentType(name: string, asText: boolean): string {
  if (asText) return TEXT
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? ''
  const image = imageMimeType(name)
  if (image) return image
  if (TYPES[ext]) return TYPES[ext]
  // Код и текст: показать, а не скачать.
  if (/^(md|markdown|mdx|txt|log|jsonl|ya?ml|toml|csv|tsv|ts|tsx|jsx|cjs|scss|less|sh|zsh|bash|py|go|rs|swift|kt|kts|java|rb|php|c|h|cc|cpp|hpp|m|mm|sql|xml|plist|diff|patch|ini|conf|env|gradle|dart|lua|vue|svelte)$/.test(ext)) return TEXT
  return 'application/octet-stream'
}

// «bytes=a-b», «bytes=a-», «bytes=-n»; несколько диапазонов не поддерживаем — тогда весь файл.
export function parseRange(header: string | undefined): { start: number | null; end: number | null } | 'bad' | null {
  if (!header) return null
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!match) return header.includes(',') ? null : 'bad'
  const [, a, b] = match
  if (a === '' && b === '') return 'bad'
  const start = a === '' ? null : Number(a)
  const end = b === '' ? null : Number(b)
  if ((start !== null && !Number.isSafeInteger(start)) || (end !== null && !Number.isSafeInteger(end))) return 'bad'
  if (start !== null && end !== null && end < start) return 'bad'
  return { start, end }
}

const esc = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)

function plain(res: ServerResponse, status: number, message: string): void {
  if (res.headersSent) {
    res.destroy()
    return
  }
  res.writeHead(status, { 'Content-Type': TEXT, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
  res.end(`${message}\n`)
}

function describe(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  // Ответ плагина того Мака через CLI: «… answered progress.snapshot with refused: <текст>».
  return message.replace(/^.*?answered \S+ with [a-z_]+:\s*/i, '')
}

export class RemoteStream {
  private server: Server | null = null
  private starting: Promise<number> | null = null
  private port = 0
  private readonly links = new Map<string, Link>()

  private readonly deps: StreamDeps

  constructor(deps: StreamDeps) {
    this.deps = deps
  }

  // Адрес для вкладки Orca. У файла — с его именем в конце (вкладка и сохранение берут имя оттуда).
  async url(source: StreamSource, name: string): Promise<string> {
    const port = await this.start()
    const now = Date.now()
    for (const [token, link] of this.links) if (now - link.used > IDLE_MS) this.links.delete(token)
    while (this.links.size >= LINKS_MAX) this.links.delete(this.links.keys().next().value as string)
    const token = randomBytes(24).toString('base64url')
    this.links.set(token, { source, name, used: now })
    return `http://127.0.0.1:${port}/${token}/${source.folder ? '' : encodeURIComponent(name)}`
  }

  async close(): Promise<void> {
    const server = this.server
    this.server = null
    this.starting = null
    this.links.clear()
    if (!server) return
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }

  private start(): Promise<number> {
    this.starting ??= new Promise<number>((resolve, reject) => {
      const server = createServer((req, res) => {
        this.serve(req, res).catch((error) => plain(res, 502, describe(error)))
      })
      server.keepAliveTimeout = 5_000
      server.once('error', (error) => {
        this.starting = null
        reject(error)
      })
      server.listen(0, '127.0.0.1', () => {
        server.unref()
        this.server = server
        this.port = (server.address() as AddressInfo).port
        resolve(this.port)
      })
    })
    return this.starting
  }

  private async serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'GET' && req.method !== 'HEAD') return plain(res, 405, tr('Только чтение'))
    // Другой сайт через свой DNS на 127.0.0.1 сюда не попадёт: имя хоста должно быть нашим.
    if (req.headers.host !== `127.0.0.1:${this.port}`) return plain(res, 403, tr('Чужой адрес'))
    const [, token = '', ...rest] = new URL(req.url ?? '/', 'http://localhost').pathname.split('/')
    const link = this.links.get(token)
    if (!link || Date.now() - link.used > IDLE_MS) {
      this.links.delete(token)
      return plain(res, 404, tr('Ссылка устарела — откройте файл из панели «Прогресс» ещё раз'))
    }
    res.setHeader('Referrer-Policy', 'no-referrer')
    link.used = Date.now()
    let parts: string[]
    try {
      parts = rest.map((part) => decodeURIComponent(part))
    } catch {
      return plain(res, 400, tr('Плохой адрес'))
    }
    const inner = parts.filter(Boolean).join('/')
    if (!link.source.folder) {
      if (inner === link.name) return this.file(req, res, link.source, null, link.name)
      if (link.source.asText || !/\.html?$/i.test(link.name) || !safeInner(inner)) return plain(res, 404, tr('Нет такого файла'))
      return this.file(req, res, link.source, inner, inner.split('/').at(-1)!)
    }
    if (inner && !safeInner(inner)) return plain(res, 400, tr('Плохой путь внутри папки'))
    const directory = parts.length === 0 || parts[parts.length - 1] === ''
    if (directory) return this.listing(req, res, link, inner || null)
    return this.file(req, res, link.source, inner, parts[parts.length - 1])
  }

  private async listing(req: IncomingMessage, res: ServerResponse, link: Link, inner: string | null): Promise<void> {
    let list: Listing
    try {
      list = await this.deps.list(link.source, inner)
    } catch (error) {
      return plain(res, 404, describe(error))
    }
    const title = inner ? `${link.name ? `${link.name}/` : ''}${inner}` : link.name || tr('Папка')
    const rows = list.entries
      .map((entry) => {
        const href = `${encodeURIComponent(entry.name)}${entry.folder ? '/' : ''}`
        return `<li class="${entry.folder ? 'dir' : 'file'}"><a href="${esc(href)}">${esc(entry.name)}${entry.folder ? '/' : ''}</a></li>`
      })
      .join('')
    const html = `<!doctype html><html lang="${language()}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(title)}</title><style>
:root{color-scheme:light dark;font:14px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif}
body{margin:0 auto;max-width:860px;padding:28px 24px}
h1{font-size:17px;font-weight:600;margin:0 0 4px}p{margin:0 0 18px;opacity:.6}
ul{list-style:none;margin:0;padding:0;border:1px solid color-mix(in srgb,currentColor 14%,transparent);border-radius:10px;overflow:hidden}
li+li{border-top:1px solid color-mix(in srgb,currentColor 10%,transparent)}
a{display:block;padding:9px 14px;color:inherit;text-decoration:none}a:hover{background:color-mix(in srgb,currentColor 7%,transparent)}
li.dir a{font-weight:600}li.dir a::before{content:'▸ ';opacity:.5}
</style></head><body><h1>${esc(title)}</h1><p>${tr('Папка на другом Маке · файлы открываются потоком')}</p><ul>${inner ? '<li class="dir"><a href="../">..</a></li>' : ''}${rows}</ul>${list.truncated ? `<p>${tr('Показаны первые {0} файлов.', list.entries.length)}</p>` : ''}</body></html>`
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
    res.end(req.method === 'HEAD' ? undefined : html)
  }

  private async file(req: IncomingMessage, res: ServerResponse, source: StreamSource, inner: string | null, name: string): Promise<void> {
    const range = parseRange(req.headers.range)
    if (range === 'bad') return plain(res, 416, tr('Плохой диапазон'))
    let first: Chunk
    try {
      let start = range?.start ?? 0
      if (range && range.start === null) {
        // «Последние n байт»: сначала узнать размер.
        const probe = await this.deps.chunk(source, inner, 0, 1)
        start = Math.max(0, probe.size - (range.end ?? 0))
      }
      const requested = range?.start != null && range.end !== null ? range.end - start + 1 : STREAM_CHUNK
      first = await this.deps.chunk(source, inner, start, req.method === 'HEAD' ? 1 : Math.min(requested, STREAM_CHUNK))
    } catch (error) {
      const message = describe(error)
      // Папка без «/» в конце: список её файлов.
      if (source.folder && /Это папка/.test(message)) {
        res.writeHead(301, { Location: `${encodeURIComponent(name)}/`, 'Cache-Control': 'no-store' })
        res.end()
        return
      }
      return plain(res, /нет на диске|Нет такого/.test(message) ? 404 : /вне папки|\.git|открывает только/.test(message) ? 403 : 502, message)
    }
    const { size, mtimeMs } = first
    const start = first.offset
    if (range && start >= size) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}`, 'Cache-Control': 'no-store' })
      res.end()
      return
    }
    const end = size === 0 ? -1 : Math.min(range?.start === null ? size - 1 : (range?.end ?? size - 1), size - 1)
    const length = end - start + 1
    const headers: Record<string, string | number> = {
      'Content-Type': contentType(name, source.asText),
      'Content-Length': Math.max(0, length),
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(name)}`
    }
    if (range) headers['Content-Range'] = `bytes ${start}-${end}/${size}`
    res.writeHead(range ? 206 : 200, headers)
    if (req.method === 'HEAD' || length <= 0) {
      res.end()
      return
    }

    if (res.destroyed) return
    let closed = false
    res.on('close', () => {
      closed = true
    })
    const write = async (bytes: Buffer): Promise<void> => {
      if (closed || res.destroyed || res.write(bytes)) return
      await new Promise<void>((resolve) => {
        const done = () => {
          res.off('drain', done)
          res.off('close', done)
          resolve()
        }
        res.on('drain', done)
        res.on('close', done)
      })
    }
    await write(first.bytes.subarray(0, length))
    let next = start + first.bytes.length
    const pending: { offset: number; promise: Promise<Chunk> }[] = []
    const ask = () => {
      while (!closed && !res.destroyed && pending.length < PARALLEL && next <= end) {
        const offset = next
        const promise = this.deps.chunk(source, inner, offset, Math.min(STREAM_CHUNK, end - offset + 1))
        promise.catch(() => {}) // разбирается по очереди ниже; без этого брошенный кусок шумел бы
        pending.push({ offset, promise })
        next += STREAM_CHUNK
      }
    }
    try {
      ask()
      while (pending.length && !closed) {
        const { offset, promise } = pending.shift()!
        const piece = await promise
        const rewritten = mtimeMs !== undefined && piece.mtimeMs !== mtimeMs
        if (piece.size !== size || rewritten || piece.offset !== offset || !piece.bytes.length) throw new Error(tr('Файл на том Маке изменился, пока шёл поток'))
        await write(piece.bytes.subarray(0, end - offset + 1))
        ask()
      }
      res.end()
    } catch {
      // Заголовки уже ушли: оборвать ответ, чтобы вкладка не приняла неполный файл за целый.
      res.destroy()
    }
  }
}
