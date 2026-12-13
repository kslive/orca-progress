import { tr, language } from './i18n.ts'
// Localized UI strings and formats. Function names stay stable for existing imports.
// Время — 24 часа, в часовом поясе того, кто смотрит.
import type { Dashboard, HeadlinePart } from './dashboard.ts'
import type { TicketStatus } from './events.ts'
import type { TimelineLabel } from './ticket-story.ts'

export function plural(n: number, one: string, few: string, many: string): string {
  if (language() === 'en') return n === 1 ? one : many
  const n10 = n % 10
  const n100 = n % 100
  if (n10 === 1 && n100 !== 11) return one
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return few
  return many
}

// Слово, которым прогон называет пункт ("Ticket", "Step"…): заголовок списка и формы для счёта.
type Noun = { heading: string; one: string; genOne: string; genMany: string }
const NOUNS: Record<string, Noun> = {
  ticket: { get heading() { return tr('Тикеты') }, get one() { return tr('тикет') }, get genOne() { return tr('тикета') }, get genMany() { return tr('тикетов') } },
  тикет: { get heading() { return tr('Тикеты') }, get one() { return tr('тикет') }, get genOne() { return tr('тикета') }, get genMany() { return tr('тикетов') } },
  step: { get heading() { return tr('Шаги') }, get one() { return tr('шаг') }, get genOne() { return tr('шага') }, get genMany() { return tr('шагов') } },
  шаг: { get heading() { return tr('Шаги') }, get one() { return tr('шаг') }, get genOne() { return tr('шага') }, get genMany() { return tr('шагов') } },
  task: { get heading() { return tr('Задачи') }, get one() { return tr('задача') }, get genOne() { return tr('задачи') }, get genMany() { return tr('задач') } },
  задача: { get heading() { return tr('Задачи') }, get one() { return tr('задача') }, get genOne() { return tr('задачи') }, get genMany() { return tr('задач') } },
  stage: { get heading() { return tr('Этапы') }, get one() { return tr('этап') }, get genOne() { return tr('этапа') }, get genMany() { return tr('этапов') } },
  этап: { get heading() { return tr('Этапы') }, get one() { return tr('этап') }, get genOne() { return tr('этапа') }, get genMany() { return tr('этапов') } },
  item: { get heading() { return tr('Пункты') }, get one() { return tr('пункт') }, get genOne() { return tr('пункта') }, get genMany() { return tr('пунктов') } },
  пункт: { get heading() { return tr('Пункты') }, get one() { return tr('пункт') }, get genOne() { return tr('пункта') }, get genMany() { return tr('пунктов') } }
}

export function itemNoun(label: string): Noun {
  const known = NOUNS[label.trim().toLowerCase()]
  if (known) return known
  const word = label.trim().toLowerCase()
  return { heading: label.trim(), one: word, genOne: word, genMany: word }
}

export const STATUS: Record<TicketStatus, string> = {
  get not_started() { return tr('Не начат') },
  get working() { return tr('В работе') },
  get blocked() { return tr('Заблокирован') },
  get done() { return tr('Готов') },
  get skipped() { return tr('Пропущен') }
}

export function formatMinutesRu(totalMin: number): string {
  const whole = Math.max(0, Math.floor(totalMin))
  if (whole < 1) return tr('<1 мин')
  const hours = Math.floor(whole / 60)
  const minutes = whole % 60
  if (!hours) return tr('{0} мин', minutes)
  return minutes ? tr('{0} ч {1} мин', hours, minutes) : tr('{0} ч', hours)
}

// "5 мин из 10 мин"; когда всё готово — сколько ушло на самом деле.
export function formatWorkDoneRu(doneMin: number, totalMin: number, tookMin?: number): string {
  if (tookMin !== undefined) return formatMinutesRu(tookMin)
  return tr('{0} из {1}', doneMin < 1 ? tr('0 мин') : formatMinutesRu(doneMin), formatMinutesRu(totalMin))
}

const months = () => [tr('янв'), tr('фев'), tr('мар'), tr('апр'), tr('мая'), tr('июн'), tr('июл'), tr('авг'), tr('сен'), tr('окт'), tr('ноя'), tr('дек')]

function hhmm(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

// "5 дек, 14:08".
export function formatClockRu(iso: string): string {
  const date = new Date(iso)
  return `${date.getDate()} ${months()[date.getMonth()]}, ${hhmm(date)}`
}

// "14:08" в тот же день, иначе с датой.
export function formatTimeOfDayRu(iso: string, nowMs: number): string {
  const date = new Date(iso)
  return date.toDateString() === new Date(nowMs).toDateString() ? hhmm(date) : formatClockRu(iso)
}

export function formatAgoRu(iso: string, nowMs: number): string {
  const minutes = (nowMs - Date.parse(iso)) / 60_000
  return minutes < 1 ? tr('только что') : tr('{0} назад', formatMinutesRu(minutes))
}

// "73%" или "71,4%".
export function formatPercentRu(percent: number): string {
  return `${String(Math.round(percent * 10) / 10).replace('.', language() === 'en' ? '.' : ',')}%`
}

// Когда задача обещает закончить: сколько осталось и к какому времени.
export function formatEtaRu(iso: string, nowMs: number): { left: string; around: string; past: boolean } {
  const minutes = (Date.parse(iso) - nowMs) / 60_000
  const left = minutes >= 1 ? tr('осталось {0}', formatMinutesRu(minutes)) : minutes > -1 ? tr('срок сейчас') : tr('срок прошёл {0} назад', formatMinutesRu(-minutes))
  return { left, around: tr('готово к {0}', formatTimeOfDayRu(iso, nowMs)), past: minutes <= -1 }
}

export function headlineDone(done: number, total: number, label: string): string {
  const noun = itemNoun(label)
  return tr('Готово {0} из {1} {2}', done, total, plural(total, noun.genOne, noun.genMany, noun.genMany))
}

export function questionsWaiting(count: number): string {
  return tr('{0} {1} вас', count, plural(count, tr('вопрос ждёт'), tr('вопроса ждут'), tr('вопросов ждут')))
}

export function questionCount(count: number): string {
  return `${count} ${plural(count, tr('вопрос'), tr('вопроса'), tr('вопросов'))}`
}

export function stuckCount(count: number): string {
  return `${count} ${plural(count, tr('застрял'), tr('застряли'), tr('застряли'))}`
}

export function waitingCount(count: number): string {
  return `${count} ${plural(count, tr('ждёт'), tr('ждут'), tr('ждут'))}`
}

export function activeRuns(count: number): string {
  return `${count} ${plural(count, tr('активный прогон'), tr('активных прогона'), tr('активных прогонов'))}`
}

export function clientHeadline(dashboard: Dashboard): HeadlinePart[] {
  const counted = dashboard.tickets.filter((ticket) => ticket.status !== 'skipped')
  const done = counted.filter((ticket) => ticket.status === 'done').length
  const parts: HeadlinePart[] = [{ text: headlineDone(done, counted.length, dashboard.run?.itemLabel ?? 'Ticket'), tone: 'normal' }]
  if (dashboard.questions.open.length) parts.push({ text: questionsWaiting(dashboard.questions.open.length), tone: 'normal' })
  if (dashboard.stuck.length) parts.push({ text: stuckCount(dashboard.stuck.length), tone: 'danger' })
  return parts
}

// The four standard stages have fixed wire values. Custom stage names are user content.
export function stageLabel(stage: string): string {
  switch (stage.trim().toLowerCase()) {
    case 'build': return tr('Работа')
    case 'review': return tr('Ревью')
    case 'fixes': return tr('Правки')
    case 'verify': return tr('Проверка')
    default: return stage
  }
}

export function timelineLabel(label: TimelineLabel): string {
  switch (label.kind) {
    case 'added':
      return tr('Добавлен')
    case 'reset':
      return tr('Снова не начат')
    case 'stage':
      return tr('Этап {0}', stageLabel(label.stage))
    case 'status':
      return STATUS[label.status]
    case 'waiting':
      return tr('Ждёт {0}', label.id)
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
    if (questions) parts.push(stuck ? tr('{0}В', questions) : questionCount(questions))
    if (stuck) parts.push(stuckCount(stuck))
    return { mode: 'attention', label: parts.join(' · '), icon: stuck ? 'stuck' : 'questions' }
  }
  if (report.run === 'closed') return null
  const icon = report.run === 'ticketsLeft' && running ? 'working' : 'checklist'
  if (!report.panelOpened) return { mode: 'started', label: tr('Прогресс'), icon }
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
  const where = asking.length === 1 ? tr('на {0}', name(asking[0].label)) : tr('на других Маках')
  const lines = asking.map((host) => `${host.label}: ${questionCount(host.questions)}`)
  const fit = (text: string, max = STATUS_TEXT_MAX) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)
  // Подсказку Orca принимает до 256 знаков.
  const hint = fit(tr('{0}\nНа других Маках ждут ответа — {1}', tooltip, lines.join(', ')), STATUS_TOOLTIP_MAX)
  if (pill?.mode === 'attention') return { pill: { ...pill, label: fit(tr('{0} · ещё {1} {2}', pill.label, total, where)) }, tooltip: hint }
  return { pill: { mode: 'attention', label: fit(`${questionCount(total)} ${where}`), icon: 'questions' }, tooltip: hint }
}
