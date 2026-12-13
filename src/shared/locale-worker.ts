import type { OrcaWorkerApi } from 'orca/worker'
import { preference, resolveLanguage, setLanguage, type Preference } from './i18n.ts'

// Workers have no frame locale. Use the system locale until a panel reports
// Orca's own UI language. A manual selection always takes precedence.
export function connectWorkerLanguage(api: OrcaWorkerApi, changed: () => void): () => void {
  let systemLocale = Intl.DateTimeFormat().resolvedOptions().locale
  let selected: Preference = 'auto'
  let revision = 0
  const update = () => {
    if (setLanguage(resolveLanguage(selected, systemLocale))) changed()
  }
  const read = async () => {
    const pending = ++revision
    const saved = await api.settings.get('language').catch(() => undefined)
    if (revision !== pending) return
    selected = preference(saved)
    update()
  }
  const frame = api.panels.handle('language.sync', (locale) => {
    if (locale === 'en' || locale === 'ru') {
      systemLocale = locale
      update()
    }
    return null
  })
  const settings = api.settings.onDidChange((event) => {
    if (event.key === 'language') void read()
  })
  void read()
  return () => {
    revision++
    frame?.dispose()
    settings?.dispose()
  }
}
