// Точка входа MCP-сервера Progress (лаунчер ~/.local/bin/orca-progress-mcp, manifest mcpServers).
import { serveStdio } from '../server/mcp.ts'

serveStdio()
