// Какой чат панель показывает по чату в фокусе Orca (мост: watchFocusedChat).
import type { FocusedChat } from '../bridge/orca-bridge.ts'
import { isSessionId } from './paths.ts'

// sessionId null — пространство на парном Маке, где несколько чатов: какой из них открыт, этому Маку не видно.
export type Followed = { sessionId: string | null; hostId: string | null; remote: boolean } | null

/**
 * Что панель показывает после смены фокуса; undefined — оставить как есть (чата в фокусе нет нигде).
 * Чат на другом Маке — его прогон с того Мака; чужой чат не показывается никогда.
 */
export function followFocus(focus: FocusedChat, hostOfRemoteChat: (sessionId: string) => string | null): Followed | undefined {
  if (focus.sessionId && isSessionId(focus.sessionId)) {
    const hostId = focus.remote ? (focus.hostId ?? hostOfRemoteChat(focus.sessionId)) : null
    return { sessionId: focus.sessionId, hostId, remote: focus.remote }
  }
  if (focus.remote && focus.ambiguous && focus.hostId) return { sessionId: null, hostId: focus.hostId, remote: true }
  return undefined
}

/** Сменился ли показываемый чат (тогда панель отпускает прогон, закреплённый из «Все Маки»). */
export function followChanged(previous: Followed, next: Followed): boolean {
  return JSON.stringify(next) !== JSON.stringify(previous)
}

export type DashboardDeps = {
  // Окружение парного Мака по hostId; null — этот Мак. Бросает, если Мака нет на связи.
  hostEnv(hostId: unknown): Promise<string | null>
  // Плагин «Прогресс» на том Маке (тот же путь, что у «Все Маки»).
  remote(environment: string, input: Record<string, unknown>): Promise<Record<string, unknown>>
  // Дашборд чата этого Мака.
  local(sessionId: string, since?: string): Promise<object>
}

/**
 * Ответ панели на dashboard.get: прогон, закреплённый из «Все Маки» (input.sessionId + hostId), иначе чат в фокусе.
 * Чат в фокусе на другом Маке — его прогон с того Мака (или пустое состояние «нет прогона» оттуда же).
 */
export async function dashboardFor(input: Record<string, unknown>, followed: Followed, deps: DashboardDeps): Promise<Record<string, unknown>> {
  const pinned = isSessionId(input.sessionId)
  const wanted = pinned ? { sessionId: input.sessionId as string, hostId: typeof input.hostId === 'string' ? input.hostId : null, remote: false } : followed
  if (!wanted) return { none: true, followed }
  const sessionId = wanted.sessionId
  // Пространство на другом Маке с несколькими чатами: какой открыт — не видно, чужой прогон не показываем.
  if (!sessionId) return { none: true, remote: true, ambiguous: true, followed }
  const since = typeof input.since === 'string' ? input.since : undefined
  const env = await deps.hostEnv(wanted.hostId).catch((error: unknown) => {
    if (pinned) throw error
    return null
  })
  if (env) {
    try {
      return { ...(await deps.remote(env, { op: 'dashboard', sessionId, since })), hostId: wanted.hostId, followed }
    } catch (error) {
      // Чат в фокусе на Маке, где «Прогресс» не отвечает, — пустое состояние «Чат на другом Маке».
      if (pinned) throw error
      return { none: true, remote: true, followed }
    }
  }
  if (wanted.remote) return { none: true, remote: true, followed }
  return { ...(await deps.local(sessionId, since)), followed }
}
