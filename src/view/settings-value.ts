// Режим вопросов из настроек Orca: неизвестное — режим по умолчанию.
import { DEFAULT_QUESTION_MODE, QUESTION_MODES, type QuestionMode } from '../shared/question-modes.ts'

export function asQuestionModeView(value: unknown): QuestionMode {
  return (QUESTION_MODES as readonly unknown[]).includes(value) ? (value as QuestionMode) : DEFAULT_QUESTION_MODE
}
