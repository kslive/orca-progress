import { connectWorkerLanguage } from './shared/locale-worker.ts'
import { tr } from './shared/i18n.ts'
// Воркер плагина «Прогресс» (перенос серверной части P/server/index.ts на Orca):
// - раскладывает лаунчеры orca-progress / orca-progress-mcp и навык orca-progress;
// - копирует настройку «режим вопросов» в файл, который читают CLI и MCP-сервер;
// - следит за папкой прогресса, чатом в фокусе и состоянием чатов (`orca agent list`);
// - отвечает панели (дашборд, «Все Маки», ответы, вложения) и другим Макам (progress.snapshot);
// - держит значок в строке состояния, щелчок по нему открывает панель.
import { execFile } from 'node:child_process'
import { mkdirSync, watch, type FSWatcher } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { writeFileIn } from './server/system.ts'
import { installedKey } from './installed-key.ts'
import type { OrcaWorkerApi } from 'orca/worker'
import * as bridge from './bridge/orca-bridge.ts'
import { asQuestionMode, writeQuestionMode } from './server/question-mode.ts'
import { type ChatProbe } from './server/answers.ts'
import { installAll, pluginRoot } from './server/install.ts'
import { stateRoot, isSessionId } from './server/paths.ts'
import { type ChatInfo, type Goto, REMOTE_PLUGIN_KEY, ProgressService, REMOTE_REQUEST } from './server/service.ts'
import { findWorkspaceFor, tabSelector, workspaceContaining, type WorkspaceRow } from './server/remote.ts'
import { withRemoteQuestions } from './shared/ru.ts'
import { dashboardFor, type Followed, followChanged, followFocus } from './server/focus.ts'
import { RemoteDashboards } from './server/remote-dashboards.ts'
import { RETRY_MS } from './server/answers.ts'

const PANEL_ID = 'main'
const STATUS_ID = 'progress'
const CHATS_POLL_MS = 5_000
const CHATS_IDLE_POLL_MS = 20_000
// Вопросы на других Маках для значка: опрос раз в минуту, только когда парные Маки есть.
const REMOTE_POLL_MS = 60_000
const REMOTE_RECHECK_MS = 5 * 60_000
const OUTCOME_CACHE_MS = 15_000
// Список Маков меняется редко, а спросить его — два запуска CLI (~0,2 с на каждый запрос панели).
const HOSTS_CACHE_MS = 30_000
const MOBILE_FILE_CHUNK_BYTES = 192 * 1024

const timers: ReturnType<typeof setInterval>[] = []
const stops: (() => void)[] = []
let watcher: FSWatcher | null = null

function describe(error: unknown): string {
  return error instanceof Error ? `${(error as { code?: string }).code ?? error.name}: ${error.message}` : String(error)
}

function run(program: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(program, args, { timeout: 15_000 }, (error) => (error ? reject(error) : resolve()))
  })
}

export default function activate(orca: OrcaWorkerApi): void {
  orca.log('Progress worker started')

  // ── чаты этого Мака ───────────────────────────────────────────────────────────────────
  const chats = new Map<string, ChatInfo>()
  let chatsLoaded = false
  const toInfo = (row: bridge.ChatRow): ChatInfo => ({
    sessionId: row.sessionId,
    title: row.title,
    state: row.state,
    workspaceId: row.worktreeId ?? row.workspaceId,
    workspaceName: row.workspaceName,
    agent: row.agent
  })

  let followed: Followed = null
  let activeWorkspace: bridge.FocusedChat | null = null
  let lastPosted = ''
  const notify = (reason: string): void => {
    const payload = { reason, followed, at: Date.now() }
    try {
      orca.panels.post('progress.changed', payload)
    } catch (error) {
      orca.log(tr('progress: панель не услышала: {0}', describe(error)))
    }
    lastPosted = reason
  }

  const probe = async (sessionId: string): Promise<ChatProbe> => {
    const { chats: rows } = await bridge.listChats()
    const row = rows.find((chat) => chat.sessionId === sessionId)
    if (!row) return { found: false, working: false, needsPerson: false, approvals: 0, canceled: false }
    const approvals = await bridge.pendingApprovals(sessionId).then((list) => list.length).catch(() => 0)
    let canceled = false
    if (row.state !== 'working') {
      const details = await bridge.chatDetails(sessionId).catch(() => null)
      canceled = /cancel|interrupt/i.test(details?.lastTurn?.outcome ?? '')
    }
    return { found: true, working: row.state === 'working', needsPerson: row.state === 'blocked', approvals: row.state === 'blocked' ? Math.max(1, approvals) : approvals, canceled }
  }

  const outcomes = new Map<string, { at: number; value: string | null }>()

  // Вкладка на этом Маке. Если из «Все Маки» открыли результат другого сервера, локальная
  // ссылка не должна попасть в браузер чужого Мака.
  const openTab = async (url: string, workspaceId: string | null): Promise<void> => {
    const args = ['tab', 'create', `--url=${url}`, '--focus']
    if (!activeWorkspace?.remote) {
      try {
        await bridge.runOrca(args, { timeoutMs: 30_000 })
        return
      } catch (error) {
        if ((error as { code?: string }).code === 'timeout') throw error
      }
    }
    const localId = workspaceId ?? (await orca.host.call('workspace.list', {})).workspaces
      .find((row) => row.hostId === 'local' || row.hostId === null)?.id
    if (!localId) throw new Error(tr('В Orca нет локального пространства для просмотра файла'))
    await bridge.runOrca([...args, `--worktree=${tabSelector(localId)}`], { timeoutMs: 30_000 })
    await orca.host.call('workspace.open', { workspaceId: localId })
  }

  const service = new ProgressService({
    chat: (sessionId) => chats.get(sessionId) ?? null,
    chatsKnown: () => chatsLoaded,
    answerChats: {
      probe,
      async send(sessionId, text, now) {
        await bridge.sendToChat(sessionId, text, { now })
      }
    },
    whenWorking: async () => ((await orca.settings.get('answers.whenWorking').catch(() => undefined)) === 'queue' ? 'queue' : 'now'),
    remote: (environment, input) => bridge.pluginRequest(environment, REMOTE_PLUGIN_KEY, REMOTE_REQUEST, input, 20_000),
    hosts: () => bridge.listHosts(),
    async openFile({ path, workspaceId, how }) {
      if (how === 'editor') {
        // path здесь уже относительно пространства: другое editor.open не принимает.
        if (!workspaceId) throw new Error(tr('нет воркспейса'))
        await orca.host.call('editor.open', { workspaceId, path })
        return
      }
      if (how === 'tab') return openTab(pathToFileURL(path).href, workspaceId)
      await run('/usr/bin/open', ['-R', path])
    },
    pairedWorkspace: (environment) =>
      activeWorkspace?.remote && activeWorkspace.hostId === environment ? activeWorkspace.workspaceId : null,
    async openUrl(url, target) {
      if (!target) return openTab(url, null)
      await bridge.runOrca(['tab', 'create', `--url=${url}`, `--worktree=${tabSelector(target.workspaceId)}`, '--focus'], {
        environment: target.environment, timeoutMs: 30_000
      })
    },
    async remoteWorkspace(hostId, path) {
      const { workspaces } = await orca.host.call('workspace.list', {})
      return workspaceContaining(workspaces as WorkspaceRow[], hostId, path)
    },
    async workspaceRoot(workspaceId) {
      const { workspaces } = await orca.host.call('workspace.list', {})
      return (workspaces as WorkspaceRow[]).find((row) => row.id === workspaceId)?.path ?? null
    },
    async chatOutcome(sessionId) {
      const cached = outcomes.get(sessionId)
      if (cached && Date.now() - cached.at < OUTCOME_CACHE_MS) return cached.value
      const value = (await bridge.chatDetails(sessionId).catch(() => null))?.lastTurn?.outcome ?? null
      outcomes.set(sessionId, { at: Date.now(), value })
      return value
    }
  })

  stops.push(() => { void service.close() })

  const refreshChats = async (): Promise<void> => {
    try {
      const { chats: rows } = await bridge.listChats()
      const before = new Map(chats)
      chats.clear()
      for (const row of rows) chats.set(row.sessionId, toInfo(row))
      chatsLoaded = true
      let changed = before.size !== chats.size
      for (const [id, info] of chats) {
        const old = before.get(id)
        if (!old || old.state !== info.state || old.title !== info.title) changed = true
        // Ход закончился — ждущие ответы уходят.
        if (old?.state === 'working' && info.state !== 'working') void service.answers.turnEnded(id).then(() => notify('answers'))
      }
      if (changed) {
        notify('chats')
        void updateStatus()
      }
    } catch (error) {
      if (!chatsLoaded) orca.log(tr('progress: список чатов недоступен: {0}', describe(error)))
    }
  }

  // ── значок в строке состояния ──────────────────────────────────────────────────────────
  let lastStatus = ''
  const updateStatus = async (): Promise<void> => {
    try {
      const focusedLocal = followed && !followed.remote ? followed.sessionId : null
      const own = await service.pill(focusedLocal)
      const { pill, tooltip } = withRemoteQuestions(own.pill, own.tooltip, remoteHosts)
      const params = pill
        ? {
            id: STATUS_ID,
            text: pill.label,
            icon: (pill.mode === 'attention' ? (pill.icon === 'stuck' ? 'warning' : 'bell') : pill.icon === 'working' ? 'activity' : 'gauge') as 'warning',
            tone: (pill.mode === 'attention' ? (pill.icon === 'stuck' ? 'danger' : 'warning') : 'accent') as 'danger',
            tooltip,
            visible: true
          }
        : { id: STATUS_ID, text: tr('Прогресс'), icon: 'gauge' as const, tone: 'neutral' as const, tooltip, visible: true }
      const key = JSON.stringify(params)
      if (key === lastStatus) return
      lastStatus = key
      await orca.host.call('statusBar.update', params)
    } catch (error) {
      if ((error as { code?: string }).code !== 'rate_limited') orca.log(tr('progress: значок не обновился: {0}', describe(error)))
      lastStatus = ''
    }
  }

  // ── вопросы на других Маках ───────────────────────────────────────────────────────────
  let remoteHosts: { id: string; label: string; questions: number }[] = []
  let remoteFirst: Goto | null = null
  let hasRemote = true
  const refreshRemote = async (force = false): Promise<void> => {
    if (!hasRemote && !force) return
    try {
      const { hosts, first } = await service.remoteAttention(force)
      // Список Маков не прочитался (Orca запускается, Мак ещё не сопряжён) — прежнее значение остаётся.
      const listed = await bridge.listHosts().catch(() => null)
      if (listed) hasRemote = listed.some((host) => host.environment)
      const key = JSON.stringify(hosts)
      remoteFirst = first
      if (key === JSON.stringify(remoteHosts)) return
      remoteHosts = hosts
      void updateStatus()
    } catch (error) {
      orca.log(tr('progress: вопросы других Маков не прочитаны: {0}', describe(error)))
    }
  }

  // ── настройки ─────────────────────────────────────────────────────────────────────────
  const mirrorSettings = async (): Promise<void> => {
    try {
      const mode = asQuestionMode(await orca.settings.get('questions.mode'))
      await writeQuestionMode(mode)
    } catch (error) {
      orca.log(tr('progress: режим вопросов не сохранился: {0}', describe(error)))
    }
  }
  void mirrorSettings()
  stops.push(connectWorkerLanguage(orca, () => {
    void updateStatus()
    notify('settings')
  }))
  const settingsSubscription = orca.settings.onDidChange((event) => {
    if (event.key !== 'language') void mirrorSettings().then(() => notify('settings'))
  })
  stops.push(() => settingsSubscription.dispose())

  // ── лаунчеры и навык ──────────────────────────────────────────────────────────────────
  void installAll({ root: pluginRoot(import.meta.url.replace(/\/worker\.ts$/, '/server/install.ts')) })
    .then((report) => {
      if (report.launchers.length || report.skills.length || report.skipped.length)
        orca.log(tr('progress: лаунчеры {0}; навык {1}; пропущено (чужое) {2}', report.launchers.join(', ') || '—', report.skills.join(', ') || '—', report.skipped.join(', ') || '—'))
    })
    .catch((error) => orca.log(tr('progress: лаунчеры и навык не разложены: {0}', describe(error))))

  // ── папка прогресса ───────────────────────────────────────────────────────────────────
  let debounce: ReturnType<typeof setTimeout> | null = null
  const changed = (): void => {
    if (debounce) clearTimeout(debounce)
    debounce = setTimeout(() => {
      debounce = null
      notify('progress')
      void updateStatus()
    }, 150)
  }
  // fs.watch перестаёт получать события, если перезапустить fseventsd, и не
  // говорит об этом. Поэтому слежение раз в 10 минут заводится заново; панель между тем и сама спрашивает воркера.
  const armWatcher = (): void => {
    try {
      watcher?.close()
    } catch {}
    watcher = null
    try {
      mkdirSync(stateRoot(), { recursive: true })
      watcher = watch(stateRoot(), { recursive: true }, (_event, file) => {
        if (file === 'panel-view.json') void viewChanged()
        else if (!file || /progress\.jsonl|panel-opened|answers\.json/.test(String(file))) changed()
      })
      watcher.on('error', (error) => orca.log(tr('progress: слежение за папкой прогресса остановилось: {0}', describe(error))))
    } catch (error) {
      orca.log(tr('progress: не слежу за папкой прогресса: {0}', describe(error)))
    }
  }
  armWatcher()
  timers.push(setInterval(armWatcher, 10 * 60_000))

  // Экран панели поменяли снаружи (другое окно Orca или правка файла) — открытые панели переходят туда же.
  let lastView = ''
  async function viewChanged(): Promise<void> {
    const text = await readFile(join(stateRoot(), 'panel-view.json'), 'utf8').catch(() => '')
    if (!text || text === lastView) return
    lastView = text
    try {
      orca.panels.post('progress.view', JSON.parse(text))
    } catch {}
  }

  // ── другие Маки ─────────────────────────────────────────────────────────────────────
  // Маки держим 30 с; незнакомый hostId (Мак сопрягли только что) — спрашиваем Orca сразу.
  let hostsCache: { at: number; hosts: bridge.Host[] } | null = null
  let hostsReading: Promise<bridge.Host[]> | null = null
  const hostsList = (fresh: boolean): Promise<bridge.Host[]> => {
    if (!fresh && hostsCache && Date.now() - hostsCache.at < HOSTS_CACHE_MS) return Promise.resolve(hostsCache.hosts)
    hostsReading ??= bridge
      .listHosts()
      .then((hosts) => {
        hostsCache = { at: Date.now(), hosts }
        return hosts
      })
      .finally(() => {
        hostsReading = null
      })
    return hostsReading
  }
  const hostEnv = async (hostId: unknown): Promise<string | null> => {
    if (typeof hostId !== 'string' || !hostId || hostId === 'local') return null
    const fromCache = hostsCache !== null && Date.now() - hostsCache.at < HOSTS_CACHE_MS
    let host = (await hostsList(false)).find((entry) => entry.id === hostId)
    if (!host && fromCache) host = (await hostsList(true)).find((entry) => entry.id === hostId)
    if (!host?.environment) throw Object.assign(new Error(tr('Этот Мак сейчас не на связи')), { code: 'unavailable' })
    return host.environment
  }

  // Дашборды чатов на других Маках: при переходе в чат — последний известный сразу, свежий в фоне (изменился —
  // панель перечитывает).
  const remoteDashboards = new RemoteDashboards({
    fetch: async (env, data) => (await bridge.pluginRequest(env, REMOTE_PLUGIN_KEY, REMOTE_REQUEST, data, 20_000)) as Record<string, unknown>,
    onChange: () => notify('progress')
  })
  const forgetRemote = (env: string | null, sessionId: unknown): void => {
    if (env && isSessionId(sessionId)) remoteDashboards.forget(env, sessionId)
  }

  // ── чат в фокусе ──────────────────────────────────────────────────────────────────────
  // Вкладку мост читает у Orca живьём, а рабочее пространство в фокусе приходит событием workspace.changed
  // (первое — сразу при подписке). Пространство на парном Маке мост находит сам и берёт вкладку, которую там
  // показывает окно этого Мака (Orca сохраняет её в profile-state.db за секунду). Сам тот Мак этого не знает:
  // его активная вкладка идёт за телефоном и за ним самим.
  const focusWatch = bridge.watchFocusedChat((focus) => {
    activeWorkspace = focus
    // Нет чата в фокусе — панель держит последний.
    const next = followFocus(focus, (sessionId) => service.hostOfRemoteChat(sessionId))
    if (next === undefined || !followChanged(followed, next)) return
    followed = next
    // Одна строка на переход — по журналу (orca plugin logs local.progress) видно, за каким чатом шла панель.
    orca.log(tr('progress: фокус → {0}', next ? tr('{0}, чат {1}', next.remote ? tr('другой Мак {0}', String(next.hostId).slice(0, 8)) : tr('этот Мак'), next.sessionId?.slice(0, 8) ?? '?') : tr('нет')))
    // Чат на другом Маке читаем, не дожидаясь панели: она переключается сразу (заготовка), ответ уже в пути.
    const { sessionId, hostId } = next ?? {}
    if (next?.remote && sessionId && hostId)
      void hostEnv(hostId)
        .then((env) => env && remoteDashboards.prefetch(env, sessionId))
        .catch(() => {})
    notify('focus')
    void updateStatus()
  })
  stops.push(focusWatch)
  orca.events.on('workspace.changed', (event) => {
    const workspaceId = event?.context?.workspaceId ?? null
    if (!workspaceId) orca.log(tr('progress: workspace.changed без пространства — беру то, что окно сохранило открытым'))
    focusWatch.prefer(workspaceId)
  })

  // ── опросы ────────────────────────────────────────────────────────────────────────────
  void refreshChats().then(updateStatus)
  void refreshRemote(true)
  timers.push(setInterval(() => void refreshRemote(), REMOTE_POLL_MS))
  // Сопряжённый позже Мак тоже заметим: раз в несколько минут — проверка, даже если других Маков не было.
  timers.push(setInterval(() => void refreshRemote(true), REMOTE_RECHECK_MS))
  let tick = 0
  timers.push(
    setInterval(() => {
      tick += 1
      const busy = service.answers.waiting().length > 0 || [...chats.values()].some((chat) => chat.state === 'working')
      if (busy || tick % Math.round(CHATS_IDLE_POLL_MS / CHATS_POLL_MS) === 0) void refreshChats()
    }, CHATS_POLL_MS)
  )
  // Ход, закончившийся без нас, и «протухание» (15 минут без новостей) — раз в 10 секунд.
  timers.push(
    setInterval(() => {
      void service.answers.retry().then(() => {
        void updateStatus()
      })
    }, RETRY_MS)
  )

  // ── команда и обработчики ─────────────────────────────────────────────────────────────
  // Щелчок по значку: панель открывается сразу на вопросе, который ждёт ответа (в чате в фокусе, потом
  // в любом чате этого Мака, потом на другом Маке). Окошка у значка Orca плагинам не даёт, так что
  // это ближайшее: ответ — одним нажатием на экране вопроса.
  let pendingGoto: (Goto & { at: number }) | null = null
  orca.commands.register('open', async () => {
    const cli = bridge.orcaCli()
    if (!cli) return tr('Не найден CLI Orca')
    const focusedLocal = followed && !followed.remote ? followed.sessionId : null
    const goto = (await service.firstQuestion(focusedLocal).catch(() => null)) ?? remoteFirst
    pendingGoto = goto ? { ...goto, at: Date.now() } : null
    await run(cli, ['plugin', 'open', installedKey('progress'), '--panel', PANEL_ID]).catch((error) => orca.log(tr('progress: панель не открылась: {0}', describe(error))))
    if (goto) {
      try {
        orca.panels.post('progress.goto', goto)
      } catch {}
    }
    return goto ? tr('Прогресс: вопрос {0}', goto.questionId) : tr('Прогресс открыт')
  })

  const handle = (name: string, handler: (raw: unknown) => unknown): void => {
    orca.panels.handle(name as never, async (raw: unknown) => json(await handler(raw)))
  }
  // Orca принимает только чистый JSON: поля со значением undefined убираем.
  const json = <T>(value: T): never => (value === undefined ? null : JSON.parse(JSON.stringify(value))) as never
  const input = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {})
  handle('dashboard.get', async (raw) =>
    dashboardFor(input(raw), followed, {
      hostEnv,
      remote: (env, data) => remoteDashboards.get(env, String(data.sessionId), typeof data.since === 'string' ? data.since : undefined),
      local: (sessionId, since) => service.dashboard(sessionId, since)
    }) as never
  )

  handle('runs.list', async (raw) => ({ hosts: await service.allRuns(input(raw).force === true), at: Date.now() }) as never)

  handle('answer.send', async (raw) => {
    const o = input(raw)
    const env = await hostEnv(o.hostId)
    const result = env ? ((await bridge.pluginRequest(env, REMOTE_PLUGIN_KEY, REMOTE_REQUEST, { ...o, op: 'answer' }, 40_000)) as { result: string }).result : await service.send(o)
    forgetRemote(env, o.sessionId)
    notify('answers')
    return { result }
  })

  handle('answer.cancel', async (raw) => {
    const o = input(raw)
    const env = await hostEnv(o.hostId)
    if (env) await bridge.pluginRequest(env, REMOTE_PLUGIN_KEY, REMOTE_REQUEST, { ...o, op: 'cancel' }, 20_000)
    else await service.cancel(o)
    forgetRemote(env, o.sessionId)
    notify('answers')
    return { ok: true }
  })

  handle('panel.opened', async (raw) => {
    const o = input(raw)
    if (!isSessionId(o.sessionId)) return { ok: false }
    const env = await hostEnv(o.hostId)
    if (env) {
      await bridge.pluginRequest(env, REMOTE_PLUGIN_KEY, REMOTE_REQUEST, { op: 'opened', sessionId: o.sessionId }, 20_000).catch(() => null)
      forgetRemote(env, o.sessionId)
    } else await service.panelOpened(o.sessionId)
    void updateStatus()
    return { ok: true }
  })

  handle('attachment.open', async (raw) => {
    const o = input(raw)
    const env = await hostEnv(o.hostId)
    if (!env) return service.open(o) as never
    // Файл на другом Маке: потоком с того Мака во вкладку Orca (или в редактор Orca, если он в
    // пространстве того Мака). Finder того Мака отсюда не открыть.
    if (o.reveal === true) throw Object.assign(new Error(tr('Файл лежит на другом Маке — показать его в Finder можно только там')), { code: 'not_permitted' })
    return service.openRemote(String(o.hostId), env, o) as never
  })

  handle('attachment.earlier', async (raw) => {
    const o = input(raw)
    const env = await hostEnv(o.hostId)
    if (env) return (await bridge.pluginRequest(env, REMOTE_PLUGIN_KEY, REMOTE_REQUEST, { ...o, op: 'earlier' }, 30_000)) as never
    return service.earlier(o) as never
  })

  handle('attachment.folder', async (raw) => {
    const o = input(raw)
    const env = await hostEnv(o.hostId)
    if (!env) return service.folder(o) as never
    const reply = (await bridge.pluginRequest(env, REMOTE_PLUGIN_KEY, REMOTE_REQUEST, { ...o, op: 'folder' }, 30_000)) as { entries?: unknown }
    if (!Array.isArray(reply?.entries)) throw Object.assign(new Error(tr('«Прогресс» на том Маке старой версии и не показывает папки. Обновите его там.')), { code: 'unavailable' })
    return reply as never
  })

  handle('saveRuns.get', async (raw) => {
    const o = input(raw)
    if (await hostEnv(o.hostId)) return { root: null, git: false, folder: null, remote: true } as never
    return service.saveRunsInfo(o) as never
  })

  handle('saveRuns.set', async (raw) => {
    const o = input(raw)
    if (await hostEnv(o.hostId)) throw Object.assign(new Error(tr('Чат на другом Маке — папку задают там')), { code: 'not_permitted' })
    return service.setSaveRuns(o) as never
  })

  // Панель при запуске забирает переход, заказанный щелчком по значку (если открылась только что).
  handle('goto.take', async () => {
    const goto = pendingGoto && Date.now() - pendingGoto.at < 15_000 ? pendingGoto : null
    pendingGoto = null
    return { goto: goto ? { sessionId: goto.sessionId, hostId: goto.hostId, questionId: goto.questionId } : null } as never
  })

  handle('attachment.preview', async (raw) => {
    const o = input(raw)
    const env = await hostEnv(o.hostId)
    if (env) return (await bridge.pluginRequest(env, REMOTE_PLUGIN_KEY, REMOTE_REQUEST, { ...o, op: 'preview' }, 30_000)) as never
    return service.preview(o) as never
  })

  handle('attachment.mobileFetch', async (raw) => {
    const { hostId, sessionId, ref, href, op, offset = 0, length = MOBILE_FILE_CHUNK_BYTES } = input(raw)
    if (
      (hostId != null && (typeof hostId !== 'string' || hostId.length === 0)) ||
      (op !== undefined && op !== 'fetch') ||
      !isSessionId(sessionId) || typeof ref !== 'string' || !ref ||
      (href !== undefined && typeof href !== 'string') ||
      typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 ||
      typeof length !== 'number' || !Number.isSafeInteger(length) || length < 1
    ) throw Object.assign(new Error(tr('Неверные параметры чтения вложения')), { code: 'invalid_params' })

    const env = await hostEnv(hostId)
    const request = { sessionId, ref, href, offset, length: Math.min(length, MOBILE_FILE_CHUNK_BYTES) }
    const reply = env
      ? input(await bridge.pluginRequest(env, REMOTE_PLUGIN_KEY, REMOTE_REQUEST, { ...request, op: 'fetch' }, 30_000))
      : await service.fetch(request)
    const { name, size, mtimeMs, base64 } = reply
    if (
      typeof name !== 'string' || !name || typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0 ||
      reply.offset !== offset || typeof base64 !== 'string' ||
      base64.length > Math.ceil(Math.min(request.length, Math.max(0, size - offset)) / 3) * 4 ||
      (mtimeMs !== undefined && (typeof mtimeMs !== 'number' || !Number.isFinite(mtimeMs)))
    ) throw Object.assign(new Error(tr('Не удалось прочитать вложение с Мака')), { code: 'unavailable' })

    // Пути на диске не нужны клиенту: следующий кусок снова разрешается по ссылке вложения.
    return { name, size, mtimeMs, offset, base64 }
  })

  handle('chat.reveal', async (raw) => {
    const o = input(raw)
    if (!isSessionId(o.sessionId)) throw Object.assign(new Error(tr('Нет id чата')), { code: 'invalid_params' })
    if (await hostEnv(o.hostId)) {
      // Чат на другом Маке: открываем его пространство в этом окне Orca (workspace.list + workspace.open).
      const { workspaces } = await orca.host.call('workspace.list', {})
      const workspaceId = findWorkspaceFor(workspaces as WorkspaceRow[], { hostId: String(o.hostId), worktreeId: typeof o.workspaceId === 'string' ? o.workspaceId : null })
      if (!workspaceId) throw Object.assign(new Error(tr('Пространство этого чата не видно в Orca на этом Маке')), { code: 'unavailable' })
      await orca.host.call('workspace.open', { workspaceId })
      return { ok: true, workspace: true }
    }
    await bridge.revealChat(o.sessionId)
    return { ok: true }
  })

  handle('follow.get', async () => ({ followed }) as never)

  // Экран панели и закреплённый чат переживают перезапуск Orca (файл только для этого пользователя).
  const VIEW_FILE = 'panel-view.json'
  handle('view.get', async () => {
    try {
      return JSON.parse(await readFile(join(stateRoot(), VIEW_FILE), 'utf8')) as never
    } catch {
      return {} as never
    }
  })
  handle('view.set', async (raw) => {
    const text = JSON.stringify(raw ?? {})
    if (text.length > 4096) throw Object.assign(new Error(tr('Слишком большое состояние')), { code: 'too_large' })
    lastView = `${text}\n`
    await writeFileIn(stateRoot(), VIEW_FILE, lastView, { atomic: true, mode: 0o600 })
    return { ok: true }
  })

  // Для других Маков: `orca plugin dev request local.progress progress.snapshot --environment …`.
  handle(REMOTE_REQUEST, async (raw) => (await service.remoteRequest(raw)) as never)

  void lastPosted
}

export function deactivate(): void {
  for (const timer of timers.splice(0)) clearInterval(timer)
  for (const stop of stops.splice(0)) {
    try {
      stop()
    } catch {}
  }
  watcher?.close()
  watcher = null
}
