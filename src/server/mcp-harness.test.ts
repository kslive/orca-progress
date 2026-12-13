// MCP-сервер как отдельный процесс (как его запускает Orca): initialize, tools/list и полный мини-прогон
// через tools/call. HOME и чат поддельные — настоящие чаты не трогаются.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createMcpServer } from './mcp.ts'
import { readProgress } from './progress-file.ts'

const SERVER = fileURLToPath(new URL('../bin/orca-progress-mcp.ts', import.meta.url))

function startServer(env: Record<string, string>, cwd: string) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', SERVER], { cwd, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] })
  let buffer = ''
  let nextId = 1
  const waiting = new Map<number, (message: any) => void>()
  child.stdout.on('data', (chunk) => {
    buffer += chunk
    let index: number
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index)
      buffer = buffer.slice(index + 1)
      if (!line.trim()) continue
      const message = JSON.parse(line)
      waiting.get(message.id)?.(message)
      waiting.delete(message.id)
    }
  })
  const request = (method: string, params?: unknown) =>
    new Promise<any>((resolve) => {
      const id = nextId++
      waiting.set(id, resolve)
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const reply = await request('tools/call', { name, arguments: args })
    return { text: reply.result.content.map((part: { text: string }) => part.text).join('\n') as string, isError: reply.result.isError as boolean }
  }
  return { child, request, call, notify: (method: string) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method })}\n`) }
}

test('the MCP server runs a whole mini-run for its chat', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'progress-mcp-home-'))
  const cwd = await mkdtemp(join(tmpdir(), 'progress-mcp-work-'))
  const session = '0f0f0f0f-1111-2222-3333-444444444444'
  const server = startServer({ HOME: home, ORCA_AGENT_SESSION_ID: session }, cwd)
  t.after(async () => {
    server.child.kill()
    await Promise.all([rm(home, { recursive: true, force: true }), rm(cwd, { recursive: true, force: true })])
  })

  const init = await server.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'harness', version: '1' } })
  assert.equal(init.result.protocolVersion, '2025-06-18')
  assert.match(init.result.instructions, /user's language/)
  assert.match(init.result.instructions, /select:mcp__progress__progress_show/)
  server.notify('notifications/initialized')
  const list = await server.request('tools/list')
  const names = list.result.tools.map((tool: { name: string }) => tool.name)
  assert.equal(names.length, 11)
  assert.ok(names.includes('progress_ticket_update') && names.includes('orca_progress'))

  assert.equal((await server.call('progress_start', { title: 'Экспорт отчётов', subtitle: 'CSV и PDF' })).isError, false)
  for (const [title, estimate] of [
    ['Тикет 01: Кнопка экспорта', 30],
    ['Тикет 02: CSV', 60],
    ['Тикет 03: PDF', 90]
  ] as const)
    assert.equal((await server.call('progress_ticket_add', { title, estimateMinutes: estimate })).isError, false)
  await server.call('progress_ticket_update', { id: 'T01', status: 'working', stage: 'Build' })
  await server.call('progress_ticket_update', { id: 'T02', status: 'working', progress: 40, eta: '25m', detail: 'Строка 400/1000' })
  const asked = await server.call('progress_question_ask', {
    title: 'Формат дат',
    question: 'Какой формат дат в CSV?',
    options: [
      { letter: 'A', label: 'ISO 8601', consequence: 'Удобно машинам' },
      { letter: 'B', label: 'ДД.ММ.ГГГГ', consequence: 'Удобно людям' }
    ],
    recommend: 'A',
    ticket: 'T02'
  })
  assert.equal(asked.isError, false)
  assert.match(asked.text, /Q1/)
  assert.match(asked.text, /progress_question_answer/)
  assert.equal((await server.call('progress_question_answer', { id: 'Q1', choice: 'B', words: 'Для бухгалтерии' })).isError, false)
  assert.equal((await server.call('progress_deliverable_add', { title: 'Скриншот кнопки', target: 'https://example.com/shot.png', ticket: 'T01', kind: 'screenshot' })).isError, false)
  assert.equal((await server.call('progress_activity_add', { text: 'Кнопка готова к ревью', ticket: 'T01' })).isError, false)
  assert.equal((await server.call('progress_ticker', { text: 'Пишу тесты экспорта' })).isError, false)
  const refused = await server.call('progress_finish', { outcome: 'Готово' })
  assert.equal(refused.isError, true, 'tickets are still open')
  for (const id of ['T01', 'T02', 'T03']) await server.call('progress_ticket_update', { id, status: 'done' })
  const finished = await server.call('progress_finish', { outcome: 'Экспорт CSV и PDF готов' })
  assert.equal(finished.isError, false, finished.text)
  const shown = await server.call('progress_show')
  assert.match(shown.text, new RegExp(`Chat: ${session}`))
  assert.match(shown.text, /Finished/)
  assert.equal((await server.call('progress_ticket_add', { title: 'x' })).isError, true, 'estimateMinutes is required')

  const { dashboard } = await readProgress(session, new Date(), home)
  assert.equal(dashboard.run?.title, 'Экспорт отчётов')
  assert.equal(dashboard.tickets.length, 3)
  assert.equal(dashboard.questions.answered[0].answer?.choice, 'B')
  assert.equal(dashboard.deliverables.length, 1)
  assert.equal(dashboard.run?.finished?.outcome, 'Экспорт CSV и PDF готов')
})

// In-process: a spawned server here would find this agent's own chat through its parent processes.
test('without a chat the tools say how to name one', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'progress-mcp-home-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const sent: string[] = []
  const server = createMcpServer({ cwd: home, home, resolve: async () => ({ sessionId: null, how: 'none' }), write: (line) => sent.push(line) })
  await server.receive(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'progress_show', arguments: {} } }))
  const reply = JSON.parse(sent[0])
  assert.equal(reply.result.isError, true)
  assert.match(reply.result.content[0].text, /--session/)
})
