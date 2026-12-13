// Одна строка progress.jsonl (перенос P/shared/events.ts). CLI и MCP-сервер пишут такие строки,
// редьюсер панели их читает. Схема та же, что в Paseo; вместо zod — ручная проверка без
// зависимостей (Orca грузит плагин без сборки). Как и zod.object, лишнее отбрасывается, текст
// обрезается по краям. В Orca у каждого чата свой файл, поэтому поля `ws` нет; `by` — id чата.
import { QUESTION_MODES, type QuestionMode } from './question-modes.ts'

export const PROGRESS_FILE_NAME = 'progress.jsonl'
// Есть, когда панель хоть раз показала этот чат.
export const PANEL_OPENED_NAME = 'progress-panel-opened'
export const EVENT_VERSION = 1

export const TICKET_STATUSES = ['not_started', 'working', 'blocked', 'done', 'skipped'] as const
export type TicketStatus = (typeof TICKET_STATUSES)[number]

export const DELIVERABLE_KINDS = ['file', 'folder', 'report', 'screenshot', 'link'] as const
export type DeliverableKind = (typeof DELIVERABLE_KINDS)[number]

export type QuestionOption = { letter: string; label: string; consequence?: string }
// Что-то, приложенное к вопросу или тикету: локальный путь или веб-ссылка.
export type FileLink = { path?: string; url?: string; label?: string }

type Base = { v: 1; ts: string; by?: string }

export type ProgressEvent =
  | (Base & { type: 'run.start'; title: string; subtitle?: string; itemLabel?: string })
  // Закрывает прогон; новая работа — только через run.start.
  | (Base & { type: 'run.finish'; outcome: string })
  | (Base & {
      type: 'ticket.add'
      id: string
      title: string
      estimateMin: number
      status?: TicketStatus
      stage?: string
      waitsFor?: string
      source?: FileLink
    })
  | (Base & {
      type: 'ticket.update'
      id: string
      title?: string
      estimateMin?: number
      status?: TicketStatus
      stage?: string
      note?: string
      waitsFor?: string
      source?: FileLink | ''
      progress?: number | ''
      eta?: string
      detail?: string
    })
  | (Base & { type: 'ticket.remove'; id: string })
  | (Base & { type: 'stuck.set'; id: string; reason: string; ticket?: string })
  | (Base & { type: 'stuck.clear'; id: string })
  | (Base & {
      type: 'question.ask'
      id: string
      title: string
      question: string
      options?: QuestionOption[]
      recommend?: string
      mode?: QuestionMode
      big?: string
      default?: string
      waits?: boolean
      background?: string
      files?: FileLink[]
      raisedBy?: string
      ticket?: string
    })
  | (Base & { type: 'question.answer'; id: string; choice: string; words?: string; changedCourse?: boolean })
  | (Base & { type: 'question.update'; id: string; question?: string; background?: string; files?: FileLink[]; recommend?: string })
  | (Base & { type: 'question.remove'; id: string })
  | (Base & {
      type: 'deliverable.add'
      id: string
      title: string
      path?: string
      url?: string
      ticket?: string
      kind?: DeliverableKind
    })
  | (Base & { type: 'deliverable.remove'; id: string })
  | (Base & { type: 'activity.add'; id: string; text: string; ticket?: string })
  | (Base & { type: 'activity.update'; id: string; text: string })
  | (Base & { type: 'activity.remove'; id: string })
  // Одна строка наверху: что агент делает прямо сейчас.
  | (Base & { type: 'ticker.set'; text: string })
  | (Base & { type: 'ticker.clear' })

export type ProgressEventType = ProgressEvent['type']

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never
export type EventDraft = DistributiveOmit<ProgressEvent, 'v' | 'ts'>

// ── проверка ───────────────────────────────────────────────────────────────────────────────

class Issue extends Error {}

type Obj = Record<string, unknown>

function fail(path: string, message: string): never {
  throw new Issue(`${path}: ${message}`)
}

function text(o: Obj, key: string, optional = false): string | undefined {
  const value = o[key]
  if (value === undefined && optional) return undefined
  if (typeof value !== 'string') fail(key, 'Expected text')
  const trimmed = value.trim()
  if (!trimmed) fail(key, 'Too small: expected text with at least 1 character')
  return trimmed
}

// z.string().trim(): пустая строка допустима (она очищает поле).
function looseText(o: Obj, key: string): string | undefined {
  const value = o[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string') fail(key, 'Expected text')
  return value.trim()
}

function minutes(o: Obj, key: string, optional = false): number | undefined {
  const value = o[key]
  if (value === undefined && optional) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0 || value > 100_000) fail(key, 'Expected a whole number of minutes from 1 to 100000')
  return value
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z$/

export function isIsoDateTime(value: unknown): value is string {
  return typeof value === 'string' && ISO.test(value) && !Number.isNaN(Date.parse(value))
}

function isHttpUrl(value: string): boolean {
  if (!/^https?:\/\//i.test(value)) return false
  try {
    new URL(value)
    return true
  } catch {
    return false
  }
}

function httpUrl(o: Obj, key: string): string | undefined {
  const value = o[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !isHttpUrl(value)) fail(key, 'Use an HTTP or HTTPS URL')
  return value
}

function oneOf<T extends string>(o: Obj, key: string, allowed: readonly T[]): T | undefined {
  const value = o[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) fail(key, `Expected one of: ${allowed.join(', ')}`)
  return value as T
}

function bool(o: Obj, key: string): boolean | undefined {
  const value = o[key]
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') fail(key, 'Expected true or false')
  return value
}

function object(value: unknown, path: string): Obj {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(path, 'Expected an object')
  return value as Obj
}

function fileLink(value: unknown, path: string): FileLink {
  const o = object(value, path)
  const link = clean({ path: text(o, 'path', true), url: httpUrl(o, 'url'), label: text(o, 'label', true) })
  if (Boolean(link.path) === Boolean(link.url)) fail(path, 'Give a path or a URL')
  return link
}

function fileLinks(o: Obj, key: string): FileLink[] | undefined {
  const value = o[key]
  if (value === undefined) return undefined
  if (!Array.isArray(value)) fail(key, 'Expected a list')
  return value.map((entry, index) => fileLink(entry, `${key}.${index}`))
}

function options(o: Obj): QuestionOption[] | undefined {
  const value = o.options
  if (value === undefined) return undefined
  if (!Array.isArray(value)) fail('options', 'Expected a list')
  if (value.length > 26) fail('options', 'Too big: expected at most 26 options')
  return value.map((entry, index) => {
    const option = object(entry, `options.${index}`)
    if (typeof option.letter !== 'string' || !/^[A-Z]$/.test(option.letter)) fail(`options.${index}.letter`, 'Expected one capital letter')
    return clean({ letter: option.letter, label: text(option, 'label') as string, consequence: text(option, 'consequence', true) })
  })
}

function clean<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T
}

function body(o: Obj, type: string): Obj {
  const id = () => text(o, 'id') as string
  switch (type) {
    case 'run.start':
      return { title: text(o, 'title'), subtitle: text(o, 'subtitle', true), itemLabel: text(o, 'itemLabel', true) }
    case 'run.finish':
      return { outcome: text(o, 'outcome') }
    case 'ticket.add':
      return {
        id: id(),
        title: text(o, 'title'),
        estimateMin: minutes(o, 'estimateMin'),
        status: oneOf(o, 'status', TICKET_STATUSES),
        stage: text(o, 'stage', true),
        waitsFor: text(o, 'waitsFor', true),
        source: o.source === undefined ? undefined : fileLink(o.source, 'source')
      }
    case 'ticket.update': {
      const progress = o.progress
      if (progress !== undefined && progress !== '' && (typeof progress !== 'number' || !(progress >= 0 && progress <= 100)))
        fail('progress', 'Expected a percent from 0 to 100, or ""')
      const eta = o.eta
      if (eta !== undefined && eta !== '' && !isIsoDateTime(eta)) fail('eta', 'Expected an ISO date and time, or ""')
      return {
        id: id(),
        title: text(o, 'title', true),
        estimateMin: minutes(o, 'estimateMin', true),
        status: oneOf(o, 'status', TICKET_STATUSES),
        stage: looseText(o, 'stage'),
        note: looseText(o, 'note'),
        waitsFor: looseText(o, 'waitsFor'),
        source: o.source === undefined ? undefined : o.source === '' ? '' : fileLink(o.source, 'source'),
        progress,
        eta,
        detail: looseText(o, 'detail')
      }
    }
    case 'ticket.remove':
    case 'stuck.clear':
    case 'question.remove':
    case 'deliverable.remove':
    case 'activity.remove':
      return { id: id() }
    case 'stuck.set':
      return { id: id(), reason: text(o, 'reason'), ticket: text(o, 'ticket', true) }
    case 'question.ask':
      return {
        id: id(),
        title: text(o, 'title'),
        question: text(o, 'question'),
        options: options(o),
        recommend: text(o, 'recommend', true),
        mode: oneOf(o, 'mode', QUESTION_MODES),
        big: text(o, 'big', true),
        default: text(o, 'default', true),
        waits: bool(o, 'waits'),
        background: text(o, 'background', true),
        files: fileLinks(o, 'files'),
        raisedBy: text(o, 'raisedBy', true),
        ticket: text(o, 'ticket', true)
      }
    case 'question.answer':
      return { id: id(), choice: text(o, 'choice'), words: text(o, 'words', true), changedCourse: bool(o, 'changedCourse') }
    case 'question.update':
      return {
        id: id(),
        question: text(o, 'question', true),
        background: text(o, 'background', true),
        files: fileLinks(o, 'files'),
        recommend: text(o, 'recommend', true)
      }
    case 'deliverable.add': {
      const result = {
        id: id(),
        title: text(o, 'title'),
        path: text(o, 'path', true),
        url: httpUrl(o, 'url'),
        ticket: text(o, 'ticket', true),
        kind: oneOf(o, 'kind', DELIVERABLE_KINDS)
      }
      if (Boolean(result.path) === Boolean(result.url)) fail('value', 'A deliverable has a path or a URL')
      return result
    }
    case 'activity.add':
      return { id: id(), text: text(o, 'text'), ticket: text(o, 'ticket', true) }
    case 'activity.update':
      return { id: id(), text: text(o, 'text') }
    case 'ticker.set':
      return { text: text(o, 'text') }
    case 'ticker.clear':
      return {}
    default:
      fail('type', 'Invalid input: unknown event type')
  }
}

const TYPES = new Set<string>([
  'run.start', 'run.finish', 'ticket.add', 'ticket.update', 'ticket.remove', 'stuck.set', 'stuck.clear',
  'question.ask', 'question.answer', 'question.update', 'question.remove', 'deliverable.add', 'deliverable.remove',
  'activity.add', 'activity.update', 'activity.remove', 'ticker.set', 'ticker.clear'
])

export type ParseResult = { success: true; data: ProgressEvent } | { success: false; error: string }

// Как eventSchema.safeParse: событие в чистом виде или текст ошибки «поле: что не так».
export function parseEvent(json: unknown): ParseResult {
  try {
    const o = object(json, 'value')
    if (o.v !== EVENT_VERSION) fail('v', `Invalid input: expected ${EVENT_VERSION}`)
    if (!isIsoDateTime(o.ts)) fail('ts', 'Invalid ISO datetime')
    if (typeof o.type !== 'string' || !TYPES.has(o.type)) fail('type', 'Invalid input: unknown event type')
    const by = text(o, 'by', true)
    const data = clean({ v: EVENT_VERSION, ts: o.ts as string, by, type: o.type, ...body(o, o.type) }) as ProgressEvent
    return { success: true, data }
  } catch (error) {
    if (error instanceof Issue) return { success: false, error: error.message }
    throw error
  }
}

// Поля ticket.update, которые сообщает долгая задача (может — раз в минуту). Это не история тикета,
// и в файле остаётся только последний такой отчёт (см. compactRepeated).
export const PROGRESS_FIELDS = ['progress', 'eta', 'detail'] as const

type TicketUpdate = Extract<ProgressEvent, { type: 'ticket.update' }>

// ticket.update, который только сообщает прогресс.
export function isProgressReport(event: ProgressEvent): event is TicketUpdate {
  if (event.type !== 'ticket.update') return false
  const fields = Object.entries(event).filter(([key, value]) => value !== undefined && !['v', 'ts', 'by', 'type', 'id'].includes(key))
  return fields.length > 0 && fields.every(([key]) => (PROGRESS_FIELDS as readonly string[]).includes(key))
}

// Что новое событие того же ключа делает нечитаемым: отчёт о прогрессе тикета или тикер.
export function repeatKey(event: ProgressEvent): string | null {
  if (isProgressReport(event)) return JSON.stringify(['progress', event.by ?? '', event.id])
  return event.type === 'ticker.set' ? JSON.stringify(['ticker', event.by ?? '']) : null
}
