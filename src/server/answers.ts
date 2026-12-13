// Ответы из панели по дороге к чату, который спросил (перенос P/server/answers.ts). Ответ работающему
// чату ждёт здесь конца хода (режим «Подождать конца хода»), либо уходит сразу и вливается в ход
// (`orca agent send --now`, режим «Отправить сразу»). Отправка — через мост (sendToChat).
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { type Answer, answerMessage, ANSWER_STATES, type AnswerState, type GivenAnswer, parseAnswer, sameAnswer, type SendResult } from '../shared/answers.ts'
import type { Dashboard, Question } from '../shared/dashboard.ts'
import { isSessionId, stateRoot } from './paths.ts'
import { readProgress } from './progress-file.ts'
import { writeFileIn } from './system.ts'

type Trigger = 'press' | 'press-now' | 'turn-ended'

const FILE_NAME = 'answers.json'
// Ловит ход, закончившийся, пока плагин не слушал.
export const RETRY_MS = 10_000

type Entry = { sessionId: string; questionId: string; askedAt: string; answer: Answer; state: AnswerState }

export type AnswerTarget = { sessionId: string; questionId: string; askedAt: string }

// Что известно о чате прямо сейчас. found: false — чата больше нет (удалён, архивирован).
// canceled — последний ход остановили (Stop): ответ ждёт пользователя, а не будит чат снова.
export type ChatProbe = { found: boolean; working: boolean; needsPerson: boolean; approvals: number; canceled: boolean }

export type AnswerChats = {
  probe(sessionId: string): Promise<ChatProbe>
  send(sessionId: string, text: string, now: boolean): Promise<void>
}

function parseEntry(value: unknown): Entry | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const o = value as Record<string, unknown>
  const keys = Object.keys(o).sort().join(',')
  if (keys !== 'answer,askedAt,questionId,sessionId,state') return null
  const answer = parseAnswer(o.answer)
  if (!answer || !isSessionId(o.sessionId) || typeof o.questionId !== 'string' || typeof o.askedAt !== 'string') return null
  if (!(ANSWER_STATES as readonly unknown[]).includes(o.state)) return null
  return { sessionId: o.sessionId, questionId: o.questionId, askedAt: o.askedAt, answer, state: o.state as AnswerState }
}

export class AnswerQueue {
  private entries: Entry[] = []
  // По одному делу за раз, чтобы ответ не ушёл дважды.
  private work: Promise<unknown>
  private readonly whenWorking: () => Promise<'queue' | 'now'>
  private readonly chats: AnswerChats
  private readonly home: string

  constructor(chats: AnswerChats, whenWorking: () => Promise<'queue' | 'now'>, home = homedir()) {
    this.chats = chats
    this.whenWorking = whenWorking
    this.home = home
    this.work = this.load()
  }

  // `now` не ждёт конца хода.
  send(target: AnswerTarget, answer: Answer, now = false): Promise<SendResult> {
    return this.run(async () => {
      const question = await this.openQuestion(target)
      if (!question) return 'closed'
      if (!answerMessage(question, answer)) return 'gone'
      const before = this.find(target)
      if (before?.state === 'sent' && sameAnswer(before.answer, answer)) return 'sent'
      const entry: Entry = { sessionId: target.sessionId, questionId: target.questionId, askedAt: target.askedAt, answer, state: 'queued' }
      this.entries = [...this.entries.filter((other) => other !== before), entry]
      const result = await this.deliver([entry], now || (await this.whenWorking()) === 'now' ? 'press-now' : 'press')
      await this.save()
      return result
    })
  }

  cancel(target: AnswerTarget): Promise<void> {
    return this.run(async () => {
      const entry = this.find(target)
      if (!entry || entry.state === 'sent') return
      this.drop(entry)
      await this.save()
    })
  }

  // Ход чата закончился (воркер видит, что чат перестал работать).
  turnEnded(sessionId: string): Promise<void> {
    return this.run(async () => {
      const waiting = this.waitingFor(sessionId)
      if (!waiting.length) return
      await this.deliver(waiting, 'turn-ended')
      await this.save()
    })
  }

  retry(): Promise<void> {
    if (!this.entries.some((entry) => entry.state === 'queued')) return Promise.resolve()
    return this.run(async () => {
      const chats = new Set(this.entries.flatMap((entry) => (entry.state === 'queued' ? [entry.sessionId] : [])))
      for (const sessionId of chats) {
        const waiting = this.waitingFor(sessionId)
        if (waiting.length) await this.deliver(waiting, 'turn-ended')
      }
      await this.save()
    })
  }

  // Ждут ли ответы этого чата (воркеру: стоит ли следить за ним чаще).
  waiting(): string[] {
    return [...new Set(this.entries.flatMap((entry) => (entry.state === 'queued' ? [entry.sessionId] : [])))]
  }

  given(sessionId: string, question: Pick<Question, 'id' | 'askedAt'>): GivenAnswer | undefined {
    const entry = this.find({ sessionId, questionId: question.id, askedAt: question.askedAt })
    return entry && { answer: entry.answer, state: entry.state }
  }

  // Дождаться загрузки и текущих дел (тестам).
  settled(): Promise<void> {
    return this.run(async () => {})
  }

  private run<T>(work: () => Promise<T>): Promise<T> {
    const result = this.work.then(work)
    this.work = result.catch(() => {})
    return result
  }

  private find({ sessionId, questionId, askedAt }: AnswerTarget): Entry | undefined {
    return this.entries.find((entry) => entry.sessionId === sessionId && entry.questionId === questionId && entry.askedAt === askedAt)
  }

  private waitingFor(sessionId: string): Entry[] {
    return this.entries.filter((entry) => entry.state === 'queued' && entry.sessionId === sessionId)
  }

  private drop(entry: Entry): void {
    this.entries = this.entries.filter((other) => other !== entry)
  }

  private async openQuestion({ sessionId, questionId, askedAt }: AnswerTarget): Promise<Question | undefined> {
    const { dashboard } = await readProgress(sessionId, new Date(), this.home)
    return dashboard.questions.open.find((question) => question.id === questionId && question.askedAt === askedAt)
  }

  // Ответы одного чата — одним сообщением, или ждут, пока он работает.
  private async deliver(entries: Entry[], trigger: Trigger): Promise<SendResult> {
    const messages: string[] = []
    const going: Entry[] = []
    for (const entry of entries) {
      // Ответили в чате, отозвали или новый прогон оставил вопрос позади.
      const question = await this.openQuestion(entry)
      const message = question ? answerMessage(question, entry.answer) : null
      if (message) {
        messages.push(message)
        going.push(entry)
      } else this.drop(entry)
    }
    if (!going.length) return 'closed'
    const set = (state: AnswerState) => {
      for (const entry of going) entry.state = state
      return state
    }
    try {
      const chat = await this.chats.probe(going[0].sessionId)
      if (!chat.found) {
        for (const entry of going) this.drop(entry)
        return 'gone'
      }
      const next = nextStep(chat, trigger)
      if (next !== 'send') return set(next)
      // В работающий ход — вливаемся (--now), в стоящий — обычное сообщение.
      await this.chats.send(going[0].sessionId, messages.join('\n\n'), chat.working)
      return set('sent')
    } catch {
      return set('held')
    }
  }

  // Что ждало, когда плагин остановился, — придержано, а не отправлено: файл лежит там, куда может
  // писать любая программа пользователя, так что каждый ответ пользователь сначала видит сам.
  private async load(): Promise<void> {
    try {
      const saved = JSON.parse(await readFile(join(stateRoot(this.home), FILE_NAME), 'utf8')) as unknown
      if (!Array.isArray(saved)) throw new Error('not a list')
      const entries = saved.map(parseEntry)
      if (entries.some((entry) => !entry)) throw new Error('bad entry')
      this.entries = (entries as Entry[]).map((entry) => (entry.state === 'queued' ? { ...entry, state: 'held' } : entry))
    } catch {
      this.entries = []
    }
  }

  private async save(): Promise<void> {
    const open = await Promise.all(this.entries.map((entry) => this.openQuestion(entry).catch(() => undefined)))
    // Ответ больше не нужен, когда агент его записал или новый прогон оставил вопрос позади.
    this.entries = this.entries.filter((_, index) => open[index])
    // Читать только этому пользователю. Ответ уходит, даже если сохранить не вышло.
    await writeFileIn(stateRoot(this.home), FILE_NAME, `${JSON.stringify(this.entries)}\n`, { atomic: true, mode: 0o600 }).catch(() => {})
  }
}

export function nextStep(chat: Pick<ChatProbe, 'working' | 'approvals' | 'canceled'>, trigger: Trigger): 'send' | 'queued' | 'held' {
  // Сообщение сбросило бы запрос разрешения, которого ждёт агент.
  if (chat.approvals > 0) return 'queued'
  if (chat.working) return trigger === 'press-now' ? 'send' : 'queued'
  if (trigger === 'press' || trigger === 'press-now') return 'send'
  // Ход остановили кнопкой Stop: ответ не запускает чат снова, ждёт пользователя.
  return chat.canceled ? 'held' : 'send'
}

// Дашборд с ответом пользователя на каждом открытом вопросе, где он есть.
export function withAnswers(dashboard: Dashboard, sessionId: string, queue?: AnswerQueue): { dashboard: Dashboard; key: string } {
  const given = dashboard.questions.open.map((question) => queue?.given(sessionId, question))
  if (!given.some(Boolean)) return { dashboard, key: '' }
  const open = dashboard.questions.open.map((question, index) => (given[index] ? { ...question, given: given[index] } : question))
  return { dashboard: { ...dashboard, questions: { ...dashboard.questions, open } }, key: JSON.stringify(given) }
}

// По умолчанию — сразу, и когда настройки не читаются.
export function whenWorkingFrom(read: () => Promise<unknown>): () => Promise<'queue' | 'now'> {
  return async () => ((await read().catch(() => null)) === 'queue' ? 'queue' : 'now')
}
