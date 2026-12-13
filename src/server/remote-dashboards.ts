// Дашборды чатов на других Маках для панели. Ответ «Прогресса» того Мака идёт через CLI Orca (~0,5 с на запрос),
// поэтому при переходе в чат панель получает последний известный ответ сразу, а свежий читается в фоне
// (stale-while-revalidate): изменился — onChange, и панель перечитывает уже свежий. Чат, которого ещё не видели,
// читается сразу (панель тем временем показывает заготовку). Повторные запросы к одному чату склеиваются.

export type RemoteFetch = (environment: string, input: Record<string, unknown>) => Promise<Record<string, unknown>>

export type RemoteDashboardsDeps = {
  fetch: RemoteFetch
  // Ответ того Мака поменялся, пока панель показывала прежний: панели пора перечитать.
  onChange?(environment: string, sessionId: string): void
  now?(): number
  // Сколько ответ считается свежим (без фонового чтения), мс.
  freshMs?: number
  // Старше этого ответ не показывается вовсе: чат читается заново, как незнакомый (Мак долго не отвечал), мс.
  maxAgeMs?: number
  // Сколько чатов помнить.
  max?: number
}

type Entry = { reply: Record<string, unknown>; version: string | null; at: number }

export class RemoteDashboards {
  private readonly entries = new Map<string, Entry>()
  private readonly reading = new Map<string, Promise<Record<string, unknown>>>()
  // Растёт при forget: чтение, начатое до него, свой ответ не кладёт (он мог быть прочитан до перемены).
  private readonly generation = new Map<string, number>()
  private readonly deps: RemoteDashboardsDeps

  constructor(deps: RemoteDashboardsDeps) {
    this.deps = deps
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  private fresh(entry: Entry | undefined): boolean {
    return entry !== undefined && this.now() - entry.at < (this.deps.freshMs ?? 2000)
  }

  /**
   * Ответ для dashboard.get. Есть ответ не старше maxAgeMs — он сразу (несвежий — и чтение в фоне), нет — чтение сейчас.
   * `since` — версия, что уже у панели: совпала — { unchanged: true, version }. Ошибка того Мака — только у чтения сейчас.
   */
  async get(environment: string, sessionId: string, since?: string): Promise<Record<string, unknown>> {
    const entry = this.entries.get(key(environment, sessionId))
    if (!entry || this.now() - entry.at >= (this.deps.maxAgeMs ?? 10 * 60_000)) return answer(await this.read(environment, sessionId), since)
    if (!this.fresh(entry)) void this.read(environment, sessionId).catch(() => {})
    return answer(entry.reply, since)
  }

  /** Прочитать заранее, в фоне: чат только что пришёл в фокус, панель вот-вот попросит. */
  prefetch(environment: string, sessionId: string): void {
    if (this.fresh(this.entries.get(key(environment, sessionId)))) return
    void this.read(environment, sessionId).catch(() => {})
  }

  /** Забыть ответ (ответили на вопрос, отменили ответ): следующий get ждёт свежий, начатое раньше чтение не в счёт. */
  forget(environment: string, sessionId: string): void {
    const id = key(environment, sessionId)
    this.entries.delete(id)
    this.reading.delete(id)
    this.generation.set(id, (this.generation.get(id) ?? 0) + 1)
  }

  private read(environment: string, sessionId: string): Promise<Record<string, unknown>> {
    const id = key(environment, sessionId)
    const pending = this.reading.get(id)
    if (pending) return pending
    const known = this.entries.get(id)
    const generation = this.generation.get(id) ?? 0
    const next = this.deps
      .fetch(environment, { op: 'dashboard', sessionId, ...(known?.version ? { since: known.version } : {}) })
      .then((reply) => {
        const same = reply.unchanged === true && known !== undefined
        if ((this.generation.get(id) ?? 0) !== generation) return same ? known.reply : reply
        if (same) {
          known.at = this.now()
          return known.reply
        }
        const version = typeof reply.version === 'string' ? reply.version : null
        this.entries.delete(id) // в конец очереди: давно не нужные уходят первыми
        this.entries.set(id, { reply, version, at: this.now() })
        while (this.entries.size > (this.deps.max ?? 40)) this.entries.delete(this.entries.keys().next().value as string)
        if (known && known.version !== version) this.deps.onChange?.(environment, sessionId)
        return reply
      })
      .finally(() => {
        if (this.reading.get(id) === next) this.reading.delete(id)
      })
    this.reading.set(id, next)
    return next
  }
}

const key = (environment: string, sessionId: string) => `${environment}|${sessionId}`

function answer(reply: Record<string, unknown>, since?: string): Record<string, unknown> {
  const version = typeof reply.version === 'string' ? reply.version : null
  return version && since === version ? { unchanged: true, version } : reply
}
