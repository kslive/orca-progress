// Разметка панели «Прогресс» строками HTML на общем наборе ui/orca-ui (вид окон Orca: полосы на всю
// ширину через линию 1px, строки [значок][название + подстрока][мета][значение][›]). Без стилей в
// разметке: ширины полос и доли сегментов — data-w / data-flex, их ставит applyGeometry (main.ts); кольца
// (data-ring), счёт чисел (data-num) и разовые анимации строк по ключу data-k — motion.ts.
import { answerMessage, sameAnswer } from '../shared/answers.ts'
import { type Attachment, deliverableAttachment, imageMimeType, previewKind, questionAttachments, splitRef, textFormat, ticketSourceAttachment } from '../shared/attachments.ts'
import { hasSource, isPanelImage, openWay } from '../shared/opening.ts'
import { markdown } from './markdown.ts'
import { WHATS_NEW } from './whats-new.ts'
import {
  finishedToFold,
  isFinished,
  livenessOf,
  statusLineState,
  type Dashboard,
  type Deliverable,
  type Liveness,
  type Question,
  type StuckItem,
  type Ticket
} from '../shared/dashboard.ts'
import { minutesSince } from '../shared/format.ts'
import { QUESTION_MODES, type QuestionMode } from '../shared/question-modes.ts'
import {
  activeRuns,
  formatAgoRu,
  formatEtaRu,
  formatMinutesRu,
  formatPercentRu,
  formatTimeOfDayRu,
  itemNoun,
  plural,
  questionCount,
  questionsWaiting,
  STATUS,
  stuckCount,
  timelineLabel
} from '../shared/ru.ts'
import { groupRuns, runPlace, runTotals, type RunSummary } from '../shared/runs.ts'
import { ticketStory, ticketTimeline, type Link } from '../shared/ticket-story.ts'
import { icon, type IconName } from './icons.ts'
import { bar, choices, data, type Data, dot, esc, groupHeader, ico, row, seg, sk, spinner, srOnly, subhead, type Tone } from './ui/orca-ui.ts'

export { esc, markdown }

// ── типы ответа воркера ───────────────────────────────────────────────────────────────────
export type ChatInfo = { sessionId: string; title: string; state: string; workspaceId: string | null; workspaceName: string | null; agent: string; lastOutcome?: string | null }
export type Followed = { sessionId: string | null; hostId: string | null; remote: boolean } | null
export type DashboardOk = {
  version: string
  sessionId: string
  hostId: string | null
  chat: ChatInfo | null
  configured: boolean
  dashboard: Dashboard
  resultRun?: string
  earlierCount?: number
  panelOpened: boolean
  file: string
  root: string | null
  followed: Followed
}
export type DashboardNone = { none: true; remote?: boolean; ambiguous?: boolean; followed: Followed }
export type HostRuns = { id: string; label: string; local: boolean; status: 'online' | 'missing' | 'offline'; error?: string; runs: RunSummary[] }
export type Preview =
  | { loading: true }
  | { error: string }
  | { kind: 'image'; dataUrl: string }
  | { kind: 'text'; text: string; truncated: boolean; markdown: boolean; images?: Record<string, string> }
export type FolderEntry = { ref: string; name: string; folder: boolean }
export type FolderView = { loading: true } | { error: string } | { entries: FolderEntry[]; truncated: boolean }
export type EarlierResult = Deliverable & { runTitle: string }
export type SaveRunsView = { loading: boolean; error?: string; root?: string | null; git?: boolean; folder?: string | null; remote?: boolean; busy?: boolean }

export type HistoryTab = 'activity' | 'answered' | 'deliverables'
// 'write-up' и 'activity' остались от прошлых вкладок: описание открывается экраном превью,
// активность влита в «Историю» ('timeline').
export type StoryTab = 'write-up' | 'timeline' | 'activity' | 'questions' | 'deliverables'
export type Screen =
  | { kind: 'home' }
  | { kind: 'ticket'; id: string }
  | { kind: 'question'; id: string }
  | { kind: 'allmacs' }
  | { kind: 'settings' }
  | { kind: 'preview'; ref: string; title: string; source?: boolean }
  | { kind: 'folder'; ref: string; title: string }
  | { kind: 'whatsnew' }

export type Target = { sessionId: string; hostId: string | null } | null

export type Model = {
  now: number
  narrow: boolean
  stack: Screen[]
  direction: 'fwd' | 'back' | 'none'
  target: Target
  data: { loading: boolean; error?: string; reply?: DashboardOk | DashboardNone }
  runs: { loading: boolean; error?: string; hosts?: HostRuns[]; at?: number }
  historyTab: HistoryTab
  historyLimit: Record<HistoryTab, number>
  finishedShown: boolean
  ticketTabs: Map<string, StoryTab>
  macsFinishedShown: Set<string>
  previews: Map<string, Preview>
  folders: Map<string, FolderView>
  earlier?: { entries: EarlierResult[]; loading: boolean; error?: string }
  settings: { mode: QuestionMode; whenWorking: 'now' | 'queue' } | null
  saveRuns: SaveRunsView | null
  // Последняя запись «Что нового», которую пользователь видел (null — ещё не знаем).
  whatsNewSeen: string | null
  busy: Set<string>
}

export type Part = { key: string; html: string; className?: string }

export const PAGE = 10

// ── мелочи ────────────────────────────────────────────────────────────────────────────────
const svg = (name: IconName) => icon(name)
const I = (name: IconName, tone?: Tone) => ico(svg(name), tone)
// Простой значок статуса без рамки: в списках рамка только у миниатюр и пустых состояний.
const P = (name: IconName, tone?: Tone) => ico(svg(name), tone, true)
// Значок с классом движения (view.css): nudge — вопрос ждёт, alarm — застряло, pending — не начат, ok — готово.
const Pm = (name: IconName, tone: Tone | undefined, motion: string) => P(name, tone).replace('class="ico', `class="ico ${motion}`)
// Крутилка «работает»: тонкое кольцо и бегущая по нему дуга. Фазу держит motion.ts, перерисовка её не сбивает.
const ORBIT = '<span class="orbit" role="img" aria-label="Работает"><svg viewBox="0 0 16 16"><circle class="o-track" cx="8" cy="8" r="6"/><circle class="o-arc" cx="8" cy="8" r="6" pathLength="100"/></svg></span>'
const spin = () => ico(ORBIT, undefined, true)
const feedDot = () => ico(dot(), undefined, true)
// Ключ строки для motion.ts: по нему строка, чьи данные поменялись, получает свою анимацию один раз.
const keyed = (key: string, html: string) => html.replace(/^<(button|div)/, `<$1 data-k="${esc(key)}"`)
// Кольцо доли 0–100: дуга длиной 100, смещение ставит motion.ts (с переходом или счётом вместе с числом).
function ring(percent: number, extra = '', num = ''): string {
  const value = Math.max(0, Math.min(100, percent))
  return `<span class="ring${extra ? ` ${extra}` : ''}${value >= 100 ? ' full' : ''}" aria-hidden="true"><svg viewBox="0 0 36 36"><circle class="ring-track" cx="18" cy="18" r="15"/><circle class="ring-arc" cx="18" cy="18" r="15" pathLength="100"${data({ ring: num, val: value })}/></svg></span>`
}
// Номер вопроса: маленькая серая плашка моноширинным.
const qid = (id: string) => `<span class="qid">${esc(id)}</span>`
// Последняя часть пути: «/a/b/progress.png» → «progress.png», папка «docs/» остаётся с косой чертой.
export function baseName(path: string): string {
  const folder = /[\\/]$/.test(path)
  const last = path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path
  return folder ? `${last}/` : last
}
const CHEVRON = '<svg viewBox="0 0 24 24"><path d="m9 18 6-6-6-6"/></svg>'
const sec = (key: string, html: string, extra = ''): Part => ({ key, className: `section${extra ? ` ${extra}` : ''}`, html })
const joinDots = (bits: (string | number | false | null | undefined)[]) => bits.filter(Boolean).join(' · ')
const ago = (iso: string, now: number) => formatAgoRu(iso, now)
const since = (iso: string, now: number) => formatMinutesRu(minutesSince(iso, now))

function iconBtn(name: IconName, title: string, act: Data, extra = '', disabled = false): string {
  return `<button type="button" class="icon-btn${extra ? ` ${extra}` : ''}" title="${esc(title)}" aria-label="${esc(title)}"${data(act)}${disabled ? ' disabled' : ''}>${svg(name)}</button>`
}

function btn(label: string, act: Data, opts: { icon?: IconName; kind?: string; disabled?: boolean; busy?: boolean } = {}): string {
  const glyph = opts.busy ? spinner() : opts.icon ? svg(opts.icon) : ''
  return `<button type="button" class="btn${opts.kind ? ` ${opts.kind}` : ''}"${data(act)}${opts.disabled || opts.busy ? ' disabled' : ''}${opts.busy ? ' aria-busy="true"' : ''}>${glyph}<span>${esc(label)}</span></button>`
}

const linkBtn = (label: string, act: Data, glyph = '') => `<button type="button" class="link"${data(act)}>${glyph}${esc(label)}</button>`

const loadingRow = (text: string, want?: string) => `<div${want ? data({ want }) : ''}>${row({ icon: spin(), name: text })}</div>`
const errorRow = (title: string, text: string) => row({ icon: P('alert', 'danger'), name: title, line: text, extraClass: 'wrap-lines' })

// «Тикет 01: Кнопка экспорта» → «Кнопка экспорта»: номер и так стоит в подстроке.
export function bareTitle(title: string): string {
  const match = /^[^:]{0,24}\d[^:]{0,4}:\s*(.+)$/.exec(title)
  return match ? match[1] : title
}

// Значок живой работы: крутится, пока чат работает; пульсирующая точка на паузе; предупреждение,
// если всё встало; галочка, когда прогон закончен.
function liveIcon(state: Liveness | 'finished' | 'settled'): string {
  if (state === 'finished' || state === 'settled') return P('circleCheck', 'success')
  if (state === 'running') return spin()
  if (state === 'stalled') return P('alert', 'warning')
  return ico(dot('accent'), undefined, true)
}

function chatRunning(reply: DashboardOk): boolean {
  return reply.chat?.state === 'working'
}

// Состояние чата коротким словом для шапки. offline — чат на другом Маке, который сейчас не на связи.
function chatStateText(state: string | undefined, offline = false): { text: string; tone?: Tone; hint: string } | null {
  if (offline) return { text: 'нет связи', tone: 'danger', hint: 'Мак с этим чатом не на связи' }
  switch (state) {
    case 'working':
      return { text: 'работает', tone: 'accent', hint: 'Агент работает' }
    case 'blocked':
      return { text: 'ждёт разрешения', tone: 'warning', hint: 'Агент ждёт вашего разрешения' }
    case 'waiting':
      return { text: 'ждёт ответа', tone: 'warning', hint: 'Агент ждёт вашего ответа в чате' }
    case 'done':
      return { text: 'свободен', hint: 'Агент закончил ход и ничего не делает' }
    default:
      return null
  }
}

function hostLabel(model: Model, hostId: string | null): string | null {
  return hostId ? (model.runs.hosts?.find((entry) => entry.id === hostId)?.label ?? 'другой Мак') : null
}

function chatName(reply: DashboardOk): string {
  const chat = reply.chat
  return chat ? chat.title || chat.workspaceName || 'Чат без названия' : `Чат ${reply.sessionId.slice(0, 8)} · нет в Orca`
}

// Шапка главного экрана. Заголовок «Прогресс» уже стоит в шапке Orca над панелью, поэтому слева
// только контекст: чат и серым — где он (другой Мак или рабочее пространство). Справа — состояние чата,
// «Все Маки» и настройки.
function head(model: Model, reply?: DashboardOk): string {
  const name = reply ? chatName(reply) : ''
  const host = reply ? hostLabel(model, reply.hostId) : null
  const place = host ?? (reply?.chat?.title ? reply.chat.workspaceName : null)
  const tip = reply ? joinDots([chatName(reply), host, reply.chat?.workspaceName]) : ''
  const offline = Boolean(reply?.hostId && model.runs.hosts?.find((entry) => entry.id === reply.hostId)?.status === 'offline')
  const state = chatStateText(reply?.chat?.state, offline)
  // Ответ ещё в пути: на месте названия чата — полоса заготовки.
  const waiting = !reply && !model.data.reply && !model.data.error
  return `<header class="head"><div class="title"${tip ? ` title="${esc(tip)}"` : ''}>${name ? `<span class="ctx">${esc(name)}</span>` : waiting ? sk('sk-head') : ''}${place ? `<span class="sub">· ${esc(place)}</span>` : ''}</div>${
    state ? `<span class="state" title="${esc(state.hint)}">${dot(state.tone)}<span class="state-text">${esc(state.text)}</span></span>` : ''
  }<div class="tools">${iconBtn('monitor', 'Все Маки', { act: 'nav', to: 'allmacs' })}${iconBtn(
    'settings',
    whatsNewUnseen(model) ? 'Настройки Прогресса · есть что нового' : 'Настройки Прогресса',
    { act: 'nav', to: 'settings' },
    whatsNewUnseen(model) ? 'news' : ''
  )}</div></header><div class="sep"></div>`
}

export function whatsNewUnseen(model: Model): boolean {
  return model.whatsNewSeen !== null && WHATS_NEW.length > 0 && model.whatsNewSeen !== WHATS_NEW[0].id
}

// Открыть чат: на этом Маке — сам чат; на другом — его пространство в этом окне Orca.
function chatAct(reply: DashboardOk): Data {
  return reply.hostId ? { act: 'reveal-chat', session: reply.sessionId, host: reply.hostId, workspace: reply.chat?.workspaceId ?? '' } : { act: 'reveal-chat', session: reply.sessionId }
}

function headParts(model: Model, reply?: DashboardOk): Part[] {
  const parts: Part[] = [{ key: 'head', html: head(model, reply) }]
  if (model.target)
    parts.push(
      sec(
        'pinned',
        row({
          icon: P('pin', 'muted'),
          name: 'Закреплён',
          title: `Чат ${reply ? chatName(reply) : ''} открыт из «Все Маки». Переключишься на другой чат — панель вернётся к чату в фокусе`,
          tailHtml: `${linkBtn('К чату в фокусе', { act: 'follow' })}${
            reply?.chat ? iconBtn('external', reply.hostId ? 'Открыть пространство чата на том Маке' : 'Открыть чат', chatAct(reply)) : ''
          }`
        })
      )
    )
  return parts
}

function foot(text: string, title = ''): Part {
  return {
    key: 'foot',
    html: `<footer class="foot"><span${title ? ` title="${esc(title)}"` : ''}>${esc(text)}</span>${`<button type="button" class="link"${data({ act: 'nav', to: 'allmacs' })}>Все Маки${CHEVRON}</button>`}</footer>`
  }
}

// ── экран: главный ────────────────────────────────────────────────────────────────────────
// Пустое состояние: маленькая картинка-доска (строки въезжают, галочка рисуется один раз, дуга крутится), крупная
// строка и серый текст под ней.
const HELLO_ART = `<svg class="art" viewBox="0 0 72 56" aria-hidden="true"><rect class="art-card" x="1" y="1" width="70" height="54" rx="11"/><g class="art-row r1"><circle class="art-done" cx="14" cy="15" r="4.5"/><path class="art-check" d="m11.8 15.1 1.6 1.6 2.9-3.1"/><rect class="art-line" x="24" y="12.5" width="36" height="5" rx="2.5"/></g><g class="art-row r2"><circle class="art-track" cx="14" cy="28" r="4.5"/><g class="art-spin"><path class="art-arc" d="M14 23.5a4.5 4.5 0 0 1 4.5 4.5"/></g><rect class="art-line" x="24" y="25.5" width="28" height="5" rx="2.5"/></g><g class="art-row r3"><circle class="art-pending" cx="14" cy="41" r="4.5"/><rect class="art-line dim" x="24" y="38.5" width="40" height="5" rx="2.5"/></g></svg>`

function hello(title: string, textHtml: string): string {
  return `<div class="hello"><div class="hello-art">${HELLO_ART}</div><div class="hello-title">${esc(title)}</div><p class="hello-text">${textHtml}</p></div>`
}

// Команда-пример: нажатие копирует её, значок на миг становится галочкой.
function cmdChip(command: string): string {
  return `<button type="button" class="cmd-chip" title="Скопировать команду" aria-label="Скопировать команду: ${esc(command)}"${data({ act: 'copy-text', text: command, done: 'Команда скопирована' })}><code>${esc(command)}</code><span class="cmd-ico" aria-hidden="true">${svg('copy')}${svg('check')}</span></button>`
}

function emptyNoChat(model: Model, remote: boolean, ambiguous = false): Part[] {
  return [
    ...headParts(model),
    {
      key: 'empty',
      className: 'section',
      html: hello(
        remote ? 'Чат на другом Маке' : 'Откройте чат агента',
        esc(
          ambiguous
            ? 'В этом пространстве на парном Маке несколько чатов, и Orca не сообщает этому Маку, какой из них открыт. Их прогоны — на экране «Все Маки».'
            : remote
              ? 'Этот чат идёт на парном Маке, а «Прогресс» там не отвечает. Его прогоны видны на экране «Все Маки», когда плагин установлен на том Маке.'
              : 'У каждого чата свой прогон. Перейдите в чат, где агент ведёт прогресс, — он появится здесь.'
        )
      )
    },
    foot('Нет чата')
  ]
}

function emptyNoRun(model: Model, reply: DashboardOk): Part[] {
  return [
    ...headParts(model, reply),
    {
      key: 'empty',
      className: 'section',
      html: `${hello('В этом чате пока нет прогона', esc('Попросите агента «веди прогресс по тикетам с оценками» — он появится здесь с оценками, вопросами и результатами.'))}
        <div class="cmds" role="group" aria-label="Команды-примеры">${cmdChip('orca-progress start "Экспорт отчётов"')}${cmdChip('orca-progress ticket add "Тикет 01: Кнопка экспорта" --estimate 60')}</div>
        <p class="note">Прогресс хранится вне репозитория, в <span class="path">${esc(reply.file)}</span>, так что git его не видит.</p>`
    },
    foot(`Чат ${reply.sessionId.slice(0, 8)}`, reply.file)
  ]
}

// ── заготовка, пока ответ в пути ───────────────────────────────────────────────────────────
// Панель при переходе в другой чат меняется сразу (main.ts): пока его ответ в пути, на тех же местах, что у прогона
// (шапка, итог, полоса, тикеты), — серые полосы с бликом, и ответ встаёт на их место без скачка.
const SK_ROWS: [string, string][] = [
  ['w70', 'w40'],
  ['w60', 'w30'],
  ['w80', 'w50'],
  ['w50', 'w30']
]
const skRows = (rows = SK_ROWS) => rows.map(([main, sub]) => `<div class="row sk-row">${sk('sk-ico')}<span class="sk-lines">${sk(`sk-t ${main}`)}${sk(`sk-t sk-sub ${sub}`)}</span></div>`).join('')

export function skeletonHome(model: Model): Part[] {
  return [
    ...headParts(model),
    {
      key: 'summary',
      className: 'section sk-wrap',
      html: `${srOnly('Загружаю прогресс…')}<div class="hero">${sk('sk-h w70')}${sk('sk-t w40')}</div><div class="hero-progress first">${sk('sk-pct')}${sk('sk-t sk-stats w30')}</div>${sk('sk-meter')}`
    },
    { key: 'tickets', className: 'section sk-wrap', html: `<div class="group-h">${sk('sk-label')}</div>${skRows()}` }
  ]
}

export function renderHome(model: Model): Part[] {
  const { data: d0 } = model
  if (!d0.reply) {
    if (d0.error) return [...headParts(model), sec('err', errorRow('Не удалось прочитать прогресс', d0.error))]
    return skeletonHome(model)
  }
  if ('none' in d0.reply) return emptyNoChat(model, Boolean(d0.reply.remote), Boolean(d0.reply.ambiguous))
  const reply = d0.reply
  if (!reply.configured) return emptyNoRun(model, reply)
  const d = reply.dashboard
  const now = model.now
  const liveness = livenessOf(d, chatRunning(reply))
  const parts: Part[] = headParts(model, reply)

  parts.push(sec('summary', summary(d, liveness, now)))
  if (d.issues.length) {
    const shown = d.issues.slice(0, 5)
    const more = d.issues.length - shown.length
    parts.push(
      sec(
        'issues',
        row({
          icon: P('fileWarning', 'warning'),
          name: `Пропущено ${d.issues.length} ${plural(d.issues.length, 'строка', 'строки', 'строк')} в файле`,
          line: `${shown.map((issue) => `строка ${issue.line} (${issue.reason})`).join(', ')}${more ? ` и ещё ${more}` : ''}`,
          title: reply.file,
          extraClass: 'wrap-lines'
        })
      )
    )
  }
  if (d.stuck.length) parts.push(sec('stuck', stuckSection(d.stuck, now), 'attn danger'))
  if (d.questions.open.length) parts.push(sec('questions', questionsSection(model, d.questions.open, now), 'attn'))
  parts.push(sec('tickets', ticketsSection(model, d, liveness)))
  const history = d.activity.length + d.questions.answered.length + d.deliverables.length
  if (history || reply.earlierCount) parts.push(sec('history', historySection(model, d)))
  parts.push(foot(d.updatedAt ? `Обновлено ${ago(d.updatedAt, now)}` : `Чат ${reply.sessionId.slice(0, 8)}`, `Чат ${reply.sessionId.slice(0, 8)} · ${reply.file}`))
  return parts
}

// Итог прогона: название крупно, подзаголовок, большой процент с «готово» и цифрами справа, полоса
// по тикетам, под ней одна строка состояния (итог прогона или что агент делает сейчас).
function summary(d: Dashboard, liveness: Liveness, now: number): string {
  const noun = itemNoun(d.run?.itemLabel ?? 'Ticket')
  let html = ''
  if (d.run)
    html += `<div class="hero"><div class="hero-title" title="${esc(d.run.title)}">${esc(d.run.title)}</div>${d.run.subtitle ? `<div class="hero-sub">${esc(d.run.subtitle)}</div>` : ''}</div>`
  const counted = d.tickets.filter((ticket) => ticket.status !== 'skipped')
  if (counted.length) {
    const done = counted.filter((ticket) => ticket.status === 'done').length
    const p = d.progress
    const count = `${done} из ${counted.length} ${plural(counted.length, noun.genOne, noun.genMany, noun.genMany)}`
    let stats = count
    let tip = count
    if (p.totalMin > 0) {
      if (p.tookMin !== undefined) {
        stats = joinDots([count, `ушло ${formatMinutesRu(p.tookMin)}`])
        tip = joinDots([stats, `оценка ${formatMinutesRu(p.totalMin)}`])
      } else {
        const left = p.totalMin - p.doneMin
        stats = joinDots([`${p.doneMin < 1 ? '0 мин' : formatMinutesRu(p.doneMin)} из ${formatMinutesRu(p.totalMin)}`, left >= 1 && `осталось ~${formatMinutesRu(left)}`])
        tip = joinDots([count, stats])
      }
    }
    html += `<div class="hero-progress${d.run ? '' : ' first'}" title="${esc(tip)}"><span class="hero-pct">${ring(p.percent, 'hero-ring', 'pct')}<b${data({ num: 'pct', val: p.percent, suffix: '%' })}>${esc(`${p.percent}%`)}</b><span>готово</span></span><span class="hero-stats">${esc(stats)}</span></div>`
    if (p.totalMin > 0) html += meter(d, liveness, now)
  }
  const state = statusLineState(d, liveness)
  const rows: string[] = []
  if (d.run?.finished)
    rows.push(row({ icon: P('circleCheck', 'success'), name: 'Завершён', dim: ago(d.run.finished.at, now), line: d.run.finished.outcome, extraClass: 'wrap-lines outcome' }))
  else if (d.ticker)
    rows.push(
      keyed(
        'ticker',
        row({ icon: liveIcon(state), name: d.ticker.text, meta: since(d.ticker.since, now), title: d.ticker.text, extraClass: state === 'running' ? 'ticker live' : 'ticker' })
      )
    )
  if (liveness === 'stalled' && d.updatedAt && !d.run?.finished)
    rows.push(
      row({
        icon: P('alert', 'warning'),
        name: 'Возможно, работа встала',
        line: `Нет новостей ${formatMinutesRu(minutesSince(d.updatedAt, now))}`,
        title: 'Пункты в работе показаны с предупреждением до следующего обновления.'
      })
    )
  return html + (rows.length ? `<div class="hero-status">${rows.join('')}</div>` : '')
}

// Полоса прогона: сегмент на тикет, ширина — оценка. Готовый — залит, в работе — доля по отчёту
// задачи или по времени, заблокированный — красноватый.
function meter(d: Dashboard, liveness: Liveness, now: number): string {
  const segments = d.progress.segments
    .map((segment) => {
      const flex = Math.max(1, segment.estimateMin)
      if (segment.status === 'done') return `<i class="done"${data({ flex })}><b></b></i>`
      if (segment.status === 'working') {
        const ticket = d.tickets.find((entry) => entry.id === segment.id)
        const share =
          segment.reported !== undefined
            ? segment.reported * 100
            : ticket?.workingSince && ticket.estimateMin > 0
              ? Math.min(95, (minutesSince(ticket.workingSince, now) / ticket.estimateMin) * 100)
              : 0
        return `<i class="work"${data({ flex })}><b${data({ w: Math.max(liveness === 'running' ? 3 : 0, Math.round(share * 10) / 10) })}></b></i>`
      }
      if (segment.status === 'blocked' && !segment.waiting) return `<i class="blocked"${data({ flex })}><b></b></i>`
      if (segment.reported !== undefined) return `<i class="work"${data({ flex })}><b${data({ w: Math.round(segment.reported * 1000) / 10 })}></b></i>`
      return `<i${data({ flex })}><b></b></i>`
    })
    .join('')
  return `<div class="meter${liveness === 'running' ? ' live' : ''}" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${d.progress.percent}">${segments}</div>`
}

function stuckLine(item: StuckItem, now: number): string {
  const word = item.kind === 'blocked' ? 'заблокирован' : 'застрял'
  const reason = item.kind === 'overdue' ? `нет новостей дольше оценки ${formatMinutesRu(item.estimateMin)}` : item.kind === 'blocked' ? (item.note ?? '') : item.reason
  return joinDots([`<span class="t-danger">${word}</span>`, reason && esc(reason), esc(ago(item.since, now))])
}

function stuckSection(items: StuckItem[], now: number): string {
  return `${keyed('gh:stuck', groupHeader('Застряло', { count: items.length, countTone: 'danger' }))}${items
    .map((item) =>
      keyed(
        `s:${item.key}`,
        row({
          icon: Pm('alert', 'danger', 'alarm'),
          name: bareTitle(item.title),
          lineHtml: stuckLine(item, now),
          act: item.ticketId ? { act: 'nav', to: 'ticket', id: item.ticketId } : undefined,
          title: item.title
        })
      )
    )
    .join('')}`
}

// Подстрока вопроса в списке: что с ним сейчас.
function questionLine(question: Question, now: number): string {
  const given = question.given
  if (given) {
    if (given.state === 'queued') return 'Ответ ждёт конца хода'
    if (given.state === 'held') return '<span class="t-warning">Ответ не отправлен</span> · повторить'
    return `Ответ отправлен · ${esc('words' in given.answer ? 'свой ответ' : given.answer.choice)}`
  }
  const first = question.state === 'building' ? `Строит вариант ${esc(question.recommended)}` : question.state === 'stopped' ? 'Агент ждёт ответа' : 'Ждёт вас'
  return joinDots([first, esc(since(question.askedAt, now)), question.big && 'большой вопрос'])
}

function questionsSection(model: Model, questions: Question[], now: number): string {
  return `${keyed('gh:questions', groupHeader('Вопросы', { count: questions.length, countTone: 'warning' }))}${questions
    .map(
      (question) =>
        keyed(
          `q:${question.id}`,
          row({
            icon: question.given ? P('question', 'accent') : Pm('question', 'accent', 'nudge'),
            name: question.question || question.title,
            wrap: true,
            lineHtml: qid(question.id) + questionLine(question, now),
            act: { act: 'nav', to: 'question', id: question.id },
            title: question.title
          })
        ) + quickAnswers(model, question)
    )
    .join('')}`
}

// Ответ одним нажатием прямо из списка: вариант уходит агенту, как кнопка «отправить» в вопросе.
// Только пока ответа нет и вариантов немного; остальное — на экране вопроса.
export const QUICK_MAX = 4
export function quickAnswers(model: Model, question: Question): string {
  if (question.answer || (question.given && question.given.state !== 'held')) return ''
  const options = question.options.filter((option) => answerMessage(question, { choice: option.letter }) !== null)
  if (!options.length || options.length > QUICK_MAX) return ''
  return `<div class="quick" role="group" aria-label="Ответить на ${esc(question.id)}">${options
    .map((option) => {
      const busy = model.busy.has(`${question.id}:${option.letter}`)
      const recommended = option.letter === question.recommended
      const tip = `Отправить агенту: ${question.id} ${option.letter} — ${option.label}${recommended ? ' (рекомендует агент)' : ''}`
      return `<button type="button" class="qa${recommended ? ' rec' : ''}" title="${esc(tip)}" aria-label="${esc(tip)}"${data({ act: 'send-choice', id: question.id, letter: option.letter })}${
        busy ? ' disabled aria-busy="true"' : ''
      }><b>${esc(option.letter)}</b><span class="qa-label">${esc(option.label)}</span>${busy ? spinner() : svg('send')}</button>`
    })
    .join('')}</div>`
}

function workedMin(ticket: Ticket, now: number): number {
  return ticketTimeline(ticket, now)
    .filter((step) => step.status === 'working')
    .reduce((sum, step) => sum + (step.minutes ?? 0), 0)
}

function ticketIcon(ticket: Ticket, liveness: Liveness, stuck: boolean): string {
  if (ticket.waitingFor) return Pm('waiting', 'muted', 'waiting')
  if (stuck && ticket.status !== 'done' && ticket.status !== 'skipped') return Pm('alert', 'danger', 'alarm')
  switch (ticket.status) {
    case 'done':
      return Pm('check', 'success', 'ok')
    case 'working':
      return liveIcon(liveness)
    case 'blocked':
      return Pm('alert', 'danger', 'alarm')
    case 'skipped':
      return P('circleSlash', 'muted')
    default:
      return Pm('circle', 'muted', 'pending')
  }
}

function ticketRow(ticket: Ticket, liveness: Liveness, now: number, stuck: StuckItem | undefined, deliverables: number): string {
  const worked = workedMin(ticket, now)
  const bits: string[] = [esc(ticket.id)]
  const progress = ticket.progress
  if (ticket.status === 'done') bits.push(worked >= 1 ? `готово за ${esc(formatMinutesRu(worked))}` : 'готово')
  else if (ticket.status === 'skipped') bits.push('пропущен')
  else if (stuck) bits.push(stuckLine(stuck, now))
  else if (ticket.status === 'blocked') bits.push(joinDots(['<span class="t-danger">заблокирован</span>', ticket.note && esc(ticket.note)]))
  else if (ticket.waitingFor) bits.push(`ждёт ${esc(ticket.waitingFor.id)}`)
  else if (ticket.status === 'working') {
    if (progress && (progress.detail || progress.eta)) {
      const eta = progress.eta ? formatEtaRu(progress.eta, now) : null
      if (progress.detail) bits.push(esc(progress.detail))
      if (eta) bits.push(eta.past ? `<span class="t-warning">${esc(eta.left)}</span>` : esc(eta.left))
    } else {
      if (ticket.stage) bits.push(esc(ticket.stage))
      const over = worked - ticket.estimateMin >= 1
      const time = `${worked < 1 ? '0 мин' : formatMinutesRu(worked)} из ${formatMinutesRu(ticket.estimateMin)}`
      bits.push(over ? `<span class="t-danger">${esc(time)}</span>` : esc(time))
    }
  } else bits.push('не начат')
  if (ticket.note && ticket.status !== 'blocked' && !isFinished(ticket)) bits.push(esc(ticket.note))
  if (deliverables) bits.push(`${deliverables} ${plural(deliverables, 'результат', 'результата', 'результатов')}`)
  const percent = ticket.status === 'working' && progress?.percent !== undefined ? formatPercentRu(progress.percent) : null
  // Полоска «сколько из оценки» у тикета в работе: доля по отчёту задачи, иначе отработанное время; перебор — красная.
  const over = worked - ticket.estimateMin >= 1
  const share = progress?.percent ?? (ticket.estimateMin > 0 ? (worked / ticket.estimateMin) * 100 : 0)
  const barHtml = ticket.status === 'working' && !stuck ? bar(over && progress?.percent === undefined ? 100 : share, over && progress?.percent === undefined ? 'danger' : 'accent') : undefined
  return keyed(
    `t:${ticket.id}`,
    row({
      icon: ticketIcon(ticket, liveness, Boolean(stuck)),
      name: bareTitle(ticket.title),
      done: ticket.status === 'done',
      struck: ticket.status === 'skipped',
      lineHtml: joinDots(bits),
      barHtml,
      val: percent ?? formatMinutesRu(ticket.estimateMin),
      valMuted: percent === null,
      act: { act: 'nav', to: 'ticket', id: ticket.id },
      title: `${ticket.title} — ${ticket.waitingFor ? `ждёт ${ticket.waitingFor.id}` : STATUS[ticket.status]}`
    })
  )
}

function ticketsSection(model: Model, d: Dashboard, liveness: Liveness): string {
  const noun = itemNoun(d.run?.itemLabel ?? 'Ticket')
  const header = keyed('gh:tickets', groupHeader(noun.heading, { count: d.tickets.length }))
  if (!d.tickets.length) return `${header}<p class="note">Пока нет: агент добавит ${esc(noun.genMany)} с оценками.</p>`
  const stuckBy = new Map<string, StuckItem>()
  for (const item of d.stuck) if (item.ticketId && !stuckBy.has(item.ticketId)) stuckBy.set(item.ticketId, item)
  const deliverables = (id: string) => d.deliverables.filter((entry) => entry.ticketId === id).length
  const one = (ticket: Ticket) => ticketRow(ticket, liveness, model.now, stuckBy.get(ticket.id), deliverables(ticket.id))
  const finished = finishedToFold(d.tickets)
  if (!finished.length) return header + d.tickets.map(one).join('')
  const done = finished.filter((ticket) => ticket.status === 'done').length
  const skipped = finished.length - done
  const estimate = finished.reduce((sum, ticket) => sum + (ticket.status === 'done' ? ticket.estimateMin : 0), 0)
  const fold = `<button type="button" class="row go fold"${data({ k: 'fold' })} aria-expanded="${model.finishedShown}"${data({ act: 'toggle-finished' })}>${
    done ? Pm('check', 'success', 'ok') : P('circleSlash', 'muted')
  }<span class="main"><span class="name">${done ? `Готово ${done}` : `Пропущено ${skipped}`}${done && skipped ? `<span class="dim"> · ${skipped} ${plural(skipped, 'пропущен', 'пропущено', 'пропущено')}</span>` : ''}</span></span>${
    estimate ? `<span class="val muted">${esc(formatMinutesRu(estimate))}</span>` : ''
  }<span class="chev" aria-hidden="true">${svg(model.finishedShown ? 'up' : 'down')}</span></button>`
  return header + fold + (model.finishedShown ? finished.map(one).join('') : '') + d.tickets.filter((ticket) => !isFinished(ticket)).map(one).join('')
}

function historySection(model: Model, d: Dashboard): string {
  const tabs: { id: HistoryTab; label: string; count?: number }[] = [
    // Счётчик на вкладке — только когда там что-то есть.
    { id: 'activity', label: 'Активность', count: d.activity.length },
    { id: 'answered', label: 'Ответы', count: d.questions.answered.length },
    { id: 'deliverables', label: 'Результаты', count: d.deliverables.length }
  ]
  for (const entry of tabs) if (!entry.count) entry.count = undefined
  const tab = model.historyTab
  const limit = model.historyLimit[tab]
  const now = model.now
  let body = ''
  if (tab === 'activity') {
    body = d.activity.length
      ? `<div class="feed">${d.activity
          .slice(0, limit)
          .map((entry) => keyed(`a:${entry.id}`, row({ icon: feedDot(), name: entry.text, wrap: true, extraClass: 'full', line: joinDots([ago(entry.at, now), entry.ticketId]) })))
          .join('')}</div>` + showMore(d.activity.length, limit, tab)
      : `<p class="note">Пока нет активности.</p>`
  } else if (tab === 'answered') {
    body = d.questions.answered.length
      ? d.questions.answered
          .slice(0, limit)
          .map((question) => answeredRow(question, now))
          .join('') + showMore(d.questions.answered.length, limit, tab)
      : `<p class="note">Пока нет отвеченных вопросов.</p>`
  } else {
    const count = reply(model)?.earlierCount ?? 0
    body = d.deliverables.length
      ? `<div class="files">${deliverableRows(model, d.deliverables.slice(0, limit), true)}</div>` + showMore(d.deliverables.length, limit, tab)
      : `<p class="note">${count ? 'У текущей задачи пока нет результатов.' : 'Пока нет результатов.'}</p>`
    if (count) {
      const earlier = model.earlier
      body += groupHeader('Ранее в этом чате', { count, collapse: { act: { act: 'toggle-earlier' }, open: Boolean(earlier) } })
      if (earlier) {
        body += `<div class="files">${earlier.entries.map((entry, i) => {
          const line = joinDots([formatTimeOfDayRu(entry.addedAt, now), entry.runTitle, shortWhere(entry)])
          return keyed(`prev:${entry.id}`, attachmentRow(model, deliverableAttachment(entry), line, i < THUMBS))
        }).join('')}</div>`
        if (earlier.error) body += errorRow('Не удалось загрузить результаты', earlier.error)
        if (earlier.loading) body += loadingRow('Загружаю результаты…')
        else if (earlier.entries.length < count) body += `<div class="note in">${linkBtn(earlier.error ? 'Повторить' : 'Показать ещё', { act: 'more-earlier' }, svg('down'))}</div>`
      }
    }
  }
  return seg('history-tab', tabs, tab) + body
}


function answeredRow(question: Question, now: number): string {
  const answer = question.answer!
  const chosen = question.options.find((option) => option.letter === answer.choice)
  return keyed(
    `qa:${question.id}`,
    row({
      icon: P('check', 'success'),
      name: '',
      nameHtml: `${esc(answer.choice)}${chosen ? `<span class="dim"> · ${esc(chosen.label)}</span>` : ''}`,
      lineHtml: qid(question.id) + esc(joinDots([question.title, formatTimeOfDayRu(answer.at, now)])),
      act: { act: 'nav', to: 'question', id: question.id },
      title: question.question
    })
  )
}

function showMore(total: number, limit: number, tab: string): string {
  if (total <= PAGE) return ''
  if (total > limit) return `<div class="note in">${linkBtn(`Показать ещё ${Math.min(PAGE, total - limit)}`, { act: 'more', tab }, svg('down'))}</div>`
  return `<div class="note in">${linkBtn('Свернуть', { act: 'fewer', tab }, svg('up'))}</div>`
}

export function attachmentIconName(attachment: Attachment): IconName {
  if (attachment.url) return 'link'
  if (attachment.kind === 'folder' || /[\\/]$/.test(attachment.path ?? '')) return 'folder'
  const path = attachment.path ?? ''
  const kind = previewKind(path)
  if (kind === 'image' || attachment.kind === 'screenshot') return 'image'
  if (kind === 'video') return 'film'
  if (kind === 'pdf') return 'bookOpen'
  if (kind === 'html') return 'globe'
  if (/\.(mp3|m4a|aac|wav|flac|ogg|oga|opus)$/i.test(path)) return 'music'
  if (attachment.kind === 'report' || textFormat(path)) return 'fileText'
  if (path && openWay(path) === 'editor') return 'fileCode'
  return 'file'
}

const isImage = (attachment: Attachment) => isPanelImage(attachment.path)

// Что делает нажатие на строку вложения: ссылка — в браузере; папка — список её файлов в панели;
// картинка и текст — превью в панели; страница, PDF, видео, звук — вкладка Orca; код — редактор Orca;
// прочее — Finder.
export function attachmentAct(attachment: Attachment): { act: Data; inPanel: boolean } {
  if (attachment.url) return { act: { act: 'open-url', url: attachment.url }, inPanel: false }
  const path = attachment.path ?? ''
  if (attachment.kind === 'folder' || /[\\/]$/.test(path)) return { act: { act: 'nav', to: 'folder', ref: attachment.ref, title: attachment.title }, inPanel: true }
  if (isImage(attachment) || textFormat(path)) return { act: { act: 'nav', to: 'preview', ref: attachment.ref, title: attachment.title }, inPanel: true }
  return { act: { act: 'open-file', ref: attachment.ref }, inPanel: false }
}

// Сколько миниатюр картинок грузить в одном списке.
const THUMBS = 12

// Строка файла или ссылки: нажатие открывает (attachmentAct). У картинки — миниатюра 32×24 (грузится,
// пока строка на экране: data-want), у остального — простой значок. Копировать путь, исходник страницы и
// Finder появляются при наведении или фокусе. Файл другого Мака открывается потоком с того Мака, без Finder.
function attachmentRow(model: Model, attachment: Attachment, line: string, thumb = true): string {
  const image = isImage(attachment)
  const remote = Boolean(reply(model)?.hostId)
  const { act, inPanel } = attachmentAct(attachment)
  const preview = image ? model.previews.get(attachment.ref) : undefined
  const glyph =
    preview && 'kind' in preview && preview.kind === 'image'
      ? `<span class="ico thumb" aria-hidden="true"><img alt="" src="${esc(preview.dataUrl)}"></span>`
      : image && thumb && !preview
        ? `<span class="ico plain t-muted"${data({ want: attachment.ref })} aria-hidden="true">${svg('image')}</span>`
        : P(attachmentIconName(attachment), 'muted')
  const path = attachment.path
  const tail = `${path ? iconBtn('copy', 'Скопировать путь', { act: 'copy-text', text: path, done: 'Путь скопирован' }) : ''}${
    path && hasSource(path) ? iconBtn('fileCode', 'Открыть как код', { act: 'open-file', ref: attachment.ref, source: true, title: attachment.title }) : ''
  }${path && !remote ? iconBtn('folder', 'Показать в Finder', { act: 'reveal-file', ref: attachment.ref }) : ''}${
    attachment.url ? iconBtn('external', 'Открыть ссылку', { act: 'open-url', url: attachment.url }) : ''
  }`
  return row({ icon: glyph, name: attachment.title, line, act, chevron: inPanel, tailHtml: tail, title: attachment.url ?? attachment.path ?? '', extraClass: 'hover-tail' })
}

function reply(model: Model): DashboardOk | null {
  const value = model.data.reply
  return value && !('none' in value) ? value : null
}

// Где лежит результат, коротко: имя файла или ссылка без протокола. Если имя файла и есть название
// строки — с папкой над ним («docs/export.md»). Полный путь — в подсказке строки.
function shortWhere(attachment: { url?: string | null; path?: string | null; title?: string }): string {
  if (attachment.url) return attachment.url.replace(/^https?:\/\//, '')
  if (!attachment.path) return ''
  const name = baseName(attachment.path)
  if (name !== attachment.title) return name
  const parent = baseName(attachment.path.replace(/[\\/]*[^\\/]+[\\/]?$/, ''))
  return parent ? `${parent}/${name}` : name
}

function currentAttachment(model: Model, entry: Deliverable): Attachment {
  const run = reply(model)?.resultRun
  const file = deliverableAttachment(entry)
  return run ? { ...file, ref: `${entry.id}@${run}` } : file
}

function resultAttachments(model: Model, ref: string): Attachment[] {
  const current = reply(model)
  if (!current) return []
  const run = ref.split('@')[1]
  if (!run) return current.dashboard.deliverables.map(deliverableAttachment)
  if (run === current.resultRun) return current.dashboard.deliverables.map((item) => currentAttachment(model, item))
  return (model.earlier?.entries ?? []).filter((item) => item.id.endsWith('@' + run)).map(deliverableAttachment)
}

function deliverableRows(model: Model, deliverables: Deliverable[], withTicket: boolean): string {
  return deliverables
    .map((deliverable, index) => {
      const line = joinDots([withTicket && deliverable.ticketId, formatTimeOfDayRu(deliverable.addedAt, model.now), shortWhere(deliverable)])
      return keyed(`d:${deliverable.id}`, attachmentRow(model, currentAttachment(model, deliverable), line, index < THUMBS))
    })
    .join('')
}

// Подпись «Назад»: откуда пришли.
function backLabel(model: Model, fallback: string): string {
  const parent = model.stack[model.stack.length - 2]
  if (!parent || parent.kind === 'home') return fallback
  if (parent.kind === 'ticket' || parent.kind === 'question') return parent.id
  if (parent.kind === 'allmacs') return 'Все Маки'
  if (parent.kind === 'settings') return 'Настройки'
  if (parent.kind === 'folder' || parent.kind === 'preview') return parent.title
  return 'Назад'
}

// ── экран: тикет ──────────────────────────────────────────────────────────────────────────
export function renderTicket(model: Model, id: string): Part[] {
  const reply = model.data.reply
  if (!reply && !model.data.error) return [{ key: 'sub', html: subhead(backLabel(model, 'Прогресс')) }, sec('loading', `${srOnly('Загружаю тикет…')}${skRows(SK_ROWS.slice(0, 3))}`, 'sk-wrap')]
  if (!reply || 'none' in reply) return [{ key: 'sub', html: subhead(backLabel(model, 'Прогресс')) }, sec('gone', `<p class="note">Нет данных.</p>`)]
  const d = reply.dashboard
  const ticket = d.tickets.find((entry) => entry.id === id)
  const noun = itemNoun(d.run?.itemLabel ?? 'Ticket')
  const back = backLabel(model, noun.heading)
  if (!ticket) return [{ key: 'sub', html: subhead(back) }, sec('gone', `<p class="note">${esc(id)} больше нет в этом прогоне.</p>`)]
  const now = model.now
  const liveness = livenessOf(d, chatRunning(reply))
  const story = ticketStory(
    ticket,
    {
      deliverables: d.deliverables,
      questions: [...d.questions.open, ...d.questions.answered].sort((a, b) => Date.parse(a.askedAt) - Date.parse(b.askedAt)),
      activity: [...d.activity].reverse()
    },
    now
  )
  const stuck = d.stuck.find((item) => item.ticketId === ticket.id)
  const over = story.workedMin - ticket.estimateMin >= 1
  const progress = ticket.progress
  const percent = ticket.status === 'working' && progress?.percent !== undefined ? progress.percent : undefined
  const time = `${story.workedMin < 1 ? '0 мин' : formatMinutesRu(story.workedMin)} из ${formatMinutesRu(ticket.estimateMin)}`
  const statusWord = ticket.waitingFor ? `Ждёт ${esc(ticket.waitingFor.id)}` : stuck ? '<span class="t-danger">Застрял</span>' : ticket.status === 'blocked' ? '<span class="t-danger">Заблокирован</span>' : esc(STATUS[ticket.status])
  // Шапка тикета как у прогона: название крупно, под ним состояние; при отчёте задачи — большой процент.
  const timeHtml = over ? `<span class="t-danger">${esc(time)}</span>` : esc(time)
  const statusHtml = joinDots([statusWord, ticket.status === 'working' && ticket.stage && esc(ticket.stage), percent === undefined && timeHtml])
  const lead = `<div class="hero" title="${esc(`${ticket.title} — отработано ${formatMinutesRu(story.workedMin)} при оценке ${formatMinutesRu(ticket.estimateMin)}`)}"><div class="hero-title">${esc(bareTitle(ticket.title))}</div><div class="hero-sub status">${ticketIcon(ticket, liveness, Boolean(stuck))}<span>${statusHtml}</span></div></div>${
    percent !== undefined ? `<div class="hero-progress"><span class="hero-pct"><b>${esc(formatPercentRu(percent))}</b><span>готово</span></span><span class="hero-stats">${timeHtml}</span></div>` : ''
  }${stages(ticket)}`
  // Полоса: доля по отчёту задачи, иначе отработанное время против оценки (перебор — красным).
  let bar = ''
  if (percent !== undefined) bar = `<div class="meter"><i class="work"${data({ flex: 1 })}><b${data({ w: Math.round(percent * 10) / 10 })}></b></i></div>`
  else if (story.workedMin >= 1 || ticket.status === 'done') {
    const inside = Math.min(story.workedMin, ticket.estimateMin)
    const fill = ticket.status === 'done' ? 'done' : 'work'
    bar = `<div class="meter"><i class="${fill}"${data({ flex: Math.max(1, ticket.estimateMin) })}><b${data({ w: ticket.estimateMin ? Math.round((inside / ticket.estimateMin) * 1000) / 10 : 100 })}></b></i>${
      over ? `<i class="blocked"${data({ flex: Math.max(1, Math.round(story.workedMin - ticket.estimateMin)) })}><b></b></i>` : ''
    }</div>`
  }
  const rows: string[] = []
  if (progress?.eta) {
    const eta = formatEtaRu(progress.eta, now)
    rows.push(row({ icon: P('clock', eta.past ? 'warning' : 'muted'), name: eta.left[0]!.toUpperCase() + eta.left.slice(1), meta: eta.around }))
  }
  if (progress && (progress.detail || !progress.eta)) rows.push(row({ icon: P('fileText', 'muted'), name: progress.detail ?? 'Отчёт задачи', meta: ago(progress.at, now), title: progress.detail }))
  const ticker =
    d.ticker && ticket.status === 'working' && (d.ticker.by ? d.ticker.by === ticket.agentId : d.tickets.filter((entry) => entry.status === 'working').length === 1) ? d.ticker : null
  if (ticker) rows.push(row({ icon: liveIcon(liveness), name: ticker.text, meta: since(ticker.since, now), title: ticker.text }))
  if (ticket.waitingFor) rows.push(row({ icon: Pm('waiting', 'muted', 'waiting'), name: `Ждёт ${ticket.waitingFor.id}`, line: bareTitle(ticket.waitingFor.title) }))
  if (stuck) {
    const reason = stuck.kind === 'overdue' ? `Нет новостей дольше оценки ${formatMinutesRu(stuck.estimateMin)}` : stuck.kind === 'blocked' ? (stuck.note ?? '') : stuck.reason
    rows.push(row({ icon: Pm('alert', 'danger', 'alarm'), name: stuck.kind === 'blocked' ? 'Заблокирован' : 'Застрял', line: joinDots([reason, ago(stuck.since, now)]), extraClass: 'wrap-lines' }))
  }
  if (ticket.note) rows.push(row({ icon: P('message', 'muted'), name: ticket.note, wrap: true }))

  // Чат и спека.
  const links: string[] = []
  const chat = reply.chat
  if (ticket.agentId) {
    // Последний ход агента закончился ошибкой — пометка, как у агента тикета в Paseo.
    const failed = chat?.lastOutcome === 'failure' && chat.state !== 'working'
    const lineHtml = failed
      ? '<span class="t-danger">последний ход закончился ошибкой</span>'
      : chat?.state === 'blocked'
        ? '<span class="t-warning">ждёт вашего разрешения</span>'
        : undefined
    const icon = failed ? P('alert', 'danger') : P('bot', 'muted')
    if (chat)
      links.push(
        row({
          icon,
          name: reply.hostId ? 'Открыть пространство чата' : 'Открыть чат',
          dim: chat.title || 'Чат без названия',
          lineHtml: lineHtml ?? (reply.hostId ? `на ${esc(hostLabel(model, reply.hostId) ?? 'другом Маке')}` : undefined),
          act: chatAct(reply),
          title: reply.hostId ? 'Чат на другом Маке: Orca откроет его пространство в этом окне' : undefined
        })
      )
    else links.push(row({ icon, name: reply.hostId ? 'Чат на другом Маке' : 'Чата нет в Orca', lineHtml }))
  }
  const source = ticketSourceAttachment(ticket)
  if (source) {
    if (source.url) links.push(row({ icon: P('link', 'muted'), name: 'Спека', dim: source.url.replace(/^https?:\/\//, ''), act: { act: 'open-url', url: source.url }, title: source.url }))
    else
      links.push(
        row({
          icon: P(attachmentIconName(source), 'muted'),
          name: 'Спека',
          dim: source.path ? baseName(source.path) : source.title,
          act: attachmentAct(source).act,
          tailHtml: source.path ? iconBtn('copy', 'Скопировать путь', { act: 'copy-text', text: source.path, done: 'Путь скопирован' }) : '',
          title: source.path,
          extraClass: 'hover-tail'
        })
      )
  }

  // История: этапы и активность вместе, свежие сверху.
  type Entry = { at: number; html: string }
  const timeline = story.timeline
  const entries: Entry[] = timeline.map((step, index) => {
    const last = index === timeline.length - 1
    const waiting = last && ticket.waitingFor && step.status === 'blocked'
    const label = waiting ? `Ждёт ${ticket.waitingFor!.id}` : timelineLabel(step.label)
    const current = last && step.minutes !== null
    const minutes = step.minutes !== null ? (current ? `${formatMinutesRu(step.minutes)} пока` : formatMinutesRu(step.minutes)) : ''
    return {
      at: Date.parse(step.at),
      html: keyed(
        `tl:${step.at}:${step.label.kind}`,
        row({
          icon: feedDot(),
          name: label,
          line: joinDots([formatTimeOfDayRu(step.at, now), minutes]),
          line2Html: step.notes.length ? step.notes.map(esc).join(' · ') : undefined,
          extraClass: step.notes.length ? 'wrap-lines' : undefined
        })
      )
    }
  })
  for (const entry of story.activity)
    entries.push({
      at: Date.parse(entry.at),
      html: keyed(`a:${entry.id}`, row({ icon: feedDot(), name: entry.text, wrap: true, extraClass: 'full', lineHtml: joinDots([esc(formatTimeOfDayRu(entry.at, now)), linkNote(entry.link)]) }))
    })
  // Свежие сверху; при равном времени — записанное позже выше.
  const order = new Map(entries.map((entry, index) => [entry, index]))
  entries.sort((a, b) => b.at - a.at || order.get(b)! - order.get(a)!)
  const byTimeIn = (items: { link: Link }[]) => items.some((item) => item.link === 'by-time')

  const tabs: { id: StoryTab; label: string; count?: number }[] = [
    { id: 'timeline', label: 'История', count: entries.length },
    { id: 'questions', label: 'Вопросы', count: story.questions.length },
    { id: 'deliverables', label: 'Результаты', count: story.deliverables.length }
  ]
  for (const entry of tabs) if (!entry.count) entry.count = undefined
  const chosen = model.ticketTabs.get(`${reply.sessionId}:${ticket.id}`)
  const tab = tabs.find((entry) => entry.id === chosen)?.id ?? 'timeline'
  let body = ''
  if (tab === 'timeline') body = `<div class="feed">${entries.map((entry) => entry.html).join('')}</div>`
  else if (tab === 'questions')
    body = story.questions.length
      ? story.questions
          .map((question) => {
            const answer = question.answer
            const picked = answer ? question.options.find((option) => option.letter === answer.choice) : undefined
            return keyed(
              `sq:${question.id}`,
              row({
                icon: answer ? P('check', 'success') : P('question', 'accent'),
                name: question.title || question.question,
                lineHtml:
                  qid(question.id) +
                  (answer
                    ? joinDots([`Ответ ${esc(answer.choice)}${picked ? ` · ${esc(picked.label)}` : ''}`, linkNote(question.link)])
                    : joinDots([questionLine(question, now), linkNote(question.link)])),
                act: { act: 'nav', to: 'question', id: question.id }
              })
            )
          })
          .join('')
      : `<p class="note">По этому ${esc(noun.genOne)} вопросов не было.</p>`
  else body = story.deliverables.length ? `<div class="files">${deliverableRows(model, story.deliverables, false)}</div>` : `<p class="note">Пока нет результатов.</p>`

  const parts: Part[] = [
    { key: 'sub', html: subhead(back, esc(ticket.id)) },
    sec('lead', lead + bar + rows.join(''))
  ]
  if (links.length) parts.push(sec('links', links.join('')))
  parts.push(
    sec(
      'story',
      `${seg('story-tab', tabs, tab)}${body}${
        (tab === 'timeline' ? byTimeIn(story.activity) : tab === 'questions' ? byTimeIn(story.questions) : false) ? `<p class="note">Отмеченное «по времени» не привязано к ${esc(ticket.id)}: это случилось, пока ${esc(noun.one)} был в работе.</p>` : ''
      }`
    )
  )
  return parts
}

function linkNote(link: Link): string {
  return link === 'by-time' ? 'по времени' : ''
}

// Этапы Build → Review → Fixes → Verify, если тикет идёт по ним: пройденные залиты, текущий — с бегущим бликом,
// пока тикет в работе. Другие названия этапов остаются только словом в строке состояния.
const STAGES = ['Build', 'Review', 'Fixes', 'Verify']
function stages(ticket: Ticket): string {
  const at = STAGES.findIndex((stage) => stage.toLowerCase() === (ticket.stage ?? '').trim().toLowerCase())
  if (at < 0) return ''
  const done = ticket.status === 'done'
  return `<ol class="stages${ticket.status === 'working' ? ' live' : ''}" aria-label="${esc(`Этап ${at + 1} из ${STAGES.length}: ${ticket.stage}`)}">${STAGES.map((stage, index) => {
    const state = done || index < at ? 'past' : index === at ? 'now' : ''
    return `<li${state ? ` class="${state}"` : ''}><i></i><span>${esc(stage)}</span></li>`
  }).join('')}</ol>`
}

// ── экран: вопрос ─────────────────────────────────────────────────────────────────────────
function questionStateText(question: Question): string {
  const pick = question.options.find((option) => option.letter === question.recommended)
  if (question.state === 'building') return `Строит вариант ${esc(question.recommended)}${pick ? `: ${esc(pick.label)}` : ''}, пока вы решаете`
  const parts: string[] = []
  parts.push(question.state === 'stopped' ? 'Агент остановился до вашего ответа' : 'Ждёт вас')
  if (!question.options.length && question.recommended) parts.push(`рекомендует ${esc(question.recommended)}`)
  return parts.join(' · ')
}

export function renderQuestion(model: Model, id: string): Part[] {
  const reply = model.data.reply
  if (!reply && !model.data.error) return [{ key: 'sub', html: subhead(backLabel(model, 'Вопросы')) }, sec('loading', `${srOnly('Загружаю вопрос…')}${skRows(SK_ROWS.slice(0, 2))}`, 'sk-wrap')]
  if (!reply || 'none' in reply) return [{ key: 'sub', html: subhead(backLabel(model, 'Вопросы')) }]
  const d = reply.dashboard
  const question = [...d.questions.open, ...d.questions.answered].find((entry) => entry.id === id)
  const back = backLabel(model, 'Вопросы')
  if (!question) return [{ key: 'sub', html: subhead(back) }, sec('gone', `<p class="note">${esc(id)} больше нет.</p>`)]
  const now = model.now
  const answer = question.answer
  const asked = joinDots([`задан ${esc(ago(question.askedAt, now))}`, question.raisedBy && `задал ${esc(question.raisedBy)}`])
  const parts: Part[] = [
    { key: 'sub', html: subhead(back, esc(joinDots([question.id, question.ticketId]))) },
    sec(
      'q',
      `<div class="hero"><div class="hero-title">${esc(question.title)}</div></div><div class="text">${markdown(question.question)}</div>
      <p class="note q-state">${answer ? asked : joinDots([questionStateText(question), asked])}</p>${
        question.big && !answer ? `<p class="note q-state">Большой вопрос: ${esc(question.big)}</p>` : ''
      }`
    )
  ]

  if (answer) {
    const chosen = question.options.find((option) => option.letter === answer.choice)
    parts.push(
      sec(
        'answer',
        `${groupHeader('Ответ')}${row({
          icon: P('check', 'success'),
          name: '',
          nameHtml: `${esc(answer.choice)}${chosen ? `<span class="dim"> · ${esc(chosen.label)}</span>` : ''}`,
          line: joinDots([`записан ${formatTimeOfDayRu(answer.at, now)}`, question.raisedBy && `задал ${question.raisedBy}`]),
          line2Html: answer.words && answer.words !== chosen?.label ? `«${esc(answer.words)}»` : undefined,
          extraClass: 'wrap-lines'
        })}${
          answer.changedCourse ? `<p class="note">Агент уже строил другой вариант, так что работа сменила курс.</p>` : ''
        }`
      )
    )
  }

  // Ответ из панели, который агент ещё не записал: в очереди, не ушёл или свой текст отправлен.
  if (question.given && !answer && !(question.given.state === 'sent' && 'choice' in question.given.answer)) {
    const given = question.given
    const text = 'words' in given.answer ? given.answer.words : `${question.id} ${given.answer.choice}`
    const label = given.state === 'queued' ? 'Ждёт конца хода агента' : given.state === 'held' ? 'Ответ ещё не отправлен' : 'Вы отправили'
    const glyph = given.state === 'queued' ? P('clock', 'accent') : given.state === 'held' ? P('alert', 'warning') : P('check', 'success')
    parts.push(
      sec(
        'given',
        `${row({ icon: glyph, name: label, line: text, extraClass: 'wrap-lines' })}${
          given.state === 'sent'
            ? ''
            : `<div class="btns">${btn('Отправить сейчас', { act: 'send-now', id: question.id }, { icon: 'send', busy: model.busy.has(`${question.id}:now`) })}${btn('Отменить', { act: 'discard', id: question.id }, { icon: 'close' })}</div>`
        }`
      )
    )
  }

  if (question.options.length) {
    const options = question.options
      .map((option) => {
        const recommended = option.letter === question.recommended
        const picked = answer?.choice === option.letter
        const given = question.given && sameAnswer(question.given.answer, { choice: option.letter }) ? question.given.state : undefined
        const sendable = !answer && answerMessage(question, { choice: option.letter }) !== null
        const busy = model.busy.has(`${question.id}:${option.letter}`)
        let tail = ''
        if (!answer) {
          if (sendable) {
            if (given === 'sent') tail += `<span class="ico plain t-success ok" title="Отправлено">${svg('check')}</span>`
            else if (given === 'queued') tail += `<span class="ico plain t-accent" title="В очереди: уйдёт, когда агент закончит ход">${svg('clock')}</span>`
            else
              tail += `<button type="button" class="icon-btn boxed" title="Отправить ${esc(question.id)} ${esc(option.letter)} агенту" aria-label="Отправить ${esc(question.id)} ${esc(option.letter)} агенту"${data({
                act: 'send-choice',
                id: question.id,
                letter: option.letter
              })}${busy ? ' disabled aria-busy="true"' : ''}>${busy ? spinner() : svg('send')}</button>`
          }
          tail = iconBtn('copy', `Скопировать ${question.id} ${option.letter} для агента`, { act: 'copy-choice', id: question.id, letter: option.letter }) + tail
        }
        const chips = `${picked ? ' <span class="chip picked">ваш ответ</span>' : ''}${recommended ? ' <span class="chip rec">рекомендую</span>' : ''}`
        return row({
          icon: ico(esc(option.letter), picked ? 'success' : undefined, true),
          name: '',
          nameHtml: `${esc(option.label)}${chips}`,
          line: option.consequence,
          tailHtml: tail || undefined,
          wrap: true,
          extraClass: `wrap-lines opt${recommended ? ' rec' : ''}${picked ? ' picked' : ''}`
        })
      })
      .join('')
    parts.push(sec('opts', groupHeader('Варианты') + options))
  }

  if (!answer)
    parts.push(
      sec(
        'own',
        `<div class="own">${groupHeader('Свой ответ', { right: linkBtn(`Скопировать ${question.id}`, { act: 'copy-question', id: question.id }, svg('copy')) })}
        <textarea class="field" rows="3" placeholder="Напишите ответ…"${data({ draft: `${reply.sessionId}:${question.id}:${question.askedAt}` })} aria-label="Свой ответ на ${esc(question.id)}"></textarea>
        <div class="btns">${btn('Отправить', { act: 'send-own', id: question.id }, { icon: 'send', kind: 'primary', busy: model.busy.has(`${question.id}:own`) })}${btn('Копировать', { act: 'copy-own', id: question.id }, { icon: 'copy' })}</div></div>`
      )
    )

  const files = questionAttachments(question)
  if (question.background) parts.push(sec('background', `${groupHeader('Подробнее')}<div class="text">${markdown(question.background)}</div>`))
  if (files.length)
    parts.push(sec('files', groupHeader('Файлы', { count: files.length }) + `<div class="files">${files.map((file, index) => attachmentRow(model, file, shortWhere(file), index < THUMBS)).join('')}</div>`))
  return parts
}

// ── экран: все Маки ───────────────────────────────────────────────────────────────────────
export function renderAllMacs(model: Model): Part[] {
  const hosts = model.runs.hosts
  const refresh = iconBtn('refresh', 'Обновить', { act: 'refresh-runs' }, model.runs.loading ? 'spin' : '')
  const parts: Part[] = [{ key: 'sub', html: subhead(backLabel(model, 'Прогресс'), refresh) }]
  if (!hosts) {
    parts.push(
      model.runs.error
        ? sec('loading', errorRow('Не удалось загрузить прогоны', model.runs.error))
        : sec('loading', `${srOnly('Загружаю прогоны…')}<div class="group-h">${sk('sk-label')}</div>${skRows()}`, 'sk-wrap')
    )
    return parts
  }
  const totals = runTotals(
    hosts.map((host) => host.runs),
    model.now
  )
  parts.push(
    sec(
      'totals',
      row({
        icon: P('gauge', 'muted'),
        name: activeRuns(totals.active),
        lineHtml: joinDots([totals.questions && `<span class="t-warning">${esc(questionsWaiting(totals.questions))}</span>`, totals.stuck && `<span class="t-danger">${esc(stuckCount(totals.stuck))}</span>`]) || undefined,
        meta: hosts.length > 1 ? `на связи ${hosts.filter((host) => host.status === 'online').length} из ${hosts.length}` : undefined
      })
    )
  )
  for (const host of hosts) parts.push(sec(`host-${host.id}`, hostSection(model, host)))
  if (hosts.length === 1 && hosts[0]!.local)
    parts.push(
      sec(
        'more-macs',
        `<p class="note">Пока виден только этот Мак. Другие появятся здесь, когда вы подключите их в Настройках Orca → «Удалённые серверы Orca» и загрузите на них «Прогресс». Шаги — в <span class="path" title="SETUP-OTHER-MACS.md">SETUP-OTHER-MACS.md</span> в папке плагина.</p>`
      )
    )
  return parts
}

function hostSection(model: Model, host: HostRuns): string {
  const { active, finished } = groupRuns(host.runs, model.now)
  const status: { text: string; tone?: Tone } =
    host.status === 'online' ? { text: host.local ? 'этот Мак' : 'на связи', tone: 'success' } : host.status === 'missing' ? { text: 'нет Прогресса' } : { text: 'не на связи' }
  // Своя подпись группы: длинное имя Мака сжимается с многоточием, состояние справа остаётся целым.
  const live = host.status === 'online' ? dot(status.tone).replace('class="dot', 'class="dot live') : dot(status.tone)
  const header = `<div class="group-h host-h${host.status === 'online' ? '' : ' away'}"><span class="host-ico" aria-hidden="true">${svg('monitor')}</span><span class="label" title="${esc(host.label)}">${esc(host.label)}</span><span class="right"><span class="state">${live}<span>${esc(status.text)}</span></span></span></div>`
  let body = ''
  if (host.status === 'missing') body = `<p class="note">«Прогресс» на этом Маке не загружен или старой версии. Как поставить — в <span class="path" title="SETUP-OTHER-MACS.md">SETUP-OTHER-MACS.md</span> в папке плагина.</p>`
  else if (host.status === 'offline') body = `<p class="note">${esc(host.error ?? 'Мак не отвечает.')}</p>`
  else if (!active.length && !finished.length) body = `<p class="note">На этом Маке нет прогонов.</p>`
  const shown = model.macsFinishedShown.has(host.id)
  const fold = finished.length
    ? groupHeader('Завершённые', { count: finished.length, collapse: { act: { act: 'toggle-macs-finished', host: host.id }, open: shown } }) +
      (shown ? finished.map((run) => runRow(model, run, host)).join('') : '')
    : ''
  return header + body + active.map((run) => runRow(model, run, host)).join('') + fold
}

function runRow(model: Model, run: RunSummary, host: HostRuns): string {
  const now = model.now
  const live = run.chatState === 'working'
  const glyph = run.finished ? P('circleCheck', 'success') : live ? spin() : run.stale ? P('alert', 'warning') : P('gauge', 'muted')
  const bits = [
    run.openQuestions && `<span class="t-warning">${esc(questionCount(run.openQuestions))}</span>`,
    !run.finished && run.stuckCount && `<span class="t-danger">${esc(stuckCount(run.stuckCount))}</span>`,
    !run.finished && run.stale && '<span class="t-warning">нет новостей</span>',
    `${run.ticketsDone} из ${run.ticketsTotal}`,
    run.finished ? `завершён ${esc(ago(run.finished.at, now))}` : run.updatedAt ? `обновлено ${esc(ago(run.updatedAt, now))}` : '',
    !run.finished && run.chatState === null && 'чат закрыт'
  ]
  const place = runPlace(run) || `Чат ${run.sessionId.slice(0, 8)}`
  const [question] = run.questions
  const title = [
    place,
    run.subtitle,
    run.finished?.outcome,
    !run.finished && (run.ticker ? `Сейчас: ${run.ticker.text}` : run.working.length ? `Сейчас: ${run.working.map((ticket) => ticket.title).join(', ')}` : ''),
    question && `${question.id}: ${question.text}`
  ]
    .filter(Boolean)
    .join('\n')
  return keyed(
    `r:${host.id}:${run.sessionId}`,
    row({
      icon: glyph,
      name: run.title,
      lineHtml: joinDots([...bits, esc(place)]),
      barHtml: ring(run.percent, 'mini'),
      val: formatPercentRu(run.percent),
      act: { act: 'open-run', session: run.sessionId, host: host.local ? null : host.id },
      title
    })
  )
}

// ── экран: настройки ──────────────────────────────────────────────────────────────────────
const MODE_TEXT: Record<QuestionMode, { label: string; hint: string }> = {
  stop: { label: 'Остановиться', hint: 'Агенты прекращают всю работу, когда спрашивают, — до вашего ответа.' },
  'work-around': { label: 'Работать в обход', hint: 'Агенты держат то, на что влияет ваш ответ, и продолжают остальное.' },
  'keep-building': {
    label: 'Строить дальше',
    hint: 'Агенты строят рекомендованный вариант, пока вы решаете, и меняют курс, если выберете другой. Большие вопросы всё равно ждут.'
  }
}

export function renderSettings(model: Model): Part[] {
  const s = model.settings
  const parts: Part[] = [{ key: 'sub', html: subhead(backLabel(model, 'Прогресс'), 'Настройки') }]
  if (!s) {
    parts.push(sec('loading', loadingRow('Загружаю настройки…')))
    return parts
  }
  parts.push(
    sec(
      'mode',
      groupHeader('Когда агент задаёт вопрос') +
        choices(
          'set-mode',
          QUESTION_MODES.map((mode) => ({ id: mode, label: MODE_TEXT[mode].label, hint: MODE_TEXT[mode].hint })),
          s.mode
        )
    )
  )
  parts.push(
    sec(
      'when',
      groupHeader('Ответ работающему агенту') +
        choices(
          'set-when',
          [
            { id: 'now', label: 'Отправить сразу', hint: 'Ответ вливается в текущий ход агента. Где агент так не умеет, ход прерывается.' },
            { id: 'queue', label: 'Подождать конца хода', hint: 'Ответ уходит, когда агент закончит ход. Из вопроса его всё равно можно отправить сразу.' }
          ],
          s.whenWorking
        )
    )
  )
  parts.push(sec('save-runs', saveRunsSection(model)))
  parts.push(
    sec(
      'news',
      row({
        icon: P('sparkles', whatsNewUnseen(model) ? 'accent' : 'muted'),
        name: 'Что нового',
        line: WHATS_NEW[0] ? `${WHATS_NEW[0].date} · ${WHATS_NEW[0].title}` : undefined,
        metaHtml: whatsNewUnseen(model) ? '<span class="news-dot" aria-label="Есть новое"></span>' : undefined,
        act: { act: 'nav', to: 'whatsnew' }
      })
    )
  )
  parts.push(
    sec(
      'about',
      `${groupHeader('Как агенты ведут прогресс')}
      <p class="note">Каждый новый чат получает инструменты Progress (MCP-сервер <span class="path">progress</span>) и навык <span class="path">orca-progress</span>; без них агент пишет командой <span class="path">~/.local/bin/orca-progress</span>. Попросите агента «веди прогресс» — он заведёт тикеты с оценками, будет задавать вопросы здесь и собирать результаты.</p>
      <p class="note">Прогресс хранится вне репозитория: <span class="path">~/.local/state/orca-progress</span>.</p>`
    )
  )
  return parts
}

// Сохранять прогоны чата в его репозиторий: папка в git config этого репозитория (общая для всех его
// рабочих копий, в коммиты не попадает). Раньше это задавалось только командой git.
function saveRunsSection(model: Model): string {
  const header = groupHeader('Сохранять прогоны в репозиторий')
  const view = model.saveRuns
  const current = reply(model)
  if (!current) return `${header}<p class="note">Откройте чат с прогоном — папка задаётся для его репозитория.</p>`
  if (!view || (view.loading && view.root === undefined)) return header + loadingRow('Смотрю настройку репозитория…')
  if (view.remote) return `${header}<p class="note">Чат на другом Маке: папку задают в «Прогрессе» того Мака.</p>`
  if (view.error && view.root === undefined) return header + errorRow('Не удалось прочитать', view.error)
  if (!view.root || !view.git) return `${header}<p class="note">Папка этого чата — не git-репозиторий, сохранять некуда.</p>`
  const state = view.folder
    ? row({ icon: P('check', 'success'), name: `Сохраняются в ${view.folder}/`, line: `${shortRoot(view.root)} · по файлу на прогон`, title: view.root })
    : row({ icon: P('circleSlash', 'muted'), name: 'Не сохраняются', line: shortRoot(view.root), title: view.root })
  const field = `<div class="inline-form"><input class="field" type="text" id="save-runs-folder" spellcheck="false" autocomplete="off" placeholder="например, docs/progress" aria-label="Папка внутри репозитория" value="${esc(
    view.folder ?? ''
  )}"></div>`
  const buttons = `<div class="btns">${btn(view.folder ? 'Сменить папку' : 'Сохранять сюда', { act: 'save-runs' }, { icon: 'check', busy: view.busy })}${
    view.folder ? btn('Не сохранять', { act: 'save-runs-off' }, { icon: 'close', disabled: view.busy }) : ''
  }</div>`
  const error = view.error ? `<p class="note t-danger">${esc(view.error)}</p>` : ''
  return `${header}${state}${field}${error}${buttons}<p class="note">Папка задаётся для всего репозитория в его git config, в коммиты настройка не попадает. Уже сохранённые файлы остаются.</p>`
}

function shortRoot(root: string): string {
  return root.replace(/^\/Users\/[^/]+/, '~')
}

// ── экран: что нового ─────────────────────────────────────────────────────────────────────
export function renderWhatsNew(model: Model): Part[] {
  const parts: Part[] = [{ key: 'sub', html: subhead(backLabel(model, 'Настройки'), 'Что нового') }]
  for (const entry of WHATS_NEW)
    parts.push(
      sec(
        `n-${entry.id}`,
        `${groupHeader(entry.date)}${row({ icon: P('sparkles', 'muted'), name: entry.title, strong: true, wrap: true })}${entry.items
          .map((item) => row({ icon: feedDot(), name: item, wrap: true, extraClass: 'full' }))
          .join('')}`
      )
    )
  return parts
}

// ── экран: папка ──────────────────────────────────────────────────────────────────────────
export function renderFolder(model: Model, ref: string, title: string): Part[] {
  const view = model.folders.get(ref)
  const remote = Boolean(reply(model)?.hostId)
  const parts: Part[] = [{ key: 'sub', html: subhead(backLabel(model, 'Результаты'), 'Папка') }, sec('title', row({ icon: I('folder'), name: title, strong: true, wrap: true }))]
  let body: string
  if (!view || 'loading' in view) body = `<div${data({ wantFolder: ref })}>${row({ icon: spin(), name: 'Читаю папку…' })}</div>`
  else if ('error' in view) body = errorRow('Не удалось открыть папку', view.error)
  else if (!view.entries.length) body = `<p class="note">Папка пуста.</p>`
  else
    body = `<div class="files">${view.entries
      .map((entry, index) => attachmentRow(model, { ref: entry.ref, title: entry.name, path: entry.folder ? `${entry.name}/` : entry.name, kind: entry.folder ? 'folder' : undefined }, '', index < THUMBS * 2))
      .join('')}</div>${view.truncated ? `<p class="note">Показаны первые ${view.entries.length} файлов.</p>` : ''}`
  parts.push(sec('body', body))
  parts.push(
    sec(
      'acts',
      `<div class="btns">${btn('Открыть во вкладке Orca', { act: 'open-file', ref }, { icon: 'external' })}${remote ? '' : btn('В Finder', { act: 'reveal-file', ref }, { icon: 'folder' })}</div>`
    )
  )
  return parts
}

// Картинки, между которыми листает превью: соседние картинки того же списка (результаты прогона,
// файлы вопроса, файлы папки).
export function galleryOf(model: Model, ref: string): string[] {
  const current = reply(model)
  if (!current) return [ref]
  const { base, inner } = splitRef(ref)
  if (inner) {
    const parent = inner.includes('/') ? `${base}/${inner.slice(0, inner.lastIndexOf('/'))}` : base
    const view = model.folders.get(parent)
    const refs = view && 'entries' in view ? view.entries.filter((entry) => !entry.folder && isPanelImage(entry.name)).map((entry) => entry.ref) : []
    return refs.includes(ref) ? refs : [ref]
  }
  const d = current.dashboard
  const question = /^(Q\d+)\./.exec(ref)
  let list: Attachment[] = []
  if (question) {
    const found = [...d.questions.open, ...d.questions.answered].find((entry) => entry.id === question[1])
    list = found ? questionAttachments(found) : []
  } else if (/^D\d+(?:@\d+-\d+)?$/.test(ref)) list = resultAttachments(model, ref)
  const refs = list.filter(isImage).map((entry) => entry.ref)
  return refs.includes(ref) ? refs : [ref]
}

function titleOf(model: Model, ref: string): string {
  const current = reply(model)
  const { base, inner } = splitRef(ref)
  if (inner) return inner.split('/').pop() ?? inner
  if (!current) return ref
  const d = current.dashboard
  const all = [...resultAttachments(model, ref), ...[...d.questions.open, ...d.questions.answered].flatMap(questionAttachments)]
  return all.find((entry) => entry.ref === base)?.title ?? ref
}

export function neighbour(model: Model, ref: string, step: 1 | -1): { ref: string; title: string } | null {
  const gallery = galleryOf(model, ref)
  const at = gallery.indexOf(ref)
  if (gallery.length < 2 || at < 0) return null
  const next = gallery[(at + step + gallery.length) % gallery.length]
  return { ref: next, title: titleOf(model, next) }
}

// ── экран: превью ─────────────────────────────────────────────────────────────────────────
// Картинка — с листанием по соседним картинкам (‹ ›, стрелки клавиатуры) и «Во весь экран» (вкладка
// Orca); текст и Markdown — целиком, с таблицами, ссылками и картинками.
// Превью исходника (код страницы с другого Мака) хранится отдельно от превью самого файла.
export function previewKey(ref: string, source = false): string {
  return source ? `src:${ref}` : ref
}

export function renderPreview(model: Model, ref: string, title: string, source = false): Part[] {
  const key = previewKey(ref, source)
  const preview = model.previews.get(key)
  const remote = Boolean(reply(model)?.hostId)
  const image = !source && (Boolean(preview && 'kind' in preview && preview.kind === 'image') || (!preview && isPanelImage(titleOf(model, ref))))
  let body: string
  if (!preview || 'loading' in preview) body = loadingRow('Загружаю превью…', key)
  else if ('error' in preview) body = errorRow('Не удалось показать', preview.error)
  else if (preview.kind === 'image')
    body = `<div class="pad-box"><button type="button" class="preview-hit" title="Во весь экран"${data({ act: 'open-file', ref })}><img class="preview-img" alt="${esc(title)}" src="${esc(preview.dataUrl)}"></button></div>`
  else
    body = `<div class="text">${preview.markdown ? markdown(preview.text, { images: preview.images, linkRef: ref }) : `<pre>${esc(preview.text)}</pre>`}</div>${
      preview.truncated ? `<p class="note">Показаны первые 256 КБ.</p>` : ''
    }`
  if (source)
    return [
      { key: 'sub', html: subhead(backLabel(model, 'Результаты'), 'Код') },
      sec('title', row({ icon: I('fileCode'), name: title, strong: true, wrap: true })),
      sec('body', body),
      sec('acts', `<div class="btns">${btn('Открыть страницу', { act: 'open-file', ref }, { icon: 'globe' })}</div>`)
    ]
  const gallery = image ? galleryOf(model, ref) : [ref]
  const at = gallery.indexOf(ref)
  const pager =
    gallery.length > 1
      ? `<span class="pager">${iconBtn('back', 'Предыдущая картинка (←)', { act: 'gallery', step: -1 })}<span class="pager-n">${at + 1} из ${gallery.length}</span>${iconBtn('chevron', 'Следующая картинка (→)', { act: 'gallery', step: 1 })}</span>`
      : esc(image ? 'Картинка' : preview && 'kind' in preview ? 'Текст' : '')
  const textual = Boolean(textFormat(title) || (preview && 'kind' in preview && preview.kind === 'text'))
  // Файл другого Мака: редактором Orca в пространстве того Мака или текстом во вкладке — потоком оттуда.
  const editorLabel = textual ? (remote ? 'Открыть в Orca' : 'Открыть в редакторе') : 'Открыть'
  return [
    { key: 'sub', html: subhead(backLabel(model, 'Результаты'), pager) },
    sec('title', row({ icon: I(image ? 'image' : 'fileText'), name: title, strong: true, wrap: true })),
    sec('body', body),
    sec(
      'acts',
      `<div class="btns">${image ? btn('Во весь экран', { act: 'open-file', ref }, { icon: 'expand' }) : btn(editorLabel, { act: 'open-file', ref }, { icon: 'external' })}${
        remote ? '' : btn('В Finder', { act: 'reveal-file', ref }, { icon: 'folder' })
      }</div>`
    )
  ]
}

export function renderScreen(model: Model): Part[] {
  const screen = model.stack[model.stack.length - 1] ?? { kind: 'home' }
  switch (screen.kind) {
    case 'ticket':
      return renderTicket(model, screen.id)
    case 'question':
      return renderQuestion(model, screen.id)
    case 'allmacs':
      return renderAllMacs(model)
    case 'settings':
      return renderSettings(model)
    case 'preview':
      return renderPreview(model, screen.ref, screen.title, screen.source === true)
    case 'folder':
      return renderFolder(model, screen.ref, screen.title)
    case 'whatsnew':
      return renderWhatsNew(model)
    default:
      return renderHome(model)
  }
}

export function screenKey(model: Model): string {
  const screen = model.stack[model.stack.length - 1] ?? { kind: 'home' }
  return 'id' in screen ? `${screen.kind}:${screen.id}` : 'ref' in screen ? `${screen.kind}:${screen.kind === 'preview' ? previewKey(screen.ref, screen.source) : screen.ref}` : screen.kind
}
