import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import {
  createPersistentClockTool,
  createPersistentCheckpointTool,
  createPersistentWaitTool,
  createPersistentWatchFileTool,
  createPersistentToolDefinitions,
  createPersistentTools,
  PERSISTENT_TOOL_NAMES,
} from '../src/host/tools.js'

const SUPPORTED_SCHEMA_KEYWORDS = new Set([
  'type',
  'oneOf',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'enum',
  'const',
  'description',
  'title',
  'default',
  'examples',
])

// path.isAbsolute is host-platform specific: use a genuinely absolute path for
// the current OS so the suite passes on both Windows and Linux CI runners.
const WATCH_PATH = path.resolve('state', 'artifact.txt')

function collectSchemaKeywords(value, found = new Set()) {
  if (value === null || typeof value !== 'object') return found
  if (Array.isArray(value)) {
    for (const item of value) collectSchemaKeywords(item, found)
    return found
  }
  for (const [key, child] of Object.entries(value)) {
    if (
      key === 'type'
      || key === 'oneOf'
      || key === 'properties'
      || key === 'required'
      || key === 'additionalProperties'
      || key === 'items'
      || key === 'enum'
      || key === 'const'
      || key === 'description'
      || key === 'title'
      || key === 'default'
      || key === 'examples'
    ) {
      found.add(key)
      if (key === 'properties' && child && typeof child === 'object') {
        for (const propertySchema of Object.values(child)) {
          collectSchemaKeywords(propertySchema, found)
        }
      } else if (
        key === 'oneOf'
        || key === 'items'
        || key === 'examples'
      ) {
        collectSchemaKeywords(child, found)
      }
    } else {
      found.add(key)
      collectSchemaKeywords(child, found)
    }
  }
  return found
}

function makeHarness({ active = true, live = true } = {}) {
  const agent = { id: 'tools-session' }
  const agents = new Map([[agent.id, agent]])
  const calls = {
    isActive: [],
    clock: [],
    checkpoint: [],
    wait: [],
    watchFile: [],
  }
  const clockValue = {
    now: 1_700_000_000_000,
    phase: 'running',
    remainingMs: 60_000,
    deadlineAt: 1_700_000_060_000,
    budgetMs: 3_600_000,
    roundsLeft: 5,
    goalId: 'g1',
    resting: null,
    checkpointUpdatedAt: 1_700_000_001_000,
    statePath: 'C:\\state\\tools-session\\STATE.md',
    paused: false,
    pausedRemainingMs: null,
    wrapUp: false,
    recoveredFromRestart: false,
  }
  const runtime = {
    ctx: {
      agents: {
        get(id) {
          return live ? agents.get(id) : undefined
        },
      },
    },
    isActive(sessionId) {
      calls.isActive.push(sessionId)
      return active && sessionId === agent.id
    },
    clock(sessionId) {
      calls.clock.push(sessionId)
      return { ...clockValue, resting: clockValue.resting ? { ...clockValue.resting } : null }
    },
    checkpoint(sessionId, summary) {
      calls.checkpoint.push({ sessionId, summary })
      return {
        saved: true,
        checkpointUpdatedAt: 1_700_000_002_000,
        statePath: clockValue.statePath,
      }
    },
    wait(sessionId, seconds, reason, signal) {
      calls.wait.push({ sessionId, seconds, reason, signal })
      return Promise.resolve({
        waited: true,
        endedBy: 'timer',
        seconds,
        reason,
      })
    },
    watchFile(sessionId, filePath, timeoutSeconds, reason, signal) {
      calls.watchFile.push({ sessionId, filePath, timeoutSeconds, reason, signal })
      return Promise.resolve({
        watched: true,
        changed: true,
        path: filePath,
        reason,
        elapsedMs: 123,
      })
    },
  }
  return { agent, runtime, calls, clockValue }
}

test('persistent tools expose native ToolDefinitions with supported JSON Schema keywords only', () => {
  const { runtime } = makeHarness()
  const definitions = createPersistentToolDefinitions(runtime)
  assert.equal(definitions.length, 5)
  assert.deepEqual(definitions.map((tool) => tool.name), PERSISTENT_TOOL_NAMES)
  assert.deepEqual(PERSISTENT_TOOL_NAMES, [
    'longturn_clock',
    'longturn_checkpoint',
    'longturn_wait',
    'longturn_watch_file',
    'longturn_finish',
  ])
  assert.deepEqual(
    createPersistentTools(runtime).map((tool) => tool.name),
    PERSISTENT_TOOL_NAMES,
  )
  assert.equal(createPersistentClockTool(runtime).name, 'longturn_clock')
  assert.equal(createPersistentCheckpointTool(runtime).name, 'longturn_checkpoint')
  assert.equal(createPersistentWaitTool(runtime).name, 'longturn_wait')
  assert.equal(createPersistentWatchFileTool(runtime).name, 'longturn_watch_file')

  for (const tool of definitions) {
    assert.equal(tool.host, 'independent')
    assert.equal(typeof tool.description, 'string')
    assert.ok(tool.description.length > 10)
    assert.equal(tool.parameters.type, 'object')
    assert.equal(tool.parameters.additionalProperties, false)
    assert.equal(typeof tool.output.schema, 'object')
    assert.equal(typeof tool.output.render, 'function')
    assert.equal(typeof tool.execute, 'function')
    assert.ok(tool.description.includes('LongTurn'))
  }

  const clock = definitions[0]
  const checkpoint = definitions[1]
  const wait = definitions[2]
  const watch = definitions[3]
  assert.equal(clock.parameters.properties.query.type, 'string')
  assert.deepEqual(checkpoint.parameters.required, ['summary'])
  assert.deepEqual(wait.parameters.required, ['seconds', 'reason'])
  assert.equal(wait.parameters.properties.seconds.type, 'integer')
  assert.match(wait.parameters.properties.seconds.description, /1.*86400/)
  assert.match(checkpoint.parameters.properties.summary.description, /16000/)
  assert.deepEqual(watch.parameters.required, ['path', 'timeoutSeconds', 'reason'])
  assert.equal(watch.parameters.properties.path.type, 'string')
  assert.equal(watch.parameters.properties.timeoutSeconds.type, 'integer')
  assert.match(watch.parameters.properties.path.description, /absolute|4096/i)
  assert.match(watch.parameters.properties.timeoutSeconds.description, /1.*86400/)
  assert.match(watch.parameters.properties.reason.description, /non-empty/i)

  for (const tool of definitions) {
    const parameterKeywords = collectSchemaKeywords(tool.parameters)
    const outputKeywords = collectSchemaKeywords(tool.output.schema)
    for (const keyword of [...parameterKeywords, ...outputKeywords]) {
      assert.equal(
        SUPPORTED_SCHEMA_KEYWORDS.has(keyword),
        true,
        `${tool.name} uses unsupported JSON Schema keyword ${keyword}`,
      )
    }
    for (const unsupported of [
      'minimum',
      'maximum',
      'minLength',
      'maxLength',
      'pattern',
      'format',
      'minItems',
      'maxItems',
    ]) {
      assert.equal(parameterKeywords.has(unsupported), false, `${tool.name} parameters ${unsupported}`)
      assert.equal(outputKeywords.has(unsupported), false, `${tool.name} output ${unsupported}`)
    }
  }
})

test('all tools require a live exec.agent and active LongTurn', async () => {
  const definitions = createPersistentToolDefinitions(makeHarness().runtime)
  const argsByTool = {
    longturn_clock: {},
    longturn_finish: { outcome: 'complete', summary: 'verified' },
    longturn_checkpoint: { summary: 'progress' },
    longturn_wait: { seconds: 5, reason: 'poll' },
    longturn_watch_file: {
      path: WATCH_PATH,
      timeoutSeconds: 5,
      reason: 'watch artifact',
    },
  }
  for (const tool of definitions) {
    const otherAgent = { id: 'other-session' }
    await assert.rejects(
      tool.execute(argsByTool[tool.name], { agent: undefined, signal: new AbortController().signal }),
      /live agent|agent session/i,
    )
    await assert.rejects(
      tool.execute(argsByTool[tool.name], { agent: otherAgent, signal: new AbortController().signal }),
      /live agent/i,
    )
  }

  const inactive = makeHarness({ active: false })
  for (const tool of createPersistentToolDefinitions(inactive.runtime)) {
    await assert.rejects(
      tool.execute(argsByTool[tool.name], {
        agent: inactive.agent,
        signal: new AbortController().signal,
      }),
      /active/i,
    )
  }

  const stale = makeHarness({ live: false })
  for (const tool of createPersistentToolDefinitions(stale.runtime)) {
    await assert.rejects(
      tool.execute(argsByTool[tool.name], {
        agent: stale.agent,
        signal: new AbortController().signal,
      }),
      /live agent/i,
    )
  }
})

test('longturn_clock returns runtime clock data and renders canonical JSON text', async () => {
  const { runtime, agent, calls, clockValue } = makeHarness()
  const tool = createPersistentClockTool(runtime)
  const value = await tool.execute({}, { agent, signal: new AbortController().signal })
  assert.deepEqual(calls.isActive, [agent.id])
  assert.deepEqual(calls.clock, [agent.id])
  assert.deepEqual(value, clockValue)
  assert.deepEqual(tool.output.render({}, value), [
    { type: 'text', text: JSON.stringify(value) },
  ])
  assert.deepEqual(JSON.parse(tool.output.render({}, value)[0].text), clockValue)
  runtime.clock = (sessionId, query) => ({ ...clockValue, history: query })
  assert.equal((await tool.execute({ query: ' #1 ' }, { agent })).history, '#1')
  for (const query of [' ', 12, 'a'.repeat(161)]) {
    await assert.rejects(tool.execute({ query }, { agent }), /query/)
  }
  await assert.rejects(
    tool.execute(undefined, { agent, signal: new AbortController().signal }),
    /object/i,
  )
  await assert.rejects(
    tool.execute({ extra: true }, { agent, signal: new AbortController().signal }),
    /extra|accept/i,
  )
})

test('longturn_checkpoint validates args, trims summary, and returns/render the saved value', async () => {
  const { runtime, agent, calls } = makeHarness()
  const tool = createPersistentCheckpointTool(runtime)
  const signal = new AbortController().signal
  const value = await tool.execute(
    { summary: '  checkpoint summary  ' },
    { agent, signal },
  )
  assert.deepEqual(calls.checkpoint, [{
    sessionId: agent.id,
    summary: 'checkpoint summary',
  }])
  assert.deepEqual(value, {
    saved: true,
    checkpointUpdatedAt: 1_700_000_002_000,
    statePath: 'C:\\state\\tools-session\\STATE.md',
  })
  assert.deepEqual(tool.output.render({}, value), [
    { type: 'text', text: JSON.stringify(value) },
  ])

  const invalidArgs = [
    undefined,
    null,
    [],
    {},
    { summary: 4 },
    { summary: '   ' },
    { summary: 'x'.repeat(16_001) },
    { summary: 'ok', extra: true },
  ]
  for (const args of invalidArgs) {
    await assert.rejects(
      tool.execute(args, { agent, signal }),
      /summary|object|accept|16000|non-empty/i,
    )
  }
  assert.equal(calls.checkpoint.length, 1)
})

test('longturn_wait validates bounds and reason, forwards signal, and renders the wait result', async () => {
  const { runtime, agent, calls } = makeHarness()
  const tool = createPersistentWaitTool(runtime)
  const signal = new AbortController().signal
  const value = await tool.execute({ seconds: 5, reason: '  poll build  ' }, { agent, signal })
  assert.deepEqual(value, {
    waited: true,
    endedBy: 'timer',
    seconds: 5,
    reason: 'poll build',
  })
  assert.equal(calls.wait.length, 1)
  assert.deepEqual(
    { ...calls.wait[0], signal: calls.wait[0].signal === signal },
    {
      sessionId: agent.id,
      seconds: 5,
      reason: 'poll build',
      signal: true,
    },
  )
  assert.deepEqual(tool.output.render({}, value), [
    { type: 'text', text: JSON.stringify(value) },
  ])

  for (const seconds of [0, -1, 1.5, 86_401, '5', NaN, Infinity, undefined]) {
    await assert.rejects(
      tool.execute({ seconds, reason: 'bad' }, { agent, signal }),
      /seconds|1.*86400|integer/i,
    )
  }
  for (const args of [
    undefined,
    null,
    {},
    { seconds: 5 },
    { seconds: 5, reason: 4 },
    { seconds: 5, reason: '   ' },
    { seconds: 5, reason: 'ok', extra: true },
  ]) {
    await assert.rejects(
      tool.execute(args, { agent, signal }),
      /reason|object|accept|seconds/i,
    )
  }
  assert.equal(calls.wait.length, 1)
})

test('longturn_wait propagates AbortError from the runtime wait promise', async () => {
  const { runtime, agent } = makeHarness()
  const originalWait = runtime.wait
  runtime.wait = () => {
    const error = new Error('aborted')
    error.name = 'AbortError'
    return Promise.reject(error)
  }
  const tool = createPersistentWaitTool(runtime)
  const controller = new AbortController()
  await assert.rejects(
    tool.execute({ seconds: 5, reason: 'abort' }, { agent, signal: controller.signal }),
    (error) => error?.name === 'AbortError',
  )
  runtime.wait = originalWait
})

test('longturn_wait forwards and renders immediate waited:false user results', async () => {
  const { runtime, agent } = makeHarness()
  runtime.wait = () => Promise.resolve({
    waited: false,
    endedBy: 'user',
    seconds: 30,
    reason: 'already queued',
  })
  const tool = createPersistentWaitTool(runtime)
  const value = await tool.execute(
    { seconds: 30, reason: 'already queued' },
    { agent, signal: new AbortController().signal },
  )
  assert.deepEqual(value, {
    waited: false,
    endedBy: 'user',
    seconds: 30,
    reason: 'already queued',
  })
  assert.deepEqual(tool.output.render({}, value), [
    { type: 'text', text: JSON.stringify(value) },
  ])
})

test('longturn_watch_file validates path, timeout, reason, forwards signal, and renders results', async () => {
  const { runtime, agent, calls } = makeHarness()
  const tool = createPersistentWatchFileTool(runtime)
  const signal = new AbortController().signal
  const value = await tool.execute(
    {
      path: WATCH_PATH,
      timeoutSeconds: 5,
      reason: '  watch artifact  ',
    },
    { agent, signal },
  )
  assert.deepEqual(value, {
    watched: true,
    changed: true,
    path: WATCH_PATH,
    reason: 'watch artifact',
    elapsedMs: 123,
  })
  assert.equal(calls.watchFile.length, 1)
  const call = calls.watchFile[0]
  assert.equal(call.sessionId, agent.id)
  assert.equal(call.filePath, WATCH_PATH)
  assert.equal(call.timeoutSeconds, 5)
  assert.equal(call.reason, 'watch artifact')
  assert.equal(call.signal, signal)
  assert.deepEqual(tool.output.render({}, value), [
    { type: 'text', text: JSON.stringify(value) },
  ])

  for (const pathValue of [
    'relative.txt',
    '',
    'x'.repeat(4_097),
    4,
    undefined,
  ]) {
    await assert.rejects(
      tool.execute(
        { path: pathValue, timeoutSeconds: 5, reason: 'watch' },
        { agent, signal },
      ),
      /path|absolute|4096/i,
    )
  }
  for (const timeoutSeconds of [0, -1, 1.5, 86_401, '5', NaN, Infinity, undefined]) {
    await assert.rejects(
      tool.execute(
        { path: WATCH_PATH, timeoutSeconds, reason: 'watch' },
        { agent, signal },
      ),
      /timeoutSeconds|seconds|1.*86400|integer/i,
    )
  }
  for (const args of [
    undefined,
    null,
    {},
    { path: WATCH_PATH, timeoutSeconds: 5 },
    { path: WATCH_PATH, timeoutSeconds: 5, reason: 4 },
    { path: WATCH_PATH, timeoutSeconds: 5, reason: '   ' },
    { path: WATCH_PATH, timeoutSeconds: 5, reason: 'ok', extra: true },
  ]) {
    await assert.rejects(
      tool.execute(args, { agent, signal }),
      /reason|object|accept|path|timeoutSeconds/i,
    )
  }
  assert.equal(calls.watchFile.length, 1)
})

test('longturn_watch_file propagates AbortError from runtime.watchFile', async () => {
  const { runtime, agent } = makeHarness()
  runtime.watchFile = () => {
    const error = new Error('watch aborted')
    error.name = 'AbortError'
    return Promise.reject(error)
  }
  const tool = createPersistentWatchFileTool(runtime)
  const controller = new AbortController()
  await assert.rejects(
    tool.execute(
      {
        path: WATCH_PATH,
        timeoutSeconds: 5,
        reason: 'watch abort',
      },
      { agent, signal: controller.signal },
    ),
    (error) => error?.name === 'AbortError',
  )
})
