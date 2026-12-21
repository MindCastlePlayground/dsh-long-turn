import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DAY,
  HOUR,
  parseDurationMs,
  createRun,
  remainingMs,
  isExpired,
  formatRemaining,
} from '../src/host/core.js'

test('HOUR is one hour in milliseconds', () => {
  assert.equal(HOUR, 3_600_000)
})

test('DAY is 24 hours in milliseconds', () => {
  assert.equal(DAY, 86_400_000)
  assert.equal(DAY, 24 * HOUR)
})

test('parseDurationMs defaults to 24 hours for omitted or empty input', () => {
  assert.equal(parseDurationMs(), 24 * HOUR)
  assert.equal(parseDurationMs(undefined), 24 * HOUR)
  assert.equal(parseDurationMs(null), 24 * HOUR)
  assert.equal(parseDurationMs(''), 24 * HOUR)
})

test('parseDurationMs accepts positive integer values with s, m, h, or d', () => {
  assert.equal(parseDurationMs('30s'), 30_000)
  assert.equal(parseDurationMs('90m'), 5_400_000)
  assert.equal(parseDurationMs('24h'), 86_400_000)
  assert.equal(parseDurationMs('1d'), DAY)
  assert.equal(parseDurationMs('3d'), 3 * DAY)
  assert.equal(parseDurationMs('7d'), 7 * DAY)
  assert.equal(parseDurationMs('001d'), DAY)
  assert.equal(parseDurationMs('001h'), HOUR)
})

test('parseDurationMs uses and validates an explicit fallback', () => {
  assert.equal(parseDurationMs('', 90_000), 90_000)
  assert.equal(parseDurationMs(null, 250), 250)
  for (const fallback of [0, -1, NaN, Infinity, '60s']) {
    assert.throws(
      () => parseDurationMs(undefined, fallback),
      RangeError,
      `expected RangeError for fallback ${String(fallback)}`,
    )
  }
})

test('parseDurationMs rejects malformed and non-positive duration strings', () => {
  const invalid = [
    '0s',
    '0m',
    '0h',
    '0d',
    '000s',
    '-1h',
    '-5m',
    '1.5h',
    '1.0h',
    '1.0d',
    '24x',
    'abc',
    '24',
    ' 24h',
    '24h ',
    '1H',
    '+1h',
    '1h30m',
    '1 d',
    '1D',
    '-1d',
    '1d2h',
  ]
  for (const raw of invalid) {
    assert.throws(
      () => parseDurationMs(raw),
      RangeError,
      `expected RangeError for ${JSON.stringify(raw)}`,
    )
  }
})

test('parseDurationMs rejects numeric and non-string inputs', () => {
  for (const raw of [0, -1, 24, NaN, Infinity, true, {}, []]) {
    assert.throws(
      () => parseDurationMs(raw),
      RangeError,
      `expected RangeError for ${String(raw)}`,
    )
  }
})

test('parseDurationMs validation messages document day-unit support', () => {
  assert.throws(() => parseDurationMs('1x'), /d|day/i)
  assert.throws(() => parseDurationMs(24), /7d|day/i)
})

test('parseDurationMs rejects durations beyond safe integer milliseconds', () => {
  assert.throws(() => parseDurationMs('9007199254740992s'), RangeError)
})

test('createRun returns a running run with an absolute deadline', () => {
  assert.deepEqual(createRun(1_000, 5_000), {
    phase: 'running',
    startedAt: 1_000,
    deadlineAt: 6_000,
  })
  assert.equal(createRun(100, 0.5).deadlineAt, 100.5)
})

test('createRun rejects non-positive, non-finite, or non-numeric budgets', () => {
  for (const budgetMs of [0, -1, NaN, Infinity, -Infinity, '5000', null, undefined]) {
    assert.throws(
      () => createRun(1_000, budgetMs),
      RangeError,
      `expected RangeError for budget ${String(budgetMs)}`,
    )
  }
})

test('createRun rejects non-finite or non-numeric start times', () => {
  for (const now of [NaN, Infinity, -Infinity, '1000']) {
    assert.throws(
      () => createRun(now, 5_000),
      RangeError,
      `expected RangeError for start time ${String(now)}`,
    )
  }
})

test('remainingMs computes time left and clamps at zero', () => {
  const run = createRun(1_000, 5_000)
  assert.equal(remainingMs(run, 1_000), 5_000)
  assert.equal(remainingMs(run, 2_000), 4_000)
  assert.equal(remainingMs(run, 5_999), 1)
  assert.equal(remainingMs(run, 6_000), 0)
  assert.equal(remainingMs(run, 9_000), 0)
})

test('isExpired becomes true exactly at the deadline and stays true', () => {
  const run = createRun(1_000, 5_000)
  assert.equal(isExpired(run, 1_000), false)
  assert.equal(isExpired(run, 5_999), false)
  assert.equal(isExpired(run, 6_000), true)
  assert.equal(isExpired(run, 9_000), true)
})

test('formatRemaining reports expired for zero or negative durations', () => {
  assert.equal(formatRemaining(0), 'expired')
  assert.equal(formatRemaining(-1), 'expired')
  assert.equal(formatRemaining(-HOUR), 'expired')
})

test('formatRemaining formats hours without padding and minutes with two digits', () => {
  assert.equal(formatRemaining(HOUR), '1h 00m')
  assert.equal(formatRemaining(24 * HOUR), '24h 00m')
  assert.equal(formatRemaining(2 * HOUR + 5 * 60_000), '2h 05m')
  assert.equal(formatRemaining(100 * HOUR + 59 * 60_000 + 59_999), '100h 59m')
})

test('formatRemaining formats sub-hour durations as minutes and two-digit seconds', () => {
  assert.equal(formatRemaining(61_000), '1m 01s')
  assert.equal(formatRemaining(9 * 60_000 + 5_000), '9m 05s')
  assert.equal(formatRemaining(59_999), '0m 59s')
  assert.equal(formatRemaining(HOUR - 1), '59m 59s')
  assert.equal(formatRemaining(999), '0m 00s')
})

test('formatRemaining rejects non-finite or non-numeric input', () => {
  for (const ms of [NaN, Infinity, -Infinity, '1000']) {
    assert.throws(
      () => formatRemaining(ms),
      RangeError,
      `expected RangeError for ${String(ms)}`,
    )
  }
})
