// Русские тексты и форматы панели и значка (перенос P/client/i18n.ts и P/client/locales/en.ts).
// Время — 24 часа, в часовом поясе того, кто смотрит.
import type { Dashboard, HeadlinePart } from './dashboard.ts'
import type { TicketStatus } from './events.ts'
import type { TimelineLabel } from './ticket-story.ts'

export function plural(n: number, one: string, few: string, many: string): string {
  const n10 = n % 10
  const n100 = n % 100
  if (n10 === 1 && n100 !== 11) return one
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return few
  return many
}

// Слово, которым прогон называет пункт ("Ticket", "Step"…): заголовок списка и формы для счёта.
type Noun = { heading: string; one: string; genOne: string; genMany: string }
const NOUNS: Record<string, Noun> = {
  ticket: { heading: 'Тикеты', one: 'тикет', genOne: 'тикета', genMany: 'тикетов' },
  тикет: { heading: 'Тикеты', one: 'тикет', genOne: 'тикета', genMany: 'тикетов' },
  step: { heading: 'Шаги', one: 'шаг', genOne: 'шага', genMany: 'шагов' },
  шаг: { heading: 'Шаги', one: 'шаг', genOne: 'шага', genMany: 'шагов' },
  task: { heading: 'Задачи', one: 'задача', genOne: 'задачи', genMany: 'задач' },
  задача: { heading: 'Задачи', one: 'задача', genOne: 'задачи', genMany: 'задач' },
  stage: { heading: 'Этапы', one: 'этап', genOne: 'этапа', genMany: 'этапов' },
  этап: { heading: 'Этапы', one: 'этап', genOne: 'этапа', genMany: 'этапов' },
  item: { heading: 'Пункты', one: 'пункт', genOne: 'пункта', genMany: 'пунктов' },
  пункт: { heading: 'Пункты', one: 'пункт', genOne: 'пункта', genMany: 'пунктов' }
}

export function itemNoun(label: string): Noun {
  const known = NOUNS[label.trim().toLowerCase()]
  if (known) return known
  const word = label.trim().toLowerCase()
  return { heading: label.trim(), one: word, genOne: word, genMany: word }
}

export const STATUS: Record<TicketStatus, string> = {
  not_started: 'Не начат',
  working: 'В работе',
  blocked: 'Заблокирован',
  done: 'Готов',
  skipped: 'Пропущен'
}

export function formatMinutesRu(totalMin: number): string {
  const whole = Math.max(0, Math.floor(totalMin))
  if (whole < 1) return '<1 мин'
  const hours = Math.floor(whole / 60)
  const minutes = whole % 60
  if (!hours) return `${minutes} мин`
  return minutes ? `${hours} ч ${minutes} мин` : `${hours} ч`
}

// "5 мин из 10 мин"; когда всё готово — сколько ушло на самом деле.
export function formatWorkDoneRu(doneMin: number, totalMin: number, tookMin?: number): string {
  if (tookMin !== undefined) return formatMinutesRu(tookMin)
  return `${doneMin < 1 ? '0 мин' : formatMinutesRu(doneMin)} из ${formatMinutesRu(totalMin)}`
}

const MONTHS = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек']

function hhmm(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

// "5 дек, 14:08".
export function formatClockRu(iso: string): string {
  const date = new Date(iso)
  return `${date.getDate()} ${MONTHS[date.getMonth()]}, ${hhmm(date)}`
}

// "14:08" в тот же день, иначе с датой.
export function formatTimeOfDayRu(iso: string, nowMs: number): string {
  const date = new Date(iso)
  return date.toDateString() === new Date(nowMs).toDateString() ? hhmm(date) : formatClockRu(iso)
}

export function formatAgoRu(iso: string, nowMs: number): string {
  const minutes = (nowMs - Date.parse(iso)) / 60_000
  return minutes < 1 ? 'только что' : `${formatMinutesRu(minutes)} назад`
}

// "73%" или "71,4%".
export function formatPercentRu(percent: number): string {
  return `${String(Math.round(percent * 10) / 10).replace('.', ',')}%`
}

// Когда задача обещает закончить: сколько осталось и к какому времени.
export function formatEtaRu(iso: string, nowMs: number): { left: string; around: string; past: boolean } {
  const minutes = (Date.parse(iso) - nowMs) / 60_000
  const left = minutes >= 1 ? `осталось ${formatMinutesRu(minutes)}` : minutes > -1 ? 'срок сейчас' : `срок прошёл ${formatMinutesRu(-minutes)} назад`
  return { left, around: `готово к ${formatTimeOfDayRu(iso, nowMs)}`, past: minutes <= -1 }
}

export function headlineDone(done: number, total: number, label: string): string {
  const noun = itemNoun(label)
  return `Готово ${done} из ${total} ${plural(total, noun.genOne, noun.genMany, noun.genMany)}`
}

export function questionsWaiting(count: number): string {
  return `${count} ${plural(count, 'вопрос ждёт', 'вопроса ждут', 'вопросов ждут')} вас`
}

export function questionCount(count: number): string {
  return `${count} ${plural(count, 'вопрос', 'вопроса', 'вопросов')}`
}

export function stuckCount(count: number): string {
  return `${count} ${plural(count, 'застрял', 'застряли', 'застряли')}`
}

export function waitingCount(count: number): string {
  return `${count} ${plural(count, 'ждёт', 'ждут', 'ждут')}`
}

export function activeRuns(count: number): string {
  return `${count} ${plural(count, 'активный прогон', 'активных прогона', 'активных прогонов')}`
}

export function clientHeadline(dashboard: Dashboard): HeadlinePart[] {
  const counted = dashboard.tickets.filter((ticket) => ticket.status !== 'skipped')
  const done = counted.filter((ticket) => ticket.status === 'done').length
  const parts: HeadlinePart[] = [{ text: headlineDone(done, counted.length, dashboard.run?.itemLabel ?? 'Ticket'), tone: 'normal' }]
  if (dashboard.questions.open.length) parts.push({ text: questionsWaiting(dashboard.questions.open.length), tone: 'normal' })
  if (dashboard.stuck.length) parts.push({ text: stuckCount(dashboard.stuck.length), tone: 'danger' })
  return parts
}

export function timelineLabel(label: TimelineLabel): string {
  switch (label.kind) {
    case 'added':
      return 'Добавлен'
    case 'reset':
      return 'Снова не начат'
    case 'stage':
      return `Этап ${label.stage}`
    case 'status':
      return STATUS[label.status]
    case 'waiting':
      return `Ждёт ${label.id}`
  }
}

// Значок в строке состояния Orca (перенос P/client/pill-state.ts): вопросы и застрявшее; «Прогресс» —
// для прогона, чью панель ещё не открывали. Null — значок не нужен.
export type Pill = { mode: 'attention'; label: string; icon: 'stuck' | 'questions' } | { mode: 'started'; label: string; icon: 'working' | 'checklist' }

export type Attention = {
  configured: boolean
  questions: number
  stuck: number
  run: 'closed' | 'ticketsLeft' | 'ticketsSettled'
  panelOpened: boolean
}

export function pillFor(report: Attention | null, running: boolean): Pill | null {
  if (!report?.configured) return null
  const { questions, stuck } = report
  if (questions || stuck) {
    // Как в Paseo: вместе с застрявшим вопросы сокращаются до «3В».
    const parts: string[] = []
    if (questions) parts.push(stuck ? `${questions}В` : questionCount(questions))
    if (stuck) parts.push(stuckCount(stuck))
    return { mode: 'attention', label: parts.join(' · '), icon: stuck ? 'stuck' : 'questions' }
  }
  if (report.run === 'closed') return null
  const icon = report.run === 'ticketsLeft' && running ? 'working' : 'checklist'
  if (!report.panelOpened) return { mode: 'started', label: 'Прогресс', icon }
  return null
}

// Вопросы чатов на других Маках в значке строки состояния: «2 вопроса · ещё 1 на Atlas» или
// «1 вопрос на Atlas»; в подсказке — по Маку на строку. Значок — не больше 64 знаков.
export type RemoteAttention = { label: string; questions: number }
const STATUS_TEXT_MAX = 64

export const STATUS_TOOLTIP_MAX = 256

export function withRemoteQuestions(pill: Pill | null, tooltip: string, remote: RemoteAttention[]): { pill: Pill | null; tooltip: string } {
  const asking = remote.filter((host) => host.questions > 0)
  const total = asking.reduce((sum, host) => sum + host.questions, 0)
  if (!total) return { pill, tooltip }
  const name = (label: string) => (label.length > 18 ? `${label.slice(0, 17)}…` : label)
  const where = asking.length === 1 ? `на ${name(asking[0].label)}` : 'на других Маках'
  const lines = asking.map((host) => `${host.label}: ${questionCount(host.questions)}`)
  const fit = (text: string, max = STATUS_TEXT_MAX) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)
  // Подсказку Orca принимает до 256 знаков.
  const hint = fit(`${tooltip}\nНа других Маках ждут ответа — ${lines.join(', ')}`, STATUS_TOOLTIP_MAX)
  if (pill?.mode === 'attention') return { pill: { ...pill, label: fit(`${pill.label} · ещё ${total} ${where}`) }, tooltip: hint }
  return { pill: { mode: 'attention', label: fit(`${questionCount(total)} ${where}`), icon: 'questions' }, tooltip: hint }
}
