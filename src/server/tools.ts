// Инструменты Progress для агентов (перенос P/server/tool.ts). В Paseo их вставлял хук
// agent.open.before; в Orca их отдаёт MCP-сервер плагина. Описание — сводка команды из --help, где
// флаги переименованы в поля инструмента. Каждый вызов — та же команда CLI для чата этого сервера.
import { DELIVERABLE_KINDS, TICKET_STATUSES } from '../shared/events.ts'
import type { ProgressToolName } from '../shared/tools.ts'
import { PROGRESS_TOOL_NAMES } from '../shared/tools.ts'
import { commandSummary } from './cli.ts'

type Schema = {
  type: 'object'
  properties: Record<string, JsonSchema>
  required?: string[]
  additionalProperties?: boolean
}
type JsonSchema = Record<string, unknown>

export type ToolDefinition = {
  name: ProgressToolName
  title: string
  description: string
  inputSchema: Schema
  // Аргументы команды orca-progress для проверенного ввода.
  args(input: Record<string, unknown>): string[]
  // Добавляется к выводу успешного вызова.
  note?: string
}

type Flags = Record<string, string | number | string[] | undefined>

// Флаги идут как --name=value, чтобы значение с "-" осталось значением; позиционные — после "--",
// чтобы заголовок с "-" не стал флагом.
export function commandArgs(command: string, positionals: string[], flags: Flags = {}): string[] {
  const options = Object.entries(flags).flatMap(([name, value]) => (value === undefined ? [] : [value].flat().map((entry) => `--${name}=${entry}`)))
  return [...command.split(' '), ...options, '--', ...positionals]
}

const FIELD_FOR_FLAG: Record<string, string> = { estimate: 'estimateMinutes', option: 'options', file: 'files' }
function toolSummary(command: string): string {
  return commandSummary(command).replace(
    /--([a-z]+(?:-[a-z]+)*)/g,
    (_, flag: string) => FIELD_FOR_FLAG[flag] ?? flag.replace(/-([a-z])/g, (_m, letter: string) => letter.toUpperCase())
  )
}

// Claude Code прячет поля инструмента, пока агент его не загрузил, и агент угадывает их имена.
export const ANSWER_NOTE =
  "When the user replies, record it with progress_question_answer: id is this question's reference, choice is the option letter or their own short answer, and words is what they said."

const str = (description?: string): JsonSchema => (description ? { type: 'string', description } : { type: 'string' })
const ticketId = (what: string) => str(`${what}, like T03`)
const estimate = { type: 'integer', description: 'Whole minutes, like 90' }
const status = { type: 'string', enum: [...TICKET_STATUSES] }
const LANGUAGE = " Write titles, notes and questions in the user's language."

function commandTool(
  name: ProgressToolName,
  title: string,
  command: string,
  properties: Record<string, JsonSchema>,
  required: string[],
  args: (input: Record<string, any>) => string[],
  note?: string
): ToolDefinition {
  return {
    name,
    title: `Progress: ${title}`,
    description: `Progress dashboard for this chat in Orca. ${toolSummary(command)}${command === 'show' ? '' : LANGUAGE}`,
    inputSchema: { type: 'object', properties, ...(required.length ? { required } : {}) },
    args,
    note
  }
}

const definitions: Record<ProgressToolName, ToolDefinition> = {
  progress_show: commandTool('progress_show', 'Show', 'show', {}, [], () => ['show']),
  progress_start: commandTool(
    'progress_start',
    'Start run',
    'start',
    { title: str(), subtitle: str(), itemLabel: str('What to call each item instead of "Ticket", like Step') },
    ['title'],
    ({ title, subtitle, itemLabel }) => commandArgs('start', [title], { subtitle, 'item-label': itemLabel })
  ),
  progress_ticket_add: commandTool(
    'progress_ticket_add',
    'Add ticket',
    'ticket add',
    {
      title: str('Like "Ticket 01: Export button"'),
      estimateMinutes: estimate,
      status,
      stage: str('The step in progress when it starts as working, like Build'),
      waitsFor: ticketId("A ticket this one can't start before"),
      source: str('Spec file path or http(s) link where the ticket is written up')
    },
    ['title', 'estimateMinutes'],
    ({ title, estimateMinutes, status, stage, waitsFor, source }) =>
      commandArgs('ticket add', [title], { estimate: estimateMinutes, status, stage, 'waits-for': waitsFor, source })
  ),
  progress_ticket_update: commandTool(
    'progress_ticket_update',
    'Update ticket',
    'ticket update',
    {
      id: ticketId('The ticket'),
      status,
      stage: str('The step in progress, like Build or Fixes; "" clears it'),
      title: str(),
      estimateMinutes: estimate,
      note: str(),
      waitsFor: str('A ticket this one can\'t start before, like T02; "" clears it'),
      source: str('Spec file path or http(s) link where the ticket is written up; "" clears it'),
      progress: {
        type: ['number', 'string'],
        description:
          'Percent done, 0 to 100, like 73, or a count like "26000/36400"; "" clears it. Only for a job that measures its own progress, like a training run; never estimate one for coding work.'
      },
      eta: str(
        'When it should be done: time left like "25m" or "1h 20m", a clock time like "16:10", or an ISO time; "" clears it. Only for a job that measures its own progress, like a training run; never estimate one for coding work.'
      ),
      detail: str(
        'One line about where it is, like "Step 26000/36400"; "" clears it. Only for a job that measures its own progress, like a training run; never estimate one for coding work.'
      )
    },
    ['id'],
    ({ id, status, stage, title, estimateMinutes, note, waitsFor, source, progress, eta, detail }) =>
      commandArgs('ticket update', [id], { status, stage, title, estimate: estimateMinutes, note, 'waits-for': waitsFor, source, progress, eta, detail })
  ),
  progress_question_ask: commandTool(
    'progress_question_ask',
    'Ask question',
    'question ask',
    {
      title: str('A short title'),
      question: str(),
      options: {
        type: 'array',
        items: {
          type: 'object',
          properties: { letter: str('A, B, C, ...'), label: str(), consequence: str('What picking it means for the user') },
          required: ['letter', 'label', 'consequence']
        }
      },
      recommend: str('The option letter you would pick'),
      big: str('Only for a big question: which test it meets, in a few plain words'),
      background: str(),
      files: {
        type: 'array',
        items: { type: 'object', properties: { target: str('A file path or http(s) link, like a screenshot'), label: str() }, required: ['target'] }
      },
      ticket: ticketId("The ticket it's about")
    },
    ['title', 'question', 'options', 'recommend'],
    ({ title, question, options, recommend, big, background, files, ticket }) =>
      commandArgs('question ask', [title, question], {
        option: (options as { letter: string; label: string; consequence: string }[]).map(({ letter, label, consequence }) => `${letter}=${label} | ${consequence}`),
        recommend,
        big,
        background,
        file: (files as { target: string; label?: string }[] | undefined)?.map(({ target, label }) => (label ? `${target}=${label}` : target)),
        ticket
      }),
    ANSWER_NOTE
  ),
  progress_question_answer: commandTool(
    'progress_question_answer',
    'Record answer',
    'question answer',
    { id: str('The question, like Q2'), choice: str("An option letter, or the user's own short answer"), words: str('What the user said') },
    ['id', 'choice'],
    ({ id, choice, words }) => commandArgs('question answer', [id, choice], { words })
  ),
  progress_deliverable_add: commandTool(
    'progress_deliverable_add',
    'Add deliverable',
    'deliverable add',
    { title: str(), target: str('A file or folder path, or an http(s) link'), ticket: ticketId('The ticket it belongs to'), kind: { type: 'string', enum: [...DELIVERABLE_KINDS] } },
    ['title', 'target'],
    ({ title, target, ticket, kind }) => commandArgs('deliverable add', [title, target], { ticket, kind })
  ),
  progress_activity_add: commandTool(
    'progress_activity_add',
    'Log activity',
    'activity add',
    { text: str(), ticket: ticketId("The ticket it's about") },
    ['text'],
    ({ text, ticket }) => commandArgs('activity add', [text], { ticket })
  ),
  progress_ticker: commandTool('progress_ticker', 'Set ticker', 'ticker set', { text: str() }, ['text'], ({ text }) => commandArgs('ticker set', [text])),
  progress_finish: commandTool('progress_finish', 'Finish run', 'finish', { outcome: str('One line') }, ['outcome'], ({ outcome }) => commandArgs('finish', [outcome])),
  orca_progress: {
    name: 'orca_progress',
    title: 'Progress',
    description: [
      'Record progress for this chat on the Progress panel in Orca. Works like the orca-progress command:',
      'pass its arguments as a list, like ["ticket", "add", "Fix login", "--estimate", "30"].',
      'Pass ["--help"] to list the commands, or add "--help" after any command for its options.',
      'Put ["--session", "<chat id>"] first only when told the chat is unknown.'
    ].join(' '),
    inputSchema: { type: 'object', properties: { args: { type: 'array', items: { type: 'string' }, minItems: 1, description: 'Arguments for orca-progress, one per item' } }, required: ['args'] },
    args: ({ args }) => args as string[]
  }
}

export const progressTools: ToolDefinition[] = PROGRESS_TOOL_NAMES.map((name) => definitions[name])

// Проверка ввода по схеме инструмента (Paseo проверял zod до вызова). Текст ошибки или null.
export function checkInput(tool: ToolDefinition, input: unknown): string | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return 'Input must be an object.'
  return checkObject(tool.inputSchema, input as Record<string, unknown>, '')
}

function checkObject(schema: { properties: Record<string, JsonSchema>; required?: string[] }, value: Record<string, unknown>, at: string): string | null {
  for (const key of schema.required ?? []) if (value[key] === undefined) return `${at}${key} is required.`
  for (const [key, entry] of Object.entries(value)) {
    const property = schema.properties[key]
    if (!property || entry === undefined) continue
    const problem = checkValue(property, entry, `${at}${key}`)
    if (problem) return problem
  }
  return null
}

function checkValue(schema: JsonSchema, value: unknown, at: string): string | null {
  const types = [schema.type].flat() as string[]
  const ok = types.some((type) =>
    type === 'string'
      ? typeof value === 'string'
      : type === 'number'
        ? typeof value === 'number' && Number.isFinite(value)
        : type === 'integer'
          ? Number.isInteger(value)
          : type === 'array'
            ? Array.isArray(value)
            : type === 'object'
              ? typeof value === 'object' && value !== null && !Array.isArray(value)
              : false
  )
  if (!ok) return `${at} must be ${types.join(' or ')}.`
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) return `${at} must be one of: ${schema.enum.join(', ')}.`
  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) return `${at} needs at least ${schema.minItems} item.`
    const items = schema.items as JsonSchema | undefined
    if (items) {
      for (let index = 0; index < value.length; index++) {
        const problem = checkValue(items, value[index], `${at}[${index}]`)
        if (problem) return problem
      }
    }
  }
  if (schema.type === 'object' && schema.properties) return checkObject(schema as { properties: Record<string, JsonSchema>; required?: string[] }, value as Record<string, unknown>, `${at}.`)
  return null
}
