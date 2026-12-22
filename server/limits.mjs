const HOUR = 3_600_000
export const DAY = 24 * HOUR

/** Counts runs per visitor in memory. `check` returns how many ms to wait, or 0 when a run is allowed. */
export function makeLimiter({ perHour = 3, perDay = 8, globalPerDay = 60, now = Date.now } = {}) {
  const hits = new Map()
  const recent = (key) => (hits.get(key) ?? []).filter((t) => now() - t < DAY)
  const wait = (times, max, span) => {
    const inSpan = times.filter((t) => now() - t < span)
    return inSpan.length < max ? 0 : inSpan[inSpan.length - max] + span - now()
  }
  return {
    check(ip) {
      const mine = recent(ip)
      const visitor = Math.max(wait(mine, perHour, HOUR), wait(mine, perDay, DAY))
      return visitor || wait(recent('*'), globalPerDay, DAY)
    },
    add(ip) {
      for (const key of [ip, '*']) hits.set(key, [...recent(key), now()])
      for (const key of hits.keys()) if (!recent(key).length) hits.delete(key)
    },
    /** Gives a run back when it never reached the chain. */
    refund(ip) {
      for (const key of [ip, '*']) hits.set(key, recent(key).slice(0, -1))
    },
  }
}
