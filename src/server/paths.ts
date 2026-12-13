// Где лежит прогресс (вместо P/server/paths.ts и stateRoot из P/server/store.ts). В Paseo — папка
// на ворктри и поток событий на агента; в Orca — папка на чат: ~/.local/state/orca-progress/<id чата>/.
// В репозиторий ничего не пишется. Корень ворктри нужен только для путей к файлам-результатам.
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

export function stateRoot(home = homedir()): string {
  return join(home, '.local', 'state', 'orca-progress')
}

// Id чата Orca (UUID) или похожий: только безопасные для имени папки символы.
export function isSessionId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value)
}

export function chatDirectory(sessionId: string, home = homedir()): string {
  if (!isSessionId(sessionId)) throw new Error(`Not an Orca chat id: ${sessionId}`)
  return join(stateRoot(home), sessionId)
}

// "~/.local/state/…" для показа.
export function shownPath(path: string, home = homedir()): string {
  return path.startsWith(home) ? `~${path.slice(home.length)}` : path
}

// Выходит ли путь из relative(root, target) за корень. "..notes" — имя внутри, не шаг наружу.
export function outside(inside: string): boolean {
  return inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)
}

// Внутри ли папки .git (в любом регистре).
export function inGitFolder(inside: string): boolean {
  return inside.split(/[\\/]/).some((name) => name.toLowerCase() === '.git')
}

// Свой файл в домашней папке, который можно открыть, хоть он и вне проекта (Загрузки, соседняя рабочая
// папка): не в скрытой папке (.ssh, .aws, .config, .env…) и не в ~/Library. Пути — настоящие (realpath).
export function inUserFolders(home: string, real: string): boolean {
  const inside = relative(home, real)
  if (!inside || outside(inside)) return false
  const parts = inside.split(/[\\/]/)
  return parts[0] !== 'Library' && !parts.some((part) => part.startsWith('.'))
}

// Запись `.git`: папка в обычной копии, файл в связанном ворктри.
export function hasGitEntry(directory: string): boolean {
  return existsSync(join(directory, '.git'))
}

// Корень ворктри — ближайшая папка с `.git`; вне git — сама папка.
export function findRoot(cwd: string): string {
  let directory = resolve(cwd)
  while (true) {
    if (hasGitEntry(directory)) return directory
    const parent = dirname(directory)
    if (parent === directory) return resolve(cwd)
    directory = parent
  }
}

// Рабочая копия субагента Claude Code: <репозиторий>/.claude/worktrees/<имя>.
export function isSubagentCheckout(root: string): boolean {
  const folder = dirname(root)
  return basename(folder) === 'worktrees' && basename(dirname(folder)) === '.claude'
}

// Корень прогона. Первый записавший его задаёт; потом корень не меняется, чтобы относительные пути
// всех записей считались от одной папки. Субагент в своей рабочей копии корень не меняет никогда:
// его пути вне корня сохраняются абсолютными. Исключение — корень без git (команду запустили,
// например, из /tmp), а пишет агент из настоящего репозитория: тогда корень переезжает.
export function chooseRoot(stored: string | null, own: string): string {
  if (!stored || stored === own) return own
  if (isSubagentCheckout(own)) return stored
  if (!hasGitEntry(stored) && hasGitEntry(own)) return own
  return stored
}

// Где прогресс чата: его папка и корень ворктри, от которого считаются пути.
export interface ChatAt {
  sessionId: string
  // Корень прогона (chooseRoot).
  root: string
  // Корень того, кто пишет (может быть рабочей копией субагента); по умолчанию root.
  own?: string
  home?: string
}
