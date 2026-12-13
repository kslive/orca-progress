// Точка входа команды orca-progress (лаунчер ~/.local/bin/orca-progress запускает её через node).
import { resolveSession } from '../server/binding.ts'
import { runCli, takeSession } from '../server/cli.ts'

const argv = process.argv.slice(2)
// С --session чат уже задан; без него ищем свой чат (окружение, панель, родители).
const binding = takeSession(argv).session !== undefined ? null : await resolveSession().catch(() => null)
runCli(argv, { cwd: process.cwd(), sessionId: binding?.sessionId ?? null }).then(
  (code) => {
    process.exitCode = code
  },
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  }
)
