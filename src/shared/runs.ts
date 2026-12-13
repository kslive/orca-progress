// Один прогон, как его показывает экран «Все Маки» (перенос P/shared/runs.ts). В Orca прогон —
// это чат: у каждого чата свой файл. Только JSON, чтобы как есть ехать с другого Мака.
import type { Dashboard } from './dashboard.ts'

export interface RunChat {
  sessionId: string
  // Заголовок чата, если Orca его знает.
  title: string | null
  workspaceName: string | null
  // Состояние чата в Orca: working | blocked | waiting | done | unknown; null — чат не найден.
  state: string | null
  directory: string | null
}

export interface RunSummary {
  sessionId: string
  chatTitle: string | null
  workspaceName: string | null
  chatState: string | null
  directory: string | null
  title: string
  subtitle?: string
  itemLabel: string
  startedAt: string
  finished?: { at: string; outcome: string }
  updatedAt: string | null
  stale: boolean
  percent: number
  // Пропущенные тикеты не считаются, как в заголовке панели.
  ticketsDone: number
  ticketsTotal: number
  working: Array<{ id: string; title: string }>
  stuckCount: number
  stuck: string[]
  openQuestions: number
  questions: Array<{ id: string; text: string }>
  ticker: { text: string; since: string } | null
}

export const SUMMARY_WORKING = 3
export const SUMMARY_STUCK = 2
export const SUMMARY_QUESTIONS = 2

// Что экран показывает о прогоне, или null, если прогона нет.
export function summarizeRun(chat: RunChat, dashboard: Dashboard): RunSummary | null {
  const run = dashboard.run
  if (!run) return null
  const counted = dashboard.tickets.filter((ticket) => ticket.status !== 'skipped')
  return {
    sessionId: chat.sessionId,
    chatTitle: chat.title,
    workspaceName: chat.workspaceName,
    chatState: chat.state,
    directory: chat.directory,
    title: run.title,
    ...(run.subtitle ? { subtitle: run.subtitle } : {}),
    itemLabel: run.itemLabel,
    startedAt: run.startedAt,
    ...(run.finished ? { finished: { at: run.finished.at, outcome: run.finished.outcome } } : {}),
    updatedAt: dashboard.updatedAt,
    stale: dashboard.stale,
    percent: dashboard.progress.percent,
    ticketsDone: counted.filter((ticket) => ticket.status === 'done').length,
    ticketsTotal: counted.length,
    working: dashboard.tickets
      .filter((ticket) => ticket.status === 'working')
      .slice(0, SUMMARY_WORKING)
      .map((ticket) => ({ id: ticket.id, title: ticket.title })),
    stuckCount: dashboard.stuck.length,
    stuck: dashboard.stuck.slice(0, SUMMARY_STUCK).map((item) => (item.kind === 'manual' ? item.reason : item.title)),
    openQuestions: dashboard.questions.open.length,
    questions: dashboard.questions.open.slice(0, SUMMARY_QUESTIONS).map((question) => ({ id: question.id, text: question.title || question.question })),
    ticker: dashboard.ticker ? { text: dashboard.ticker.text, since: dashboard.ticker.since } : null
  }
}

// Что решает экран «Все Маки» (перенос P/client/all-macs-model.ts).
export const FINISHED_FOR_MS = 7 * 24 * 60 * 60_000

// Незавершённые — свежие сверху; завершённые за последнюю неделю — недавно завершённые сверху.
export function groupRuns(runs: readonly RunSummary[], now: number): { active: RunSummary[]; finished: RunSummary[] } {
  const time = (iso: string | null | undefined) => (iso ? Date.parse(iso) || 0 : 0)
  const active = runs
    .filter((run) => !run.finished)
    .sort((a, b) => time(b.updatedAt ?? b.startedAt) - time(a.updatedAt ?? a.startedAt) || a.sessionId.localeCompare(b.sessionId))
  const finished = runs
    .filter((run) => run.finished && now - time(run.finished.at) <= FINISHED_FOR_MS)
    .sort((a, b) => time(b.finished!.at) - time(a.finished!.at) || a.sessionId.localeCompare(b.sessionId))
  return { active, finished }
}

export interface RunTotals {
  active: number
  questions: number
  stuck: number
}

// По всем Макам: незавершённые прогоны, открытые вопросы в любом показанном прогоне (вопрос в
// завершённом прогоне всё равно ждёт) и застрявшее в незавершённых.
export function runTotals(perHost: Iterable<readonly RunSummary[]>, now: number): RunTotals {
  const totals: RunTotals = { active: 0, questions: 0, stuck: 0 }
  for (const runs of perHost) {
    const { active, finished } = groupRuns(runs, now)
    totals.active += active.length
    for (const run of active) totals.stuck += run.stuckCount
    for (const run of [...active, ...finished]) totals.questions += run.openQuestions
  }
  return totals
}

// «проект · чат», без пустых частей.
export function runPlace(run: Pick<RunSummary, 'workspaceName' | 'chatTitle'>): string {
  return [run.workspaceName, run.chatTitle].filter(Boolean).join(' · ')
}
