// Какой чат Orca пишет прогресс (вместо PASEO_AGENT_ID). По порядку:
// 1) ORCA_AGENT_SESSION_ID — его наследуют дети чатов Orca (Claude: Bash, MCP-серверы);
// 2) ORCA_PANE_KEY / ORCA_TAB_ID терминального агента → `orca agent list` → orcaSessionId;
// 3) родительские процессы того же пользователя (`ps eww`): у кого в окружении ORCA_AGENT_SESSION_ID
//    (Codex и другие могут не передать окружение MCP-серверу).
import { execFile } from 'node:child_process'
import { listChats } from '../bridge/orca-bridge.ts'
import { isSessionId } from './paths.ts'

export type Binding = { sessionId: string | null; how: 'env' | 'pane' | 'parent' | 'none' }

type Env = Record<string, string | undefined>

export type BindingDeps = {
  env: Env
  pid: number
  // Чаты Orca этого Мака: id и ключ панели.
  chats(): Promise<{ sessionId: string; paneKey: string | null }[]>
  // Родитель процесса, его uid и окружение; null — процесса нет.
  proc(pid: number): Promise<{ ppid: number; uid: number; env: Env } | null>
  uid: number
}

function run(program: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile(program, args, { timeout: 5_000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => resolve(error ? '' : stdout))
  })
}

// Окружение из `ps eww`: после команды идут пары NAME=value через пробел. Берём только ORCA_*.
export function envFromPs(line: string): Env {
  const env: Env = {}
  for (const match of line.matchAll(/(?:^|\s)(ORCA_[A-Z0-9_]+)=(\S*)/g)) env[match[1]] = match[2]
  return env
}

const defaultDeps = (): BindingDeps => ({
  env: process.env,
  pid: process.pid,
  uid: process.getuid?.() ?? -1,
  async chats() {
    const { chats } = await listChats()
    return chats.map((chat) => ({ sessionId: chat.sessionId, paneKey: chat.paneKey }))
  },
  async proc(pid) {
    const head = (await run('/bin/ps', ['-o', 'ppid=,uid=', '-p', String(pid)])).trim()
    const [ppid, uid] = head.split(/\s+/).map(Number)
    if (!Number.isFinite(ppid)) return null
    const env = envFromPs(await run('/bin/ps', ['eww', '-o', 'command=', '-p', String(pid)]))
    return { ppid, uid, env }
  }
})

export async function resolveSession(deps: BindingDeps = defaultDeps()): Promise<Binding> {
  const direct = deps.env.ORCA_AGENT_SESSION_ID?.trim()
  if (isSessionId(direct)) return { sessionId: direct, how: 'env' }
  const fromPane = await byPane(deps, deps.env)
  if (fromPane) return { sessionId: fromPane, how: 'pane' }
  // Вверх по родителям, пока процесс того же пользователя.
  let pid = deps.pid
  for (let depth = 0; depth < 32 && pid > 1; depth++) {
    const info = await deps.proc(pid).catch(() => null)
    if (!info || (deps.uid >= 0 && info.uid !== deps.uid)) break
    if (pid !== deps.pid) {
      const id = info.env.ORCA_AGENT_SESSION_ID
      if (isSessionId(id)) return { sessionId: id, how: 'parent' }
      const pane = await byPane(deps, info.env)
      if (pane) return { sessionId: pane, how: 'parent' }
    }
    pid = info.ppid
  }
  return { sessionId: null, how: 'none' }
}

async function byPane(deps: BindingDeps, env: Env): Promise<string | null> {
  const paneKey = env.ORCA_PANE_KEY?.trim()
  const tabId = env.ORCA_TAB_ID?.trim()
  if (!paneKey && !tabId) return null
  const chats = await deps.chats().catch(() => [])
  const found =
    (paneKey && chats.find((chat) => chat.paneKey === paneKey)) || (tabId && chats.find((chat) => chat.paneKey?.startsWith(`${tabId}:`))) || null
  return found && isSessionId(found.sessionId) ? found.sessionId : null
}
