import { tr, language } from '../../shared/i18n.ts'
// Markup helpers for orca-ui.css. Escape dynamic text before composing HTML.

export type Tone = 'success' | 'warning' | 'danger' | 'accent' | 'muted'
export type Data = Record<string, string | number | boolean | null | undefined>

export function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** data-* атрибуты: { act: 'open', id: 'T01' } → ` data-act="open" data-id="T01"`. */
export function data(values: Data = {}): string {
  return Object.entries(values)
    .filter(([, value]) => value !== undefined && value !== null && value !== false)
    .map(([key, value]) => ` data-${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}="${esc(value === true ? '' : value)}"`)
    .join('')
}

const cls = (...names: (string | false | null | undefined)[]): string => names.filter(Boolean).join(' ')

/** Значок в рамке 24px. inner — готовый svg, буква («A», «Q1») или спиннер. */
export function ico(inner: string, tone?: Tone, plain = false): string {
  return `<span class="${cls('ico', tone && `t-${tone}`, plain && 'plain')}" aria-hidden="true">${inner}</span>`
}

export function spinner(): string {
  return `<span class="spinner" role="img" aria-label="${tr('Работает')}"></span>`
}

export function dot(tone?: Tone, label?: string): string {
  return `<i class="${cls('dot', tone && `t-${tone}`)}"${label ? ` role="img" aria-label="${esc(label)}"` : ' aria-hidden="true"'}></i>`
}

export function pill(count: number | string, tone?: 'warning' | 'danger'): string {
  return `<span class="${cls('pill', tone)}">${esc(count)}</span>`
}

export function chip(text: string, icon = ''): string {
  return `<span class="chip">${icon}${esc(text)}</span>`
}

/** Полоска 38×5 в строке; percent 0–100. Ширину ставит код панели через data-w (стилей в атрибутах нет). */
export function bar(percent: number, tone?: 'ink' | 'accent' | 'warning' | 'danger'): string {
  const w = Math.max(0, Math.min(100, Math.round(percent * 10) / 10))
  return `<span class="${cls('bar', tone)}" aria-hidden="true"><b data-w="${w}"></b></span>`
}

export type RowOptions = {
  /** готовая разметка значка: ico(...) */
  icon?: string
  /** название (экранируется) */
  name: string
  /** серая часть названия после « · » */
  dim?: string
  /** готовая разметка вместо name (уже экранированная) */
  nameHtml?: string
  /** подстрока под названием (экранируется) или готовая разметка в lineHtml */
  line?: string
  lineHtml?: string
  /** вторая подстрока */
  line2Html?: string
  /** серая мета справа */
  meta?: string
  metaHtml?: string
  /** полоска справа */
  barHtml?: string
  /** жирное значение справа */
  val?: string
  valMuted?: boolean
  /** свой хвост справа (кнопки-значки) */
  tailHtml?: string
  /** переход по нажатию: строка становится кнопкой и получает › */
  act?: Data
  chevron?: boolean
  /** название в две строки */
  wrap?: boolean
  strong?: boolean
  done?: boolean
  struck?: boolean
  selected?: boolean
  title?: string
  extraClass?: string
}

export function row(o: RowOptions): string {
  const tall = Boolean(o.line || o.lineHtml || o.line2Html || o.wrap)
  const nameInner = o.nameHtml ?? `${esc(o.name)}${o.dim ? `<span class="dim"> · ${esc(o.dim)}</span>` : ''}`
  const name = `<span class="${cls('name', o.wrap && 'wrap', o.strong && 'strong', o.done && 'done', o.struck && 'struck')}">${nameInner}</span>`
  const line = o.lineHtml ?? (o.line ? esc(o.line) : '')
  const lines = `${line ? `<span class="line">${line}</span>` : ''}${o.line2Html ? `<span class="line">${o.line2Html}</span>` : ''}`
  const meta = o.metaHtml ?? (o.meta ? esc(o.meta) : '')
  const go = Boolean(o.act)
  const chevron = o.chevron ?? go
  const inner = `${o.icon ?? ''}<span class="main">${name}${lines}</span>${meta ? `<span class="meta">${meta}</span>` : ''}${o.barHtml ?? ''}${
    o.val !== undefined ? `<span class="${cls('val', o.valMuted && 'muted')}">${esc(o.val)}</span>` : ''
  }${o.tailHtml ? `<span class="tail">${o.tailHtml}</span>` : ''}${chevron ? `<span class="chev" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m9 18 6-6-6-6"/></svg></span>` : ''}`
  const classes = cls('row', tall && 'tall', go && 'go', o.selected && 'sel', o.extraClass)
  const title = o.title ? ` title="${esc(o.title)}"` : ''
  // Строка с кнопками внутри не может быть <button>: тогда это div с role=button.
  if (go && o.tailHtml) return `<div class="${classes}" role="button" tabindex="0"${data(o.act)}${title}>${inner}</div>`
  if (go) return `<button type="button" class="${classes}"${data(o.act)}${title}>${inner}</button>`
  return `<div class="${classes}"${title}>${inner}</div>`
}

/** Подпись группы: «ВОПРОСЫ 2». right — готовая разметка справа. collapse — группа сворачивается. */
export function groupHeader(label: string, opts: { count?: number | string; countTone?: 'warning' | 'danger'; right?: string; collapse?: { act: Data; open: boolean } } = {}): string {
  const count = opts.count !== undefined && opts.count !== '' ? pill(opts.count, opts.countTone) : ''
  if (opts.collapse)
    return `<button type="button" class="group-h" aria-expanded="${opts.collapse.open}"${data(opts.collapse.act)}><svg class="caret" viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>${esc(label)}${count}${opts.right ? `<span class="right">${opts.right}</span>` : ''}</button>`
  return `<div class="group-h">${esc(label)}${count}${opts.right ? `<span class="right">${opts.right}</span>` : ''}</div>`
}

/** Переключатель как «Подробно | Компактно». */
export function seg<T extends string>(act: string, items: { id: T; label: string; count?: number }[], selected: T, extra: Data = {}): string {
  return `<div class="seg" role="tablist">${items
    .map(
      (item) =>
        `<button type="button" role="tab" aria-selected="${item.id === selected}" class="${item.id === selected ? 'on' : ''}"${data({ act, id: item.id, ...extra })}>${esc(item.label)}${
          item.count !== undefined ? `<span class="n">${esc(item.count)}</span>` : ''
        }</button>`
    )
    .join('')}</div>`
}

/** Выбор одного варианта: строки с подсказкой и галочкой. */
export function choices<T extends string>(act: string, items: { id: T; label: string; hint?: string }[], selected: T): string {
  return `<div role="radiogroup">${items
    .map((item) => {
      const on = item.id === selected
      return `<button type="button" role="radio" aria-checked="${on}" class="${cls('row', 'go', 'choice', item.hint && 'tall', on && 'on')}"${data({ act, id: item.id })}><span class="main"><span class="name">${esc(item.label)}</span>${
        item.hint ? `<span class="line wrap">${esc(item.hint)}</span>` : ''
      }</span><span class="check" aria-hidden="true">${on ? '<svg viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg>' : ''}</span></button>`
    })
    .join('')}</div>`
}

/** Подзаголовок экрана-перехода: «‹ Назад» и подпись справа. */
export function subhead(backLabel: string, right = '', backAct: Data = { act: 'back' }): string {
  return `<div class="subhead"><button type="button" class="back"${data(backAct)}><svg viewBox="0 0 24 24"><path d="m15 18-6-6 6-6"/></svg><span>${esc(backLabel)}</span></button>${
    right ? `<span class="right">${right}</span>` : ''
  }</div>`
}

/** Пустое состояние: значок, жирная строка, серый текст. */
export function empty(iconSvg: string, title: string, textHtml = ''): string {
  return `<div class="empty">${ico(iconSvg, 'muted')}<span class="main"><span class="name">${esc(title)}</span>${textHtml ? `<span class="line">${textHtml}</span>` : ''}</span></div>`
}

/**
 * Полоса заготовки, пока данные в пути (мерцает общим бликом, см. .sk в orca-ui.css). `cls` — размер и ширина:
 * w30…w90. Для чтения с экрана заготовке нужна подпись: srOnly('Загружаю…').
 */
export function sk(cls = ''): string {
  return `<span class="sk${cls ? ` ${cls}` : ''}" aria-hidden="true"></span>`
}

/** Текст только для чтения с экрана (VoiceOver), на экране его нет. */
export function srOnly(text: string): string {
  return `<span class="sr-only" role="status">${esc(text)}</span>`
}

/** Ставит ширину полосок по data-w (CSP: без inline-стилей). Вызывать после каждой отрисовки. */
export function applyGeometry(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>('[data-w]').forEach((el) => {
    const w = `${el.dataset.w}%`
    if (el.style.width !== w) requestAnimationFrame(() => (el.style.width = w))
  })
  root.querySelectorAll<HTMLElement>('[data-flex]').forEach((el) => {
    const f = el.dataset.flex ?? '1'
    if (el.style.flexGrow !== f) el.style.flex = `${f} 1 0`
  })
}

/** Время для людей: «только что», «5 мин назад», «2 ч назад», «вчера», «4 дек». */
export function ago(ms: number | null | undefined, now = Date.now()): string {
  if (!ms || !Number.isFinite(ms)) return ''
  const s = Math.max(0, Math.round((now - ms) / 1000))
  if (s < 45) return tr('только что')
  const m = Math.round(s / 60)
  if (m < 60) return tr('{0} мин назад', m)
  const h = Math.round(m / 60)
  if (h < 24) return tr('{0} ч назад', h)
  const d = Math.round(h / 24)
  if (d === 1) return tr('вчера')
  if (d < 7) return tr('{0} дн назад', d)
  return new Date(ms).toLocaleDateString(language() === 'ru' ? 'ru-RU' : 'en-US', { day: 'numeric', month: 'short' }).replace('.', '')
}

/** Длительность: 45 → «45 мин», 90 → «1 ч 30 мин», 0.5 → «<1 мин». */
export function minutes(total: number): string {
  if (!Number.isFinite(total) || total <= 0) return tr('0 мин')
  if (total < 1) return tr('<1 мин')
  const m = Math.round(total)
  if (m < 60) return tr('{0} мин', m)
  const h = Math.floor(m / 60)
  const rest = m % 60
  return rest ? tr('{0} ч {1} мин', h, rest) : tr('{0} ч', h)
}
