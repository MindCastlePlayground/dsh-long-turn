export const SECOND = 1_000
export const MINUTE = 60 * SECOND
export const HOUR = 60 * MINUTE
export const DAY = 24 * HOUR

const DEFAULT_BUDGET_MS = DAY
const UNIT_MS = {
  s: SECOND,
  m: MINUTE,
  h: HOUR,
  d: DAY,
}

function assertPositiveFiniteMs(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive finite number`)
  }
}

export function parseDurationMs(raw, fallbackMs = DEFAULT_BUDGET_MS) {
  if (raw === undefined || raw === null || raw === '') {
    assertPositiveFiniteMs(fallbackMs, 'fallbackMs')
    return fallbackMs
  }

  if (typeof raw !== 'string') {
    throw new RangeError('Duration must be a string such as "30s", "90m", "24h", or "7d"')
  }

  const match = /^(\d+)([smhd])$/.exec(raw)
  if (!match) {
    throw new RangeError(
      `Invalid duration: ${JSON.stringify(raw)}. Use digits followed by s, m, h, or d (for example "30m", "24h", or "7d").`,
    )
  }

  const value = Number(match[1])
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`Duration must be greater than zero: ${JSON.stringify(raw)}`)
  }

  const ms = value * UNIT_MS[match[2]]
  if (!Number.isSafeInteger(ms)) {
    throw new RangeError(`Duration is too large: ${JSON.stringify(raw)}`)
  }

  return ms
}

export function createRun(now, budgetMs) {
  if (typeof now !== 'number' || !Number.isFinite(now)) {
    throw new RangeError('now must be a finite number')
  }
  assertPositiveFiniteMs(budgetMs, 'budgetMs')

  return {
    phase: 'running',
    startedAt: now,
    deadlineAt: now + budgetMs,
  }
}

export function remainingMs(run, now) {
  return Math.max(0, run.deadlineAt - now)
}

export function isExpired(run, now) {
  return remainingMs(run, now) === 0
}

export function formatRemaining(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) {
    throw new RangeError('ms must be a finite number')
  }
  if (ms <= 0) {
    return 'expired'
  }

  const totalSeconds = Math.floor(ms / SECOND)
  if (ms >= HOUR) {
    const hours = Math.floor(totalSeconds / 3_600)
    const minutes = Math.floor((totalSeconds % 3_600) / 60)
    return `${hours}h ${String(minutes).padStart(2, '0')}m`
  }

  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`
}
