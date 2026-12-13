// Открытие вложений внутри Orca (страница, PDF, видео — вкладкой; код — редактором), папки списком,
// картинки Markdown, ссылки на соседние файлы, файлы для другого Мака, корень прогона у субагента и
// папка для сохранения прогонов в репозиторий.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, symlink, truncate, writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { runCli } from './cli.ts'
import { chooseRoot, isSubagentCheckout } from './paths.ts'
import { readProgress } from './progress-file.ts'
import { type ChatInfo, IMAGE_PREVIEW_MAX, ProgressService, REPLY_MAX, workspaceRelative } from './service.ts'
import { isStreamUrl, STREAM_CHUNK } from './stream.ts'
import { tabSelector } from './remote.ts'
import { git } from './store.ts'

const HOME = await realpath(await mkdtemp(join(tmpdir(), 'progress-opening-home-')))
process.env.HOME = HOME
delete process.env.ORCA_AGENT_SESSION_ID
test.after(() => rm(HOME, { recursive: true, force: true }))

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')

async function worktree(name: string): Promise<string> {
  const dir = await realpath(await mkdtemp(join(HOME, `${name}-`)))
  await mkdir(join(dir, '.git'))
  return dir
}

function cliFor(session: string) {
  return async (cwd: string, ...argv: string[]) => {
    const out: string[] = []
    assert.equal(await runCli(argv, { sessionId: session, cwd, now: () => new Date(), out: (line: string) => out.push(line) }), 0, out.join('\n'))
    return out.join('\n')
  }
}

// Правило Orca для editor.open (схема хоста): путь относительный и внутри пространства.
function hostAcceptsEditorPath(path: string): boolean {
  const parts = path.split(/[\\/]/)
  return !/^[a-z]:/i.test(path) && parts[0] !== '' && parts.every((part) => part !== '..') && parts.some((part) => part !== '' && part !== '.')
}

type Opened = { path: string; how: string; workspaceId: string | null }
function serviceFor(
  opts: {
    chat?: ChatInfo | null
    editorFails?: boolean
    pairedTabError?: string
    pairedWorkspace?: (environment: string) => string | null
    remote?: (environment: string, input: unknown) => Promise<unknown>
    remoteWorkspace?: (hostId: string, path: string) => Promise<{ workspaceId: string; path: string } | null>
  } = {}
) {
  const opened: Opened[] = []
  const urls: string[] = []
  const targets: ({ environment: string; workspaceId: string } | undefined)[] = []
  const service = new ProgressService({
    home: HOME,
    chat: () => opts.chat ?? null,
    answerChats: { probe: async () => ({ state: 'idle' }) as never, send: async () => {} },
    whenWorking: async () => 'now',
    remote: opts.remote ?? (async () => null),
    hosts: async () => [],
    openFile: async ({ path, how, workspaceId }) => {
      if (how === 'editor' && opts.editorFails) throw new Error('нет такого пространства')
      if (how === 'editor' && !hostAcceptsEditorPath(path)) throw new Error('path must be relative and inside the workspace')
      opened.push({ path, how, workspaceId })
    },
    openUrl: async (url, target) => {
      if (target && opts.pairedTabError) throw Object.assign(new Error(opts.pairedTabError), { code: opts.pairedTabError })
      urls.push(url)
      targets.push(target)
    },
    pairedWorkspace: opts.pairedWorkspace,
    ...(opts.remoteWorkspace ? { remoteWorkspace: opts.remoteWorkspace } : {})
  })
  return { service, opened, urls, targets }
}

const CHAT = (workspaceId: string | null): ChatInfo => ({ sessionId: 'x', title: 'Чат', state: 'done', workspaceId, workspaceName: 'Main', agent: 'claude' })

test('путь для редактора Orca — относительно пространства, иначе его нет', () => {
  assert.equal(workspaceRelative('/w/app', '/w/app/src/main.ts'), 'src/main.ts')
  assert.equal(workspaceRelative('/w/app', '/w/app'), null)
  assert.equal(workspaceRelative('/w/app', '/w/other/a.ts'), null)
  assert.equal(workspaceRelative('/w/app', '/etc/passwd'), null)
  assert.ok(!hostAcceptsEditorPath('/w/app/src/main.ts'), 'Orca не принимает абсолютный путь')
  assert.ok(hostAcceptsEditorPath('src/main.ts'))
})

test('страница, PDF и видео — вкладкой Orca; код и «как код» — редактором; вне пространства — Finder, не вкладка', async () => {
  const wt = await worktree('wt-open')
  await writeFile(join(wt, 'report.html'), '<h1>Отчёт</h1>')
  await writeFile(join(wt, 'doc.pdf'), '%PDF-1.4\n')
  await writeFile(join(wt, 'demo.mp4'), 'mp4')
  await writeFile(join(wt, 'main.ts'), 'export {}\n')
  await writeFile(join(wt, 'data.zip'), 'zip')
  const session = randomUUID()
  const cli = cliFor(session)
  await cli(wt, 'start', 'Отчёты')
  for (const file of ['report.html', 'doc.pdf', 'demo.mp4', 'main.ts', 'data.zip']) await cli(wt, 'deliverable', 'add', file, file)

  const { service, opened } = serviceFor({ chat: CHAT('repo::' + wt) })
  const open = (ref: string, extra: Record<string, unknown> = {}) => service.open({ sessionId: session, ref, ...extra })
  assert.deepEqual(await open('D1'), { opened: 'tab' })
  assert.deepEqual(await open('D2'), { opened: 'tab' })
  assert.deepEqual(await open('D3'), { opened: 'tab' })
  assert.deepEqual(await open('D4'), { opened: 'editor' })
  assert.deepEqual(await open('D1', { source: true }), { opened: 'editor' })
  // Архив не запускается и не открывается — только Finder.
  assert.deepEqual(await open('D5'), { opened: 'finder' })
  assert.deepEqual(
    opened.map((entry) => entry.how),
    ['tab', 'tab', 'tab', 'editor', 'editor', 'reveal']
  )
  assert.equal(opened[0].path, join(wt, 'report.html'))
  // Редактору — путь внутри пространства, как требует Orca.
  assert.deepEqual(opened.slice(3, 5).map((entry) => [entry.path, entry.workspaceId]), [
    ['main.ts', 'repo::' + wt],
    ['report.html', 'repo::' + wt]
  ])

  // Чата нет в Orca, файл вне его пространства или редактор отказал — Finder, но не вкладка браузера:
  // страница там запустила бы свои скрипты вместо показа кода.
  const other = await worktree('wt-open-other')
  for (const chat of [null, CHAT('repo::' + other)]) {
    const elsewhere = serviceFor({ chat })
    const code = await elsewhere.service.open({ sessionId: session, ref: 'D4' })
    const source = await elsewhere.service.open({ sessionId: session, ref: 'D1', source: true })
    assert.equal(code.opened, 'finder')
    assert.equal(source.opened, 'finder')
    assert.match(source.note ?? '', /Finder/)
    assert.deepEqual(elsewhere.opened.map((entry) => entry.how), ['reveal', 'reveal'])
  }
  const failing = serviceFor({ chat: CHAT('repo::' + wt), editorFails: true })
  assert.equal((await failing.service.open({ sessionId: session, ref: 'D1', source: true })).opened, 'finder')
  assert.deepEqual(failing.opened.map((entry) => entry.how), ['reveal'])
})

test('папка открывается списком; файлы внутри — по ссылке «D1/…», наружу через «..» нельзя', async () => {
  const wt = await worktree('wt-folder')
  await mkdir(join(wt, 'shots', 'old'), { recursive: true })
  await mkdir(join(wt, 'more'), { recursive: true })
  await symlink(join(wt, 'more'), join(wt, 'shots', 'link'))
  await writeFile(join(wt, 'shots', 'b.png'), PNG)
  await writeFile(join(wt, 'shots', 'a.png'), PNG)
  await writeFile(join(wt, 'shots', 'notes.md'), '# Заметки\n')
  await writeFile(join(wt, 'secret.txt'), 'нельзя')
  const session = randomUUID()
  const cli = cliFor(session)
  await cli(wt, 'start', 'Папка')
  await cli(wt, 'deliverable', 'add', 'Скриншоты', 'shots/')

  const { service, opened } = serviceFor({ chat: CHAT('repo::' + wt) })
  const listing = await service.folder({ sessionId: session, ref: 'D1' })
  assert.deepEqual(
    listing.entries.map((entry) => [entry.name, entry.folder, entry.ref]),
    [
      ['link', true, 'D1/link'],
      ['old', true, 'D1/old'],
      ['a.png', false, 'D1/a.png'],
      ['b.png', false, 'D1/b.png'],
      ['notes.md', false, 'D1/notes.md']
    ]
  )
  assert.equal((await service.preview({ sessionId: session, ref: 'D1/a.png' })).kind, 'image')
  assert.equal((await service.folder({ sessionId: session, ref: 'D1/old' })).entries.length, 0)
  await assert.rejects(service.preview({ sessionId: session, ref: 'D1/../secret.txt' }), /Плохой путь/)
  await assert.rejects(service.folder({ sessionId: session, ref: 'D1/link' }), /вне папки/)
  await assert.rejects(service.folder({ sessionId: session, ref: 'D1/a.png' }), /не папка/)
  // «Открыть» у папки — вкладка Orca со списком файлов.
  assert.deepEqual(await service.open({ sessionId: session, ref: 'D1' }), { opened: 'tab' })
  assert.equal(opened.at(-1)?.path, join(wt, 'shots'))
})

test('превью Markdown подгружает свои картинки; ссылка на соседний файл открывается', async () => {
  const wt = await worktree('wt-md')
  await mkdir(join(wt, 'docs', 'img'), { recursive: true })
  await writeFile(join(wt, 'docs', 'img', 'a.png'), PNG)
  await writeFile(join(wt, 'docs', 'next.md'), '# Дальше\n')
  await writeFile(
    join(wt, 'docs', 'spec.md'),
    '# Спека\n\n![схема](img/a.png) ![нет](img/none.png) ![сеть](https://example.com/a.png)\n\n[дальше](next.md#раздел) | [наружу](../../outside.md)\n'
  )
  const session = randomUUID()
  const cli = cliFor(session)
  await cli(wt, 'start', 'Markdown')
  await cli(wt, 'deliverable', 'add', 'Спека', 'docs/spec.md')

  const { service, opened } = serviceFor({ chat: CHAT('repo::' + wt) })
  const preview = await service.preview({ sessionId: session, ref: 'D1' })
  assert.equal(preview.kind, 'text')
  assert.ok(preview.kind === 'text' && preview.markdown)
  assert.deepEqual(Object.keys((preview as { images?: Record<string, string> }).images ?? {}), ['img/a.png'])
  assert.match((preview as { images: Record<string, string> }).images['img/a.png'], /^data:image\/png;base64,/)

  assert.deepEqual(await service.open({ sessionId: session, ref: 'D1', href: 'next.md#раздел' }), { opened: 'editor' })
  assert.equal(opened.at(-1)?.path, 'docs/next.md')
  await assert.rejects(service.open({ sessionId: session, ref: 'D1', href: '../../outside.md' }), /нет на диске|вне папки/)
  await assert.rejects(service.open({ sessionId: session, ref: 'D1', href: 'https://example.com' }), /нет такой ссылки|не ссылка на файл/)
})

test('ссылка из Markdown — только та, что есть в файле, и только относительная', async () => {
  const wt = await worktree('wt-href')
  await writeFile(join(wt, '.env'), 'SECRET=1\n')
  await mkdir(join(wt, 'docs'), { recursive: true })
  await writeFile(join(wt, 'docs', 'ok.md'), '# Ок\n')
  await writeFile(join(wt, 'docs', 'report.md'), `# Отчёт\n\n[ок](ok.md) [абсолютная](${join(wt, '.env')}) \`[код](../.env)\`\n`)
  await writeFile(join(wt, 'doc.pdf'), '%PDF-1.4\n')
  const session = randomUUID()
  const cli = cliFor(session)
  await cli(wt, 'start', 'Ссылки')
  await cli(wt, 'deliverable', 'add', 'Отчёт', 'docs/report.md')
  await cli(wt, 'deliverable', 'add', 'PDF', 'doc.pdf')
  const { service } = serviceFor({ chat: CHAT('repo::' + wt) })
  const fetch = (ref: string, href: string) => service.remoteRequest({ op: 'fetch', sessionId: session, ref, href })
  assert.equal(((await fetch('D1', 'ok.md')) as { name: string }).name, 'ok.md')
  // Ссылки нет в файле.
  await assert.rejects(fetch('D1', '../../.env'), /нет такой ссылки/)
  await assert.rejects(fetch('D1', '../.ssh/id_ed25519'), /нет такой ссылки/)
  // Абсолютный путь не открывается, даже если он записан в файле.
  await assert.rejects(fetch('D1', join(wt, '.env')), /не ссылка на файл/)
  // От PDF ссылки не считаются вовсе.
  await assert.rejects(fetch('D2', '../.env'), /только из Markdown/)
  await assert.rejects(fetch('D2', join(wt, '.env')), /только из Markdown/)
  await assert.rejects(service.open({ sessionId: session, ref: 'D2', href: '.env' }), /только из Markdown/)
})

test('превью Markdown с картинками не больше 1 МиБ: лишние картинки остаются подписями', async () => {
  const wt = await worktree('wt-budget')
  await mkdir(join(wt, 'img'), { recursive: true })
  const big = Buffer.alloc(500 * 1024, 7)
  await writeFile(join(wt, 'img', 'a.png'), big)
  await writeFile(join(wt, 'img', 'b.png'), big)
  await writeFile(join(wt, 'img', 'huge.png'), Buffer.alloc(IMAGE_PREVIEW_MAX + 1, 1))
  await writeFile(join(wt, 'report.md'), `# Отчёт\n\n${'Текст отчёта. '.repeat(4000)}\n\n![a](img/a.png)\n\n![b](img/b.png)\n`)
  const session = randomUUID()
  const cli = cliFor(session)
  await cli(wt, 'start', 'Бюджет')
  await cli(wt, 'deliverable', 'add', 'Отчёт', 'report.md')
  await cli(wt, 'deliverable', 'add', 'Большая', 'img/huge.png')
  const { service } = serviceFor({ chat: CHAT('repo::' + wt) })
  const reply = await service.preview({ sessionId: session, ref: 'D1' })
  const bytes = Buffer.byteLength(JSON.stringify(reply))
  assert.ok(bytes <= REPLY_MAX, `ответ ${bytes} байт`)
  assert.ok(bytes < 1024 * 1024)
  assert.deepEqual(Object.keys((reply as { images?: Record<string, string> }).images ?? {}), ['img/a.png'])
  await assert.rejects(service.preview({ sessionId: session, ref: 'D2' }), /не помещается/)
})

test('крупный PNG с другого Мака помещается в панель, а во вкладку идёт оригинал', { skip: process.platform !== 'darwin' }, async (t) => {
  const wt = await worktree('wt-big-image')
  const original = Buffer.concat([PNG, Buffer.alloc(IMAGE_PREVIEW_MAX)])
  await writeFile(join(wt, 'screen.png'), original)
  const sessionId = randomUUID()
  const cli = cliFor(sessionId)
  await cli(wt, 'start', 'Экран')
  await cli(wt, 'deliverable', 'add', 'Большой скриншот', 'screen.png')
  const { service } = serviceFor()
  t.after(() => service.close())
  const request = { sessionId, ref: 'D1' }
  const preview = await service.preview(request)
  assert.ok(preview.kind === 'image')
  assert.match(preview.dataUrl, /^data:image\/jpeg;base64,\/9j/)
  assert.ok(Buffer.byteLength(JSON.stringify(preview)) < REPLY_MAX)
  const { url } = await service.remoteRequest({ ...request, op: 'stream' }) as { url: string }
  const full = await fetch(url)
  assert.equal(full.headers.get('content-type'), 'image/png')
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), original)
})

test('файл другого Мака — потоком во вкладку: куски меньше 1 МиБ по мере чтения, перемотка, без копии и без предела размера', async (t) => {
  const wt = await worktree('wt-stream')
  await writeFile(join(wt, 'report.html'), '<h1>Отчёт с Atlas</h1>')
  const pdf = Buffer.alloc(STREAM_CHUNK * 2 + 1234)
  for (let i = 0; i < pdf.length; i++) pdf[i] = (i * 31) % 251
  await writeFile(join(wt, 'doc.pdf'), pdf)
  await writeFile(join(wt, 'huge.mp4'), '')
  await truncate(join(wt, 'huge.mp4'), 51 * 1024 * 1024)
  await writeFile(join(wt, 'main.ts'), 'export const a = 1\n')
  await writeFile(join(wt, 'data.zip'), 'zip')
  await mkdir(join(wt, 'shots', 'films'), { recursive: true })
  await writeFile(join(wt, 'shots', 'a b.png'), PNG)
  await writeFile(join(wt, 'shots', 'films', 'wave.mp4'), 'mp4')
  await writeFile(join(wt, 'secret.txt'), 'нельзя')
  const session = randomUUID()
  const cli = cliFor(session)
  await cli(wt, 'start', 'Удалённый отчёт')
  for (const [title, file] of [['Отчёт', 'report.html'], ['PDF', 'doc.pdf'], ['Видео', 'huge.mp4'], ['Код', 'main.ts'], ['Архив', 'data.zip'], ['Снимки', 'shots/']])
    await cli(wt, 'deliverable', 'add', title, file)

  const atlas = serviceFor({ chat: null })
  const replies: number[] = []
  const here = serviceFor({
    chat: null,
    remote: async (_environment, input) => {
      const reply = await atlas.service.remoteRequest(input)
      replies.push(Buffer.byteLength(JSON.stringify(reply)))
      return reply
    }
  })
  t.after(() => here.service.close())
  const open = async (ref: string, extra: Record<string, unknown> = {}) => {
    const result = await here.service.openRemote('atlas-env', 'env', { sessionId: session, ref, ...extra })
    return { result, url: here.urls.at(-1)! }
  }

  // Страница: вкладка Orca с адреса на 127.0.0.1; ничего не скачано заранее — только проверка первого байта.
  const page = await open('D1')
  assert.deepEqual(page.result, { opened: 'tab' })
  assert.match(page.url, /^http:\/\/127\.0\.0\.1:\d+\/[\w-]{20,}\/report\.html$/)
  const html = await fetch(page.url)
  assert.equal(html.headers.get('content-type'), 'text/html; charset=utf-8')
  assert.equal(await html.text(), '<h1>Отчёт с Atlas</h1>')

  // PDF в три куска: каждый ответ того Мака меньше 1 МиБ, файл приходит целиком.
  const doc = await open('D2')
  replies.length = 0
  assert.deepEqual(Buffer.from(await (await fetch(doc.url)).arrayBuffer()), pdf)
  assert.equal(replies.length, 3)
  assert.ok(replies.every((bytes) => bytes < 1024 * 1024), replies.join(', '))
  // Перемотка: диапазон с середины, хвост, за концом файла.
  const middle = await fetch(doc.url, { headers: { Range: `bytes=${STREAM_CHUNK - 10}-${STREAM_CHUNK + 9}` } })
  assert.equal(middle.status, 206)
  assert.equal(middle.headers.get('content-range'), `bytes ${STREAM_CHUNK - 10}-${STREAM_CHUNK + 9}/${pdf.length}`)
  assert.deepEqual(Buffer.from(await middle.arrayBuffer()), pdf.subarray(STREAM_CHUNK - 10, STREAM_CHUNK + 10))
  const tail = await fetch(doc.url, { headers: { Range: 'bytes=-5' } })
  assert.deepEqual(Buffer.from(await tail.arrayBuffer()), pdf.subarray(-5))
  assert.equal((await fetch(doc.url, { headers: { Range: `bytes=${pdf.length}-` } })).status, 416)

  // Видео больше прежних 20 МБ: открывается, размер известен сразу, перемотка к концу берёт один кусок.
  const video = await open('D3')
  const head = await fetch(video.url, { method: 'HEAD' })
  assert.equal(head.headers.get('content-type'), 'video/mp4')
  assert.equal(head.headers.get('content-length'), String(51 * 1024 * 1024))
  assert.equal(head.headers.get('accept-ranges'), 'bytes')
  replies.length = 0
  const end = await fetch(video.url, { headers: { Range: `bytes=${51 * 1024 * 1024 - 100}-` } })
  assert.equal(end.status, 206)
  assert.equal((await end.arrayBuffer()).byteLength, 100)
  assert.equal(replies.length, 1)

  // Код: редактором Orca в пространстве того Мака; нет пространства — текстом во вкладке.
  const withWorkspace = serviceFor({
    chat: null,
    remote: (_environment, input) => atlas.service.remoteRequest(input),
    remoteWorkspace: async (hostId, path) => (hostId === 'atlas-env' && path === join(wt, 'main.ts') ? { workspaceId: 'atlas-ws', path: 'main.ts' } : null)
  })
  t.after(() => withWorkspace.service.close())
  assert.deepEqual(await withWorkspace.service.openRemote('atlas-env', 'env', { sessionId: session, ref: 'D4' }), { opened: 'editor' })
  assert.deepEqual(withWorkspace.opened.at(-1), { path: 'main.ts', how: 'editor', workspaceId: 'atlas-ws' })
  const code = await open('D4')
  assert.deepEqual(code.result, { opened: 'tab' })
  assert.equal((await fetch(code.url)).headers.get('content-type'), 'text/plain; charset=utf-8')
  // «Открыть как код» у страницы — текстом, страница не запускается.
  const source = await open('D1', { source: true })
  assert.equal((await fetch(source.url)).headers.get('content-type'), 'text/plain; charset=utf-8')
  // Архив Orca не показывает — вкладка с пометкой.
  assert.match((await open('D5')).result.note ?? '', /сохранить/)

  // Папка: список файлов, файлы и вложенные папки внутри; наружу через «..» нельзя.
  const folder = await open('D6')
  assert.match(folder.url, /\/$/)
  const listing = await (await fetch(folder.url)).text()
  assert.match(listing, /href="films\/"/)
  assert.match(listing, /href="a%20b\.png"/)
  assert.deepEqual(Buffer.from(await (await fetch(`${folder.url}a%20b.png`)).arrayBuffer()), PNG)
  assert.equal(await (await fetch(`${folder.url}films/wave.mp4`)).text(), 'mp4')
  const redirect = await fetch(`${folder.url}films`, { redirect: 'manual' })
  assert.equal(redirect.status, 301)
  assert.equal(redirect.headers.get('location'), 'films/')
  assert.notEqual((await fetch(`${folder.url}..%2Fsecret.txt`)).status, 200)
  // У одного файла соседей нет; чужой токен и чужое имя хоста — отказ.
  assert.equal((await fetch(page.url.replace(/report\.html$/, 'secret.txt'))).status, 404)
  assert.equal((await fetch(page.url.replace(/\/[\w-]{20,}\//, '/nope/'))).status, 404)
  const port = new URL(page.url).port
  const rebound = await new Promise<number>((resolve, reject) =>
    request({ host: '127.0.0.1', port, path: new URL(page.url).pathname, headers: { Host: `evil.test:${port}` } }, (res) => resolve(res.statusCode ?? 0))
      .on('error', reject)
      .end()
  )
  assert.equal(rebound, 403)
  await assert.rejects(here.service.openRemote('atlas-env', 'env', { sessionId: '../../x', ref: 'D1' }), /sessionId/)

  // Файл изменился, пока шёл поток, — ответ обрывается, а не отдаёт смесь двух версий.
  let calls = 0
  const changing = serviceFor({
    chat: null,
    remote: async (_environment, input) => {
      const reply = (await atlas.service.remoteRequest(input)) as { mtimeMs: number }
      return calls++ > 1 ? { ...reply, mtimeMs: reply.mtimeMs + 1 } : reply
    }
  })
  t.after(() => changing.service.close())
  await changing.service.openRemote('atlas-env', 'env', { sessionId: session, ref: 'D2' })
  await assert.rejects(async () => Buffer.from(await (await fetch(changing.urls.at(-1)!)).arrayBuffer()))
  // Старая версия на том Маке отвечает сводкой прогонов вместо файла.
  const outdated = serviceFor({ chat: null, remote: async () => ({ runs: [] }) })
  await assert.rejects(outdated.service.openRemote('atlas-env', 'env', { sessionId: session, ref: 'D1' }), /старой версии/)
})

test('вкладка и сервер файла используют один и тот же Мак и рабочее пространство', async (t) => {
  const wt = await worktree('wt-paired')
  const sessionId = randomUUID()
  const cli = cliFor(sessionId)
  await mkdir(join(wt, 'assets'))
  await writeFile(join(wt, 'ролик 1.mp4'), '0123456789')
  await writeFile(join(wt, 'assets', 'кадр.png'), PNG)
  await cli(wt, 'start', 'Файлы Atlas')
  await cli(wt, 'deliverable', 'add', 'Ролик', 'ролик 1.mp4')
  await cli(wt, 'deliverable', 'add', 'Результаты', 'assets/')
  const there = serviceFor()
  t.after(() => there.service.close())
  const ops: string[] = []
  const here = serviceFor({
    pairedWorkspace: (environment) => environment === 'atlas' ? 'folder:main' : null,
    remote: async (_, input) => {
      ops.push((input as { op: string }).op)
      return there.service.remoteRequest(input)
    }
  })
  t.after(() => here.service.close())
  assert.equal(tabSelector('folder:main'), 'folder:main')
  assert.equal(tabSelector('identity:main'), 'identity:main')
  assert.equal(tabSelector('id:repo::/dir'), 'id:repo::/dir')
  assert.equal(tabSelector('repo::/dir'), 'id:repo::/dir')
  await here.service.openRemote('atlas', 'atlas', { sessionId, ref: 'D1' })
  assert.deepEqual(here.targets.at(-1), { environment: 'atlas', workspaceId: 'folder:main' })
  const url = here.urls.at(-1)!
  assert.ok(isStreamUrl(url, 'ролик 1.mp4', false))
  assert.equal(isStreamUrl(url, 'другой.mp4', false), false)
  assert.ok(!isStreamUrl(url.replace('127.0.0.1', 'example.org'), 'ролик 1.mp4', false))
  assert.ok(!isStreamUrl(url + '?q=1', 'ролик 1.mp4', false))
  const head = await fetch(url, { method: 'HEAD' })
  assert.equal(head.headers.get('content-length'), '10')
  assert.equal(head.headers.get('content-type'), 'video/mp4')
  const part = await fetch(url, { headers: { Range: 'bytes=6-8' } })
  assert.equal(part.status, 206)
  assert.equal(part.headers.get('content-range'), 'bytes 6-8/10')
  assert.equal(await part.text(), '678')
  assert.deepEqual(ops, ['fetch', 'stream'], 'браузер читает на самом Atlas без передачи кусков через этот Мак')
  await here.service.openRemote('atlas', 'atlas', { sessionId, ref: 'D2' })
  const folder = here.urls.at(-1)!
  assert.ok(isStreamUrl(folder, '', true))
  assert.match(await (await fetch(folder)).text(), /кадр.png/)
  assert.deepEqual(Buffer.from(await (await fetch(new URL('кадр.png', folder))).arrayBuffer()), PNG)
  // В «Все Маки» выбран файл другого сервера. Адрес 127.0.0.1 от Delta нельзя отдавать вкладке Atlas.
  ops.length = 0
  await here.service.openRemote('delta', 'delta', { sessionId, ref: 'D1' })
  assert.equal(here.targets.at(-1), undefined)
  assert.equal(await (await fetch(here.urls.at(-1)!)).text(), '0123456789')
  assert.deepEqual(ops, ['fetch', 'fetch'])
  for (const pairedTabError of ['worktree_not_found', 'timeout']) {
    const changed = serviceFor({
      pairedTabError,
      pairedWorkspace: () => 'repo::/dir',
      remote: (_, input) => there.service.remoteRequest(input)
    })
    t.after(() => changed.service.close())
    const attempt = changed.service.openRemote('atlas', 'atlas', { sessionId, ref: 'D1' })
    if (pairedTabError === 'timeout') {
      await assert.rejects(attempt, /timeout/)
      assert.equal(changed.urls.length, 0)
    } else {
      await attempt
      assert.deepEqual(changed.targets, [undefined])
      assert.equal(await (await fetch(changed.urls.at(-1)!)).text(), '0123456789')
    }
  }
  for (const response of [{ runs: [] }, { url: 'https://example.org/other.mp4' }]) {
    const mixed = serviceFor({
      pairedWorkspace: () => 'repo::/dir',
      remote: (_, input) => (input as { op: string }).op === 'stream' ? Promise.resolve(response) : there.service.remoteRequest(input)
    })
    t.after(() => mixed.service.close())
    await mixed.service.openRemote('atlas', 'atlas', { sessionId, ref: 'D1' })
    assert.equal(mixed.targets.at(-1), undefined)
    assert.equal(await (await fetch(mixed.urls.at(-1)!)).text(), '0123456789')
  }
})

test('HTML с другого Мака открывает только указанные в отчёте иллюстрации и данные', async (t) => {
  const wt = await worktree('wt-assets')
  const sessionId = randomUUID()
  const cli = cliFor(sessionId)
  await mkdir(join(wt, 'design'))
  await writeFile(join(wt, 'design', 'one two.png'), PNG)
  await writeFile(join(wt, 'info.json'), '{"check":true}')
  await writeFile(join(wt, 'private.json'), '{}')
  await writeFile(join(wt, '.hidden.png'), PNG)
  await writeFile(join(wt, 'key.txt'), 'private')
  await symlink(join(wt, 'private.json'), join(wt, 'link.json'))
  await writeFile(join(wt, 'report.html'), [
    '<svg><image href="./design/one%20two.png?v=2"/></svg>',
    "<a href='info.json#check'>Данные</a>",
    '<img src=".hidden.png"><a href="key.txt">секрет</a><a href="link.json">ссылка</a>'
  ].join(''))
  await cli(wt, 'start', 'Отчёт')
  await cli(wt, 'deliverable', 'add', 'Сравнение', 'report.html')
  const there = serviceFor()
  t.after(() => there.service.close())
  for (const paired of [true, false]) {
    const here = serviceFor({
      pairedWorkspace: () => paired ? 'repo::/dir' : null,
      remote: (_, input) => there.service.remoteRequest(input)
    })
    t.after(() => here.service.close())
    await here.service.openRemote('atlas', 'atlas', { sessionId, ref: 'D1' })
    const get = (path: string) => fetch(new URL(path, here.urls.at(-1)!))
    assert.equal((await get('report.html')).headers.get('referrer-policy'), 'no-referrer')
    assert.deepEqual(Buffer.from(await (await get('design/one%20two.png?v=2')).arrayBuffer()), PNG)
    assert.deepEqual(await (await get('info.json')).json(), { check: true })
    for (const path of ['private.json', 'key.txt', '.hidden.png', 'link.json', '../info.json', 'design%2F..%2Fprivate.json'])
      assert.equal((await get(path)).status, 404, path)
    await here.service.openRemote('atlas', 'atlas', { sessionId, ref: 'D1', source: true })
    assert.match((await get('report.html')).headers.get('content-type')!, /^text\/plain/)
    assert.equal((await get('info.json')).status, 404)
  }
  await assert.rejects(there.service.remoteRequest({ op: 'stream', sessionId, ref: 'D1/../private.json' }), /Плохой путь/)
  await assert.rejects(there.service.remoteRequest({ op: 'fetch', sessionId, ref: 'D1', asset: '../info.json' }), /Нет такого/)
})

test('после нового запуска старый D1 остаётся собой в открытой вкладке, папке и списке прошлых результатов', async (t) => {
  const wt = await worktree('wt-history')
  const sessionId = randomUUID()
  const cli = cliFor(sessionId)
  await writeFile(join(wt, 'report.html'), '<h1>Первая задача</h1>')
  await writeFile(join(wt, 'removed.md'), 'Удалён из результатов')
  await writeFile(join(wt, 'next.html'), '<h1>Вторая задача</h1>')
  await mkdir(join(wt, 'data'))
  await writeFile(join(wt, 'data', 'stats.json'), '{"ok":true}')
  await cli(wt, 'start', 'Первый отчёт')
  await cli(wt, 'deliverable', 'add', 'Прежний', 'report.html')
  await cli(wt, 'deliverable', 'add', 'Убрать', 'removed.md')
  await cli(wt, 'deliverable', 'remove', 'D2')
  await cli(wt, 'deliverable', 'add', 'Папка', 'data/')
  const there = serviceFor()
  const here = serviceFor({ remote: (_, input) => there.service.remoteRequest(input) })
  t.after(() => Promise.all([there.service.close(), here.service.close()]))
  const first = await there.service.dashboard(sessionId)
  assert.ok('dashboard' in first && first.resultRun)
  assert.equal(first.earlierCount, 0)
  const ref = 'D1@' + first.resultRun
  const stream = (ref: string) => there.service.remoteRequest({ op: 'stream', sessionId, ref }) as Promise<{ url: string }>
  const { url } = await stream('D1')
  await here.service.openRemote('atlas', 'atlas', { sessionId, ref })
  assert.equal(await (await fetch(url)).text(), '<h1>Первая задача</h1>')
  await cli(wt, 'start', 'Второй отчёт')
  await cli(wt, 'deliverable', 'add', 'Текущий', 'next.html')
  const second = await there.service.dashboard(sessionId)
  assert.ok('dashboard' in second && second.resultRun)
  assert.deepEqual(second.dashboard.deliverables.map((item) => item.title), ['Текущий'])
  assert.equal(second.earlierCount, 2)
  const history = await there.service.earlier({ sessionId, resultRun: second.resultRun })
  assert.deepEqual(history.entries.map((entry) => entry.id), ['D3@' + first.resultRun, ref])
  assert.equal(history.entries[1].runTitle, 'Первый отчёт')
  assert.equal(await (await fetch(url)).text(), '<h1>Первая задача</h1>')
  assert.equal(await (await fetch(here.urls.at(-1)!)).text(), '<h1>Первая задача</h1>')
  assert.equal(await (await fetch((await stream(ref)).url)).text(), '<h1>Первая задача</h1>')
  assert.equal(await (await fetch((await stream('D1')).url)).text(), '<h1>Вторая задача</h1>')
  const folder = await there.service.folder({ sessionId, ref: history.entries[0].id })
  const stats = await there.service.preview({ sessionId, ref: folder.entries[0].ref })
  assert.ok(stats.kind === 'text' && stats.text === '{"ok":true}')
  await assert.rejects(there.service.earlier({ sessionId, resultRun: first.resultRun }), /Задача сменилась/)
  await assert.rejects(there.service.earlier({ sessionId, resultRun: second.resultRun, offset: -1 }), /offset/)
  await assert.rejects(stream('D2@' + first.resultRun), /Нет такого/)
  await assert.rejects(stream('D1@111-222'), /Нет такого/)
  await assert.rejects(there.service.fetch({ sessionId: randomUUID(), ref }), /Нет такого/)
})

test('корень прогона сменился: старый относительный путь (от домашней папки) всё равно находится', async () => {
  const wt = await worktree('wt-moved')
  await mkdir(join(HOME, 'Work', 'films'), { recursive: true })
  await writeFile(join(HOME, 'Work', 'films', 'wave.png'), PNG)
  const session = randomUUID()
  const cli = cliFor(session)
  await cli(wt, 'start', 'Корень сменился')
  // Так путь выглядит в прогоне, который агент начал в домашней папке, а потом ушёл в репозиторий.
  await cli(wt, 'deliverable', 'add', 'Фильмы', 'Work/films/')
  const { service } = serviceFor({ chat: null })
  assert.deepEqual((await service.folder({ sessionId: session, ref: 'D1' })).entries.map((entry) => entry.name), ['wave.png'])
  assert.equal((await service.preview({ sessionId: session, ref: 'D1/wave.png' })).kind, 'image')
})

test('субагент в своей рабочей копии: пути считаются от корня прогона, а его файлы открываются', async () => {
  const main = await worktree('wt-main')
  const sub = join(main, '.claude', 'worktrees', 'agent-1')
  await mkdir(join(sub, '.git'), { recursive: true })
  await writeFile(join(sub, 'shot.png'), PNG)
  await writeFile(join(main, 'main.png'), PNG)
  const elsewhere = await worktree('wt-sub-elsewhere')
  await writeFile(join(elsewhere, 'far.png'), PNG)
  assert.ok(isSubagentCheckout(sub))
  assert.equal(chooseRoot(main, sub), main)
  assert.equal(chooseRoot(null, sub), sub)

  const session = randomUUID()
  const cli = cliFor(session)
  await cli(main, 'start', 'Субагенты')
  await cli(main, 'deliverable', 'add', 'Главный', 'main.png')
  await cli(sub, 'deliverable', 'add', 'Субагент', 'shot.png')
  await cli(elsewhere, 'deliverable', 'add', 'Другая копия', 'far.png')

  const read = await readProgress(session, new Date())
  assert.equal(read.root, main, 'корень прогона не переезжает в копию субагента')
  assert.deepEqual(
    read.dashboard.deliverables.map((entry) => entry.path).reverse(),
    ['main.png', '.claude/worktrees/agent-1/shot.png', join(elsewhere, 'far.png')]
  )
  // Читать можно из копий субагентов, но не из любой папки, откуда однажды записали.
  assert.ok(read.roots.includes(sub))
  assert.ok(!read.roots.includes(elsewhere))
  const { service } = serviceFor({ chat: null })
  for (const ref of ['D1', 'D2', 'D3']) assert.equal((await service.preview({ sessionId: session, ref })).kind, 'image', ref)
})

test('папка для сохранения прогонов задаётся из панели и пишется в git config репозитория', async (t) => {
  const repo = await realpath(await mkdtemp(join(HOME, 'repo-')))
  const init = await git(repo, ['init', '-q'])
  if (init.code !== 0) return t.skip('нет git')
  const session = randomUUID()
  const cli = cliFor(session)
  await cli(repo, 'start', 'Сохранение')
  const { service } = serviceFor({ chat: null })
  assert.deepEqual(await service.saveRunsInfo({ sessionId: session }), { root: repo, git: true, folder: null })
  await assert.rejects(service.setSaveRuns({ sessionId: session, folder: '../наружу' }), /внутри репозитория/)
  assert.deepEqual(await service.setSaveRuns({ sessionId: session, folder: 'docs/progress/' }), { root: repo, git: true, folder: 'docs/progress' })
  assert.equal((await git(repo, ['config', '--get', 'orca-progress.saveRuns'])).stdout.trim(), 'docs/progress')
  // Следующее событие сохраняет прогон в эту папку.
  await cli(repo, 'activity', 'add', 'Проверка сохранения')
  const saved = await import('node:fs/promises').then((fs) => fs.readdir(join(repo, 'docs', 'progress')))
  assert.equal(saved.length, 1)
  assert.deepEqual(await service.setSaveRuns({ sessionId: session, folder: null }), { root: repo, git: true, folder: null })
})

test('щелчок по значку ведёт к самому старому вопросу: сначала чат в фокусе', async () => {
  const wt = await worktree('wt-q')
  const a = randomUUID()
  const b = randomUUID()
  let clock = Date.parse('2026-12-06T10:00:00Z')
  const run = async (session: string, ...argv: string[]) => {
    const out: string[] = []
    assert.equal(await runCli(argv, { sessionId: session, cwd: wt, now: () => new Date((clock += 60_000)), out: (line: string) => out.push(line) }), 0, out.join('\n'))
  }
  await run(a, 'start', 'A')
  await run(b, 'start', 'B')
  await run(b, 'question', 'ask', 'Раньше', 'Вопрос B?', '--option', 'A=Да', '--option', 'B=Нет', '--recommend', 'A')
  await run(a, 'question', 'ask', 'Позже', 'Вопрос A?', '--option', 'A=Да', '--option', 'B=Нет', '--recommend', 'A')
  const { service } = serviceFor({ chat: null })
  assert.deepEqual(await service.firstQuestion(a), { sessionId: a, hostId: null, questionId: 'Q1' })
  assert.deepEqual(await service.firstQuestion(null), { sessionId: b, hostId: null, questionId: 'Q1' })
})

test('вопросы закрытого чата значок не считает — ни свои, ни с другого Мака', async () => {
  const wt = await worktree('wt-gone')
  const open = randomUUID()
  const gone = randomUUID()
  let clock = Date.parse('2026-12-06T09:00:00Z')
  const run = async (session: string, ...argv: string[]) => {
    const out: string[] = []
    assert.equal(await runCli(argv, { sessionId: session, cwd: wt, now: () => new Date((clock += 60_000)), out: (line: string) => out.push(line) }), 0, out.join('\n'))
  }
  await run(gone, 'start', 'Старый прогон')
  await run(gone, 'question', 'ask', 'Старый', 'Вопрос?', '--option', 'A=Да', '--option', 'B=Нет', '--recommend', 'A')
  await run(open, 'start', 'Живой прогон')
  await run(open, 'question', 'ask', 'Новый', 'Вопрос?', '--option', 'A=Да', '--option', 'B=Нет', '--recommend', 'A')
  const summary = (sessionId: string, chatState: string | null, questions: number) =>
    ({ sessionId, chatState, openQuestions: questions, questions: Array.from({ length: questions }, (_, i) => ({ id: `Q${i + 1}`, text: '?' })) }) as never
  const make = (known: boolean, remoteKnown: boolean) =>
    new ProgressService({
      home: HOME,
      chat: (sessionId) => (sessionId === open ? { ...CHAT(null), sessionId } : null),
      chatsKnown: () => known,
      answerChats: { probe: async () => ({ state: 'idle' }) as never, send: async () => {} },
      whenWorking: async () => 'now',
      remote: async () => ({ runs: [summary('old', null, 3), summary('live', 'done', 1)], ...(remoteKnown ? { chatsKnown: true } : {}) }),
      hosts: async () => [{ id: 'delta', label: 'Delta', environment: 'delta-env' }],
      openFile: async () => {},
      openUrl: async () => {}
    })
  // Список чатов прочитан: старый вопрос закрытого чата пропускается, хотя он раньше.
  const known = make(true, true)
  assert.deepEqual(await known.firstQuestion(null), { sessionId: open, hostId: null, questionId: 'Q1' })
  assert.equal((await known.pill(null)).pill?.label, '1 вопрос')
  assert.deepEqual((await known.remoteAttention(true)).hosts, [{ id: 'delta', label: 'Delta', questions: 1 }])
  assert.equal((await known.remoteAttention(true)).first?.sessionId, 'live')
  // Список ещё не прочитан (или тот Мак со старой версией) — считается всё, как раньше.
  const unknown = make(false, false)
  assert.equal((await unknown.firstQuestion(null))?.sessionId === open, false)
  assert.deepEqual((await unknown.remoteAttention(true)).hosts, [{ id: 'delta', label: 'Delta', questions: 4 }])
  // Тот Мак отвечает, что знает свои чаты.
  assert.deepEqual(await known.remoteRequest({ op: 'runs' }).then((reply) => (reply as { chatsKnown: boolean }).chatsKnown), true)
})
