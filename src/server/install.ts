// Что воркер раскладывает при запуске (вместо P/server/launcher.ts и skill.ts):
// - лаунчеры ~/.local/bin/orca-progress и ~/.local/bin/orca-progress-mcp: sh-скрипты, которые
//   запускают node на точке входа плагина. Установленный плагин лежит в
//   ~/Library/Application Support/orca/plugins/<publisher>.progress/<hash>/ и `current` хранит hash, так
//   что лаунчер каждый раз берёт текущую версию; загруженный через `dev load` — из исходной папки;
// - навык orca-progress в ~/.claude/skills, ~/.agents/skills и ~/.gemini/config/skills (папки как у Paseo).
// Пишется только то, что изменилось; чужие файлы (не наши лаунчеры, другие навыки) не трогаются.
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeFileIn } from './system.ts'

export const CLI_NAME = 'orca-progress'
export const MCP_NAME = 'orca-progress-mcp'
export const SKILL_NAME = 'orca-progress'
const MARK = '# orca-progress launcher, written by the Orca Progress plugin'
const SKILL_MARK = '.installed-by-orca-progress'

// Папка плагина (там orca-plugin.json) по адресу модуля: src/server/install.ts → ../../
export function pluginRoot(moduleUrl = import.meta.url): string {
  return dirname(dirname(dirname(fileURLToPath(moduleUrl))))
}

const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`

// Скрипт лаунчера. entry — путь точки входа относительно папки плагина.
export function launcherScript(root: string, entry: string, execPath?: string): string {
  const base = dirname(root)
  const installed = existsSync(join(base, 'current')) || /^[0-9a-f]{64}$/.test(basename(root))
  const lines = [
    '#!/bin/sh',
    MARK,
    `root=${quote(root)}`,
    ...(installed
      ? [`base=${quote(base)}`, 'if [ -f "$base/current" ]; then hash=$(cat "$base/current"); [ -f "$base/$hash/' + entry + '" ] && root="$base/$hash"; fi']
      : []),
    `entry="$root/${entry}"`,
    'if [ ! -f "$entry" ]; then echo "orca-progress: the Progress plugin is not installed in Orca (missing $entry)" >&2; exit 127; fi',
    'node=""',
    'for candidate in "$HOME/.local/bin/node" "$(command -v node 2>/dev/null)" /opt/homebrew/bin/node /usr/local/bin/node; do',
    '  if [ -n "$candidate" ] && [ -x "$candidate" ]; then node="$candidate"; break; fi',
    'done',
    'if [ -n "$node" ]; then exec "$node" --disable-warning=ExperimentalWarning --experimental-strip-types "$entry" "$@"; fi',
    ...(execPath ? [`ELECTRON_RUN_AS_NODE=1 exec ${quote(execPath)} "$entry" "$@"`] : ['echo "orca-progress: node 22.6+ not found" >&2', 'exit 127']),
    ''
  ]
  return lines.join('\n')
}

async function readText(path: string): Promise<string | null> {
  return readFile(path, 'utf8').catch(() => null)
}

export type InstallReport = { launchers: string[]; skills: string[]; skipped: string[] }

// Раскладывает лаунчеры и навык; возвращает, что поменялось и что пропущено (чужой файл).
export async function installAll(options: { root?: string; home?: string; execPath?: string } = {}): Promise<InstallReport> {
  const root = options.root ?? pluginRoot()
  const home = options.home ?? homedir()
  const report: InstallReport = { launchers: [], skills: [], skipped: [] }
  const bin = join(home, '.local', 'bin')
  for (const [name, entry] of [
    [CLI_NAME, 'src/bin/orca-progress.ts'],
    [MCP_NAME, 'src/bin/orca-progress-mcp.ts']
  ] as const) {
    const path = join(bin, name)
    const now = await readText(path)
    if (now !== null && !now.includes(MARK)) {
      report.skipped.push(path)
      continue
    }
    const script = launcherScript(root, entry, options.execPath)
    if (now === script) continue
    await writeFileIn(bin, name, script, { atomic: true, executable: true })
    report.launchers.push(path)
  }
  const skill = await readText(join(root, 'src', 'skills', SKILL_NAME, 'SKILL.md'))
  if (skill) {
    // Те же три папки, что у Paseo: Claude Code, общая ~/.agents (Codex, Gemini CLI, Antigravity) и своя у Antigravity.
    for (const folder of [join(home, '.claude', 'skills'), join(home, '.agents', 'skills'), join(home, '.gemini', 'config', 'skills')]) {
      const dir = join(folder, SKILL_NAME)
      const current = await readText(join(dir, 'SKILL.md'))
      if (current !== null && !existsSync(join(dir, SKILL_MARK))) {
        report.skipped.push(dir)
        continue
      }
      if (current === skill) continue
      await writeFileIn(folder, join(SKILL_NAME, 'SKILL.md'), skill, { atomic: true })
      await writeFileIn(folder, join(SKILL_NAME, SKILL_MARK), 'Written by the Orca Progress plugin. It refreshes this folder when it starts.\n')
      report.skills.push(dir)
    }
  }
  return report
}
