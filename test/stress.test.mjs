import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PersistentRuntime } from '../src/host/runtime.js'
import { RunStore } from '../src/host/store.js'

const SECOND = 1_000
const HOUR = 60 * 60 * SECOND
const DAY = 24 * HOUR
const NOW = 1_700_000_000_000
const BUDGET = HOUR

const RESTORED_KINDS = new Set([
  'resume-running',
  'resume-suspended',
  'adopt-armed-goal',
  'armed-no-goal',
  'paused',
])
const RESUMED_KINDS = new Set(['resume-running', 'resume-suspended'])
const ACTIVE_TIMER_KINDS = new Set([
  'resume-running',
  'resume-suspended',
  'adopt-armed-goal',
  'armed-no-goal',
])

function pad2(value) {
  return String(value).padStart(2, '0')
}

function sorted(values) {
  return [...values].sort()
}

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function createClock(start = NOW) {
  let now = start
  let nextId = 1
  const timers = []
  return {
    timers,
    now: () => now,
    advance(ms) {
      now += ms
      return now
    },
    setTimeout(callback, delay) {
      const timer = {
        id: nextId++,
        callback,
        delay,
        cleared: false,
        fired: false,
      }
      timers.push(timer)
      return timer
    },
    clearTimeout(handle) {
      if (handle && typeof handle === 'object') handle.cleared = true
    },
    activeTimers() {
      return timers.filter((timer) => !timer.fired && !timer.cleared)
    },
    fireTimer(timer) {
      assert.ok(timer, 'expected a timer to fire')
      assert.equal(timer.cleared, false, 'cannot fire a cleared timer')
      assert.equal(timer.fired, false, 'timer already fired')
      timer.fired = true
      timer.callback()
    },
  }
}

function clockDeps(clock) {
  return {
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
  }
}

function snapshotFixture(store, sessionId, overrides = {}) {
  return {
    sessionId,
    status: 'running',
    previousPhase: null,
    budgetMs: BUDGET,
    startedAt: NOW,
    deadlineAt: NOW + BUDGET,
    goalId: `goal-${sessionId}`,
    objective: `objective for ${sessionId}`,
    checkpointText: `checkpoint for ${sessionId}`,
    checkpointUpdatedAt: NOW - 1_500,
    statePath: store.statePath(sessionId),
    paused: false,
    pausedRemainingMs: null,
    wrapUp: false,
    updatedAt: NOW - 1_000,
    ...overrides,
  }
}

function goalFixture(sessionId, overrides = {}) {
  return {
    id: `goal-${sessionId}`,
    revision: 3,
    objective: `goal objective for ${sessionId}`,
    phase: 'active',
    activation: 'disarmed',
    maxGoalRounds: 12,
    roundsStarted: 2,
    createdAt: NOW - 2_000,
    updatedAt: NOW - 1_000,
    ...overrides,
  }
}

function createAgent(id) {
  return {
    id,
    session: { id, seq: 0 },
    status: 'idle',
    inbox: { nextTurn: [], nextStep: [] },
  }
}

function createMultiEnv(sessionIds) {
  const agentPool = new Map()
  const agents = new Map()
  for (const id of sessionIds) agentPool.set(id, createAgent(id))
  const goalStates = new Map()
  const calls = {
    get: [],
    resume: [],
    pause: [],
    disarm: [],
    create: [],
    agentResume: [],
    commands: [],
  }
  const warnings = []

  const goals = {
    get(agent) {
      const id = agent?.id
      calls.get.push(id)
      return goalStates.get(id)
    },
    resume(agent, ref) {
      const id = agent?.id
      calls.resume.push({ sessionId: id, agent, ref: { ...ref } })
      const current = goalStates.get(id)
      if (!current || current.id !== ref?.id || current.revision !== ref?.revision) {
        const error = new Error(`goal is not resumable for ${id}`)
        error.code = 'GOAL_INVALID_TRANSITION'
        throw error
      }
      if (current.phase !== 'active' || current.activation !== 'disarmed') {
        const error = new Error(`goal is not active and disarmed for ${id}`)
        error.code = 'GOAL_INVALID_TRANSITION'
        throw error
      }
      const next = {
        ...current,
        revision: current.revision + 1,
        activation: 'armed',
        updatedAt: NOW,
      }
      goalStates.set(id, next)
      return next
    },
    pause(agent, ref) {
      const id = agent?.id
      calls.pause.push({ sessionId: id, agent, ref: { ...ref } })
      const current = goalStates.get(id)
      if (!current || current.id !== ref?.id || current.revision !== ref?.revision) {
        const error = new Error(`goal is no longer current for ${id}`)
        error.code = 'GOAL_STALE_REVISION'
        throw error
      }
      const next = {
        ...current,
        revision: Math.max(current.revision ?? 0, ref?.revision ?? 0) + 1,
        phase: 'paused',
        activation: 'disarmed',
        updatedAt: NOW,
      }
      goalStates.set(id, next)
      return next
    },
    disarm(agent) {
      const id = agent?.id
      calls.disarm.push(id)
      const current = goalStates.get(id)
      if (!current) return undefined
      const next = { ...current, activation: 'disarmed', updatedAt: NOW }
      goalStates.set(id, next)
      return next
    },
    create(agent) {
      calls.create.push(agent?.id)
      throw new Error('restoreSuspended must not create goals')
    },
  }

  const ctx = {
    logger: {
      warn(...args) {
        warnings.push(args)
      },
    },
    agents: {
      get(id) {
        return agents.get(id)
      },
      async resume(request) {
        calls.agentResume.push(request)
        const agent = agentPool.get(request?.resumeSessionId)
        if (!agent) throw new Error(`unknown resume session ${request?.resumeSessionId}`)
        agents.set(agent.id, agent)
        return { agent }
      },
    },
    goals,
    commands: {
      execute(agent, line) {
        calls.commands.push({ sessionId: agent?.id, line })
        return { commandId: `stress-${calls.commands.length}`, result: { kind: 'success', text: '' } }
      },
    },
  }

  return { agentPool, agents, goalStates, goals, calls, ctx, warnings }
}

function createController(env, { gateFirst = false } = {}) {
  const calls = []
  let enteredResolve
  const entered = new Promise((resolve) => {
    enteredResolve = resolve
  })
  let release = null
  const gate = gateFirst
    ? new Promise((resolve) => {
      release = resolve
    })
    : null
  let gated = !gateFirst
  const controller = {
    calls,
    async resolveAgent(sessionId) {
      calls.push(sessionId)
      if (!gated) {
        gated = true
        enteredResolve(sessionId)
        await gate
      }
      const agent = env.agentPool.get(sessionId)
      if (!agent) return { error: new Error(`no live agent for ${sessionId}`) }
      env.agents.set(sessionId, agent)
      return { agent }
    },
  }
  return {
    controller,
    entered,
    release: () => {
      if (release) release()
    },
  }
}

function buildRestorePlan() {
  const plan = []
  plan.push(
    { id: 'running-disarmed-01 会话/a.b', kind: 'resume-running', goalRevision: 3 },
  )
  for (let i = 2; i <= 5; i += 1) {
    plan.push({ id: `running-disarmed-${pad2(i)}`, kind: 'resume-running', goalRevision: 3 })
  }
  for (let i = 1; i <= 2; i += 1) {
    plan.push({ id: `suspended-disarmed-${pad2(i)}`, kind: 'resume-suspended', goalRevision: 3 })
  }
  for (let i = 1; i <= 2; i += 1) {
    plan.push({ id: `running-armed-${pad2(i)}`, kind: 'adopt-armed-goal', goalRevision: 5 })
  }
  for (let i = 1; i <= 3; i += 1) {
    plan.push({ id: `armed-nogoal-${pad2(i)}`, kind: 'armed-no-goal' })
  }
  for (let i = 1; i <= 2; i += 1) {
    plan.push({ id: `paused-${pad2(i)}`, kind: 'paused', goalRevision: 6 })
  }
  for (let i = 1; i <= 2; i += 1) {
    plan.push({ id: `goal-complete-${pad2(i)}`, kind: 'goal-complete', goalRevision: 7 })
  }
  plan.push({ id: 'expired-past-01', kind: 'expired', goalRevision: 8 })
  plan.push({ id: 'terminal-complete-01', kind: 'terminal-complete' })
  plan.push({ id: 'terminal-stopped-01', kind: 'terminal-stopped' })
  plan.push({ id: 'terminal-expired-01', kind: 'terminal-expired' })
  return plan
}

function buildRestoreFixture(t, prefix = 'stress-restore-') {
  const root = tempDir(t, prefix)
  const store = new RunStore({ root })
  const plan = buildRestorePlan()
  assert.equal(plan.length, 20)
  const env = createMultiEnv(plan.map((item) => item.id))
  const seededSnapshots = new Map()

  for (const item of plan) {
    const { id, kind } = item
    const goalId = `goal-${id}`
    let snapshot
    let goal = null

    if (kind === 'resume-running') {
      snapshot = snapshotFixture(store, id)
      goal = goalFixture(id, { revision: item.goalRevision })
    } else if (kind === 'resume-suspended') {
      snapshot = snapshotFixture(store, id, {
        status: 'suspended',
        previousPhase: 'running',
      })
      goal = goalFixture(id, { revision: item.goalRevision })
    } else if (kind === 'adopt-armed-goal') {
      snapshot = snapshotFixture(store, id)
      goal = goalFixture(id, {
        revision: item.goalRevision,
        activation: 'armed',
      })
    } else if (kind === 'armed-no-goal') {
      snapshot = snapshotFixture(store, id, {
        status: 'armed',
        previousPhase: null,
        goalId: null,
        objective: null,
        checkpointText: null,
        checkpointUpdatedAt: null,
      })
    } else if (kind === 'paused') {
      snapshot = snapshotFixture(store, id, {
        status: 'paused',
        previousPhase: null,
        paused: true,
        pausedRemainingMs: BUDGET - 7_000,
        updatedAt: NOW - 200,
      })
      goal = goalFixture(id, { revision: item.goalRevision })
    } else if (kind === 'goal-complete') {
      snapshot = snapshotFixture(store, id)
      goal = goalFixture(id, {
        revision: item.goalRevision,
        phase: 'complete',
      })
    } else if (kind === 'expired') {
      snapshot = snapshotFixture(store, id, {
        startedAt: NOW - BUDGET,
        deadlineAt: NOW - 1,
        updatedAt: NOW - 5_000,
      })
      goal = goalFixture(id, { revision: item.goalRevision })
    } else if (kind === 'terminal-complete') {
      snapshot = snapshotFixture(store, id, {
        status: 'complete',
        goalId,
        objective: 'already complete',
      })
    } else if (kind === 'terminal-stopped') {
      snapshot = snapshotFixture(store, id, {
        status: 'stopped',
        goalId,
        objective: 'already stopped',
      })
    } else if (kind === 'terminal-expired') {
      snapshot = snapshotFixture(store, id, {
        status: 'expired',
        goalId,
        objective: 'already expired',
      })
    } else {
      throw new Error(`unknown restore fixture kind: ${kind}`)
    }

    store.saveSnapshot(id, snapshot)
    seededSnapshots.set(id, snapshot)
    if (goal !== null) env.goalStates.set(id, goal)
  }

  return { root, store, plan, env, seededSnapshots }
}

function expectedRestoredIds(plan) {
  return plan.filter((item) => RESTORED_KINDS.has(item.kind)).map((item) => item.id)
}

function expectedResumedIds(plan) {
  return plan.filter((item) => RESUMED_KINDS.has(item.kind)).map((item) => item.id)
}

function expectedSkippedReason(kind) {
  if (kind === 'goal-complete') return 'complete'
  if (kind === 'expired') return 'expired'
  if (kind.startsWith('terminal-')) return 'terminal'
  return null
}

function assertRestoredRunState(fixture, runtime, item) {
  const { env, store } = fixture
  const { id, kind } = item
  const run = runtime.runs.get(id)
  assert.ok(run, `expected a restored run for ${id}`)

  if (kind === 'paused') {
    assert.equal(run.phase, 'running', id)
    assert.equal(run.paused, true, id)
    assert.equal(run.pausedRemainingMs, BUDGET - 7_000, id)
    assert.equal(run.timer, null, id)
    assert.equal(run.wrapUpTimer, null, id)
    assert.equal(runtime.isActive(id), false, id)
    return
  }

  assert.equal(run.paused, false, id)
  assert.equal(run.wrapUpTimer, null, id)
  assert.ok(run.timer, `expected an expiry timer for ${id}`)

  if (kind === 'resume-running' || kind === 'resume-suspended') {
    assert.equal(run.phase, 'running', id)
    assert.equal(run.goalId, `goal-${id}`, id)
    assert.deepEqual(run.goalRef, { id: `goal-${id}`, revision: 4 }, id)
  } else if (kind === 'adopt-armed-goal') {
    assert.equal(run.phase, 'running', id)
    assert.equal(run.goalId, `goal-${id}`, id)
    assert.deepEqual(run.goalRef, { id: `goal-${id}`, revision: 5 }, id)
  } else if (kind === 'armed-no-goal') {
    assert.equal(run.phase, 'armed', id)
    assert.equal(run.goalId, null, id)
    assert.equal(run.goalRef, null, id)
    assert.equal(run.objective, null, id)
    assert.equal(run.checkpointText, null, id)
  } else {
    throw new Error(`not an active restored kind: ${kind}`)
  }

  assert.equal(run.agent, env.agentPool.get(id), id)
  assert.equal(run.statePath, store.statePath(id), id)
}

function assertPersistedRestoredSnapshot(fixture, item) {
  const { store, seededSnapshots } = fixture
  const { id, kind } = item
  const snapshot = store.readSnapshot(id)
  if (kind.startsWith('terminal-')) {
    assert.deepEqual(snapshot, seededSnapshots.get(id), id)
    assert.equal(fs.existsSync(store.statePath(id)), false, id)
    return
  }
  const stateText = fs.readFileSync(store.statePath(id), 'utf8')

  if (kind === 'paused') {
    assert.equal(snapshot.status, 'paused', id)
    assert.equal(snapshot.previousPhase, 'running', id)
    assert.equal(snapshot.paused, true, id)
    assert.equal(snapshot.pausedRemainingMs, BUDGET - 7_000, id)
    assert.equal(snapshot.goalId, `goal-${id}`, id)
    assert.ok(stateText.includes('- status: paused'), id)
    return
  }
  if (kind === 'goal-complete') {
    assert.equal(snapshot.status, 'complete', id)
    assert.equal(snapshot.previousPhase, null, id)
    assert.equal(snapshot.goalId, `goal-${id}`, id)
    assert.equal(snapshot.updatedAt, NOW, id)
    assert.ok(stateText.includes('- status: complete'), id)
    return
  }
  if (kind === 'expired') {
    assert.equal(snapshot.status, 'expired', id)
    assert.equal(snapshot.previousPhase, null, id)
    assert.equal(snapshot.goalId, `goal-${id}`, id)
    assert.equal(snapshot.updatedAt, NOW, id)
    assert.ok(stateText.includes('- status: expired'), id)
    return
  }
  assert.equal(snapshot.sessionId, id)
  assert.equal(snapshot.previousPhase, null, id)
  assert.equal(snapshot.updatedAt, NOW, id)
  if (kind === 'armed-no-goal') {
    assert.equal(snapshot.status, 'armed', id)
    assert.equal(snapshot.goalId, null, id)
    assert.equal(snapshot.objective, null, id)
    assert.equal(snapshot.checkpointText, null, id)
    assert.ok(stateText.includes('- status: armed'), id)
  } else {
    assert.equal(snapshot.status, 'running', id)
    assert.equal(snapshot.goalId, `goal-${id}`, id)
    assert.equal(snapshot.objective, `objective for ${id}`, id)
    assert.equal(snapshot.checkpointText, `checkpoint for ${id}`, id)
    assert.ok(stateText.includes('- status: running'), id)
    assert.ok(stateText.includes(`checkpoint for ${id}`), id)
  }
}

function assertRestoreGoals(fixture, runtime, { expectedPauseCount = 1 } = {}) {
  const { env, plan } = fixture
  const resumedIds = expectedResumedIds(plan)
  const resumeCalls = env.calls.resume

  assert.equal(resumeCalls.length, resumedIds.length)
  assert.deepEqual(sorted(resumeCalls.map((call) => call.sessionId)), sorted(resumedIds))
  for (const call of resumeCalls) {
    const { id } = plan.find((item) => item.id === call.sessionId)
    assert.equal(call.agent, env.agentPool.get(call.sessionId), id)
    assert.deepEqual(call.ref, { id: `goal-${id}`, revision: 3 }, id)
    const goal = env.goalStates.get(id)
    assert.equal(goal.phase, 'active', id)
    assert.equal(goal.activation, 'armed', id)
    assert.equal(goal.revision, 4, id)
  }
  for (const item of plan) {
    const goal = env.goalStates.get(item.id)
    if (item.kind === 'adopt-armed-goal') {
      assert.equal(goal.phase, 'active', item.id)
      assert.equal(goal.activation, 'armed', item.id)
      assert.equal(goal.revision, 5, item.id)
    } else if (item.kind === 'paused') {
      assert.equal(goal.phase, 'active', item.id)
      assert.equal(goal.activation, 'disarmed', item.id)
      assert.equal(goal.revision, 6, item.id)
    } else if (item.kind === 'goal-complete') {
      assert.equal(goal.phase, 'complete', item.id)
      assert.equal(goal.revision, 7, item.id)
    } else if (item.kind === 'expired') {
      assert.equal(goal.phase, 'paused', item.id)
      assert.equal(goal.revision, 9, item.id)
    }
  }

  const pauseCalls = env.calls.pause
  assert.equal(pauseCalls.length, expectedPauseCount)
  if (pauseCalls.length === 1) {
    assert.equal(pauseCalls[0].sessionId, 'expired-past-01')
    assert.equal(pauseCalls[0].agent, env.agentPool.get('expired-past-01'))
    assert.deepEqual(pauseCalls[0].ref, { id: 'goal-expired-past-01', revision: 8 })
  } else if (expectedPauseCount === 2) {
    const expiryPause = pauseCalls.find((call) => call.sessionId === 'expired-past-01')
    assert.ok(expiryPause, 'expired restore should pause its active goal')
    assert.deepEqual(expiryPause.ref, { id: 'goal-expired-past-01', revision: 8 })
  }
  assert.equal(env.calls.disarm.length, 0)
  assert.equal(env.calls.create.length, 0)
}

function assertTimerIsolation(fixture, runtime) {
  const { plan } = fixture
  const activeKinds = plan.filter((item) => ACTIVE_TIMER_KINDS.has(item.kind))
  const timers = new Set(activeKinds.map((item) => runtime.runs.get(item.id).timer))
  assert.equal(timers.size, activeKinds.length)
  for (const item of activeKinds) {
    assert.ok(timers.has(runtime.runs.get(item.id).timer), item.id)
  }
  for (const item of plan) {
    if (item.kind === 'paused') {
      assert.equal(runtime.runs.get(item.id).timer, null, item.id)
    }
  }
}

test('RunStore.listSnapshots reads 40 mixed snapshots and skips malformed entries', (t) => {
  const root = tempDir(t, 'stress-list-')
  const store = new RunStore({ root })
  const plan = [
    ['running', 8],
    ['armed', 6],
    ['paused', 6],
    ['suspended', 6],
    ['complete', 4],
    ['stopped', 4],
    ['expired', 4],
  ]
  const valid = []
  let index = 0
  for (const [status, count] of plan) {
    for (let i = 0; i < count; i += 1) {
      index += 1
      const id = `list-${pad2(index)}-${status}`
      const updatedAt = NOW - index * 1_000
      const snapshot = {
        sessionId: id,
        status,
        previousPhase: status === 'suspended' || status === 'paused' ? 'running' : null,
        budgetMs: BUDGET,
        startedAt: NOW - BUDGET,
        deadlineAt: NOW + index * 1_000,
        goalId: status === 'armed' ? null : `goal-list-${index}`,
        objective: status === 'armed' ? null : `list objective ${index}`,
        checkpointText: `checkpoint ${index} 内容`,
        checkpointUpdatedAt: NOW - index * 500,
        statePath: store.statePath(id),
        paused: status === 'paused',
        pausedRemainingMs: status === 'paused' ? 12_345 : null,
        wrapUp: index % 3 === 0,
        updatedAt,
        extra: { index, tags: ['stress', status] },
      }
      store.saveSnapshot(id, snapshot)
      valid.push({
        dirName: path.basename(path.dirname(store.snapshotPath(id))),
        snapshot,
      })
    }
  }
  for (const id of ['list space/会话-😀', "list-dot.name(1)!'()*~"]) {
    const snapshot = {
      sessionId: id,
      status: 'running',
      previousPhase: null,
      budgetMs: BUDGET,
      startedAt: NOW,
      deadlineAt: NOW + BUDGET,
      goalId: `goal-${id}`,
      objective: `unicode objective ${id}`,
      checkpointText: '多字节 checkpoint ✓',
      checkpointUpdatedAt: NOW,
      statePath: store.statePath(id),
      updatedAt: NOW,
    }
    store.saveSnapshot(id, snapshot)
    valid.push({
      dirName: path.basename(path.dirname(store.snapshotPath(id))),
      snapshot,
    })
  }
  assert.equal(valid.length, 40)
  assert.equal(new Set(valid.map((entry) => entry.dirName)).size, 40)

  const decoys = [
    ['broken-json', '{broken json'],
    ['array-json', '[1, 2, 3]'],
    ['null-json', 'null'],
    ['number-json', '42'],
    ['string-json', '"text"'],
  ]
  for (const [dirName, raw] of decoys) {
    fs.mkdirSync(path.join(root, dirName), { recursive: true })
    fs.writeFileSync(path.join(root, dirName, 'run.json'), raw)
  }
  fs.mkdirSync(path.join(root, 'empty-dir'))
  fs.mkdirSync(path.join(root, 'nested-dir', 'child'), { recursive: true })
  fs.writeFileSync(path.join(root, 'nested-dir', 'child', 'run.json'), '{"sessionId":"nested"}')
  fs.writeFileSync(path.join(root, 'stray.txt'), 'not a snapshot')

  const freshStore = new RunStore({ root })
  const listed = freshStore.listSnapshots()
  assert.equal(listed.length, 40)
  assert.equal(new Set(listed.map((snapshot) => snapshot.sessionId)).size, 40)

  const expectedOrder = [...valid]
    .sort((left, right) => left.dirName.localeCompare(right.dirName))
    .map((entry) => entry.snapshot)
  assert.deepEqual(listed, expectedOrder)
  assert.deepEqual(
    new RunStore({ root: path.join(root, 'missing-root') }).listSnapshots(),
    [],
  )
})

test('RunStore.cleanup removes only old terminal runs, protects active and nonterminal evidence, and counts exactly', (t) => {
  const root = tempDir(t, 'stress-cleanup-')
  const store = new RunStore({ root })
  const now = NOW
  const olderThanMs = 10 * DAY
  const cutoff = now - olderThanMs
  const expectedRemoved = []
  const expectedKept = []
  const activeSessionIds = []
  const seeded = new Map()

  const baseSnapshot = (sessionId, status, updatedAt) => ({
    sessionId,
    status,
    previousPhase: status === 'suspended' ? 'running' : null,
    budgetMs: BUDGET,
    startedAt: updatedAt - 1_000,
    deadlineAt: updatedAt + BUDGET,
    goalId: 'goal-cleanup',
    objective: `cleanup ${sessionId}`,
    checkpointText: null,
    checkpointUpdatedAt: null,
    statePath: store.statePath(sessionId),
    updatedAt,
  })
  const saveDir = (dirName, snapshot, { extraFile = false } = {}) => {
    store.saveSnapshot(dirName, snapshot)
    const dir = path.join(root, dirName)
    fs.writeFileSync(path.join(dir, 'STATE.md'), `# Persistent Mode STATE\n- session: ${snapshot.sessionId}\n`)
    if (extraFile) fs.writeFileSync(path.join(dir, 'notes.txt'), 'unrelated file')
    return dir
  }

  for (const [status, count] of [['complete', 4], ['stopped', 4], ['expired', 4]]) {
    for (let i = 1; i <= count; i += 1) {
      const id = `old-${status}-${pad2(i)}`
      const snapshot = baseSnapshot(id, status, cutoff - i * 1_000)
      saveDir(id, snapshot)
      seeded.set(id, snapshot)
      expectedRemoved.push(id)
    }
  }
  {
    const id = 'boundary-complete'
    const snapshot = baseSnapshot(id, 'complete', cutoff)
    saveDir(id, snapshot)
    expectedRemoved.push(id)
  }
  {
    const id = 'old-complete-extra'
    const snapshot = baseSnapshot(id, 'complete', cutoff - 5_000)
    saveDir(id, snapshot, { extraFile: true })
    expectedRemoved.push(id)
  }

  {
    const id = 'active-by-session'
    const snapshot = baseSnapshot(id, 'stopped', cutoff - 1_000)
    saveDir(id, snapshot)
    seeded.set(id, snapshot)
    activeSessionIds.push(id)
    expectedKept.push(id)
  }
  {
    const dirName = 'active-by-dir'
    const snapshot = baseSnapshot('snapshot-other-id', 'expired', cutoff - 2_000)
    saveDir(dirName, snapshot)
    seeded.set(dirName, snapshot)
    activeSessionIds.push(dirName)
    expectedKept.push('snapshot-other-id')
  }
  {
    const id = 'active-complete'
    const snapshot = baseSnapshot(id, 'complete', cutoff - 3_000)
    saveDir(id, snapshot)
    seeded.set(id, snapshot)
    activeSessionIds.push(id)
    expectedKept.push(id)
  }

  for (const status of ['complete', 'stopped', 'expired']) {
    const id = `recent-${status}-01`
    const snapshot = baseSnapshot(id, status, cutoff + 1)
    saveDir(id, snapshot)
    seeded.set(id, snapshot)
    expectedKept.push(id)
  }

  for (const [status, count] of [['running', 4], ['armed', 3], ['paused', 2], ['suspended', 4]]) {
    for (let i = 1; i <= count; i += 1) {
      const id = `old-${status}-${pad2(i)}`
      const snapshot = baseSnapshot(id, status, cutoff - 50_000)
      if (status === 'paused') {
        snapshot.paused = true
        snapshot.pausedRemainingMs = 10_000
      }
      saveDir(id, snapshot)
      seeded.set(id, snapshot)
      expectedKept.push(id)
    }
  }

  {
    const id = 'nonfinite-missing'
    const snapshot = baseSnapshot(id, 'complete', cutoff - 1_000)
    delete snapshot.updatedAt
    saveDir(id, snapshot)
    seeded.set(id, snapshot)
    expectedKept.push(id)
  }
  {
    const id = 'nonfinite-null'
    const snapshot = baseSnapshot(id, 'stopped', cutoff - 1_000)
    snapshot.updatedAt = null
    saveDir(id, snapshot)
    seeded.set(id, snapshot)
    expectedKept.push(id)
  }
  {
    const id = 'nonfinite-string'
    const snapshot = baseSnapshot(id, 'expired', cutoff - 1_000)
    snapshot.updatedAt = String(cutoff - 1_000)
    saveDir(id, snapshot)
    seeded.set(id, snapshot)
    expectedKept.push(id)
  }

  const malformed = [
    ['broken-json', '{broken json'],
    ['array-json', '[1, 2, 3]'],
    ['null-json', 'null'],
    ['no-session-id', JSON.stringify({ status: 'complete', updatedAt: cutoff - 1_000 })],
  ]
  for (const [dirName, raw] of malformed) {
    fs.mkdirSync(path.join(root, dirName), { recursive: true })
    fs.writeFileSync(path.join(root, dirName, 'run.json'), raw)
    expectedKept.push(dirName)
  }
  fs.mkdirSync(path.join(root, 'missing-run-json'))
  fs.writeFileSync(path.join(root, 'missing-run-json', 'STATE.md'), 'orphan')
  fs.writeFileSync(path.join(root, 'stray.txt'), 'not a run directory')

  assert.equal(expectedRemoved.length, 14)
  assert.equal(expectedKept.length, 26)
  assert.equal(expectedRemoved.length + expectedKept.length, 40)

  const result = store.cleanup({ olderThanMs, now, activeSessionIds })
  assert.equal(result.removed.length, 14)
  assert.equal(result.kept.length, 26)
  assert.deepEqual(sorted(result.removed), sorted(expectedRemoved))
  assert.deepEqual(sorted(result.kept), sorted(expectedKept))

  for (const id of expectedRemoved) {
    const dir = path.join(root, id)
    if (id === 'old-complete-extra') {
      assert.equal(fs.existsSync(dir), true)
      assert.equal(fs.existsSync(path.join(dir, 'run.json')), false)
      assert.equal(fs.existsSync(path.join(dir, 'STATE.md')), false)
      assert.equal(fs.readFileSync(path.join(dir, 'notes.txt'), 'utf8'), 'unrelated file')
      continue
    }
    assert.equal(fs.existsSync(dir), false, id)
  }
  for (const id of expectedKept) {
    const dirName = id === 'snapshot-other-id' ? 'active-by-dir' : id
    const dir = path.join(root, dirName)
    const snapshotPath = path.join(dir, 'run.json')
    assert.equal(fs.existsSync(snapshotPath), true, id)
    if (seeded.has(dirName)) {
      assert.deepEqual(JSON.parse(fs.readFileSync(snapshotPath, 'utf8')), seeded.get(dirName), id)
    }
    if (fs.existsSync(path.join(dir, 'STATE.md')) && seeded.has(dirName) && !id.startsWith('recent-')) {
      assert.ok(fs.readFileSync(path.join(dir, 'STATE.md'), 'utf8').includes('- session:'), id)
    }
  }
  assert.equal(fs.existsSync(path.join(root, 'missing-run-json', 'STATE.md')), true)
  assert.equal(fs.existsSync(path.join(root, 'missing-run-json', 'run.json')), false)
  assert.equal(fs.existsSync(path.join(root, 'stray.txt')), true)
  assert.equal(fs.existsSync(path.join(root, 'recent-complete-01', 'STATE.md')), true)
  assert.equal(fs.existsSync(path.join(root, 'active-by-dir', 'run.json')), true)

  const again = store.cleanup({ olderThanMs, now, activeSessionIds })
  assert.deepEqual(again.removed, [])
  assert.deepEqual(sorted(again.kept), sorted(expectedKept))
})

test('restoreSuspended restores 20 mixed sessions with exact resumes, skips, snapshots, and timers', async (t) => {
  const fixture = buildRestoreFixture(t)
  const { env, store, plan, root } = fixture
  const clock = createClock(NOW)
  const runtime = new PersistentRuntime(
    env.ctx,
    { stateRoot: root, autoResumeAfterRestart: true, wrapUpBefore: '0s', defaultBudget: '1h' },
    clockDeps(clock),
  )
  t.after(() => runtime.dispose())

  const { controller } = createController(env)
  const report = await runtime.restoreSuspended(controller)
  const restoredExpected = expectedRestoredIds(plan)
  const terminalIds = plan.filter((item) => item.kind.startsWith('terminal-')).map((item) => item.id)
  const nonTerminalIds = plan
    .filter((item) => !item.kind.startsWith('terminal-'))
    .map((item) => item.id)

  assert.deepEqual(sorted(report.restored), sorted(restoredExpected))
  assert.equal(report.restored.length, 14)
  assert.equal(new Set(report.restored).size, 14)

  const skippedReasons = new Map(report.skipped.map((entry) => [entry.sessionId, entry.reason]))
  assert.equal(report.skipped.length, 6)
  for (const item of plan) {
    const expectedReason = expectedSkippedReason(item.kind)
    if (expectedReason === null) {
      assert.equal(skippedReasons.has(item.id), false, item.id)
    } else {
      assert.equal(skippedReasons.get(item.id), expectedReason, item.id)
    }
  }
  assert.deepEqual(sorted(controller.calls), sorted(nonTerminalIds))
  for (const id of terminalIds) assert.equal(controller.calls.includes(id), false, id)
  assert.equal(env.calls.agentResume.length, 0)

  assert.equal(runtime.runs.size, 14)
  assert.deepEqual(sorted([...runtime.runs.keys()]), sorted(restoredExpected))
  assert.equal(runtime.disposed, false)

  const restoredItems = plan.filter((item) => RESTORED_KINDS.has(item.kind))
  for (const item of restoredItems) {
    assertRestoredRunState(fixture, runtime, item)
    assertPersistedRestoredSnapshot(fixture, item)
  }
  for (const item of plan) {
    const expectedReason = expectedSkippedReason(item.kind)
    if (expectedReason === null) continue
    assert.equal(runtime.runs.has(item.id), false, item.id)
    assertPersistedRestoredSnapshot(fixture, item)
  }
  assertRestoreGoals(fixture, runtime, { expectedPauseCount: 1 })
  assertTimerIsolation(fixture, runtime)

  const activeKinds = plan.filter((item) => ACTIVE_TIMER_KINDS.has(item.kind))
  const activeTimers = clock.activeTimers()
  assert.equal(activeTimers.length, activeKinds.length)
  assert.equal(activeTimers.length, 12)
  for (const timer of activeTimers) assert.equal(timer.delay, HOUR)
  for (const item of activeKinds) {
    const run = runtime.runs.get(item.id)
    assert.ok(activeTimers.includes(run.timer), item.id)
  }

  const victim = 'running-disarmed-01 会话/a.b'
  const victimRun = runtime.runs.get(victim)
  const otherRuns = new Map(
    restoredItems
      .filter((item) => item.id !== victim)
      .map((item) => [item.id, runtime.runs.get(item.id)]),
  )
  const otherPhases = new Map([...otherRuns].map(([id, run]) => [id, run.phase]))
  clock.advance(HOUR)
  clock.fireTimer(victimRun.timer)

  assert.equal(victimRun.phase, 'expired')
  assert.equal(store.readSnapshot(victim).status, 'expired')
  assert.ok(fs.readFileSync(store.statePath(victim), 'utf8').includes('- status: expired'))
  assert.equal(env.goalStates.get(victim).phase, 'paused')
  assert.equal(env.calls.pause.length, 2)
  assert.equal(env.calls.resume.length, 7)
  for (const [id, run] of otherRuns) {
    assert.equal(run.phase, otherPhases.get(id), id)
    if (run.timer === null) {
      assert.equal(run.paused, true, id)
    } else {
      assert.ok(clock.activeTimers().includes(run.timer), id)
    }
    assert.equal(run.agent, env.agentPool.get(id), id)
  }
  assert.equal(clock.activeTimers().length, activeKinds.length - 1)
  assert.equal(runtime.runs.size, 14)
})

test('two concurrent restoreSuspended calls on one runtime restore every session and resume every goal once', async (t) => {
  const fixture = buildRestoreFixture(t, 'stress-concurrent-')
  const { env, plan, root } = fixture
  const clock = createClock(NOW)
  const runtime = new PersistentRuntime(
    env.ctx,
    { stateRoot: root, autoResumeAfterRestart: true, wrapUpBefore: '0s', defaultBudget: '1h' },
    clockDeps(clock),
  )
  t.after(() => runtime.dispose())

  const { controller, entered, release } = createController(env, { gateFirst: true })
  const first = runtime.restoreSuspended(controller)
  const enteredSession = await entered
  assert.equal(enteredSession, controller.calls[0])
  assert.equal(runtime._restoring.has(enteredSession), true)
  assert.equal(runtime.runs.size, 0)

  const second = runtime.restoreSuspended(controller)
  assert.equal(runtime.runs.size, 0, 'second call should reach its first await before microtasks run')
  assert.equal(controller.calls.length >= 2, true)
  assert.equal(runtime._restoring.size >= 2, true)

  release()
  const [firstReport, secondReport] = await Promise.all([first, second])

  const restoredExpected = expectedRestoredIds(plan)
  const terminalIds = plan.filter((item) => item.kind.startsWith('terminal-')).map((item) => item.id)
  const nonTerminalIds = plan
    .filter((item) => expectedSkippedReason(item.kind) !== 'terminal')
    .map((item) => item.id)
  const allRestored = [...firstReport.restored, ...secondReport.restored]
  assert.equal(allRestored.length, 14)
  assert.equal(new Set(allRestored).size, 14)
  assert.deepEqual(sorted(allRestored), sorted(restoredExpected))
  assert.equal(new Set(firstReport.restored).size, firstReport.restored.length)
  assert.equal(new Set(secondReport.restored).size, secondReport.restored.length)
  assert.equal(
    firstReport.restored.some((id) => secondReport.restored.includes(id)),
    false,
    'a session must not be reported as restored by both concurrent calls',
  )

  for (const id of restoredExpected) {
    assert.equal(controller.calls.filter((callId) => callId === id).length, 1, id)
  }
  for (const id of terminalIds) assert.equal(controller.calls.includes(id), false, id)
  assert.deepEqual(sorted([...new Set(controller.calls)]), sorted(nonTerminalIds))

  const allSkipped = [...firstReport.skipped, ...secondReport.skipped]
  assert.ok(allSkipped.some((entry) => entry.reason === 'duplicate'), 'overlapping pass should skip in-flight duplicates')
  const skippedReasonSets = new Map()
  for (const entry of allSkipped) {
    if (!skippedReasonSets.has(entry.sessionId)) skippedReasonSets.set(entry.sessionId, new Set())
    skippedReasonSets.get(entry.sessionId).add(entry.reason)
  }
  for (const item of plan) {
    const expectedReason = expectedSkippedReason(item.kind)
    if (expectedReason === null) continue
    assert.ok(skippedReasonSets.get(item.id)?.has(expectedReason), `${item.id} -> ${expectedReason}`)
  }
  for (const entry of allSkipped) {
    assert.ok(
      ['duplicate', 'terminal', 'complete', 'expired'].includes(entry.reason),
      `unexpected skip reason ${entry.reason} for ${entry.sessionId}`,
    )
  }
  for (const id of [...new Set([...allRestored, ...skippedReasonSets.keys()])]) {
    assert.ok(plan.some((item) => item.id === id), id)
  }
  assert.equal(new Set([...allRestored, ...skippedReasonSets.keys()]).size, 20)

  assert.equal(runtime.runs.size, 14)
  assert.deepEqual(sorted([...runtime.runs.keys()]), sorted(restoredExpected))
  assert.equal(runtime._restoring.size, 0)
  for (const item of plan.filter((entry) => RESTORED_KINDS.has(entry.kind))) {
    assertRestoredRunState(fixture, runtime, item)
    assertPersistedRestoredSnapshot(fixture, item)
  }
  assertRestoreGoals(fixture, runtime, { expectedPauseCount: 1 })
  assertTimerIsolation(fixture, runtime)
  assert.equal(clock.activeTimers().length, 12)
  assert.equal(env.calls.resume.length, 7)
  assert.equal(new Set(env.calls.resume.map((call) => call.sessionId)).size, 7)
})

test('three runtimes with independent store roots restore concurrently without cross-runtime interference', async (t) => {
  const ids = [
    'shared-running-01',
    'shared-running-02',
    'shared-running-03',
    'shared-armed-01',
    'shared-armed-02',
    'shared-paused-01',
    'shared-goal-complete-01',
    'shared-terminal-complete-01',
    'shared-terminal-stopped-01',
  ]
  const expectedRestored = [
    'shared-running-01',
    'shared-running-02',
    'shared-running-03',
    'shared-armed-01',
    'shared-armed-02',
    'shared-paused-01',
  ]
  const resumedIds = ['shared-running-01', 'shared-running-02', 'shared-running-03']
  const activeIds = [
    'shared-running-01',
    'shared-running-02',
    'shared-running-03',
    'shared-armed-01',
    'shared-armed-02',
  ]
  const runtimes = []

  for (let index = 0; index < 3; index += 1) {
    const tag = `r${index}`
    const root = tempDir(t, `stress-multi-${tag}-`)
    const store = new RunStore({ root })
    const env = createMultiEnv(ids)
    const clock = createClock(NOW)

    for (const id of ids) {
      const base = snapshotFixture(store, id, {
        objective: `objective ${tag} ${id}`,
        checkpointText: `checkpoint ${tag} ${id}`,
      })
      let snapshot = base
      let goal = null
      if (id.startsWith('shared-running')) {
        goal = goalFixture(id, { revision: 3, objective: `goal ${tag} ${id}` })
      } else if (id.startsWith('shared-armed')) {
        snapshot = { ...base, status: 'armed', previousPhase: null, goalId: null, objective: null, checkpointText: null, checkpointUpdatedAt: null }
      } else if (id === 'shared-paused-01') {
        snapshot = { ...base, status: 'paused', paused: true, pausedRemainingMs: BUDGET - 9_000 }
        goal = goalFixture(id, { revision: 6, objective: `goal ${tag} ${id}` })
      } else if (id.startsWith('shared-goal-complete')) {
        goal = goalFixture(id, { revision: 7, phase: 'complete', objective: `goal ${tag} ${id}` })
      } else if (id === 'shared-terminal-complete-01') {
        snapshot = { ...base, status: 'complete', objective: `completed ${tag} ${id}` }
      } else if (id === 'shared-terminal-stopped-01') {
        snapshot = { ...base, status: 'stopped', objective: `stopped ${tag} ${id}` }
      }
      store.saveSnapshot(id, snapshot)
      if (goal !== null) env.goalStates.set(id, goal)
    }

    const runtime = new PersistentRuntime(
      env.ctx,
      { stateRoot: root, autoResumeAfterRestart: true, wrapUpBefore: '0s', defaultBudget: '1h' },
      clockDeps(clock),
    )
    t.after(() => runtime.dispose())
    runtimes.push({
      tag,
      root,
      store,
      env,
      clock,
      runtime,
      controller: createController(env).controller,
    })
  }

  const roots = runtimes.map((entry) => entry.root)
  assert.equal(new Set(roots).size, 3)

  const reports = await Promise.all(
    runtimes.map((entry) => entry.runtime.restoreSuspended(entry.controller)),
  )

  for (let index = 0; index < runtimes.length; index += 1) {
    const { tag, store, env, clock, runtime } = runtimes[index]
    const report = reports[index]
    assert.deepEqual(sorted(report.restored), sorted(expectedRestored), tag)
    assert.deepEqual(
      sorted(report.skipped.map((entry) => `${entry.sessionId}:${entry.reason}`)),
      [
        'shared-goal-complete-01:complete',
        'shared-terminal-complete-01:terminal',
        'shared-terminal-stopped-01:terminal',
      ].sort(),
      tag,
    )
    assert.equal(runtime.runs.size, 6, tag)
    assert.deepEqual(sorted([...runtime.runs.keys()]), sorted(expectedRestored), tag)

    for (const id of expectedRestored) {
      const run = runtime.runs.get(id)
      assert.equal(run.agent, env.agentPool.get(id), `${tag} ${id}`)
      assert.equal(run.statePath, store.statePath(id), `${tag} ${id}`)
      if (id === 'shared-paused-01') {
        assert.equal(run.paused, true, tag)
        assert.equal(run.timer, null, tag)
        assert.equal(run.checkpointText, `checkpoint ${tag} ${id}`, tag)
      } else if (id.startsWith('shared-armed')) {
        assert.equal(run.phase, 'armed', `${tag} ${id}`)
        assert.equal(run.goalId, null, `${tag} ${id}`)
        assert.equal(run.checkpointText, null, `${tag} ${id}`)
        assert.ok(run.timer, `${tag} ${id}`)
      } else {
        assert.equal(run.phase, 'running', `${tag} ${id}`)
        assert.equal(run.goalId, `goal-${id}`, `${tag} ${id}`)
        assert.equal(run.checkpointText, `checkpoint ${tag} ${id}`, `${tag} ${id}`)
        assert.equal(run.objective, `objective ${tag} ${id}`, `${tag} ${id}`)
        assert.ok(run.timer, `${tag} ${id}`)
      }
    }
    for (const other of runtimes) {
      if (other === runtimes[index]) continue
      for (const run of runtime.runs.values()) {
        assert.notEqual(run.agent, other.env.agentPool.get(run.sessionId), `${tag} cross-agent`)
      }
    }

    assert.equal(env.calls.resume.length, 3, tag)
    assert.deepEqual(sorted(env.calls.resume.map((call) => call.sessionId)), sorted(resumedIds), tag)
    for (const call of env.calls.resume) {
      assert.equal(call.agent, env.agentPool.get(call.sessionId), `${tag} resume agent`)
      assert.deepEqual(call.ref, { id: `goal-${call.sessionId}`, revision: 3 }, tag)
    }
    assert.equal(env.calls.pause.length, 0, tag)
    assert.equal(env.calls.disarm.length, 0, tag)

    for (const id of ids) {
      const snapshot = store.readSnapshot(id)
      assert.ok(snapshot.objective === null || String(snapshot.objective).includes(tag), `${tag} ${id}`)
      if (!expectedRestored.includes(id) && !id.startsWith('shared-goal-complete')) {
        assert.ok(['complete', 'stopped'].includes(snapshot.status), `${tag} ${id}`)
      }
    }
    assert.deepEqual(sorted(fs.readdirSync(roots[index])), sorted(ids), tag)
    assert.equal(clock.activeTimers().length, activeIds.length, tag)
    for (const id of activeIds) {
      const run = runtime.runs.get(id)
      assert.ok(clock.activeTimers().includes(run.timer), `${tag} ${id}`)
      assert.equal(run.timer.delay, HOUR, `${tag} ${id}`)
    }
  }

  const victim = runtimes[1]
  victim.runtime.dispose()
  assert.equal(victim.runtime.runs.size, 0, 'disposed runtime cleared its runs')
  assert.equal(victim.clock.activeTimers().length, 0, 'disposed runtime cleared its timers')
  for (const id of resumedIds) {
    const snapshot = victim.store.readSnapshot(id)
    assert.equal(snapshot.status, 'suspended', id)
    assert.equal(snapshot.previousPhase, 'running', id)
    assert.equal(victim.env.goalStates.get(id).activation, 'disarmed', id)
  }
  for (const index of [0, 2]) {
    const survivor = runtimes[index]
    assert.equal(survivor.runtime.runs.size, 6, survivor.tag)
    assert.equal(survivor.clock.activeTimers().length, activeIds.length, survivor.tag)
    for (const id of resumedIds) {
      assert.equal(survivor.runtime.runs.get(id).phase, 'running', `${survivor.tag} ${id}`)
      assert.equal(survivor.env.goalStates.get(id).activation, 'armed', `${survivor.tag} ${id}`)
      assert.ok(survivor.clock.activeTimers().includes(survivor.runtime.runs.get(id).timer), `${survivor.tag} ${id}`)
    }
    assert.equal(survivor.env.calls.resume.length, 3, survivor.tag)
  }
})

test('watchFile handles concurrent waiters across sessions and leaves no waiter or timer leaks after change, abort, stop, and dispose', async (t) => {
  const ids = ['watch-a', 'watch-b', 'watch-c', 'watch-d', 'watch-e', 'watch-f']
  const root = tempDir(t, 'stress-watch-root-')
  const directory = tempDir(t, 'stress-watch-files-')
  const store = new RunStore({ root })
  const env = createMultiEnv(ids)
  const start = Date.now()
  for (const id of ids) {
    store.saveSnapshot(id, snapshotFixture(store, id, {
      status: 'armed',
      previousPhase: null,
      goalId: null,
      objective: null,
      checkpointText: null,
      checkpointUpdatedAt: null,
      startedAt: start,
      deadlineAt: start + HOUR,
      budgetMs: HOUR,
      updatedAt: start,
    }))
  }

  const realSetTimeout = globalThis.setTimeout
  const realClearTimeout = globalThis.clearTimeout
  const live = new Set()
  const runtime = new PersistentRuntime(
    env.ctx,
    { stateRoot: root, autoResumeAfterRestart: true, wrapUpBefore: '0s', defaultBudget: '1h', watchIntervalMs: 20 },
    {
      setTimeout(callback, delay) {
        let handle = null
        handle = realSetTimeout(() => {
          live.delete(handle)
          callback()
        }, delay)
        live.add(handle)
        return handle
      },
      clearTimeout(handle) {
        live.delete(handle)
        realClearTimeout(handle)
      },
    },
  )
  t.after(() => runtime.dispose())

  const { controller } = createController(env)
  const report = await runtime.restoreSuspended(controller)
  assert.deepEqual(sorted(report.restored), sorted(ids))
  assert.equal(runtime.runs.size, ids.length)
  assert.equal(live.size, ids.length, 'only one expiry timer per restored session')

  const file = (name) => path.join(directory, name)
  fs.writeFileSync(file('a-1.txt'), 'a-one')
  fs.writeFileSync(file('a-2.txt'), 'a-two')
  fs.writeFileSync(file('a-3.txt'), 'a-three')
  fs.writeFileSync(file('b-1.txt'), 'b-one')
  fs.writeFileSync(file('d-1.txt'), 'd-one')
  fs.writeFileSync(file('e-1.txt'), 'e-one')
  fs.writeFileSync(file('f-1.txt'), 'f-one')

  const observe = (promise) => promise.then(
    (value) => ({ ok: true, value }),
    (error) => ({ ok: false, error }),
  )
  const abortA4 = new AbortController()
  const signal = () => new AbortController().signal

  const w = {
    a1: observe(runtime.watchFile('watch-a', file('a-1.txt'), 5, 'a1 changed', signal())),
    a2: observe(runtime.watchFile('watch-a', file('a-2.txt'), 5, 'a2 changed', signal())),
    a3: observe(runtime.watchFile('watch-a', file('a-3.txt'), 2, 'a3 timeout', signal())),
    a4: observe(runtime.watchFile('watch-a', file('a-4.txt'), 5, 'a4 aborted', abortA4.signal)),
    b1: observe(runtime.watchFile('watch-b', file('b-1.txt'), 5, 'b1 changed', signal())),
    b2: observe(runtime.watchFile('watch-b', file('b-2.txt'), 5, 'b2 appeared', signal())),
    c1: observe(runtime.watchFile('watch-c', file('c-1.txt'), 5, 'c1 appeared', signal())),
    d1: observe(runtime.watchFile('watch-d', file('d-1.txt'), 2, 'd1 timeout', signal())),
    e1: observe(runtime.watchFile('watch-e', file('e-1.txt'), 5, 'e1 stopped', signal())),
    f1: observe(runtime.watchFile('watch-f', file('f-1.txt'), 5, 'f1 disposed', signal())),
  }

  const runA = runtime.runs.get('watch-a')
  const runB = runtime.runs.get('watch-b')
  const runC = runtime.runs.get('watch-c')
  const runD = runtime.runs.get('watch-d')
  const runE = runtime.runs.get('watch-e')
  const runF = runtime.runs.get('watch-f')

  assert.equal(runA.waiters.size, 4)
  assert.equal(runB.waiters.size, 2)
  assert.equal(runC.waiters.size, 1)
  assert.equal(runD.waiters.size, 1)
  assert.equal(runE.waiters.size, 1)
  assert.equal(runF.waiters.size, 1)
  for (const run of [runA, runB, runC, runD, runE, runF]) assert.ok(run.resting)
  assert.equal(runA.resting.reason, 'a3 timeout', 'resting tracks the earliest waiter deadline')
  assert.equal(live.size, ids.length + 10 * 2, 'each waiter owns one timeout and one poll timer')

  await sleep(90)
  fs.appendFileSync(file('a-1.txt'), ' + more')
  fs.appendFileSync(file('a-2.txt'), ' + more')
  fs.appendFileSync(file('b-1.txt'), ' + more')
  fs.writeFileSync(file('b-2.txt'), 'b-two created')
  fs.writeFileSync(file('c-1.txt'), 'c-one created')
  abortA4.abort()
  const stopped = runtime.stopRun('watch-e', 'stopped')
  assert.equal(stopped, true)

  assert.equal(runA.waiters.size, 3, 'aborting one waiter leaves the other three in watch-a')
  assert.equal(runB.waiters.size, 2)
  assert.equal(runC.waiters.size, 1)
  assert.equal(runD.waiters.size, 1)
  assert.equal(runE.waiters.size, 0, 'stopping watch-e wakes its waiter immediately')
  assert.equal(runE.resting, null)
  assert.equal(runE.phase, 'stopped')
  assert.equal(runF.waiters.size, 1, 'disposing later must not disturb other sessions')
  const remainingWaiters = 3 + 2 + 1 + 1 + 1
  assert.equal(live.size, remainingWaiters * 2 + 5, 'abort and stop clear exactly their own timers')

  const [a1, a2, a4, b1, b2, c1] = await Promise.all([w.a1, w.a2, w.a4, w.b1, w.b2, w.c1])
  for (const [name, result, expectedPath, expectedReason] of [
    ['a1', a1, file('a-1.txt'), 'a1 changed'],
    ['a2', a2, file('a-2.txt'), 'a2 changed'],
    ['b1', b1, file('b-1.txt'), 'b1 changed'],
    ['b2', b2, file('b-2.txt'), 'b2 appeared'],
    ['c1', c1, file('c-1.txt'), 'c1 appeared'],
  ]) {
    assert.equal(result.ok, true, name)
    assert.equal(result.value.watched, true, name)
    assert.equal(result.value.changed, true, name)
    assert.equal(result.value.path, expectedPath, name)
    assert.equal(result.value.reason, expectedReason, name)
    assert.equal(typeof result.value.elapsedMs, 'number', name)
  }
  assert.equal(a4.ok, false)
  assert.equal(a4.error?.name, 'AbortError')

  assert.equal(runA.waiters.size, 1)
  assert.equal(runA.waiters.values().next().value.reason, 'a3 timeout')
  assert.equal(runA.resting?.reason, 'a3 timeout')
  assert.equal(runB.waiters.size, 0)
  assert.equal(runB.resting, null)
  assert.equal(runC.waiters.size, 0)
  assert.equal(runC.resting, null)
  assert.equal(runD.waiters.size, 1)
  assert.equal(runE.waiters.size, 0)
  assert.equal(runF.waiters.size, 1)
  assert.equal(live.size, 3 * 2 + 5, 'settled change waiters clear both their timers')

  const [a3, d1] = await Promise.all([w.a3, w.d1])
  for (const [name, result, expectedPath, expectedReason] of [
    ['a3', a3, file('a-3.txt'), 'a3 timeout'],
    ['d1', d1, file('d-1.txt'), 'd1 timeout'],
  ]) {
    assert.equal(result.ok, true, name)
    assert.equal(result.value.watched, true, name)
    assert.equal(result.value.changed, false, name)
    assert.equal(result.value.path, expectedPath, name)
    assert.equal(result.value.reason, expectedReason, name)
    assert.equal(Object.hasOwn(result.value, 'endedBy'), false, name)
    assert.ok(result.value.elapsedMs >= 1_900, `${name} elapsedMs=${result.value.elapsedMs}`)
    assert.ok(result.value.elapsedMs < 10_000, `${name} elapsedMs=${result.value.elapsedMs}`)
  }
  assert.equal(runA.waiters.size, 0)
  assert.equal(runA.resting, null)
  assert.equal(runD.waiters.size, 0)
  assert.equal(runD.resting, null)

  const e1 = await w.e1
  assert.equal(e1.ok, true)
  assert.equal(e1.value.watched, true)
  assert.equal(e1.value.changed, false)
  assert.equal(e1.value.endedBy, 'stopped')
  assert.equal(e1.value.path, file('e-1.txt'))
  assert.equal(e1.value.reason, 'e1 stopped')

  assert.equal(runF.waiters.size, 1)
  assert.equal(live.size, 1 * 2 + 5, 'exactly the remaining waiter and five active run timers stay live')
  assert.equal(runtime.runs.get('watch-e').phase, 'stopped')

  runtime.dispose()
  const f1 = await w.f1
  assert.equal(f1.ok, true)
  assert.equal(f1.value.watched, true)
  assert.equal(f1.value.changed, false)
  assert.equal(f1.value.endedBy, 'disposed')
  assert.equal(f1.value.path, file('f-1.txt'))
  assert.equal(f1.value.reason, 'f1 disposed')
  assert.equal(runF.waiters.size, 0)
  assert.equal(runF.resting, null)
  assert.equal(runtime.runs.size, 0)
  assert.equal(live.size, 0, 'dispose clears every remaining expiry timer')
  assert.equal(env.calls.create.length, 0)
  assert.equal(env.calls.resume.length, 0)
})
