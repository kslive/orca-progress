import { basename, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

/** In an installed plugin this file lives at <publisher>.<id>/<content hash>/src/installed-key.ts.
 * Development folders use the local publisher, regardless of the checkout name. */
export function installedKey(id: string, url = import.meta.url): string {
  const root = dirname(dirname(fileURLToPath(url)))
  const key = basename(dirname(root))
  if (/^[0-9a-f]{64}$/.test(basename(root)) && /^[a-z0-9_-]+[.][a-z0-9-]+$/i.test(key) && key.endsWith('.' + id)) return key
  return 'local.' + id
}
