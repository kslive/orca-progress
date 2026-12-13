import { connectPanelLanguage } from './locale-panel.ts'
import { tr } from '../shared/i18n.ts'
// Панель «Прогресс» в правой боковой панели Orca. Данные — у воркера плагина
// (`orca.plugin.request`), перемены он присылает событием `progress.changed`. Узкая панель: главный
// экран дашборда и подэкраны (тикет, вопрос, «Все Маки», настройки, превью) с кнопкой «Назад»; Esc
// тоже возвращает назад.
import type { Answer } from '../shared/answers.ts'
import { asQuestionModeView } from './settings-value.ts'
import { applyGeometry } from './ui/orca-ui.ts'
import { newerSeen, WHATS_NEW } from './whats-new.ts'
import {
  PAGE,
  renderScreen,
  screenKey,
  type DashboardNone,
  type DashboardOk,
  type EarlierResult,
  type Followed,
  type FolderView,
  neighbour,
  type SaveRunsView,
  type HistoryTab,
  type HostRuns,
  type Model,
  type Part,
  type Preview,
  type Screen,
  type StoryTab
} from './render.ts'
import { decorate, flashCopied, syncLoops, trackReply } from './motion.ts'

const TICK_MS = 15_000
const RUNS_POLL_MS = 20_000
// Переход в чат, чей ответ ещё не знаком: столько прежний экран ещё стоит (быстрый ответ успевает без мигания), потом —
// заготовка. Знакомый чат показывается сразу, из памяти панели.
const SKELETON_AFTER_MS = 120
const REPLIES_MAX = 30

const model: Model = {
  now: Date.now(),
  narrow: false,
  stack: [{ kind: 'home' }],
  direction: 'none',
  target: null,
  data: { loading: true },
  runs: { loading: false },
  historyTab: 'activity',
  historyLimit: { activity: PAGE, answered: PAGE, deliverables: PAGE },
  finishedShown: false,
  ticketTabs: new Map<string, StoryTab>(),
  macsFinishedShown: new Set<string>(),
  previews: new Map<string, Preview>(),
  folders: new Map<string, FolderView>(),
  settings: null,
  saveRuns: null,
  whatsNewSeen: null,
  busy: new Set<string>()
}

const drafts = new Map<string, string>()
const openedMarked = new Set<string>()
// Версия показанного ответа (dashboard.get с since: без перемен — «не изменилось») и чат, чей он: «<Мак>|<чат>».
let version: string | undefined
let shownKey: string | null = null
// Чат в фокусе по словам воркера (событие progress.changed и сами ответы).
let followed: Followed = null
// Последний ответ по каждому чату: переход в знакомый чат — сразу его прежний ответ, свежий догоняет.
const replies = new Map<string, DashboardOk | DashboardNone>()

// ── отрисовка ─────────────────────────────────────────────────────────────────────────────
const appEl = document.getElementById('app') as HTMLElement
const toastEl = document.getElementById('toast') as HTMLElement
const lastHtml = new WeakMap<Element, string>()
let screenEl: HTMLElement | null = null
let currentKey = ''

function setHtml(target: HTMLElement, html: string): void {
  if (lastHtml.get(target) === html) return
  lastHtml.set(target, html)
  target.innerHTML = html
}

function patch(container: HTMLElement, parts: Part[]): void {
  const existing = new Map<string, HTMLElement>()
  for (const child of Array.from(container.children)) if (child instanceof HTMLElement && child.dataset.key) existing.set(child.dataset.key, child)
  parts.forEach((part, index) => {
    let node = existing.get(part.key)
    existing.delete(part.key)
    if (!node) {
      node = document.createElement('div')
      node.dataset.key = part.key
    }
    const className = part.className ?? ''
    if (node.className !== className) node.className = className
    setHtml(node, part.html)
    const at = container.children[index]
    if (at !== node) container.insertBefore(node, at ?? null)
  })
  for (const stale of existing.values()) stale.remove()
}

// Ширины полос и доли сегментов — из data-атрибутов через CSSOM, без стилей в разметке. На свежем
// экране полосы въезжают (applyGeometry из набора ставит ширину кадром позже); на уже показанном
// экране перерисованная часть получает ширину сразу, чтобы полосы не пересчитывались с нуля.
function settleGeometry(root: HTMLElement): void {
  for (const node of Array.from(root.querySelectorAll<HTMLElement>('[data-w]'))) {
    const value = `${node.dataset.w}%`
    if (node.style.width !== value) node.style.width = value
  }
}

let shownSkeleton = false
function render(): void {
  model.now = Date.now()
  const top = model.stack[model.stack.length - 1] ?? { kind: 'home' }
  // Главный экран другого чата — новый экран: строки въезжают заново, прокрутка сверху.
  const key = top.kind === 'home' ? `${screenKey(model)}|${shownKey ?? ''}` : screenKey(model)
  if (!screenEl || key !== currentKey) {
    const next = document.createElement('section')
    const kind = (model.stack[model.stack.length - 1] ?? { kind: 'home' }).kind
    next.className = `screen s-${kind}${model.direction === 'fwd' ? ' enter-fwd' : model.direction === 'back' ? ' enter-back' : ''}`
    appEl.replaceChildren(next)
    screenEl = next
    currentKey = key
    window.scrollTo(0, 0)
    // Строки въезжают только при первом показе экрана, а не при каждой перерисовке.
    setTimeout(() => next.classList.add('calm'), 450)
  }
  model.direction = 'none'
  // Ответ встал на место заготовки: его строки въезжают, как при первом показе экрана.
  const skeleton = top.kind === 'home' && !model.data.reply && !model.data.error
  if (shownSkeleton && !skeleton && screenEl.classList.contains('calm')) {
    const screen = screenEl
    screen.classList.remove('calm')
    setTimeout(() => screen.classList.add('calm'), 450)
  }
  shownSkeleton = skeleton
  // Перемены ответа того же чата (тикет готов, новый вопрос…) — их строки отметит decorate.
  const current = reply()
  trackReply(shownKey ?? '', current?.configured ? current.dashboard : null)
  patch(screenEl, renderScreen(model))
  if (screenEl.classList.contains('calm')) settleGeometry(screenEl)
  applyGeometry(screenEl)
  decorate(screenEl, screenEl.classList.contains('calm'))
  // Черновики своих ответов не живут в разметке: возвращаем их в поля после перерисовки.
  for (const area of Array.from(screenEl.querySelectorAll<HTMLTextAreaElement>('textarea[data-draft]'))) {
    const saved = drafts.get(area.dataset.draft ?? '') ?? ''
    if (area.value !== saved && document.activeElement !== area) area.value = saved
  }
  for (const want of Array.from(screenEl.querySelectorAll<HTMLElement>('[data-want]'))) void loadPreview(want.dataset.want ?? '')
  for (const want of Array.from(screenEl.querySelectorAll<HTMLElement>('[data-want-folder]'))) void loadFolder(want.dataset.wantFolder ?? '')
  const folderField = screenEl.querySelector<HTMLInputElement>('#save-runs-folder')
  const typed = drafts.get('save-runs')
  if (folderField && typed !== undefined && folderField.value !== typed && document.activeElement !== folderField) folderField.value = typed
  if (model.stack[model.stack.length - 1]?.kind === 'settings' && model.saveRuns === null && reply()) void loadSaveRuns()
}

let toastTimer: ReturnType<typeof setTimeout> | null = null
function toast(text: string, tone: 'ok' | 'error' | 'info' = 'info'): void {
  toastEl.textContent = text
  toastEl.className = `toast show t-${tone}`
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    toastEl.className = 'toast'
  }, 3200)
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : typeof error === 'string' ? error : tr('что-то пошло не так')
}

// ── данные ────────────────────────────────────────────────────────────────────────────────
function reply(): DashboardOk | null {
  const value = model.data.reply
  return value && !('none' in value) ? value : null
}

const chatKey = (sessionId: string | null | undefined, hostId: string | null | undefined): string => `${hostId && hostId !== 'local' ? hostId : 'local'}|${sessionId ?? '-'}`

// Какой чат панель должна показывать: закреплённый из «Все Маки», иначе чат в фокусе (null — ещё не знаем).
function wantedKey(): string | null {
  if (model.target) return chatKey(model.target.sessionId, model.target.hostId)
  return followed ? chatKey(followed.sessionId, followed.hostId) : null
}

function replyKey(result: DashboardOk | DashboardNone): string {
  return 'none' in result ? chatKey(result.followed?.sessionId, result.followed?.hostId) : chatKey(result.sessionId, result.hostId)
}

function asFollowed(value: unknown): Followed {
  const o = value as { sessionId?: unknown; hostId?: unknown; remote?: unknown } | null
  if (!o || typeof o !== 'object') return null
  return { sessionId: typeof o.sessionId === 'string' ? o.sessionId : null, hostId: typeof o.hostId === 'string' ? o.hostId : null, remote: o.remote === true }
}

// Другой чат — свежие вкладки, страницы и экраны (кроме первой загрузки: экран восстановлен с прошлого раза).
function enterChat(key: string): void {
  const first = shownKey === null
  shownKey = key
  if (!first) {
    const top = model.stack[model.stack.length - 1]
    if (model.stack.length > 1 && top.kind !== 'allmacs' && top.kind !== 'settings') model.stack = [{ kind: 'home' }]
  }
  model.historyLimit = { activity: PAGE, answered: PAGE, deliverables: PAGE }
  model.finishedShown = false
  model.previews.clear()
  model.folders.clear()
  model.earlier = undefined
  model.saveRuns = null
}

function showReply(result: DashboardOk | DashboardNone, key = replyKey(result)): void {
  // В новом прогоне того же чата нумерация результатов снова начинается с D1.
  const previous = reply()
  if (key !== shownKey || (previous && !('none' in result) &&
      (previous.resultRun ?? previous.dashboard.run?.startedAt) !== (result.resultRun ?? result.dashboard.run?.startedAt))) enterChat(key)
  model.data = { loading: false, reply: result }
  version = 'none' in result ? undefined : result.version
}

function rememberReply(result: DashboardOk | DashboardNone): void {
  const key = replyKey(result)
  replies.delete(key)
  replies.set(key, result)
  while (replies.size > REPLIES_MAX) replies.delete(replies.keys().next().value as string)
}

// Панель переходит к другому чату сразу: знакомый — его прежний ответ из памяти; незнакомый — прежний экран ещё
// SKELETON_AFTER_MS (или сразу, `now`: щелчок в самой панели), потом заготовка до ответа. Ответ просит refresh().
let skeletonTimer: ReturnType<typeof setTimeout> | null = null
function switchTo(key: string | null, now = false): void {
  if (skeletonTimer) clearTimeout(skeletonTimer)
  skeletonTimer = null
  if (key === null || key === shownKey) return
  const known = replies.get(key)
  if (known) {
    showReply(known, key)
    render()
    return
  }
  const skeleton = () => {
    skeletonTimer = null
    if (wantedKey() !== key || shownKey === key) return
    enterChat(key)
    version = undefined
    model.data = { loading: true }
    render()
  }
  if (now) skeleton()
  else skeletonTimer = setTimeout(skeleton, SKELETON_AFTER_MS)
}

// Запросы идут не по одному: переход в другой чат не ждёт медленного ответа прежнего, а опоздавший ответ
// (на него уже ушёл новый запрос) не показывается. Повторный запрос того же чата, пока первый в пути, — после него.
let requestSeq = 0
let inflight: { key: string | null; seq: number } | null = null
let again = false
async function refresh(): Promise<void> {
  const key = wantedKey()
  if (inflight && inflight.key === key) {
    again = true
    return
  }
  const seq = ++requestSeq
  inflight = { key, seq }
  try {
    const input: Record<string, string> = {}
    if (model.target) {
      input.sessionId = model.target.sessionId
      if (model.target.hostId) input.hostId = model.target.hostId
    }
    if (version && (key === null || key === shownKey)) input.since = version
    const result = (await orca.plugin.request('dashboard.get', input)) as unknown as DashboardOk | DashboardNone | { unchanged: true; version: string }
    if (seq !== requestSeq) return
    model.data.loading = false
    model.data.error = undefined
    if ('unchanged' in result) return
    if ('followed' in result) followed = asFollowed(result.followed)
    if (skeletonTimer && replyKey(result) === wantedKey()) {
      clearTimeout(skeletonTimer)
      skeletonTimer = null
    }
    rememberReply(result)
    showReply(result)
    if (!('none' in result) && result.configured && !result.panelOpened && !openedMarked.has(result.sessionId)) {
      openedMarked.add(result.sessionId)
      void orca.plugin.request('panel.opened', { sessionId: result.sessionId, ...(result.hostId ? { hostId: result.hostId } : {}) }).catch(() => openedMarked.delete(result.sessionId))
    }
  } catch (error) {
    if (seq !== requestSeq) return
    model.data.loading = false
    model.data.error = errorText(error)
    version = undefined
  } finally {
    if (inflight?.seq === seq) {
      inflight = null
      render()
      if (again) {
        again = false
        void refresh()
      }
    }
  }
}

async function refreshRuns(force = false): Promise<void> {
  if (model.runs.loading) return
  model.runs.loading = true
  render()
  try {
    const result = (await orca.plugin.request('runs.list', { force })) as unknown as { hosts: HostRuns[]; at: number }
    model.runs = { loading: false, hosts: result.hosts, at: result.at }
  } catch (error) {
    model.runs = { ...model.runs, loading: false, error: errorText(error) }
  }
  render()
}

// key — ref вложения или «src:<ref>» для его исходника (см. previewKey).
async function loadPreview(key: string): Promise<void> {
  const current = reply()
  if (!key || !current || model.previews.has(key)) return
  const source = key.startsWith('src:')
  const ref = source ? key.slice(4) : key
  const pending = { loading: true } as const
  model.previews.set(key, pending)
  let preview: Preview
  try {
    preview = (await orca.plugin.request('attachment.preview', {
      sessionId: current.sessionId,
      ref,
      ...(source ? { source: true } : {}),
      ...(current.hostId ? { hostId: current.hostId } : {})
    })) as unknown as Preview
  } catch (error) {
    preview = { error: errorText(error) }
  }
  // Пока шёл запрос, пользователь мог перейти в другой чат с тем же номером результата.
  if (model.previews.get(key) !== pending) return
  model.previews.set(key, preview)
  render()
}

async function loadEarlier(): Promise<void> {
  const current = reply()
  if (!current?.resultRun || model.earlier?.loading) return
  const page: NonNullable<Model['earlier']> = { entries: model.earlier?.entries ?? [], loading: true }
  model.earlier = page
  render()
  try {
    const answer = await orca.plugin.request('attachment.earlier', {
      sessionId: current.sessionId, resultRun: current.resultRun, offset: page.entries.length,
      ...(current.hostId ? { hostId: current.hostId } : {})
    }) as unknown as { entries: EarlierResult[] }
    if (model.earlier !== page) return
    if (!Array.isArray(answer?.entries)) throw new Error(tr('Обновите «Прогресс» на том Маке'))
    page.entries.push(...answer.entries)
  } catch (error) {
    if (model.earlier !== page) return
    page.error = errorText(error)
  }
  page.loading = false
  render()
}

async function loadFolder(ref: string): Promise<void> {
  const current = reply()
  if (!ref || !current || model.folders.has(ref)) return
  const pending = { loading: true } as const
  model.folders.set(ref, pending)
  let folder: FolderView
  try {
    folder = (await orca.plugin.request('attachment.folder', { sessionId: current.sessionId, ref, ...(current.hostId ? { hostId: current.hostId } : {}) })) as unknown as FolderView
  } catch (error) {
    folder = { error: errorText(error) }
  }
  if (model.folders.get(ref) !== pending) return
  model.folders.set(ref, folder)
  render()
}

async function loadSaveRuns(): Promise<void> {
  const current = reply()
  if (!current) return
  model.saveRuns = { ...(model.saveRuns ?? {}), loading: true }
  try {
    const info = (await orca.plugin.request('saveRuns.get', { sessionId: current.sessionId, ...(current.hostId ? { hostId: current.hostId } : {}) })) as unknown as SaveRunsView
    model.saveRuns = { ...info, loading: false }
  } catch (error) {
    model.saveRuns = { loading: false, error: errorText(error) }
  }
  render()
}

async function setSaveRuns(folder: string | null): Promise<void> {
  const current = reply()
  if (!current || !model.saveRuns) return
  model.saveRuns = { ...model.saveRuns, busy: true, error: undefined }
  render()
  try {
    const info = (await orca.plugin.request('saveRuns.set', { sessionId: current.sessionId, folder })) as unknown as SaveRunsView
    model.saveRuns = { ...info, loading: false }
    drafts.delete('save-runs')
    toast(info.folder ? tr('Прогоны сохраняются в {0}/', info.folder) : tr('Прогоны больше не сохраняются в репозиторий'), 'ok')
  } catch (error) {
    model.saveRuns = { ...model.saveRuns, busy: false, error: errorText(error) }
  }
  render()
}

// «Что нового»: какую запись пользователь уже видел (хранилище плагина, общее с воркером). Отметка
// только растёт: медленный ответ хранилища не вернёт точку, если экран уже открыли.
async function loadWhatsNewSeen(): Promise<void> {
  let stored: string | null
  try {
    const value = await orca.storage.get('whatsNew.seen')
    stored = typeof value === 'string' ? value : ''
  } catch {
    stored = null
  }
  model.whatsNewSeen = newerSeen(model.whatsNewSeen, stored)
  render()
}

function markWhatsNewSeen(): void {
  const latest = WHATS_NEW[0]?.id
  if (!latest || model.whatsNewSeen === latest) return
  model.whatsNewSeen = latest
  void orca.storage.set('whatsNew.seen', latest).catch(() => {})
}

async function loadSettings(): Promise<void> {
  try {
    const values = await orca.settings.get()
    model.settings = { mode: asQuestionModeView(values['questions.mode']), whenWorking: values['answers.whenWorking'] === 'queue' ? 'queue' : 'now' }
  } catch {
    model.settings = { mode: 'work-around', whenWorking: 'now' }
  }
  render()
}

// ── действия ──────────────────────────────────────────────────────────────────────────────
function go(screen: Screen): void {
  model.stack.push(screen)
  model.direction = 'fwd'
  if (screen.kind === 'allmacs') void refreshRuns()
  if (screen.kind === 'settings') {
    void loadSettings()
    void loadSaveRuns()
  }
  if (screen.kind === 'whatsnew') markWhatsNewSeen()
  render()
}

// Соседняя картинка в превью: экран заменяется, а не кладётся в стопку, чтобы «Назад» вёл к списку.
function flip(step: 1 | -1): void {
  const top = model.stack[model.stack.length - 1]
  if (top?.kind !== 'preview') return
  if (top.source) return
  const next = neighbour(model, top.ref, step)
  if (!next) return
  model.stack[model.stack.length - 1] = { kind: 'preview', ref: next.ref, title: next.title }
  model.direction = step === 1 ? 'fwd' : 'back'
  render()
}

function back(): void {
  if (model.stack.length <= 1) return
  model.stack.pop()
  model.direction = 'back'
  render()
}

// source — кнопка, на которой показать «скопировано» галочкой.
async function copy(text: string, done: string, source?: HTMLElement): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    toast(done, 'ok')
    if (source) flashCopied(source)
    return
  } catch {}
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.className = 'offscreen'
  document.body.append(area)
  area.select()
  const ok = document.execCommand('copy')
  area.remove()
  toast(ok ? done : tr('Не удалось скопировать. Выделите текст и скопируйте.'), ok ? 'ok' : 'error')
  if (ok && source) flashCopied(source)
}

function findQuestion(id: string) {
  const current = reply()
  return current ? [...current.dashboard.questions.open, ...current.dashboard.questions.answered].find((question) => question.id === id) : undefined
}

const SEND_TOAST: Record<string, (id: string) => [string, 'ok' | 'error' | 'info']> = {
  sent: (id) => [tr('Ответ на {0} отправлен', id), 'ok'],
  queued: (id) => [tr('Ответ на {0} в очереди: уйдёт, когда агент закончит ход', id), 'info'],
  held: (id) => [tr('Не удалось отправить ответ на {0}. Попробуйте ещё раз из вопроса.', id), 'error'],
  gone: (id) => [tr('Чата, где задан {0}, больше нет. Скопируйте ответ.', id), 'error'],
  closed: (id) => [tr('{0} уже закрыт', id), 'info']
}

async function sendAnswer(id: string, answer: Answer, now: boolean, busyKey: string): Promise<string | null> {
  const current = reply()
  const question = findQuestion(id)
  if (!current || !question) return null
  model.busy.add(busyKey)
  render()
  try {
    const { result } = (await orca.plugin.request('answer.send', {
      sessionId: current.sessionId,
      ...(current.hostId ? { hostId: current.hostId } : {}),
      questionId: question.id,
      askedAt: question.askedAt,
      answer,
      now
    })) as unknown as { result: string }
    const [text, tone] = (SEND_TOAST[result] ?? SEND_TOAST.held)(question.id)
    toast(text, tone)
    return result
  } catch (error) {
    toast(tr('Не удалось отправить {0}: {1}. Скопируйте ответ.', question.id, errorText(error)), 'error')
    return null
  } finally {
    model.busy.delete(busyKey)
    await refresh()
  }
}

function openUrl(url: string): void {
  if (!/^https?:\/\//i.test(url)) return
  const shell = orca.shell
  if (shell) {
    void shell.openExternal(url).then(
      (result) => {
        if (!result.opened && result.reason !== 'cancelled') toast(tr('Не удалось открыть ссылку.'), 'error')
      },
      () => toast(tr('Не удалось открыть ссылку.'), 'error')
    )
  } else window.open(url, '_blank', 'noopener')
}

async function act(target: HTMLElement): Promise<void> {
  const data = target.dataset
  const current = reply()
  const host: Record<string, string> = current?.hostId ? { hostId: current.hostId } : {}
  switch (data.act) {
    case 'nav':
      if (data.to === 'ticket' && data.id) go({ kind: 'ticket', id: data.id })
      else if (data.to === 'question' && data.id) go({ kind: 'question', id: data.id })
      else if (data.to === 'preview' && data.ref) go({ kind: 'preview', ref: data.ref, title: data.title ?? data.ref })
      else if (data.to === 'folder' && data.ref) go({ kind: 'folder', ref: data.ref, title: data.title ?? data.ref })
      else if (data.to === 'allmacs') go({ kind: 'allmacs' })
      else if (data.to === 'settings') go({ kind: 'settings' })
      else if (data.to === 'whatsnew') go({ kind: 'whatsnew' })
      return
    case 'gallery':
      return flip(data.step === '-1' ? -1 : 1)
    case 'save-runs': {
      const field = document.getElementById('save-runs-folder') as HTMLInputElement | null
      const folder = field?.value.trim() ?? ''
      if (!folder) {
        toast(tr('Напишите папку внутри репозитория'), 'info')
        return
      }
      return setSaveRuns(folder)
    }
    case 'save-runs-off':
      return setSaveRuns(null)
    case 'back':
      return back()
    case 'follow':
      model.target = null
      model.stack = [{ kind: 'home' }]
      model.direction = 'back'
      switchTo(wantedKey(), true)
      render()
      return refresh()
    case 'open-run':
      model.target = data.session ? { sessionId: data.session, hostId: data.host ?? null } : null
      model.stack = [{ kind: 'home' }]
      model.direction = 'fwd'
      switchTo(wantedKey(), true)
      render()
      return refresh()
    case 'toggle-finished':
      model.finishedShown = !model.finishedShown
      return render()
    case 'toggle-earlier':
      if (!model.earlier) return loadEarlier()
      model.earlier = undefined
      return render()
    case 'more-earlier':
      return loadEarlier()
    case 'toggle-macs-finished':
      if (data.host) model.macsFinishedShown.has(data.host) ? model.macsFinishedShown.delete(data.host) : model.macsFinishedShown.add(data.host)
      return render()
    case 'history-tab':
      model.historyTab = (data.id as HistoryTab) ?? 'activity'
      return render()
    case 'story-tab': {
      const screen = model.stack[model.stack.length - 1]
      if (current && screen.kind === 'ticket') model.ticketTabs.set(`${current.sessionId}:${screen.id}`, data.id as StoryTab)
      return render()
    }
    case 'more':
      model.historyLimit[data.tab as HistoryTab] += PAGE
      return render()
    case 'fewer':
      model.historyLimit[data.tab as HistoryTab] = PAGE
      return render()
    case 'refresh-runs':
      return refreshRuns(true)
    case 'copy-question': {
      const question = data.id ? findQuestion(data.id) : undefined
      if (question) return copy(`${question.id} (${question.title}): `, tr('{0} скопирован для ответа', question.id), target)
      return
    }
    case 'copy-choice': {
      const question = data.id ? findQuestion(data.id) : undefined
      if (question && data.letter) return copy(`${question.id} (${question.title}): ${data.letter}`, tr('Скопировано «{0} {1}». Вставьте агенту.', question.id, data.letter), target)
      return
    }
    case 'copy-text':
      return copy(data.text ?? '', data.done ?? tr('Скопировано'), target)
    case 'send-choice':
      if (data.id && data.letter) await sendAnswer(data.id, { choice: data.letter }, false, `${data.id}:${data.letter}`)
      return
    case 'send-own':
    case 'copy-own': {
      const question = data.id ? findQuestion(data.id) : undefined
      if (!question || !current) return
      const key = `${current.sessionId}:${question.id}:${question.askedAt}`
      const words = (drafts.get(key) ?? '').trim()
      if (!words) {
        toast(tr('Сначала напишите ответ'), 'info')
        return
      }
      if (data.act === 'copy-own') return copy(`${question.id} (${question.title}): ${words}`, tr('Ответ на {0} скопирован. Вставьте агенту.', question.id), target)
      const result = await sendAnswer(question.id, { words }, false, `${question.id}:own`)
      if (result === 'sent' || result === 'queued') {
        drafts.delete(key)
        render()
      }
      return
    }
    case 'send-now': {
      const question = data.id ? findQuestion(data.id) : undefined
      if (question?.given) await sendAnswer(question.id, question.given.answer, true, `${question.id}:now`)
      return
    }
    case 'discard': {
      const question = data.id ? findQuestion(data.id) : undefined
      if (!question || !current) return
      try {
        await orca.plugin.request('answer.cancel', { sessionId: current.sessionId, ...host, questionId: question.id, askedAt: question.askedAt })
      } catch {
        toast(tr('Не удалось отменить ответ на {0}. Попробуйте ещё раз.', question.id), 'error')
      }
      return refresh()
    }
    case 'open-url':
      if (data.url) openUrl(data.url)
      return
    case 'open-file':
    case 'reveal-file':
    case 'open-link':
      if (!current || !data.ref) return
      // Код страницы с другого Мака — текстом прямо в панели (превью приходит с того Мака).
      if (data.act === 'open-file' && data.source !== undefined && current.hostId) {
        go({ kind: 'preview', ref: data.ref, title: data.title ?? data.ref, source: true })
        return
      }
      try {
        const busy = current.hostId && data.act !== 'reveal-file' ? setTimeout(() => toast(tr('Открываю с другого Мака…'), 'info'), 600) : null
        const result = (await orca.plugin
          .request('attachment.open', {
            sessionId: current.sessionId,
            ...host,
            ref: data.ref,
            reveal: data.act === 'reveal-file',
            ...(data.source !== undefined ? { source: true } : {}),
            ...(data.act === 'open-link' && data.href ? { href: data.href } : {})
          }, current.hostId ? { timeoutMs: 120_000 } : undefined)
          .finally(() => busy && clearTimeout(busy))) as unknown as { opened?: string; note?: string } | null
        if (result?.note) toast(result.note, 'info')
      } catch (error) {
        toast(tr('Не открылось: {0}', errorText(error)), 'error')
      }
      return
    case 'reveal-chat': {
      const sessionId = data.session ?? current?.sessionId
      if (!sessionId) return
      try {
        const remote = data.host ? { hostId: data.host, workspaceId: data.workspace ?? '' } : data.session ? {} : host
        await orca.plugin.request('chat.reveal', { sessionId, ...remote })
      } catch (error) {
        toast(tr('Чат не открылся: {0}', errorText(error)), 'error')
      }
      return
    }
    case 'set-mode':
      if (!model.settings || !data.id) return
      model.settings.mode = asQuestionModeView(data.id)
      render()
      await orca.settings.set('questions.mode', model.settings.mode).catch(() => toast(tr('Настройка не сохранилась'), 'error'))
      return
    case 'set-when':
      if (!model.settings || !data.id) return
      model.settings.whenWorking = data.id === 'queue' ? 'queue' : 'now'
      render()
      await orca.settings.set('answers.whenWorking', model.settings.whenWorking).catch(() => toast(tr('Настройка не сохранилась'), 'error'))
      return
  }
}

document.addEventListener('click', (event) => {
  const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-act]')
  if (!target || (target as HTMLButtonElement).disabled) return
  event.preventDefault()
  void act(target)
})

document.addEventListener('input', (event) => {
  const area = event.target as HTMLTextAreaElement
  if (area?.dataset?.draft) drafts.set(area.dataset.draft, area.value)
  if (area?.id === 'save-runs-folder') drafts.set('save-runs', area.value)
})

document.addEventListener('keydown', (event) => {
  const area = event.target as HTMLElement
  // Строка с кнопками внутри — div с role=button: Enter и пробел нажимают её, как кнопку.
  if ((event.key === 'Enter' || event.key === ' ') && area?.getAttribute?.('role') === 'button' && area.dataset.act) {
    event.preventDefault()
    void act(area)
    return
  }
  const typing = area instanceof HTMLTextAreaElement || area instanceof HTMLInputElement
  if (event.key === 'Escape' && !typing) back()
  if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !typing && model.stack[model.stack.length - 1]?.kind === 'preview') {
    event.preventDefault()
    flip(event.key === 'ArrowRight' ? 1 : -1)
  }
  if (event.key === 'Enter' && area instanceof HTMLInputElement && area.id === 'save-runs-folder') {
    event.preventDefault()
    const button = document.querySelector<HTMLElement>('[data-act="save-runs"]')
    if (button) void act(button)
  }
  // Cmd/Ctrl+Enter в своём ответе — отправить.
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && area instanceof HTMLTextAreaElement && area.dataset.draft) {
    const send = area.closest('.own')?.querySelector<HTMLElement>('[data-act="send-own"]')
    if (send) void act(send)
  }
})

// ── связь с воркером ──────────────────────────────────────────────────────────────────────
let pending: ReturnType<typeof setTimeout> | null = null
orca.plugin.on('progress.changed', (payload) => {
  const event = payload as { reason?: unknown; followed?: unknown } | null
  if (event && 'followed' in event) followed = asFollowed(event.followed)
  // Пользователь перешёл в другой чат Orca: панель переходит сразу (знакомый чат — из памяти, иначе заготовка), без
  // ожидания. Чат, закреплённый из «Все Маки», отпускаем; пока чат в фокусе тот же, закрепление держится.
  if (event?.reason === 'focus') {
    model.target = null
    switchTo(wantedKey())
    void refresh()
    if (model.stack[model.stack.length - 1].kind === 'allmacs') void refreshRuns()
    return
  }
  if (pending) return
  pending = setTimeout(() => {
    pending = null
    void refresh()
    if (model.stack[model.stack.length - 1].kind === 'allmacs') void refreshRuns()
  }, 120)
})

setInterval(() => {
  void refresh()
}, TICK_MS)
setInterval(() => {
  if (model.stack[model.stack.length - 1].kind === 'allmacs') void refreshRuns()
}, RUNS_POLL_MS)
// Скрытая панель (Orca держит её живой) — крутилки стоят; показалась — снова в фазе с часами.
document.addEventListener('visibilitychange', syncLoops)

// Экран и закреплённый чат с прошлого раза.
function validScreen(value: unknown): Screen | null {
  const o = value as Record<string, unknown> | null
  if (!o || typeof o !== 'object') return null
  if (o.kind === 'home' || o.kind === 'allmacs' || o.kind === 'settings') return { kind: o.kind }
  if ((o.kind === 'ticket' || o.kind === 'question') && typeof o.id === 'string') return { kind: o.kind, id: o.id }
  if (o.kind === 'preview' && typeof o.ref === 'string') return { kind: 'preview', ref: o.ref, title: typeof o.title === 'string' ? o.title : o.ref, ...(o.source === true ? { source: true } : {}) }
  if (o.kind === 'folder' && typeof o.ref === 'string') return { kind: 'folder', ref: o.ref, title: typeof o.title === 'string' ? o.title : o.ref }
  if (o.kind === 'whatsnew') return { kind: 'whatsnew' }
  return null
}

let savedView = ''
let restoreScroll = 0
function saveView(): void {
  const view = { target: model.target, stack: model.stack, historyTab: model.historyTab, scroll: Math.round(window.scrollY) }
  const text = JSON.stringify(view)
  if (text === savedView) return
  savedView = text
  void orca.plugin.request('view.set', view as never).catch(() => {})
}

type SavedView = { target?: unknown; stack?: unknown[]; historyTab?: unknown; scroll?: unknown }

function applyView(view: SavedView): void {
    const target = view.target as { sessionId?: unknown; hostId?: unknown } | null
    model.target = target && typeof target.sessionId === 'string' ? { sessionId: target.sessionId, hostId: typeof target.hostId === 'string' ? target.hostId : null } : null
    const stack = (Array.isArray(view.stack) ? view.stack : []).map(validScreen).filter((screen): screen is Screen => screen !== null)
    model.stack = stack.length && stack[0].kind === 'home' ? stack.slice(0, 6) : [{ kind: 'home' }]
    if (view.historyTab === 'activity' || view.historyTab === 'answered' || view.historyTab === 'deliverables') model.historyTab = view.historyTab
    restoreScroll = typeof view.scroll === 'number' && view.scroll > 0 ? view.scroll : 0
    savedView = JSON.stringify({ target: model.target, stack: model.stack, historyTab: model.historyTab, scroll: restoreScroll })
}

orca.plugin.on('progress.view', (payload) => {
  const view = (payload ?? {}) as SavedView
  applyView(view)
  if (savedView === lastApplied) return
  lastApplied = savedView
  version = undefined
  shownKey = null
  model.data = { loading: true }
  model.direction = 'none'
  const top = model.stack[model.stack.length - 1]
  if (top.kind === 'allmacs') void refreshRuns()
  if (top.kind === 'settings') void loadSettings()
  void refresh().then(() => {
    if (restoreScroll) window.scrollTo(0, restoreScroll)
    restoreScroll = 0
  })
})
let lastApplied = ''

// Щелчок по значку «Прогресса» в строке состояния: воркер называет вопрос, который ждёт ответа.
type Goto = { sessionId: string; hostId: string | null; questionId: string }
function applyGoto(goto: Goto | null): void {
  if (!goto || typeof goto.sessionId !== 'string' || typeof goto.questionId !== 'string') return
  const current = reply()
  const same = current && current.sessionId === goto.sessionId && (current.hostId ?? null) === (goto.hostId ?? null)
  const followedHere = !model.target && current?.sessionId === goto.sessionId
  if (!same && !followedHere) {
    model.target = { sessionId: goto.sessionId, hostId: goto.hostId ?? null }
    switchTo(wantedKey(), true)
  }
  model.stack = [{ kind: 'home' }, { kind: 'question', id: goto.questionId }]
  model.direction = 'fwd'
  render()
  void refresh()
}

orca.plugin.on('progress.goto', (payload) => applyGoto(payload as Goto | null))

async function start(): Promise<void> {
  try {
    const view = (await orca.plugin.request('view.get', {})) as unknown as SavedView
    applyView(view)
    lastApplied = savedView
  } catch {}
  const top = model.stack[model.stack.length - 1]
  if (top.kind === 'allmacs') void refreshRuns()
  if (top.kind === 'settings') void loadSettings()
  // Экран «Что нового», открытый с прошлого раза, тоже считается просмотренным.
  if (top.kind === 'whatsnew') markWhatsNewSeen()
  render()
  void loadWhatsNewSeen()
  await refresh()
  try {
    const { goto } = (await orca.plugin.request('goto.take', {})) as unknown as { goto: Goto | null }
    if (goto) {
      restoreScroll = 0
      applyGoto(goto)
    }
  } catch {}
  // Прокрутка с прошлого раза — когда данные уже нарисованы.
  if (restoreScroll) window.scrollTo(0, restoreScroll)
  restoreScroll = 0
}

setInterval(saveView, 1000)
connectPanelLanguage(render, { ru: 'Прогресс', en: 'Progress' })
render()
void start()
