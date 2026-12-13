// Чат на другом Маке в окне этого Мака. Orca показывает пространства парных Маков в своём списке
// (`workspace.list`, hostId «runtime:<id сервера>»), и `workspace.open` открывает такое пространство, как
// щелчок в боковой панели. Вкладку самого чата там выбрать нельзя: у плагинов нет такого вызова.

export type WorkspaceRow = { id: string; kind?: string; path: string; hostId: string | null }

export function tabSelector(workspaceId: string): string {
  return /^(folder:|identity:|id:)/.test(workspaceId) ? workspaceId : `id:${workspaceId}`
}

// «<id репозитория>::<путь>» (id рабочей копии в `orca agent list`) → путь.
export function worktreePath(worktreeId: string | null | undefined): string | null {
  if (!worktreeId) return null
  const at = worktreeId.lastIndexOf('::')
  const path = at >= 0 ? worktreeId.slice(at + 2) : worktreeId
  return path.startsWith('/') ? path.replace(/\/+$/, '') || '/' : null
}

// Пространство Orca для чата другого Мака: тот же сервер и тот же путь. hostId чата — id сервера
// из `orca environment list`. Не нашли по серверу — единственное не своё пространство с тем же путём.
export function findWorkspaceFor(rows: readonly WorkspaceRow[], at: { hostId: string; worktreeId: string | null | undefined }): string | null {
  const path = worktreePath(at.worktreeId)
  if (!path) return null
  const samePath = rows.filter((row) => row.path.replace(/\/+$/, '') === path)
  const onHost = samePath.find((row) => row.hostId === at.hostId || row.hostId === `runtime:${at.hostId}`)
  if (onHost) return onHost.id
  const remote = samePath.filter((row) => row.hostId !== 'local' && row.hostId !== null)
  return remote.length === 1 ? remote[0].id : null
}

// Пространство Orca того Мака, где лежит его файл (самое глубокое из подходящих), и путь файла внутри —
// для editor.open: Orca читает файл с того Мака сама, без копии здесь.
export function workspaceContaining(rows: readonly WorkspaceRow[], hostId: string, path: string): { workspaceId: string; path: string } | null {
  let best: { workspaceId: string; path: string; depth: number } | null = null
  for (const row of rows) {
    if (row.hostId !== hostId && row.hostId !== `runtime:${hostId}`) continue
    const root = row.path.replace(/\/+$/, '')
    if (!root || !path.startsWith(`${root}/`)) continue
    const inner = path.slice(root.length + 1)
    if (!inner || inner.split('/').some((part) => part === '' || part === '.' || part === '..')) continue
    if (!best || root.length > best.depth) best = { workspaceId: row.id, path: inner, depth: root.length }
  }
  return best && { workspaceId: best.workspaceId, path: best.path }
}
