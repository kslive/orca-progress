// Инструменты, которые Progress даёт агентам через свой MCP-сервер (имя сервера `progress`).
// Claude Code видит их как mcp__progress__progress_ticket_add и т. д.
export const MCP_SERVER_NAME = 'progress'

export const PROGRESS_TOOL_NAMES = [
  'progress_show',
  'progress_start',
  'progress_ticket_add',
  'progress_ticket_update',
  'progress_question_ask',
  'progress_question_answer',
  'progress_deliverable_add',
  'progress_activity_add',
  'progress_ticker',
  'progress_finish',
  'orca_progress'
] as const

export type ProgressToolName = (typeof PROGRESS_TOOL_NAMES)[number]

// Строка для ToolSearch в Claude Code: все инструменты одним вызовом.
export const TOOL_SEARCH_QUERY = `select:${PROGRESS_TOOL_NAMES.map((name) => `mcp__${MCP_SERVER_NAME}__${name}`).join(',')}`
