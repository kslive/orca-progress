// Настоящая панель (main.ts) на поддельной странице и поддельном воркере: переход между чатами. Знакомый чат —
// сразу из памяти; незнакомый — прежний экран ещё 120 мс (быстрый ответ — без мигания), потом заготовка, потом
// ответ; опоздавший ответ прежнего чата не показывается и не держит запрос нового.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EMPTY_DASHBOARD } from '../shared/dashboard.ts'

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const C = '33333333-3333-4333-8333-333333333333'
const D = '44444444-4444-4444-8444-444444444444'
const TITLE: Record<string, string> = { [A]: 'Прогон A', [B]: 'Прогон B', [C]: 'Прогон C', [D]: 'Прогон D' }

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// ── поддельная страница: ровно то, чем пользуется main.ts ────────────────────────────────────
const writes: string[] = [] // каждое innerHTML по порядку: видно, что панель хоть раз показала

class FakeElement {
  className = ''
  dataset: Record<string, string> = {}
  style: Record<string, string> = {}
  children: FakeElement[] = []
  parent: FakeElement | null = null
  textContent = ''
  value = ''
  private html = ''
  readonly classList = {
    add: (name: string) => {
      if (!this.classList.contains(name)) this.className = `${this.className} ${name}`.trim()
    },
    remove: (name: string) => {
      this.className = this.className
        .split(/\s+/)
        .filter((part) => part && part !== name)
        .join(' ')
    },
    contains: (name: string) => this.className.split(/\s+/).includes(name)
  }
  get innerHTML(): string {
    return this.html
  }
  set innerHTML(value: string) {
    this.html = value
    writes.push(value)
  }
  replaceChildren(...nodes: FakeElement[]): void {
    for (const node of nodes) node.parent = this
    this.children = nodes
  }
  insertBefore(node: FakeElement, before: FakeElement | null): void {
    node.remove()
    node.parent = this
    const at = before ? this.children.indexOf(before) : -1
    if (at < 0) this.children.push(node)
    else this.children.splice(at, 0, node)
  }
  remove(): void {
    if (!this.parent) return
    this.parent.children = this.parent.children.filter((child) => child !== this)
    this.parent = null
  }
  querySelectorAll(selector: string): FakeElement[] {
    if (selector !== '[data-want]' && selector !== '[data-want-folder]') return []
    const folder = selector === '[data-want-folder]'
    const pattern = folder ? /data-want-folder="([^"]+)"/ : /data-want="([^"]+)"/
    return this.children.flatMap((part) => {
      const ref = pattern.exec(part.innerHTML)?.[1]
      if (!ref) return []
      const node = new FakeElement()
      node.dataset[folder ? 'wantFolder' : 'want'] = ref
      return [node]
    })
  }
  querySelector(): null {
    return null
  }
  closest(): null {
    return null
  }
  setAttribute(): void {}
}

const app = new FakeElement()
const toast = new FakeElement()
let click: (event: unknown) => void
Object.assign(globalThis, {
  HTMLElement: FakeElement,
  HTMLTextAreaElement: class {},
  HTMLInputElement: class {},
  document: {
    getElementById: (id: string) => (id === 'app' ? app : toast),
    createElement: () => new FakeElement(),
    addEventListener(name: string, handler: (event: unknown) => void) {
      if (name === 'click') click = handler
    },
    querySelector: () => null,
    activeElement: null
  },
  window: { scrollTo() {}, scrollY: 0, open() {} }
})

// Что сейчас на экране панели (текст разметки всех частей экрана).
const screen = () => (app.children[0]?.children ?? []).map((part) => part.innerHTML).join('\n')
const skeleton = (html: string) => /class="sk /.test(html)

// ── поддельный воркер: dashboard.get отвечает по чату в фокусе на момент запроса ──────────
function workerFake() {
  const state = { followed: { sessionId: A, hostId: null as string | null, remote: false }, delay: {} as Record<string, number> }
  const asked: { at: number; sessionId: string }[] = []
  const handlers = new Map<string, (payload: unknown) => void>()
  const reply = (sessionId: string) => ({
    version: `v-${sessionId}`,
    resultRun: sessionId === A ? '3-100' : '5-102',
    earlierCount: sessionId === A ? 1 : 0,
    sessionId,
    hostId: null,
    chat: { sessionId, title: `Чат ${TITLE[sessionId]}`, state: 'done', workspaceId: 'w', workspaceName: 'w', agent: 'claude' },
    configured: true,
    dashboard: { ...EMPTY_DASHBOARD, run: { title: TITLE[sessionId], itemLabel: 'Ticket', startedAt: '2026-12-07T10:00:00.000Z' } },
    panelOpened: true,
    file: `/state/${sessionId}/progress.jsonl`,
    root: null,
    followed: { ...state.followed }
  })
  const orca = {
    plugin: {
      on: (name: string, handler: (payload: unknown) => void) => handlers.set(name, handler),
      async request(name: string, input: Record<string, unknown> = {}) {
        if (name === 'view.get') return {}
        if (name === 'goto.take') return { goto: null }
        if (name === 'attachment.earlier') {
          assert.equal(input.sessionId, A)
          assert.equal(input.resultRun, '3-100')
          assert.equal(input.offset, 0)
          return { entries: [{ id: 'D1@1-80', title: 'Отчёт за вчера', path: 'report.html', runTitle: 'Задача A', addedAt: '2026-12-06T10:00:00.000Z' }], total: 1 }
        }
        if (name === 'attachment.preview' || name === 'attachment.folder') {
          const label = TITLE[String(input.sessionId)]
          if (input.sessionId === A) await wait(130)
          return name === 'attachment.preview'
            ? { kind: 'text', text: label, truncated: false, markdown: false }
            : { entries: [{ ref: 'D1/file', name: label + '.md', folder: false }], truncated: false }
        }
        if (name !== 'dashboard.get') return {}
        const sessionId = typeof input.sessionId === 'string' ? input.sessionId : (state.followed.sessionId as string)
        asked.push({ at: Date.now(), sessionId })
        const answer = reply(sessionId) // чат в фокусе — на момент запроса, как у воркера
        await wait(state.delay[sessionId] ?? 0)
        return input.since === answer.version ? { unchanged: true, version: answer.version } : answer
      }
    },
    storage: { get: async () => '', set: async () => {} },
    settings: { get: async () => ({}), set: async () => {} }
  }
  // Воркер перешёл в другой чат: событие панели, как orca.panels.post('progress.changed', …).
  const focus = (sessionId: string) => {
    state.followed = { sessionId, hostId: null, remote: false }
    handlers.get('progress.changed')?.({ reason: 'focus', followed: { ...state.followed }, at: Date.now() })
  }
  return { state, asked, orca, focus }
}

// Одна панель на все шаги (orca у неё глобальный, вторая панель в том же процессе слышала бы чужого воркера);
// шаги идут по очереди, каждый со своими чатами.
const worker = workerFake()
Object.assign(globalThis, { orca: worker.orca })
// Опросы панели (раз в 15 с и т. п.) в тесте не нужны и держали бы процесс: setInterval на время загрузки — пустышка.
const realInterval = globalThis.setInterval
globalThis.setInterval = (() => 0) as unknown as typeof setInterval
try {
  await import('./main.ts')
} finally {
  globalThis.setInterval = realInterval
}
await wait(30)

test('переход в незнакомый чат: прежний экран 120 мс, потом заготовка, потом его прогон; назад — сразу из памяти', async () => {
  assert.match(screen(), /Прогон A/)
  worker.state.delay[B] = 300
  worker.focus(B)
  assert.match(screen(), /Прогон A/, 'в первые миллисекунды — прежний экран')
  await wait(60)
  assert.ok(!skeleton(screen()), 'быстрый ответ ещё может успеть: заготовки нет')
  await wait(110)
  assert.ok(skeleton(screen()), 'ответ задерживается — заготовка')
  assert.doesNotMatch(screen(), /Прогон A/, 'прежний прогон уже не показывается')
  await wait(200)
  assert.match(screen(), /Прогон B/)
  assert.ok(!skeleton(screen()))
  worker.focus(A)
  assert.match(screen(), /Прогон A/, 'знакомый чат — в тот же миг, из памяти панели')
  assert.ok(!skeleton(screen()))
})

test('быстрый ответ: панель меняется сразу на прогон, без мигания заготовкой', async () => {
  worker.state.delay[D] = 15
  const from = writes.length
  worker.focus(D)
  await wait(60)
  assert.match(screen(), /Прогон D/)
  assert.ok(!writes.slice(from).some(skeleton), 'заготовка не показывалась')
})

test('опоздавший ответ прежнего чата не показывается и не держит запрос нового', async () => {
  worker.state.delay[C] = 400
  worker.focus(C) // запрос C ушёл и висит
  await wait(20)
  const switched = Date.now()
  worker.focus(A)
  assert.match(screen(), /Прогон A/, 'A — сразу из памяти')
  await wait(10)
  const askedA = worker.asked.filter((entry) => entry.sessionId === A && entry.at >= switched)
  assert.equal(askedA.length, 1, 'свежий A запрошен сразу, не дожидаясь ответа C')
  await wait(450)
  assert.match(screen(), /Прогон A/, 'поздний ответ C не перебил A')
  assert.doesNotMatch(screen(), /Прогон C/)
})

test('запоздавшие превью и папки с тем же D1 не попадают в другой чат', async () => {
  for (const to of ['preview', 'folder']) {
    const open = () => click({ target: { closest: () => ({ dataset: { act: 'nav', to, ref: 'D1' } }) }, preventDefault() {} })
    worker.focus(A)
    await wait(20)
    open()
    assert.match(screen(), /превью|Читаю папку/)
    worker.focus(D)
    await wait(30)
    open()
    await wait(20)
    assert.match(screen(), /Прогон D/)
    await wait(150)
    assert.doesNotMatch(screen(), /Прогон A/)
    assert.match(screen(), /Прогон D/)
  }
})

test('история результатов открывается по запросу и остаётся в своём чате', async () => {
  const press = (dataset: Record<string, string>) => click({ target: { closest: () => ({ dataset }) }, preventDefault() {} })
  worker.focus(A)
  await wait(20)
  press({ act: 'history-tab', id: 'deliverables' })
  assert.match(screen(), /Ранее в этом чате/)
  assert.doesNotMatch(screen(), /Отчёт за вчера/)
  press({ act: 'toggle-earlier' })
  await wait(10)
  assert.match(screen(), /Отчёт за вчера/)
  assert.match(screen(), /data-ref="D1@1-80"/)
  worker.focus(D)
  await wait(35)
  assert.doesNotMatch(screen(), /Отчёт за вчера|Ранее в этом чате/)
})
