// Файл прогресса одного чата Orca (перенос P/server/progress-file.ts). Только дописывание, под
// замком; повторяющиеся отчёты о прогрессе и тикер заменяют свою прошлую строку; битые строки
// пропускаются и показываются; разбор кешируется по размеру, mtime, ctime и inode.
import { readdir, readFile, stat, access } from 'node:fs/promises'
import { join } from 'node:path'
import {
  EMPTY_DASHBOARD,
  latestRun,
  parseProgress,
  reduceProgress,
  type Dashboard,
  type Deliverable,
  type FileIssue,
  type NextIds,
  type ParsedLine
} from '../shared/dashboard.ts'
import { EVENT_VERSION, isProgressReport, PANEL_OPENED_NAME, parseEvent, PROGRESS_FILE_NAME, repeatKey, type EventDraft, type ProgressEvent } from '../shared/events.ts'
import { withLock } from './lock.ts'
import { chatDirectory, isSessionId, isSubagentCheckout, shownPath, stateRoot, type ChatAt } from './paths.ts'
import { appendFileIn, makeFolder, writeFileIn } from './system.ts'

export type { EventDraft } from '../shared/events.ts'

const LOCK_NAME = `${PROGRESS_FILE_NAME}.lock`
const META_NAME = 'meta.json'

// Черновик, который схема событий не приняла. В тексте — каждое плохое поле.
export class InvalidEvent extends Error {}

export interface ProgressRead {
  configured: boolean
  dashboard: Dashboard
  results?: ResultIndex
  panelOpened: boolean
  // Путь для показа ("~/.local/state/…").
  file: string
  // Корень ворктри, от которого считаются относительные пути, или null.
  root: string | null
  // Все корни, откуда писали в прогон (чат и его субагенты в своих рабочих копиях): файлы оттуда
  // панель тоже открывает.
  roots: string[]
  // Время изменения файла, мс; 0 — файла нет.
  mtimeMs: number
}

export interface SavedRun {
  startedAt: string
  title: string
  lines: string[]
}

interface ParsedFile {
  events: ParsedLine[]
  issues: FileIssue[]
  raw: string[]
}

const parsedFiles = new Map<string, { size: number; mtimeMs: number; ctimeMs: number; ino: number; parsed: ParsedFile }>()
const dashboards = new WeakMap<ParsedFile, { dashboard: Dashboard; from: number; until: number }>()

// D1 начинается заново с каждой задачи. Ссылку на результат привязываем к строке
// начала и времени запуска в журнале этого чата. Сами файлы остаются на своём Маке.
type EarlierResult = Deliverable & { runTitle: string }
type ResultIndex = { run: string; earlier: ReadonlyMap<string, EarlierResult> }
const resultIndexes = new WeakMap<ParsedFile, ResultIndex>()

function resultIndex(file: ParsedFile): ResultIndex {
  const cached = resultIndexes.get(file)
  if (cached) return cached
  const earlier = new Map<string, EarlierResult>()
  const last = file.events.findLastIndex(({ event }) => event.type === 'run.start')
  let run = ''
  let runTitle = ''
  for (let i = 0; i <= last; i++) {
    const { line, event } = file.events[i]
    if (event.type === 'run.start') {
      run = `${line}-${Date.parse(event.ts)}`
      runTitle = event.title
    } else if (run && event.type === 'deliverable.add') {
      const id = `${event.id}@${run}`
      earlier.set(id, { id, runTitle, title: event.title, path: event.path, url: event.url, ticketId: event.ticket, kind: event.kind, addedAt: event.ts })
    } else if (event.type === 'deliverable.remove') {
      earlier.delete(`${event.id}@${run}`)
    }
  }
  const index = { run, earlier }
  resultIndexes.set(file, index)
  return index
}
type Meta = { root: string | null; roots: string[] }
const metas = new Map<string, { mtimeMs: number; meta: Meta }>()

// Панель, значок и `show` читают по нескольку раз в секунду: тот же разбор и тот же итог, пока файл
// не изменился и не наступил момент, когда что-то протухает или просрочивается.
export async function readProgress(sessionId: string, now = new Date(), home?: string): Promise<ProgressRead> {
  const directory = chatDirectory(sessionId, home)
  const file = shownPath(join(directory, PROGRESS_FILE_NAME), home)
  const [parsed, info, panelOpened, { root, roots }] = await Promise.all([
    readParsed(directory),
    stat(join(directory, PROGRESS_FILE_NAME)).catch(() => null),
    exists(join(directory, PANEL_OPENED_NAME)),
    readMeta(directory)
  ])
  if (parsed === null) return { configured: false, dashboard: EMPTY_DASHBOARD, panelOpened, file, root, roots, mtimeMs: 0 }
  let cached = dashboards.get(parsed)
  // Скачок часов назад тоже пересчитывает «протухло» и «просрочено».
  if (!cached || now.getTime() < cached.from || now.getTime() >= cached.until) {
    const { dashboard, validUntil } = reduceProgress(parsed, now)
    cached = { dashboard, from: now.getTime(), until: validUntil }
    dashboards.set(parsed, cached)
  }
  const configured = parsed.events.length > 0 || parsed.issues.length > 0
  return { configured, dashboard: cached.dashboard, results: resultIndex(parsed), panelOpened, file, root, roots, mtimeMs: info?.mtimeMs ?? 0 }
}

// Корень прогона, записанный раньше (или null): от него CLI считает относительные пути.
export async function storedRoot(sessionId: string, home?: string): Promise<string | null> {
  return (await readMeta(chatDirectory(sessionId, home))).root
}

// Чаты, у которых есть файл прогресса на этом Маке.
export async function progressChats(home?: string): Promise<string[]> {
  const entries = await readdir(stateRoot(home), { withFileTypes: true }).catch(() => [])
  return entries.filter((entry) => entry.isDirectory() && isSessionId(entry.name)).map((entry) => entry.name)
}

export async function appendProgress<T>(
  at: ChatAt,
  now: () => Date,
  write: (state: { dashboard: Dashboard; nextIds: NextIds }) => { event: EventDraft; result: T },
  after?: (run: SavedRun | null) => Promise<void>
): Promise<T> {
  const directory = chatDirectory(at.sessionId, at.home)
  await makeFolder(directory)
  return withLock(directory, LOCK_NAME, async () => {
    const text = (await readText(directory)) ?? ''
    const { dashboard, nextIds } = reduceProgress(parseFile(text), now())
    const { event, result } = write({ dashboard, nextIds })
    const checked = parseEvent({ v: EVENT_VERSION, ts: now().toISOString(), ...withoutUndefined(event) })
    if (!checked.success) throw new InvalidEvent(checked.error)
    const compacted = compactRepeated(text, checked.data)
    let written: string | null = null
    if (compacted !== null) {
      // Переименование заменяет файл целиком: читатель видит старый или новый, не половину.
      written = await writeFileIn(directory, PROGRESS_FILE_NAME, compacted, { atomic: true, mode: 0o600 }).then(
        () => compacted,
        () => null
      )
    }
    if (written === null) {
      // Оборванная строка (убитая команда, ручная правка) проглотила бы это событие — начинаем новую.
      const lead = text && !text.endsWith('\n') ? '\n' : ''
      const line = `${lead}${JSON.stringify(checked.data)}\n`
      await appendFileIn(directory, PROGRESS_FILE_NAME, line)
      written = text + line
    }
    await writeMeta(directory, at.root, at.own ?? at.root)
    if (after) await after(savedRun(parseFile(written)))
    return result
  })
}

// Задача, которая сообщает прогресс каждую минуту (часто с тикером рядом), забила бы файл строками,
// которые никто не перечитает. Пока после последней строки того же ключа идут только такие же
// отчёты и строки тикера, новая заменяет ту строку; отчёт сохраняет поля, которые задала только
// старая. Возвращает новый текст файла или null, чтобы дописать.
export function compactRepeated(text: string, event: ProgressEvent): string | null {
  const key = repeatKey(event)
  if (key === null || !text.endsWith('\n')) return null
  const lines = text.slice(0, -1).split('\n')
  for (let index = lines.length - 1; index >= 0; index--) {
    if (!lines[index].trim()) continue
    let earlier: ProgressEvent
    try {
      const parsed = parseEvent(JSON.parse(lines[index]))
      if (!parsed.success) return null
      earlier = parsed.data
    } catch {
      return null
    }
    const earlierKey = repeatKey(earlier)
    if (earlierKey === null) return null
    if (earlierKey !== key) {
      // Отчёт другого агента о том же тикете: перенос этого за него переставил бы их поля.
      if (isProgressReport(event) && isProgressReport(earlier) && earlier.id === event.id) return null
      continue
    }
    lines.splice(index, 1)
    lines.push(JSON.stringify(event.type === 'ticker.set' ? event : { ...earlier, ...withoutUndefined(event) }))
    return `${lines.join('\n')}\n`
  }
  return null
}

export async function markPanelOpened(sessionId: string, home?: string): Promise<void> {
  const directory = chatDirectory(sessionId, home)
  if (!(await exists(directory))) return
  await writeFileIn(directory, PANEL_OPENED_NAME, '')
}

function savedRun(file: ParsedFile): SavedRun | null {
  const [start] = latestRun(file.events)
  if (start?.event.type !== 'run.start') return null
  const lines = [...file.events, ...file.issues]
    .map(({ line }) => line)
    .filter((line) => line >= start.line)
    .sort((a, b) => a - b)
    .map((line) => file.raw[line - 1])
  return { startedAt: start.event.ts, title: start.event.title, lines }
}

function parseFile(text: string): ParsedFile {
  return { ...parseProgress(text), raw: text.split('\n') }
}

async function readText(directory: string): Promise<string | null> {
  try {
    return await readFile(join(directory, PROGRESS_FILE_NAME), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

async function readParsed(directory: string): Promise<ParsedFile | null> {
  const info = await stat(join(directory, PROGRESS_FILE_NAME)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!info) {
    parsedFiles.delete(directory)
    return null
  }
  const cached = parsedFiles.get(directory)
  if (cached && cached.size === info.size && cached.mtimeMs === info.mtimeMs && cached.ctimeMs === info.ctimeMs && cached.ino === info.ino)
    return cached.parsed
  // Сначала stat, потом чтение: если файл вырос между ними, следующий stat не совпадёт.
  const text = await readText(directory)
  if (text === null) {
    parsedFiles.delete(directory)
    return null
  }
  const parsed = parseFile(text)
  parsedFiles.set(directory, { size: info.size, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs, ino: info.ino, parsed })
  return parsed
}

const MAX_ROOTS = 20

async function readMeta(directory: string): Promise<Meta> {
  const path = join(directory, META_NAME)
  const info = await stat(path).catch(() => null)
  if (!info) return { root: null, roots: [] }
  const cached = metas.get(path)
  if (cached && cached.mtimeMs === info.mtimeMs) return cached.meta
  const meta: Meta = { root: null, roots: [] }
  try {
    const raw = JSON.parse(await readFile(path, 'utf8')) as { root?: unknown; roots?: unknown }
    meta.root = typeof raw.root === 'string' ? raw.root : null
    // Кроме корня — только рабочие копии субагентов (.claude/worktrees/<имя>): иная папка, откуда
    // кто-то однажды записал, не расширяет то, что панель и другой Мак могут прочитать.
    meta.roots = Array.isArray(raw.roots) ? raw.roots.filter((entry): entry is string => typeof entry === 'string' && isSubagentCheckout(entry)).slice(-MAX_ROOTS) : []
  } catch {}
  if (meta.root) meta.roots = [meta.root, ...meta.roots.filter((entry) => entry !== meta.root)]
  metas.set(path, { mtimeMs: info.mtimeMs, meta })
  return meta
}

// root — корень прогона (его выбрал CLI, см. chooseRoot), own — корень того, кто пишет сейчас.
async function writeMeta(directory: string, root: string, own: string): Promise<void> {
  const meta = await readMeta(directory)
  const extra = own !== root && isSubagentCheckout(own) ? [own] : []
  if (meta.root === root && extra.every((entry) => meta.roots.includes(entry))) return
  const roots = [...new Set([...meta.roots.filter((entry) => entry !== meta.root && isSubagentCheckout(entry)), ...extra])].slice(-MAX_ROOTS)
  await writeFileIn(directory, META_NAME, `${JSON.stringify({ root, roots: [root, ...roots] })}\n`, { atomic: true, mode: 0o600 }).catch(() => {})
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

function withoutUndefined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T
}
