import { tr } from './i18n.ts'
// Что агент делает, задав вопрос (перенос P/shared/question-modes.ts). Режим выбирают в
// настройках Orca; его читают CLI, настройки и панель. Тексты для агента — дословно из Paseo.
export const QUESTION_MODES = ['stop', 'work-around', 'keep-building'] as const
export type QuestionMode = (typeof QUESTION_MODES)[number]

// Также то, что значит пропавшая или битая копия настройки.
export const DEFAULT_QUESTION_MODE: QuestionMode = 'work-around'

// Открытый вопрос на панели: агент остановил всю работу, держит то, что от ответа зависит, или
// строит свою рекомендацию.
export type QuestionState = 'stopped' | 'waiting' | 'building'

interface QuestionModeRules {
  label: string
  hint: string
  // Что агент делает до ответа. `question ask` печатает это после "Mode: <label>."
  askRule(question: { recommend: string; big: boolean }): string
  state(big: boolean): QuestionState
}

const HOLD =
  "Build no option before the answer, not even your recommendation. Work on everything the question doesn't affect. If nothing else is left, end your turn, tell the user in chat which questions you're waiting on, and leave the run open."

export const QUESTION_MODE_RULES: Record<QuestionMode, QuestionModeRules> = {
  stop: {
    label: 'Stop',
    hint: 'Agents stop all work when they ask, until you answer.',
    askRule: () =>
      "Ask any other questions you already have, then stop all work and resume only after an answer. End your turn now, tell the user in chat which questions you're waiting on, and leave the run open.",
    state: () => 'stopped'
  },
  'work-around': {
    label: 'Work around',
    hint: 'Agents hold what your answer affects and keep working on the rest.',
    askRule: () => HOLD,
    state: () => 'waiting'
  },
  'keep-building': {
    label: 'Keep building',
    hint: 'Agents build their recommended option while you decide, and change course if you pick another. Big questions still wait.',
    askRule: ({ recommend, big }) =>
      big
        ? `This question is big, so hold it like Work around. ${HOLD}`
        : `Build ${recommend} now and keep working. If the user picks another option, undo the work built on ${recommend} and build their choice first. If the rest of the work is done while it's still open, leave it open and tell the user in chat; don't withdraw it.`,
    state: (big) => (big ? 'waiting' : 'building')
  }
}

// Подписи режимов в настройках Orca и на панели.
export const QUESTION_MODE_LABELS_RU: Record<QuestionMode, { label: string; hint: string }> = {
  stop: { get label() { return tr('Остановиться') }, get hint() { return tr('Задав вопрос, агент останавливает всю работу до вашего ответа.') } },
  'work-around': { get label() { return tr('Работать в обход') }, get hint() { return tr('Агент не трогает то, что зависит от ответа, и делает остальное.') } },
  'keep-building': {
    get label() { return tr('Строить дальше') },
    get hint() { return tr('Агент строит рекомендованный вариант, пока вы решаете, и переделывает, если выберете другой. Большие вопросы всё равно ждут.') }
  }
}
