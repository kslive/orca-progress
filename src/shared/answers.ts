// Ответ пользователя из панели (перенос P/shared/answers.ts).
import type { Question } from './dashboard.ts'

export const MAX_WORDS_LENGTH = 20_000

// Один из вариантов или свои слова.
export type Answer = { choice: string } | { words: string }

export function parseAnswer(value: unknown): Answer | null {
  if (typeof value !== 'object' || value === null) return null
  const keys = Object.keys(value)
  if (keys.length !== 1) return null
  const o = value as Record<string, unknown>
  if (typeof o.choice === 'string' && /^[A-Z]$/.test(o.choice)) return { choice: o.choice }
  if (typeof o.words === 'string' && o.words.length <= MAX_WORDS_LENGTH && /\S/.test(o.words)) return { words: o.words }
  return null
}

// `queued` ждёт конца хода агента. `held` ждёт пользователя: ход остановили, отправка не удалась
// или плагин перезапустился.
export const ANSWER_STATES = ['queued', 'held', 'sent'] as const
export type AnswerState = (typeof ANSWER_STATES)[number]

// Последний ответ пользователя на открытый вопрос, пока агент его не записал.
export type GivenAnswer = { answer: Answer; state: AnswerState }

// Что стало с ответом. `gone`: спросившего чата больше нет. `closed`: вопрос уже не открыт.
export type SendResult = AnswerState | 'gone' | 'closed'

export function sameAnswer(a: Answer, b: Answer): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

// Сообщение агенту или null, если отправлять нечего. Уходит от имени пользователя, поэтому без
// слов, написанных агентом. Ссылка «Q7» спереди не даёт словам пользователя стать слеш-командой.
export function answerMessage(question: Pick<Question, 'id' | 'options'>, answer: Answer): string | null {
  if (!plainQuestionId(question.id)) return null
  if ('words' in answer) {
    const words = answer.words.replace(/^(?:[ \t]*\n)+/, '').trimEnd()
    if (!words) return null
    return words.includes('\n') ? `${question.id}:\n${words}` : `${question.id}: ${words.trim()}`
  }
  return /^[A-Z]$/.test(answer.choice) && question.options.some((option) => option.letter === answer.choice) ? `${question.id} ${answer.choice}` : null
}

export function plainQuestionId(id: string): boolean {
  return /^Q\d{1,6}$/.test(id)
}
