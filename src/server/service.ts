import { tr, language } from '../shared/i18n.ts'
// Всё, что воркер отвечает панели и другим Макам (перенос P/server/dashboard.ts, runs.ts и index.ts
// в части обработчиков). Мост к Orca передаётся снаружи, так что тесты подставляют подделки.
import { createHash } from 'node:crypto'
import { open as openHandle, readdir, realpath, readFile, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { parseAnswer, type SendResult } from '../shared/answers.ts'
import { deliverableAttachment, entryRef, findAttachment, imageMimeType, isFolder, splitRef, textFormat } from '../shared/attachments.ts'
import { hasSource, linkTarget, markdownImageSources, markdownTargets, openWay, type OpenWay, safeInner } from '../shared/opening.ts'
import { hasTicketsAndAllSettled, type Dashboard } from '../shared/dashboard.ts'
import { type Attention, pillFor, type Pill } from '../shared/ru.ts'
import { type RunSummary, summarizeRun } from '../shared/runs.ts'
import { AnswerQueue, type AnswerChats, withAnswers } from './answers.ts'
import { inGitFolder, inUserFolders, isSessionId, outside } from './paths.ts'
import { worktreePath } from './remote.ts'
import { markPanelOpened, progressChats, readProgress } from './progress-file.ts'
import { checkFolder, historyFolder, inGitRepo, setHistoryFolder } from './store.ts'
import { imageThumbnail } from './system.ts'
import { type Chunk, isStreamUrl, RemoteStream, STREAM_CHUNK, type StreamSource } from './stream.ts'

// The CLI permits remote worker requests only to development folders.
export const REMOTE_PLUGIN_KEY = 'local.progress'
export const REMOTE_REQUEST = 'progress.snapshot'
// Ответ панели и другому Маку Orca пропускает не больше 1 МиБ (вместе с обёрткой) — держим запас.
export const REPLY_MAX = 900 * 1024
// Картинка превью: в base64 она на треть больше и должна влезть в ответ.
export const IMAGE_PREVIEW_MAX = 640 * 1024
export const TEXT_PREVIEW_MAX = 256 * 1024
export const FOLDER_MAX = 300

export type PreviewReply = { kind: 'image'; dataUrl: string } | { kind: 'text'; text: string; truncated: boolean; markdown: boolean; images?: Record<string, string> }
export type FolderReply = { entries: { ref: string; name: string; folder: boolean }[]; truncated: boolean }
// path — настоящий путь файла на том Маке (для редактора Orca в пространстве того Мака; старые версии
// его не шлют). mtimeMs: чтобы заметить файл, переписанный между кусками без смены размера.
export type FetchReply = { name: string; size: number; mtimeMs?: number; offset: number; base64: string; path?: string }
export type Opened = { opened: 'tab' | 'editor' | 'finder'; note?: string }
export type SaveRunsInfo = { root: string | null; git: boolean; folder: string | null }

const FOLDER_ERRORS: Record<string, string> = {
  get 'Choose a folder'() { return tr('Напишите папку') },
  get 'Choose a folder inside the repo'() { return tr('Папка должна быть внутри репозитория') },
  get 'Choose a folder outside .git'() { return tr('Папка не может быть внутри .git') }
}

// Путь для editor.open: Orca принимает только путь внутри пространства, относительный, без «..».
export function workspaceRelative(root: string, path: string): string | null {
  const inside = relative(root, path)
  if (!inside || outside(inside)) return null
  const parts = inside.split(/[\\/]/)
  return parts.every((part) => part !== '..') && parts.some((part) => part !== '' && part !== '.') ? inside : null
}

export type ChatInfo = {
  sessionId: string
  title: string
  state: string
  workspaceId: string | null
  workspaceName: string | null
  agent: string
  // Чем закончился последний ход агента (failure — ошибкой), если Orca это знает.
  lastOutcome?: string | null
}

export type HostInfo = { id: string; label: string; environment: string | null }

export type ServiceDeps = {
  home?: string
  now?: () => Date
  // Чаты этого Мака, как их сейчас знает воркер (кеш `orca agent list`).
  chat(sessionId: string): ChatInfo | null
  // Список чатов уже прочитан: тогда чата нет в списке — он закрыт или удалён; необязательно.
  chatsKnown?(): boolean
  // Ответы: состояние чата и отправка (мост).
  answerChats: AnswerChats
  whenWorking(): Promise<'queue' | 'now'>
  // Запрос к плагину Прогресса на другом Маке.
  remote(environment: string, input: unknown): Promise<unknown>
  hosts(): Promise<HostInfo[]>
  // Открыть файл: в редакторе Orca (текст; path — относительно пространства workspaceId), вкладкой
  // браузера Orca (страница, PDF, видео, картинка, папка; path абсолютный); показать в Finder.
  openFile(target: { path: string; workspaceId: string | null; how: 'editor' | 'tab' | 'reveal' }): Promise<void>
  // Удалённая вкладка и адрес потока должны принадлежать одному Маку.
  pairedWorkspace?(environment: string): string | null
  openUrl(url: string, target?: { environment: string; workspaceId: string }): Promise<void>
  // Пространство Orca на другом Маке, где лежит его файл: id и путь внутри (для редактора Orca); необязательно.
  remoteWorkspace?(hostId: string, path: string): Promise<{ workspaceId: string; path: string } | null>
  // Папка пространства Orca (для пути в редакторе), если id пространства её не содержит; необязательно.
  workspaceRoot?(workspaceId: string): Promise<string | null>
  // Чем закончился последний ход чата (для пометки об ошибке у агента тикета); необязательно.
  chatOutcome?(sessionId: string): Promise<string | null>
}

export type DashboardReply =
  | { unchanged: true; version: string }
  | {
      version: string
      sessionId: string
      hostId: string | null
      chat: ChatInfo | null
      configured: boolean
      dashboard: Dashboard
      resultRun?: string
      earlierCount?: number
      panelOpened: boolean
      file: string
      root: string | null
    }

// Куда вести панель по щелчку по значку: вопрос чата (hostId null — этот Мак).
export type Goto = { sessionId: string; hostId: string | null; questionId: string }

// chatsKnown: тот Мак уже прочитал свои чаты, и chatState null у прогона значит «чат закрыт» (старые версии
// плагина этого не сообщают).
export type HostRuns = { id: string; label: string; local: boolean; status: 'online' | 'missing' | 'offline'; error?: string; runs: RunSummary[]; chatsKnown?: boolean }

const versions = new WeakMap<Dashboard, { key: string; version: string }>()

export class InvalidInput extends Error {
  code = 'invalid_params'
}
export class Refused extends Error {
  code = 'not_permitted'
}

const text = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined)

function sessionOf(input: Record<string, unknown>): string {
  if (!isSessionId(input.sessionId)) throw new InvalidInput(tr('sessionId: id чата Orca'))
  return input.sessionId
}

export class ProgressService {
  readonly answers: AnswerQueue
  private readonly deps: ServiceDeps
  private remoteRuns = new Map<string, { at: number; value: HostRuns }>()
  // Файлы других Маков — потоком во вкладку Orca (сервер поднимается при первом открытии).
  private readonly stream = new RemoteStream({
    chunk: (source, inner, offset, length) => this.readChunk(source, inner, offset, length),
    list: async (source, inner) => {
      const request = { sessionId: source.sessionId, ref: inner ? `${source.ref}/${inner}` : source.ref }
      if (!source.environment) return this.folder(request)
      const reply = (await this.deps.remote(source.environment, { op: 'folder', ...request })) as Partial<FolderReply> | null
      if (!Array.isArray(reply?.entries)) throw new Refused(tr('«Прогресс» на том Маке старой версии и не показывает папки. Обновите его там.'))
      return { entries: reply.entries, truncated: reply.truncated === true }
    }
  })

  constructor(deps: ServiceDeps) {
    this.deps = deps
    this.answers = new AnswerQueue(deps.answerChats, deps.whenWorking, deps.home)
  }

  // Закрыть сервер потоков (тесты; воркер живёт до выхода процесса).
  close(): Promise<void> {
    return this.stream.close()
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date()
  }

  // Дашборд чата этого Мака. С `since` и без перемен — только «не изменилось».
  async dashboard(sessionId: string, since?: string): Promise<DashboardReply> {
    const { file, mtimeMs: _mtime, results, ...result } = await readProgress(sessionId, this.now(), this.deps.home)
    const known = this.deps.chat(sessionId)
    const outcome = known && known.state !== 'working' && this.deps.chatOutcome ? await this.deps.chatOutcome(sessionId).catch(() => null) : null
    const chat = known ? { ...known, lastOutcome: outcome } : null
    const answered = withAnswers(result.dashboard, sessionId, this.answers)
    const resultRun = results?.run
    const earlierCount = results?.earlier.size ?? 0
    const key = JSON.stringify([result.panelOpened, file, answered.key, chat, resultRun, earlierCount])
    let cached = versions.get(result.dashboard)
    if (!cached || cached.key !== key) {
      cached = { key, version: createHash('sha1').update(JSON.stringify(result) + key).digest('base64url') }
      versions.set(result.dashboard, cached)
    }
    const { version } = cached
    if (since === version) return { unchanged: true, version }
    return { version, sessionId, hostId: null, chat, configured: result.configured, dashboard: answered.dashboard, panelOpened: result.panelOpened, file, root: result.root, resultRun, earlierCount }
  }

  // Список прежних результатов запрашивается отдельно, без истории сообщений и статусов.
  async earlier(input: Record<string, unknown>) {
    const { results } = await readProgress(sessionOf(input), this.now(), this.deps.home)
    if (!results || input.resultRun !== results.run) throw new Refused(tr('Задача сменилась. Откройте список ещё раз.'))
    const offset = input.offset ?? 0
    if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) throw new InvalidInput('offset')
    const entries = [...results.earlier.values()].reverse().slice(offset, offset + 10)
    while (entries.length && jsonBytes(entries) > REPLY_MAX) entries.pop()
    if (!entries.length && offset < results.earlier.size) throw new Refused(tr('Описание результата слишком большое'))
    return { entries, total: results.earlier.size }
  }

  private chatsKnown(): boolean {
    return this.deps.chatsKnown?.() === true
  }

  // Чат закрыт или удалён: его вопросы и застрявшие тикеты значок не считает, щелчок к ним не ведёт.
  private chatGone(sessionId: string): boolean {
    return this.chatsKnown() && !this.deps.chat(sessionId)
  }

  // Сводка всех прогонов этого Мака для экрана «Все Маки».
  async localRuns(): Promise<RunSummary[]> {
    const runs: RunSummary[] = []
    for (const sessionId of await progressChats(this.deps.home)) {
      try {
        const { dashboard, root } = await readProgress(sessionId, this.now(), this.deps.home)
        const chat = this.deps.chat(sessionId)
        const summary = summarizeRun(
          { sessionId, title: chat?.title || null, workspaceName: chat?.workspaceName ?? null, state: chat?.state ?? null, directory: root },
          withAnswers(dashboard, sessionId, this.answers).dashboard
        )
        if (summary) runs.push(summary)
      } catch {
        // Нечитаемый прогон не мешает остальным.
      }
    }
    return runs
  }

  // Этот Мак и парные: у каждого свои прогоны. Парные — через плагин на той стороне (кеш 20 с).
  async allRuns(force = false): Promise<HostRuns[]> {
    const hosts = await this.deps.hosts().catch(() => [{ id: 'local', label: tr('Этот Mac'), environment: null }])
    return Promise.all(
      hosts.map(async (host): Promise<HostRuns> => {
        if (!host.environment) return { id: host.id, label: host.label, local: true, status: 'online', runs: await this.localRuns(), chatsKnown: this.chatsKnown() }
        const cached = this.remoteRuns.get(host.id)
        if (!force && cached && Date.now() - cached.at < 20_000) return cached.value
        let value: HostRuns
        try {
          const reply = (await this.deps.remote(host.environment, { op: 'runs' })) as { runs?: RunSummary[]; chatsKnown?: unknown }
          value = { id: host.id, label: host.label, local: false, status: 'online', runs: Array.isArray(reply?.runs) ? reply.runs : [], chatsKnown: reply?.chatsKnown === true }
        } catch (failure) {
          const message = failure instanceof Error ? failure.message : String(failure)
          const missing = /not.*(loaded|found|installed)|unknown|no such|plugin/i.test(message)
          value = { id: host.id, label: host.label, local: false, status: missing ? 'missing' : 'offline', error: message, runs: [] }
        }
        this.remoteRuns.set(host.id, { at: Date.now(), value })
        return value
      })
    )
  }

  // Какой Мак держит чат с этим id (по последнему списку прогонов); null — этот Мак или неизвестно.
  hostOfRemoteChat(sessionId: string): string | null {
    for (const [id, { value }] of this.remoteRuns) if (value.runs.some((run) => run.sessionId === sessionId)) return id
    return null
  }

  async send(input: Record<string, unknown>): Promise<SendResult> {
    const sessionId = sessionOf(input)
    const answer = parseAnswer(input.answer)
    if (!answer || !text(input.questionId) || !text(input.askedAt)) throw new InvalidInput('answer, questionId, askedAt')
    return this.answers.send({ sessionId, questionId: input.questionId as string, askedAt: input.askedAt as string }, answer, input.now === true)
  }

  async cancel(input: Record<string, unknown>): Promise<void> {
    const sessionId = sessionOf(input)
    if (!text(input.questionId) || !text(input.askedAt)) throw new InvalidInput('questionId, askedAt')
    await this.answers.cancel({ sessionId, questionId: input.questionId as string, askedAt: input.askedAt as string })
  }

  async panelOpened(sessionId: string): Promise<void> {
    await markPanelOpened(sessionId, this.deps.home)
  }

  // Где лежит вложение (настоящий путь, без ссылок наружу), или отказ. ref — вложение прогона («D3»,
  // «Q7.2», «T03.source») и, для папки, путь внутри неё («D3/sub/a.png»); href — относительная ссылка
  // из Markdown-файла. Открыть и показать превью можно файл из папок, где работали агенты этого чата
  // (корень прогона и рабочие копии субагентов), свой файл из временной папки агента и свой файл в
  // домашней папке вне скрытых папок и ~/Library; показать в Finder — любой, кроме .git.
  private async locate(sessionId: string, ref: string, purpose: 'read' | 'reveal' = 'read', href?: string): Promise<{ path: string; folder: boolean; root: string; stableRef: string }> {
    const { dashboard, root, roots, results } = await readProgress(sessionId, this.now(), this.deps.home)
    const { base, inner } = splitRef(ref)
    const scoped = /^(D\d+)@(\d+-\d+)$/.exec(base)
    const older = scoped && scoped[2] !== results?.run
    const archived = older ? results?.earlier.get(base) : undefined
    const attachment = archived ? deliverableAttachment(archived) : older ? null : findAttachment(dashboard, scoped?.[1] ?? base)
    if (!attachment?.path) throw new InvalidInput(tr('Нет такого файла в прогоне'))
    const stableRef = results?.run && /^D\d+$/.test(base) ? `${base}@${results.run}${inner ? '/' + inner : ''}` : ref
    if (!root) throw new Refused(tr('Неизвестна папка проекта этого чата'))
    if (inner && !safeInner(inner)) throw new InvalidInput(tr('Плохой путь внутри папки'))
    let full = isAbsolute(attachment.path) ? attachment.path : await this.relativeTarget(attachment.path, [root, ...roots])
    if (inner) {
      // Ссылка на файл за пределами папки не входит в выданный для этой папки адрес.
      const baseDir = await realpath(full).catch(() => null)
      const child = await realpath(join(full, inner)).catch(() => null)
      if (!baseDir || !child) throw new Refused(tr('Файла нет на диске'))
      if (outside(relative(baseDir, child))) throw new Refused(tr('Ссылка ведёт вне папки результата'))
      full = child
    }
    const areas = (await Promise.all([root, ...roots].map((dir) => realpath(dir).catch(() => null)))).filter((dir): dir is string => dir !== null)
    const check = async (path: string, why: 'read' | 'reveal'): Promise<string> => {
      const real = await realpath(path).catch(() => null)
      if (!real) throw new Refused(tr('Файла нет на диске'))
      const area = areas.find((dir) => !outside(relative(dir, real)))
      // Агент выбирает пути сам; репозиторий, который он читал, мог подсунуть путь к ключам SSH.
      if (inGitFolder(area ? relative(area, real) : real)) throw new Refused(tr('Файл из папки .git — Прогресс его не открывает'))
      if (!area && why === 'read' && !(await this.inAgentScratch(real)) && !(await this.inUserFiles(real)))
        throw new Refused(tr('Файл вне папки проекта и вне ваших обычных папок — Прогресс его не открывает. Его можно показать в Finder.'))
      return real
    }
    if (href === undefined) {
      const real = await check(full, purpose)
      const directory = (await stat(real)).isDirectory()
      return { path: real, folder: directory || (!inner && isFolder(attachment)), root: areas[0] ?? root, stableRef }
    }
    // Ссылка из Markdown-файла: только та, что правда есть в этом файле (тем же разбором, что у превью),
    // и только относительная — иначе запрос с любым href читал бы любой файл в папке проекта.
    const source = await check(full, 'read')
    if (textFormat(source) !== 'markdown' || (await stat(source)).isDirectory()) throw new Refused(tr('Ссылки открываются только из Markdown-файла'))
    const body = (await readHead(source, TEXT_PREVIEW_MAX)).toString('utf8')
    if (!markdownTargets(body).some((entry) => entry.href === href)) throw new Refused(tr('В этом файле нет такой ссылки'))
    const target = linkTarget(href)
    if (!target) throw new InvalidInput(tr('Это не ссылка на файл'))
    const real = await check(resolve(dirname(source), target), purpose)
    return { path: real, folder: (await stat(real)).isDirectory(), root: areas[0] ?? root, stableRef }
  }

  // Относительный путь вложения записан от корня прогона на тот момент. Корень меняется (агент начал в
  // домашней папке, потом перешёл в репозиторий), и старые пути от нового корня ведут в пустоту: тогда
  // ищем от других корней прогона и от домашней папки. Ничего не нашлось — путь от корня (и «Файла нет»).
  private async relativeTarget(path: string, roots: string[]): Promise<string> {
    for (const dir of [...roots, this.deps.home ?? homedir()]) {
      const candidate = resolve(dir, path)
      if (await stat(candidate).then(() => true, () => false)) return candidate
    }
    return resolve(roots[0], path)
  }

  // Скриншоты и отчёты агенты часто кладут вне проекта: Claude Code и Codex — во временную папку,
  // Orca — в chat-scratch. Такой файл открывается, если он принадлежит этому пользователю.
  private async inAgentScratch(real: string): Promise<boolean> {
    const home = this.deps.home ?? homedir()
    const candidates = [tmpdir(), '/tmp', join(home, 'Library', 'Application Support', 'orca', 'chat-scratch')]
    const roots = await Promise.all(candidates.map((dir) => realpath(dir).catch(() => null)))
    if (!roots.some((dir) => dir !== null && !outside(relative(dir, real)))) return false
    const uid = process.getuid?.()
    return uid === undefined || (await stat(real)).uid === uid
  }

  // Результаты, которые агент кладёт рядом с проектом (Загрузки, соседняя рабочая папка), открываются
  // и с других Маков, где Finder не поможет: свой файл в домашней папке вне скрытых папок и ~/Library.
  private async inUserFiles(real: string): Promise<boolean> {
    const home = await realpath(this.deps.home ?? homedir()).catch(() => null)
    if (!home || !inUserFolders(home, real)) return false
    const uid = process.getuid?.()
    return uid === undefined || (await stat(real)).uid === uid
  }

  // Открыть внутри Orca: страницу, PDF, видео, звук и картинку — вкладкой браузера Orca, текст и код —
  // в редакторе Orca (нет такого пространства — вкладкой браузера), папку — вкладкой со списком файлов,
  // прочее — показать в Finder, ничего не запуская. source — HTML и SVG как код.
  async open(input: Record<string, unknown>): Promise<Opened> {
    const sessionId = sessionOf(input)
    const ref = text(input.ref)
    if (!ref) throw new InvalidInput('ref')
    const reveal = input.reveal === true
    const { path, folder } = await this.locate(sessionId, ref, reveal ? 'reveal' : 'read', typeof input.href === 'string' ? input.href : undefined)
    const workspaceId = this.deps.chat(sessionId)?.workspaceId ?? null
    if (reveal) {
      await this.deps.openFile({ path, workspaceId, how: 'reveal' })
      return { opened: 'finder' }
    }
    return this.openPath(path, workspaceId, openWay(path, { folder, source: input.source === true }))
  }

  // Путь файла внутри пространства чата — для редактора Orca; вне пространства — null.
  private async inWorkspace(path: string, workspaceId: string | null): Promise<string | null> {
    if (!workspaceId) return null
    const root = worktreePath(workspaceId) ?? (await this.deps.workspaceRoot?.(workspaceId).catch(() => null)) ?? null
    if (!root) return null
    return workspaceRelative(await realpath(root).catch(() => root), path)
  }

  private async openPath(path: string, workspaceId: string | null, way: OpenWay): Promise<Opened> {
    if (way === 'editor') {
      // Код и текст — только редактором Orca. Вкладка браузера тут не годится: страница запустила бы
      // свои скрипты вместо показа кода, а .ts или .json браузер скачал бы.
      const inside = await this.inWorkspace(path, workspaceId)
      let note = tr('Файл вне пространства чата, редактор Orca его не откроет — показал в Finder')
      if (inside && workspaceId) {
        try {
          await this.deps.openFile({ path: inside, workspaceId, how: 'editor' })
          return { opened: 'editor' }
        } catch {
          note = tr('Редактор Orca не открыл файл — показал его в Finder')
        }
      }
      await this.deps.openFile({ path, workspaceId: null, how: 'reveal' })
      return { opened: 'finder', note }
    }
    if (way !== 'finder') {
      try {
        await this.deps.openFile({ path, workspaceId, how: 'tab' })
        return { opened: 'tab' }
      } catch {
        // Orca не открыла вкладку (нет окна) — хотя бы показать файл в Finder.
      }
    }
    await this.deps.openFile({ path, workspaceId: null, how: 'reveal' })
    return { opened: 'finder' }
  }

  // Картинка (data URL) или начало текстового файла — для превью скриншота и «Описания» тикета. У
  // Markdown — ещё его картинки по относительным путям, чтобы превью их показало.
  async preview(input: Record<string, unknown>): Promise<PreviewReply> {
    const sessionId = sessionOf(input)
    const ref = text(input.ref)
    if (!ref) throw new InvalidInput('ref')
    const { path, folder } = await this.locate(sessionId, ref)
    if (folder) throw new Refused(tr('Это папка'))
    // source: код страницы или SVG текстом (копия с другого Мака не открывается в редакторе).
    const source = input.source === true && hasSource(path)
    const mime = imageMimeType(path)
    const info = await stat(path)
    if (!info.isFile()) throw new Refused(tr('Можно открыть только обычный файл'))
    const size = info.size
    if (mime && !/svg/.test(mime) && !source) {
      if (size > IMAGE_PREVIEW_MAX) {
        const thumb = await imageThumbnail(path, IMAGE_PREVIEW_MAX)
        if (!thumb) throw new Refused(tr('Картинка не помещается в превью. Откройте её во весь экран.'))
        return { kind: 'image', dataUrl: `data:image/jpeg;base64,${thumb.toString('base64')}` }
      }
      return { kind: 'image', dataUrl: `data:${mime};base64,${(await readFile(path)).toString('base64')}` }
    }
    const format = source ? 'text' : textFormat(path)
    if (!format) throw new Refused(tr('Превью только для картинок и текста'))
    const head = await readHead(path, TEXT_PREVIEW_MAX)
    let body = head.toString('utf8')
    // Текст с кавычками и переносами в JSON растёт: укорачиваем, пока ответ не влезет.
    while (body.length && jsonBytes(body) > REPLY_MAX - 4096) body = body.slice(0, Math.floor(body.length * 0.75))
    const reply: PreviewReply = { kind: 'text', text: body, truncated: size > Buffer.byteLength(body), markdown: format === 'markdown' }
    if (format === 'markdown') {
      // Картинки — пока весь ответ (текст и base64) не больше REPLY_MAX; остальные останутся подписями.
      const images: Record<string, string> = {}
      let used = jsonBytes(reply)
      for (const src of markdownImageSources(body)) {
        try {
          const image = await this.locate(sessionId, ref, 'read', src)
          const type = imageMimeType(image.path)
          if (image.folder || !type) continue
          const bytes = (await stat(image.path)).size
          const cost = Math.ceil(bytes / 3) * 4 + `data:${type};base64,`.length + jsonBytes(src) + 8
          if (bytes > IMAGE_PREVIEW_MAX || used + cost > REPLY_MAX) continue
          used += cost
          images[src] = `data:${type};base64,${(await readFile(image.path)).toString('base64')}`
        } catch {
          // Картинки нет или она вне разрешённых папок — в превью останется её подпись.
        }
      }
      if (Object.keys(images).length) reply.images = images
    }
    return reply
  }

  // Файлы папки-вложения для экрана папки в панели: папки сверху, по имени; без .git.
  async folder(input: Record<string, unknown>): Promise<FolderReply> {
    const sessionId = sessionOf(input)
    const ref = text(input.ref)
    if (!ref) throw new InvalidInput('ref')
    const { path, folder } = await this.locate(sessionId, ref)
    if (!folder) throw new Refused(tr('Это не папка'))
    const listed = await readdir(path, { withFileTypes: true })
    const entries = (
      await Promise.all(
        listed
          .filter((entry) => entry.name !== '.git' && entry.name !== '.DS_Store')
          .slice(0, FOLDER_MAX * 4)
          .map(async (entry) => ({
            name: entry.name,
            // Ссылка на папку — тоже папка (stat идёт по ссылке).
            folder: entry.isDirectory() || (entry.isSymbolicLink() && (await stat(join(path, entry.name)).then((info) => info.isDirectory()).catch(() => false)))
          }))
      )
    ).sort((a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name, language(), { numeric: true }))
    const shown = entries.slice(0, FOLDER_MAX)
    return { entries: shown.map((entry) => ({ ref: entryRef(ref, entry.name), name: entry.name, folder: entry.folder })), truncated: entries.length > shown.length }
  }

  // Кусок файла — для другого Мака, который показывает файл потоком: offset и length (не больше
  // STREAM_CHUNK), в ответе — полный размер и время изменения, чтобы тот Мак сверял куски между собой.
  async fetch(input: Record<string, unknown>): Promise<FetchReply> {
    const { bytes, ...info } = await this.localChunk(input)
    return { ...info, base64: bytes.toString('base64') }
  }

  private async localChunk(input: Record<string, unknown>): Promise<Chunk> {
    const sessionId = sessionOf(input)
    const ref = text(input.ref)
    if (!ref) throw new InvalidInput('ref')
    const offset = input.offset === undefined ? 0 : Number(input.offset)
    const length = input.length === undefined ? STREAM_CHUNK : Number(input.length)
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 1) throw new InvalidInput('offset, length')
    const { path: file, folder } = await this.locate(sessionId, ref, 'read', typeof input.href === 'string' ? input.href : undefined)
    if (folder) throw new Refused(tr('Это папка: её файлы открываются по одному'))
    const path = input.asset === undefined ? file : await reportAsset(file, input.asset)
    const info = await stat(path)
    if (!info.isFile()) throw new Refused(tr('Можно открыть только обычный файл'))
    const size = info.size
    const piece = offset >= size ? Buffer.alloc(0) : await readHead(path, Math.min(length, STREAM_CHUNK), offset)
    return { name: basename(path), size, mtimeMs: info.mtimeMs, offset, bytes: piece, path }
  }

  private async readChunk(source: StreamSource, inner: string | null, offset: number, length: number): Promise<Chunk> {
    const request = {
      op: 'fetch',
      sessionId: source.sessionId,
      ref: inner && source.folder ? `${source.ref}/${inner}` : source.ref,
      ...(source.href !== undefined ? { href: source.href } : {}),
      ...(inner && !source.folder ? { asset: inner } : {}),
      offset,
      length
    }
    if (!source.environment) return this.localChunk(request)
    const reply = (await this.deps.remote(source.environment, request)) as Partial<FetchReply> | null
    if (!reply || typeof reply.base64 !== 'string' || typeof reply.name !== 'string' || typeof reply.size !== 'number' || typeof reply.offset !== 'number')
      throw new Refused(tr('«Прогресс» на том Маке старой версии и не отдаёт файлы. Обновите его там.'))
    // Старый fetch не знает asset и вместо картинки возвращает саму страницу.
    if (inner && !source.folder && reply.name !== basename(inner)) throw new Refused(tr('Нет такого вложения в отчёте'))
    return {
      name: reply.name,
      size: reply.size,
      ...(typeof reply.mtimeMs === 'number' ? { mtimeMs: reply.mtimeMs } : {}),
      offset: reply.offset,
      bytes: Buffer.from(reply.base64, 'base64'),
      ...(typeof reply.path === 'string' ? { path: reply.path } : {})
    }
  }

  // Выдача ссылки не открывает вкладку. Путь и тип определяет только владелец вложения.
  private async streamHere(input: Record<string, unknown>): Promise<{ url: string }> {
    const sessionId = sessionOf(input)
    const ref = text(input.ref)
    if (!ref) throw new InvalidInput('ref')
    const href = typeof input.href === 'string' ? input.href : undefined
    const { path, folder, stableRef } = await this.locate(sessionId, ref, 'read', href)
    const asText = openWay(path, { folder, source: input.asText === true }) === 'editor'
    const source = { environment: null, sessionId, ref: stableRef, href, folder, asText }
    return { url: await this.stream.url(source, basename(path)) }
  }

  private async openStream(source: StreamSource & { environment: string }, name: string): Promise<void> {
    const { environment, sessionId, ref, href, asText } = source
    const workspaceId = this.deps.pairedWorkspace?.(environment)
    if (workspaceId) {
      const reply = await this.deps.remote(environment, { op: 'stream', sessionId, ref, href, asText }) as { url?: unknown } | null
      // Старый плагин на неизвестную операцию возвращает список прогонов.
      if (isStreamUrl(reply?.url, name, source.folder)) {
        try {
          await this.deps.openUrl(reply.url, { environment, workspaceId })
          return
        } catch (error) {
          // Если рабочую папку закрыли, остаётся локальная вкладка. При таймауте вкладка
          // могла уже открыться, в этом случае не создаём вторую.
          const code = (error as { code?: string } | null)?.code
          if (code !== 'invalid_argument' && code !== 'worktree_not_found' && code !== 'browser_unavailable') throw error
        }
      }
    }
    await this.deps.openUrl(await this.stream.url(source, name))
  }

  // Открываем только проверенные вложения прогона, включая ссылки из отчётов.
  async openRemote(hostId: string, environment: string, input: Record<string, unknown>): Promise<Opened> {
    const sessionId = sessionOf(input)
    const ref = text(input.ref)
    if (!ref) throw new InvalidInput('ref')
    const href = typeof input.href === 'string' ? input.href : undefined
    const source = { environment, sessionId, ref, ...(href !== undefined ? { href } : {}), folder: false, asText: false }
    let probe: Chunk | null = null
    try {
      probe = await this.readChunk(source, null, 0, 1)
    } catch (failure) {
      if (href !== undefined || !/Это папка/.test(failure instanceof Error ? failure.message : String(failure))) throw failure
    }
    if (!probe) {
      await this.openStream({ ...source, folder: true }, basename(ref))
      return { opened: 'tab' }
    }
    const name = basename(probe.name).replace(/[\u0000-\u001f]/g, '') || 'file'
    const way = openWay(name, { source: input.source === true })
    if (way === 'editor' && probe.path && this.deps.remoteWorkspace) {
      const target = await this.deps.remoteWorkspace(hostId, probe.path).catch(() => null)
      if (target) {
        try {
          await this.deps.openFile({ path: target.path, workspaceId: target.workspaceId, how: 'editor' })
          return { opened: 'editor' }
        } catch {
          // Редактор Orca не открыл файл того Мака — покажем текстом во вкладке.
        }
      }
    }
    await this.openStream({ ...source, asText: way === 'editor' }, name)
    if (way === 'finder') return { opened: 'tab', note: tr('Такой файл Orca не показывает — вкладка предложит его сохранить') }
    return { opened: 'tab' }
  }

  // Папка в репозитории, куда сохраняются прогоны (git config orca-progress.saveRuns), для чата этого Мака.
  async saveRunsInfo(input: Record<string, unknown>): Promise<SaveRunsInfo> {
    const sessionId = sessionOf(input)
    const { root } = await readProgress(sessionId, this.now(), this.deps.home)
    if (!root) return { root: null, git: false, folder: null }
    const git = await inGitRepo(root)
    return { root, git, folder: git ? await historyFolder(root) : null }
  }

  async setSaveRuns(input: Record<string, unknown>): Promise<SaveRunsInfo> {
    const sessionId = sessionOf(input)
    const { root } = await readProgress(sessionId, this.now(), this.deps.home)
    if (!root) throw new Refused(tr('Неизвестна папка проекта этого чата'))
    if (!(await inGitRepo(root))) throw new Refused(tr('Папка чата — не git-репозиторий'))
    const raw = input.folder === null ? null : text(input.folder)
    if (raw === undefined) throw new InvalidInput('folder')
    if (raw !== null) {
      const checked = checkFolder(raw)
      if ('error' in checked) throw new InvalidInput(FOLDER_ERRORS[checked.error] ?? checked.error)
    }
    const folder = await setHistoryFolder(root, raw).catch((failure: Error) => {
      throw new Refused(/git/i.test(failure.message) ? tr('Не удалось записать настройку в git этого репозитория') : failure.message)
    })
    return { root, git: true, folder }
  }

  // Что спрашивает другой Мак (`orca plugin dev request … progress.snapshot`).
  async remoteRequest(input: unknown): Promise<unknown> {
    const o = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
    switch (o.op) {
      case 'runs':
        return { runs: await this.localRuns(), chatsKnown: this.chatsKnown() }
      case 'dashboard':
        return this.dashboard(sessionOf(o), text(o.since))
      case 'answer':
        return { result: await this.send(o) }
      case 'cancel':
        await this.cancel(o)
        return { ok: true }
      case 'preview':
        return this.preview(o)
      case 'earlier':
        return this.earlier(o)
      case 'folder':
        return this.folder(o)
      case 'fetch':
        return this.fetch(o)
      case 'stream':
        return this.streamHere(o)
      case 'opened':
        await this.panelOpened(sessionOf(o))
        return { ok: true }
      default:
        // Без op — сводка, как раньше.
        return { runs: await this.localRuns(), chatsKnown: this.chatsKnown() }
    }
  }

  // Вопросы чатов других Маков для значка: по последнему опросу (кеш allRuns, 20 с).
  async remoteAttention(force = false): Promise<{ hosts: { id: string; label: string; questions: number }[]; first: Goto | null }> {
    const hosts = (await this.allRuns(force)).filter((host) => !host.local && host.status === 'online')
    let first: Goto | null = null
    const counted = hosts.map((host) => {
      // Вопросы закрытого чата ждать некому: не считаются.
      const live = host.chatsKnown ? host.runs.filter((entry) => entry.chatState !== null) : host.runs
      const questions = live.reduce((sum, run) => sum + run.openQuestions, 0)
      const run = live.find((entry) => entry.questions.length > 0)
      if (!first && run) first = { sessionId: run.sessionId, hostId: host.id, questionId: run.questions[0].id }
      return { id: host.id, label: host.label, questions }
    })
    return { hosts: counted, first }
  }

  // Самый старый открытый вопрос: сначала в чате в фокусе, потом в любом чате этого Мака.
  async firstQuestion(focused: string | null): Promise<Goto | null> {
    const oldest = async (sessionId: string): Promise<{ id: string; at: number } | null> => {
      const { dashboard } = await readProgress(sessionId, this.now(), this.deps.home)
      const open = [...dashboard.questions.open].sort((a, b) => Date.parse(a.askedAt) - Date.parse(b.askedAt))
      return open.length ? { id: open[0].id, at: Date.parse(open[0].askedAt) } : null
    }
    if (focused) {
      const found = await oldest(focused).catch(() => null)
      if (found) return { sessionId: focused, hostId: null, questionId: found.id }
    }
    let best: (Goto & { at: number }) | null = null
    for (const sessionId of await progressChats(this.deps.home)) {
      if (this.chatGone(sessionId)) continue
      const found = await oldest(sessionId).catch(() => null)
      if (found && (!best || found.at < best.at)) best = { sessionId, hostId: null, questionId: found.id, at: found.at }
    }
    return best ? { sessionId: best.sessionId, hostId: null, questionId: best.questionId } : null
  }

  // Значок в строке состояния: по чату в фокусе; если там ничего — сводка по всем чатам этого Мака.
  async pill(focused: string | null): Promise<{ pill: Pill | null; tooltip: string; aggregate: boolean }> {
    const attention = async (sessionId: string): Promise<Attention> => {
      const { configured, dashboard, panelOpened } = await readProgress(sessionId, this.now(), this.deps.home)
      const run: Attention['run'] = !dashboard.run || dashboard.run.finished ? 'closed' : hasTicketsAndAllSettled(dashboard.tickets) ? 'ticketsSettled' : 'ticketsLeft'
      return { configured, questions: dashboard.questions.open.length, stuck: dashboard.stuck.length, run, panelOpened }
    }
    if (focused) {
      const report = await attention(focused).catch(() => null)
      const pill = pillFor(report, this.deps.chat(focused)?.state === 'working')
      if (pill) return { pill, tooltip: tr('Прогресс этого чата — открыть панель'), aggregate: false }
    }
    let questions = 0
    let stuck = 0
    let chats = 0
    for (const sessionId of await progressChats(this.deps.home)) {
      if (this.chatGone(sessionId)) continue
      const report = await attention(sessionId).catch(() => null)
      if (!report?.configured || (report.run === 'closed' && !report.questions)) continue
      questions += report.questions
      stuck += report.run === 'closed' ? 0 : report.stuck
      if (report.questions || report.stuck) chats += 1
    }
    const pill = pillFor({ configured: true, questions, stuck, run: 'closed', panelOpened: true }, false)
    return { pill, tooltip: pill ? tr('Ждут вас в чатах: {0} — открыть «Прогресс»', chats) : tr('Прогресс — открыть панель'), aggregate: true }
  }
}

// Отчёт может ссылаться на свои иллюстрации и данные. Это не доступ ко всей папке.
async function reportAsset(page: string, asset: unknown): Promise<string> {
  const missing = () => new Refused(tr('Нет такого вложения в отчёте'))
  if (typeof asset !== 'string' || !/\.html?$/i.test(page) || !safeInner(asset) ||
      !/\.(png|jpe?g|gif|webp|mp4|m4v|mov|webm|mp3|wav|m4a|json|pdf|css)$/i.test(asset) ||
      asset.split(/[\\/]/).some((part) => part.startsWith('.') || part === 'Library')) throw missing()
  const info = await stat(page)
  if (!info.isFile()) throw missing()
  const html = (await readHead(page, Math.min(info.size, 1024 * 1024))).toString('utf8')
  for (const [tag] of html.matchAll(/<(?:img|image|a|link|video|audio|source)\b[^<>]{0,4096}>/gi)) {
    for (const match of tag.matchAll(/\s(?:src|href|poster|xlink:href)\s*=\s*(["'])([^"']{1,2048})\1/gi)) {
      const target = linkTarget(match[2].replace(/&amp;/g, '&'))?.replace(/^(\.\/)+/, '')
      if (target !== asset) continue
      const path = join(dirname(page), asset)
      if ((await realpath(path).catch(() => null)) !== path) throw missing()
      return path
    }
  }
  throw missing()
}

// Начало файла (или кусок с offset), не читая файл целиком.
async function readHead(path: string, length: number, offset = 0): Promise<Buffer> {
  const handle = await openHandle(path, 'r')
  try {
    const buffer = Buffer.alloc(length)
    const { bytesRead } = await handle.read(buffer, 0, length, offset)
    return buffer.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value))
}
