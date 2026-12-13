// MCP-сервер Progress по stdio (JSON-RPC 2.0, одно сообщение на строку). Без SDK: initialize
// (с полем `instructions` — сжатые правила навыка), tools/list, tools/call, ping. Orca запускает его
// для каждого нового чата; чат сервер узнаёт сам (binding.ts) один раз и запоминает.
import { createInterface } from 'node:readline'
import { MCP_SERVER_NAME, TOOL_SEARCH_QUERY } from '../shared/tools.ts'
import { resolveSession, type Binding } from './binding.ts'
import { runCli } from './cli.ts'
import { checkInput, progressTools } from './tools.ts'

export const SERVER_VERSION = '1.0.0'
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05']

// Попадает в системный промпт Claude Code. Коротко, как навык orca-progress.
export const INSTRUCTIONS = [
  'Progress: a live dashboard for this chat in Orca (panel "Прогресс", All Macs view). Use it when working through a spec or a set of tickets, on any job over 5 steps or 30 minutes, or when the user asks for a progress dashboard.',
  `Before the first update (and after each compaction) load all tools at once with ToolSearch, max_results 11: ${TOOL_SEARCH_QUERY}. Without the tools, run the orca-progress command; if a tool call says the tool isn't found, use the command for the rest of that reply.`,
  "Write every title, note, question and outcome in the user's language (Russian when the user writes Russian), for a product manager, in plain words. Record each change the moment it happens.",
  '1 Set up: progress_show; continue an open run for this job. A Finished run is closed: progress_start a new one, then add every ticket in order, titled "Ticket 01: <title>", each with estimateMinutes, plus waitsFor/source where they apply. A job without tickets: itemLabel "Step".',
  '2 Work: status working + stage Build, then Review, Fixes, Verify, then status done. progress_deliverable_add for anything reviewable (files, screenshots, reports, links: every artifact and proof of work), progress_activity_add for milestones, progress_ticker for what you do now; tag each with ticket. A ticket past its estimate with no update turns stuck: keep its stage current or raise estimateMinutes. Long measured jobs: progress/eta/detail on the ticket. blocked and stuck only for things outside the run.',
  '3 Ask: decisions that belong to the user go to progress_question_ask with lettered options and recommend (big only for the big-question tests). Do what it prints. The user can answer from the panel at any moment: "Q7 B" or "Q7: <words>" arrives in this chat; record it with progress_question_answer and do what that prints.',
  '4 Finish: when every ticket is done or skipped and every question answered, progress_finish with a one-line outcome; with open questions, leave the run open and tell the user in chat which ones.'
].join('\n')

type Message = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> }

export type McpOptions = {
  cwd?: string
  resolve?: () => Promise<Binding>
  write?: (line: string) => void
  now?: () => Date
  home?: string
}

export function createMcpServer(options: McpOptions = {}) {
  const write = options.write ?? ((line: string) => process.stdout.write(`${line}\n`))
  const resolve = options.resolve ?? (() => resolveSession())
  let binding: Binding | null = null
  const session = async (): Promise<string | null> => {
    if (binding?.sessionId) return binding.sessionId
    binding = await resolve().catch(() => ({ sessionId: null, how: 'none' as const }))
    return binding.sessionId
  }

  const reply = (id: Message['id'], result: unknown) => write(JSON.stringify({ jsonrpc: '2.0', id, result }))
  const error = (id: Message['id'], code: number, message: string) => write(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }))

  async function call(params: Record<string, unknown> | undefined): Promise<{ content: { type: 'text'; text: string }[]; isError: boolean }> {
    const tool = progressTools.find((entry) => entry.name === params?.name)
    const text = (value: string, isError: boolean) => ({ content: [{ type: 'text' as const, text: value }], isError })
    if (!tool) return text(`Unknown tool: ${String(params?.name)}`, true)
    const input = (params?.arguments ?? {}) as Record<string, unknown>
    const problem = checkInput(tool, input)
    if (problem) return text(problem, true)
    const lines: string[] = []
    const code = await runCli(tool.args(input), {
      cwd: options.cwd ?? process.cwd(),
      sessionId: await session(),
      out: (line) => lines.push(line),
      now: options.now,
      home: options.home
    }).catch((failure: unknown) => {
      lines.push(failure instanceof Error ? failure.message : String(failure))
      return 1
    })
    const output = lines.join('\n')
    return text(code === 0 && tool.note ? `${output}\n${tool.note}` : output, code !== 0)
  }

  async function handle(message: Message): Promise<void> {
    const { id, method, params } = message
    const isRequest = id !== undefined && id !== null
    if (!method) return
    try {
      switch (method) {
        case 'initialize': {
          const asked = typeof params?.protocolVersion === 'string' ? params.protocolVersion : PROTOCOLS[0]
          return reply(id, {
            protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: `orca-${MCP_SERVER_NAME}`, title: 'Orca Progress', version: SERVER_VERSION },
            instructions: INSTRUCTIONS
          })
        }
        case 'ping':
          return reply(id, {})
        case 'tools/list':
          return reply(id, {
            tools: progressTools.map(({ name, title, description, inputSchema }) => ({ name, title, description, inputSchema }))
          })
        case 'tools/call':
          return reply(id, await call(params))
        case 'resources/list':
          return reply(id, { resources: [] })
        case 'prompts/list':
          return reply(id, { prompts: [] })
        default:
          if (method.startsWith('notifications/')) return
          if (isRequest) return error(id, -32601, `Method not found: ${method}`)
      }
    } catch (failure) {
      if (isRequest) error(id, -32603, failure instanceof Error ? failure.message : String(failure))
    }
  }

  // Строка JSON → ответ. Пачки (массивы) тоже понимаем.
  async function receive(line: string): Promise<void> {
    if (!line.trim()) return
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      return error(null, -32700, 'Parse error')
    }
    for (const message of [parsed].flat() as Message[]) await handle(message)
  }

  return { receive }
}

// Запуск как процесса: читает stdin построчно; вызовы идут по очереди, чтобы ответы шли по порядку.
export function serveStdio(options: McpOptions = {}): void {
  const server = createMcpServer(options)
  let queue = Promise.resolve()
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
  lines.on('line', (line) => {
    queue = queue.then(() => server.receive(line)).catch(() => {})
  })
  lines.on('close', () => {
    void queue.then(() => process.exit(0))
  })
}
