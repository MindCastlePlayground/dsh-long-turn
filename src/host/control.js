/**
 * Owner-only HTTP control surface for the LongTurn pane.
 *
 * UI actions use this route instead of executing slash commands: they mutate
 * the same Host runtime without appending command/run or command/done records
 * to the session log. Manual slash commands keep their normal native
 * transcript rows and feedback.
 */

export const CONTROL_ROUTE_PATH = '/longturn/control'
export const CONTROL_CLIENT_ROUTE = 'longturn/control'
export const MAX_CONTROL_BODY_BYTES = 4096

const SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/
const BUDGET_PATTERN = /^\S{1,32}$/
const ACTIONS = new Set(['on', 'off', 'pause', 'resume', 'wake', 'budget'])
const ACTIVE_PHASES = new Set(['armed', 'running'])

const INACTIVE_MODE = Object.freeze({
  active: false,
  paused: false,
  deadlineAt: null,
  startedAt: null,
  budgetMs: null,
})

function finiteOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** Project live runtime status into the longTurn view. */
export function modeFromRuntimeStatus(status) {
  if (!status || typeof status !== 'object' || !ACTIVE_PHASES.has(status.phase)) {
    return { ...INACTIVE_MODE }
  }
  return {
    active: true,
    ...(status.rolling ? { rolling: true } : {}),
    ...(status.work ? { work: status.work } : {}),
    ...(status.reviewing ? { reviewing: true } : {}),
    ...(status.textTools ? { textTools: true } : {}),
    ...(status.monitor ? { monitor: {
      resultReady: status.monitor.resultReady === true,
      stopWhen: status.monitor.stopWhen?.slice(0, 180),
      lastStatus: status.monitor.lastStatus?.slice(0, 180),
    } } : {}),
    ...(status.retrying ? { retrying: status.retrying } : {}),
    ...(status.resting ? { resting: { until: status.resting.until, reason: status.resting.reason.slice(0, 240) } } : {}),
    paused: status.paused === true,
    ...(status.pauseReason ? { pauseReason: status.pauseReason } : {}),
    deadlineAt: finiteOrNull(status.deadlineAt),
    startedAt: finiteOrNull(status.startedAt),
    budgetMs: finiteOrNull(status.budgetMs),
  }
}

function sendJson(res, status, payload) {
  if (!res || typeof res.writeHead !== 'function' || res.writableEnded || res.destroyed) return
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(body)
}

function fail(res, status, code, message) {
  sendJson(res, status, { ok: false, error: { code, message } })
}

function validSessionId(value) {
  return typeof value === 'string' && SESSION_ID_PATTERN.test(value)
}

async function readJsonBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > MAX_CONTROL_BODY_BYTES) {
      return { error: 'too-large' }
    }
    chunks.push(buffer)
  }
  if (size === 0) return { error: 'empty' }
  try {
    return { value: JSON.parse(Buffer.concat(chunks).toString('utf8')) }
  } catch {
    return { error: 'invalid-json' }
  }
}

/** Validate a parsed control body and derive the runtime input. */
export function parseControlRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Request body must be a JSON object.' }
  }
  if (!validSessionId(body.sessionId)) {
    return { error: 'sessionId is missing or invalid.' }
  }
  if (typeof body.action !== 'string' || !ACTIONS.has(body.action)) {
    return { error: 'action must be one of on, off, pause, resume, wake, or budget.' }
  }
  const action = body.action
  let budget
  if (action === 'budget') {
    if (typeof body.budget !== 'string' || !BUDGET_PATTERN.test(body.budget)) {
      return { error: 'budget is required for a budget update.' }
    }
    budget = body.budget
  } else if (action === 'on' && body.budget !== undefined) {
    if (typeof body.budget !== 'string' || !BUDGET_PATTERN.test(body.budget)) {
      return { error: 'budget is invalid.' }
    }
    budget = body.budget
  }
  let rawInput
  if (action === 'on') rawInput = budget === undefined ? 'on' : `on ${budget}`
  else if (action === 'budget') rawInput = `budget ${budget}`
  else rawInput = action
  return { sessionId: body.sessionId, action, budget, rawInput }
}

function normalizedResult(value) {
  if (!value || typeof value !== 'object') {
    return { kind: 'error', text: 'LongTurn returned no result.' }
  }
  if (value.kind === 'success') {
    return typeof value.text === 'string'
      ? { kind: 'success', text: value.text }
      : { kind: 'success' }
  }
  return {
    kind: 'error',
    text: typeof value.text === 'string' && value.text.length > 0
      ? value.text
      : 'LongTurn command failed.',
  }
}

/**
 * Build the exact webserver route. The route is authenticated by DSH's
 * webserver and additionally restricted to owner peers.
 */
export function createControlRoute(runtime, ctx) {
  return {
    kind: 'exact',
    auth: 'required',
    path: CONTROL_ROUTE_PATH,
    handler: async (req, res, peer) => {
      if (peer?.principal?.kind !== 'owner') {
        fail(res, 403, 'forbidden', 'Owner access is required.')
        return
      }
      const method = (req.method ?? 'GET').toUpperCase()
      if (method === 'GET') {
        let sessionId
        try {
          sessionId = new URL(String(req.url ?? ''), 'http://localhost').searchParams.get('sessionId')
        } catch {
          sessionId = null
        }
        if (!validSessionId(sessionId)) {
          fail(res, 400, 'invalid-session', 'sessionId is missing or invalid.')
          return
        }
        try {
          sendJson(res, 200, { ok: true, mode: modeFromRuntimeStatus(runtime.status(sessionId)) })
        } catch (error) {
          fail(res, 500, 'status-failed', error instanceof Error ? error.message : String(error))
        }
        return
      }
      if (method !== 'POST') {
        res.setHeader?.('allow', 'GET, POST')
        fail(res, 405, 'method-not-allowed', 'Use GET for state or POST for control.')
        return
      }
      const contentType = String(req.headers?.['content-type'] ?? '').toLowerCase()
      if (!contentType.startsWith('application/json')) {
        fail(res, 415, 'unsupported-media-type', 'Content-Type must be application/json.')
        return
      }
      const parsedBody = await readJsonBody(req)
      if (parsedBody.error === 'too-large') {
        fail(res, 413, 'body-too-large', 'Request body is too large.')
        return
      }
      if (parsedBody.error !== undefined) {
        if (!res.writableEnded && !res.destroyed) res.setHeader?.('connection', 'close')
        fail(res, 400, 'invalid-body', 'Request body must be a non-empty JSON object.')
        return
      }
      const parsed = parseControlRequest(parsedBody.value)
      if (parsed.error !== undefined) {
        fail(res, 400, 'invalid-request', parsed.error)
        return
      }
      let agent
      try {
        agent = ctx?.agents?.get?.(parsed.sessionId)
      } catch (error) {
        fail(res, 500, 'agent-lookup-failed', error instanceof Error ? error.message : String(error))
        return
      }
      if (!agent || typeof agent.id !== 'string' || agent.id !== parsed.sessionId) {
        fail(res, 409, 'session-not-live', 'The session is not live on this Host.')
        return
      }
      let result
      try {
        result = await runtime.command({
          agent,
          silentControl: true,
          rawInput: parsed.rawInput,
          attachments: [],
          signal: new AbortController().signal,
        })
      } catch (error) {
        fail(res, 500, 'control-failed', error instanceof Error ? error.message : String(error))
        return
      }
      let mode
      try {
        mode = modeFromRuntimeStatus(runtime.status(parsed.sessionId))
      } catch (error) {
        fail(res, 500, 'status-failed', error instanceof Error ? error.message : String(error))
        return
      }
      sendJson(res, 200, { ok: true, result: normalizedResult(result), mode })
    },
  }
}
