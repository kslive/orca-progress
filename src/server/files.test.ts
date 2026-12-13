// Какие файлы из «Результатов» панель открывает: проект, свои временные файлы агентов и свои файлы в
// домашней папке (кроме скрытых папок и ~/Library) — да, остальное — нет (но в Finder показать можно),
// .git — никогда.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runCli } from './cli.ts'
import { inUserFolders } from './paths.ts'
import { ProgressService } from './service.ts'

const HOME = await realpath(await mkdtemp(join(tmpdir(), 'progress-files-home-')))
process.env.HOME = HOME
delete process.env.ORCA_AGENT_SESSION_ID
test.after(() => rm(HOME, { recursive: true, force: true }))

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')

test('Результаты: проект и временные файлы агента открываются, чужое — только в Finder, .git — никак', async (t) => {
  const worktree = await realpath(await mkdtemp(join(HOME, 'wt-')))
  const scratch = await realpath(await mkdtemp(join(tmpdir(), 'agent-scratch-')))
  t.after(() => rm(scratch, { recursive: true, force: true }))
  await mkdir(join(worktree, '.git'))
  await writeFile(join(worktree, '.git', 'config'), '[core]\n')
  await writeFile(join(worktree, 'inside.png'), PNG)
  await writeFile(join(scratch, 'shot.png'), PNG)
  const elsewhere = fileURLToPath(import.meta.url) // файл плагина: вне домашней папки этого теста

  const session = randomUUID()
  const cli = async (...argv: string[]) => {
    const out: string[] = []
    assert.equal(await runCli(argv, { sessionId: session, cwd: worktree, now: () => new Date(), out: (line: string) => out.push(line) }), 0, out.join('\n'))
  }
  await cli('start', 'Файлы')
  await cli('deliverable', 'add', 'В проекте', join(worktree, 'inside.png'))
  await cli('deliverable', 'add', 'Во временной папке', join(scratch, 'shot.png'))
  await cli('deliverable', 'add', 'Где-то ещё', elsewhere)
  await cli('deliverable', 'add', 'Из .git', join(worktree, '.git', 'config'))

  const opened: { path: string; how: string }[] = []
  const service = new ProgressService({
    home: HOME,
    chat: () => null,
    answerChats: { probe: async () => ({ state: 'idle' }) as never, send: async () => {} },
    whenWorking: async () => 'now',
    remote: async () => null,
    hosts: async () => [],
    openFile: async ({ path, how }) => void opened.push({ path, how }),
    openUrl: async () => {}
  })
  const preview = (ref: string) => service.preview({ sessionId: session, ref })
  const open = (ref: string, reveal = false) => service.open({ sessionId: session, ref, reveal })

  assert.equal((await preview('D1')).kind, 'image')
  assert.equal((await preview('D2')).kind, 'image')
  await assert.rejects(preview('D3'), /вне папки проекта/)
  await assert.rejects(open('D3'), /вне папки проекта/)
  await assert.rejects(preview('D4'), /\.git/)
  await assert.rejects(open('D4', true), /\.git/)

  // Картинка открывается внутри Orca — вкладкой браузера, не приложением Mac.
  assert.deepEqual(await open('D2'), { opened: 'tab' })
  assert.deepEqual(await open('D3', true), { opened: 'finder' })
  assert.deepEqual(
    opened.map((entry) => entry.how),
    ['tab', 'reveal']
  )
  assert.equal(opened[1].path, await realpath(elsewhere))
})

test('свой файл в домашней папке открывается (Загрузки, соседняя папка), скрытые папки и ~/Library — нет', () => {
  assert.ok(inUserFolders('/Users/me', '/Users/me/Downloads/redesign/compare.mp4'))
  assert.ok(inUserFolders('/Users/me', '/Users/me/Work/notes/report.md'))
  assert.ok(!inUserFolders('/Users/me', '/Users/me/.ssh/id_ed25519'))
  assert.ok(!inUserFolders('/Users/me', '/Users/me/Work/app/.env'))
  assert.ok(!inUserFolders('/Users/me', '/Users/me/Library/Keychains/login.keychain-db'))
  assert.ok(!inUserFolders('/Users/me', '/Users/me'))
  assert.ok(!inUserFolders('/Users/me', '/Users/other/Downloads/a.png'))
  assert.ok(!inUserFolders('/Users/me', '/etc/passwd'))
})
