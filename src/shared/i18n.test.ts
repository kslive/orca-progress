import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { OrcaWorkerApi } from 'orca/worker'
import { language, preference, resolveLanguage, setLanguage, tr } from './i18n.ts'
import { english } from './messages.ts'
import { connectWorkerLanguage } from './locale-worker.ts'
import { languagePicker } from '../view/locale-panel.ts'
import { stageLabel, STATUS, formatMinutesRu, formatPercentRu, headlineDone, questionCount, questionsWaiting } from './ru.ts'

test('follow the Orca locale unless a specific language is selected', () => {
  for (const tag of ['ru', 'ru-RU', 'RU_ru', ' ru-UA ']) assert.equal(resolveLanguage('auto', tag), 'ru')
  for (const tag of ['en', 'en-US', 'de-DE', 'zh-Hans', 'rubbish']) assert.equal(resolveLanguage('auto', tag), 'en')
  assert.equal(preference('invalid'), 'auto')
  assert.equal(resolveLanguage(undefined, 'ru'), 'ru')
  assert.equal(resolveLanguage('auto', undefined), 'ru')
  assert.equal(resolveLanguage('en', 'ru-RU'), 'en')
  assert.equal(resolveLanguage('ru', 'en-US'), 'ru')
})

test('all English messages preserve the original placeholders', () => {
  const slots = (text: string) => (text.match(/\{\d+\}/g) ?? []).sort()
  for (const [source, translated] of Object.entries(english)) {
    assert.ok(translated.trim().length, source)
    assert.doesNotMatch(translated, /\p{Script=Cyrillic}/u, source)
    assert.deepEqual(slots(translated), slots(source), source)
  }
})

test('only plugin labels are translated, even with text that looks like a placeholder', () => {
  const sample = 'Пример {0} {1} $& / Demo'
  const key = (Object.keys(english) as (keyof typeof english)[]).find(k => k.includes('{0}') && !k.includes('{1}'))!
  for (const lang of ['en', 'ru'] as const) {
    setLanguage(lang)
    assert.equal(tr(key, sample), (lang === 'en' ? english[key] : key).replace('{0}', () => sample))
    assert.ok(languagePicker().includes(lang === 'en' ? 'Match Orca' : 'Как в Orca'))
    assert.ok(languagePicker(true).includes('>' + lang.toUpperCase() + '<'))
  }
})

test('an explicit worker setting wins over the frame, even after a delayed settings read', async () => {
  setLanguage('ru')
  const updates: string[] = []
  const pending: ((value: string) => void)[] = []
  let report!: (locale: unknown) => void
  let change!: (event: { key: string }) => void
  let disposed = 0
  const stop = connectWorkerLanguage({
    panels: {
      handle(key: string, handler: typeof report) {
        assert.equal(key, 'language.sync')
        report = handler
        return { dispose() { disposed++ } }
      }
    },
    settings: {
      get(key: string) {
        assert.equal(key, 'language')
        return new Promise<string>(resolve => pending.push(resolve))
      },
      onDidChange(handler: typeof change) {
        change = handler
        return { dispose() { disposed++ } }
      }
    }
  } as unknown as OrcaWorkerApi, () => updates.push(language()))
  const flush = () => new Promise<void>(resolve => setImmediate(resolve))
  report('ru')
  change({ key: 'language' })
  pending[1]!('en')
  await flush()
  pending[0]!('ru')
  await flush()
  report('ru')
  assert.equal(language(), 'en')
  change({ key: 'language' })
  pending[2]!('auto')
  await flush()
  assert.equal(language(), 'ru')
  report('en')
  report('invalid')
  change({ key: 'other' })
  assert.equal(pending.length, 3)
  assert.equal(language(), 'en')
  change({ key: 'language' })
  stop()
  pending[3]!('ru')
  await flush()
  assert.equal(disposed, 2)
  assert.deepEqual(updates, ['en', 'ru', 'en'])
  setLanguage('ru')
})

test('headlines, status and fractions adapt on the next render', () => {
  setLanguage('en')
  assert.equal(STATUS.done, 'Done')
  assert.equal(tr('Все Маки'), 'All Macs')
  assert.equal(formatMinutesRu(61), '1 hr 1 min')
  assert.equal(formatPercentRu(25.1), '25.1%')
  assert.equal(questionCount(21), '21 questions')
  assert.equal(questionsWaiting(1), '1 question waiting for you')
  assert.equal(headlineDone(1, 1, 'шаг'), '1 of 1 step done')
  assert.equal(headlineDone(1, 21, 'Step'), '1 of 21 steps done')
  setLanguage('ru')
  assert.equal(STATUS.done, 'Готов')
  assert.equal(stageLabel('Verify'), 'Проверка')
  assert.equal(stageLabel('Check import'), 'Check import')
  assert.equal(formatPercentRu(25.1), '25,1%')
  assert.equal(questionCount(21), '21 вопрос')
  assert.equal(headlineDone(1, 2, 'Step'), 'Готово 1 из 2 шагов')
})
