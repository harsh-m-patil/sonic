// The next three runs of a schedule, by the same rules as android/src/Schedule.java.
const minute = 60000

// One cron field as a set: *, 5, 1-5, */15, 8-18/2 and lists of those. Null if it isn't valid.
function field(text, min, max) {
  const values = new Set()
  for (const part of text.split(',')) {
    const [, any, from, to, every] = /^(?:(\*)|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part) || []
    const start = any ? min : Number(from), end = any || !to && every ? max : Number(to ?? from), step = Number(every ?? 1)
    if (!(step > 0 && start >= min && end <= max && start <= end)) return null
    for (let n = start; n <= end; n += step) values.add(n)
  }
  return values
}

export function upcoming(type, spec, now = Date.now()) {
  if (type === 'once') return spec > now ? [Number(spec)] : []
  if (type === 'interval') return spec >= 15 && spec <= 527040 ? [1, 2, 3].map(n => now + n * spec * minute) : []
  const fields = spec.trim().split(/\s+/), ranges = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]]
  if (fields.length !== 5) return []
  const sets = fields.map((text, i) => field(text, ...ranges[i]))
  if (sets.includes(null)) return []
  const [minutes, hours, days, months, weekdays] = sets, times = []
  const anyDay = fields[2][0] === '*' || fields[4][0] === '*'
  for (let i = 0, date = new Date(now); i < 366 * 9; i++, date.setDate(date.getDate() + 1)) {
    if (!months.has(date.getMonth() + 1)) continue
    const day = days.has(date.getDate()), weekday = weekdays.has(date.getDay()) || date.getDay() === 0 && weekdays.has(7)
    if (anyDay ? !(day && weekday) : !(day || weekday)) continue // As in cron: with both given, either one matches.
    for (const hour of hours) for (const min of minutes) {
      const at = new Date(date).setHours(hour, min, 0, 0)
      if (at > now) times.push(at)
    }
    if (times.length >= 3) return times.sort((a, b) => a - b).slice(0, 3)
  }
  return times
}
