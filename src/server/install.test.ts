// Лаунчеры и навык ставятся во временный HOME; чужие файлы не трогаются.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { installAll, launcherScript, pluginRoot } from './install.ts'

test('launchers and the skill are written once, refreshed when they change, and run the CLI', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'progress-install-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const root = pluginRoot()
  const first = await installAll({ root, home })
  assert.equal(first.launchers.length, 2)
  assert.equal(first.skills.length, 3)
  assert.deepEqual(first.skipped, [])
  const cli = join(home, '.local', 'bin', 'orca-progress')
  assert.equal((await stat(cli)).mode & 0o111, 0o111)
  assert.match(await readFile(join(home, '.claude', 'skills', 'orca-progress', 'SKILL.md'), 'utf8'), /^---\nname: orca-progress/)
  const again = await installAll({ root, home })
  assert.deepEqual(again, { launchers: [], skills: [], skipped: [] })
  const { stdout } = await promisify(execFile)(cli, ['--help'], { env: { ...process.env, HOME: home, ORCA_AGENT_SESSION_ID: '' } })
  assert.match(stdout, /orca-progress/)
})

test("someone else's command or skill of the same name is left alone", async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'progress-install-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  await mkdir(join(home, '.local', 'bin'), { recursive: true })
  await writeFile(join(home, '.local', 'bin', 'orca-progress'), '#!/bin/sh\necho mine\n')
  await mkdir(join(home, '.agents', 'skills', 'orca-progress'), { recursive: true })
  await writeFile(join(home, '.agents', 'skills', 'orca-progress', 'SKILL.md'), 'mine')
  const report = await installAll({ root: pluginRoot(), home })
  assert.equal(report.skipped.length, 2)
  assert.equal(await readFile(join(home, '.local', 'bin', 'orca-progress'), 'utf8'), '#!/bin/sh\necho mine\n')
  assert.equal(await readFile(join(home, '.agents', 'skills', 'orca-progress', 'SKILL.md'), 'utf8'), 'mine')
})

test('an installed copy follows the current file', () => {
  const root = `/x/plugins/local.progress/${'a'.repeat(64)}`
  const script = launcherScript(root, 'src/bin/orca-progress.ts')
  assert.match(script, /base='\/x\/plugins\/local.progress'/)
  assert.match(script, /cat "\$base\/current"/)
  assert.doesNotMatch(launcherScript('/Users/me/projects/progress', 'src/bin/orca-progress.ts'), /current/)
})
