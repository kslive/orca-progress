import { tr } from '../shared/i18n.ts'
// Orca bridge: one module the Progress and Tasks plugins share to talk to Orca about agent chats.
// This copy is part of the plugin. No sibling checkout is required.
//
// Node built-ins only, reached through process.getBuiltinModule so the file needs no @types/node and no
// ambient declarations in the plugin (works in Orca's trusted worker and in plain node >= 22.3).
// Everything that touches Orca's own databases is READ-ONLY. The runtime auth token is never logged,
// returned or put in an error message.

// ---------------------------------------------------------------------------------------------
// Public types (fields may be added, never renamed)
// ---------------------------------------------------------------------------------------------

export type Host = { id: string; label: string; environment: string | null } // environment null = this Mac
export type ChatState = 'working' | 'blocked' | 'waiting' | 'done' | 'unknown' // blocked|waiting = needs a person
export type ChatRow = {
  host: Host
  sessionId: string
  kind: 'chat' | 'terminal'
  agent: string
  state: ChatState
  title: string
  workspaceId: string | null
  workspaceName: string | null
  worktreeId: string | null
  paneKey: string | null
  lastAssistantMessage: string | null
  updatedAt: number | null
  // additions
  repo: string | null
  hostId: string | null
}

export type FocusedChat = {
  sessionId: string | null
  workspaceId: string | null
  // additions
  tabId: string | null
  remote: boolean // true when the focused tab is a chat that lives on a paired host
  hostId?: string // the paired host (`Host.id`) when the focused workspace is known to live there
  ambiguous?: boolean // this window saved no tab for that workspace and it has several chats (or its host didn't answer)
}

export type ApprovalAction = { id: string; label: string; kind?: string }
export type PendingApproval = {
  requestId: string
  title: string
  detail?: string
  actions: ApprovalAction[]
  // additions
  revision: number
  toolName?: string
  reason?: string
  personOnly?: boolean
}

export type ChatTurn = { at: number | null; state: string | null; prompt: string | null; reply: string | null; outcome: string | null }
export type ChatDetails = {
  sessionId: string
  title: string | null
  titleSource: string | null
  provider: string | null
  agent: string | null
  model: string | null
  effort: string | null
  permissionMode: string | null
  location: { executionHostId: string | null; workspaceId: string | null; workspaceKind: string | null }
  workspaceId: string | null
  createdAt: number | null
  updatedAt: number | null
  lastActivityAt: number | null
  lastTurn: ChatTurn | null
  firstPrompt: string | null
  providerSessionId: string | null
}

export type ChatSubagent = {
  id: string
  itemId: string
  label: string
  state: string | null
  agentType: string | null
  model: string | null
  tokens: number | null
  startedAt: number | null
  settledAt: number | null
  lastMessage: string | null
  background: boolean
}

export type WorkerChat = {
  dispatchId: string
  taskId: string
  title: string | null
  sessionId: string | null // assignee's Orca session id (chat workers); null for terminal workers
  handle: string | null
  status: string // pending | dispatched | completed | failed | circuit_broken
  taskStatus: string | null
  depth: number
  progressNote: string | null
  progressUpdatedAt: number | null
  createdAt: number | null
  dispatchedAt: number | null
  completedAt: number | null
  lastHeartbeatAt: number | null
  lastFailure: string | null
}

export class OrcaCliError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'OrcaCliError'
    this.code = code
  }
}

// ---------------------------------------------------------------------------------------------
// Injectable dependencies (tests replace them with fakes via configureBridge)
// ---------------------------------------------------------------------------------------------

export type ExecResult = { code: number | null; stdout: string; stderr: string; timedOut: boolean; spawnError?: string }
export type SqlValue = string | number | null
export type SqlRow = Record<string, unknown>

export type BridgeDeps = {
  exec: (file: string, args: string[], opts: { timeoutMs: number; env: Record<string, string | undefined> }) => Promise<ExecResult>
  rpc: (method: string, params: unknown, timeoutMs: number) => Promise<unknown>
  sqlite: (dbPath: string, sql: string, params: SqlValue[]) => Promise<SqlRow[]>
  exists: (path: string) => boolean
  listDir: (path: string) => string[]
  watch: (dir: string, onEvent: (filename: string | null) => void) => () => void
  env: () => Record<string, string | undefined>
  home: () => string
  now: () => number
  randomUUID: () => string
  sha256Hex: (text: string) => string
  cliCandidates: () => (string | undefined)[]
}

type Builtins = {
  child_process: {
    execFile: (
      file: string,
      args: string[],
      opts: { timeout: number; env: Record<string, string | undefined>; maxBuffer: number; encoding: 'utf8'; windowsHide: boolean },
      cb: (error: (Error & { code?: unknown; killed?: boolean; signal?: string | null }) | null, stdout: string, stderr: string) => void
    ) => unknown
  }
  fs: {
    existsSync: (path: string) => boolean
    readFileSync: (path: string, encoding: 'utf8') => string
    readdirSync: (path: string) => string[]
    watch: (path: string, listener: (event: string, filename: string | null) => void) => { close(): void; on(event: 'error', cb: (e: unknown) => void): unknown }
  }
  net: {
    createConnection: (path: string) => {
      on(event: 'connect' | 'end' | 'close', cb: () => void): unknown
      on(event: 'data', cb: (chunk: { toString(enc?: string): string }) => void): unknown
      on(event: 'error', cb: (e: Error) => void): unknown
      write(data: string): unknown
      setEncoding(enc: string): unknown
      destroy(): unknown
      end(): unknown
    }
  }
  os: { homedir: () => string }
  crypto: {
    createHash: (alg: string) => { update(s: string): { digest(enc: 'hex'): string } }
    randomUUID: () => string
  }
}

type NodeProcess = {
  env: Record<string, string | undefined>
  resourcesPath?: string
  getBuiltinModule?: (id: string) => unknown
}

// Timers through globalThis so the file type-checks with or without the DOM lib / @types/node.
const timers = globalThis as unknown as {
  setTimeout(cb: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
  setInterval(cb: () => void, ms: number): unknown
  clearInterval(handle: unknown): void
}

function nodeProcess(): NodeProcess {
  const proc = (globalThis as unknown as { process?: NodeProcess }).process
  if (!proc) throw new OrcaCliError('no_node', 'orca-bridge needs a Node runtime (process is missing).')
  return proc
}

function builtin<K extends keyof Builtins>(name: K): Builtins[K] {
  const get = nodeProcess().getBuiltinModule
  const mod = get ? get(`node:${name}`) : undefined
  if (!mod) throw new OrcaCliError('no_node', `orca-bridge needs node:${name} (process.getBuiltinModule, Node >= 22.3).`)
  return mod as Builtins[K]
}

const defaultDeps: BridgeDeps = {
  exec: (file, args, opts) =>
    new Promise((resolve) => {
      try {
        builtin('child_process').execFile(
          file,
          args,
          { timeout: opts.timeoutMs, env: opts.env, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8', windowsHide: true },
          (error, stdout, stderr) => {
            if (!error) return resolve({ code: 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), timedOut: false })
            const timedOut = Boolean(error.killed) && error.signal === 'SIGTERM'
            const code = typeof error.code === 'number' ? error.code : null
            const spawnError = typeof error.code === 'string' ? error.code : undefined
            resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), timedOut, ...(spawnError ? { spawnError } : {}) })
          }
        )
      } catch (error) {
        resolve({ code: null, stdout: '', stderr: '', timedOut: false, spawnError: error instanceof Error ? error.message : String(error) })
      }
    }),
  rpc: defaultRpc,
  sqlite: defaultSqlite,
  exists: (path) => {
    try {
      return builtin('fs').existsSync(path)
    } catch {
      return false
    }
  },
  listDir: (path) => {
    try {
      return builtin('fs').readdirSync(path)
    } catch {
      return []
    }
  },
  watch: (dir, onEvent) => {
    let watcher: { close(): void } | null = null
    try {
      const w = builtin('fs').watch(dir, (_event, filename) => onEvent(filename ?? null))
      w.on('error', () => {
        try {
          w.close()
        } catch {}
        watcher = null
      })
      watcher = w
    } catch {
      watcher = null // polling fallback still runs
    }
    return () => {
      try {
        watcher?.close()
      } catch {}
      watcher = null
    }
  },
  env: () => nodeProcess().env,
  home: () => builtin('os').homedir(),
  now: () => Date.now(),
  randomUUID: () => builtin('crypto').randomUUID(),
  sha256Hex: (text) => builtin('crypto').createHash('sha256').update(text).digest('hex'),
  cliCandidates: () => {
    const proc = nodeProcess()
    const home = deps.home()
    return [
      proc.env.ORCA_CLI,
      proc.resourcesPath ? `${proc.resourcesPath}/bin/orca` : undefined,
      '/Applications/Orca.app/Contents/Resources/bin/orca',
      `${home}/Applications/Orca.app/Contents/Resources/bin/orca`
    ]
  }
}

let deps: BridgeDeps = { ...defaultDeps }

/** Replace dependencies (tests). Pass nothing to keep the current ones. */
export function configureBridge(overrides: Partial<BridgeDeps>): void {
  deps = { ...deps, ...overrides }
}

/** Back to the real Node/Orca dependencies. */
export function resetBridge(): void {
  deps = { ...defaultDeps }
}

// ---------------------------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------------------------

const DEFAULT_TIMEOUT_MS = 20_000
const RPC_TIMEOUT_MS = 15_000
const LOCAL_HOST_ID = 'local'
const CHAT_TAB_PREFIX = 'structured-agent-session-'

/** Orca's user-data folder (macOS: ~/Library/Application Support/orca). */
export function orcaUserDataDir(): string {
  const override = deps.env().ORCA_USER_DATA_PATH
  return override && override.trim() ? override : `${deps.home()}/Library/Application Support/orca`
}

function profileStateDb(): string | null {
  const root = `${orcaUserDataDir()}/profiles`
  const preferred = `${root}/local-default/profile-state.db`
  if (deps.exists(preferred)) return preferred
  for (const name of deps.listDir(root)) {
    const candidate = `${root}/${name}/profile-state.db`
    if (deps.exists(candidate)) return candidate
  }
  return null
}

const sessionDb = () => `${orcaUserDataDir()}/agent-session-domain.db`
const orchestrationDb = () => `${orcaUserDataDir()}/orchestration.db`

// ---------------------------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------------------------

/** Absolute path of Orca's CLI, or null when Orca is not installed here. */
export function orcaCli(): string | null {
  return deps.cliCandidates().find((file): file is string => Boolean(file) && deps.exists(file as string)) ?? null
}

// Variables that would silently send a "local" CLI call to another Orca; never inherited.
const RETARGETING_ENV = ['ORCA_ENVIRONMENT', 'ORCA_PAIRING_CODE', 'ORCA_REMOTE_PAIRING']

function cliEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...deps.env() }
  for (const name of RETARGETING_ENV) delete env[name]
  return env
}

function oneLine(text: string, max = 300): string {
  const line = text.split('\n').map((part) => part.trim()).find(Boolean) ?? ''
  return line.length > max ? `${line.slice(0, max)}…` : line
}

/**
 * Run `orca <args> [--environment=<env>] --json` without a shell, parse the JSON envelope and return
 * `result`. Failures throw OrcaCliError: the CLI's own error code, or cli_not_found / timeout /
 * cli_failed / bad_json.
 */
export async function runOrca(args: string[], opts: { environment?: string | null; timeoutMs?: number } = {}): Promise<unknown> {
  const cli = orcaCli()
  if (!cli) throw new OrcaCliError('cli_not_found', 'Orca CLI not found (Orca.app is not installed here).')
  const environment = opts.environment && opts.environment !== LOCAL_HOST_ID ? opts.environment : null
  const fullArgs = [...args, ...(environment ? [`--environment=${environment}`] : []), '--json']
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const run = await deps.exec(cli, fullArgs, { timeoutMs, env: cliEnv() })
  if (run.timedOut) throw new OrcaCliError('timeout', `orca ${args.slice(0, 2).join(' ')} timed out after ${timeoutMs} ms.`)
  if (run.spawnError && !run.stdout) throw new OrcaCliError('cli_failed', `orca could not start: ${oneLine(run.spawnError)}`)
  const parsed = parseCliJson(run.stdout)
  if (parsed === undefined) {
    if (run.code === 0) throw new OrcaCliError('bad_json', `orca ${args.slice(0, 2).join(' ')} printed no JSON.`)
    throw new OrcaCliError('cli_failed', oneLine(run.stderr) || `orca ${args.slice(0, 2).join(' ')} failed (exit ${run.code}).`)
  }
  const envelope = parsed as { ok?: unknown; result?: unknown; error?: { code?: unknown; message?: unknown } }
  if (envelope && typeof envelope === 'object' && envelope.ok === false) {
    const code = typeof envelope.error?.code === 'string' ? envelope.error.code : 'cli_failed'
    const message = typeof envelope.error?.message === 'string' ? envelope.error.message : `orca ${args.slice(0, 2).join(' ')} failed.`
    throw new OrcaCliError(code, message)
  }
  if (envelope && typeof envelope === 'object' && 'result' in envelope) return envelope.result
  return parsed
}

function parseCliJson(stdout: string): unknown {
  const text = stdout.trim()
  if (!text) return undefined
  try {
    return JSON.parse(text)
  } catch {
    // Some commands print progress lines before the final JSON document: take the last JSON object.
    const start = text.lastIndexOf('\n{')
    if (start >= 0) {
      try {
        return JSON.parse(text.slice(start + 1))
      } catch {}
    }
    return undefined
  }
}

// ---------------------------------------------------------------------------------------------
// Runtime RPC (local unix socket; undocumented Orca internals)
// ---------------------------------------------------------------------------------------------

function readRuntimeMeta(): { endpoint: string; token: string } {
  const candidates = [`${orcaUserDataDir()}/orca-runtime.json`, `${deps.home()}/Library/Application Support/Orca/orca-runtime.json`]
  for (const file of candidates) {
    let text: string
    try {
      text = builtin('fs').readFileSync(file, 'utf8')
    } catch {
      continue
    }
    try {
      const meta = JSON.parse(text) as { authToken?: unknown; transports?: { kind?: unknown; endpoint?: unknown }[] }
      const endpoint = meta.transports?.find((t) => t.kind === 'unix')?.endpoint
      if (typeof endpoint === 'string' && typeof meta.authToken === 'string') return { endpoint, token: meta.authToken }
    } catch {}
  }
  throw new OrcaCliError('runtime_unavailable', 'Orca runtime metadata not found; is Orca running?')
}

function defaultRpc(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let meta: { endpoint: string; token: string }
    try {
      meta = readRuntimeMeta()
    } catch (error) {
      reject(error)
      return
    }
    const id = `orca-bridge-${deps.randomUUID()}`
    const socket = builtin('net').createConnection(meta.endpoint)
    let buffer = ''
    let done = false
    const finish = (error: Error | null, value?: unknown) => {
      if (done) return
      done = true
      timers.clearTimeout(timer)
      try {
        socket.destroy()
      } catch {}
      if (error) reject(error)
      else resolve(value)
    }
    const timer = timers.setTimeout(() => finish(new OrcaCliError('timeout', `${method} timed out after ${timeoutMs} ms.`)), timeoutMs)
    socket.setEncoding('utf8')
    socket.on('connect', () => {
      // The token goes only into the socket frame; it is never logged or echoed in errors.
      socket.write(`${JSON.stringify({ id, authToken: meta.token, method, params })}\n`)
    })
    socket.on('data', (chunk) => {
      buffer += chunk.toString()
      let index: number
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index)
        buffer = buffer.slice(index + 1)
        let frame: { id?: unknown; ok?: unknown; result?: unknown; error?: { code?: unknown; message?: unknown } }
        try {
          frame = JSON.parse(line)
        } catch {
          continue
        }
        if (frame.id !== id) continue
        if (frame.ok === false) {
          const code = typeof frame.error?.code === 'string' ? frame.error.code : 'runtime_error'
          const message = typeof frame.error?.message === 'string' ? frame.error.message : `${method} failed.`
          finish(new OrcaCliError(code, message))
        } else finish(null, frame.result)
        return
      }
    })
    socket.on('error', (error) => finish(new OrcaCliError('runtime_unavailable', `Orca runtime socket: ${oneLine(error.message, 160)}`)))
    socket.on('close', () => finish(new OrcaCliError('runtime_unavailable', `Orca runtime closed the connection before answering ${method}.`)))
  })
}

/** Call an Orca runtime RPC method on THIS Mac (unix socket from orca-runtime.json). Undocumented internals. */
export async function runtimeRpc(method: string, params: unknown, timeoutMs = RPC_TIMEOUT_MS): Promise<unknown> {
  return deps.rpc(method, params, timeoutMs)
}

// A structured-session mutation answers {ok:true,value} or {ok:false,refusal:{code,message}}.
function unwrapMutation(method: string, result: unknown): unknown {
  if (result && typeof result === 'object' && (result as { ok?: unknown }).ok === false) {
    const refusal = (result as { refusal?: { code?: unknown; message?: unknown } }).refusal
    throw new OrcaCliError(
      typeof refusal?.code === 'string' ? refusal.code : 'refused',
      typeof refusal?.message === 'string' ? refusal.message : `${method} was refused.`
    )
  }
  if (result && typeof result === 'object' && 'value' in result) return (result as { value: unknown }).value
  return result
}

// ---------------------------------------------------------------------------------------------
// Read-only SQLite
// ---------------------------------------------------------------------------------------------

type SqliteModule = {
  DatabaseSync: new (
    path: string,
    opts: { readOnly: boolean; timeout?: number }
  ) => { prepare(sql: string): { all(...params: SqlValue[]): unknown[] }; close(): void }
}

let nodeSqliteUsable: boolean | null = null

async function defaultSqlite(dbPath: string, sql: string, params: SqlValue[]): Promise<SqlRow[]> {
  if (nodeSqliteUsable !== false) {
    let mod: SqliteModule | undefined
    try {
      mod = nodeProcess().getBuiltinModule?.('node:sqlite') as SqliteModule | undefined
    } catch {
      mod = undefined
    }
    if (mod?.DatabaseSync) {
      try {
        const db = new mod.DatabaseSync(dbPath, { readOnly: true, timeout: 2000 })
        try {
          const rows = db.prepare(sql).all(...params) as SqlRow[]
          nodeSqliteUsable = true
          return rows.map((row) => ({ ...row }))
        } finally {
          db.close()
        }
      } catch (error) {
        if (nodeSqliteUsable === true) throw new OrcaCliError('sqlite_failed', oneLine(error instanceof Error ? error.message : String(error)))
        nodeSqliteUsable = false
      }
    } else nodeSqliteUsable = false
  }
  return sqliteCli(dbPath, sql, params)
}

function sqlLiteral(value: SqlValue): string {
  if (value === null) return 'NULL'
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new OrcaCliError('invalid_argument', 'non-finite SQL number')
    return String(value)
  }
  return `'${value.replace(/'/g, "''")}'`
}

/** Inline `?` placeholders (outside quotes) for the sqlite3 CLI fallback, which has no binding. */
export function inlineSqlParams(sql: string, params: SqlValue[]): string {
  let out = ''
  let next = 0
  let quote: string | null = null
  for (const ch of sql) {
    if (quote) {
      out += ch
      if (ch === quote) quote = null
    } else if (ch === "'" || ch === '"') {
      quote = ch
      out += ch
    } else if (ch === '?') {
      if (next >= params.length) throw new OrcaCliError('invalid_argument', 'too few SQL params')
      out += sqlLiteral(params[next++])
    } else out += ch
  }
  if (next !== params.length) throw new OrcaCliError('invalid_argument', 'too many SQL params')
  return out
}

async function sqliteCli(dbPath: string, sql: string, params: SqlValue[]): Promise<SqlRow[]> {
  const bin = '/usr/bin/sqlite3'
  if (!deps.exists(bin)) throw new OrcaCliError('sqlite_unavailable', 'Neither node:sqlite nor /usr/bin/sqlite3 is available.')
  const run = await deps.exec(bin, ['-readonly', '-json', '-cmd', '.timeout 2000', dbPath, inlineSqlParams(sql, params)], {
    timeoutMs: 10_000,
    env: deps.env()
  })
  if (run.timedOut) throw new OrcaCliError('timeout', 'sqlite3 timed out.')
  if (run.code !== 0) throw new OrcaCliError('sqlite_failed', oneLine(run.stderr) || `sqlite3 exit ${run.code}`)
  const text = run.stdout.trim()
  if (!text) return []
  try {
    return JSON.parse(text) as SqlRow[]
  } catch {
    throw new OrcaCliError('sqlite_failed', 'sqlite3 printed invalid JSON.')
  }
}

async function query(dbPath: string, sql: string, params: SqlValue[] = []): Promise<SqlRow[]> {
  if (!deps.exists(dbPath)) return []
  return deps.sqlite(dbPath, sql, params)
}

// ---------------------------------------------------------------------------------------------
// Small parsing helpers
// ---------------------------------------------------------------------------------------------

const str = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 ? value : null)
const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)
const obj = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null

function parseJson(text: unknown): unknown {
  if (typeof text !== 'string') return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

// orchestration.db stores SQLite datetime('now') text (UTC, no zone) or ISO strings.
function sqlTime(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string' || !value) return null
  const iso = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d+)?$/.test(value) ? `${value.replace(' ', 'T')}Z` : value
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? ms : null
}

function messageText(body: unknown): string | null {
  const blocks = obj(body)?.blocks
  if (!Array.isArray(blocks)) return null
  const text = blocks
    .map((block) => (obj(block)?.type === 'text' && typeof obj(block)?.text === 'string' ? (obj(block)?.text as string) : ''))
    .filter(Boolean)
    .join('\n')
    .trim()
  return text || null
}

function normalizeState(state: unknown): ChatState {
  return state === 'working' || state === 'blocked' || state === 'waiting' || state === 'done' ? state : 'unknown'
}

function localOnly(name: string, host: Host | undefined): void {
  if (host?.environment) {
    throw new OrcaCliError('unsupported_remote', `${name} is only possible on this Mac: Orca has no CLI for it, only a local runtime call.`)
  }
}

// ---------------------------------------------------------------------------------------------
// Hosts and chats
// ---------------------------------------------------------------------------------------------

export const LOCAL_HOST: Host = { id: LOCAL_HOST_ID, get label() { return tr('Этот Mac') }, environment: null }

/** This Mac plus every paired Orca server (`orca environment list`). Never pairs anything. */
export async function listHosts(): Promise<Host[]> {
  const [hostList, envList] = await Promise.allSettled([runOrca(['host', 'list']), runOrca(['environment', 'list'])])
  let label = LOCAL_HOST.label
  if (hostList.status === 'fulfilled') {
    const hosts = obj(hostList.value)?.hosts
    const local = Array.isArray(hosts) ? hosts.map(obj).find((h) => h?.kind === 'local') : null
    label = str(local?.machineName) ?? label
  }
  const out: Host[] = [{ ...LOCAL_HOST, label }]
  if (envList.status === 'rejected') throw envList.reason
  const environments = obj(envList.value)?.environments
  for (const raw of Array.isArray(environments) ? environments : []) {
    const env = obj(raw)
    const id = str(env?.id)
    if (!id) continue
    out.push({ id, label: str(env?.name) ?? id, environment: id })
  }
  return out
}

function toChatRow(raw: unknown, host: Host): ChatRow | null {
  const row = obj(raw)
  const sessionId = str(row?.orcaSessionId)
  if (!row || !sessionId) return null // a terminal agent that has not reported yet has no id
  return {
    host,
    sessionId,
    kind: row.kind === 'terminal' ? 'terminal' : 'chat',
    agent: str(row.agent) ?? 'unknown',
    state: normalizeState(row.state),
    title: str(row.title) ?? '',
    workspaceId: str(row.worktreeId),
    workspaceName: str(row.workspace),
    worktreeId: str(row.worktreeId),
    paneKey: str(row.paneKey),
    lastAssistantMessage: str(row.lastAssistantMessage),
    updatedAt: num(row.updatedAt),
    repo: str(row.repo),
    hostId: str(row.hostId)
  }
}

/** Chats and terminal agents of one host (default: this Mac) via `orca agent list`. */
export async function listChats(host: Host = LOCAL_HOST): Promise<{ chats: ChatRow[]; omittedHosts: string[] }> {
  const result = obj(await runOrca(['agent', 'list'], { environment: host.environment }))
  const agents = Array.isArray(result?.agents) ? result.agents : []
  const omitted = obj(result?.hostScope)?.omittedHostIds
  return {
    chats: agents.map((raw) => toChatRow(raw, host)).filter((row): row is ChatRow => row !== null),
    omittedHosts: Array.isArray(omitted) ? omitted.filter((id): id is string => typeof id === 'string') : []
  }
}

/** Addition: chats of every host from listHosts(); an unreachable host lands in omittedHosts. */
export async function listChatsAllHosts(hosts?: Host[]): Promise<{ chats: ChatRow[]; omittedHosts: string[] }> {
  const all = hosts ?? (await listHosts())
  const settled = await Promise.allSettled(all.map((host) => listChats(host)))
  const chats: ChatRow[] = []
  const omitted = new Set<string>()
  settled.forEach((outcome, index) => {
    if (outcome.status === 'fulfilled') {
      chats.push(...outcome.value.chats)
      for (const id of outcome.value.omittedHosts) omitted.add(id)
    } else omitted.add(all[index].id)
  })
  return { chats, omittedHosts: [...omitted] }
}

/** `orca agent read <id> --limit n` (n ≤ 100): the conversation, not a terminal screen. */
export async function readChat(sessionId: string, opts: { host?: Host; limit?: number } = {}): Promise<unknown> {
  const limit = opts.limit === undefined ? undefined : Math.max(1, Math.min(100, Math.floor(opts.limit)))
  return runOrca(['agent', 'read', `--id=${sessionId}`, ...(limit ? [`--limit=${limit}`] : [])], {
    environment: opts.host?.environment,
    timeoutMs: 30_000
  })
}

/** `orca agent send`: a busy chat queues the message behind its turn; now:true steers the running turn. */
export async function sendToChat(sessionId: string, text: string, opts: { host?: Host; now?: boolean } = {}): Promise<{ requestId: string | null }> {
  const result = obj(
    await runOrca(['agent', 'send', `--id=${sessionId}`, `--text=${text}`, ...(opts.now ? ['--now'] : [])], {
      environment: opts.host?.environment,
      timeoutMs: 30_000
    })
  )
  return { requestId: str(obj(result?.receipt)?.requestId) ?? str(result?.requestId) }
}

/** `orca chat rename --session <id> --name <title>` (works with --environment too). */
export async function renameChat(sessionId: string, title: string, opts: { host?: Host } = {}): Promise<void> {
  await runOrca(['chat', 'rename', `--session=${sessionId}`, `--name=${title}`], { environment: opts.host?.environment })
}

/** Jump to the chat in Orca's window: runtime `agentSession.reveal {sessionId}` (local only). */
export async function revealChat(sessionId: string, opts: { host?: Host } = {}): Promise<void> {
  localOnly('revealChat', opts.host)
  const result = obj(await runtimeRpc('agentSession.reveal', { sessionId }))
  if (result?.ok === false) unwrapMutation('agentSession.reveal', result)
}

// --- structured-session mutation envelope (same as Orca's renderer and bot-group stop) -----------

/** Orca's canonical JSON (sorted keys, undefined dropped) used for payload fingerprints. */
export function canonicalJson(value: unknown): string {
  if (typeof value !== 'object' || !value) return JSON.stringify(value ?? null)
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  return `{${Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
    .join(',')}}`
}

export function payloadFingerprint(method: string, sessionId: string, fields: Record<string, unknown>): string {
  return deps.sha256Hex(canonicalJson({ method, sessionId, fields }))
}

async function runtimeFence(sessionId: string): Promise<number | null> {
  try {
    const rows = await query(sessionDb(), "SELECT json_extract(record_json,'$.lease.runtimeFence') AS fence FROM agent_session_records WHERE session_id = ?", [
      sessionId
    ])
    const fence = num(rows[0]?.fence)
    return fence !== null && Number.isInteger(fence) && fence > 0 ? fence : null
  } catch {
    return null
  }
}

async function envelope(fingerprintMethod: string, sessionId: string, fields: Record<string, unknown>) {
  const uuid = deps.randomUUID().replace(/-/g, '').toLowerCase()
  return {
    sessionId,
    clientOperationId: `${String(Math.trunc(deps.now())).padStart(13, '0')}-${uuid}`,
    expectedRuntimeFence: await runtimeFence(sessionId),
    payloadFingerprint: payloadFingerprint(fingerprintMethod, sessionId, fields)
  }
}

/** Stop the chat's running turn: runtime `agentSession.cancel {envelope}` (local only). */
export async function stopChat(sessionId: string, opts: { host?: Host } = {}): Promise<void> {
  localOnly('stopChat', opts.host)
  const fields = {}
  unwrapMutation('agentSession.cancel', await runtimeRpc('agentSession.cancel', { envelope: await envelope('agentSession.cancel', sessionId, fields), ...fields }))
}

/** Close the chat (its tabs close, it stays in Session History): runtime `agentSession.close {sessionId}` (local only). */
export async function archiveChat(sessionId: string, opts: { host?: Host } = {}): Promise<void> {
  localOnly('archiveChat', opts.host)
  unwrapMutation('agentSession.close', await runtimeRpc('agentSession.close', { sessionId }))
}

async function showChat(sessionId: string, host: Host | undefined): Promise<Record<string, unknown>[]> {
  const result = obj(await runOrca(['agent', 'show', `--id=${sessionId}`], { environment: host?.environment }))
  return (Array.isArray(result?.places) ? result.places : []).map(obj).filter((p): p is Record<string, unknown> => p !== null)
}

/**
 * Mark a chat read/unread. This Mac: runtime `agentActivity.setRead {paneKeys, read}` for the chat's
 * panes, plus `agentSession.acknowledgeAttention` when marking read. Paired host: only the documented
 * `orca worktree set --read|--unread` exists, which marks the chat's whole workspace.
 */
export async function setChatRead(sessionId: string, read: boolean, opts: { host?: Host } = {}): Promise<void> {
  const places = await showChat(sessionId, opts.host)
  if (opts.host?.environment) {
    const worktreeId = places.map((p) => str(p.worktreeId)).find(Boolean)
    if (!worktreeId) throw new OrcaCliError('not_open', 'The chat is not open in any workspace on that host.')
    await runOrca(['worktree', 'set', `--worktree=id:${worktreeId}`, read ? '--read' : '--unread'], { environment: opts.host.environment })
    return
  }
  const paneKeys = [...new Set(places.map((p) => str(p.paneKey)).filter((key): key is string => key !== null))]
  if (paneKeys.length === 0) throw new OrcaCliError('not_open', 'The chat has no open pane to mark.')
  await runtimeRpc('agentActivity.setRead', { paneKeys, read })
  if (!read) return
  try {
    const rows = await query(sessionDb(), 'SELECT epoch, last_sequence FROM journal_chat_state WHERE session_id = ?', [sessionId])
    const epoch = str(rows[0]?.epoch)
    const sequence = num(rows[0]?.last_sequence)
    if (epoch && sequence !== null) {
      await runtimeRpc('agentSession.acknowledgeAttention', { sessionId, observedCursor: { epoch, sequence } })
    }
  } catch {
    // best effort: the activity mark above is what the sidebar shows
  }
}

// --- approvals -----------------------------------------------------------------------------------

type RawPrompt = { itemId?: unknown; revision?: unknown; body?: unknown }

async function readCurrentRequests(sessionId: string): Promise<RawPrompt[]> {
  // Protocol (agentSession.currentRequests): ask with any version → {restart, marker.version}; then
  // page the JSON text by cursor with that version until nextCursor is null. A new version restarts.
  let version: string = deps.randomUUID()
  for (let attempt = 0; attempt < 4; attempt++) {
    let text = ''
    let cursor: number | null = 0
    let restarted = false
    for (let page = 0; cursor !== null && page < 200; page++) {
      const res = obj(await runtimeRpc('agentSession.currentRequests', { sessionId, version, cursor }))
      const marker = obj(res?.marker)
      if (res?.restart === true) {
        version = str(marker?.version) ?? deps.randomUUID()
        restarted = true
        break
      }
      text += typeof res?.json === 'string' ? res.json : ''
      cursor = num(res?.nextCursor)
    }
    if (restarted) continue
    const items = parseJson(text || '[]')
    return Array.isArray(items) ? (items as RawPrompt[]) : []
  }
  throw new OrcaCliError('changed', 'Pending requests kept changing while being read; try again.')
}

function toApproval(raw: RawPrompt): PendingApproval | null {
  const body = obj(raw.body)
  const requestId = str(raw.itemId)
  const revision = num(raw.revision)
  if (!body || body.kind !== 'approval' || !requestId || revision === null) return null
  if (obj(body.resolution)?.state !== 'pending') return null
  const displayName = str(body.displayName)
  const actions = (Array.isArray(body.options) ? body.options : [])
    .map(obj)
    .filter((o): o is Record<string, unknown> => o !== null && typeof o.id === 'string')
    .map((o) => ({ id: o.id as string, label: str(o.label) ?? (o.id as string), ...(str(o.intent) ? { kind: o.intent as string } : {}) }))
  const detail = str(body.detail)
  const toolName = str(body.toolName)
  const reason = str(body.decisionReason)
  return {
    requestId,
    title: displayName ? `Allow ${displayName}?` : str(body.title) ?? 'Approval',
    ...(detail ? { detail } : {}),
    actions,
    revision,
    ...(toolName ? { toolName } : {}),
    ...(reason ? { reason } : {}),
    ...(body.personOnly === true ? { personOnly: true } : {})
  }
}

/** Open permission requests of a chat on this Mac: runtime `agentSession.currentRequests` (read-only). */
export async function pendingApprovals(sessionId: string, opts: { host?: Host } = {}): Promise<PendingApproval[]> {
  localOnly('pendingApprovals', opts.host)
  return (await readCurrentRequests(sessionId)).map(toApproval).filter((a): a is PendingApproval => a !== null)
}

const INTENT_ALIASES: Record<string, string> = { allow: 'allow_once', approve: 'allow_once', deny: 'reject_once', reject: 'reject_once' }

function pickOption(approval: PendingApproval, response: unknown): ApprovalAction | null {
  const r = obj(response)
  const wanted = typeof response === 'string' ? response : str(r?.optionId) ?? str(r?.actionId) ?? str(r?.intent) ?? str(r?.decision) ?? str(r?.kind)
  if (!wanted) return null
  const byId = approval.actions.find((a) => a.id === wanted)
  if (byId) return byId
  const intent = INTENT_ALIASES[wanted] ?? wanted
  const byIntent = approval.actions.filter((a) => a.kind === intent)
  return byIntent.length === 1 ? byIntent[0] : null
}

/**
 * Answer a permission request on this Mac: runtime `agentSession.respondToApproval
 * {envelope, itemId, expectedRevision, optionId}`. `response` is an action id, an intent
 * ('allow' | 'deny' | 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always'), or
 * {optionId} / {decision}. The request is re-read first so the revision is current.
 */
export async function respondToApproval(sessionId: string, requestId: string, response: unknown, opts: { host?: Host } = {}): Promise<void> {
  localOnly('respondToApproval', opts.host)
  const approval = (await pendingApprovals(sessionId)).find((a) => a.requestId === requestId)
  if (!approval) throw new OrcaCliError('approval_not_open', `Approval ${requestId} is no longer open; nothing was answered.`)
  const option = pickOption(approval, response)
  if (!option) throw new OrcaCliError('approval_option_missing', `Approval ${requestId} has no option matching that answer.`)
  const fields = { itemId: approval.requestId, expectedRevision: approval.revision, optionId: option.id }
  const env = await envelope('agentSession.respondTo:approval', sessionId, fields)
  unwrapMutation('agentSession.respondToApproval', await runtimeRpc('agentSession.respondToApproval', { envelope: env, ...fields }))
}

// ---------------------------------------------------------------------------------------------
// Focused chat (profile-state.db, read-only, undocumented)
// ---------------------------------------------------------------------------------------------

const NO_FOCUS: FocusedChat = { sessionId: null, workspaceId: null, tabId: null, remote: false }

/** A tab one Orca window shows in a workspace: its id and, for a chat tab, the chat's session id. */
export type WindowTab = { tabId: string; sessionId: string | null }

/** Pure: the active tab of `worktreeId` in a workspaceSession-shaped document (the tabs of one window). */
function activeTabIn(session: Record<string, unknown>, worktreeId: string): WindowTab | null {
  const groupId = str(obj(session.activeGroupIdByWorktree)?.[worktreeId])
  const groups = obj(session.tabGroups)?.[worktreeId]
  const group = Array.isArray(groups) ? groups.map(obj).find((g) => g && (groupId ? g.id === groupId : true)) : null
  const tabId = str(group?.activeTabId) ?? str(obj(session.activeTabIdByWorktree)?.[worktreeId])
  if (!tabId) return null
  const tabs = obj(session.unifiedTabs)?.[worktreeId]
  const tab = Array.isArray(tabs) ? tabs.map(obj).find((t) => t?.id === tabId) : null
  let sessionId: string | null = null
  if (tab?.contentType === 'agent-session') sessionId = str(tab.entityId)
  if (!sessionId && tabId.startsWith(CHAT_TAB_PREFIX)) sessionId = tabId.slice(CHAT_TAB_PREFIX.length)
  return { tabId, sessionId }
}

/** Pure: workspaceSession document → focused chat. Exported for tests. */
export function focusFromWorkspaceSession(doc: unknown): FocusedChat {
  const session = obj(doc)
  const worktreeId = str(session?.activeWorktreeId)
  if (!session || !worktreeId) return NO_FOCUS
  const tab = activeTabIn(session, worktreeId)
  if (!tab) return { ...NO_FOCUS, workspaceId: worktreeId }
  const remoteId = str(obj(session.remoteSessionIdsByTabId)?.[tab.tabId])
  return { sessionId: remoteId ?? tab.sessionId, workspaceId: worktreeId, tabId: tab.tabId, remote: Boolean(remoteId) }
}

/**
 * Pure: documents from profile-state.db parts. Orca keeps each domain in parts (table profile_state_document_parts:
 * `part_key` is the JSON path inside the document, `payload` the JSON value there) and writes them within a second of
 * a change; the whole-document row in profile_state_documents stays behind. Shorter paths first, so
 * a part for one key lands inside the part of its parent.
 */
export function documentsFromParts(rows: SqlRow[]): Record<string, Record<string, unknown>> {
  const parts: { domain: string; path: string[]; value: unknown; ordinal: number }[] = []
  for (const row of rows) {
    const domain = str(row.domain)
    const path = parseJson(row.part_key)
    if (!domain || !Array.isArray(path) || path.length === 0) continue
    if (!path.every((key) => typeof key === 'string' && key !== '__proto__')) continue
    parts.push({ domain, path: path as string[], value: parseJson(row.payload), ordinal: num(row.ordinal) ?? 0 })
  }
  parts.sort((a, b) => a.path.length - b.path.length || a.ordinal - b.ordinal)
  const docs: Record<string, Record<string, unknown>> = {}
  for (const part of parts) {
    let node = (docs[part.domain] ??= {})
    for (const key of part.path.slice(0, -1)) {
      let next = obj(node[key])
      if (!next) {
        next = {}
        node[key] = next
      }
      node = next
    }
    node[part.path[part.path.length - 1]] = part.value
  }
  return docs
}

/** The domains that hold this window's tabs on paired hosts (see windowTabOnHost). */
const HOST_TAB_DOMAINS = ['workspaceSessionsByHostId', 'remoteLayoutSnapshots']
const LIVE_CHAT_TAB_PREFIX = 'agent-session:'
/** How long a live tab move on a paired host stands without the saved copy following (Orca saves within 5 s). */
const LIVE_HINT_MS = 6000
/**
 * How old this window's saved workspaceSession may get before it is read again even though no file notification came.
 * Notifications are only a shortcut: Node's fs.watch handles stop delivering after fseventsd is restarted. One read is under a few milliseconds.
 */
const PERSISTED_MAX_AGE_MS = 1000

/** The same tab in the live and the saved copy: their ids differ (`agent-session:<id>`, `structured-agent-session-<id>`). */
function sameTab(a: WindowTab | null, b: WindowTab | null): boolean {
  if (!a || !b) return a === b
  return a.sessionId || b.sessionId ? a.sessionId === b.sessionId : a.tabId === b.tabId
}

/**
 * Pure: the tab this Mac's Orca window shows in a paired host's workspace. The window keeps its own tabs for each
 * paired host in profile-state.db: `workspaceSessionsByHostId` → `runtime:<environment id>` (shaped like
 * workspaceSession), and the layout it navigates there, `remoteLayoutSnapshots` → <environment id> → workspaces →
 * <worktree>. Orca saves both within a second of a tab switch. The host itself can't tell: its own active tab
 * and the one it keeps for this Mac also follow the phone and the host. Null: nothing saved for that workspace.
 */
export function windowTabOnHost(docs: Record<string, Record<string, unknown>>, environment: string, worktreeId: string): WindowTab | null {
  const session = obj(docs.workspaceSessionsByHostId?.[`runtime:${environment}`])
  const saved = session ? activeTabIn(session, worktreeId) : null
  if (saved) return saved
  const layout = obj(obj(obj(docs.remoteLayoutSnapshots?.[environment])?.workspaces)?.[worktreeId])
  if (!layout) return null
  const tabs = (Array.isArray(layout.tabs) ? layout.tabs : []).map(obj)
  const tabId = str(layout.activeTabId) ?? str(tabs.find((tab) => tab?.isActive === true)?.id)
  if (!tabId) return null
  const tab = tabs.find((entry) => entry?.id === tabId)
  if (tab) return { tabId, sessionId: tab.type === 'agent-session' ? str(tab.sessionId) : null }
  return { tabId, sessionId: tabId.startsWith(LIVE_CHAT_TAB_PREFIX) ? tabId.slice(LIVE_CHAT_TAB_PREFIX.length) : null }
}

/**
 * Pure: the tab in a paired host's workspace from this Mac's live copy of that host's layout, the runtime RPC
 * `layout.getRemoteSnapshots` ({snapshots: {<environment>: {workspaces: {<worktree>: {activeTabId, tabs,
 * publicationEpoch}}}}}; in memory, under a millisecond; profile-state.db gets it up to 10 s later). The host sends
 * each client its own selection once that client has picked a tab there (epoch ending in `:client-navigation`); any
 * other epoch is the host's own layout: null. Null too when the workspace isn't there.
 */
export function liveTabOnHost(result: unknown, environment: string, worktreeId: string): WindowTab | null {
  const snapshots = obj(obj(result)?.snapshots)
  const layout = obj(obj(obj(snapshots?.[environment])?.workspaces)?.[worktreeId])
  if (!snapshots || !layout || !str(layout.publicationEpoch)?.endsWith(':client-navigation')) return null
  return windowTabOnHost({ remoteLayoutSnapshots: snapshots }, environment, worktreeId)
}

/** profile-state.db documents of `domains`, from their parts (read-only). Throws when the database can't be read. */
async function profileDocuments(domains: string[]): Promise<Record<string, Record<string, unknown>>> {
  const db = profileStateDb()
  if (!db) return {}
  const marks = domains.map(() => '?').join(', ')
  return documentsFromParts(await query(db, `SELECT domain, part_key, ordinal, payload FROM profile_state_document_parts WHERE domain IN (${marks})`, domains))
}

/** Live tabs of one workspace, from the runtime RPC `session.tabs.listAll`. */
export type LiveWorkspaceTabs = {
  workspaceId: string
  activeTabId: string | null
  tabs: { id: string; type: string | null; sessionId: string | null; hostId: string | null }[]
}

/** Parses `session.tabs.listAll` ({snapshots:[{worktree, activeTabId, tabs:[{id,type,sessionId}]}]}); null when unusable. */
export function parseLiveTabs(result: unknown): LiveWorkspaceTabs[] | null {
  const snapshots = obj(result)?.snapshots
  if (!Array.isArray(snapshots)) return null
  const out: LiveWorkspaceTabs[] = []
  for (const raw of snapshots) {
    const snapshot = obj(raw)
    const workspaceId = str(snapshot?.worktree)
    if (!snapshot || !workspaceId) continue
    const tabs = (Array.isArray(snapshot.tabs) ? snapshot.tabs : [])
      .map(obj)
      .filter((tab): tab is Record<string, unknown> => tab !== null && str(tab.id) !== null)
      .map((tab) => ({ id: str(tab.id) as string, type: str(tab.type), sessionId: str(tab.sessionId), hostId: str(tab.hostId) ?? str(tab.environmentId) }))
    out.push({ workspaceId, activeTabId: str(snapshot.activeTabId), tabs })
  }
  return out
}

/**
 * The focused chat from live tabs: the active tab of `workspaceId` (or of the only workspace that has an active tab).
 * `persisted` (profile-state workspaceSession) maps a paired host's chat to its remote session id. Null when the
 * workspace can't be told.
 */
export function focusFromLiveTabs(live: LiveWorkspaceTabs[], workspaceId: string | null, persisted: unknown = null): FocusedChat | null {
  const withActive = live.filter((workspace) => workspace.activeTabId)
  const pick = (workspaceId ? live.find((workspace) => workspace.workspaceId === workspaceId) : undefined) ?? (withActive.length === 1 ? withActive[0] : undefined)
  if (!pick) return null
  const tabId = pick.activeTabId
  if (!tabId) return { ...NO_FOCUS, workspaceId: pick.workspaceId }
  const tab = pick.tabs.find((entry) => entry.id === tabId)
  let sessionId = tab?.type === 'agent-session' ? tab.sessionId : null
  const remoteId = sessionId ? str(obj(obj(persisted)?.remoteSessionIdsByTabId)?.[`${CHAT_TAB_PREFIX}${sessionId}`]) : null
  if (remoteId) sessionId = remoteId
  return { sessionId, workspaceId: pick.workspaceId, tabId, remote: Boolean(remoteId || tab?.hostId) }
}

/**
 * Pure: does `named` — the workspaceId Orca gives plugins in `workspace.changed` — name this workspace? Orca sends
 * `identity:wt2:<host>:<instanceId>` for a worktree (the host part as the sender sees it, URI-encoded), `folder:<id>`
 * for a folder workspace; the worktree id or its path also match.
 */
export function namesWorkspace(named: string, workspace: { id: string; instanceId?: string | null }): boolean {
  if (named === workspace.id || workspace.id.endsWith(`::${named}`)) return true
  const identity = /^identity:wt2:[^:]*:(.+)$/.exec(named)
  if (!identity || !workspace.instanceId) return false
  try {
    return decodeURIComponent(identity[1]) === workspace.instanceId
  } catch {
    return false
  }
}

export type WorkspacePlace = { host: Host; workspaceId: string }
type WorktreeRow = { id: string; instanceId: string | null }

// A paired host that doesn't answer must not hold up finding a workspace on the others.
const WORKTREE_LIST_TIMEOUT_MS = 8000

async function listWorktrees(host: Host): Promise<WorktreeRow[]> {
  const rows = obj(await runOrca(['worktree', 'list'], { environment: host.environment, timeoutMs: WORKTREE_LIST_TIMEOUT_MS }))?.worktrees
  return (Array.isArray(rows) ? rows : []).map(obj).flatMap((row) => {
    const id = str(row?.id)
    return id ? [{ id, instanceId: str(row?.instanceId) }] : []
  })
}

/** A workspace with tabs in this Mac's live tabs is this Mac's (a paired host's workspace is listed there without tabs). */
function placeFromLive(named: string, live: LiveWorkspaceTabs[] | null): WorkspacePlace | null {
  const here = live?.find((workspace) => workspace.tabs.length > 0 && namesWorkspace(named, { id: workspace.workspaceId }))
  return here ? { host: LOCAL_HOST, workspaceId: here.workspaceId } : null
}

/** Pure: the place of `named` among known worktrees of hosts (this Mac first). */
function placeAmong(named: string, known: Iterable<{ host: Host; worktrees: WorktreeRow[] }>): WorkspacePlace | null {
  const list = [...known]
  for (const { host, worktrees } of [...list.filter((entry) => !entry.host.environment), ...list.filter((entry) => entry.host.environment)]) {
    const row = worktrees.find((entry) => namesWorkspace(named, entry))
    if (row) return { host, workspaceId: row.id }
  }
  return null
}

/**
 * Which Mac holds the workspace Orca reports as focused (`workspace.changed`). A paired host's workspace is listed in
 * this Mac's live tabs too, but without its tabs: those live on that host. So a workspace with tabs here is this Mac's;
 * otherwise `orca worktree list` of every host at once, the answer taken in host order (this Mac first) as soon as the
 * hosts before it have answered. Null: not found.
 */
export async function locateWorkspace(named: string, live: LiveWorkspaceTabs[] | null = null): Promise<WorkspacePlace | null> {
  const here = placeFromLive(named, live)
  if (here) return here
  const hosts = await listHosts().catch(() => [LOCAL_HOST])
  const ordered = [...hosts.filter((entry) => !entry.environment), ...hosts.filter((entry) => entry.environment)]
  const lookups = ordered.map((host) =>
    listWorktrees(host).then(
      (worktrees) => placeAmong(named, [{ host, worktrees }]),
      () => null
    )
  )
  for (const lookup of lookups) {
    const place = await lookup
    if (place) return place
  }
  return null
}

/**
 * Pure: the focused chat in a paired host's workspace. This Mac's live tabs list that workspace without its tabs, so
 * `open` is the tab this window shows there (windowTabOnHost): its chat, or no chat for a tab of another kind. Not
 * saved: the workspace's only chat; several (or `chats` null: the host didn't answer) → no chat, `ambiguous`; none →
 * no chat, like a non-chat tab here.
 */
export function focusOnHost(place: WorkspacePlace, chats: ChatRow[] | null, open: WindowTab | null = null): FocusedChat {
  const base = { workspaceId: place.workspaceId, tabId: open?.tabId ?? null, remote: true, hostId: place.host.id }
  if (open) return { sessionId: open.sessionId, ...base, ambiguous: false }
  const inWorkspace = chats?.filter((chat) => chat.worktreeId === place.workspaceId) ?? null
  return { sessionId: inWorkspace?.length === 1 ? inWorkspace[0].sessionId : null, ...base, ambiguous: inWorkspace === null || inWorkspace.length > 1 }
}

/** This window's saved workspaceSession: from its parts, else the whole-document row (Orca before parts). */
async function persistedWorkspaceSession(): Promise<unknown> {
  const db = profileStateDb()
  if (!db) return null
  const fromParts = (await profileDocuments(['workspaceSession']).catch(() => null))?.workspaceSession
  if (fromParts) return fromParts
  const rows = await query(db, "SELECT payload FROM profile_state_documents WHERE domain = 'workspaceSession'")
  return parseJson(rows[0]?.payload)
}

async function liveTabs(): Promise<LiveWorkspaceTabs[] | null> {
  try {
    return parseLiveTabs(await runtimeRpc('session.tabs.listAll', {}, 3000))
  } catch {
    return null
  }
}

/**
 * The chat open in Orca's active tab on this Mac. Tabs come live from the renderer (`session.tabs.listAll`); the saved
 * workspaceSession (profile-state.db) names the focused workspace when the caller doesn't, and is the fallback when
 * the runtime doesn't answer. A workspace on a paired host: the tab this window shows there (windowTabOnHost).
 */
export async function focusedChat(workspaceId: string | null = null): Promise<FocusedChat> {
  const persisted = await persistedWorkspaceSession()
  const live = await liveTabs()
  const place = workspaceId ? await locateWorkspace(workspaceId, live).catch(() => null) : null
  if (place?.host.environment) {
    const docs = await profileDocuments(HOST_TAB_DOMAINS).catch(() => ({}))
    const open = windowTabOnHost(docs, place.host.environment, place.workspaceId)
    return focusOnHost(place, open ? null : await listChats(place.host).then((list) => list.chats).catch(() => null), open)
  }
  const focus = live ? focusFromLiveTabs(live, place?.workspaceId ?? workspaceId ?? str(obj(persisted)?.activeWorktreeId), persisted) : null
  return focus ?? focusFromWorkspaceSession(persisted)
}

export type FocusWatch = (() => void) & {
  /** The focused workspace, from Orca's `workspace.changed` event (null: unknown). */
  prefer(workspaceId: string | null): void
}

/**
 * Calls cb with the focused chat now and on every change; the returned function stops it. Polls the live tabs every
 * `pollMs` (150 ms: the call costs under a millisecond) and re-checks at once on prefer() and `debounceMs` (40 ms) after
 * profile-state saves. Which workspace is focused: the newer of the last prefer() (pass Orca's `workspace.changed`) and
 * the window's saved active workspace (workspaceSession.activeWorktreeId); with neither, the workspace whose active tab
 * changed last. Where that workspace lives: this Mac's live tabs, then every host's worktrees, read once in the
 * background at start (and again when a name is missing), so switching workspaces needs no CLI. The window's saved workspace is read again after each
 * profile-state save and at the latest after 1 s (a lost file notification must not freeze it). On a paired host: the chat in the tab this window shows there (windowTabOnHost,
 * read again after each profile-state save or 1 s; a switch shows first from the live copy of the host's layout,
 * liveTabOnHost), else that host's only chat (focusOnHost).
 */
export function watchFocusedChat(cb: (focus: FocusedChat) => void, opts: { debounceMs?: number; pollMs?: number } = {}): FocusWatch {
  const debounceMs = opts.debounceMs ?? 40
  const pollMs = opts.pollMs ?? 150
  let stopped = false
  let last: string | null = null
  let running = false
  let again = false
  let debounce: unknown
  let explicit: string | null = null // the focused workspace from prefer()
  // Which says the focused workspace last: prefer() or the window's saved active workspace (see check()).
  let order = 0
  let explicitOrder = 0
  let savedActive: string | null | undefined
  let savedActiveOrder = 0
  let lastChanged: string | null = null
  const activeByWorkspace = new Map<string, string | null>()
  let persisted: unknown = null
  let persistedStale = true
  let persistedAt = 0
  // Where prefer()ed workspaces live: a found place for good (a worktree doesn't change hosts), a miss again after 10 s.
  // `known`: every host's worktrees, read in the background at start and again for a name not among them (at most every
  // 3 s). A lookup waiting on a read is answered by the first host that has the name, not after the slowest host.
  const places = new Map<string, { value: WorkspacePlace | null; at: number }>()
  const known = new Map<string, { host: Host; worktrees: WorktreeRow[] }>()
  const waiting = new Set<{ named: string; resolve: (place: WorkspacePlace | null) => void }>()
  let learning: Promise<void> | null = null
  let learnedAt: number | null = null
  const learn = (): Promise<void> =>
    (learning ??= (async () => {
      const hosts = await listHosts().catch(() => [LOCAL_HOST])
      await Promise.all(
        hosts.map((host) =>
          listWorktrees(host).then(
            (worktrees) => {
              known.set(host.id, { host, worktrees })
              for (const waiter of waiting) {
                const place = placeAmong(waiter.named, [{ host, worktrees }])
                if (!place) continue
                waiting.delete(waiter)
                waiter.resolve(place)
              }
            },
            () => {}
          )
        )
      )
    })()
      .catch(() => {})
      .finally(() => {
        learning = null
        learnedAt = deps.now()
        for (const waiter of waiting) waiter.resolve(placeAmong(waiter.named, known.values()))
        waiting.clear()
      }))
  // undefined: being looked up. The check that asked emits nothing (the panel keeps the last chat a moment longer rather
  // than show a wrong one) and isn't held up: the answer checks again, a newer prefer() is checked at once.
  const lookingUp = new Set<string>()
  const placeOf = (named: string, live: LiveWorkspaceTabs[] | null): WorkspacePlace | null | undefined => {
    const cached = places.get(named)
    if (cached && (cached.value || deps.now() - cached.at <= 10_000)) return cached.value
    const value = placeFromLive(named, live) ?? placeAmong(named, known.values())
    // Not among the known worktrees (a new one, or the warm-up is still reading): read every host again. Folder
    // workspaces are in no worktree list, so reading again can't find one.
    const reread = !value && !named.startsWith('folder:') && (learning !== null || learnedAt === null || deps.now() - learnedAt > 3000)
    if (!reread) {
      places.set(named, { value, at: deps.now() })
      return value
    }
    if (!lookingUp.has(named)) {
      lookingUp.add(named)
      void new Promise<WorkspacePlace | null>((resolve) => {
        waiting.add({ named, resolve })
        void learn()
      }).then((place) => {
        lookingUp.delete(named)
        places.set(named, { value: place, at: deps.now() })
        if (!stopped) void check()
      })
    }
    return undefined
  }
  // The chats of a paired host while one of its workspaces is focused: fresh for 4 s; older ones answer at once while a
  // background read refreshes them, so a slow host never holds up following tabs here. Only the first read waits.
  const hostChats = new Map<string, { at: number; chats: ChatRow[] | null }>()
  const readingChats = new Map<string, Promise<ChatRow[] | null>>()
  const readChats = (host: Host): Promise<ChatRow[] | null> => {
    let pending = readingChats.get(host.id)
    if (!pending) {
      pending = listChats(host)
        .then((list) => list.chats, () => null)
        .then((chats) => {
          hostChats.set(host.id, { at: deps.now(), chats })
          readingChats.delete(host.id)
          return chats
        })
      readingChats.set(host.id, pending)
    }
    return pending
  }
  const chatsOf = async (host: Host): Promise<ChatRow[] | null> => {
    const cached = hostChats.get(host.id)
    if (cached && deps.now() - cached.at < 4000) return cached.chats
    if (!cached) return readChats(host)
    void readChats(host)
    return cached.chats
  }
  // This window's tabs on paired hosts (profile-state.db parts, well under a millisecond to read): read again after a
  // save, at the latest after 1 s. Orca saves a tab switch there about a second later (up to 5 s while it keeps
  // saving), so the switch itself comes from the live copy of the host's layout (liveTabOnHost), which the host updates
  // within a round trip: a move of its tab between two polls is shown at once. The saved copy keeps the last word: when
  // it moves it wins, and when it hasn't followed in LIVE_HINT_MS the move wasn't this window's (the host or a phone,
  // before this window picked a tab there) and the saved tab shows again.
  let hostTabs: { at: number; docs: Record<string, Record<string, unknown>> } | null = null
  let hostTabsStale = true
  const liveSeen = new Map<string, { tabId: string | null; at: number }>()
  const hints = new Map<string, { tab: WindowTab; savedTabId: string | null; at: number }>()
  const windowTabOn = async (where: WorkspacePlace): Promise<WindowTab | null> => {
    const environment = where.host.environment
    if (!environment) return null
    if (hostTabsStale || !hostTabs || deps.now() - hostTabs.at >= 1000) {
      hostTabsStale = false
      const docs = await profileDocuments(HOST_TAB_DOMAINS).catch(() => hostTabs?.docs ?? {})
      hostTabs = { at: deps.now(), docs }
    }
    const saved = windowTabOnHost(hostTabs.docs, environment, where.workspaceId)
    const live = await runtimeRpc('layout.getRemoteSnapshots', null, 1000).then(
      (result) => liveTabOnHost(result, environment, where.workspaceId),
      () => undefined
    )
    const key = `${environment}|${where.workspaceId}`
    const now = deps.now()
    const savedId = saved?.tabId ?? null
    if (live !== undefined) {
      const before = liveSeen.get(key)
      liveSeen.set(key, { tabId: live?.tabId ?? null, at: now })
      // A move between two polls; after a while elsewhere the first reading only sets the baseline.
      if (before && now - before.at <= 1000 && before.tabId !== (live?.tabId ?? null)) {
        if (live && !sameTab(live, saved)) hints.set(key, { tab: live, savedTabId: savedId, at: now })
        else hints.delete(key)
      }
    }
    const hint = hints.get(key)
    if (hint && savedId === hint.savedTabId && now - hint.at < LIVE_HINT_MS) return hint.tab
    hints.delete(key)
    return saved
  }

  const check = async () => {
    if (stopped) return
    if (running) {
      again = true
      return
    }
    running = true
    try {
      const live = await liveTabs()
      // Without the runtime the saved copy is all there is: read it on every check. With it, after a save (the file
      // notification) and at the latest PERSISTED_MAX_AGE_MS after the last read: a notification can be lost.
      if (persistedStale || !live || deps.now() - persistedAt >= PERSISTED_MAX_AGE_MS) {
        persistedStale = false
        persistedAt = deps.now()
        persisted = await persistedWorkspaceSession().catch(() => persisted)
      }
      let focus: FocusedChat | null = null
      if (live) {
        for (const workspace of live) {
          const seen = activeByWorkspace.has(workspace.workspaceId)
          if (seen && activeByWorkspace.get(workspace.workspaceId) !== workspace.activeTabId && workspace.activeTabId) lastChanged = workspace.workspaceId
          activeByWorkspace.set(workspace.workspaceId, workspace.activeTabId)
        }
      }
      // The workspace Orca reports as focused wins. On a paired host: that host's chat in it, never a chat of this Mac.
      // The focused workspace: the newer of Orca's `workspace.changed` (prefer()) and the window's saved active workspace
      // (workspaceSession.activeWorktreeId, saved about a second after a switch). The event comes first. The saved copy
      // covers what the event doesn't: Orca sends it only when the focused workspace changes, so a worker started while
      // one was already open never gets it, and an event can come without the workspace.
      const active = str(obj(persisted)?.activeWorktreeId)
      if (active !== savedActive) {
        // The first read is where the window was before: any prefer() is newer.
        savedActiveOrder = savedActive === undefined ? 0 : ++order
        savedActive = active
      }
      const named = explicit !== null && explicitOrder > savedActiveOrder ? explicit : (active ?? explicit)
      const located = named ? placeOf(named, live) : null
      if (located === undefined) return // being looked up: its answer checks again
      if (located?.host.environment) {
        // The tab this window shows there; only when nothing is saved for it, that host's chats (an offline host is slow).
        const open = await windowTabOn(located)
        focus = focusOnHost(located, open ? null : await chatsOf(located.host), open)
      } else if (live) {
        // Not reported, or not found: the workspace whose active tab changed last, then the saved copy's.
        const here = located?.workspaceId ?? (named ? (live.find((workspace) => namesWorkspace(named, { id: workspace.workspaceId }))?.workspaceId ?? null) : null)
        focus = focusFromLiveTabs(live, here ?? lastChanged ?? str(obj(persisted)?.activeWorktreeId), persisted)
      }
      focus ??= focusFromWorkspaceSession(persisted)
      // A chat is the same focus whichever copy named its tab (live and saved tab ids differ on a paired host).
      const key = JSON.stringify([focus.sessionId, focus.workspaceId, focus.sessionId ? null : focus.tabId, focus.remote, focus.hostId, focus.ambiguous])
      if (!stopped && key !== last) {
        last = key
        try {
          cb(focus)
        } catch {}
      }
    } catch {
      // unreadable for a moment (checkpoint in progress): the next event or poll retries
    } finally {
      running = false
      if (again && !stopped) {
        again = false
        void check()
      }
    }
  }

  const schedule = () => {
    if (stopped) return
    timers.clearTimeout(debounce)
    debounce = timers.setTimeout(() => void check(), debounceMs)
  }

  const db = profileStateDb()
  const dir = db ? db.slice(0, db.lastIndexOf('/')) : null
  const unwatch = dir
    ? deps.watch(dir, (filename) => {
        if (!filename || filename.startsWith('profile-state.db')) {
          persistedStale = true
          hostTabsStale = true
          schedule()
        }
      })
    : () => {}
  const poll = timers.setInterval(() => void check(), pollMs)
  void check()
  void learn() // warm-up: where every workspace lives, before the first switch needs it

  const stop = () => {
    stopped = true
    timers.clearTimeout(debounce)
    timers.clearInterval(poll)
    unwatch()
  }
  return Object.assign(stop, {
    prefer(workspaceId: string | null) {
      explicit = workspaceId
      explicitOrder = ++order
      if (stopped) return
      void check()
    }
  })
}

// ---------------------------------------------------------------------------------------------
// Plugin data on another Mac
// ---------------------------------------------------------------------------------------------

/** Call a worker handler of a DEV-loaded plugin on a host: `orca plugin dev request … --environment`. */
export async function pluginRequest(environment: string, pluginKey: string, name: string, data?: unknown, timeoutMs = 30_000): Promise<unknown> {
  const handlerTimeout = Math.max(1000, Math.min(120_000, Math.floor(timeoutMs)))
  const result = obj(
    await runOrca(
      [
        'plugin',
        'dev',
        'request',
        `--target=${pluginKey}`,
        `--name=${name}`,
        ...(data === undefined ? [] : [`--data=${JSON.stringify(data)}`]),
        `--timeout-ms=${handlerTimeout}`
      ],
      { environment, timeoutMs: handlerTimeout + 15_000 }
    )
  )
  return result && 'result' in result ? result.result : result
}

// ---------------------------------------------------------------------------------------------
// Local read-only helpers (Orca's own databases on THIS Mac; undocumented formats)
// ---------------------------------------------------------------------------------------------

/** Title, agent, place, times, last turn and first prompt of a chat, from agent-session-domain.db. */
export async function chatDetails(sessionId: string): Promise<ChatDetails | null> {
  const db = sessionDb()
  const rows = await query(db, 'SELECT record_json FROM agent_session_records WHERE session_id = ?', [sessionId])
  const record = obj(parseJson(rows[0]?.record_json))
  if (!record) return null
  const location = obj(record.location)
  const options = obj(record.options)
  const turn = obj(record.lastTurn)
  const chain = Array.isArray(record.providerHandleChain) ? record.providerHandleChain : []
  const handle = obj(obj(chain[chain.length - 1])?.handle)

  let lastActivityAt: number | null = null
  let firstPrompt: string | null = null
  try {
    const state = await query(db, 'SELECT epoch, last_activity_at FROM journal_chat_state WHERE session_id = ?', [sessionId])
    lastActivityAt = num(state[0]?.last_activity_at) || null
    const epoch = str(state[0]?.epoch)
    if (epoch) {
      const first = await query(
        db,
        "SELECT payload_json FROM journal_items WHERE session_id = ? AND epoch = ? AND kind = 'message' AND message_role = 'user' AND hidden = 0 ORDER BY sequence, sequence_index, ordinal LIMIT 1",
        [sessionId, epoch]
      )
      firstPrompt = messageText(obj(parseJson(first[0]?.payload_json))?.body)
    }
  } catch {}

  return {
    sessionId,
    title: str(record.conversationName),
    titleSource: str(record.conversationNameSource),
    provider: str(record.provider),
    agent: str(record.provider),
    model: str(options?.model),
    effort: str(options?.effort),
    permissionMode: str(record.permissionMode),
    location: {
      executionHostId: str(location?.executionHostId),
      workspaceId: str(location?.workspaceId),
      workspaceKind: str(location?.workspaceKind)
    },
    workspaceId: str(location?.workspaceId),
    createdAt: num(record.createdAt),
    updatedAt: num(record.updatedAt),
    lastActivityAt,
    lastTurn: turn
      ? { at: num(turn.at), state: str(turn.state), prompt: str(turn.prompt), reply: str(turn.reply), outcome: str(turn.outcome) }
      : null,
    firstPrompt,
    providerSessionId: str(handle?.sessionId) ?? str(handle?.nativeId) ?? str(handle?.threadId)
  }
}

/** Sub-agents inside a chat (Claude Task tool etc.), from journal_item_subagent_names + their items. */
export async function chatSubagents(sessionId: string): Promise<ChatSubagent[]> {
  const rows = await query(
    sessionDb(),
    `SELECT n.subagent_id AS subagent_id, n.item_id AS item_id, i.payload_json AS payload_json
       FROM journal_item_subagent_names n
       JOIN journal_chat_state s ON s.session_id = n.session_id AND s.epoch = n.epoch
       LEFT JOIN journal_items i ON i.session_id = n.session_id AND i.epoch = n.epoch AND i.item_id = n.item_id
      WHERE n.session_id = ? AND n.hidden = 0
      ORDER BY n.sequence, n.sequence_index, n.ordinal`,
    [sessionId]
  )
  const out: ChatSubagent[] = []
  for (const row of rows) {
    const id = str(row.subagent_id)
    if (!id) continue
    const blocks = obj(obj(parseJson(row.payload_json))?.body)?.blocks
    const block = (Array.isArray(blocks) ? blocks.map(obj) : []).find((b) => b?.type === 'subagent' && b.id === id) ?? null
    out.push({
      id,
      itemId: str(row.item_id) ?? '',
      label: str(block?.label) ?? id,
      state: str(block?.state),
      agentType: str(block?.agentType),
      model: str(block?.model),
      tokens: num(block?.tokens),
      startedAt: num(block?.startedAt),
      settledAt: num(block?.settledAt),
      lastMessage: str(block?.lastMessage),
      background: block?.background === true
    })
  }
  return out
}

/** Worker chats/terminals a chat dispatched (orchestration.db dispatch_contexts, parent → children). */
export async function workerChats(sessionId: string): Promise<WorkerChat[]> {
  const rows = await query(
    orchestrationDb(),
    `SELECT d.id AS id, d.task_id AS task_id, d.assignee_orca_session_id AS assignee, d.assignee_handle AS handle,
            d.status AS status, d.depth AS depth, d.progress_note AS progress_note, d.progress_updated_at AS progress_updated_at,
            d.created_at AS created_at, d.dispatched_at AS dispatched_at, d.completed_at AS completed_at,
            d.last_heartbeat_at AS last_heartbeat_at, d.last_failure AS last_failure,
            t.task_title AS task_title, t.display_name AS display_name, t.status AS task_status
       FROM dispatch_contexts d LEFT JOIN tasks t ON t.id = d.task_id
      WHERE d.creator_orca_session_id = ?
        AND (d.assignee_orca_session_id IS NULL OR d.assignee_orca_session_id <> d.creator_orca_session_id)
      ORDER BY d.created_at, d.id`,
    [sessionId]
  )
  return rows.map((row) => ({
    dispatchId: String(row.id),
    taskId: String(row.task_id ?? ''),
    title: str(row.display_name) ?? str(row.task_title),
    sessionId: str(row.assignee),
    handle: str(row.handle),
    status: str(row.status) ?? 'pending',
    taskStatus: str(row.task_status),
    depth: num(row.depth) ?? 1,
    progressNote: str(row.progress_note),
    progressUpdatedAt: sqlTime(row.progress_updated_at),
    createdAt: sqlTime(row.created_at),
    dispatchedAt: sqlTime(row.dispatched_at),
    completedAt: sqlTime(row.completed_at),
    lastHeartbeatAt: sqlTime(row.last_heartbeat_at),
    lastFailure: str(row.last_failure)
  }))
}
