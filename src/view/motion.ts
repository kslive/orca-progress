// Движение панели поверх готовой разметки. render.ts о времени не знает: после каждой перерисовки main.ts зовёт
// decorate(), и она
// - отмечает строки, чьи данные только что поменялись (тикет готов, застрял, новый вопрос, новая запись), — их
//   анимация играет один раз; если часть экрана перерисуется посреди неё, новая строка продолжает с того же места;
// - даёт въехать строкам, которых на этом экране ещё не было (развернули «Готово», «Показать ещё», другая вкладка);
// - считает число (data-num) от прежнего значения к новому и ведёт за ним кольцо (data-ring);
// - держит бесконечные анимации (крутилки, пульс) в фазе с часами страницы: перерисовка их не дёргает, а пока
//   панель скрыта, они стоят.
// Строки помечены data-k в render.ts: «t:T03» тикет, «q:Q1» вопрос, «s:…» застрявшее, «a:A2» запись, «d:D1»
// результат, «ticker» строка «сейчас», «gh:…» подпись группы со счётчиком.
import type { Dashboard } from '../shared/dashboard.ts'

const MARK_MS = 1800
const TWEEN_MS = 750
const STAGGER_MS = 28
const STAGGER_MAX = 8

type Mark = { key: string; cls: string; at: number }

// Сводка того, что видно в строке: поменялась — строка отмечается.
export function signatures(d: Dashboard): Map<string, string> {
  const sig = new Map<string, string>()
  const stuck = new Set(d.stuck.map((item) => item.ticketId).filter(Boolean))
  for (const ticket of d.tickets) sig.set(`t:${ticket.id}`, `${ticket.status}|${stuck.has(ticket.id) ? 'stuck' : ''}`)
  for (const item of d.stuck) sig.set(`s:${item.key}`, 'stuck')
  for (const question of d.questions.open) sig.set(`q:${question.id}`, `${question.state}|${question.given?.state ?? ''}`)
  for (const entry of d.activity) sig.set(`a:${entry.id}`, entry.text)
  for (const entry of d.deliverables) sig.set(`d:${entry.id}`, entry.title)
  if (d.ticker) sig.set('ticker', d.ticker.text)
  sig.set('gh:tickets', String(d.tickets.length))
  sig.set('gh:questions', String(d.questions.open.length))
  sig.set('gh:stuck', String(d.stuck.length))
  // Строка «Готово N»: тикет ушёл в свёрнутые готовые — вспыхивает она.
  sig.set('fold', String(d.tickets.filter((ticket) => ticket.status === 'done').length))
  return sig
}

// Какой анимацией отметить строку: появилась, стала готовой, застряла, просто поменялась.
export function changeClass(key: string, before: string | undefined, after: string): string | null {
  if (before === after) return null
  if (key.startsWith('gh:')) return before === undefined ? null : 'bump'
  if (key === 'fold') return before !== undefined && Number(after) > Number(before) ? 'became-done' : null
  if (key === 'ticker') return 'ticker-new'
  if (before === undefined) return key.startsWith('s:') ? 'became-stuck' : 'is-new'
  if (key.startsWith('t:')) {
    const [status, stuck] = after.split('|')
    const [was, wasStuck] = before.split('|')
    if (stuck && !wasStuck) return 'became-stuck'
    if (status !== was) {
      if (status === 'done') return 'became-done'
      if (status === 'working') return 'became-working'
      if (status === 'blocked') return 'became-stuck'
    }
  }
  return 'changed'
}

const marks = new Map<string, Mark>()
let last: { key: string; dashboard: Dashboard; sig: Map<string, string> } | null = null

// Новый ответ чата: сравнить с прежним ответом того же чата. Первый ответ чата (и другой чат) — только запомнить.
export function trackReply(key: string, dashboard: Dashboard | null): void {
  if (!dashboard) {
    last = null
    return
  }
  if (last?.dashboard === dashboard) return
  const sig = signatures(dashboard)
  if (last && last.key === key) {
    const at = performance.now()
    for (const [k, value] of sig) {
      const cls = changeClass(k, last.sig.get(k), value)
      if (cls) marks.set(`${k} ${cls}`, { key: k, cls, at })
    }
  }
  last = { key, dashboard, sig }
}

// Отметка ложится на узел один раз; тот же узел с новой отметкой того же вида — анимация сначала.
function apply(node: HTMLElement, mark: Mark, now: number): void {
  const stamp = `${mark.cls}@${Math.round(mark.at)}`
  const applied = (node.dataset.marks ?? '').split(' ').filter(Boolean)
  if (applied.includes(stamp)) return
  if (node.classList.contains(mark.cls)) {
    node.classList.remove(mark.cls)
    void node.offsetWidth
  }
  node.style.setProperty(`--d-${mark.cls}`, `${Math.round(mark.at - now)}ms`)
  node.classList.add(mark.cls)
  node.dataset.marks = [...applied.filter((entry) => !entry.startsWith(`${mark.cls}@`)), stamp].join(' ')
}

// ── числа и кольца ──────────────────────────────────────────────────────────────────────────
type Tween = { from: number; to: number; at: number }
const tweens = new Map<string, Tween>()
let frame = 0

const ease = (t: number) => 1 - (1 - t) ** 3

function valueAt(tween: Tween, now: number): number {
  const t = Math.min(1, Math.max(0, (now - tween.at) / TWEEN_MS))
  return tween.from + (tween.to - tween.from) * ease(t)
}

// Кольцо — дуга длиной 100 (pathLength): смещение 100 — пусто, 0 — полное.
function setRing(node: HTMLElement | SVGElement, value: number): void {
  const offset = String(Math.round((100 - Math.max(0, Math.min(100, value))) * 100) / 100)
  if (node.style.strokeDashoffset !== offset) node.style.strokeDashoffset = offset
}

function paintNumbers(root: HTMLElement, now: number): boolean {
  let running = false
  for (const node of Array.from(root.querySelectorAll<HTMLElement>('[data-num]'))) {
    const key = node.dataset.num ?? ''
    const tween = tweens.get(key)
    if (!tween) continue
    const done = now - tween.at >= TWEEN_MS
    const value = done ? tween.to : valueAt(tween, now)
    const text = `${done ? tween.to : Math.round(value)}${node.dataset.suffix ?? ''}`
    if (node.textContent !== text) node.textContent = text
    for (const arc of Array.from(root.querySelectorAll<SVGElement>(`[data-ring="${key}"]`))) setRing(arc, value)
    if (done) tweens.delete(key)
    else running = true
  }
  return running
}

function loop(root: HTMLElement): void {
  if (frame) return
  frame = requestAnimationFrame(() => {
    frame = 0
    if (paintNumbers(root, performance.now())) loop(root)
  })
}

// ── бесконечные анимации ──────────────────────────────────────────────────────────────────────
// Все бесконечные анимации идут от нуля часов страницы: у пересозданного узла крутилка в той же фазе, что была.
export function syncLoops(): void {
  if (typeof document.getAnimations !== 'function') return
  for (const animation of document.getAnimations()) {
    if (animation.effect?.getTiming().iterations !== Infinity) continue
    if (document.hidden) {
      if (animation.playState !== 'paused') animation.pause()
    } else if (animation.startTime !== 0 || animation.playState === 'paused') animation.startTime = 0
  }
}

// ── после перерисовки ─────────────────────────────────────────────────────────────────────────
let screen: HTMLElement | null = null
let seen = new Set<string>()
const nums = new Map<string, number>()

// settled — экран уже показан (его строки не въезжают все разом): новые строки въезжают по одной.
export function decorate(root: HTMLElement, settled: boolean): void {
  const now = performance.now()
  if (root !== screen) {
    screen = root
    // Кадр счёта прошлого экрана рисовал бы в отсоединённый узел, а новый так и остался бы на «0%».
    if (frame) {
      cancelAnimationFrame(frame)
      frame = 0
    }
    seen = new Set()
    nums.clear()
    tweens.clear()
    marks.clear()
  }
  const nodes = Array.from(root.querySelectorAll<HTMLElement>('[data-k]'))
  if (settled) {
    let order = 0
    for (const node of nodes) {
      const key = node.dataset.k ?? ''
      if (seen.has(key)) continue
      const at = now + Math.min(order++, STAGGER_MAX) * STAGGER_MS
      marks.set(`${key} enter`, { key, cls: 'enter', at })
    }
  }
  seen = new Set(nodes.map((node) => node.dataset.k ?? ''))
  for (const [id, mark] of marks) if (now - mark.at > MARK_MS) marks.delete(id)
  if (marks.size)
    for (const node of nodes) {
      const key = node.dataset.k ?? ''
      for (const mark of marks.values()) if (mark.key === key) apply(node, mark, now)
    }

  // Числа: первое появление на экране — счёт от нуля, перемена — от того, что сейчас на экране.
  const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
  for (const node of Array.from(root.querySelectorAll<HTMLElement>('[data-num]'))) {
    const key = node.dataset.num ?? ''
    const to = Number(node.dataset.val)
    if (!Number.isFinite(to)) continue
    const before = nums.get(key)
    nums.set(key, to)
    if (before === to || still) continue
    const running = tweens.get(key)
    tweens.set(key, { from: running ? valueAt(running, now) : (before ?? 0), to, at: now })
  }
  for (const arc of Array.from(root.querySelectorAll<SVGElement>('[data-ring]'))) {
    const key = arc.dataset.ring ?? ''
    const value = Number(arc.dataset.val)
    if (key && tweens.has(key)) continue
    // Маленькие кольца без счёта: на свежем экране въезжают (переход в CSS), на показанном — сразу.
    if (settled || still) setRing(arc, value)
    else requestAnimationFrame(() => setRing(arc, value))
  }
  if (paintNumbers(root, now)) loop(root)
  syncLoops()
}

// Кнопка копирования: на мгновение галочка вместо значка.
const copiedTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>()
export function flashCopied(node: HTMLElement): void {
  node.classList.add('copied')
  clearTimeout(copiedTimers.get(node))
  copiedTimers.set(
    node,
    setTimeout(() => node.classList.remove('copied'), 1400)
  )
}
