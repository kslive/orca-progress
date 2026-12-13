// Orca rejects symlinks in plugin folders, including npm's .bin links.
// Keep all development packages in a disposable directory outside the plugin.
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const scratch = mkdtempSync(join(tmpdir(), 'orca-typecheck-'))
const run = (bin, args, cwd = root) => execFileSync(bin, args, { stdio: 'inherit', cwd })
try {
  run(process.env.ORCA_CLI_COMMAND || 'orca', ['plugin', 'types', '.', '--json'])
  for (const file of ['package.json', 'package-lock.json']) copyFileSync(join(root, file), join(scratch, file))
  run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], scratch)
  run(process.execPath, [
    join(scratch, 'node_modules/typescript/bin/tsc'), '-p', '.', '--noEmit',
    '--typeRoots', ['./.orca/types', join(scratch, 'node_modules/@types')].join(',')
  ])
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
