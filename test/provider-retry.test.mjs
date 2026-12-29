import test from 'node:test'
import assert from 'node:assert/strict'
import { isTransientFailure, retryDelayMs } from '../src/host/provider-retry.js'

test('recognizes transient HTTP responses and stable provider codes', () => {
  for (const status of [408, 429, 500, 502, 503, 504, 529]) {
    assert.equal(isTransientFailure({ status, code: `HTTP_${status}` }), true, String(status))
  }
  for (const code of ['RATE_LIMIT', 'TIMEOUT', 'TRANSPORT', 'SERVER', 'STREAM_CLOSED', 'ECONNRESET']) {
    assert.equal(isTransientFailure({ code }), true, code)
  }
})

test('recognizes explicit busy, throttling and connection messages without a status', () => {
  for (const message of [
    'Too many requests', 'Rate limit exceeded', 'Server is busy', 'Provider overloaded',
    'Connection reset by peer', 'socket hang up', 'fetch failed', 'Request timed out',
    '服务暂时繁忙', '模型过载', '请求频率过高', '请求超时', '连接被重置',
    'HTTP 429', '503: upstream', 'Error: 429', '繁忙，请稍后重试', 'Overloaded',
  ]) assert.equal(isTransientFailure({ message }), true, message)
})

test('permanent failures take precedence over transient status and wording', () => {
  for (const failure of [
    { code: 'QUOTA', status: 429 }, { code: 'ACCOUNT_QUOTA', status: 503 },
    { code: 'AUTH', status: 500 }, { code: 'INVALID_REQUEST', status: 429 },
    { code: 'CONTEXT_WINDOW_EXCEEDED', status: 500 }, { code: 'ABORTED', status: 503 },
    { status: 429, message: 'Insufficient quota, rate limit exceeded' },
    { status: 503, message: 'Invalid API key' },
    { message: 'maximum context length exceeded' }, { message: '用户取消，请求超时' },
    { status: 401, code: 'TRANSPORT' }, { status: 402 }, { status: 400, message: 'Server busy' },
    { code: 'HTTP_403', message: 'Server busy' },
  ]) assert.equal(isTransientFailure(failure), false, JSON.stringify(failure))
})

test('does not retry unknown or unrelated failures', () => {
  for (const failure of [null, undefined, {}, { code: 'UNKNOWN' },
    { message: 'The UI displays a busy indicator' }, { message: 'Timeout settings are invalid' },
    { message: 'The server is not busy' }, { message: 'Rate limit configuration is missing' },
  ]) assert.equal(isTransientFailure(failure), false, JSON.stringify(failure))
})

test('backoff doubles from two seconds, jitters and caps locally', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 1000].map(n => retryDelayMs({}, n, () => 0)),
    [2000, 4000, 8000, 16000, 32000, 60000, 60000])
  assert.equal(retryDelayMs({}, 1, () => 0.5), 2100)
  assert.equal(retryDelayMs({}, 2, () => 1), 4400)
  assert.equal(retryDelayMs({}, 10, () => 1), 60000)
})

test('honors provider minimums even above the local cap', () => {
  assert.equal(retryDelayMs({ providerRetryAfterMs: 120000 }, 8, () => 1), 120000)
  assert.equal(retryDelayMs({ providerRetryAfterMs: 1000 }, 1, () => 0), 2000)
  for (const value of [0, -1, NaN, Infinity, undefined]) {
    assert.equal(retryDelayMs({ providerRetryAfterMs: value }, 1, () => 0), 2000)
  }
})
