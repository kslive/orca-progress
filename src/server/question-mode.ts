// Режим вопросов живёт в настройках плагина Orca, которые читает только воркер. Он копирует режим
// в файл, который CLI и MCP-сервер читают сами (перенос P/server/question-mode.ts). Нет файла или
// он битый — режим по умолчанию, так что агент никогда не строит раньше пользователя.
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_QUESTION_MODE, QUESTION_MODES, type QuestionMode } from '../shared/question-modes.ts'
import { stateRoot } from './paths.ts'
import { removeIn, writeFileIn } from './system.ts'

const SETTINGS_NAME = 'settings.json'

export function questionModePath(home = homedir()): string {
  return join(stateRoot(home), SETTINGS_NAME)
}

export async function readQuestionMode(home = homedir()): Promise<QuestionMode> {
  try {
    const parsed = JSON.parse(await readFile(questionModePath(home), 'utf8')) as { questionMode?: unknown }
    return (QUESTION_MODES as readonly unknown[]).includes(parsed.questionMode) ? (parsed.questionMode as QuestionMode) : DEFAULT_QUESTION_MODE
  } catch {
    return DEFAULT_QUESTION_MODE
  }
}

export async function writeQuestionMode(mode: QuestionMode, home = homedir()): Promise<void> {
  await writeFileIn(stateRoot(home), SETTINGS_NAME, `${JSON.stringify({ questionMode: mode })}\n`, { atomic: true, mode: 0o600 })
}

// Когда плагин выключают, копию удаляем: агенты возвращаются к режиму по умолчанию.
export async function removeQuestionMode(home = homedir()): Promise<void> {
  await removeIn(stateRoot(home), SETTINGS_NAME)
}

export function asQuestionMode(value: unknown): QuestionMode {
  return (QUESTION_MODES as readonly unknown[]).includes(value) ? (value as QuestionMode) : DEFAULT_QUESTION_MODE
}
