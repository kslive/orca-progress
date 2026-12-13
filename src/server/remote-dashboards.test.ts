// Дашборды чатов других Маков: последний известный ответ сразу, свежий — в фоне; склейка запросов; forget.
import assert from 'node:assert/strict'
import test from 'node:test'
import { RemoteDashboards } from './remote-dashboards.ts'

const ENV = 'aaaaaaaa'
const CHAT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

// «Тот Мак»: версия ответа меняется, когда меняется его прогресс; с since и без перемен — unchanged.
function host() {
  const state = { version: 'v1', title: 'Редизайн', delay: 0, fail: false }
  const calls: Record<string, unknown>[] = []
  const fetch = async (env: string, input: Record<string, unknown>) => {
    calls.push({ env, ...input })
    if (state.delay) await new Promise((r) => setTimeout(r, state.delay))
    if (state.fail) throw new Error('plugin not loaded')
    if (input.since === state.version) return { unchanged: true, version: state.version }
    return { version: state.version, sessionId: input.sessionId, title: state.title }
  }
  return { state, calls, fetch }
}

test('незнакомый чат читается сейчас; знакомый — сразу из памяти, а несвежий ещё и в фоне', async () => {
  let clock = 1_000_000
  const { state, calls, fetch } = host()
  const changes: string[] = []
  const cache = new RemoteDashboards({ fetch, now: () => clock, onChange: (env, sessionId) => changes.push(`${env}|${sessionId}`) })
  assert.equal((await cache.get(ENV, CHAT)).title, 'Редизайн')
  assert.equal(calls.length, 1)
  clock += 500
  assert.equal((await cache.get(ENV, CHAT)).title, 'Редизайн')
  assert.equal(calls.length, 1, 'свежий ответ — без запроса')
  state.version = 'v2'
  state.title = 'Редизайн, тикет 3 готов'
  state.delay = 30
  clock += 5000
  const started = Date.now()
  assert.equal((await cache.get(ENV, CHAT)).title, 'Редизайн', 'несвежий — сразу, не дожидаясь того Мака')
  assert.ok(Date.now() - started < 25)
  assert.deepEqual(calls.at(-1), { env: ENV, op: 'dashboard', sessionId: CHAT, since: 'v1' }, 'в фоне — с версией, что уже есть')
  await new Promise((r) => setTimeout(r, 50))
  assert.deepEqual(changes, [`${ENV}|${CHAT}`], 'изменился — панели сообщили')
  assert.equal((await cache.get(ENV, CHAT)).title, 'Редизайн, тикет 3 готов')
})

test('since: панель уже показывает эту версию — «не изменилось»; без перемен у того Мака — ни onChange, ни нового ответа', async () => {
  let clock = 1_000_000
  const { calls, fetch } = host()
  const changes: string[] = []
  const cache = new RemoteDashboards({ fetch, now: () => clock, onChange: () => changes.push('x') })
  assert.deepEqual(await cache.get(ENV, CHAT, 'v1'), { unchanged: true, version: 'v1' })
  clock += 5000
  assert.deepEqual(await cache.get(ENV, CHAT, 'v1'), { unchanged: true, version: 'v1' })
  await new Promise((r) => setTimeout(r, 5))
  assert.equal(calls.length, 2)
  assert.deepEqual(changes, [])
  clock += 1000
  assert.equal(calls.length, 2)
  await cache.get(ENV, CHAT)
  assert.equal(calls.length, 2, 'фоновое «не изменилось» освежило ответ')
})

test('запросы к одному чату склеиваются; prefetch — тот же запрос, что ждёт панель', async () => {
  const { state, calls, fetch } = host()
  state.delay = 20
  const cache = new RemoteDashboards({ fetch })
  cache.prefetch(ENV, CHAT)
  const [a, b] = await Promise.all([cache.get(ENV, CHAT), cache.get(ENV, CHAT)])
  assert.equal(calls.length, 1)
  assert.equal(a.title, 'Редизайн')
  assert.equal(b.title, 'Редизайн')
  cache.prefetch(ENV, CHAT)
  assert.equal(calls.length, 1, 'свежий prefetch не читает')
})

test('ошибка того Мака: у незнакомого чата — наверх (панель покажет «не отвечает»), у знакомого — прежний ответ', async () => {
  let clock = 1_000_000
  const { state, fetch } = host()
  const cache = new RemoteDashboards({ fetch, now: () => clock })
  state.fail = true
  await assert.rejects(cache.get(ENV, CHAT), /plugin not loaded/)
  state.fail = false
  await cache.get(ENV, CHAT)
  state.fail = true
  clock += 5000
  assert.equal((await cache.get(ENV, CHAT)).title, 'Редизайн')
  await new Promise((r) => setTimeout(r, 5))
  clock += 11 * 60_000
  await assert.rejects(cache.get(ENV, CHAT), /plugin not loaded/, 'слишком старый не показывается')
})

test('forget: следующий get ждёт свежий ответ, а начатое раньше чтение его не затирает', async () => {
  let clock = 1_000_000
  const { state, calls, fetch } = host()
  const cache = new RemoteDashboards({ fetch, now: () => clock })
  await cache.get(ENV, CHAT)
  state.delay = 40
  clock += 5000
  void cache.get(ENV, CHAT) // фоновое чтение началось до ответа на вопрос
  state.version = 'v2'
  state.title = 'Вопрос закрыт'
  state.delay = 0
  cache.forget(ENV, CHAT)
  assert.equal((await cache.get(ENV, CHAT)).title, 'Вопрос закрыт')
  await new Promise((r) => setTimeout(r, 60))
  assert.equal((await cache.get(ENV, CHAT)).title, 'Вопрос закрыт', 'старое чтение не вернуло прежний ответ')
  assert.equal(calls.length, 3)
})

test('помнит не больше max чатов: давно не нужные уходят первыми', async () => {
  const { calls, fetch } = host()
  const cache = new RemoteDashboards({ fetch, max: 2 })
  const chat = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
  await cache.get(ENV, chat(1))
  await cache.get(ENV, chat(2))
  await cache.get(ENV, chat(3))
  assert.equal(calls.length, 3)
  await cache.get(ENV, chat(3))
  await cache.get(ENV, chat(2))
  assert.equal(calls.length, 3)
  await cache.get(ENV, chat(1))
  assert.equal(calls.length, 4, 'первый вытеснен')
})
