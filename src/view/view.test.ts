// Разметка панели без Orca: Markdown, куда ведут строки вложений, ответы одним нажатием, листание
// картинок, значок с вопросами других Маков, поиск пространства чата другого Мака.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EMPTY_DASHBOARD, type Dashboard, type Question } from '../shared/dashboard.ts'
import { INLINE_MAX, linkTarget, markdownImageSources, markdownTargets, openWay, safeInner } from '../shared/opening.ts'
import { STATUS_TOOLTIP_MAX, withRemoteQuestions } from '../shared/ru.ts'
import { findWorkspaceFor, worktreePath } from '../server/remote.ts'
import { markdown } from './markdown.ts'
import { attachmentAct, type DashboardOk, galleryOf, type Model, neighbour, PAGE, quickAnswers, renderScreen, whatsNewUnseen } from './render.ts'
import { changeClass, signatures } from './motion.ts'
import { newerSeen, WHATS_NEW } from './whats-new.ts'

test('Markdown: таблицы, ссылки, картинки, списки, цитаты и экранирование', () => {
  const html = markdown(
    [
      '# Итог',
      'Текст **жирный**, *курсив*, ~~старое~~, `a<b` и snake_case_name.',
      '',
      '| Колонка | Число |',
      '|:--|--:|',
      '| a \\| b | 1 |',
      '',
      '- [x] сделано',
      '- пункт',
      '  1. вложенный',
      '',
      '> цитата',
      '',
      '---',
      '[сайт](https://example.com) [файл](docs/b.md) ![схема](img/a.png) ![сеть](https://example.com/a.png) <script>alert(1)</script>'
    ].join('\n'),
    { images: { 'img/a.png': 'data:image/png;base64,AAA' }, linkRef: 'D1' }
  )
  assert.match(html, /<p class="md-h md-h1">Итог<\/p>/)
  assert.match(html, /<b>жирный<\/b>, <i>курсив<\/i>, <s>старое<\/s>, <code>a&lt;b<\/code> и snake_case_name/)
  assert.match(html, /<th class="a-left">Колонка<\/th><th class="a-right">Число<\/th>/)
  assert.match(html, /<td class="a-left">a \| b<\/td>/)
  assert.match(html, /<li class="task"><span class="md-task on"/)
  assert.match(html, /<li>пункт<ol><li>вложенный<\/li><\/ol><\/li>/)
  assert.match(html, /<blockquote><p>цитата<\/p><\/blockquote><hr>/)
  assert.match(html, /data-act="open-url" data-url="https:\/\/example.com"/)
  assert.match(html, /data-act="open-link" data-ref="D1" data-href="docs\/b.md"/)
  assert.match(html, /<img class="md-img" alt="схема" src="data:image\/png;base64,AAA">/)
  assert.match(html, /Картинка: сеть/)
  assert.doesNotMatch(html, /<script>/)
  // Без вложения-источника ссылка на файл остаётся текстом.
  assert.match(markdown('[файл](docs/b.md)'), /md-a-off/)
})

test('как открывается файл и что значит ссылка', () => {
  assert.equal(openWay('/a/report.html'), 'tab')
  assert.equal(openWay('/a/report.html', { source: true }), 'editor')
  assert.equal(openWay('/a/doc.pdf'), 'tab')
  assert.equal(openWay('/a/clip.mov'), 'tab')
  assert.equal(openWay('/a/voice.m4a'), 'tab')
  assert.equal(openWay('/a/shot.png'), 'tab')
  assert.equal(openWay('/a/main.go'), 'editor')
  assert.equal(openWay('/a/notes.md'), 'editor')
  assert.equal(openWay('/a/app.dmg'), 'finder')
  assert.equal(openWay('/a/dir', { folder: true }), 'tab')
  assert.equal(safeInner('sub/a.png'), true)
  assert.equal(safeInner('../a.png'), false)
  assert.equal(safeInner('/etc/passwd'), false)
  assert.equal(linkTarget('img/%D0%B0.png#x'), 'img/а.png')
  assert.equal(linkTarget('https://example.com'), null)
  assert.equal(linkTarget('#раздел'), null)
  assert.deepEqual(markdownImageSources('![a](a.png) ![b](https://example.com/b.png) ![c](c.txt) ![d](<d d.png>)'), ['a.png'])
  // Путь от корня — не ссылка на соседний файл.
  assert.equal(linkTarget('/etc/passwd'), null)
  assert.equal(linkTarget('../img/a.png'), '../img/a.png')
})

test('ссылки файла для проверки воркером — тем же разбором, что у панели; огромная строка — простым текстом', () => {
  assert.deepEqual(markdownTargets('[a](docs/a.md) ![b](img/b.png "заголовок")\n[[вложенная] ссылка](c.md) [не ссылка] (d.md)'), [
    { href: 'docs/a.md', image: false },
    { href: 'img/b.png', image: true },
    { href: 'c.md', image: false }
  ])
  const flood = '['.repeat(256 * 1024)
  const started = Date.now()
  assert.equal(markdown(flood), `<div class="md"><p>${flood}</p></div>`)
  assert.deepEqual(markdownTargets(flood), [])
  const line = '!['.repeat(INLINE_MAX / 2 - 1)
  markdown(line)
  markdownTargets(line)
  assert.ok(Date.now() - started < 2000, `${Date.now() - started} мс`)
})

test('отметка «Что нового» только растёт', () => {
  const latest = WHATS_NEW[0].id
  assert.equal(newerSeen(latest, ''), latest)
  assert.equal(newerSeen('', latest), latest)
  assert.equal(newerSeen(null, ''), '')
  assert.equal(newerSeen(latest, null), latest)
  assert.equal(newerSeen('старое', latest), latest)
})

const question = (over: Partial<Question> = {}): Question =>
  ({
    id: 'Q1',
    title: 'Формат дат',
    question: 'Какой формат дат?',
    options: [
      { letter: 'A', label: 'ISO 8601' },
      { letter: 'B', label: 'ДД.ММ.ГГГГ' }
    ],
    recommended: 'A',
    askedAt: '2026-12-06T10:00:00.000Z',
    files: [],
    state: 'waiting',
    ...over
  }) as unknown as Question

function model(dashboard: Partial<Dashboard>, over: Partial<Model> = {}): Model {
  const reply: DashboardOk = {
    version: 'v',
    sessionId: 's1',
    hostId: null,
    chat: null,
    configured: true,
    dashboard: { ...EMPTY_DASHBOARD, ...dashboard } as Dashboard,
    panelOpened: true,
    file: '~/.local/state/orca-progress/s1/progress.jsonl',
    root: '/w',
    followed: null
  }
  return {
    now: Date.parse('2026-12-06T10:30:00.000Z'),
    narrow: false,
    stack: [{ kind: 'home' }],
    direction: 'none',
    target: null,
    data: { loading: false, reply },
    runs: { loading: false },
    historyTab: 'activity',
    historyLimit: { activity: PAGE, answered: PAGE, deliverables: PAGE },
    finishedShown: false,
    ticketTabs: new Map(),
    macsFinishedShown: new Set(),
    previews: new Map(),
    folders: new Map(),
    settings: null,
    saveRuns: null,
    whatsNewSeen: null,
    busy: new Set(),
    ...over
  }
}

test('«Ранее в этом чате» отделяет старые результаты от текущих, даже с тем же D1', () => {
  const current = { id: 'D1', title: 'Свежий', path: 'a.png', addedAt: '2026-12-06T10:27:00.000Z' }
  const m = model({ deliverables: [current] }, { historyTab: 'deliverables' })
  const data = m.data.reply as DashboardOk
  data.resultRun = '30-100'
  data.earlierCount = 1
  const html = () => renderScreen(m).map((part) => part.html).join('')
  assert.match(html(), /Ранее в этом чате/)
  assert.match(html(), /data-ref="D1@30-100"/)
  assert.doesNotMatch(html(), /D1@1-80/)
  m.earlier = { loading: false, entries: [{ ...current, id: 'D1@1-80', title: 'Прошлый', runTitle: 'Задача A' }] }
  assert.match(html(), /data-ref="D1@1-80"/)
  assert.match(html(), /Задача A/)
  assert.deepEqual(galleryOf(m, 'D1@30-100'), ['D1@30-100'])
  assert.deepEqual(galleryOf(m, 'D1@1-80'), ['D1@1-80'])
  data.dashboard.deliverables = []
  assert.match(html(), /Ранее в этом чате/)
  assert.doesNotMatch(html(), /Свежий/)
})

test('ответ одним нажатием: кнопки вариантов, пока ответа нет', () => {
  const m = model({})
  const html = quickAnswers(m, question())
  assert.match(html, /data-act="send-choice" data-id="Q1" data-letter="A"/)
  assert.match(html, /class="qa rec"/)
  assert.match(html, /ДД\.ММ\.ГГГГ/)
  assert.equal(quickAnswers(m, question({ given: { answer: { choice: 'A' }, state: 'queued' } } as never)), '')
  assert.equal(quickAnswers(m, question({ answer: { choice: 'A', at: '2026-12-06T10:10:00.000Z' } } as never)), '')
  const many = 'ABCDE'.split('').map((letter) => ({ letter, label: letter }))
  assert.equal(quickAnswers(m, question({ options: many } as never)), '')
})

test('строки вложений: папка и картинка — в панели, страница и PDF — вкладкой', () => {
  assert.equal(attachmentAct({ ref: 'D1', title: 'Папка', path: 'shots/', kind: 'folder' }).act.to, 'folder')
  assert.equal(attachmentAct({ ref: 'D2', title: 'Снимок', path: 'a.png' }).act.to, 'preview')
  assert.equal(attachmentAct({ ref: 'D3', title: 'Спека', path: 'spec.md' }).act.to, 'preview')
  assert.equal(attachmentAct({ ref: 'D4', title: 'Отчёт', path: 'report.html' }).act.act, 'open-file')
  assert.equal(attachmentAct({ ref: 'D5', title: 'PDF', path: 'doc.pdf' }).act.act, 'open-file')
  assert.equal(attachmentAct({ ref: 'D6', title: 'Сайт', url: 'https://example.com' }).act.act, 'open-url')
})

test('превью листает соседние картинки списка по кругу', () => {
  const deliverables = [
    { id: 'D3', title: 'Третий', path: 'c.png', addedAt: '2026-12-06T10:03:00.000Z' },
    { id: 'D2', title: 'Отчёт', path: 'r.html', addedAt: '2026-12-06T10:02:00.000Z' },
    { id: 'D1', title: 'Первый', path: 'a.png', addedAt: '2026-12-06T10:01:00.000Z' }
  ]
  const m = model({ deliverables } as never)
  assert.deepEqual(galleryOf(m, 'D3'), ['D3', 'D1'])
  assert.deepEqual(neighbour(m, 'D3', 1), { ref: 'D1', title: 'Первый' })
  assert.deepEqual(neighbour(m, 'D3', -1), { ref: 'D1', title: 'Первый' })
  assert.equal(neighbour(m, 'D2', 1), null)
  // Картинки папки — по её списку.
  m.folders.set('D9', { entries: [{ ref: 'D9/a.png', name: 'a.png', folder: false }, { ref: 'D9/b.txt', name: 'b.txt', folder: false }, { ref: 'D9/c.jpg', name: 'c.jpg', folder: false }], truncated: false })
  assert.deepEqual(galleryOf(m, 'D9/c.jpg'), ['D9/a.png', 'D9/c.jpg'])
  m.stack = [{ kind: 'home' }, { kind: 'preview', ref: 'D3', title: 'Третий' }]
  m.previews.set('D3', { kind: 'image', dataUrl: 'data:image/png;base64,AAA' })
  const html = renderScreen(m)
    .map((part) => part.html)
    .join('')
  assert.match(html, /1 из 2/)
  assert.match(html, /Во весь экран/)
  // Код страницы (с другого Мака) — отдельное превью текстом, без листания.
  m.stack = [{ kind: 'home' }, { kind: 'preview', ref: 'D2', title: 'Отчёт', source: true }]
  m.previews.set('src:D2', { kind: 'text', text: '<h1>Отчёт</h1>', truncated: false, markdown: false })
  const source = renderScreen(m)
    .map((part) => part.html)
    .join('')
  assert.match(source, /&lt;h1&gt;Отчёт&lt;\/h1&gt;/)
  assert.match(source, /Открыть страницу/)
  assert.doesNotMatch(source, /из 2/)
})

test('экраны папки и «Что нового» рисуются; точка «нового» горит, пока экран не открыт', () => {
  const m = model({}, { stack: [{ kind: 'home' }, { kind: 'folder', ref: 'D1', title: 'shots/' }] })
  m.folders.set('D1', { entries: [{ ref: 'D1/old', name: 'old', folder: true }, { ref: 'D1/a.png', name: 'a.png', folder: false }], truncated: false })
  const folder = renderScreen(m)
    .map((part) => part.html)
    .join('')
  assert.match(folder, /data-to="folder" data-ref="D1\/old"/)
  assert.match(folder, /data-want="D1\/a.png"/)
  assert.match(folder, /Открыть во вкладке Orca/)
  m.whatsNewSeen = ''
  assert.equal(whatsNewUnseen(m), true)
  m.whatsNewSeen = WHATS_NEW[0].id
  assert.equal(whatsNewUnseen(m), false)
  m.stack = [{ kind: 'home' }, { kind: 'settings' }, { kind: 'whatsnew' }]
  assert.match(
    renderScreen(m)
      .map((part) => part.html)
      .join(''),
    /Что нового/
  )
})

test('значок: вопросы с других Маков добавляются к своим', () => {
  const remote = [
    { label: 'Atlas', questions: 1 },
    { label: 'Delta', questions: 0 }
  ]
  assert.deepEqual(withRemoteQuestions(null, 'Прогресс', []).pill, null)
  assert.deepEqual(withRemoteQuestions(null, 'Прогресс', remote).pill, { mode: 'attention', label: '1 вопрос на Atlas', icon: 'questions' })
  const both = withRemoteQuestions({ mode: 'attention', label: '2 вопроса', icon: 'questions' }, 'Прогресс', [...remote, { label: 'Mac mini', questions: 3 }])
  assert.equal(both.pill?.label, '2 вопроса · ещё 4 на других Маках')
  assert.match(both.tooltip, /Atlas: 1 вопрос, Mac mini: 3 вопроса/)
  assert.ok(withRemoteQuestions(null, '', [{ label: 'Очень длинное имя Мака, которое не влезет никуда вообще', questions: 2 }]).pill!.label.length <= 64)
  const many = Array.from({ length: 30 }, (_, index) => ({ label: `Мак номер ${index + 1}`, questions: 1 }))
  assert.ok(withRemoteQuestions(null, 'Прогресс: 3 тикета в работе', many).tooltip.length <= STATUS_TOOLTIP_MAX)
})

test('пространство чата другого Мака: тот же сервер и тот же путь', () => {
  const rows = [
    { id: 'local-1', path: '/Users/me/app', hostId: 'local' },
    { id: 'atlas-1', path: '/Users/me/app', hostId: 'runtime:env-atlas' },
    { id: 'delta-1', path: '/Users/me/app', hostId: 'runtime:env-delta' }
  ]
  assert.equal(worktreePath('repo-1::/Users/me/app/'), '/Users/me/app')
  assert.equal(worktreePath(null), null)
  assert.equal(findWorkspaceFor(rows, { hostId: 'env-atlas', worktreeId: 'repo-1::/Users/me/app' }), 'atlas-1')
  assert.equal(findWorkspaceFor(rows, { hostId: 'env-other', worktreeId: 'repo-1::/Users/me/app' }), null)
  assert.equal(findWorkspaceFor(rows.slice(0, 2), { hostId: 'env-other', worktreeId: 'repo-1::/Users/me/app' }), 'atlas-1')
  assert.equal(findWorkspaceFor(rows, { hostId: 'env-atlas', worktreeId: 'repo-1::/Users/me/other' }), null)
})

test('заготовка, пока ответ чата в пути: полосы на местах прогона, кнопки шапки на месте, без крутилки', () => {
  const waiting = model({}, { data: { loading: true } })
  const home = renderScreen(waiting)
  const html = home.map((part) => part.html).join('\n')
  assert.deepEqual(
    home.map((part) => part.key),
    ['head', 'summary', 'tickets'],
    'те же места, что у прогона: ответ встаёт на них без скачка'
  )
  assert.match(html, /class="sk sk-head"/, 'на месте названия чата — полоса')
  assert.match(html, /class="sk sk-h w70"/)
  assert.match(html, /class="sk sk-meter"/)
  assert.equal((html.match(/class="row sk-row"/g) ?? []).length, 4)
  assert.match(html, /<span class="sr-only" role="status">Загружаю прогресс…<\/span>/, 'для чтения с экрана — подпись')
  assert.match(html, /aria-label="Все Маки"/, 'кнопки шапки работают и во время загрузки')
  assert.doesNotMatch(html, /class="spinner"/)
  const ticket = renderScreen(model({}, { data: { loading: true }, stack: [{ kind: 'home' }, { kind: 'ticket', id: 'T01' }] }))
    .map((part) => part.html)
    .join('\n')
  assert.match(ticket, /class="row sk-row"/, 'экран тикета до ответа — заготовка, а не «Нет данных»')
  assert.doesNotMatch(ticket, /Нет данных/)
  const failed = renderScreen(model({}, { data: { loading: false, error: 'Orca не ответила' } }))
    .map((part) => part.html)
    .join('\n')
  assert.match(failed, /Не удалось прочитать прогресс/)
  assert.doesNotMatch(failed, /class="sk /, 'ошибка — не заготовка')
})

test('движение: строка отмечается только по настоящей перемене данных', () => {
  const ticket = (status: string) => ({ id: 'T01', title: 'Тикет 01: Экспорт', estimateMin: 30, status, statusSince: '2026-12-06T10:00:00.000Z', history: [] })
  const before = signatures({ ...EMPTY_DASHBOARD, tickets: [ticket('working')] } as unknown as Dashboard)
  const after = signatures({ ...EMPTY_DASHBOARD, tickets: [ticket('done')] } as unknown as Dashboard)
  assert.equal(changeClass('t:T01', before.get('t:T01'), after.get('t:T01')!), 'became-done')
  assert.equal(changeClass('t:T01', 'working|', 'working|stuck'), 'became-stuck')
  assert.equal(changeClass('t:T01', 'working|', 'working|'), null, 'та же строка при перерисовке — без анимации')
  assert.equal(changeClass('q:Q2', undefined, 'waiting|'), 'is-new')
  assert.equal(changeClass('gh:questions', undefined, '1'), null, 'группа только появилась — счётчик не прыгает')
  assert.equal(changeClass('gh:questions', '1', '2'), 'bump')
  assert.equal(changeClass('fold', '2', '3'), 'became-done')
  // Строки тикетов, вопросов и записей несут ключ, по которому их находит motion.ts.
  const html = renderScreen(model({ tickets: [ticket('working')], questions: { open: [question()], answered: [] }, activity: [{ id: 'A1', text: 'Запись', at: '2026-12-06T10:10:00.000Z' }] } as never))
    .map((part) => part.html)
    .join('')
  assert.match(html, /data-k="t:T01"/)
  assert.match(html, /data-k="q:Q1"/)
  assert.match(html, /data-k="a:A1"/)
})
