// Форматы для вывода CLI и `show` (перенос P/shared/format.ts). Текст для агента остаётся
// английским, как в Paseo, но время — в 24-часовом формате. Панель берёт русские форматы из ru.ts.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

// "45m", "2h", "2h 15m". Минуты целые, так что оценки читаются ровно как заданы.
export function formatMinutes(totalMin: number): string {
  const whole = Math.max(0, Math.floor(totalMin))
  if (whole < 1) return '<1m'
  const hours = Math.floor(whole / 60)
  const minutes = whole % 60
  if (!hours) return `${minutes}m`
  return minutes ? `${hours}h ${minutes}m` : `${hours}h`
}

// "5m of 10m", "1h 30m of 2h"; когда всё готово — сколько ушло на самом деле.
export function formatWorkDone(doneMin: number, totalMin: number, tookMin?: number): string {
  if (tookMin !== undefined) return formatMinutes(tookMin)
  return `${doneMin < 1 ? '0m' : formatMinutes(doneMin)} of ${formatMinutes(totalMin)}`
}

export function formatClock(iso: string): string {
  const date = new Date(iso)
  const minutes = String(date.getMinutes()).padStart(2, '0')
  return `${MONTHS[date.getMonth()]} ${date.getDate()}, ${String(date.getHours()).padStart(2, '0')}:${minutes}`
}

// Только время, "02:08", когда это тот же день, что `nowMs`; иначе полностью.
export function formatTimeOfDay(iso: string, nowMs: number): string {
  const full = formatClock(iso)
  return new Date(iso).toDateString() === new Date(nowMs).toDateString() ? full.slice(full.indexOf(', ') + 2) : full
}

export function formatAgo(iso: string, nowMs: number): string {
  const minutes = (nowMs - Date.parse(iso)) / 60_000
  return minutes < 1 ? 'just now' : `${formatMinutes(minutes)} ago`
}

// "16:10 (in 1h 20m)" или "(2m ago)", когда срок прошёл.
export function formatEta(iso: string, nowMs: number): string {
  const left = (Date.parse(iso) - nowMs) / 60_000
  return `${formatTimeOfDay(iso, nowMs)} (${left >= 1 ? `in ${formatMinutes(left)}` : left > -1 ? 'now' : `${formatMinutes(-left)} ago`})`
}

export function minutesSince(iso: string, nowMs: number): number {
  return Math.max(0, (nowMs - Date.parse(iso)) / 60_000)
}
