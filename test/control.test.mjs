import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import {
  CONTROL_CLIENT_ROUTE,
  CONTROL_ROUTE_PATH,
  MAX_CONTROL_BODY_BYTES,
  createControlRoute,
  modeFromRuntimeStatus,
  parseControlRequest,
} from '../src/host/control.js'

const SESSION = 'session-persistent-control'
const tick = () => new Promise(resolve => setImmediate(resolve))

function request(method, { body, headers = {}, url = CONTROL_ROUTE_PATH } = {}) {
  const chunks = body === undefined
    ? []
    : [Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]
  const readable = Readable.from(chunks)
  readable.method = method
  readable.url = url
  readable.headers = headers
  return readable
}

function response() {
  return {
    status: null,
    headers: {},
    body: '',
    writableEnded: false,
    destroyed: false,
    setHeader(name, value) { this.headers[name.toLowerCase()] = value },
    writeHead(status, headers = {}) {
      this.status = status
      for (const [key, value] of Object.entries(headers)) this.headers[key.toLowerCase()] = value
    },
    end(chunk = '') {
      this.body += String(chunk)
      this.writableEnded = true
    },
  }
}

function setup({ status = undefined, result = { kind: 'success', text: 'ok' }, agent = { id: SESSION }, serverError } = {}) {
  const calls = []
  const runtime = {
    disposed: false,
    status(sessionId) {
      if (serverError === 'status') throw new Error('status exploded')
      return typeof status === 'function' ? status(sessionId) : status
    },
    async command(invocation) {
      calls.push(invocation)
      if (serverError === 'command') throw new Error('command exploded')
      return typeof result === 'function' ? result(invocation) : result
    },
  }
  const ctx = {
    agents: {
      get(id) {
        if (id !== SESSION) return undefined
        return agent
      },
    },
  }
  const route = createControlRoute(runtime, ctx)
  const owner = { principal: { kind: 'owner' } }
  async function invoke(method, options = {}) {
    const res = response()
    await route.handler(request(method, options), res, 'peer' in options ? options.peer : owner)
    const json = res.body === '' ? null : JSON.parse(res.body)
    return { res, json }
  }
  return { route, runtime, calls, invoke }
}

test('control route constants and mode projection are stable', () => {
  assert.equal(CONTROL_ROUTE_PATH, '/persistent-mode/control')
  assert.equal(CONTROL_CLIENT_ROUTE, 'persistent-mode/control')
  assert.equal(MAX_CONTROL_BODY_BYTES, 4096)
  assert.deepEqual(modeFromRuntimeStatus(undefined), {
    active: false, paused: false, deadlineAt: null, startedAt: null, budgetMs: null,
  })
  assert.deepEqual(modeFromRuntimeStatus({ phase: 'stopped', paused: false }), {
    active: false, paused: false, deadlineAt: null, startedAt: null, budgetMs: null,
  })
  assert.deepEqual(modeFromRuntimeStatus({
    phase: 'running', paused: false, deadlineAt: 2_000, startedAt: 1_000, budgetMs: 1_000,
  }), {
    active: true, paused: false, deadlineAt: 2_000, startedAt: 1_000, budgetMs: 1_000,
  })
  assert.deepEqual(modeFromRuntimeStatus({
    phase: 'armed', paused: true, deadlineAt: Number.NaN, startedAt: 'bad', budgetMs: undefined,
  }), {
    active: true, paused: true, deadlineAt: null, startedAt: null, budgetMs: null,
  })
})

test('parseControlRequest derives only the supported runtime inputs', () => {
  assert.deepEqual(parseControlRequest({ sessionId: SESSION, action: 'on' }), {
    sessionId: SESSION, action: 'on', budget: undefined, rawInput: 'on',
  })
  assert.deepEqual(parseControlRequest({ sessionId: SESSION, action: 'on', budget: '24h' }), {
    sessionId: SESSION, action: 'on', budget: '24h', rawInput: 'on 24h',
  })
  assert.deepEqual(parseControlRequest({ sessionId: SESSION, action: 'budget', budget: '30m' }), {
    sessionId: SESSION, action: 'budget', budget: '30m', rawInput: 'budget 30m',
  })
  for (const action of ['off', 'pause', 'resume', 'wake']) {
    assert.deepEqual(parseControlRequest({ sessionId: SESSION, action }), {
      sessionId: SESSION, action, budget: undefined, rawInput: action,
    })
  }
  for (const bad of [
    null, [], 'x', {}, { sessionId: '../x', action: 'off' }, { sessionId: SESSION, action: 'status' },
    { sessionId: SESSION, action: 'budget' }, { sessionId: SESSION, action: 'budget', budget: '2 h' },
    { sessionId: SESSION, action: 'on', budget: 42 }, { sessionId: SESSION, action: 'on', budget: 'x'.repeat(33) },
  ]) {
    assert.equal(typeof parseControlRequest(bad).error, 'string', JSON.stringify(bad))
  }
})

test('control route is exact, authenticated, and owner-only', async () => {
  const h = setup()
  assert.deepEqual([h.route.kind, h.route.auth, h.route.path], ['exact', 'required', CONTROL_ROUTE_PATH])
  const anon = await h.invoke('GET', { url: `${CONTROL_ROUTE_PATH}?sessionId=${SESSION}`, peer: null })
  assert.equal(anon.res.status, 403)
  assert.equal(anon.json.error.code, 'forbidden')
  const guest = await h.invoke('GET', { url: `${CONTROL_ROUTE_PATH}?sessionId=${SESSION}`, peer: { principal: { kind: 'guest' } } })
  assert.equal(guest.res.status, 403)
  assert.deepEqual(h.calls, [])
})

test('GET state returns the live five-field mode and validates the session id', async () => {
  const h = setup({ status: { phase: 'running', paused: false, deadlineAt: 9000, startedAt: 8000, budgetMs: 1000 } })
  const ok = await h.invoke('GET', { url: `${CONTROL_ROUTE_PATH}?sessionId=${SESSION}` })
  assert.equal(ok.res.status, 200)
  assert.equal(ok.res.headers['cache-control'], 'no-store')
  assert.equal(ok.res.headers['x-content-type-options'], 'nosniff')
  assert.deepEqual(ok.json, {
    ok: true,
    mode: { active: true, paused: false, deadlineAt: 9000, startedAt: 8000, budgetMs: 1000 },
  })
  assert.deepEqual(h.calls, [])
  for (const url of [CONTROL_ROUTE_PATH, `${CONTROL_ROUTE_PATH}?sessionId=`, `${CONTROL_ROUTE_PATH}?sessionId=../bad`]) {
    const bad = await h.invoke('GET', { url })
    assert.equal(bad.res.status, 400)
    assert.equal(bad.json.error.code, 'invalid-session')
  }
})

test('POST control invokes runtime.command silently and returns result plus current mode', async () => {
  let status = { phase: 'stopped', paused: false }
  const h = setup({
    status: () => status,
    result: (invocation) => {
      if (invocation.rawInput === 'on 30m') {
        status = { phase: 'armed', paused: false, deadlineAt: 30_000, startedAt: 0, budgetMs: 30_000 }
        return { kind: 'success', text: 'Persistent mode is armed.' }
      }
      if (invocation.rawInput === 'pause') return { kind: 'error', text: 'Persistent mode is not active.' }
      return { kind: 'success', text: 'done', extra: 'ignored' }
    },
  })
  const headers = { 'content-type': 'application/json; charset=utf-8' }
  const post = (body, hdrs = headers) => h.invoke('POST', { body, headers: hdrs })
  const on = await post({ sessionId: SESSION, action: 'on', budget: '30m' })
  assert.equal(on.res.status, 200)
  assert.deepEqual(h.calls[0].agent, { id: SESSION })
  assert.equal(h.calls[0].rawInput, 'on 30m')
  assert.deepEqual(h.calls[0].attachments, [])
  assert.equal(h.calls[0].signal instanceof AbortSignal, true)
  assert.deepEqual(on.json, {
    ok: true,
    result: { kind: 'success', text: 'Persistent mode is armed.' },
    mode: { active: true, paused: false, deadlineAt: 30_000, startedAt: 0, budgetMs: 30_000 },
  })

  const pause = await post({ sessionId: SESSION, action: 'pause' })
  assert.equal(pause.res.status, 200)
  assert.deepEqual(pause.json.result, { kind: 'error', text: 'Persistent mode is not active.' })
  assert.equal(h.calls[1].rawInput, 'pause')

  const budget = await post({ sessionId: SESSION, action: 'budget', budget: '2h' })
  assert.equal(budget.res.status, 200)
  assert.equal(h.calls[2].rawInput, 'budget 2h')
  assert.deepEqual(budget.json.result, { kind: 'success', text: 'done' })
  const off = await post({ sessionId: SESSION, action: 'off' })
  assert.equal(off.res.status, 200)
  assert.equal(h.calls.length, 4)
  assert.equal(h.calls[3].rawInput, 'off')
  const resume = await post({ sessionId: SESSION, action: 'resume' })
  assert.equal(resume.res.status, 200)
  assert.equal(h.calls[4].rawInput, 'resume')
  await tick()
})

test('POST rejects methods, media types, malformed and oversized bodies before runtime access', async () => {
  const h = setup()
  for (const [method, status, code, expectedAllow] of [
    ['PUT', 405, 'method-not-allowed', 'GET, POST'],
    ['POST', 415, 'unsupported-media-type', undefined],
  ]) {
    const headers = method === 'POST' ? { 'content-type': 'text/plain' } : {}
    const req = request(method, { body: { sessionId: SESSION, action: 'off' }, headers })
    const res = response()
    await h.route.handler(req, res, { principal: { kind: 'owner' } })
    assert.equal(res.status, status)
    assert.equal(JSON.parse(res.body).error.code, code)
    if (expectedAllow) assert.equal(res.headers.allow, expectedAllow)
  }
  for (const [body, status, code] of [
    ['', 400, 'invalid-body'],
    ['{nope', 400, 'invalid-body'],
    ['x'.repeat(MAX_CONTROL_BODY_BYTES + 1), 413, 'body-too-large'],
    [{ sessionId: SESSION, action: 'hack' }, 400, 'invalid-request'],
  ]) {
    const headers = { 'content-type': 'application/json' }
    const req = request('POST', { body, headers })
    const res = response()
    await h.route.handler(req, res, { principal: { kind: 'owner' } })
    assert.equal(res.status, status)
    assert.equal(JSON.parse(res.body).error.code, code)
  }
  assert.deepEqual(h.calls, [])
})

test('POST reports non-live sessions and runtime failures without fabricating state', async () => {
  let h = setup({ agent: null })
  const post = async (ctx = h) => {
    const req = request('POST', { body: { sessionId: SESSION, action: 'off' }, headers: { 'content-type': 'application/json' } })
    const res = response()
    await ctx.route.handler(req, res, { principal: { kind: 'owner' } })
    return { res, json: JSON.parse(res.body) }
  }
  const missing = await post()
  assert.equal(missing.res.status, 409)
  assert.equal(missing.json.error.code, 'session-not-live')

  h = setup({ serverError: 'command' })
  const failed = await post(h)
  assert.equal(failed.res.status, 500)
  assert.equal(failed.json.error.code, 'control-failed')

  h = setup({ status: undefined, serverError: 'status' })
  const badStatus = await post(h)
  assert.equal(badStatus.res.status, 500)
  assert.equal(badStatus.json.error.code, 'status-failed')
})
