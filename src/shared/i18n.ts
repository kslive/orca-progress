import { english } from './messages.ts'

export type Language = 'en' | 'ru'
export type Preference = Language | 'auto'

export function preference(value: unknown): Preference {
  return value === 'en' || value === 'ru' ? value : 'auto'
}

export function resolveLanguage(choice: unknown, locale?: unknown): Language {
  const selected = preference(choice)
  if (selected !== 'auto') return selected
  // Older frames without a locale keep the original interface.
  if (typeof locale !== 'string' || !locale.trim()) return 'ru'
  return /^ru(?:$|[-_])/i.test(locale.trim()) ? 'ru' : 'en'
}

// Each Orca frame and worker has its own module instance.
let current: Language = 'ru'
export const language = (): Language => current

export function setLanguage(next: Language): boolean {
  const changed = current !== next
  current = next
  return changed
}

export function tr(key: keyof typeof english, ...slots: unknown[]): string {
  const template = current === 'en' ? english[key] : key
  return slots.length ? template.replace(/\{(\d+)\}/g, (_, i: string) => String(slots[Number(i)])) : template
}
