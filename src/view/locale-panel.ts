import { language, preference, resolveLanguage, setLanguage, type Preference } from '../shared/i18n.ts'

let selected: Preference = 'auto'
export function languagePicker(compact = false): string {
  const en = language() === 'en'
  const label = en ? 'Language' : 'Язык'
  const choices: [Preference, string][] = [
    ['auto', en ? 'Match Orca' : 'Как в Orca'],
    ['en', 'English'],
    ['ru', 'Русский']
  ]
  const options = choices.map(([key, title]) =>
    `<option value="${key}"${selected === key ? ' selected' : ''}>${title}</option>`
  ).join('')
  const face = compact ? language().toUpperCase() : label
  return `<label class="locale-picker${compact ? ' compact' : ''}" title="${label}"><span>${face}</span><select data-language aria-label="${label}">${options}</select></label>`
}

export function connectPanelLanguage(render: () => void, title: { ru: string; en: string }): void {
  let reported: string | undefined
  let revision = 0
  const apply = (value: Preference, force = false) => {
    const previous = selected
    selected = value
    const host = resolveLanguage('auto', orca.locale)
    const changed = setLanguage(resolveLanguage(selected, orca.locale))
    if (document.documentElement) document.documentElement.lang = language()
    document.title = title[language()]
    if (reported !== host && orca.locale) {
      reported = host
      void orca.plugin.request('language.sync', host).catch(() => { reported = undefined })
    }
    if (changed || previous !== selected || force) render()
  }
  const read = async () => {
    const pending = ++revision
    const saved = await orca.settings.get('language').catch(() => undefined)
    if (pending === revision) apply(preference(saved))
  }
  document.addEventListener('change', (event) => {
    const el = event.target
    if (!(el instanceof HTMLSelectElement) || !el.hasAttribute('data-language')) return
    const value = preference(el.value)
    const pending = ++revision
    void orca.settings.set('language', value).then(() => {
      if (pending === revision) apply(value, true)
    }, () => {
      if (pending === revision) apply(selected, true)
    })
  })
  orca.settings.onDidChange?.((event) => {
    if (event.key === 'language') void read()
  })
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) apply(selected)
  })
  apply(selected)
  void read()
}
