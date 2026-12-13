// Чат в фокусе → что показывает панель: чат на другом Маке (с прогоном и без), назад в чат этого Мака,
// закреплённый из «Все Маки» прогон при смене чата. «Другой Мак» — настоящий ProgressService на своей временной папке.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import type { FocusedChat } from '../bridge/orca-bridge.ts'
import { type DashboardNone, type DashboardOk, type Model, PAGE, renderHome, type StoryTab, type Preview } from '../view/render.ts'
import { runCli } from './cli.ts'
import { dashboardFor, type DashboardDeps, type Followed, followChanged, followFocus } from './focus.ts'
import { ProgressService } from './service.ts'

const ATLAS = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const LOCAL_CHAT = randomUUID() // «orca» на этом Маке, в нём идёт прогон
const ATLAS_CHAT = randomUUID() // «atlas» на Atlas

const focus = (over: Partial<FocusedChat>): FocusedChat => ({ sessionId: null, workspaceId: 'w', tabId: null, remote: false, ...over })
const noHost = () => null

// Два Мака: у каждого своя папка прогресса и свой сервис; панель этого Мака ходит на Atlas через deps.remote.
async function setup(t: TestContext) {
  const dirs = await Promise.all(['here', 'atlas', 'cwd'].map((name) => mkdtemp(join(tmpdir(), `progress-focus-${name}-`))))
  t.after(() => Promise.all(dirs.map((path) => rm(path, { recursive: true, force: true }))))
  const [hereHome, atlasHome, cwd] = dirs
  const service = (home: string) =>
    new ProgressService({
      home,
      chat: () => null,
      answerChats: { probe: async () => ({ found: true, working: false, needsPerson: false, approvals: 0, canceled: false }), async send() {} },
      whenWorking: async () => 'now',
      remote: async () => ({}),
      hosts: async () => [{ id: 'local', label: 'Этот Mac', environment: null }],
      async openFile() {},
      async openUrl() {}
    })
  const here = service(hereHome)
  const atlas = service(atlasHome)
  const start = (home: string, sessionId: string, title: string) => runCli(['start', title], { cwd, now: () => new Date(), out() {}, sessionId, home })
  assert.equal(await start(hereHome, LOCAL_CHAT, 'Локальный прогон'), 0)
  const calls: string[] = []
  const deps: DashboardDeps = {
    async hostEnv(hostId) {
      if (hostId === null || hostId === 'local') return null
      if (hostId !== ATLAS) throw new Error('Этот Мак сейчас не на связи')
      return ATLAS
    },
    async remote(env, input) {
      calls.push(`remote:${env}:${String(input.sessionId)}`)
      return (await atlas.remoteRequest(input)) as Record<string, unknown>
    },
    async local(sessionId, since) {
      calls.push(`local:${sessionId}`)
      return here.dashboard(sessionId, since)
    }
  }
  return { deps, calls, startOnAtlas: (title: string) => start(atlasHome, ATLAS_CHAT, title) }
}

function model(reply: DashboardOk | DashboardNone): Model {
  return {
    now: Date.now(),
    narrow: false,
    stack: [{ kind: 'home' }],
    direction: 'none',
    target: null,
    data: { loading: false, reply },
    runs: { loading: false },
    historyTab: 'activity',
    historyLimit: { activity: PAGE, answered: PAGE, deliverables: PAGE },
    finishedShown: false,
    ticketTabs: new Map<string, StoryTab>(),
    macsFinishedShown: new Set<string>(),
    previews: new Map<string, Preview>(),
    folders: new Map(),
    saveRuns: null,
    whatsNewSeen: null,
    settings: null,
    busy: new Set<string>()
  }
}
const html = (reply: Record<string, unknown>) => renderHome(model(reply as DashboardOk | DashboardNone)).map((part) => part.html).join('\n')

test('чат на другом Маке с прогоном: прогон с того Мака, не последний локальный', async (t) => {
  const { deps, calls, startOnAtlas } = await setup(t)
  assert.equal(await startOnAtlas('Прогон на Atlas'), 0)
  let followed: Followed = { sessionId: LOCAL_CHAT, hostId: null, remote: false }
  const next = followFocus(focus({ sessionId: ATLAS_CHAT, remote: true, hostId: ATLAS, ambiguous: false }), noHost)
  assert.deepEqual(next, { sessionId: ATLAS_CHAT, hostId: ATLAS, remote: true })
  assert.equal(followChanged(followed, next!), true)
  followed = next!
  const reply = await dashboardFor({}, followed, deps)
  assert.deepEqual(calls, [`remote:${ATLAS}:${ATLAS_CHAT}`], 'спросили Atlas, локальный прогон не трогали')
  assert.equal(reply.sessionId, ATLAS_CHAT)
  assert.equal(reply.hostId, ATLAS)
  assert.equal(reply.configured, true)
  assert.match(html(reply), /Прогон на Atlas/)
  assert.doesNotMatch(html(reply), /Локальный прогон/)
})

test('чат на другом Маке без прогона: обычное «нет прогона» этого чата', async (t) => {
  const { deps, calls } = await setup(t)
  const followed = followFocus(focus({ sessionId: ATLAS_CHAT, remote: true, hostId: ATLAS, ambiguous: false }), noHost)!
  const reply = await dashboardFor({}, followed, deps)
  assert.deepEqual(calls, [`remote:${ATLAS}:${ATLAS_CHAT}`])
  assert.equal(reply.configured, false)
  assert.match(html(reply), /В этом чате пока нет прогона/)
  assert.doesNotMatch(html(reply), /Локальный прогон/)
})

test('пространство на другом Маке с несколькими чатами или «Прогресс» там молчит: не чужой прогон', async (t) => {
  const { deps, calls } = await setup(t)
  const followed = followFocus(focus({ remote: true, hostId: ATLAS, ambiguous: true }), noHost)
  assert.deepEqual(followed, { sessionId: null, hostId: ATLAS, remote: true })
  const reply = await dashboardFor({}, followed!, deps)
  assert.deepEqual(calls, [])
  assert.match(html(reply), /несколько чатов/)
  const silent = await dashboardFor({}, { sessionId: ATLAS_CHAT, hostId: ATLAS, remote: true }, { ...deps, remote: async () => Promise.reject(new Error('plugin not loaded')) })
  assert.deepEqual(silent, { none: true, remote: true, followed: { sessionId: ATLAS_CHAT, hostId: ATLAS, remote: true } })
  assert.match(html(silent), /«Прогресс» там не отвечает/)
})

test('назад в чат этого Мака: снова его прогон; без чата в фокусе панель держит последний', async (t) => {
  const { deps, calls } = await setup(t)
  let followed: Followed = { sessionId: ATLAS_CHAT, hostId: ATLAS, remote: true }
  const next = followFocus(focus({ sessionId: LOCAL_CHAT, tabId: `agent-session:${LOCAL_CHAT}` }), noHost)!
  assert.equal(followChanged(followed, next), true)
  followed = next
  const reply = await dashboardFor({}, followed, deps)
  assert.deepEqual(calls, [`local:${LOCAL_CHAT}`])
  assert.match(html(reply), /Локальный прогон/)
  assert.equal(followFocus(focus({ tabId: 'terminal:1' }), noHost), undefined, 'терминал или файл — держим последний')
  assert.equal(followFocus(focus({ remote: true, hostId: ATLAS, ambiguous: false }), noHost), undefined, 'на том Маке в пространстве нет чатов')
})

test('закреплённый из «Все Маки» прогон держится в том же чате и отпускается при смене чата', async (t) => {
  const { deps, calls, startOnAtlas } = await setup(t)
  assert.equal(await startOnAtlas('Прогон на Atlas'), 0)
  // Панель: target — закреплённый прогон; событие 'focus' (смена показываемого чата) его снимает (view/main.ts).
  let followed: Followed = { sessionId: LOCAL_CHAT, hostId: null, remote: false }
  let target: { sessionId: string; hostId: string | null } | null = { sessionId: ATLAS_CHAT, hostId: ATLAS }
  const onFocus = (f: FocusedChat) => {
    const next = followFocus(f, noHost)
    if (next === undefined || !followChanged(followed, next)) return
    followed = next
    target = null
  }
  const ask = () => dashboardFor(target ? { sessionId: target.sessionId, hostId: target.hostId } : {}, followed, deps)
  assert.equal((await ask()).sessionId, ATLAS_CHAT, 'закреплённый прогон с Atlas')
  onFocus(focus({ sessionId: LOCAL_CHAT, tabId: `agent-session:${LOCAL_CHAT}` })) // тот же чат, новый опрос
  onFocus(focus({ tabId: 'terminal:1' })) // ушли на терминал — чата в фокусе нет
  assert.notEqual(target, null, 'в том же чате закрепление держится')
  onFocus(focus({ sessionId: ATLAS_CHAT, remote: true, hostId: ATLAS, ambiguous: false })) // перешли в чат на Atlas
  assert.equal(target, null, 'другой чат — закрепление снято')
  assert.equal((await ask()).sessionId, ATLAS_CHAT)
  target = { sessionId: ATLAS_CHAT, hostId: ATLAS }
  onFocus(focus({ sessionId: LOCAL_CHAT, tabId: `agent-session:${LOCAL_CHAT}` }))
  assert.equal(target, null)
  const reply = await ask()
  assert.equal(reply.sessionId, LOCAL_CHAT)
  assert.equal(calls.at(-1), `local:${LOCAL_CHAT}`)
})
