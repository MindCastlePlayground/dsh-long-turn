import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  persistentModeProjection,
  createPersistentModeProjection,
  applyPersistentModeEvent,
} from '../src/host/projection.js'
import { newWork, workView } from '../src/host/work.js'
import { PersistentRuntime } from '../src/host/runtime.js'
import { RunStore } from '../src/host/store.js'
import * as indexPlugin from '../index.js'

const INACTIVE_VIEW = {
  active: false,
  paused: false,
  deadlineAt: null,
  startedAt: null,
  budgetMs: null,
}

const INITIAL_STATE = {
  active: false,
  paused: false,
  deadlineAt: null,
  startedAt: null,
  budgetMs: null,
  pausedRemainingMs: null,
  awaitingGoal: false,
  pendingCommandId: null,
  pendingVerb: null,
  pendingBudgetMs: null,
  ownedGoalId: null,
  view: INACTIVE_VIEW,
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value)) deepFreeze(child)
  }
  return value
}

function commandRun(overrides = {}, time = 1) {
  return {
    type: 'command/run',
    seq: 1,
    time,
    data: {
      commandId: 'cmd-1',
      name: 'longturn',
      args: ' on 2h',
      source: { kind: 'user' },
      ...overrides,
    },
  }
}

function commandDone(commandId, kind = 'success', extra = {}, time = 2) {
  return {
    type: 'command/done',
    seq: 2,
    time,
    data: { commandId, kind, ...extra },
  }
}

function goalChange(operation, extra = {}) {
  return {
    type: 'goal/change',
    seq: 3,
    time: 3,
    data: { operation, ...extra },
  }
}

function projectionUserMessage(options = {}) {
  const kind = options.kind ?? 'user'
  const rpcId = Object.hasOwn(options, 'rpcId') ? options.rpcId : 'rpc-1'
  const source = { kind }
  if (rpcId !== undefined) source.rpcId = rpcId
  return {
    type: 'user/message',
    seq: 4,
    time: 4,
    data: {
      id: 'message-1',
      role: 'user',
      content: [{ type: 'text', text: 'Do the task' }],
      source,
    },
  }
}

function stateAfter(...events) {
  return events.reduce(
    (state, event) => applyPersistentModeEvent(state, event),
    persistentModeProjection.init({}, 0),
  )
}

test('projection exposes v3 metadata, the five-key view contract, and configured factories', () => {
  assert.equal(persistentModeProjection.key, 'longTurn')
  assert.equal(persistentModeProjection.stateVersion, 3)
  assert.equal(typeof persistentModeProjection.init, 'function')
  assert.equal(typeof persistentModeProjection.apply, 'function')
  assert.equal(typeof persistentModeProjection.wire.view, 'function')
  assert.equal(typeof persistentModeProjection.stateSchema.parse, 'function')
  assert.equal(typeof persistentModeProjection.wire.viewSchema.parse, 'function')

  const first = persistentModeProjection.init({ id: 's1' }, 0)
  const second = persistentModeProjection.init({ id: 's2' }, 0)
  assert.deepEqual(first, INITIAL_STATE)
  assert.deepEqual(second, INITIAL_STATE)
  assert.notEqual(first, second)
  assert.notEqual(first.view, second.view)
  assert.deepEqual(first.view, {
    active: false,
    paused: false,
    deadlineAt: null,
    startedAt: null,
    budgetMs: null,
  })
  assert.deepEqual(Object.keys(first).sort(), [
    'active',
    'awaitingGoal',
    'budgetMs',
    'deadlineAt',
    'ownedGoalId',
    'paused',
    'pausedRemainingMs',
    'pendingBudgetMs',
    'pendingCommandId',
    'pendingVerb',
    'startedAt',
    'view',
  ])

  const twelveHours = 12 * HOUR
  const configured = createPersistentModeProjection({ defaultBudgetMs: twelveHours })
  assert.notEqual(configured, persistentModeProjection)
  assert.equal(configured.key, 'longTurn')
  assert.equal(configured.stateVersion, 3)
  let state = configured.init({}, 0)
  state = configured.apply(state, commandRun({ commandId: 'cfg-on', args: ' on' }, 1_000))
  state = configured.apply(state, commandDone('cfg-on', 'success', {}, 1_000))
  assert.deepEqual(state.view, {
    active: true,
    paused: false,
    deadlineAt: 1_000 + twelveHours,
    startedAt: 1_000,
    budgetMs: twelveHours,
  })
  assert.equal(state.pausedRemainingMs, null)

  let defaultState = persistentModeProjection.init({}, 0)
  defaultState = persistentModeProjection.apply(
    defaultState,
    commandRun({ commandId: 'default-on', args: ' on' }, 5_000),
  )
  defaultState = persistentModeProjection.apply(
    defaultState,
    commandDone('default-on', 'success', {}, 5_000),
  )
  assert.equal(defaultState.view.budgetMs, 24 * HOUR)
  assert.equal(defaultState.view.deadlineAt, 5_000 + 24 * HOUR)
})

test('hand-written state and view schemas accept valid active, paused, and pending values by reference', () => {
  const state = persistentModeProjection.init({}, 0)
  assert.equal(persistentModeProjection.stateSchema.parse(state), state)
  assert.equal(
    persistentModeProjection.wire.viewSchema.parse(state.view),
    state.view,
  )

  const activeView = {
    active: true,
    paused: false,
    deadlineAt: 7_200_000,
    startedAt: 0,
    budgetMs: 7_200_000,
  }
  const pending = {
    ...INITIAL_STATE,
    active: true,
    deadlineAt: activeView.deadlineAt,
    startedAt: 0,
    budgetMs: activeView.budgetMs,
    awaitingGoal: true,
    ownedGoalId: 'goal-owned',
    pendingCommandId: 'cmd-2',
    pendingVerb: 'off',
    pendingBudgetMs: null,
    view: activeView,
  }
  assert.equal(persistentModeProjection.stateSchema.parse(pending), pending)
  assert.equal(persistentModeProjection.wire.view(pending), pending.view)
  assert.deepEqual(JSON.parse(JSON.stringify(pending)), pending)

  const pausedView = {
    active: true,
    paused: true,
    deadlineAt: 10_000,
    startedAt: 0,
    budgetMs: 10_000,
  }
  const paused = {
    ...INITIAL_STATE,
    active: true,
    paused: true,
    deadlineAt: pausedView.deadlineAt,
    startedAt: pausedView.startedAt,
    budgetMs: pausedView.budgetMs,
    pausedRemainingMs: 5_000,
    awaitingGoal: true,
    ownedGoalId: 'goal-paused',
    view: pausedView,
  }
  assert.equal(persistentModeProjection.stateSchema.parse(paused), paused)
  assert.equal(persistentModeProjection.wire.viewSchema.parse(pausedView), pausedView)

  const onPending = {
    ...INITIAL_STATE,
    pendingCommandId: 'cmd-on',
    pendingVerb: 'on',
    pendingBudgetMs: 30_000,
  }
  assert.equal(persistentModeProjection.stateSchema.parse(onPending), onPending)
})

test('hand-written schemas reject malformed persisted state and view values', () => {
  const activeView = {
    active: true,
    paused: false,
    deadlineAt: 100,
    startedAt: 10,
    budgetMs: 90,
  }
  const active = {
    ...INITIAL_STATE,
    active: true,
    deadlineAt: activeView.deadlineAt,
    startedAt: activeView.startedAt,
    budgetMs: activeView.budgetMs,
    view: activeView,
  }
  const paused = {
    ...active,
    paused: true,
    pausedRemainingMs: 50,
    view: { ...activeView, paused: true },
  }
  const stateWithoutOwnedGoalId = { ...INITIAL_STATE }
  delete stateWithoutOwnedGoalId.ownedGoalId
  const invalidStates = [
    null,
    undefined,
    false,
    [],
    {},
    { ...INITIAL_STATE, active: 'no' },
    { ...INITIAL_STATE, paused: 'yes' },
    { ...INITIAL_STATE, awaitingGoal: 'yes' },
    { ...INITIAL_STATE, pendingCommandId: 1 },
    { ...INITIAL_STATE, pendingCommandId: 'cmd-1' },
    { ...INITIAL_STATE, pendingVerb: 'pause' },
    { ...INITIAL_STATE, pendingCommandId: 'cmd-1', pendingVerb: 'jump' },
    { ...INITIAL_STATE, pendingCommandId: 'cmd-1', pendingVerb: 'on', pendingBudgetMs: '30m' },
    { ...INITIAL_STATE, paused: true },
    { ...INITIAL_STATE, deadlineAt: 100 },
    { ...active, pausedRemainingMs: 10 },
    { ...paused, pausedRemainingMs: null },
    { ...paused, pausedRemainingMs: 'lots' },
    { ...paused, pausedRemainingMs: -1 },
    { ...active, view: { ...active.view, deadlineAt: 101 } },
    { ...active, view: { active: true } },
    { ...INITIAL_STATE, ownedGoalId: 7 },
    stateWithoutOwnedGoalId,
    { ...INITIAL_STATE, extra: true },
    {
      ...active,
      active: false,
    },
  ]
  for (const value of invalidStates) {
    assert.throws(
      () => persistentModeProjection.stateSchema.parse(value),
      (error) => error instanceof Error,
    )
  }

  const invalidViews = [
    null,
    undefined,
    false,
    [],
    {},
    { active: false },
    { ...INACTIVE_VIEW, extra: true },
    { ...INACTIVE_VIEW, active: 'yes' },
    { ...INACTIVE_VIEW, paused: 'no' },
    { ...INACTIVE_VIEW, deadlineAt: 100 },
    { ...INACTIVE_VIEW, paused: true },
    { active: true, paused: false, deadlineAt: null, startedAt: 10, budgetMs: 90 },
    { ...activeView, budgetMs: 0 },
    { ...activeView, deadlineAt: 5, startedAt: 10 },
  ]
  for (const value of invalidViews) {
    assert.throws(
      () => persistentModeProjection.wire.viewSchema.parse(value),
      (error) => error instanceof Error,
    )
  }
})

test('unrelated events and non-mutating commands keep the exact state reference', () => {
  const state = deepFreeze(persistentModeProjection.init({}, 0))
  const events = [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    { type: 'command/run', data: { commandId: 'c1', name: 'other', args: ' on' } },
    commandRun({ args: ' status' }),
    commandRun({ args: '' }),
    commandRun({ args: '   ' }),
    commandRun({ args: undefined }),
    commandRun({ args: 'on-extra' }),
    commandRun({ args: 'offside' }),
    commandRun({ args: ' cleanup 10' }),
    commandDone('unknown', 'success'),
    goalChange('pause'),
    goalChange('complete'),
    projectionUserMessage(),
  ]
  for (const event of events) {
    assert.equal(persistentModeProjection.apply(state, event), state)
  }

  const withoutArgs = commandRun()
  delete withoutArgs.data.args
  assert.equal(persistentModeProjection.apply(state, withoutArgs), state)
})

test('command/run records on, off, pause, and resume pending metadata without replacing the view', () => {
  const initial = deepFreeze(persistentModeProjection.init({}, 0))
  const on = persistentModeProjection.apply(initial, commandRun({ args: '\t on 2h ' }))
  assert.notEqual(on, initial)
  assert.deepEqual(on, {
    ...INITIAL_STATE,
    pendingCommandId: 'cmd-1',
    pendingVerb: 'on',
    pendingBudgetMs: 2 * HOUR,
    view: initial.view,
  })
  assert.equal(on.view, initial.view)
  assert.equal(persistentModeProjection.wire.view(on), initial.view)
  assert.equal(initial.pendingCommandId, null)

  for (const [verb, commandId] of [['off', 'cmd-2'], ['pause', 'cmd-3'], ['resume', 'cmd-4']]) {
    const pending = persistentModeProjection.apply(
      on,
      commandRun({ commandId, args: `\n ${verb} ` }),
    )
    assert.equal(pending.pendingCommandId, commandId, verb)
    assert.equal(pending.pendingVerb, verb, verb)
    assert.equal(pending.pendingBudgetMs, null, verb)
    assert.equal(pending.view, initial.view, verb)
    assert.equal(pending.active, false, verb)
  }
})

test('successful on commits startedAt, budgetMs, and deadlineAt from the command completion time', () => {
  const initial = persistentModeProjection.init({}, 0)
  const onPending = persistentModeProjection.apply(
    initial,
    commandRun({ commandId: 'on-30m', args: ' on 30m' }, 1_000),
  )
  assert.equal(onPending.view, initial.view)
  const onSucceeded = persistentModeProjection.apply(
    onPending,
    commandDone('on-30m', 'success', {}, 1_000),
  )
  const budgetMs = 30 * 60 * 1_000
  assert.deepEqual(onSucceeded, {
    ...INITIAL_STATE,
    active: true,
    deadlineAt: 1_000 + budgetMs,
    startedAt: 1_000,
    budgetMs,
    view: {
      active: true,
      paused: false,
      deadlineAt: 1_000 + budgetMs,
      startedAt: 1_000,
      budgetMs,
    },
  })
  assert.notEqual(onSucceeded.view, initial.view)

  const offPending = persistentModeProjection.apply(
    onSucceeded,
    commandRun({ commandId: 'off-1', args: ' off' }, 2_000),
  )
  assert.equal(offPending.view, onSucceeded.view)
  const offSucceeded = persistentModeProjection.apply(
    offPending,
    commandDone('off-1', 'success', {}, 2_000),
  )
  assert.deepEqual(offSucceeded, INITIAL_STATE)
  assert.notEqual(offSucceeded.view, onSucceeded.view)
  assert.notEqual(offSucceeded.view, initial.view)
})

test('pause freezes remaining budget and resume recomputes the deadline without resetting startedAt', () => {
  const budgetMs = 30 * 60 * 1_000
  const deadlineAt = 1_000 + budgetMs
  const active = stateAfter(
    commandRun({ commandId: 'on-1', args: ' on 30m' }, 1_000),
    commandDone('on-1', 'success', {}, 1_000),
  )
  const pausePending = persistentModeProjection.apply(
    active,
    commandRun({ commandId: 'pause-1', args: ' pause' }, 4_000),
  )
  assert.equal(pausePending.view, active.view)
  assert.equal(pausePending.pendingVerb, 'pause')
  const paused = persistentModeProjection.apply(
    pausePending,
    commandDone('pause-1', 'success', {}, 4_000),
  )
  const pausedRemainingMs = deadlineAt - 4_000
  assert.deepEqual(paused, {
    ...INITIAL_STATE,
    active: true,
    paused: true,
    deadlineAt,
    startedAt: 1_000,
    budgetMs,
    pausedRemainingMs,
    view: {
      active: true,
      paused: true,
      deadlineAt,
      startedAt: 1_000,
      budgetMs,
    },
  })

  const resumePending = persistentModeProjection.apply(
    paused,
    commandRun({ commandId: 'resume-1', args: ' resume' }, 10_000),
  )
  assert.equal(resumePending.view, paused.view)
  const resumed = persistentModeProjection.apply(
    resumePending,
    commandDone('resume-1', 'success', {}, 10_000),
  )
  const resumedDeadlineAt = 10_000 + pausedRemainingMs
  assert.deepEqual(resumed, {
    ...INITIAL_STATE,
    active: true,
    deadlineAt: resumedDeadlineAt,
    startedAt: 1_000,
    budgetMs,
    view: {
      active: true,
      paused: false,
      deadlineAt: resumedDeadlineAt,
      startedAt: 1_000,
      budgetMs,
    },
  })
  assert.notEqual(resumed.view, paused.view)
  assert.notEqual(resumed.view, active.view)

  const offFromPaused = persistentModeProjection.apply(
    persistentModeProjection.apply(
      resumed,
      commandRun({ commandId: 'off-paused', args: ' off' }, 12_000),
    ),
    commandDone('off-paused', 'success', {}, 12_000),
  )
  assert.deepEqual(offFromPaused, INITIAL_STATE)
})

test('failed command/done clears pending without changing active, paused state, or replacing the view', () => {
  const initial = persistentModeProjection.init({}, 0)
  const onPending = persistentModeProjection.apply(initial, commandRun({ args: ' on nope' }))
  const onFailed = persistentModeProjection.apply(
    onPending,
    commandDone('cmd-1', 'error', { text: 'invalid duration' }),
  )
  assert.deepEqual(onFailed, INITIAL_STATE)
  assert.equal(onFailed.view, initial.view)
  assert.notEqual(onFailed, onPending)

  const active = stateAfter(
    commandRun({ commandId: 'c1', args: ' on' }),
    commandDone('c1'),
    projectionUserMessage(),
    goalChange('create', { goal: { id: 'goal-owned', revision: 1 } }),
  )
  assert.equal(active.ownedGoalId, 'goal-owned')
  assert.equal(active.awaitingGoal, false)
  const failureCases = [
    ['off', 'pause failed'],
    ['pause', 'pause failed'],
    ['resume', 'not paused'],
  ]
  for (const [verb, message] of failureCases) {
    const pending = persistentModeProjection.apply(
      active,
      commandRun({ commandId: `failed-${verb}`, args: ` ${verb}` }),
    )
    const failed = persistentModeProjection.apply(
      pending,
      commandDone(`failed-${verb}`, 'error', { text: message }),
    )
    assert.equal(failed.active, true, verb)
    assert.equal(failed.paused, false, verb)
    assert.equal(failed.pendingCommandId, null, verb)
    assert.equal(failed.pendingVerb, null, verb)
    assert.equal(failed.pendingBudgetMs, null, verb)
    assert.equal(failed.ownedGoalId, 'goal-owned', verb)
    assert.equal(failed.view, active.view, verb)
    assert.notEqual(failed, pending, verb)
  }
  const mismatched = persistentModeProjection.apply(
    onPending,
    commandDone('another-command', 'success'),
  )
  assert.equal(mismatched, onPending)
})

test('goal/change terminal operations clear active and paused runs plus their pending command', () => {
  for (const operation of ['pause', 'complete', 'block', 'clear']) {
    const active = stateAfter(
      commandRun({ commandId: 'on-1', args: ' on' }),
      commandDone('on-1'),
    )
    const awaiting = deepFreeze(persistentModeProjection.apply(
      active,
      projectionUserMessage(),
    ))
    assert.equal(awaiting.awaitingGoal, true)
    assert.equal(awaiting.ownedGoalId, null)
    assert.equal(awaiting.view, active.view)
    const bound = persistentModeProjection.apply(
      awaiting,
      goalChange('create', { goal: { id: 'goal-owned', revision: 1 } }),
    )
    assert.equal(bound.active, true)
    assert.equal(bound.ownedGoalId, 'goal-owned')
    assert.equal(bound.awaitingGoal, false)
    assert.equal(bound.view, active.view)

    const paused = persistentModeProjection.apply(
      persistentModeProjection.apply(
        bound,
        commandRun({ commandId: 'paused-before-terminal', args: ' pause' }, 3),
      ),
      commandDone('paused-before-terminal', 'success', {}, 3),
    )
    assert.equal(paused.paused, true)
    const pendingOff = persistentModeProjection.apply(
      paused,
      commandRun({ commandId: 'off-1', args: ' off' }),
    )
    const terminalData = operation === 'clear'
      ? { cleared: { id: 'goal-owned', revision: 2 } }
      : { goal: { id: 'goal-owned', revision: 2 } }
    const terminated = persistentModeProjection.apply(
      deepFreeze(pendingOff),
      goalChange(operation, terminalData),
    )
    assert.deepEqual(terminated, INITIAL_STATE)
    assert.notEqual(terminated.view, bound.view)
    assert.notEqual(terminated.view, pendingOff.view)
  }
})

test('goal/change create binds only after an rpc user/message and never rebinds an owned or paused run', () => {
  const active = deepFreeze(stateAfter(
    commandRun({ commandId: 'on-1', args: ' on' }),
    commandDone('on-1'),
  ))
  assert.equal(active.awaitingGoal, false)
  const foreignCreate = goalChange('create', {
    goal: { id: 'goal-foreign', revision: 1, phase: 'active' },
  })
  assert.equal(
    persistentModeProjection.apply(active, foreignCreate),
    active,
    'a foreign create before any user message is ignored',
  )
  assert.equal(
    persistentModeProjection.apply(active, projectionUserMessage({ rpcId: undefined })),
    active,
    'a user message without rpcId does not arm awaitingGoal',
  )
  assert.equal(
    persistentModeProjection.apply(active, projectionUserMessage({ kind: 'goal' })),
    active,
    'a goal-sourced message does not arm awaitingGoal',
  )
  assert.equal(
    persistentModeProjection.apply(active, goalChange('create')),
    active,
    'create before awaitingGoal is ignored even without an id',
  )

  const awaiting = persistentModeProjection.apply(active, projectionUserMessage())
  assert.notEqual(awaiting, active)
  assert.equal(awaiting.active, true)
  assert.equal(awaiting.awaitingGoal, true)
  assert.equal(awaiting.ownedGoalId, null)
  assert.equal(awaiting.view, active.view)
  assert.equal(
    persistentModeProjection.apply(awaiting, projectionUserMessage()),
    awaiting,
    'a second rpc user message keeps awaitingGoal true without replacing state',
  )
  assert.equal(
    persistentModeProjection.apply(awaiting, goalChange('create')),
    awaiting,
    'create with no extractable id leaves awaitingGoal armed',
  )

  const bound = persistentModeProjection.apply(
    awaiting,
    goalChange('create', { goal: { id: 'goal-first', revision: 1, phase: 'active' } }),
  )
  assert.notEqual(bound, awaiting)
  assert.equal(bound.active, true)
  assert.equal(bound.ownedGoalId, 'goal-first')
  assert.equal(bound.awaitingGoal, false)
  assert.equal(bound.view, active.view)
  assert.equal(bound.pendingCommandId, null)
  assert.equal(bound.pendingVerb, null)
  assert.equal(bound.pendingBudgetMs, null)

  const secondCreate = goalChange('create', {
    goal: { id: 'goal-second', revision: 1, phase: 'active' },
  })
  assert.equal(persistentModeProjection.apply(bound, secondCreate), bound)

  const paused = persistentModeProjection.apply(
    persistentModeProjection.apply(
      bound,
      commandRun({ commandId: 'pause-bind', args: ' pause' }, 3),
    ),
    commandDone('pause-bind', 'success', {}, 3),
  )
  assert.equal(paused.paused, true)
  assert.equal(
    persistentModeProjection.apply(paused, projectionUserMessage()),
    paused,
    'a paused run does not arm awaitingGoal from a queued user message',
  )
})

test('foreign goal terminal changes leave active and paused projection state untouched', () => {
  const active = deepFreeze(stateAfter(
    commandRun({ commandId: 'on-1', args: ' on' }),
    commandDone('on-1'),
  ))
  const paused = deepFreeze(persistentModeProjection.apply(
    persistentModeProjection.apply(
      active,
      commandRun({ commandId: 'pause-foreign', args: ' pause' }, 3),
    ),
    commandDone('pause-foreign', 'success', {}, 3),
  ))
  for (const state of [active, paused]) {
    for (const operation of ['pause', 'complete', 'block', 'clear']) {
      const data = operation === 'clear'
        ? { cleared: { id: 'someone-else', revision: 2 } }
        : { goal: { id: 'someone-else', revision: 2 } }
      assert.equal(
        persistentModeProjection.apply(state, goalChange(operation, data)),
        state,
      )
    }
    assert.equal(
      persistentModeProjection.apply(state, goalChange('create', {
        goal: { id: 'foreign-goal', revision: 1, phase: 'active' },
      })),
      state,
    )
  }
  assert.equal(active.paused, false)
  assert.equal(paused.paused, true)
})

test('goal/change edit/resume, inactive create, inactive terminal changes, and turn events are ignored', () => {
  const inactive = persistentModeProjection.init({}, 0)
  assert.equal(
    persistentModeProjection.apply(inactive, goalChange('create', { goal: { id: 'g1' } })),
    inactive,
  )
  assert.equal(
    persistentModeProjection.apply(inactive, projectionUserMessage()),
    inactive,
  )
  for (const operation of ['pause', 'complete', 'block', 'clear']) {
    assert.equal(
      persistentModeProjection.apply(inactive, goalChange(operation, {
        goal: { id: 'g1', revision: 2 },
      })),
      inactive,
    )
  }

  const active = deepFreeze(stateAfter(
    commandRun({ commandId: 'on-1', args: ' on' }),
    commandDone('on-1'),
    projectionUserMessage(),
    goalChange('create', { goal: { id: 'goal-owned', revision: 1 } }),
  ))
  for (const operation of ['edit', 'resume', 'unknown']) {
    assert.equal(
      persistentModeProjection.apply(
        active,
        goalChange(operation, { goal: { id: 'goal-owned', revision: 2 } }),
      ),
      active,
    )
  }
  assert.equal(
    persistentModeProjection.apply(active, { type: 'turn/end', data: {} }),
    active,
  )
})

test('budget fold updates an active run deadline and view while preserving startedAt and clearing pending', () => {
  const active = stateAfter(
    commandRun({ commandId: 'on-budget', args: ' on 1h' }, 1_000),
    commandDone('on-budget', 'success', {}, 1_000),
  )
  const pending = persistentModeProjection.apply(
    active,
    commandRun({ commandId: 'budget-active', args: ' budget 3d' }, 2_000),
  )
  assert.equal(pending.pendingVerb, 'budget')
  assert.equal(pending.pendingBudgetMs, 3 * DAY)
  assert.equal(Object.hasOwn(pending, 'view'), true)
  assert.equal(pending.view, active.view)
  assert.doesNotThrow(() => persistentModeProjection.stateSchema.parse(pending))

  const updated = persistentModeProjection.apply(
    pending,
    commandDone('budget-active', 'success', {}, 5_000),
  )
  assert.equal(updated.active, true)
  assert.equal(updated.paused, false)
  assert.equal(updated.startedAt, 1_000)
  assert.equal(updated.budgetMs, 3 * DAY)
  assert.equal(updated.deadlineAt, 5_000 + 3 * DAY)
  assert.equal(updated.pausedRemainingMs, null)
  assert.equal(updated.pendingCommandId, null)
  assert.equal(updated.pendingVerb, null)
  assert.equal(updated.pendingBudgetMs, null)
  assert.deepEqual(updated.view, {
    active: true,
    paused: false,
    deadlineAt: 5_000 + 3 * DAY,
    startedAt: 1_000,
    budgetMs: 3 * DAY,
  })
  assert.doesNotThrow(() => persistentModeProjection.stateSchema.parse(updated))
  assert.doesNotThrow(() => persistentModeProjection.wire.viewSchema.parse(updated.view))
})

test('budget fold while paused updates budget and pausedRemaining but preserves frozen deadline until resume', () => {
  const paused = stateAfter(
    commandRun({ commandId: 'on-paused-budget', args: ' on 24h' }, 1_000),
    commandDone('on-paused-budget', 'success', {}, 1_000),
    commandRun({ commandId: 'pause-for-budget', args: ' pause' }, 4_000),
    commandDone('pause-for-budget', 'success', {}, 4_000),
  )
  const frozenDeadline = paused.deadlineAt
  const pending = persistentModeProjection.apply(
    paused,
    commandRun({ commandId: 'budget-paused', args: ' budget 7d' }, 5_000),
  )
  assert.equal(pending.pendingVerb, 'budget')
  assert.equal(pending.pendingBudgetMs, 7 * DAY)
  const updated = persistentModeProjection.apply(
    pending,
    commandDone('budget-paused', 'success', {}, 6_000),
  )
  assert.equal(updated.active, true)
  assert.equal(updated.paused, true)
  assert.equal(updated.budgetMs, 7 * DAY)
  assert.equal(updated.pausedRemainingMs, 7 * DAY)
  assert.equal(updated.deadlineAt, frozenDeadline)
  assert.equal(updated.startedAt, paused.startedAt)
  assert.deepEqual(updated.view, {
    active: true,
    paused: true,
    deadlineAt: frozenDeadline,
    startedAt: paused.startedAt,
    budgetMs: 7 * DAY,
  })
  assert.equal(updated.pendingCommandId, null)
  assert.doesNotThrow(() => persistentModeProjection.stateSchema.parse(updated))

  const resumed = stateAfter(
    commandRun({ commandId: 'on-resume-new', args: ' on 24h' }, 1_000),
    commandDone('on-resume-new', 'success', {}, 1_000),
    commandRun({ commandId: 'pause-new', args: ' pause' }, 4_000),
    commandDone('pause-new', 'success', {}, 4_000),
    commandRun({ commandId: 'budget-new', args: ' budget 30m' }, 5_000),
    commandDone('budget-new', 'success', {}, 6_000),
    commandRun({ commandId: 'resume-new', args: ' resume' }, 7_000),
    commandDone('resume-new', 'success', {}, 7_000),
  )
  assert.equal(resumed.budgetMs, 30 * MINUTE)
  assert.equal(resumed.paused, false)
  assert.equal(resumed.deadlineAt, 7_000 + 30 * MINUTE)
  assert.equal(resumed.pausedRemainingMs, null)
  assert.doesNotThrow(() => persistentModeProjection.stateSchema.parse(resumed))
})

test('invalid, zero, inactive, or failed budget folds clear pending without changing active or paused state', () => {
  const active = stateAfter(
    commandRun({ commandId: 'on-invalid-budget', args: ' on 1h' }, 1_000),
    commandDone('on-invalid-budget', 'success', {}, 1_000),
  )
  for (const raw of [' budget nope', ' budget 0s', ' budget 1 d', ' budget 1.0d']) {
    const pending = persistentModeProjection.apply(
      active,
      commandRun({ commandId: `budget-invalid-${raw}`, args: raw }, 2_000),
    )
    assert.equal(pending.pendingVerb, 'budget')
    assert.equal(pending.pendingBudgetMs, null)
    assert.doesNotThrow(() => persistentModeProjection.stateSchema.parse(pending))
    const settled = persistentModeProjection.apply(
      pending,
      commandDone(`budget-invalid-${raw}`, 'success', {}, 3_000),
    )
    assert.equal(settled.active, true)
    assert.equal(settled.budgetMs, active.budgetMs)
    assert.equal(settled.deadlineAt, active.deadlineAt)
    assert.equal(settled.startedAt, active.startedAt)
    assert.equal(settled.pendingCommandId, null)
    assert.equal(settled.pendingVerb, null)
    assert.equal(settled.pendingBudgetMs, null)
    assert.equal(settled.view, active.view)
  }

  const failedPending = persistentModeProjection.apply(
    active,
    commandRun({ commandId: 'budget-fails', args: ' budget 2h' }, 2_000),
  )
  const failed = persistentModeProjection.apply(
    failedPending,
    commandDone('budget-fails', 'error', {}, 3_000),
  )
  assert.equal(failed.active, true)
  assert.equal(failed.budgetMs, active.budgetMs)
  assert.equal(failed.deadlineAt, active.deadlineAt)
  assert.equal(failed.view, active.view)
  assert.equal(failed.pendingCommandId, null)

  const inactivePending = stateAfter(
    commandRun({ commandId: 'budget-off', args: ' budget 2h' }, 2_000),
  )
  assert.equal(inactivePending.active, false)
  assert.equal(inactivePending.pendingBudgetMs, 2 * HOUR)
  const inactiveDone = persistentModeProjection.apply(
    inactivePending,
    commandDone('budget-off', 'success', {}, 3_000),
  )
  assert.equal(inactiveDone.active, false)
  assert.equal(inactiveDone.budgetMs, null)
  assert.equal(inactiveDone.deadlineAt, null)
  assert.equal(inactiveDone.pendingCommandId, null)
  assert.equal(inactiveDone.pendingVerb, null)
  assert.equal(inactiveDone.pendingBudgetMs, null)
})

test('fold outputs remain JSON-safe, never mutate frozen inputs, and cover on/pause/resume/off', () => {
  let state = deepFreeze(persistentModeProjection.init({}, 0))
  const events = [
    commandRun({ commandId: 'c1', args: ' on 1h' }, 1_000),
    commandDone('c1', 'success', {}, 1_000),
    projectionUserMessage(),
    goalChange('create', { goal: { id: 'goal-json', revision: 1 } }),
    commandRun({ commandId: 'c-pause', args: ' pause' }, 10_000),
    commandDone('c-pause', 'success', {}, 10_000),
    commandRun({ commandId: 'c-resume', args: ' resume' }, 20_000),
    commandDone('c-resume', 'success', {}, 20_000),
    goalChange('complete', { goal: { id: 'goal-json', revision: 2 } }),
    commandRun({ commandId: 'c2', args: ' off' }),
    commandDone('c2'),
  ]
  for (const event of events) {
    state = persistentModeProjection.apply(state, deepFreeze(event))
    const roundTripped = JSON.parse(JSON.stringify(state))
    assert.deepEqual(roundTripped, state)
    assert.equal(persistentModeProjection.stateSchema.parse(roundTripped), roundTripped)
    assert.equal(
      persistentModeProjection.wire.viewSchema.parse(roundTripped.view),
      roundTripped.view,
    )
    assert.equal(Object.values(state).includes(undefined), false)
  }
})


const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * 60 * SECOND
const DAY = 24 * HOUR
const MAX_TIMEOUT = 2_147_483_647
const SESSION_ID = 'session-persistent-test'
const START_NOW = 1_700_000_000_000

function makeSession(id = SESSION_ID) {
  return { id, seq: 0 }
}

function makeAgent(id = SESSION_ID, session = makeSession(id)) {
  return {
    id,
    session,
    status: 'idle',
    inbox: { nextTurn: [], nextStep: [] },
  }
}

function userMessage(id, options = {}) {
  const kind = options.kind ?? 'user'
  const content = options.content ?? [{ type: 'text', text: 'Finish the task' }]
  const rpcId = Object.hasOwn(options, 'rpcId') ? options.rpcId : 'rpc-default'
  const message = {
    role: 'user',
    content,
    source: { kind },
  }
  if (id !== undefined) message.id = id
  if (rpcId !== undefined) message.source.rpcId = rpcId
  return message
}

function sessionEvent(message, type = 'user/message') {
  return {
    type,
    seq: 1,
    time: START_NOW,
    data: message,
    surfaceOp: 'append',
  }
}

function assistantSessionEvent(textOrBlocks, time = START_NOW, turn = 1) {
  const content = Array.isArray(textOrBlocks)
    ? textOrBlocks
    : [{ type: 'text', text: textOrBlocks }]
  return {
    type: 'assistant/message',
    seq: 10,
    time,
    data: {
      turn,
      step: 1,
      message: { role: 'assistant', content },
      stream: [],
    },
    surfaceOp: 'append',
  }
}

function turnStartSessionEvent(time = START_NOW, turn = 1) {
  return {
    type: 'turn/start',
    seq: 9,
    time,
    data: { turn },
    surfaceOp: 'append',
  }
}

function turnEndSessionEvent(time = START_NOW, turn = 1) {
  return {
    type: 'turn/end',
    seq: 11,
    time,
    data: { turn, reason: { kind: 'completed' } },
    surfaceOp: 'append',
  }
}

function createClock(start = START_NOW) {
  let now = start
  let nextId = 1
  const timers = []
  const clearCalls = []
  return {
    timers,
    clearCalls,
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
      clearCalls.push(handle)
      if (handle && typeof handle === 'object') {
        handle.cleared = true
      }
    },
    activeTimers() {
      return timers.filter((timer) => !timer.fired && !timer.cleared)
    },
    nextTimer() {
      const timer = this.activeTimers()[0]
      assert.ok(timer, 'expected an active timer')
      return timer
    },
    fireTimer(timer = this.nextTimer()) {
      assert.ok(timer, 'expected a timer to fire')
      assert.equal(timer.cleared, false, 'cannot fire a cleared timer')
      assert.equal(timer.fired, false, 'timer already fired')
      timer.fired = true
      timer.callback()
    },
  }
}

function createDeferredQueue() {
  const jobs = []
  return {
    get size() {
      return jobs.length
    },
    queueMicrotask(callback) {
      jobs.push(callback)
    },
    flush() {
      let processed = 0
      while (jobs.length > 0) {
        const job = jobs.shift()
        processed += 1
        job()
      }
      return processed
    },
  }
}

function createEnv(options = {}) {
  const sessionId = options.sessionId ?? SESSION_ID
  const session = options.session ?? makeSession(sessionId)
  const agent = options.agent ?? makeAgent(sessionId, session)
  const agents = new Map()
  if (options.agentAbsent !== true) agents.set(sessionId, agent)
  const warnings = []
  const handlers = new Map()
  const offEvents = []
  const effectDisposers = []
  const commandExecutions = []
  const activeCommands = new Map()
  const agentResumeCalls = []
  const disposeCounts = { command: 0, section: 0, projection: 0, tools: 0 }
  const registrations = { commands: [], sections: [], projections: [], tools: [] }
  const routes = []
  const env = {
    sessionId,
    session,
    agent,
    agents,
    warnings,
    handlers,
    offEvents,
    effectDisposers,
    commandExecutions,
    agentResumeCalls,
    disposeCounts,
    registrations,
    routes,
    seq: 0,
    commandSeq: 0,
    sessionLog: [],
  }
  env.projectionState = persistentModeProjection.init({ id: sessionId }, 0)
  env.appendEvent = (event) => {
    const stored = {
      ...event,
      seq: ++env.seq,
      time: event.time ?? START_NOW,
    }
    env.sessionLog.push(stored)
    env.projectionState = persistentModeProjection.apply(env.projectionState, stored)
    return stored
  }
  Object.defineProperty(env, 'projectionView', {
    get() {
      return persistentModeProjection.wire.view(env.projectionState)
    },
  })

  const emitActivationChanged = (agentArg, goalView) => {
    if (!handlers.has('goal/activation-changed')) return
    const payload = {
      sessionId: agentArg?.session?.id ?? agentArg?.id ?? sessionId,
    }
    if (goalView) {
      payload.goal = {
        id: goalView.id,
        revision: goalView.revision,
        activation: goalView.activation,
      }
    }
    env.emit('goal/activation-changed', payload)
  }

  const goals = {
    currentGoal: options.initialGoal,
    nextGoalId: options.goalId ?? 'g1',
    getCalls: [],
    createCalls: [],
    pauseCalls: [],
    clearCalls: [],
    disarmCalls: [],
    resumeCalls: [],
    get(agentArg) {
      this.getCalls.push(agentArg)
      if (options.getHook) return options.getHook(agentArg, this, env)
      return this.currentGoal
    },
    create(agentArg, request) {
      this.createCalls.push({ agent: agentArg, request })
      if (options.createHook) {
        return options.createHook(agentArg, request, this, env)
      }
      const existing = this.currentGoal
      if (existing !== undefined && existing !== null && existing.phase !== 'complete') {
        const error = new Error(
          `goal "${existing.id}" already exists with phase "${existing.phase}"`,
        )
        error.code = 'GOAL_ALREADY_EXISTS'
        throw error
      }
      if (!request || typeof request.objective !== 'string' || request.objective.trim() === '') {
        throw new Error('goal objective must be non-empty')
      }
      const view = {
        id: this.nextGoalId,
        revision: 1,
        objective: request.objective,
        phase: 'active',
        maxGoalRounds: request.maxGoalRounds,
        roundsStarted: 0,
        createdAt: START_NOW,
        updatedAt: START_NOW,
        activation: 'armed',
      }
      this.currentGoal = view
      env.appendEvent({
        type: 'goal/change',
        time: START_NOW,
        data: {
          kind: 'goal/change',
          version: 1,
          operation: 'create',
          goal: view,
          roundsStarted: view.roundsStarted,
          createdAt: view.createdAt,
          updatedAt: view.updatedAt,
        },
      })
      env.emit('goal/changed', {
        agent: agentArg,
        change: {
          operation: 'create',
          ref: { id: view.id, revision: view.revision },
          goal: view,
        },
      })
      return view
    },
    pause(agentArg, ref) {
      this.pauseCalls.push({ agent: agentArg, ref })
      if (options.pauseHook) return options.pauseHook(agentArg, ref, this, env)
      const current = this.currentGoal
      if (!current || current.id !== ref?.id) {
        const error = new Error('goal is no longer current')
        error.code = 'GOAL_STALE_REVISION'
        throw error
      }
      const view = {
        ...current,
        revision: Math.max(current.revision ?? 0, ref.revision ?? 0) + 1,
        phase: 'paused',
        activation: 'disarmed',
        updatedAt: START_NOW,
      }
      const previousActivation = current.activation
      this.currentGoal = view
      env.appendEvent({
        type: 'goal/change',
        time: START_NOW,
        data: {
          kind: 'goal/change',
          version: 1,
          operation: 'pause',
          goal: view,
          roundsStarted: view.roundsStarted ?? 0,
          createdAt: view.createdAt ?? START_NOW,
          updatedAt: view.updatedAt ?? START_NOW,
        },
      })
      env.emit('goal/changed', {
        agent: agentArg,
        change: {
          operation: 'pause',
          ref: { id: view.id, revision: view.revision },
          goal: view,
        },
      })
      if (previousActivation !== 'disarmed') emitActivationChanged(agentArg, view)
      return view
    },
    clear(agentArg, ref) {
      this.clearCalls.push({ agent: agentArg, ref })
      if (options.clearHook) return options.clearHook(agentArg, ref, this, env)
      const current = this.currentGoal
      if (!current || current.id !== ref?.id) {
        const error = new Error('goal is no longer current')
        error.code = 'GOAL_NOT_FOUND'
        throw error
      }
      if (current.revision !== ref?.revision) {
        const error = new Error(
          `stale goal revision ${String(ref?.revision)} (current ${String(current.revision)})`,
        )
        error.code = 'GOAL_STALE_REVISION'
        throw error
      }
      const tombstone = { id: current.id, revision: current.revision + 1 }
      const previousActivation = current.activation
      this.currentGoal = undefined
      env.appendEvent({
        type: 'goal/change',
        data: {
          kind: 'goal/change',
          version: 1,
          operation: 'clear',
          cleared: tombstone,
          clearedAt: START_NOW,
        },
      })
      env.emit('goal/changed', {
        agent: agentArg,
        change: { operation: 'clear', ref: tombstone },
      })
      if (previousActivation !== 'disarmed' && handlers.has('goal/activation-changed')) {
        env.emit('goal/activation-changed', {
          sessionId: agentArg.session?.id ?? agentArg.id,
        })
      }
      return tombstone
    },
    disarm(agentArg) {
      this.disarmCalls.push(agentArg)
      if (options.disarmHook) return options.disarmHook(agentArg, this, env)
      const current = this.currentGoal
      if (!current) return undefined
      const previousActivation = current.activation
      const view = { ...current, activation: 'disarmed', updatedAt: START_NOW }
      this.currentGoal = view
      if (previousActivation !== 'disarmed') emitActivationChanged(agentArg, view)
      return view
    },
    resume(agentArg, ref) {
      this.resumeCalls.push({ agent: agentArg, ref })
      if (options.resumeHook) return options.resumeHook(agentArg, ref, this, env)
      const current = this.currentGoal
      if (!current || current.id !== ref?.id || current.revision !== ref?.revision) {
        const error = new Error('goal is not resumable')
        error.code = 'GOAL_INVALID_TRANSITION'
        throw error
      }
      if (current.phase !== 'active' || current.activation !== 'disarmed') {
        const error = new Error('goal is not active and disarmed')
        error.code = 'GOAL_INVALID_TRANSITION'
        throw error
      }
      const view = {
        ...current,
        revision: current.revision + 1,
        phase: 'active',
        activation: 'armed',
        updatedAt: START_NOW,
      }
      this.currentGoal = view
      env.emit('goal/changed', {
        agent: agentArg,
        change: {
          operation: 'resume',
          ref: { id: view.id, revision: view.revision },
          goal: view,
        },
      })
      emitActivationChanged(agentArg, view)
      return view
    },
  }
  env.goals = goals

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
        agentResumeCalls.push(request)
        if (options.agentResumeHook) {
          return options.agentResumeHook(request, agents, env)
        }
        if (request?.resumeSessionId !== sessionId) {
          throw new Error(`unknown resume session ${request?.resumeSessionId}`)
        }
        agents.set(sessionId, agent)
        return { agent }
      },
    },
    goals,
    commands: {
      register(definition) {
        registrations.commands.push(definition)
        activeCommands.set(definition.name, definition)
        return () => {
          disposeCounts.command += 1
          if (activeCommands.get(definition.name) === definition) {
            activeCommands.delete(definition.name)
          }
        }
      },
      async execute(agentArg, line, submittedAttachments = [], signal) {
        commandExecutions.push({
          agent: agentArg,
          line,
          submittedAttachments,
          signal,
        })
        if (options.executeCommand) {
          return await options.executeCommand(
            agentArg,
            line,
            submittedAttachments,
            signal,
            env,
          )
        }
        const parsed = /^\/([a-z][a-z0-9_-]*)(?=$|[\t\n\r ])/u.exec(String(line ?? ''))
        if (!parsed) return undefined
        const name = parsed[1]
        const rawInput = String(line).slice(parsed[0].length)
        const definition = activeCommands.get(name)
        if (!definition) return undefined
        const commandId = `cmd-log-${++env.commandSeq}`
        env.appendEvent({
          type: 'command/run',
          time: START_NOW,
          data: {
            commandId,
            name,
            ...(definition.recordInput === false ? {} : { args: rawInput }),
            source: { kind: 'user' },
          },
        })
        let result
        try {
          const output = definition.handler({
            commandId,
            agent: agentArg,
            rawInput,
            attachments: submittedAttachments,
            signal,
          })
          result = await output
        } catch (error) {
          env.appendEvent({
            type: 'command/done',
            time: START_NOW,
            data: {
              commandId,
              kind: 'error',
              text: error instanceof Error ? error.message : String(error),
            },
          })
          throw error
        }
        env.appendEvent({
          type: 'command/done',
          time: START_NOW,
          data: {
            commandId,
            kind: result.kind,
            ...(result.text === undefined ? {} : { text: result.text }),
          },
        })
        return { commandId, result }
      },
    },
    systemPrompt: {
      context(definition) { registrations.context = definition; return () => {} },
      section(definition) {
        registrations.sections.push(definition)
        return () => {
          disposeCounts.section += 1
        }
      },
    },
    tools: {
      register(definition) {
        registrations.tools.push(definition)
        return () => {
          disposeCounts.tools += 1
        }
      },
    },
    sessionProjections: {
      register(definition) {
        registrations.projections.push(definition)
        if (options.registerProjection) return options.registerProjection(definition)
        const handle = {
          stateOf() {
            return undefined
          },
          readerFor() {
            return () => undefined
          },
          async dispose() {
            disposeCounts.projection += 1
          },
        }
        return Object.assign(Promise.resolve(handle), { dispose: handle.dispose })
      },
    },
    effect(effectBody) {
      const disposer = effectBody()
      if (typeof disposer === 'function' || (disposer && typeof disposer.then === 'function')) {
        effectDisposers.push(disposer)
      }
      return () => {}
    },
    on(event, handler) {
      handlers.set(event, handler)
      return () => {
        offEvents.push(event)
        if (handlers.get(event) === handler) handlers.delete(event)
        return true
      }
    },
  }
  if (typeof options.ctxGet === 'function') ctx.get = options.ctxGet
  if (typeof options.ctxInject === 'function') ctx.inject = options.ctxInject
  if (options.webServer === true) {
    ctx.webServer = {
      register(route) {
        routes.push(route)
        return () => {
          route.disposed = true
        }
      },
    }
  }
  env.ctx = ctx
  env.emit = (event, ...args) => {
    const handler = handlers.get(event)
    if (!handler) throw new Error(`no listener registered for ${event}`)
    return handler(...args)
  }
  return env
}

function warningText(env) {
  return env.warnings
    .flatMap((args) => args.map((value) => (
      value instanceof Error ? `${value.name}: ${value.message}` : String(value)
    )))
    .join('\n')
}

function makeTempStateRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-persistent-state-'))
}

function runtimeHarness(t, {
  config = {},
  stateRoot,
  store,
  ...envOptions
} = {}) {
  const env = createEnv(envOptions)
  const clock = createClock(envOptions.startNow ?? START_NOW)
  const queue = createDeferredQueue()
  const autoRoot = config.stateRoot === undefined && stateRoot === undefined
    ? makeTempStateRoot()
    : undefined
  const baseConfig = { autoResumeAfterRestart: true, wrapUpBefore: '0s', ...config }
  const effectiveConfig = baseConfig.stateRoot !== undefined
    ? baseConfig
    : { ...baseConfig, stateRoot: stateRoot ?? autoRoot }
  const runtime = new PersistentRuntime(env.ctx, effectiveConfig, {
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    queueMicrotask: queue.queueMicrotask,
    ...(store === undefined ? {} : { store }),
  })
  t.after(() => {
    runtime.dispose()
    if (autoRoot !== undefined) fs.rmSync(autoRoot, { recursive: true, force: true })
  })
  return {
    env,
    ctx: env.ctx,
    goals: env.goals,
    agents: env.agents,
    session: env.session,
    agent: env.agent,
    clock,
    queue,
    runtime,
  }
}

function makePersistedRunSnapshot(h, overrides = {}) {
  const sessionId = overrides.sessionId ?? h.session.id
  const snapshot = {
    sessionId,
    status: 'suspended',
    previousPhase: 'running',
    budgetMs: HOUR,
    startedAt: START_NOW,
    deadlineAt: START_NOW + HOUR,
    goalId: 'g1',
    objective: 'Recovered task',
    checkpointText: 'Recovered checkpoint',
    checkpointUpdatedAt: START_NOW - 1_000,
    statePath: h.runtime.store.statePath(sessionId),
    updatedAt: START_NOW - 1_000,
    ...overrides,
  }
  h.runtime.store.saveSnapshot(sessionId, snapshot)
  return snapshot
}

function makeRestoreGoal(overrides = {}) {
  return {
    id: 'g1',
    revision: 4,
    objective: 'Recovered goal',
    phase: 'active',
    activation: 'disarmed',
    maxGoalRounds: 8,
    roundsStarted: 2,
    createdAt: START_NOW - 2_000,
    updatedAt: START_NOW - 1_000,
    ...overrides,
  }
}

function makeRestoreController(h, { gate } = {}) {
  const calls = []
  return {
    calls,
    async resolveAgent(sessionId) {
      calls.push(sessionId)
      if (gate) await gate
      h.agents.set(sessionId, h.agent)
      return { agent: h.agent }
    },
  }
}

let invocationSeq = 0

function invocation(agent, rawInput) {
  return {
    commandId: `cmd-test-${++invocationSeq}`,
    agent,
    rawInput,
    attachments: [],
    signal: new AbortController().signal,
  }
}

function enable(h, rawInput = ' on') {
  const result = h.runtime.command(invocation(h.agent, rawInput))
  assert.equal(result.kind, 'success', `enable failed: ${result.text}`)
  return result
}

function addCandidate(h, message, agent = h.agent) {
  h.env.emit('agent/inbox/inserted', { agent, message })
}

function commitUserEvent(h, message) {
  const event = sessionEvent(message)
  h.env.appendEvent(event)
  h.env.emit('session/event', h.session, event)
  return event
}

function commitUnfinishedTurn(h, message) {
  commitUserEvent(h, message)
  h.env.emit('session/event', h.session, turnEndSessionEvent())
}

function inlineRun(t, objective = 'Finish the task', options = {}) {
  const h = runtimeHarness(t, options)
  h.steering = []
  h.agent.steer = (message) => h.steering.push(message)
  enable(h, ' on 30m')
  h.event = (event) => h.env.emit('session/event', h.session, event)
  h.event(turnStartSessionEvent())
  const message = userMessage('original', { content: [{ type: 'text', text: objective }] })
  addCandidate(h, message)
  commitUserEvent(h, message)
  h.queue.flush()
  assert.equal(h.goals.createCalls.length, 0)
  h.stopStep = (step, reply) => {
    h.event({ type: 'step/start', data: { step, turn: 1 } })
    h.event(assistantSessionEvent(reply))
    return h.env.emit('agent/turn-stopping', { agent: h.agent, turn: 1, signal: new AbortController().signal })
  }
  h.retry = (options = {}, next = async () => undefined) => h.env.handlers.get('agent/request-error')({
    agent: h.agent, turn: 1, step: 2, failure: { status: 429, code: 'RATE_LIMIT' }, ...options,
  }, next)
  return h
}

test('steering, verification and delivery stay in one turn with no Goal', (t) => {
  const h = inlineRun(t)
  h.stopStep(1, 'Checking the output')
  assert.equal(h.steering.length, 1)
  assert.equal(h.steering[0].source.kind, 'longturn')
  h.env.emit('agent/turn-stopping', { agent: h.agent, turn: 1 })
  assert.equal(h.steering.length, 1)
  commitUserEvent(h, h.steering[0])
  h.runtime.finish(h.agent.id, 'complete', 'verified first version')
  const feedback = userMessage('change')
  addCandidate(h, feedback)
  assert.throws(() => h.runtime.finish(h.agent.id, 'complete', 'stale'), /pending user/)
  commitUserEvent(h, feedback)
  h.stopStep(2, 'I will also check the new requirement')
  assert.equal(h.steering.length, 2)
  h.runtime.finish(h.agent.id, 'complete', 'verified both requirements')
  assert.equal(h.runtime.isActive(h.agent.id), true)
  h.event({ type: 'user/message', data: { source: { kind: 'runtime-context' } } })
  h.stopStep(3, 'Here is the result')
  h.event(turnEndSessionEvent())
  h.queue.flush()
  assert.equal(h.goals.createCalls.length, 0)
  assert.equal(h.runtime.status(h.agent.id).phase, 'complete')
  assert.equal(h.runtime.checkpointText(h.agent.id), 'verified both requirements')
})

test('only an unfinished turn can schedule a recovery Goal, once', (t) => {
  const h = inlineRun(t)
  for (let i = 1; i <= 5; i++) {
    h.event({ type: 'user/message', data: { source: { kind: 'runtime-context' } } })
    h.stopStep(i, 'Progress ' + i)
  }
  assert.equal(h.steering.length, 4)
  h.queue.flush()
  assert.equal(h.goals.createCalls.length, 0)
  h.event(turnEndSessionEvent())
  h.queue.flush()
  assert.equal(h.goals.createCalls.length, 1)
  assert.equal(h.goals.currentGoal.objective, 'Finish the task')
  assert.equal(h.runtime.checkpointText(h.agent.id), '[auto] Progress 5')
})

test('blocked or cancelled work never starts another Goal', (t) => {
  for (const reason of ['blocked', 'aborted', 'error', 'completed']) {
    const h = inlineRun(t)
    if (reason === 'completed') {
      h.runtime.finish(h.agent.id, 'blocked', 'need approval')
      h.stopStep(1, 'Please approve the operation.')
    }
    h.event({ type: 'turn/end', data: { turn: 1, reason: { kind: reason } } })
    h.queue.flush()
    assert.equal(h.goals.createCalls.length, 0)
    assert.equal(h.runtime.status(h.agent.id).phase, 'stopped')
  }
})

test('pausing the first turn preserves progress and resumes via one recovery Goal', (t) => {
  const h = inlineRun(t)
  h.runtime.checkpoint(h.agent.id, 'saved first step')
  assert.equal(h.runtime.pause(h.agent.id).kind, 'success')
  h.event({ type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted' } } })
  h.queue.flush()
  assert.equal(h.goals.createCalls.length, 0)
  assert.equal(h.runtime.resume(h.agent.id).kind, 'success')
  assert.equal(h.goals.createCalls.length, 1)
  assert.equal(h.runtime.checkpointText(h.agent.id), 'saved first step')
})

test('a restarted first turn restores its original task and stays parked until explicit resume', async (t) => {
  const h = runtimeHarness(t, { config: { autoResumeAfterRestart: false } })
  makePersistedRunSnapshot(h, { goalId: null })
  const report = await h.runtime.restoreSuspended(makeRestoreController(h))
  assert.deepEqual(report.restored, [h.session.id])
  assert.equal(h.runtime.status(h.session.id).paused, true)
  assert.equal(h.runtime.status(h.session.id).phase, 'running')
  assert.equal(h.goals.createCalls.length, 0)
  assert.equal((await h.runtime.resume(h.agent.id)).kind, 'success')
  assert.equal(h.goals.currentGoal.objective, 'Recovered task')
  assert.equal(h.runtime.checkpointText(h.agent.id), 'Recovered checkpoint')
})

test('both request hooks retry only the failed step, honor Retry-After and reset on a new step', async (t) => {
  const h = inlineRun(t)
  const fire = async (pending, attempt, seconds) => {
    await settleAsync()
    assert.equal(h.runtime.status(h.agent.id).retrying, attempt)
    const timer = h.clock.activeTimers().at(-1)
    assert.equal(timer.delay, seconds * 1000)
    h.clock.advance(timer.delay)
    h.clock.fireTimer(timer)
    assert.deepEqual(await pending, { kind: 'retry' })
    assert.equal(h.runtime.status(h.agent.id).resting, undefined)
  }
  await fire(h.retry({ failure: { status: 429, providerRetryAfterMs: 90000 } }), 1, 90)
  await fire(h.env.handlers.get('agent/request-finish')({
    agent: h.agent, turn: 1, step: 2, reason: { kind: 'error', failure: { status: 503, providerRetryAfterMs: 8000 } },
  }, async () => undefined), 2, 8)
  await fire(h.retry({ step: 3, failure: { code: 'SERVER', providerRetryAfterMs: 5000 } }), 1, 5)
  assert.equal(h.goals.createCalls.length, 0)
})

test('retry delegates native decisions and never retries permission, quota or unrelated requests', async (t) => {
  const h = inlineRun(t)
  const handled = { kind: 'retry', beforeResend: async () => {} }
  assert.equal(await h.retry({}, async () => handled), handled)
  for (const input of [{ failure: { status: 401 } }, { failure: { code: 'QUOTA', status: 429 } },
    { agent: { ...h.agent } }, { signal: AbortSignal.abort() }, { retryPolicy: { mode: 'always' } }]) {
    assert.equal(await h.retry(input), undefined)
  }
  h.runtime.pause(h.agent.id)
  assert.equal(await h.retry(), undefined)
  assert.equal(h.clock.activeTimers().length, 0)
})

test('pause, off, abort and disposal cancel pending provider retries', async (t) => {
  for (const mode of ['pause', 'off', 'abort', 'dispose']) {
    const h = inlineRun(t)
    const controller = new AbortController()
    const pending = h.retry({ signal: controller.signal })
    await settleAsync()
    const timer = h.clock.activeTimers().at(-1)
    assert.equal(h.runtime.command(invocation(h.agent, ' wake')).kind, 'error')
    if (mode === 'pause') h.runtime.pause(h.agent.id)
    if (mode === 'off') h.runtime.command(invocation(h.agent, ' off'))
    if (mode === 'abort') controller.abort()
    if (mode === 'dispose') h.runtime.dispose()
    assert.equal(await pending, undefined)
    assert.equal(timer.cleared, true)
  }
})

test('exhausted provider retries or insufficient time pause with the checkpoint intact', async (t) => {
  for (const maximum of [0, 8]) {
    const h = inlineRun(t)
    h.runtime.checkpoint(h.agent.id, 'already saved')
    for (let attempt = 1; attempt <= maximum; attempt++) {
      const pending = h.retry()
      await settleAsync()
      const timer = h.clock.activeTimers().at(-1)
      h.clock.advance(timer.delay)
      h.clock.fireTimer(timer)
      assert.deepEqual(await pending, { kind: 'retry' })
    }
    assert.equal(await h.retry(maximum ? {} : { failure: { status: 429, providerRetryAfterMs: 1800000 } }), undefined)
    assert.equal(h.runtime.status(h.agent.id).pauseReason, 'provider-unavailable')
    assert.equal(h.runtime.checkpointText(h.agent.id), 'already saved')
    assert.equal(h.clock.activeTimers().length, 0)
  }
})

function setupRunning(t, options = {}) {
  const h = runtimeHarness(t, options)
  enable(h, options.enableInput ?? ' on')
  const message = options.message ?? userMessage('message-1', {
    rpcId: 'rpc-1',
    content: [{ type: 'text', text: 'Finish the task' }],
  })
  addCandidate(h, message)
  commitUnfinishedTurn(h, message)
  assert.equal(h.queue.size, 1, 'expected one deferred goal creation')
  assert.equal(h.goals.createCalls.length, 0, 'goal creation must be deferred')
  h.queue.flush()
  const run = h.runtime.runs.get(h.session.id)
  assert.equal(run?.phase, 'running')
  assert.equal(run?.goalId, 'g1')
  return { ...h, message }
}

function registerCommandBridge(h) {
  return h.env.ctx.commands.register({
    name: 'longturn',
    description: 'LongTurn: on [duration|auto] [text], off, status',
    handler: (commandInvocation) => h.runtime.command(commandInvocation),
  })
}

async function settleAsync() {
  await new Promise((resolve) => setImmediate(resolve))
}

async function executeThroughService(h, line) {
  const execution = await h.env.ctx.commands.execute(
    h.agent,
    line,
    [],
    new AbortController().signal,
  )
  return execution?.result
}

async function setupCompositeRunning(t, options = {}) {
  const h = runtimeHarness(t, options)
  registerCommandBridge(h)
  const enabled = await executeThroughService(h, options.enableInput ?? '/longturn on')
  assert.equal(enabled?.kind, 'success', enabled?.text)
  assert.equal(h.env.projectionView.active, true)
  const message = options.message ?? userMessage('message-composite', {
    rpcId: 'rpc-composite',
    content: [{ type: 'text', text: 'Composite task' }],
  })
  addCandidate(h, message)
  commitUnfinishedTurn(h, message)
  h.queue.flush()
  const run = h.runtime.runs.get(h.session.id)
  assert.equal(run?.phase, 'running')
  assert.equal(run?.goalId, 'g1')
  assert.equal(h.env.projectionView.active, true)
  assert.equal(h.env.projectionState.ownedGoalId, 'g1')
  return { ...h, message, enabled }
}

test('bare input and status report off, while default on arms a 24 hour budget', (t) => {
  const h = runtimeHarness(t)
  const off = h.runtime.command(invocation(h.agent, ''))
  assert.equal(off.kind, 'success')
  assert.match(off.text, /\boff\b/i)
  assert.equal(h.runtime.isActive(h.session.id), false)
  assert.equal(h.runtime.status(h.session.id), undefined)
  assert.equal(h.clock.activeTimers().length, 0)

  const armed = enable(h, ' on')
  assert.match(armed.text, /armed/i)
  assert.match(armed.text, /24h 00m/)
  assert.ok(armed.text.includes(new Date(START_NOW + DAY).toISOString()))
  assert.deepEqual(h.runtime.status(h.session.id), {
    phase: 'armed',
    budgetMs: DAY,
    startedAt: START_NOW,
    deadlineAt: START_NOW + DAY,
    remainingMs: DAY,
    goalId: null,
    paused: false,
    pausedRemainingMs: null,
    wrapUp: false,
    recoveredFromRestart: false,
    activeSubagentIds: [],
    recoveredSubagentIds: [],
    lastSubagentRecovery: null,
  })
  assert.equal(h.runtime.isActive(h.session.id), true)
  const timer = h.clock.nextTimer()
  assert.equal(timer.delay, DAY)

  const status = h.runtime.command(invocation(h.agent, ' status'))
  assert.equal(status.kind, 'success')
  for (const needle of [
    'armed',
    '24h 00m',
    new Date(START_NOW + DAY).toISOString(),
    'Goal: none',
    'Rounds left: 64.',
  ]) {
    assert.ok(status.text.includes(needle), `status text missing ${needle}`)
  }
  h.clock.advance(HOUR)
  assert.equal(h.runtime.status(h.session.id).remainingMs, 23 * HOUR)
  const later = h.runtime.command(invocation(h.agent, ' status'))
  assert.match(later.text, /23h 00m/)

  const detached = h.runtime.status(h.session.id)
  detached.phase = 'mutated'
  detached.goalId = 'mutated-goal'
  assert.equal(h.runtime.status(h.session.id).phase, 'armed')
  assert.equal(h.runtime.status(h.session.id).goalId, null)
  assert.equal(h.clock.activeTimers().length, 1)
})

test('on accepts an explicit duration and budget starts at the on command', (t) => {
  const h = runtimeHarness(t, { config: { defaultBudget: '30m' } })
  const result = enable(h, ' on 2h')
  assert.match(result.text, /2h 00m/)
  assert.deepEqual(h.runtime.status(h.session.id), {
    phase: 'armed',
    budgetMs: 2 * HOUR,
    startedAt: START_NOW,
    deadlineAt: START_NOW + 2 * HOUR,
    remainingMs: 2 * HOUR,
    goalId: null,
    paused: false,
    pausedRemainingMs: null,
    wrapUp: false,
    recoveredFromRestart: false,
    activeSubagentIds: [],
    recoveredSubagentIds: [],
    lastSubagentRecovery: null,
  })
  assert.equal(h.clock.nextTimer().delay, 2 * HOUR)
})

test('on rejects malformed durations without arming or scheduling', (t) => {
  const h = runtimeHarness(t)
  for (const input of [' on nope', ' on 0s', ' on 1.5h', ' on 24x', ' on 24']) {
    const result = h.runtime.command(invocation(h.agent, input))
    assert.equal(result.kind, 'error', input)
    assert.match(result.text, /duration|invalid/i, input)
  }
  assert.equal(h.runtime.isActive(h.session.id), false)
  assert.equal(h.runtime.status(h.session.id), undefined)
  assert.equal(h.clock.activeTimers().length, 0)
  assert.equal(h.runtime.runs.size, 0)
  assert.equal(h.goals.getCalls.length, 0)
  assert.equal(h.goals.createCalls.length, 0)
})

test('on rejects duplicate activation while armed or running', (t) => {
  const h = runtimeHarness(t)
  enable(h, ' on 1h')
  const timer = h.clock.nextTimer()
  const before = h.runtime.status(h.session.id)
  const duplicateArmed = h.runtime.command(invocation(h.agent, ' on 2h'))
  assert.equal(duplicateArmed.kind, 'error')
  assert.match(duplicateArmed.text, /already active/i)
  assert.match(duplicateArmed.text, /off/i)
  assert.deepEqual(h.runtime.status(h.session.id), before)
  assert.deepEqual(h.clock.activeTimers(), [timer])

  const message = userMessage('message-duplicate')
  addCandidate(h, message)
  commitUnfinishedTurn(h, message)
  h.queue.flush()
  assert.equal(h.runtime.status(h.session.id).phase, 'running')
  const duplicateRunning = h.runtime.command(invocation(h.agent, ' on 2h'))
  assert.equal(duplicateRunning.kind, 'error')
  assert.match(duplicateRunning.text, /already active/i)
  assert.deepEqual(h.clock.activeTimers(), [timer])
  assert.equal(h.goals.createCalls.length, 1)
})

test('on refuses to preempt an unfinished existing goal but allows a completed one', (t) => {
  const existing = {
    id: 'existing-goal',
    revision: 3,
    objective: 'An unfinished goal',
    phase: 'active',
    maxGoalRounds: 10,
    roundsStarted: 2,
    createdAt: START_NOW,
    updatedAt: START_NOW,
    activation: 'armed',
  }
  const h = runtimeHarness(t, { initialGoal: existing })
  const refused = h.runtime.command(invocation(h.agent, ' on 1h'))
  assert.equal(refused.kind, 'error')
  assert.match(refused.text, /goal/i)
  assert.match(refused.text, /unfinished|already exists|complete/i)
  assert.equal(h.runtime.isActive(h.session.id), false)
  assert.equal(h.runtime.status(h.session.id), undefined)
  assert.equal(h.clock.activeTimers().length, 0)
  assert.equal(h.goals.createCalls.length, 0)
  assert.equal(h.goals.clearCalls.length, 0)

  h.goals.currentGoal = { ...existing, phase: 'complete', activation: 'disarmed' }
  enable(h, ' on 1h')
  assert.equal(h.runtime.isActive(h.session.id), true)
  assert.equal(h.runtime.status(h.session.id).phase, 'armed')
})

test('on clears a paused goal previously owned by this runtime so off then on succeeds', (t) => {
  const h = setupRunning(t)
  const previousRun = h.runtime.runs.get(h.session.id)
  const off = h.runtime.command(invocation(h.agent, ' off'))
  assert.deepEqual(off, { kind: 'success', text: 'LongTurn stopped.' })
  assert.equal(h.goals.currentGoal.phase, 'paused')
  assert.equal(previousRun.phase, 'stopped')
  const pausedRevision = h.goals.currentGoal.revision

  const on = h.runtime.command(invocation(h.agent, ' on 1h'))
  assert.equal(on.kind, 'success', on.text)
  assert.equal(h.goals.clearCalls.length, 1)
  assert.equal(h.goals.clearCalls[0].agent, h.agent)
  assert.deepEqual(h.goals.clearCalls[0].ref, {
    id: 'g1',
    revision: pausedRevision,
  })
  assert.equal(h.goals.currentGoal, undefined)
  const nextRun = h.runtime.runs.get(h.session.id)
  assert.notEqual(nextRun, previousRun)
  assert.equal(nextRun.phase, 'armed')
  assert.equal(nextRun.goalId, null)
  assert.equal(h.runtime.isActive(h.session.id), true)
  assert.equal(h.clock.activeTimers().length, 1)
})

test('on clears a blocked goal previously owned by this runtime', (t) => {
  const h = setupRunning(t)
  assert.equal(h.runtime.command(invocation(h.agent, ' off')).kind, 'success')
  h.goals.currentGoal = {
    ...h.goals.currentGoal,
    revision: h.goals.currentGoal.revision + 2,
    phase: 'blocked',
    activation: 'disarmed',
  }
  const blockedRevision = h.goals.currentGoal.revision
  const on = h.runtime.command(invocation(h.agent, ' on 1h'))
  assert.equal(on.kind, 'success', on.text)
  assert.equal(h.goals.clearCalls.length, 1)
  assert.deepEqual(h.goals.clearCalls[0].ref, {
    id: 'g1',
    revision: blockedRevision,
  })
  assert.equal(h.goals.currentGoal, undefined)
  assert.equal(h.runtime.status(h.session.id).phase, 'armed')
})

test('on still refuses active or paused goals not owned by this runtime without clearing', (t) => {
  const foreignPaused = {
    id: 'foreign-goal',
    revision: 4,
    objective: 'Someone else owns this',
    phase: 'paused',
    maxGoalRounds: 10,
    roundsStarted: 2,
    createdAt: START_NOW,
    updatedAt: START_NOW,
    activation: 'disarmed',
  }
  const h = runtimeHarness(t, { initialGoal: foreignPaused })
  const refused = h.runtime.command(invocation(h.agent, ' on 1h'))
  assert.equal(refused.kind, 'error')
  assert.match(refused.text, /goal|unfinished|complete/i)
  assert.equal(h.goals.clearCalls.length, 0)
  assert.equal(h.goals.currentGoal, foreignPaused)
  assert.equal(h.runtime.isActive(h.session.id), false)
  assert.equal(h.clock.activeTimers().length, 0)

  const owned = setupRunning(t)
  assert.equal(owned.runtime.command(invocation(owned.agent, ' off')).kind, 'success')
  owned.goals.currentGoal = { ...foreignPaused }
  const previousRun = owned.runtime.runs.get(owned.session.id)
  const refusedForeign = owned.runtime.command(invocation(owned.agent, ' on 1h'))
  assert.equal(refusedForeign.kind, 'error')
  assert.equal(owned.goals.clearCalls.length, 0)
  assert.equal(owned.goals.currentGoal.id, 'foreign-goal')
  assert.equal(owned.runtime.runs.get(owned.session.id), previousRun)
  assert.equal(owned.runtime.isActive(owned.session.id), false)
})

test('on returns an error and leaves the paused owned goal untouched when clear fails', (t) => {
  const h = setupRunning(t, {
    clearHook() {
      throw new Error('clear exploded')
    },
  })
  const previousRun = h.runtime.runs.get(h.session.id)
  assert.equal(h.runtime.command(invocation(h.agent, ' off')).kind, 'success')
  const pausedGoal = h.goals.currentGoal
  const pausedSnapshot = { ...pausedGoal }

  let result
  assert.doesNotThrow(() => {
    result = h.runtime.command(invocation(h.agent, ' on 1h'))
  })
  assert.equal(result.kind, 'error')
  assert.match(result.text, /clear exploded|clear/i)
  assert.equal(h.goals.clearCalls.length, 1)
  assert.equal(h.goals.clearCalls[0].ref.id, 'g1')
  assert.deepEqual(h.goals.currentGoal, pausedSnapshot)
  assert.equal(h.runtime.runs.get(h.session.id), previousRun)
  assert.equal(h.runtime.isActive(h.session.id), false)
  assert.equal(h.runtime.status(h.session.id).phase, 'stopped')
  assert.equal(h.clock.activeTimers().length, 0)
})

test('off is exact, idempotent, clears the timer and candidates, and permits a later on', (t) => {
  const h = runtimeHarness(t)
  assert.deepEqual(h.runtime.command(invocation(h.agent, ' off')), {
    kind: 'success',
    text: 'LongTurn is already off.',
  })

  enable(h, ' on 1h')
  const run = h.runtime.runs.get(h.session.id)
  const timer = h.clock.nextTimer()
  run.candidateIds.add('pending-candidate')
  assert.deepEqual(h.runtime.command(invocation(h.agent, ' off')), {
    kind: 'success',
    text: 'LongTurn stopped.',
  })
  assert.equal(run.phase, 'stopped')
  assert.equal(h.runtime.isActive(h.session.id), false)
  assert.equal(timer.cleared, true)
  assert.equal(h.clock.activeTimers().length, 0)
  assert.equal(run.candidateIds.size, 0)
  assert.equal(h.goals.pauseCalls.length, 0)

  assert.deepEqual(h.runtime.command(invocation(h.agent, ' off')), {
    kind: 'success',
    text: 'LongTurn is stopped.',
  })
  const status = h.runtime.command(invocation(h.agent, 'status'))
  assert.equal(status.kind, 'success')
  assert.match(status.text, /stopped/i)

  enable(h, ' on 1h')
  assert.equal(h.runtime.status(h.session.id).phase, 'armed')
  assert.equal(h.clock.activeTimers().length, 1)
})

test('unknown forms return usage errors and command never leaks uncaught exceptions', (t) => {
  const h = runtimeHarness(t)
  assert.deepEqual(h.runtime.command(invocation(h.agent, ' frobnicate')), {
    kind: 'error',
    text: 'Usage: /longturn on [duration|auto] [text] | off | pause | resume | wake | budget <duration|auto> | drop <id> | cleanup [days] | status',
  })
  assert.deepEqual(h.runtime.command(invocation(h.agent, ' on 2h extra')), {
    kind: 'error',
    text: 'Usage: /longturn on [duration|auto] [text] | off | pause | resume | wake | budget <duration|auto> | drop <id> | cleanup [days] | status',
  })
  let malformed
  assert.doesNotThrow(() => {
    malformed = h.runtime.command(null)
  })
  assert.equal(malformed.kind, 'error')
  assert.ok(malformed.text.length > 0)

  const failing = runtimeHarness(t, {
    getHook() {
      throw new Error('goal service exploded')
    },
  })
  let result
  assert.doesNotThrow(() => {
    result = failing.runtime.command(invocation(failing.agent, ' on 1h'))
  })
  assert.equal(result.kind, 'error')
  assert.match(result.text, /goal service exploded/i)
  assert.equal(failing.runtime.isActive(failing.session.id), false)
  assert.equal(failing.clock.activeTimers().length, 0)
})

test('invalid runtime config falls back to 24h and 64 rounds with warnings', (t) => {
  const h = runtimeHarness(t, {
    config: { defaultBudget: 'not-a-duration', defaultMaxGoalRounds: 0 },
  })
  const warnings = warningText(h.env)
  assert.match(warnings, /defaultBudget/)
  assert.match(warnings, /defaultMaxGoalRounds/)
  assert.equal(h.runtime.roundsLeft(h.session.id), 64)
  enable(h, ' on')
  assert.equal(h.runtime.status(h.session.id).budgetMs, DAY)

  const message = userMessage('message-config')
  addCandidate(h, message)
  commitUnfinishedTurn(h, message)
  h.queue.flush()
  assert.equal(h.goals.createCalls.length, 1)
  assert.equal(h.goals.createCalls[0].request.maxGoalRounds, 64)
  assert.equal(h.runtime.roundsLeft(h.session.id), 64)
})

test('custom defaultMaxGoalRounds is forwarded unchanged to goal creation', (t) => {
  const h = setupRunning(t, { config: { defaultMaxGoalRounds: 7 } })
  assert.equal(h.goals.createCalls.length, 1)
  assert.equal(h.goals.createCalls[0].request.maxGoalRounds, 7)
})

test('timer expiry pauses the latest active goal revision and leaves an idempotent expired run', (t) => {
  const h = setupRunning(t, { config: { defaultBudget: '10s' } })
  const run = h.runtime.runs.get(h.session.id)
  const timer = h.clock.nextTimer()
  assert.equal(timer.delay, 10 * SECOND)
  h.goals.currentGoal = {
    ...h.goals.currentGoal,
    revision: 5,
    phase: 'active',
    activation: 'armed',
  }
  run.candidateIds.add('stale-candidate')

  h.clock.advance(10 * SECOND)
  h.clock.fireTimer(timer)

  assert.equal(run.phase, 'expired')
  assert.equal(h.runtime.isActive(h.session.id), false)
  assert.equal(run.goalId, 'g1')
  assert.equal(h.goals.pauseCalls.length, 1)
  assert.equal(h.goals.pauseCalls[0].agent, h.agent)
  assert.deepEqual(h.goals.pauseCalls[0].ref, { id: 'g1', revision: 5 })
  assert.equal(h.goals.currentGoal.phase, 'paused')
  assert.equal(run.timer, null)
  assert.equal(timer.cleared, true)
  assert.equal(run.candidateIds.size, 0)
  assert.equal(h.clock.activeTimers().length, 0)
  assert.deepEqual(h.runtime.status(h.session.id), {
    phase: 'expired',
    work: workView(newWork('Finish the task')),
    budgetMs: 10 * SECOND,
    startedAt: START_NOW,
    deadlineAt: START_NOW + 10 * SECOND,
    remainingMs: 0,
    goalId: 'g1',
    paused: false,
    pausedRemainingMs: null,
    wrapUp: false,
    recoveredFromRestart: false,
    activeSubagentIds: [],
    recoveredSubagentIds: [],
    lastSubagentRecovery: null,
  })
  assert.equal(h.queue.size, 0)
  assert.equal(h.env.commandExecutions.length, 0)

  h.runtime.expire(h.session.id)
  h.runtime.expire(h.session.id)
  assert.equal(h.goals.pauseCalls.length, 1)
  assert.deepEqual(h.runtime.command(invocation(h.agent, ' off')), {
    kind: 'success',
    text: 'LongTurn is expired.',
  })
  assert.equal(h.goals.pauseCalls.length, 1)
})

test('manual expire clears its timer, is idempotent, and ignores missing sessions', (t) => {
  const h = runtimeHarness(t)
  enable(h, ' on 1h')
  const run = h.runtime.runs.get(h.session.id)
  const timer = h.clock.nextTimer()
  h.runtime.expire(h.session.id)
  assert.equal(run.phase, 'expired')
  assert.equal(timer.cleared, true)
  assert.equal(h.clock.activeTimers().length, 0)
  assert.equal(h.goals.pauseCalls.length, 0)
  h.runtime.expire(h.session.id)
  assert.doesNotThrow(() => h.runtime.expire('missing-session'))
  assert.equal(h.goals.pauseCalls.length, 0)
})

test('an early timer callback reschedules for the remaining budget instead of expiring', (t) => {
  const h = runtimeHarness(t)
  enable(h, ' on 10s')
  const first = h.clock.nextTimer()
  h.clock.fireTimer(first)
  assert.equal(h.runtime.status(h.session.id).phase, 'armed')
  const active = h.clock.activeTimers()
  assert.equal(active.length, 1)
  assert.notEqual(active[0], first)
  const second = active[0]
  assert.equal(second.delay, 10 * SECOND)
  assert.equal(h.goals.pauseCalls.length, 0)

  h.clock.advance(10 * SECOND)
  h.clock.fireTimer(second)
  assert.equal(h.runtime.status(h.session.id).phase, 'expired')
})

test('budgets longer than the platform timer limit are scheduled in segments', (t) => {
  const budgetMs = 1_000 * HOUR
  assert.ok(budgetMs > MAX_TIMEOUT)
  const h = runtimeHarness(t, { config: { defaultBudget: '1000h' } })
  enable(h, ' on')
  const first = h.clock.nextTimer()
  assert.equal(first.delay, MAX_TIMEOUT)
  h.clock.advance(MAX_TIMEOUT)
  h.clock.fireTimer(first)
  assert.equal(h.runtime.status(h.session.id).phase, 'armed')
  const second = h.clock.nextTimer()
  assert.notEqual(second, first)
  assert.equal(second.delay, budgetMs - MAX_TIMEOUT)
  h.clock.advance(budgetMs - MAX_TIMEOUT)
  h.clock.fireTimer(second)
  assert.equal(h.runtime.status(h.session.id).phase, 'expired')
  assert.equal(h.goals.pauseCalls.length, 0)
})

test('off falls back to disarm when pause fails, still reports stopped, and warns', (t) => {
  const h = setupRunning(t, {
    config: { defaultBudget: '1h' },
    pauseHook() {
      throw new Error('pause exploded')
    },
  })
  const run = h.runtime.runs.get(h.session.id)
  const timer = h.clock.nextTimer()
  h.goals.currentGoal = {
    ...h.goals.currentGoal,
    revision: 7,
    phase: 'active',
    activation: 'armed',
  }
  let result
  assert.doesNotThrow(() => {
    result = h.runtime.command(invocation(h.agent, ' off'))
  })
  assert.deepEqual(result, { kind: 'success', text: 'LongTurn stopped.' })
  assert.equal(run.phase, 'stopped')
  assert.equal(h.runtime.isActive(h.session.id), false)
  assert.equal(timer.cleared, true)
  assert.equal(h.clock.activeTimers().length, 0)
  assert.equal(h.goals.pauseCalls.length, 1)
  assert.deepEqual(h.goals.pauseCalls[0].ref, { id: 'g1', revision: 7 })
  assert.deepEqual(h.goals.disarmCalls, [h.agent])
  assert.equal(h.goals.currentGoal.activation, 'disarmed')
  assert.match(warningText(h.env), /pause exploded/)
})

test('stop only pauses a matching goal that is still active', (t) => {
  const h = setupRunning(t)
  h.goals.currentGoal = {
    ...h.goals.currentGoal,
    phase: 'paused',
    activation: 'disarmed',
  }
  h.runtime.expire(h.session.id)
  assert.equal(h.runtime.status(h.session.id).phase, 'expired')
  assert.equal(h.goals.pauseCalls.length, 0)
})

test('inbox candidates accept only live armed user messages with string rpcId and id', (t) => {
  const h = runtimeHarness(t)
  enable(h, ' on 1h')
  const run = h.runtime.runs.get(h.session.id)
  const valid = userMessage('m-valid', { rpcId: 'rpc-valid' })
  const missingRpc = userMessage('m-no-rpc', { rpcId: undefined })
  const numericRpc = userMessage('m-numeric-rpc', { rpcId: 7 })
  const goalSourced = userMessage('m-goal', { kind: 'goal', rpcId: 'rpc-goal' })
  const missingId = userMessage(undefined, { rpcId: 'rpc-no-id' })
  const missingSource = {
    id: 'm-no-source',
    role: 'user',
    content: [{ type: 'text', text: 'No source' }],
  }
  const staleAgent = makeAgent(h.session.id, h.session)

  addCandidate(h, valid)
  addCandidate(h, missingRpc)
  addCandidate(h, numericRpc)
  addCandidate(h, goalSourced)
  addCandidate(h, missingId)
  addCandidate(h, missingSource)
  addCandidate(h, userMessage('m-stale-agent', { rpcId: 'rpc-stale' }), staleAgent)
  assert.deepEqual([...run.candidateIds], ['m-valid'])
  assert.equal(run.phase, 'armed')

  h.env.emit('agent/inbox/discarded', { agent: h.agent, message: valid })
  assert.equal(run.candidateIds.size, 0)

  const kept = userMessage('m-kept', { rpcId: 'rpc-kept' })
  addCandidate(h, kept)
  h.env.emit('agent/inbox/discarded', {
    agent: h.agent,
    message: userMessage('m-other', { rpcId: 'rpc-other' }),
  })
  assert.deepEqual([...run.candidateIds], ['m-kept'])
  h.env.emit('agent/inbox/discarded', { agent: h.agent, message: kept })
  assert.equal(run.candidateIds.size, 0)
})

test('messages queued before arming or never inserted after arming cannot trigger a goal', (t) => {
  const h = runtimeHarness(t)
  const old = userMessage('m-old', { rpcId: 'rpc-old' })
  addCandidate(h, old)
  enable(h, ' on 1h')
  const run = h.runtime.runs.get(h.session.id)
  assert.equal(run.candidateIds.size, 0)

  commitUnfinishedTurn(h, old)
  assert.equal(run.phase, 'armed')
  assert.equal(h.queue.size, 0)
  assert.equal(h.goals.createCalls.length, 0)

  const unseen = userMessage('m-unseen', { rpcId: 'rpc-unseen' })
  commitUnfinishedTurn(h, unseen)
  assert.equal(run.phase, 'armed')
  assert.equal(h.queue.size, 0)
  assert.equal(h.goals.createCalls.length, 0)
})

test('a matching user/message flips to running synchronously and creates one goal in a microtask', (t) => {
  const h = runtimeHarness(t)
  enable(h, ' on 1h')
  const run = h.runtime.runs.get(h.session.id)
  const message = userMessage('m-live', {
    rpcId: 'rpc-live',
    content: [
      { type: 'text', text: '  First line' },
      { type: 'image', attachment: { id: 'image-1' } },
      { type: 'text', text: 'Second line  ' },
    ],
  })
  addCandidate(h, message)
  assert.deepEqual([...run.candidateIds], ['m-live'])

  const getCallsBefore = h.goals.getCalls.length
  commitUnfinishedTurn(h, message)
  assert.equal(run.phase, 'running')
  assert.equal(run.goalId, null)
  assert.equal(h.runtime.isActive(h.session.id), true)
  assert.equal(run.candidateIds.size, 0)
  assert.equal(h.queue.size, 1)
  assert.equal(h.goals.createCalls.length, 0)
  assert.equal(h.goals.getCalls.length, getCallsBefore)

  h.queue.flush()
  assert.equal(h.queue.size, 0)
  assert.equal(h.goals.createCalls.length, 1)
  assert.equal(h.goals.createCalls[0].agent, h.agent)
  assert.deepEqual(h.goals.createCalls[0].request, {
    objective: 'First line\nSecond line',
    maxGoalRounds: 64,
  })
  assert.equal(run.phase, 'running')
  assert.equal(run.goalId, 'g1')
  assert.equal(h.runtime.status(h.session.id).goalId, 'g1')

  commitUnfinishedTurn(h, message)
  const next = userMessage('m-next', { rpcId: 'rpc-next' })
  addCandidate(h, next)
  assert.equal(run.candidateIds.size, 0)
  commitUnfinishedTurn(h, next)
  assert.equal(h.queue.size, 0)
  assert.equal(h.goals.createCalls.length, 1)
  assert.equal(run.phase, 'running')
})

test('a matched message with no text or non-text blocks is consumed but preserves armed for the next text task', (t) => {
  const h = runtimeHarness(t)
  enable(h, ' on 1h')
  const run = h.runtime.runs.get(h.session.id)
  const attachmentOnly = userMessage('m-empty', {
    rpcId: 'rpc-empty',
    content: [
      { type: 'text', text: '   ' },
      { type: 'text', text: '\n\t' },
    ],
  })
  addCandidate(h, attachmentOnly)
  const getCallsBefore = h.goals.getCalls.length
  commitUnfinishedTurn(h, attachmentOnly)
  assert.equal(run.phase, 'armed')
  assert.equal(h.runtime.isActive(h.session.id), true)
  assert.equal(run.goalId, null)
  assert.equal(run.candidateIds.size, 0)
  assert.equal(h.queue.size, 0)
  assert.equal(h.goals.createCalls.length, 0)
  assert.equal(h.goals.getCalls.length, getCallsBefore)

  const realTask = userMessage('m-text', {
    rpcId: 'rpc-text',
    content: [{ type: 'text', text: '  Now do the real task  ' }],
  })
  addCandidate(h, realTask)
  commitUnfinishedTurn(h, realTask)
  assert.equal(run.phase, 'running')
  h.queue.flush()
  assert.equal(h.goals.createCalls.length, 1)
  assert.equal(h.goals.createCalls[0].request.objective, 'Now do the real task')
  assert.equal(run.goalId, 'g1')
})

test('goal creation failure stops the run, records lastError, warns, and never throws from the microtask', (t) => {
  const h = runtimeHarness(t, {
    createHook() {
      throw new Error('append failed')
    },
  })
  enable(h, ' on 1h')
  const run = h.runtime.runs.get(h.session.id)
  const timer = h.clock.nextTimer()
  const message = userMessage('m-fail', { rpcId: 'rpc-fail' })
  addCandidate(h, message)
  commitUnfinishedTurn(h, message)
  assert.equal(run.phase, 'running')
  assert.equal(h.queue.size, 1)

  assert.doesNotThrow(() => h.queue.flush())
  assert.equal(h.goals.createCalls.length, 1)
  assert.equal(run.phase, 'stopped')
  assert.equal(h.runtime.isActive(h.session.id), false)
  assert.equal(run.goalId, null)
  assert.match(run.lastError, /append failed/)
  assert.match(warningText(h.env), /append failed/)
  assert.equal(timer.cleared, true)
  assert.equal(h.clock.activeTimers().length, 0)
  const status = h.runtime.status(h.session.id)
  assert.equal(status.phase, 'stopped')
  assert.match(status.lastError, /append failed/)
  assert.equal(h.goals.pauseCalls.length, 0)
})

test('GOAL_ALREADY_EXISTS from create is contained and leaves the run stopped with a warning', (t) => {
  const h = runtimeHarness(t, {
    createHook() {
      const error = new Error('goal "g-old" already exists with phase "active"')
      error.code = 'GOAL_ALREADY_EXISTS'
      throw error
    },
  })
  enable(h, ' on 1h')
  const run = h.runtime.runs.get(h.session.id)
  const timer = h.clock.nextTimer()
  const message = userMessage('m-exists', { rpcId: 'rpc-exists' })
  addCandidate(h, message)
  commitUnfinishedTurn(h, message)

  assert.doesNotThrow(() => h.queue.flush())
  assert.equal(h.goals.createCalls.length, 1)
  assert.equal(run.phase, 'stopped')
  assert.equal(run.goalId, null)
  assert.match(run.lastError, /already exists/)
  assert.match(warningText(h.env), /already exists/)
  assert.equal(timer.cleared, true)
  assert.equal(h.runtime.isActive(h.session.id), false)
  assert.equal(h.goals.pauseCalls.length, 0)
})

test('a non-complete goal discovered inside the microtask stops the run without create or pause', (t) => {
  const h = runtimeHarness(t)
  enable(h, ' on 1h')
  const run = h.runtime.runs.get(h.session.id)
  const timer = h.clock.nextTimer()
  h.goals.currentGoal = {
    id: 'raced-goal',
    revision: 2,
    objective: 'Created concurrently',
    phase: 'active',
    maxGoalRounds: 12,
    roundsStarted: 0,
    createdAt: START_NOW,
    updatedAt: START_NOW,
    activation: 'armed',
  }
  const message = userMessage('m-race', { rpcId: 'rpc-race' })
  addCandidate(h, message)
  const getCallsBefore = h.goals.getCalls.length
  commitUnfinishedTurn(h, message)
  assert.equal(run.phase, 'running')
  assert.equal(h.goals.createCalls.length, 0)

  h.queue.flush()
  assert.equal(h.goals.getCalls.length, getCallsBefore + 1)
  assert.equal(h.goals.createCalls.length, 0)
  assert.equal(h.goals.pauseCalls.length, 0)
  assert.equal(run.phase, 'stopped')
  assert.equal(h.runtime.isActive(h.session.id), false)
  assert.match(run.lastError, /goal/i)
  assert.match(warningText(h.env), /goal/i)
  assert.equal(timer.cleared, true)
  assert.equal(h.goals.currentGoal.phase, 'active')
})

test('a completed goal is not treated as a conflict by the deferred creation check', (t) => {
  const h = runtimeHarness(t)
  enable(h, ' on 1h')
  h.goals.currentGoal = {
    id: 'old-complete',
    revision: 4,
    objective: 'Done',
    phase: 'complete',
    maxGoalRounds: 8,
    roundsStarted: 2,
    createdAt: START_NOW,
    updatedAt: START_NOW,
    activation: 'disarmed',
  }
  const message = userMessage('m-after-complete', { rpcId: 'rpc-after' })
  addCandidate(h, message)
  commitUnfinishedTurn(h, message)
  h.queue.flush()
  assert.equal(h.goals.createCalls.length, 1)
  const run = h.runtime.runs.get(h.session.id)
  assert.equal(run.phase, 'running')
  assert.equal(run.goalId, 'g1')
})

test('deferred goal creation rechecks off, dispose, and the live agent before appending', (t) => {
  const offCase = runtimeHarness(t)
  enable(offCase, ' on 1h')
  const offMessage = userMessage('m-off-race', { rpcId: 'rpc-off-race' })
  addCandidate(offCase, offMessage)
  commitUnfinishedTurn(offCase, offMessage)
  assert.equal(offCase.queue.size, 1)
  offCase.runtime.command(invocation(offCase.agent, ' off'))
  offCase.queue.flush()
  assert.equal(offCase.goals.createCalls.length, 0)
  assert.equal(offCase.runtime.runs.get(offCase.session.id).phase, 'stopped')

  const staleCase = runtimeHarness(t)
  enable(staleCase, ' on 1h')
  const staleRun = staleCase.runtime.runs.get(staleCase.session.id)
  const staleTimer = staleCase.clock.nextTimer()
  const staleMessage = userMessage('m-stale-race', { rpcId: 'rpc-stale-race' })
  addCandidate(staleCase, staleMessage)
  commitUnfinishedTurn(staleCase, staleMessage)
  staleCase.env.agents.delete(staleCase.session.id)
  assert.doesNotThrow(() => staleCase.queue.flush())
  assert.equal(staleCase.goals.createCalls.length, 0)
  assert.equal(staleRun.phase, 'stopped')
  assert.match(staleRun.lastError, /live|agent/i)
  assert.match(warningText(staleCase.env), /live|agent/i)
  assert.equal(staleTimer.cleared, true)

  const disposeCase = runtimeHarness(t)
  enable(disposeCase, ' on 1h')
  const disposeMessage = userMessage('m-dispose-race', { rpcId: 'rpc-dispose-race' })
  addCandidate(disposeCase, disposeMessage)
  commitUnfinishedTurn(disposeCase, disposeMessage)
  disposeCase.runtime.dispose()
  assert.doesNotThrow(() => disposeCase.queue.flush())
  assert.equal(disposeCase.goals.createCalls.length, 0)
  assert.equal(disposeCase.runtime.runs.size, 0)
})

test('goal/changed complete synchronously completes the run and clears timer and candidates', (t) => {
  const h = setupRunning(t)
  const run = h.runtime.runs.get(h.session.id)
  const timer = h.clock.nextTimer()
  run.candidateIds.add('leftover')
  h.env.emit('goal/changed', {
    agent: h.agent,
    change: {
      operation: 'complete',
      ref: { id: 'g1', revision: 2 },
      goal: { ...h.goals.currentGoal, revision: 2, phase: 'complete' },
    },
  })
  assert.equal(run.phase, 'complete')
  assert.equal(h.runtime.isActive(h.session.id), false)
  assert.equal(run.timer, null)
  assert.equal(timer.cleared, true)
  assert.equal(run.candidateIds.size, 0)
  assert.equal(h.clock.activeTimers().length, 0)
  assert.equal(h.goals.pauseCalls.length, 0)
  assert.equal(h.runtime.status(h.session.id).phase, 'complete')
  assert.equal(h.runtime.status(h.session.id).goalId, 'g1')
  assert.equal(h.queue.size, 0)
  assert.equal(h.env.commandExecutions.length, 0)
  assert.deepEqual(h.runtime.command(invocation(h.agent, ' off')), {
    kind: 'success',
    text: 'LongTurn is complete.',
  })

  h.env.emit('goal/changed', {
    agent: h.agent,
    change: { operation: 'pause', ref: { id: 'g1', revision: 3 } },
  })
  assert.equal(run.phase, 'complete')
})

test('goal/changed pause, block, and clear synchronously stop the matching run without pausing again', (t) => {
  for (const operation of ['pause', 'block', 'clear']) {
    const h = setupRunning(t)
    const run = h.runtime.runs.get(h.session.id)
    const timer = h.clock.nextTimer()
    run.candidateIds.add('leftover')
    h.env.emit('goal/changed', {
      agent: h.agent,
      change: { operation, ref: { id: 'g1', revision: 3 } },
    })
    assert.equal(run.phase, 'stopped', operation)
    assert.equal(h.runtime.isActive(h.session.id), false, operation)
    assert.equal(run.timer, null, operation)
    assert.equal(timer.cleared, true, operation)
    assert.equal(run.candidateIds.size, 0, operation)
    assert.equal(h.clock.activeTimers().length, 0, operation)
    assert.equal(h.goals.pauseCalls.length, 0, operation)
    assert.equal(h.runtime.status(h.session.id).phase, 'stopped', operation)
    assert.equal(h.queue.size, 0, `${operation} does not synthesize an off command`)
    assert.equal(h.env.commandExecutions.length, 0, operation)

    h.env.emit('goal/changed', {
      agent: h.agent,
      change: { operation: 'complete', ref: { id: 'g1', revision: 4 } },
    })
    assert.equal(run.phase, 'stopped', `${operation} terminal guard`)
  }
})

test('goal/changed create, edit, resume, and unrelated goal ids do not change a running run', (t) => {
  const h = setupRunning(t)
  const run = h.runtime.runs.get(h.session.id)
  const timer = h.clock.nextTimer()
  for (const operation of ['create', 'edit', 'resume']) {
    h.env.emit('goal/changed', {
      agent: h.agent,
      change: { operation, ref: { id: 'g1', revision: 5 } },
    })
    assert.equal(run.phase, 'running', operation)
  }
  h.env.emit('goal/changed', {
    agent: h.agent,
    change: { operation: 'complete', ref: { id: 'different-goal', revision: 2 } },
  })
  h.env.emit('goal/changed', {
    agent: { ...h.agent, id: 'other-agent' },
    change: { operation: 'complete', ref: { id: 'g1', revision: 2 } },
  })
  assert.equal(run.phase, 'running')
  assert.equal(timer.cleared, false)
  assert.deepEqual(h.clock.activeTimers(), [timer])
  assert.equal(h.runtime.isActive(h.session.id), true)
  assert.equal(h.goals.pauseCalls.length, 0)
})

test('dispose disarms a matching live goal, clears all resources and listeners, and blocks later commands', (t) => {
  const h = setupRunning(t)
  const run = h.runtime.runs.get(h.session.id)
  const timer = h.clock.nextTimer()
  run.candidateIds.add('leftover')
  const originalRevision = h.goals.currentGoal.revision

  assert.doesNotThrow(() => h.runtime.dispose())
  assert.equal(h.runtime.disposed, true)
  assert.equal(h.runtime.runs.size, 0)
  assert.equal(h.runtime.isActive(h.session.id), false)
  assert.equal(h.runtime.status(h.session.id), undefined)
  assert.equal(timer.cleared, true)
  assert.equal(h.clock.activeTimers().length, 0)
  assert.equal(run.candidateIds.size, 0)
  assert.deepEqual(h.goals.disarmCalls, [h.agent])
  assert.equal(h.goals.pauseCalls.length, 0)
  assert.equal(h.goals.currentGoal.activation, 'disarmed')
  assert.equal(h.goals.currentGoal.revision, originalRevision)
  assert.equal(h.env.handlers.size, 0)
  assert.deepEqual([...h.env.offEvents].sort(), [
    'agent/inbox/claimed',
    'agent/inbox/discarded',
    'agent/inbox/inserted',
    'agent/pre-step',
    'agent/request-error',
    'agent/request-finish',
    'agent/turn-stopping',
    'goal/activation-changed',
    'goal/changed',
    'llm/stream',
    'longturn/active',
    'session/event',
    'subagent/end',
    'subagent/start',
    'tools/result',
  ])

  for (const raw of ['', ' status', ' on', ' off', ' on 1h']) {
    assert.deepEqual(h.runtime.command(invocation(h.agent, raw)), {
      kind: 'error',
      text: 'LongTurn runtime is disposed',
    })
  }
  assert.equal(h.clock.activeTimers().length, 0)
  assert.equal(h.goals.createCalls.length, 1)

  assert.doesNotThrow(() => h.runtime.dispose())
  assert.equal(h.goals.disarmCalls.length, 1)
  assert.equal(h.env.offEvents.length, 15)
})

test('dispose clears an armed timer/candidates without disarming when no matching goal exists', (t) => {
  const h = runtimeHarness(t)
  enable(h, ' on 1h')
  const run = h.runtime.runs.get(h.session.id)
  const timer = h.clock.nextTimer()
  run.candidateIds.add('leftover')
  h.runtime.dispose()
  assert.equal(timer.cleared, true)
  assert.equal(h.clock.activeTimers().length, 0)
  assert.equal(run.candidateIds.size, 0)
  assert.equal(h.goals.disarmCalls.length, 0)
  assert.equal(h.env.handlers.size, 0)

  const mismatched = setupRunning(t)
  mismatched.goals.currentGoal = {
    ...mismatched.goals.currentGoal,
    id: 'different-goal',
  }
  mismatched.runtime.dispose()
  assert.equal(mismatched.goals.disarmCalls.length, 0)
})

test('dispose contains disarm errors, warns, and still removes listeners and runs', (t) => {
  const h = setupRunning(t, {
    disarmHook() {
      throw new Error('disarm exploded')
    },
  })
  assert.doesNotThrow(() => h.runtime.dispose())
  assert.match(warningText(h.env), /disarm exploded/)
  assert.equal(h.runtime.runs.size, 0)
  assert.equal(h.env.handlers.size, 0)
  assert.equal(h.clock.activeTimers().length, 0)
})

test('stopRun returns true on pause success and false when pause and disarm both fail', (t) => {
  const ok = setupRunning(t)
  assert.equal(ok.runtime.stopRun(ok.session.id, 'stopped', { syncLog: false }), true)
  assert.equal(ok.runtime.runs.get(ok.session.id).phase, 'stopped')
  assert.equal(ok.goals.pauseCalls.length, 1)
  assert.equal(ok.goals.disarmCalls.length, 0)

  const bad = setupRunning(t, {
    pauseHook() {
      throw new Error('pause failed hard')
    },
    disarmHook() {
      throw new Error('disarm failed hard')
    },
  })
  const run = bad.runtime.runs.get(bad.session.id)
  const timer = bad.clock.nextTimer()
  assert.equal(bad.runtime.stopRun(bad.session.id, 'stopped', { syncLog: false }), false)
  assert.equal(run.phase, 'running')
  assert.match(run.lastError, /disarm failed hard/)
  assert.equal(timer.cleared, true)
  assert.equal(bad.clock.activeTimers().length, 1)
  assert.notEqual(bad.clock.nextTimer(), timer)
  assert.equal(bad.goals.pauseCalls.length, 1)
  assert.deepEqual(bad.goals.disarmCalls, [bad.agent])
})

test('stopRun queues reconciliation only for armed or disarm-fallback terminations', (t) => {
  const paused = setupRunning(t)
  assert.equal(paused.runtime.stopRun(paused.session.id, 'expired', { syncLog: true }), true)
  assert.equal(paused.goals.pauseCalls.length, 1)
  assert.equal(paused.goals.disarmCalls.length, 0)
  assert.equal(paused.queue.size, 0)
  assert.equal(paused.env.commandExecutions.length, 0)

  const fallback = setupRunning(t, {
    pauseHook() {
      throw new Error('pause failed before disarm')
    },
  })
  assert.equal(fallback.runtime.stopRun(fallback.session.id, 'expired', { syncLog: true }), true)
  assert.deepEqual(fallback.goals.disarmCalls, [fallback.agent])
  assert.equal(fallback.queue.size, 1)
  fallback.queue.flush()
  assert.equal(fallback.env.commandExecutions.length, 1)
  assert.equal(fallback.env.commandExecutions[0].line, '/longturn off')

  const armed = runtimeHarness(t)
  enable(armed, ' on 1h')
  assert.equal(armed.runtime.stopRun(armed.session.id, 'expired', { syncLog: true }), true)
  assert.equal(armed.queue.size, 1)
  armed.queue.flush()
  assert.equal(armed.env.commandExecutions.length, 1)
  assert.equal(armed.env.commandExecutions[0].line, '/longturn off')
})

test('off returns an error and keeps runtime and projection active when pause and disarm both fail', async (t) => {
  const h = await setupCompositeRunning(t, {
    config: { defaultBudget: '1h' },
    pauseHook() {
      throw new Error('pause dead')
    },
    disarmHook() {
      throw new Error('disarm dead')
    },
  })
  const run = h.runtime.runs.get(h.session.id)
  const timer = h.clock.nextTimer()
  const result = await executeThroughService(h, '/longturn off')
  assert.equal(result.kind, 'error')
  assert.match(result.text, /pause dead|disarm dead|stop/i)
  assert.equal(run.phase, 'running')
  assert.equal(h.runtime.isActive(h.session.id), true)
  assert.equal(timer.cleared, true)
  assert.equal(h.clock.activeTimers().length, 1)
  assert.notEqual(h.clock.nextTimer(), timer)
  assert.equal(h.goals.pauseCalls.length, 1)
  assert.deepEqual(h.goals.disarmCalls, [h.agent])
  assert.match(run.lastError, /disarm dead/)
  assert.equal(h.env.projectionView.active, true)
  assert.equal(h.env.projectionState.ownedGoalId, 'g1')
  assert.equal(h.env.commandExecutions.length, 2)
  assert.equal(h.env.commandExecutions[1].line, '/longturn off')
  await settleAsync()
  assert.equal(h.env.projectionView.active, true)
})

test('expiry retries after pause and disarm both fail, then expires once pause recovers', (t) => {
  const state = { fail: true, pauseAttempts: 0 }
  const h = setupRunning(t, {
    config: { defaultBudget: '10s' },
    pauseHook() {
      state.pauseAttempts += 1
      if (state.fail) throw new Error('transient pause failure')
    },
    disarmHook() {
      if (state.fail) throw new Error('transient disarm failure')
    },
  })
  const run = h.runtime.runs.get(h.session.id)
  const timer = h.clock.nextTimer()
  h.clock.advance(10 * SECOND)
  h.clock.fireTimer(timer)
  assert.equal(run.phase, 'running')
  assert.equal(h.runtime.isActive(h.session.id), true)
  assert.equal(h.clock.activeTimers().length, 1)
  const retry = h.clock.nextTimer()
  assert.notEqual(retry, timer)
  assert.ok(retry.delay > 0)
  assert.equal(h.queue.size, 0)
  assert.equal(state.pauseAttempts, 1)
  assert.equal(h.goals.pauseCalls.length, 1)
  assert.deepEqual(h.goals.disarmCalls, [h.agent])

  state.fail = false
  h.clock.advance(retry.delay)
  h.clock.fireTimer(retry)
  assert.equal(run.phase, 'expired')
  assert.equal(h.runtime.isActive(h.session.id), false)
  assert.equal(h.clock.activeTimers().length, 0)
  assert.equal(state.pauseAttempts, 2)
  assert.equal(h.goals.pauseCalls.length, 2)
  assert.equal(h.queue.size, 0)
  assert.equal(h.env.commandExecutions.length, 0)
})

test('goal/activation-changed stops only the owned disarmed goal and queues reconciliation', (t) => {
  const h = setupRunning(t)
  const run = h.runtime.runs.get(h.session.id)
  const timer = h.clock.nextTimer()
  h.env.emit('goal/activation-changed', {
    sessionId: 'other-session',
    goal: { id: 'g1', revision: 2, activation: 'disarmed' },
  })
  h.env.emit('goal/activation-changed', {
    sessionId: h.session.id,
    goal: { id: 'unrelated-goal', revision: 2, activation: 'disarmed' },
  })
  h.env.emit('goal/activation-changed', {
    sessionId: h.session.id,
    goal: { id: 'g1', revision: 2, activation: 'armed' },
  })
  assert.equal(run.phase, 'running')
  assert.equal(timer.cleared, false)
  assert.equal(h.queue.size, 0)
  assert.equal(h.goals.pauseCalls.length, 0)

  h.env.emit('goal/activation-changed', {
    sessionId: h.session.id,
    goal: { id: 'g1', revision: 2, activation: 'disarmed' },
  })
  assert.equal(run.phase, 'stopped')
  assert.equal(h.runtime.isActive(h.session.id), false)
  assert.equal(timer.cleared, true)
  assert.equal(h.clock.activeTimers().length, 0)
  assert.equal(h.queue.size, 1)
  assert.equal(h.goals.pauseCalls.length, 0)
  h.queue.flush()
  assert.equal(h.env.commandExecutions.length, 1)
  assert.equal(h.env.commandExecutions[0].line, '/longturn off')
})

test('activation-changed for an already terminal goal does not queue a synthetic off', (t) => {
  for (const [phase, expected] of [
    ['complete', 'complete'],
    ['paused', 'stopped'],
    ['blocked', 'stopped'],
  ]) {
    const h = setupRunning(t)
    const run = h.runtime.runs.get(h.session.id)
    h.goals.currentGoal = {
      ...h.goals.currentGoal,
      phase,
      activation: 'disarmed',
    }
    h.env.emit('goal/activation-changed', {
      sessionId: h.session.id,
      goal: { id: 'g1', revision: 2, activation: 'disarmed' },
    })
    assert.equal(run.phase, expected, phase)
    assert.equal(h.queue.size, 0, phase)
    assert.equal(h.env.commandExecutions.length, 0, phase)
  }
})

test('a matching goal/changed complete upgrades a disarm-interrupted run to complete once', (t) => {
  const h = setupRunning(t)
  const run = h.runtime.runs.get(h.session.id)
  const timer = h.clock.nextTimer()
  h.env.emit('goal/activation-changed', {
    sessionId: h.session.id,
    goal: { id: 'g1', revision: 2, activation: 'disarmed' },
  })
  assert.equal(run.phase, 'stopped')
  assert.equal(timer.cleared, true)
  assert.equal(h.queue.size, 1)

  h.env.emit('goal/changed', {
    agent: h.agent,
    change: { operation: 'complete', ref: { id: 'g1', revision: 3 } },
  })
  assert.equal(run.phase, 'complete')
  assert.equal(h.runtime.isActive(h.session.id), false)
  assert.equal(h.queue.size, 1)
  assert.equal(h.runtime.status(h.session.id).phase, 'complete')
})

test('isActive lazily stops the run when its owned live goal is already disarmed', (t) => {
  const h = setupRunning(t)
  const run = h.runtime.runs.get(h.session.id)
  const timer = h.clock.nextTimer()
  h.goals.currentGoal = { ...h.goals.currentGoal, activation: 'disarmed' }
  assert.equal(h.runtime.isActive(h.session.id), false)
  assert.equal(run.phase, 'stopped')
  assert.equal(timer.cleared, true)
  assert.equal(h.clock.activeTimers().length, 0)
  assert.equal(h.queue.size, 1)
  assert.equal(h.runtime.isActive(h.session.id), false)
  assert.equal(h.queue.size, 1)
})

test('isActive ignores unrelated or completed goals while persistent is still armed', (t) => {
  const h = runtimeHarness(t)
  enable(h, ' on 1h')
  h.goals.currentGoal = {
    id: 'unrelated-goal',
    revision: 2,
    objective: 'Someone else',
    phase: 'complete',
    maxGoalRounds: 10,
    roundsStarted: 10,
    activation: 'disarmed',
  }
  assert.equal(h.runtime.isActive(h.session.id), true)
  assert.equal(h.runtime.status(h.session.id).phase, 'armed')
  assert.equal(h.clock.activeTimers().length, 1)
  assert.equal(h.queue.size, 0)
})

test('roundsLeft reads live owned goal progress dynamically and status text reports rounds', (t) => {
  const armed = runtimeHarness(t, { config: { defaultMaxGoalRounds: 17 } })
  assert.equal(armed.runtime.roundsLeft(armed.session.id), 17)
  enable(armed, ' on 1h')
  assert.equal(armed.runtime.roundsLeft(armed.session.id), 17)
  assert.match(armed.runtime.command(invocation(armed.agent, ' status')).text, /Rounds left: 17\./)

  const h = setupRunning(t, { config: { defaultMaxGoalRounds: 10 } })
  assert.equal(h.runtime.roundsLeft(h.session.id), 10)
  h.goals.currentGoal = { ...h.goals.currentGoal, roundsStarted: 3, maxGoalRounds: 10 }
  assert.equal(h.runtime.roundsLeft(h.session.id), 7)
  let status = h.runtime.command(invocation(h.agent, ' status'))
  assert.equal(status.kind, 'success')
  assert.match(status.text, /Rounds left: 7\./)

  h.goals.currentGoal = { ...h.goals.currentGoal, roundsStarted: 12 }
  assert.equal(h.runtime.roundsLeft(h.session.id), 0)
  status = h.runtime.command(invocation(h.agent, ' status'))
  assert.match(status.text, /Rounds left: 0\./)

  h.goals.currentGoal = { ...h.goals.currentGoal, roundsStarted: 2 }
  assert.equal(h.runtime.roundsLeft(h.session.id), 8)
  h.goals.currentGoal = undefined
  assert.equal(h.runtime.roundsLeft(h.session.id), 10)
})

test('composite: armed expiry reconciles through the command log and real projection turns Off', async (t) => {
  const h = runtimeHarness(t, { config: { defaultBudget: '10s' } })
  registerCommandBridge(h)
  const enabled = await executeThroughService(h, '/longturn on')
  assert.equal(enabled.kind, 'success')
  assert.equal(h.env.projectionView.active, true)
  assert.equal(h.env.projectionState.ownedGoalId, null)
  const timer = h.clock.nextTimer()
  h.clock.advance(10 * SECOND)
  h.clock.fireTimer(timer)

  const run = h.runtime.runs.get(h.session.id)
  assert.equal(run.phase, 'expired')
  assert.equal(h.runtime.isActive(h.session.id), false)
  assert.equal(h.env.projectionView.active, true, 'projection waits for the queued command log')
  assert.equal(h.env.commandExecutions.length, 1)
  assert.equal(h.queue.size, 1)

  h.queue.flush()
  assert.equal(h.env.commandExecutions.length, 2)
  const reconciliation = h.env.commandExecutions[1]
  assert.equal(reconciliation.agent, h.agent)
  assert.equal(reconciliation.line, '/longturn off')
  assert.deepEqual(reconciliation.submittedAttachments, [])
  assert.ok(reconciliation.signal instanceof AbortSignal)
  await settleAsync()
  assert.equal(h.env.projectionView.active, false)
  assert.equal(h.env.projectionState.ownedGoalId, null)
  const lastDone = h.env.sessionLog.filter((event) => event.type === 'command/done').at(-1)
  assert.equal(lastDone.data.kind, 'success')
  assert.equal(lastDone.data.text, 'LongTurn is expired.')
})

test('composite: goal creation failure reconciles through the command log and real projection turns Off', async (t) => {
  const h = runtimeHarness(t, {
    createHook() {
      throw new Error('goal append failed')
    },
  })
  registerCommandBridge(h)
  const enabled = await executeThroughService(h, '/longturn on')
  assert.equal(enabled.kind, 'success')
  assert.equal(h.env.projectionView.active, true)
  const message = userMessage('composite-fail', {
    rpcId: 'rpc-composite-fail',
    content: [{ type: 'text', text: 'This creation will fail' }],
  })
  addCandidate(h, message)
  commitUnfinishedTurn(h, message)
  assert.equal(h.queue.size, 1)
  h.queue.flush()
  const run = h.runtime.runs.get(h.session.id)
  assert.equal(run.phase, 'stopped')
  assert.match(run.lastError, /goal append failed/)
  assert.equal(h.env.commandExecutions.length, 2)
  assert.equal(h.env.commandExecutions[1].line, '/longturn off')
  await settleAsync()
  assert.equal(h.env.projectionView.active, false)
  assert.equal(h.env.projectionState.ownedGoalId, null)
})

test('composite: pause failure falls back to disarm, off succeeds, and real projection turns Off', async (t) => {
  const h = await setupCompositeRunning(t, {
    config: { defaultBudget: '1h' },
    pauseHook() {
      throw new Error('pause failed in composite')
    },
  })
  const run = h.runtime.runs.get(h.session.id)
  const timer = h.clock.nextTimer()
  h.goals.currentGoal = {
    ...h.goals.currentGoal,
    revision: 9,
    phase: 'active',
    activation: 'armed',
  }
  const result = await executeThroughService(h, '/longturn off')
  assert.deepEqual(result, { kind: 'success', text: 'LongTurn stopped.' })
  assert.equal(run.phase, 'stopped')
  assert.equal(h.runtime.isActive(h.session.id), false)
  assert.equal(timer.cleared, true)
  assert.equal(h.clock.activeTimers().length, 0)
  assert.equal(h.goals.pauseCalls.length, 1)
  assert.deepEqual(h.goals.pauseCalls[0].ref, { id: 'g1', revision: 9 })
  assert.deepEqual(h.goals.disarmCalls, [h.agent])
  assert.match(warningText(h.env), /pause failed in composite/)
  assert.equal(h.env.projectionView.active, false)
  assert.equal(h.env.projectionState.ownedGoalId, null)
  await settleAsync()
  assert.equal(h.env.projectionView.active, false)
  assert.equal(h.env.commandExecutions.length, 2)
})

test('composite: driver disarm stops runtime and reconciles real projection to Off', async (t) => {
  const h = await setupCompositeRunning(t)
  const run = h.runtime.runs.get(h.session.id)
  const timer = h.clock.nextTimer()
  h.goals.disarm(h.agent)
  assert.equal(run.phase, 'stopped')
  assert.equal(h.runtime.isActive(h.session.id), false)
  assert.equal(timer.cleared, true)
  assert.equal(h.clock.activeTimers().length, 0)
  assert.equal(h.queue.size, 1)
  assert.equal(h.env.projectionView.active, true)
  h.queue.flush()
  assert.equal(h.env.commandExecutions.length, 2)
  assert.equal(h.env.commandExecutions[1].line, '/longturn off')
  await settleAsync()
  assert.equal(h.env.projectionView.active, false)
  assert.equal(h.env.projectionState.ownedGoalId, null)
})

test('composite: unrelated goal terminal preserves On while owned goal terminal turns persistent Off', async (t) => {
  const h = await setupCompositeRunning(t)
  const run = h.runtime.runs.get(h.session.id)
  const timer = h.clock.nextTimer()
  h.env.appendEvent({
    type: 'goal/change',
    data: {
      kind: 'goal/change',
      version: 1,
      operation: 'complete',
      goal: { id: 'unrelated-goal', revision: 9, phase: 'complete' },
    },
  })
  h.env.emit('goal/changed', {
    agent: h.agent,
    change: { operation: 'complete', ref: { id: 'unrelated-goal', revision: 9 } },
  })
  assert.equal(run.phase, 'running')
  assert.equal(h.runtime.isActive(h.session.id), true)
  assert.equal(timer.cleared, false)
  assert.equal(h.env.projectionView.active, true)
  assert.equal(h.env.projectionState.ownedGoalId, 'g1')
  assert.equal(h.queue.size, 0)

  h.env.appendEvent({
    type: 'goal/change',
    data: {
      kind: 'goal/change',
      version: 1,
      operation: 'complete',
      goal: { id: 'g1', revision: 2, phase: 'complete' },
    },
  })
  h.goals.currentGoal = {
    ...h.goals.currentGoal,
    revision: 2,
    phase: 'complete',
    activation: 'disarmed',
  }
  h.env.emit('goal/changed', {
    agent: h.agent,
    change: {
      operation: 'complete',
      ref: { id: 'g1', revision: 2 },
      goal: { ...h.goals.currentGoal },
    },
  })
  assert.equal(run.phase, 'complete')
  assert.equal(h.runtime.isActive(h.session.id), false)
  assert.equal(timer.cleared, true)
  assert.equal(h.env.projectionView.active, false)
  assert.equal(h.env.projectionState.ownedGoalId, null)
  assert.equal(h.queue.size, 0)
  assert.equal(h.env.commandExecutions.length, 1)
  await settleAsync()
  assert.equal(h.env.projectionView.active, false)
})

test('composite: off then on clears the owned paused goal and the real projection returns On', async (t) => {
  const h = await setupCompositeRunning(t)
  const off = await executeThroughService(h, '/longturn off')
  assert.equal(off.kind, 'success')
  assert.equal(h.goals.currentGoal.phase, 'paused')
  assert.equal(h.env.projectionView.active, false)
  const pausedRevision = h.goals.currentGoal.revision

  const on = await executeThroughService(h, '/longturn on')
  assert.equal(on.kind, 'success', on.text)
  assert.equal(h.goals.clearCalls.length, 1)
  assert.deepEqual(h.goals.clearCalls[0].ref, {
    id: 'g1',
    revision: pausedRevision,
  })
  assert.equal(h.goals.currentGoal, undefined)
  assert.equal(h.runtime.status(h.session.id).phase, 'armed')
  assert.equal(h.runtime.status(h.session.id).goalId, null)
  assert.equal(h.env.projectionView.active, true)
  assert.equal(h.env.projectionState.ownedGoalId, null)
  assert.equal(h.env.commandExecutions.length, 3)
})

test('clock reports live state and goal creation writes the initial STATE.md', (t) => {
  const h = setupRunning(t, {
    config: { defaultBudget: '1h', defaultMaxGoalRounds: 8 },
  })
  const run = h.runtime.runs.get(h.session.id)
  const statePath = h.runtime.store.statePath(h.session.id)
  const clock = h.runtime.clock(h.session.id)
  assert.equal(run.statePath, statePath)
  assert.equal(clock.statePath, statePath)
  assert.equal(clock.now, START_NOW)
  assert.equal(clock.phase, 'running')
  assert.equal(clock.remainingMs, HOUR)
  assert.equal(clock.deadlineAt, START_NOW + HOUR)
  assert.equal(clock.budgetMs, HOUR)
  assert.equal(clock.roundsLeft, 8)
  assert.equal(clock.goalId, 'g1')
  assert.equal(clock.resting, null)
  assert.equal(clock.checkpointUpdatedAt, null)
  assert.equal(h.runtime.checkpointText(h.session.id), null)

  const text = fs.readFileSync(statePath, 'utf8')
  for (const needle of [
    `- session: ${h.session.id}`,
    '- status: running',
    '- objective: Finish the task',
    new Date(START_NOW).toISOString(),
    new Date(START_NOW + HOUR).toISOString(),
  ]) {
    assert.ok(text.includes(needle), `STATE.md missing ${needle}`)
  }

  h.clock.advance(5_000)
  const later = h.runtime.clock(h.session.id)
  assert.equal(later.now, START_NOW + 5_000)
  assert.equal(later.remainingMs, HOUR - 5_000)
  assert.throws(() => h.runtime.clock('missing-session'), /active/i)
})

test('checkpoint trims and persists summary, updates clock, and updates memory only after write success', (t) => {
  const h = setupRunning(t)
  const run = h.runtime.runs.get(h.session.id)
  const statePath = run.statePath
  const first = h.runtime.checkpoint(h.session.id, '  first progress  ')
  assert.deepEqual(first, {
    saved: true,
    checkpointUpdatedAt: START_NOW,
    statePath,
  })
  assert.equal(run.checkpointText, 'first progress')
  assert.equal(run.checkpointUpdatedAt, START_NOW)
  assert.equal(h.runtime.checkpointText(h.session.id), 'first progress')
  assert.equal(h.runtime.clock(h.session.id).checkpointUpdatedAt, START_NOW)
  let text = fs.readFileSync(statePath, 'utf8')
  assert.ok(text.includes('- objective: Finish the task'))
  assert.ok(text.includes('- status: running'))
  assert.ok(text.includes('first progress'))
  assert.deepEqual(fs.readdirSync(path.dirname(statePath)).sort(), ['STATE.md', 'run.json'])

  h.clock.advance(7_000)
  const second = h.runtime.checkpoint(h.session.id, 'second progress')
  assert.equal(second.checkpointUpdatedAt, START_NOW + 7_000)
  text = fs.readFileSync(statePath, 'utf8')
  assert.ok(text.includes('second progress'))
  assert.equal(text.includes('first progress'), false)

  for (const bad of [undefined, null, 42, '', '   ', 'x'.repeat(16_001)]) {
    assert.throws(
      () => h.runtime.checkpoint(h.session.id, bad),
      /summary|checkpoint|16000/i,
    )
  }
  assert.equal(run.checkpointText, 'second progress')
  assert.equal(run.checkpointUpdatedAt, START_NOW + 7_000)

  const previousSnapshot = h.runtime.store.readSnapshot(h.session.id)
  const originalCheckpoint = h.runtime.store.checkpoint
  h.runtime.store.checkpoint = () => {
    throw new Error('disk full')
  }
  try {
    assert.throws(
      () => h.runtime.checkpoint(h.session.id, 'third progress'),
      /disk full/,
    )
    assert.equal(run.checkpointText, 'second progress')
    assert.equal(run.checkpointUpdatedAt, START_NOW + 7_000)
    assert.equal(fs.readFileSync(statePath, 'utf8').includes('third progress'), false)
    assert.deepEqual(h.runtime.store.readSnapshot(h.session.id), previousSnapshot)
  } finally {
    h.runtime.store.checkpoint = originalCheckpoint
  }

  h.runtime.command(invocation(h.agent, ' off'))
  assert.throws(
    () => h.runtime.checkpoint(h.session.id, 'after off'),
    /active/i,
  )
})

test('checkpoint does not update memory, STATE, or snapshot when snapshot persistence fails', (t) => {
  const h = setupRunning(t)
  h.clock.advance(1_000)
  h.runtime.checkpoint(h.session.id, 'stable checkpoint')
  const run = h.runtime.runs.get(h.session.id)
  const beforeState = fs.readFileSync(run.statePath, 'utf8')
  const beforeSnapshot = h.runtime.store.readSnapshot(h.session.id)
  const beforeUpdatedAt = run.checkpointUpdatedAt
  const originalSaveSnapshot = h.runtime.store.saveSnapshot
  h.runtime.store.saveSnapshot = () => {
    throw new Error('snapshot disk full')
  }
  try {
    assert.throws(
      () => h.runtime.checkpoint(h.session.id, 'must not become saved'),
      /snapshot disk full/,
    )
    assert.equal(run.checkpointText, 'stable checkpoint')
    assert.equal(run.checkpointUpdatedAt, beforeUpdatedAt)
    assert.equal(h.runtime.checkpointText(h.session.id), 'stable checkpoint')
    assert.equal(h.runtime.clock(h.session.id).checkpointUpdatedAt, beforeUpdatedAt)
    assert.equal(fs.readFileSync(run.statePath, 'utf8'), beforeState)
    assert.deepEqual(h.runtime.store.readSnapshot(h.session.id), beforeSnapshot)
    assert.equal(beforeSnapshot.checkpointText, 'stable checkpoint')
  } finally {
    h.runtime.store.saveSnapshot = originalSaveSnapshot
  }

  h.clock.advance(1_000)
  const saved = h.runtime.checkpoint(h.session.id, 'recovered after snapshot failure')
  assert.equal(saved.saved, true)
  assert.equal(run.checkpointText, 'recovered after snapshot failure')
  assert.equal(run.checkpointUpdatedAt, START_NOW + 2_000)
  assert.equal(
    h.runtime.store.readSnapshot(h.session.id).checkpointText,
    'recovered after snapshot failure',
  )
})

test('checkpoint works while armed before goal creation and survives initial STATE write', (t) => {
  const h = runtimeHarness(t)
  enable(h, ' on 1h')
  const run = h.runtime.runs.get(h.session.id)
  assert.equal(fs.existsSync(run.statePath), false)
  const saved = h.runtime.checkpoint(h.session.id, 'armed progress')
  assert.equal(saved.saved, true)
  assert.equal(fs.existsSync(run.statePath), true)
  assert.ok(fs.readFileSync(run.statePath, 'utf8').includes('- status: armed'))
  assert.ok(fs.readFileSync(run.statePath, 'utf8').includes('armed progress'))

  const message = userMessage('armed-checkpoint-message', {
    rpcId: 'rpc-armed-checkpoint',
    content: [{ type: 'text', text: 'Goal after armed checkpoint' }],
  })
  addCandidate(h, message)
  commitUnfinishedTurn(h, message)
  h.queue.flush()
  assert.equal(run.phase, 'running')
  const text = fs.readFileSync(run.statePath, 'utf8')
  assert.ok(text.includes('- status: running'))
  assert.ok(text.includes('- objective: Goal after armed checkpoint'))
  assert.ok(text.includes('armed progress'))
  assert.equal(run.checkpointText, 'armed progress')
  assert.equal(run.checkpointUpdatedAt, START_NOW)
})

test('lifecycle snapshots persist armed, running, checkpoint, and terminal state', (t) => {
  const h = runtimeHarness(t, { config: { defaultBudget: '1h' } })
  enable(h, ' on 1h')
  const run = h.runtime.runs.get(h.session.id)
  const base = {
    sessionId: h.session.id,
    status: 'armed',
    previousPhase: null,
    budgetMs: HOUR,
    startedAt: START_NOW,
    deadlineAt: START_NOW + HOUR,
    goalId: null,
    objective: null,
    checkpointText: null,
    checkpointUpdatedAt: null,
    statePath: run.statePath,
    paused: false,
    pausedRemainingMs: null,
    wrapUp: false,
    activeSubagentIds: [],
    updatedAt: START_NOW,
  }
  assert.deepEqual(h.runtime.store.readSnapshot(h.session.id), base)
  assert.deepEqual(
    fs.readdirSync(path.dirname(run.statePath)).sort(),
    ['run.json'],
  )

  const message = userMessage('snapshot-goal-message', {
    rpcId: 'rpc-snapshot-goal',
    content: [{ type: 'text', text: 'Snapshot objective' }],
  })
  addCandidate(h, message)
  commitUnfinishedTurn(h, message)
  h.queue.flush()
  assert.deepEqual(
    fs.readdirSync(path.dirname(run.statePath)).sort(),
    ['STATE.md', 'run.json'],
  )
  assert.deepEqual(h.runtime.store.readSnapshot(h.session.id), {
    ...base,
    status: 'running',
    goalId: 'g1',
    objective: 'Snapshot objective',
    work: newWork('Snapshot objective'),
  })

  h.clock.advance(5_000)
  h.runtime.checkpoint(h.session.id, 'snapshot progress')
  const withCheckpoint = {
    ...base,
    status: 'running',
    goalId: 'g1',
    objective: 'Snapshot objective',
    work: newWork('Snapshot objective'),
    checkpointText: 'snapshot progress',
    checkpointUpdatedAt: START_NOW + 5_000,
    updatedAt: START_NOW + 5_000,
  }
  assert.deepEqual(h.runtime.store.readSnapshot(h.session.id), withCheckpoint)

  assert.equal(h.runtime.command(invocation(h.agent, ' off')).kind, 'success')
  assert.deepEqual(h.runtime.store.readSnapshot(h.session.id), {
    ...withCheckpoint,
    status: 'stopped',
  })
})

test('complete, expiry, and failed goal creation snapshots are terminal', (t) => {
  const completed = setupRunning(t)
  completed.env.emit('goal/changed', {
    agent: completed.agent,
    change: { operation: 'complete', ref: { id: 'g1', revision: 2 } },
  })
  const completedSnapshot = completed.runtime.store.readSnapshot(completed.session.id)
  assert.equal(completedSnapshot.status, 'complete')
  assert.equal(completedSnapshot.previousPhase, null)
  assert.equal(completedSnapshot.goalId, 'g1')

  const expired = setupRunning(t, { config: { defaultBudget: '10s' } })
  const timer = expired.clock.nextTimer()
  expired.clock.advance(10 * SECOND)
  expired.clock.fireTimer(timer)
  const expiredSnapshot = expired.runtime.store.readSnapshot(expired.session.id)
  assert.equal(expiredSnapshot.status, 'expired')
  assert.equal(expiredSnapshot.previousPhase, null)
  assert.equal(expiredSnapshot.goalId, 'g1')

  const failed = runtimeHarness(t, {
    createHook() {
      throw new Error('goal create failed for snapshot')
    },
  })
  enable(failed, ' on 1h')
  const message = userMessage('snapshot-failure-message', { rpcId: 'rpc-snapshot-failure' })
  addCandidate(failed, message)
  commitUnfinishedTurn(failed, message)
  failed.queue.flush()
  const failedSnapshot = failed.runtime.store.readSnapshot(failed.session.id)
  assert.equal(failedSnapshot.status, 'stopped')
  assert.equal(failedSnapshot.previousPhase, null)
  assert.equal(failedSnapshot.objective, 'Finish the task')
})

test('dispose persists suspended snapshots and STATE with previousPhase instead of terminal stopped', async (t) => {
  const h = setupRunning(t, { config: { defaultBudget: '1h' } })
  h.clock.advance(5_000)
  h.runtime.checkpoint(h.session.id, 'saved before shutdown')
  const run = h.runtime.runs.get(h.session.id)
  const waiting = h.runtime.wait(
    h.session.id,
    60,
    'dispose wait',
    new AbortController().signal,
  )
  run.candidateIds.add('candidate-leftover')
  run.pendingUserIds.add('pending-leftover')
  const before = h.clock.activeTimers()
  h.runtime.dispose()
  assert.deepEqual(await waiting, {
    waited: true,
    endedBy: 'disposed',
    seconds: 60,
    reason: 'dispose wait',
  })
  assert.equal(run.resting, null)
  assert.equal(run.waiters.size, 0)
  assert.equal(run.candidateIds.size, 0)
  assert.equal(run.pendingUserIds.size, 0)
  assert.equal(h.goals.disarmCalls.length, 1)
  assert.ok(h.clock.activeTimers().every((timer) => before.includes(timer) ? timer.cleared : false))
  assert.deepEqual(h.runtime.store.readSnapshot(h.session.id), {
    sessionId: h.session.id,
    status: 'suspended',
    previousPhase: 'running',
    budgetMs: HOUR,
    startedAt: START_NOW,
    deadlineAt: START_NOW + HOUR,
    goalId: 'g1',
    objective: 'Finish the task',
    work: newWork('Finish the task'),
    monitor: { reason: 'dispose wait', nextCheckAt: START_NOW + 65_000, resultReady: false },
    pendingChecks: [{ reason: 'dispose wait', until: START_NOW + 65_000 }],
    checkpointText: 'saved before shutdown',
    checkpointUpdatedAt: START_NOW + 5_000,
    statePath: run.statePath,
    paused: false,
    pausedRemainingMs: null,
    wrapUp: false,
    activeSubagentIds: [],
    updatedAt: START_NOW + 5_000,
  })
  assert.ok(fs.readFileSync(run.statePath, 'utf8').includes('- status: suspended'))

  const armed = runtimeHarness(t, { config: { defaultBudget: '1h' } })
  enable(armed, ' on 1h')
  armed.clock.advance(2_000)
  const armedRun = armed.runtime.runs.get(armed.session.id)
  armed.runtime.dispose()
  assert.deepEqual(armed.runtime.store.readSnapshot(armed.session.id), {
    sessionId: armed.session.id,
    status: 'suspended',
    previousPhase: 'armed',
    budgetMs: HOUR,
    startedAt: START_NOW,
    deadlineAt: START_NOW + HOUR,
    goalId: null,
    objective: null,
    checkpointText: null,
    checkpointUpdatedAt: null,
    statePath: armedRun.statePath,
    paused: false,
    pausedRemainingMs: null,
    wrapUp: false,
    activeSubagentIds: [],
    updatedAt: START_NOW + 2_000,
  })
  assert.ok(fs.readFileSync(armedRun.statePath, 'utf8').includes('- status: suspended'))
})

test('restoreSuspended resumes a suspended running goal, rebuilds the run, and persists running state', async (t) => {
  const h = runtimeHarness(t, {
    config: { defaultBudget: '1h' },
    agentAbsent: true,
  })
  const seeded = makePersistedRunSnapshot(h)
  h.goals.currentGoal = makeRestoreGoal()
  const controller = makeRestoreController(h)
  await h.runtime.restoreSuspended(controller)

  assert.deepEqual(controller.calls, [h.session.id])
  assert.equal(h.agents.get(h.session.id), h.agent)
  assert.equal(h.goals.resumeCalls.length, 1)
  assert.equal(h.goals.resumeCalls[0].agent, h.agent)
  assert.deepEqual(h.goals.resumeCalls[0].ref, { id: 'g1', revision: 4 })
  assert.equal(h.goals.currentGoal.activation, 'armed')
  assert.equal(h.goals.currentGoal.revision, 5)

  const run = h.runtime.runs.get(h.session.id)
  assert.equal(run.phase, 'running')
  assert.equal(run.goalId, 'g1')
  assert.deepEqual(run.goalRef, { id: 'g1', revision: 5 })
  assert.equal(run.agent, h.agent)
  assert.equal(run.budgetMs, HOUR)
  assert.equal(run.startedAt, START_NOW)
  assert.equal(run.deadlineAt, START_NOW + HOUR)
  assert.equal(run.objective, 'Recovered task')
  assert.equal(run.checkpointText, 'Recovered checkpoint')
  assert.equal(run.checkpointUpdatedAt, START_NOW - 1_000)
  assert.equal(run.statePath, seeded.statePath)
  assert.equal(run.resting, null)
  assert.equal(run.waiters.size, 0)

  const clock = h.runtime.clock(h.session.id)
  assert.equal(clock.phase, 'running')
  assert.equal(clock.remainingMs, HOUR)
  assert.equal(clock.roundsLeft, 6)
  assert.equal(clock.goalId, 'g1')
  assert.equal(clock.checkpointUpdatedAt, START_NOW - 1_000)
  assert.equal(clock.statePath, seeded.statePath)
  const timers = h.clock.activeTimers()
  assert.equal(timers.length, 1)
  assert.equal(timers[0].delay, HOUR)

  assert.deepEqual(h.runtime.store.readSnapshot(h.session.id), {
    sessionId: h.session.id,
    status: 'running',
    previousPhase: null,
    budgetMs: HOUR,
    startedAt: START_NOW,
    deadlineAt: START_NOW + HOUR,
    goalId: 'g1',
    objective: 'Recovered task',
    work: newWork('Recovered task'),
    checkpointText: 'Recovered checkpoint',
    checkpointUpdatedAt: START_NOW - 1_000,
    statePath: seeded.statePath,
    paused: false,
    pausedRemainingMs: null,
    wrapUp: false,
    activeSubagentIds: [],
    updatedAt: START_NOW,
  })
  const stateText = fs.readFileSync(run.statePath, 'utf8')
  assert.ok(stateText.includes('- status: running'))
  assert.ok(stateText.includes('- objective: Recovered task'))
  assert.ok(stateText.includes('Recovered checkpoint'))
})

test('restoreSuspended rebuilds an armed snapshot with its timer and without creating a goal', async (t) => {
  const h = runtimeHarness(t, {
    config: { defaultBudget: '1h' },
    agentAbsent: true,
  })
  const seeded = makePersistedRunSnapshot(h, {
    status: 'armed',
    previousPhase: null,
    goalId: null,
    objective: null,
    checkpointText: null,
    checkpointUpdatedAt: null,
  })
  const controller = makeRestoreController(h)
  await h.runtime.restoreSuspended(controller)

  assert.deepEqual(controller.calls, [h.session.id])
  assert.equal(h.goals.createCalls.length, 0)
  assert.equal(h.goals.resumeCalls.length, 0)
  const run = h.runtime.runs.get(h.session.id)
  assert.equal(run.phase, 'armed')
  assert.equal(run.goalId, null)
  assert.equal(run.goalRef, null)
  assert.equal(run.agent, h.agent)
  assert.equal(run.budgetMs, HOUR)
  assert.equal(run.startedAt, START_NOW)
  assert.equal(run.deadlineAt, START_NOW + HOUR)
  assert.equal(run.objective, null)
  assert.equal(run.checkpointText, null)
  assert.equal(run.checkpointUpdatedAt, null)
  assert.equal(run.statePath, seeded.statePath)

  const clock = h.runtime.clock(h.session.id)
  assert.equal(clock.phase, 'armed')
  assert.equal(clock.goalId, null)
  assert.equal(clock.remainingMs, HOUR)
  assert.equal(clock.resting, null)
  assert.equal(clock.checkpointUpdatedAt, null)
  const timers = h.clock.activeTimers()
  assert.equal(timers.length, 1)
  assert.equal(timers[0].delay, HOUR)

  assert.deepEqual(h.runtime.store.readSnapshot(h.session.id), {
    sessionId: h.session.id,
    status: 'armed',
    previousPhase: null,
    budgetMs: HOUR,
    startedAt: START_NOW,
    deadlineAt: START_NOW + HOUR,
    goalId: null,
    objective: null,
    checkpointText: null,
    checkpointUpdatedAt: null,
    statePath: seeded.statePath,
    paused: false,
    pausedRemainingMs: null,
    wrapUp: false,
    activeSubagentIds: [],
    updatedAt: START_NOW,
  })
  assert.ok(fs.readFileSync(run.statePath, 'utf8').includes('- status: armed'))
})

test('restoreSuspended ignores terminal snapshots and finalizes expired and malformed candidates safely', async (t) => {
  const h = runtimeHarness(t, { agentAbsent: true })
  const store = h.runtime.store
  const terminalSnapshots = [
    {
      sessionId: 'terminal-complete',
      status: 'complete',
      previousPhase: null,
      budgetMs: HOUR,
      startedAt: START_NOW,
      deadlineAt: START_NOW + HOUR,
      goalId: 'g-done',
      objective: 'Already complete',
      checkpointText: null,
      checkpointUpdatedAt: null,
      statePath: store.statePath('terminal-complete'),
      updatedAt: START_NOW - 300,
    },
    {
      sessionId: 'terminal-stopped',
      status: 'stopped',
      previousPhase: null,
      budgetMs: HOUR,
      startedAt: START_NOW,
      deadlineAt: START_NOW + HOUR,
      goalId: 'g-stop',
      objective: 'Already stopped',
      checkpointText: 'stop checkpoint',
      checkpointUpdatedAt: START_NOW - 200,
      statePath: store.statePath('terminal-stopped'),
      updatedAt: START_NOW - 200,
    },
    {
      sessionId: 'terminal-expired',
      status: 'expired',
      previousPhase: null,
      budgetMs: HOUR,
      startedAt: START_NOW,
      deadlineAt: START_NOW + HOUR,
      goalId: 'g-expired',
      objective: 'Already expired',
      checkpointText: null,
      checkpointUpdatedAt: null,
      statePath: store.statePath('terminal-expired'),
      updatedAt: START_NOW - 100,
    },
  ]
  for (const snapshot of terminalSnapshots) {
    store.saveSnapshot(snapshot.sessionId, snapshot)
  }
  makePersistedRunSnapshot(h, {
    sessionId: 'past-running',
    startedAt: START_NOW - HOUR,
    deadlineAt: START_NOW - 1,
    objective: 'Late running task',
    checkpointText: 'Late checkpoint',
  })
  const pastArmed = makePersistedRunSnapshot(h, {
    sessionId: 'past-armed',
    status: 'armed',
    previousPhase: null,
    goalId: null,
    objective: null,
    checkpointText: null,
    checkpointUpdatedAt: null,
    deadlineAt: START_NOW,
  })
  const malformed = {
    sessionId: 'malformed-shape',
    status: 'running',
    goalId: 'g-malformed',
    objective: 'Missing deadline',
  }
  store.saveSnapshot('malformed-shape', malformed)
  fs.mkdirSync(path.join(store.root, 'broken-json'))
  fs.writeFileSync(path.join(store.root, 'broken-json', 'run.json'), '{broken')

  const controller = makeRestoreController(h)
  await h.runtime.restoreSuspended(controller)
  assert.deepEqual(controller.calls, ['past-running'])
  assert.equal(h.goals.pauseCalls.length, 0)
  assert.equal(h.goals.disarmCalls.length, 0)
  assert.equal(h.runtime.runs.size, 0)

  for (const snapshot of terminalSnapshots) {
    assert.deepEqual(store.readSnapshot(snapshot.sessionId), snapshot)
  }
  assert.deepEqual(store.readSnapshot('malformed-shape'), malformed)
  assert.ok(
    h.env.warnings.some((args) => args.some((arg) => String(arg).includes('malformed-shape'))),
  )

  const pastRunningSnapshot = store.readSnapshot('past-running')
  assert.equal(pastRunningSnapshot.status, 'expired')
  assert.equal(pastRunningSnapshot.previousPhase, null)
  assert.equal(pastRunningSnapshot.goalId, 'g1')
  assert.equal(pastRunningSnapshot.objective, 'Late running task')
  assert.equal(pastRunningSnapshot.checkpointText, 'Late checkpoint')
  assert.ok(fs.readFileSync(pastRunningSnapshot.statePath, 'utf8').includes('- status: expired'))

  const pastArmedSnapshot = store.readSnapshot('past-armed')
  assert.equal(pastArmedSnapshot.status, 'expired')
  assert.equal(pastArmedSnapshot.previousPhase, null)
  assert.equal(pastArmedSnapshot.goalId, null)
  assert.equal(pastArmedSnapshot.statePath, pastArmed.statePath)
  assert.ok(fs.readFileSync(pastArmed.statePath, 'utf8').includes('- status: expired'))
})

test('expired restore resolves the live agent, pauses a matching active goal at its latest revision, and turns projection Off', async (t) => {
  const h = runtimeHarness(t, { agentAbsent: true })
  makePersistedRunSnapshot(h, {
    startedAt: START_NOW - HOUR,
    deadlineAt: START_NOW - 1,
  })
  h.goals.currentGoal = makeRestoreGoal({
    phase: 'active',
    activation: 'disarmed',
    revision: 9,
  })
  h.env.projectionState = {
    ...INITIAL_STATE,
    active: true,
    ownedGoalId: 'g1',
    view: { active: true },
  }
  assert.equal(h.env.projectionView.active, true)
  const controller = makeRestoreController(h)
  await h.runtime.restoreSuspended(controller)

  assert.deepEqual(controller.calls, [h.session.id])
  assert.equal(h.goals.pauseCalls.length, 1)
  assert.equal(h.goals.pauseCalls[0].agent, h.agent)
  assert.deepEqual(h.goals.pauseCalls[0].ref, { id: 'g1', revision: 9 })
  assert.equal(h.goals.disarmCalls.length, 0)
  assert.equal(h.goals.currentGoal.phase, 'paused')
  assert.equal(h.goals.currentGoal.revision, 10)
  assert.equal(h.env.projectionView.active, false)
  assert.equal(h.runtime.runs.size, 0)

  const snapshot = h.runtime.store.readSnapshot(h.session.id)
  assert.equal(snapshot.status, 'expired')
  assert.equal(snapshot.previousPhase, null)
  assert.equal(snapshot.goalId, 'g1')
  assert.equal(snapshot.objective, 'Recovered task')
  assert.equal(snapshot.checkpointText, 'Recovered checkpoint')
  assert.ok(fs.readFileSync(snapshot.statePath, 'utf8').includes('- status: expired'))
})

test('expired restore finalizes anyway when live agent resolution fails', async (t) => {
  const h = runtimeHarness(t, { agentAbsent: true })
  makePersistedRunSnapshot(h, {
    startedAt: START_NOW - HOUR,
    deadlineAt: START_NOW - 1,
  })
  h.goals.currentGoal = makeRestoreGoal()
  const controller = {
    calls: [],
    async resolveAgent(sessionId) {
      this.calls.push(sessionId)
      return { error: new Error('expired agent unavailable') }
    },
  }
  await assert.doesNotReject(h.runtime.restoreSuspended(controller))
  assert.deepEqual(controller.calls, [h.session.id])
  assert.equal(h.goals.pauseCalls.length, 0)
  assert.equal(h.goals.disarmCalls.length, 0)
  assert.equal(h.runtime.runs.size, 0)
  const snapshot = h.runtime.store.readSnapshot(h.session.id)
  assert.equal(snapshot.status, 'expired')
  assert.equal(snapshot.previousPhase, null)
  assert.ok(fs.readFileSync(snapshot.statePath, 'utf8').includes('- status: expired'))
  assert.ok(
    h.env.warnings.some((args) => args.some((arg) => String(arg).includes('expired agent unavailable'))),
  )
})

test('expired restore does not pause a live goal that is already complete', async (t) => {
  const h = runtimeHarness(t, { agentAbsent: true })
  makePersistedRunSnapshot(h, {
    startedAt: START_NOW - HOUR,
    deadlineAt: START_NOW - 1,
  })
  h.goals.currentGoal = makeRestoreGoal({
    phase: 'complete',
    activation: 'disarmed',
    revision: 6,
  })
  const controller = makeRestoreController(h)
  await h.runtime.restoreSuspended(controller)
  assert.deepEqual(controller.calls, [h.session.id])
  assert.equal(h.goals.pauseCalls.length, 0)
  assert.equal(h.goals.disarmCalls.length, 0)
  assert.equal(h.goals.currentGoal.phase, 'complete')
  assert.equal(h.runtime.runs.size, 0)
  const snapshot = h.runtime.store.readSnapshot(h.session.id)
  assert.equal(snapshot.status, 'expired')
  assert.ok(fs.readFileSync(snapshot.statePath, 'utf8').includes('- status: expired'))
})

test('expired restore falls back to disarm when pausing the live goal fails', async (t) => {
  const h = runtimeHarness(t, {
    agentAbsent: true,
    pauseHook() {
      throw new Error('expired pause failed')
    },
  })
  makePersistedRunSnapshot(h, {
    startedAt: START_NOW - HOUR,
    deadlineAt: START_NOW - 1,
  })
  h.goals.currentGoal = makeRestoreGoal({
    phase: 'active',
    activation: 'disarmed',
    revision: 13,
  })
  const controller = makeRestoreController(h)
  await assert.doesNotReject(h.runtime.restoreSuspended(controller))
  assert.deepEqual(controller.calls, [h.session.id])
  assert.equal(h.goals.pauseCalls.length, 1)
  assert.deepEqual(h.goals.pauseCalls[0].ref, { id: 'g1', revision: 13 })
  assert.equal(h.goals.disarmCalls.length, 1)
  assert.equal(h.goals.currentGoal.phase, 'active')
  assert.equal(h.goals.currentGoal.activation, 'disarmed')
  assert.equal(h.runtime.runs.size, 0)
  const snapshot = h.runtime.store.readSnapshot(h.session.id)
  assert.equal(snapshot.status, 'expired')
  assert.equal(snapshot.previousPhase, null)
  assert.ok(fs.readFileSync(snapshot.statePath, 'utf8').includes('- status: expired'))
  assert.ok(
    h.env.warnings.some((args) => args.some((arg) => String(arg).includes('expired pause failed'))),
  )
})

test('restoreSuspended skips and finalizes complete, missing, paused, blocked, wrong-id, and failing-resume goals', async (t) => {
  const skipped = [
    { name: 'complete', goal: makeRestoreGoal({ phase: 'complete' }), finalStatus: 'complete' },
    { name: 'missing', goal: undefined, finalStatus: 'stopped' },
    { name: 'paused', goal: makeRestoreGoal({ phase: 'paused' }), finalStatus: 'stopped' },
    { name: 'blocked', goal: makeRestoreGoal({ phase: 'blocked' }), finalStatus: 'stopped' },
    { name: 'wrong-id', goal: makeRestoreGoal({ id: 'different-goal' }), finalStatus: 'stopped' },
  ]
  for (const scenario of skipped) {
    const h = runtimeHarness(t, { agentAbsent: true })
    makePersistedRunSnapshot(h)
    h.goals.currentGoal = scenario.goal
    const controller = makeRestoreController(h)
    await h.runtime.restoreSuspended(controller)
    assert.deepEqual(controller.calls, [h.session.id], scenario.name)
    assert.equal(h.runtime.runs.has(h.session.id), false, scenario.name)
    assert.equal(h.goals.resumeCalls.length, 0, scenario.name)
    const snapshot = h.runtime.store.readSnapshot(h.session.id)
    assert.equal(snapshot.status, scenario.finalStatus, scenario.name)
    assert.equal(snapshot.previousPhase, null, scenario.name)
    assert.equal(snapshot.goalId, 'g1', scenario.name)
    assert.ok(
      fs.readFileSync(snapshot.statePath, 'utf8').includes(`- status: ${scenario.finalStatus}`),
      scenario.name,
    )
  }

  const h = runtimeHarness(t, {
    agentAbsent: true,
    resumeHook() {
      throw new Error('round cap exhausted during restore')
    },
  })
  makePersistedRunSnapshot(h)
  h.goals.currentGoal = makeRestoreGoal()
  h.env.projectionState = {
    ...INITIAL_STATE,
    active: true,
    ownedGoalId: 'g1',
    view: { active: true },
  }
  const controller = makeRestoreController(h)
  await assert.doesNotReject(h.runtime.restoreSuspended(controller))
  assert.deepEqual(controller.calls, [h.session.id])
  assert.equal(h.goals.resumeCalls.length, 1)
  assert.equal(h.goals.pauseCalls.length, 1)
  assert.deepEqual(h.goals.pauseCalls[0].ref, { id: 'g1', revision: 4 })
  assert.equal(h.goals.disarmCalls.length, 0)
  assert.equal(h.goals.currentGoal.phase, 'paused')
  assert.equal(h.goals.currentGoal.revision, 5)
  assert.equal(h.env.projectionView.active, false)
  assert.equal(h.runtime.runs.has(h.session.id), false)
  const snapshot = h.runtime.store.readSnapshot(h.session.id)
  assert.equal(snapshot.status, 'stopped')
  assert.equal(snapshot.previousPhase, null)
  assert.ok(fs.readFileSync(snapshot.statePath, 'utf8').includes('- status: stopped'))
  assert.ok(
    h.env.warnings.some((args) => args.some((arg) => String(arg).includes('round cap exhausted'))),
  )

  const fallback = runtimeHarness(t, {
    agentAbsent: true,
    resumeHook() {
      throw new Error('resume failed before pausing')
    },
    pauseHook() {
      throw new Error('pause also failed')
    },
  })
  makePersistedRunSnapshot(fallback)
  fallback.goals.currentGoal = makeRestoreGoal({ revision: 11 })
  const fallbackController = makeRestoreController(fallback)
  await assert.doesNotReject(fallback.runtime.restoreSuspended(fallbackController))
  assert.deepEqual(fallbackController.calls, [fallback.session.id])
  assert.equal(fallback.goals.resumeCalls.length, 1)
  assert.equal(fallback.goals.pauseCalls.length, 1)
  assert.deepEqual(fallback.goals.pauseCalls[0].ref, { id: 'g1', revision: 11 })
  assert.equal(fallback.goals.disarmCalls.length, 1)
  assert.equal(fallback.goals.currentGoal.phase, 'active')
  assert.equal(fallback.goals.currentGoal.activation, 'disarmed')
  assert.equal(fallback.runtime.runs.has(fallback.session.id), false)
  const fallbackSnapshot = fallback.runtime.store.readSnapshot(fallback.session.id)
  assert.equal(fallbackSnapshot.status, 'stopped')
  assert.equal(fallbackSnapshot.previousPhase, null)
  assert.ok(fs.readFileSync(fallbackSnapshot.statePath, 'utf8').includes('- status: stopped'))
  assert.ok(
    fallback.env.warnings.some((args) => args.some((arg) => String(arg).includes('pause also failed'))),
  )
})

test('restoreSuspended adopts an active armed goal directly without calling resume', async (t) => {
  const h = runtimeHarness(t, { agentAbsent: true })
  makePersistedRunSnapshot(h)
  h.goals.currentGoal = makeRestoreGoal({
    phase: 'active',
    activation: 'armed',
    revision: 7,
    roundsStarted: 3,
    maxGoalRounds: 8,
  })
  const controller = makeRestoreController(h)
  await h.runtime.restoreSuspended(controller)
  assert.deepEqual(controller.calls, [h.session.id])
  assert.equal(h.goals.resumeCalls.length, 0)
  const run = h.runtime.runs.get(h.session.id)
  assert.equal(run.phase, 'running')
  assert.deepEqual(run.goalRef, { id: 'g1', revision: 7 })
  assert.equal(h.runtime.clock(h.session.id).roundsLeft, 5)
  assert.equal(h.runtime.clock(h.session.id).goalId, 'g1')
  assert.equal(h.clock.activeTimers().length, 1)
  assert.equal(h.runtime.store.readSnapshot(h.session.id).status, 'running')
})

test('dispose then restore resumes suspended running and armed runs in a fresh runtime', async (t) => {
  const running = setupRunning(t, { config: { defaultBudget: '1h' } })
  running.clock.advance(3_000)
  running.runtime.checkpoint(running.session.id, 'checkpoint before real restart')
  const sharedRoot = running.runtime.store.root
  running.runtime.dispose()
  const suspended = running.runtime.store.readSnapshot(running.session.id)
  assert.equal(suspended.status, 'suspended')
  assert.equal(suspended.previousPhase, 'running')
  assert.equal(suspended.checkpointText, 'checkpoint before real restart')
  assert.equal(running.goals.currentGoal.activation, 'disarmed')
  const suspendedGoal = running.goals.currentGoal

  const restarted = runtimeHarness(t, {
    config: { defaultBudget: '1h' },
    stateRoot: sharedRoot,
    startNow: START_NOW,
    agentAbsent: true,
  })
  restarted.goals.currentGoal = running.goals.currentGoal
  const controller = makeRestoreController(restarted)
  await restarted.runtime.restoreSuspended(controller)
  assert.deepEqual(controller.calls, [running.session.id])
  assert.equal(restarted.goals.resumeCalls.length, 1)
  assert.deepEqual(restarted.goals.resumeCalls[0].ref, {
    id: suspendedGoal.id,
    revision: suspendedGoal.revision,
  })
  const restored = restarted.runtime.runs.get(running.session.id)
  assert.equal(restored.phase, 'running')
  assert.equal(restored.agent, restarted.agent)
  assert.equal(restored.checkpointText, 'checkpoint before real restart')
  assert.equal(restored.objective, 'Finish the task')
  assert.equal(restored.goalId, suspendedGoal.id)
  assert.equal(restored.goalRef.revision, restarted.goals.currentGoal.revision)
  assert.equal(restarted.goals.currentGoal.activation, 'armed')
  assert.equal(restarted.runtime.clock(running.session.id).phase, 'running')
  assert.equal(restarted.clock.activeTimers().length, 1)
  assert.equal(restarted.runtime.store.readSnapshot(running.session.id).status, 'running')
  assert.ok(fs.readFileSync(restored.statePath, 'utf8').includes('- status: running'))

  const armedFirst = runtimeHarness(t, { config: { defaultBudget: '1h' } })
  enable(armedFirst, ' on 1h')
  const armedRoot = armedFirst.runtime.store.root
  armedFirst.runtime.dispose()
  assert.equal(armedFirst.runtime.store.readSnapshot(armedFirst.session.id).previousPhase, 'armed')
  const armedRestarted = runtimeHarness(t, {
    config: { defaultBudget: '1h' },
    stateRoot: armedRoot,
    agentAbsent: true,
  })
  const armedController = makeRestoreController(armedRestarted)
  await armedRestarted.runtime.restoreSuspended(armedController)
  assert.deepEqual(armedController.calls, [armedFirst.session.id])
  assert.equal(armedRestarted.goals.createCalls.length, 0)
  assert.equal(armedRestarted.goals.resumeCalls.length, 0)
  const armedRun = armedRestarted.runtime.runs.get(armedFirst.session.id)
  assert.equal(armedRun.phase, 'armed')
  assert.equal(armedRun.goalId, null)
  assert.equal(armedRestarted.clock.activeTimers().length, 1)
  assert.equal(armedRestarted.runtime.store.readSnapshot(armedFirst.session.id).status, 'armed')
  assert.ok(fs.readFileSync(armedRun.statePath, 'utf8').includes('- status: armed'))
})

test('restoreSuspended falls back to ctx.agents.resume and warns without throwing on resolver errors', async (t) => {
  const h = runtimeHarness(t, { agentAbsent: true })
  makePersistedRunSnapshot(h, {
    status: 'armed',
    previousPhase: null,
    goalId: null,
    objective: null,
    checkpointText: null,
    checkpointUpdatedAt: null,
  })
  await h.runtime.restoreSuspended()
  assert.deepEqual(h.env.agentResumeCalls, [{ resumeSessionId: h.session.id }])
  assert.equal(h.agents.get(h.session.id), h.agent)
  assert.equal(h.runtime.runs.get(h.session.id).phase, 'armed')
  assert.equal(h.clock.activeTimers().length, 1)

  const failed = runtimeHarness(t, { agentAbsent: true })
  makePersistedRunSnapshot(failed, {
    status: 'armed',
    previousPhase: null,
    goalId: null,
    objective: null,
    checkpointText: null,
    checkpointUpdatedAt: null,
  })
  const errorController = {
    async resolveAgent() {
      return { error: new Error('resume failed for session') }
    },
  }
  await assert.doesNotReject(failed.runtime.restoreSuspended(errorController))
  assert.equal(failed.runtime.runs.size, 0)
  assert.equal(failed.runtime.store.readSnapshot(failed.session.id).status, 'armed')
  assert.ok(
    failed.env.warnings.some((args) => args.some((arg) => String(arg).includes('resume failed'))),
  )
})

test('restoreSuspended skips live runs and concurrent duplicates, and stops cancelling after dispose', async (t) => {
  const existing = runtimeHarness(t)
  enable(existing, ' on 1h')
  makePersistedRunSnapshot(existing, {
    status: 'running',
    previousPhase: null,
  })
  const existingController = makeRestoreController(existing)
  await existing.runtime.restoreSuspended(existingController)
  assert.equal(existingController.calls.length, 0)
  assert.equal(existing.runtime.runs.get(existing.session.id).phase, 'armed')

  const h = runtimeHarness(t, { agentAbsent: true })
  makePersistedRunSnapshot(h)
  h.goals.currentGoal = makeRestoreGoal()
  let releaseGate
  const gate = new Promise((resolve) => {
    releaseGate = resolve
  })
  const controller = makeRestoreController(h, { gate })
  const first = h.runtime.restoreSuspended(controller)
  const second = h.runtime.restoreSuspended(controller)
  releaseGate()
  await Promise.all([first, second])
  assert.deepEqual(controller.calls, [h.session.id])
  assert.equal(h.runtime.runs.size, 1)

  const cancelled = runtimeHarness(t, { agentAbsent: true })
  makePersistedRunSnapshot(cancelled)
  cancelled.goals.currentGoal = makeRestoreGoal()
  let enteredResolve
  const entered = new Promise((resolve) => {
    enteredResolve = resolve
  })
  let releaseResolve
  const cancelController = {
    calls: [],
    async resolveAgent(sessionId) {
      this.calls.push(sessionId)
      enteredResolve()
      await new Promise((resolve) => {
        releaseResolve = resolve
      })
      cancelled.agents.set(sessionId, cancelled.agent)
      return { agent: cancelled.agent }
    },
  }
  const pending = cancelled.runtime.restoreSuspended(cancelController)
  await entered
  cancelled.runtime.dispose()
  releaseResolve()
  await pending
  assert.equal(cancelled.runtime.runs.size, 0)
  assert.equal(cancelled.goals.resumeCalls.length, 0)
  assert.equal(cancelled.runtime.store.readSnapshot(cancelled.session.id).status, 'suspended')
  const afterDisposeController = makeRestoreController(cancelled)
  await cancelled.runtime.restoreSuspended(afterDisposeController)
  assert.equal(afterDisposeController.calls.length, 0)
})

test('assistant final text is recorded, truncated to 4000 characters, and auto-checkpointed at turn end', (t) => {
  const h = setupRunning(t, { config: { defaultBudget: '1h' } })
  const run = h.runtime.runs.get(h.session.id)
  const longText = 'A'.repeat(4_005)
  h.env.emit('session/event', h.session, assistantSessionEvent(longText, START_NOW + 1_000))
  assert.equal(run.lastAssistantAt, START_NOW + 1_000)
  assert.equal(run.lastAssistantText.length, 4_000)
  assert.equal(run.lastAssistantText, 'A'.repeat(4_000))
  assert.equal(run.checkpointText, null)

  h.clock.advance(2_000)
  h.env.emit('session/event', h.session, turnEndSessionEvent(START_NOW + 2_000))
  const expected = `[auto] ${'A'.repeat(4_000)}`
  assert.equal(run.checkpointText, expected)
  assert.equal(run.checkpointUpdatedAt, START_NOW + 2_000)
  assert.equal(run.lastAutoCheckpointAt, START_NOW + 1_000)
  assert.equal(run.lastExplicitCheckpointAt, null)
  assert.equal(run.lastAssistantText.length, 4_000)
  assert.equal(h.runtime.checkpointText(h.session.id), expected)
  assert.equal(h.runtime.store.readSnapshot(h.session.id).checkpointText, expected)
  assert.equal(h.runtime.store.readSnapshot(h.session.id).checkpointUpdatedAt, START_NOW + 2_000)
  assert.ok(fs.readFileSync(run.statePath, 'utf8').includes('[auto] AAAAA'))
})

test('auto checkpoint joins text blocks and skips turns with no new assistant text', (t) => {
  const h = setupRunning(t, { config: { defaultBudget: '1h' } })
  const run = h.runtime.runs.get(h.session.id)
  h.env.emit('session/event', h.session, assistantSessionEvent([
    { type: 'reasoning', text: 'hidden' },
    { type: 'text', text: 'summary one' },
    { type: 'text', text: 'summary two' },
  ], START_NOW + 100))
  assert.equal(run.lastAssistantText, 'summary one\nsummary two')
  h.clock.advance(200)
  h.env.emit('session/event', h.session, turnEndSessionEvent(START_NOW + 200))
  assert.equal(run.checkpointText, '[auto] summary one\nsummary two')
  const firstUpdatedAt = run.checkpointUpdatedAt
  const firstSnapshot = h.runtime.store.readSnapshot(h.session.id)

  h.clock.advance(500)
  h.env.emit('session/event', h.session, turnEndSessionEvent(START_NOW + 700, 2))
  assert.equal(run.checkpointUpdatedAt, firstUpdatedAt)
  assert.deepEqual(h.runtime.store.readSnapshot(h.session.id), firstSnapshot)

  h.env.emit('session/event', h.session, assistantSessionEvent([{ type: 'reasoning', text: 'only thinking' }], START_NOW + 800))
  assert.equal(run.lastAssistantText, 'summary one\nsummary two')
  h.env.emit('session/event', h.session, turnEndSessionEvent(START_NOW + 800, 3))
  assert.equal(run.checkpointUpdatedAt, firstUpdatedAt)
  assert.equal(run.checkpointText, '[auto] summary one\nsummary two')
})

test('explicit checkpoint later than assistant text prevents same-turn auto overwrite', (t) => {
  const h = setupRunning(t, { config: { defaultBudget: '1h' } })
  const run = h.runtime.runs.get(h.session.id)
  h.env.emit('session/event', h.session, assistantSessionEvent('assistant draft', START_NOW + 1_000))
  h.clock.advance(2_000)
  h.runtime.checkpoint(h.session.id, 'explicit checkpoint wins')
  assert.equal(run.lastExplicitCheckpointAt, START_NOW + 2_000)
  assert.equal(run.checkpointText, 'explicit checkpoint wins')
  h.env.emit('session/event', h.session, turnEndSessionEvent(START_NOW + 2_000))
  assert.equal(run.checkpointText, 'explicit checkpoint wins')
  assert.equal(run.checkpointUpdatedAt, START_NOW + 2_000)
  assert.equal(run.lastAutoCheckpointAt, null)
  assert.equal(h.runtime.store.readSnapshot(h.session.id).checkpointText, 'explicit checkpoint wins')

  const empty = setupRunning(t, { config: { defaultBudget: '1h' } })
  empty.env.emit('session/event', empty.session, turnEndSessionEvent(START_NOW + 100))
  assert.equal(empty.runtime.runs.get(empty.session.id).checkpointText, null)
})

test('explicit checkpoint wins for the whole turn even when final assistant text arrives later, then auto resumes next turn', (t) => {
  const h = setupRunning(t, { config: { defaultBudget: '1h' } })
  const run = h.runtime.runs.get(h.session.id)
  h.env.emit('session/event', h.session, turnStartSessionEvent(START_NOW + 500, 1))
  assert.equal(run.explicitCheckpointThisTurn, false)
  h.env.emit('session/event', h.session, assistantSessionEvent('intermediate tool-use text', START_NOW + 1_000, 1))
  h.clock.advance(2_000)
  h.runtime.checkpoint(h.session.id, 'explicit checkpoint owns this turn')
  assert.equal(run.explicitCheckpointThisTurn, true)
  assert.equal(run.lastExplicitCheckpointAt, START_NOW + 2_000)

  h.env.emit('session/event', h.session, assistantSessionEvent('later final assistant text', START_NOW + 3_000, 1))
  h.clock.advance(2_000)
  h.env.emit('session/event', h.session, turnEndSessionEvent(START_NOW + 4_000, 1))
  assert.equal(run.checkpointText, 'explicit checkpoint owns this turn')
  assert.equal(run.checkpointUpdatedAt, START_NOW + 2_000)
  assert.equal(run.lastAutoCheckpointAt, null)
  assert.equal(run.explicitCheckpointThisTurn, false)
  assert.equal(h.runtime.store.readSnapshot(h.session.id).checkpointText, 'explicit checkpoint owns this turn')

  h.env.emit('session/event', h.session, turnStartSessionEvent(START_NOW + 5_000, 2))
  assert.equal(run.explicitCheckpointThisTurn, false)
  h.clock.advance(2_000)
  h.env.emit('session/event', h.session, assistantSessionEvent('turn two final summary', START_NOW + 6_000, 2))
  h.clock.advance(1_000)
  h.env.emit('session/event', h.session, turnEndSessionEvent(START_NOW + 7_000, 2))
  assert.equal(run.checkpointText, '[auto] turn two final summary')
  assert.equal(run.checkpointUpdatedAt, START_NOW + 7_000)
  assert.equal(run.lastAutoCheckpointAt, START_NOW + 6_000)
  assert.equal(run.explicitCheckpointThisTurn, false)
  assert.equal(h.runtime.store.readSnapshot(h.session.id).checkpointText, '[auto] turn two final summary')
})

test('failed explicit checkpoint does not claim the turn and a new turn without turn/start still resets explicit priority', (t) => {
  const h = setupRunning(t, { config: { defaultBudget: '1h' } })
  const run = h.runtime.runs.get(h.session.id)
  h.env.emit('session/event', h.session, turnStartSessionEvent(START_NOW + 100, 1))
  h.env.emit('session/event', h.session, assistantSessionEvent('assistant before failed explicit', START_NOW + 200, 1))
  const originalCheckpoint = h.runtime.store.checkpoint
  h.runtime.store.checkpoint = () => {
    throw new Error('explicit checkpoint failed')
  }
  try {
    assert.throws(
      () => h.runtime.checkpoint(h.session.id, 'must fail'),
      /explicit checkpoint failed/,
    )
  } finally {
    h.runtime.store.checkpoint = originalCheckpoint
  }
  assert.equal(run.explicitCheckpointThisTurn, false)
  assert.equal(run.lastExplicitCheckpointAt, null)
  assert.equal(run.checkpointText, null)
  h.clock.advance(400)
  h.env.emit('session/event', h.session, turnEndSessionEvent(START_NOW + 300, 1))
  assert.equal(run.checkpointText, '[auto] assistant before failed explicit')

  h.runtime.checkpoint(h.session.id, 'explicit in turn one')
  assert.equal(run.explicitCheckpointThisTurn, true)
  h.env.emit('session/event', h.session, assistantSessionEvent('turn two without explicit start event', START_NOW + 1_000, 2))
  assert.equal(run.explicitCheckpointThisTurn, false)
  h.clock.advance(1_200)
  h.env.emit('session/event', h.session, turnEndSessionEvent(START_NOW + 1_100, 2))
  assert.equal(run.checkpointText, '[auto] turn two without explicit start event')
  assert.equal(run.explicitCheckpointThisTurn, false)
})

test('automatic checkpoint failure warns without throwing, changing memory, or overwriting STATE', (t) => {
  const h = setupRunning(t, { config: { defaultBudget: '1h' } })
  h.clock.advance(1_000)
  h.runtime.checkpoint(h.session.id, 'stable explicit checkpoint')
  const run = h.runtime.runs.get(h.session.id)
  const beforeState = fs.readFileSync(run.statePath, 'utf8')
  const beforeSnapshot = h.runtime.store.readSnapshot(h.session.id)
  const originalSaveSnapshot = h.runtime.store.saveSnapshot
  h.env.emit('session/event', h.session, turnStartSessionEvent(START_NOW + 1_500, 2))
  h.runtime.store.saveSnapshot = () => {
    throw new Error('auto snapshot disk full')
  }
  h.env.emit('session/event', h.session, assistantSessionEvent('new final summary', START_NOW + 2_000, 2))
  try {
    assert.doesNotThrow(() => {
      h.env.emit('session/event', h.session, turnEndSessionEvent(START_NOW + 3_000, 2))
    })
    assert.equal(run.checkpointText, 'stable explicit checkpoint')
    assert.equal(run.checkpointUpdatedAt, START_NOW + 1_000)
    assert.equal(run.lastAutoCheckpointAt, null)
    assert.equal(fs.readFileSync(run.statePath, 'utf8'), beforeState)
    assert.deepEqual(h.runtime.store.readSnapshot(h.session.id), beforeSnapshot)
    assert.ok(
      h.env.warnings.some((args) => args.some((arg) => String(arg).includes('auto snapshot disk full'))),
    )
  } finally {
    h.runtime.store.saveSnapshot = originalSaveSnapshot
  }
})

test('paused runs skip automatic checkpointing until they are resumed', (t) => {
  const h = setupRunning(t, { config: { defaultBudget: '1h' } })
  const run = h.runtime.runs.get(h.session.id)
  assert.equal(h.runtime.command(invocation(h.agent, ' pause')).kind, 'success')
  h.env.emit('session/event', h.session, assistantSessionEvent('while paused', START_NOW + 100))
  h.env.emit('session/event', h.session, turnEndSessionEvent(START_NOW + 100))
  assert.equal(run.checkpointText, null)
  assert.equal(h.runtime.store.readSnapshot(h.session.id).checkpointText, null)
  assert.equal(h.runtime.isActive(h.session.id), false)
})

test('attachment-only first user message creates a goal with placeholder objective; truly empty content stays armed', (t) => {
  const h = runtimeHarness(t)
  enable(h, ' on 1h')
  const run = h.runtime.runs.get(h.session.id)
  const empty = userMessage('empty-first', {
    rpcId: 'rpc-empty-first',
    content: [],
  })
  addCandidate(h, empty)
  commitUnfinishedTurn(h, empty)
  h.queue.flush()
  assert.equal(run.phase, 'armed')
  assert.equal(run.goalId, null)
  assert.equal(h.goals.createCalls.length, 0)

  const attachment = userMessage('attachment-first', {
    rpcId: 'rpc-attachment-first',
    content: [
      { type: 'text', text: '   ' },
      { type: 'image', attachment: { id: 'image-1' } },
    ],
  })
  addCandidate(h, attachment)
  commitUnfinishedTurn(h, attachment)
  h.queue.flush()
  assert.equal(run.phase, 'running')
  assert.equal(run.goalId, 'g1')
  assert.equal(run.objective, "Continue the task from the user's attachments.")
  assert.equal(h.goals.createCalls.length, 1)
  assert.equal(
    h.goals.createCalls[0].request.objective,
    "Continue the task from the user's attachments.",
  )
  assert.equal(
    h.runtime.store.readSnapshot(h.session.id).objective,
    "Continue the task from the user's attachments.",
  )
})

test('/longturn cleanup defaults to 30 days, accepts whole days, protects current runs, and reports counts', (t) => {
  const h = setupRunning(t, { config: { defaultBudget: '1h' } })
  const store = h.runtime.store
  const snapshot = (sessionId, status, updatedAt) => ({
    sessionId,
    status,
    previousPhase: status === 'suspended' ? 'running' : null,
    budgetMs: HOUR,
    startedAt: updatedAt - 1_000,
    deadlineAt: updatedAt + HOUR,
    goalId: 'g-cleanup',
    objective: 'cleanup fixture',
    checkpointText: null,
    checkpointUpdatedAt: null,
    paused: status === 'paused',
    pausedRemainingMs: status === 'paused' ? 1_000 : null,
    wrapUp: false,
    statePath: store.statePath(sessionId),
    updatedAt,
  })
  for (const [sessionId, status, updatedAt] of [
    ['old-complete', 'complete', START_NOW - 40 * DAY],
    ['recent-complete', 'complete', START_NOW - DAY],
    ['old-running', 'running', START_NOW - 60 * DAY],
    ['old-suspended', 'suspended', START_NOW - 60 * DAY],
    ['old-paused', 'paused', START_NOW - 60 * DAY],
  ]) {
    store.saveSnapshot(sessionId, snapshot(sessionId, status, updatedAt))
    fs.writeFileSync(store.statePath(sessionId), '# LongTurn STATE\n')
  }

  const skipped = h.runtime.command(invocation(h.agent, ' cleanup -1'))
  assert.equal(skipped.kind, 'error')
  const malformed = h.runtime.command(invocation(h.agent, ' cleanup 1.5'))
  assert.equal(malformed.kind, 'error')
  const tooManyWords = h.runtime.command(invocation(h.agent, ' cleanup 30 extra'))
  assert.equal(tooManyWords.kind, 'error')

  const defaultResult = h.runtime.command(invocation(h.agent, ' cleanup'))
  assert.equal(defaultResult.kind, 'success')
  assert.match(defaultResult.text, /Removed: 1/)
  assert.match(defaultResult.text, /old-complete/)
  assert.equal(fs.existsSync(path.join(store.root, 'old-complete')), false)
  for (const kept of ['recent-complete', 'old-running', 'old-suspended', 'old-paused']) {
    assert.equal(fs.existsSync(path.join(store.root, kept, 'run.json')), true, kept)
  }
  assert.equal(fs.existsSync(h.runtime.runs.get(h.session.id).statePath), true)

  const oneDayResult = h.runtime.command(invocation(h.agent, ' cleanup 1'))
  assert.equal(oneDayResult.kind, 'success')
  assert.match(oneDayResult.text, /Removed: 1/)
  assert.match(oneDayResult.text, /recent-complete/)
  assert.equal(fs.existsSync(path.join(store.root, 'recent-complete')), false)
  for (const kept of ['old-running', 'old-suspended', 'old-paused', h.session.id]) {
    assert.equal(fs.existsSync(path.join(store.root, kept, 'run.json')), true, kept)
  }
})

test('watchFile rests with a missing baseline and resolves changed:true when the file appears, then detects further changes', async (t) => {
  const h = setupRunning(t, { config: { defaultBudget: '1h' } })
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-persistent-watch-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const filePath = path.join(directory, 'artifact.txt')
  const run = h.runtime.runs.get(h.session.id)
  const before = h.clock.activeTimers()
  const promise = h.runtime.watchFile(
    h.session.id,
    filePath,
    30,
    'artifact ready',
    new AbortController().signal,
  )
  assert.deepEqual(run.resting, {
    since: START_NOW,
    until: START_NOW + 30_000,
    reason: 'artifact ready',
  })
  assert.equal(run.waiters.size, 1)
  const added = h.clock.activeTimers().filter((timer) => !before.includes(timer))
  assert.ok(added.find((timer) => timer.delay === 30_000))
  const firstPoll = added.find((timer) => timer.delay === 1_000)
  assert.ok(firstPoll)

  h.clock.fireTimer(firstPoll)
  assert.equal(run.waiters.size, 1)
  assert.equal(run.resting.reason, 'artifact ready')
  const secondPoll = h.clock.activeTimers().find((timer) => timer.delay === 1_000)
  assert.ok(secondPoll)
  fs.writeFileSync(filePath, 'hello')
  h.clock.fireTimer(secondPoll)
  assert.deepEqual(await promise, {
    watched: true,
    changed: true,
    path: filePath,
    reason: 'artifact ready',
    elapsedMs: 0,
  })
  assert.equal(run.resting, null)
  assert.equal(run.waiters.size, 0)
  assert.equal(h.clock.activeTimers().length, 1)

  const update = h.runtime.watchFile(
    h.session.id,
    filePath,
    30,
    'artifact updated',
    new AbortController().signal,
  )
  fs.appendFileSync(filePath, ' with more bytes')
  const updatePoll = h.clock.activeTimers().find((timer) => timer.delay === 1_000)
  assert.ok(updatePoll)
  h.clock.fireTimer(updatePoll)
  assert.deepEqual(await update, {
    watched: true,
    changed: true,
    path: filePath,
    reason: 'artifact updated',
    elapsedMs: 0,
  })
  assert.equal(run.waiters.size, 0)
})

test('watchFile timeout and deadline clamp resolve changed:false and clear polling timers', async (t) => {
  const h = setupRunning(t, { config: { defaultBudget: '10s' } })
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-persistent-watch-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const filePath = path.join(directory, 'unchanged.txt')
  fs.writeFileSync(filePath, 'same')
  const run = h.runtime.runs.get(h.session.id)
  const before = h.clock.activeTimers()
  const promise = h.runtime.watchFile(
    h.session.id,
    filePath,
    30,
    'deadline limit',
    new AbortController().signal,
  )
  assert.deepEqual(run.resting, {
    since: START_NOW,
    until: START_NOW + 10_000,
    reason: 'deadline limit',
  })
  const timeoutTimer = h.clock.activeTimers()
    .find((timer) => !before.includes(timer) && timer.delay === 10_000)
  assert.ok(timeoutTimer)
  assert.ok(h.clock.activeTimers().find((timer) => timer.delay === 1_000))
  h.clock.advance(10_000)
  h.clock.fireTimer(timeoutTimer)
  assert.deepEqual(await promise, {
    watched: true,
    changed: false,
    path: filePath,
    reason: 'deadline limit',
    elapsedMs: 10_000,
  })
  assert.equal(run.resting, null)
  assert.equal(run.waiters.size, 0)
  assert.equal(h.clock.activeTimers().length, 1)
})

test('watchFile uses configured polling interval and rejects invalid arguments without leaking waiters', async (t) => {
  const h = setupRunning(t, {
    config: { defaultBudget: '1h', watchIntervalMs: 250 },
  })
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-persistent-watch-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const filePath = path.join(directory, 'fast.txt')
  const run = h.runtime.runs.get(h.session.id)
  const signal = new AbortController().signal
  const baselineTimers = h.clock.activeTimers().length
  for (const [pathValue, timeout, reason] of [
    ['relative/file.txt', 5, 'bad path'],
    ['', 5, 'bad path'],
    [`${'x'.repeat(4_097)}`, 5, 'bad path'],
    [filePath, 0, 'bad timeout'],
    [filePath, 86_401, 'bad timeout'],
    [filePath, 1.5, 'bad timeout'],
    [filePath, 5, '   '],
  ]) {
    await assert.rejects(
      h.runtime.watchFile(h.session.id, pathValue, timeout, reason, signal),
      /path|absolute|4096|timeout|seconds|reason/i,
    )
  }
  assert.equal(run.resting, null)
  assert.equal(run.waiters.size, 0)
  assert.equal(h.clock.activeTimers().length, baselineTimers)

  const promise = h.runtime.watchFile(h.session.id, filePath, 5, 'fast poll', signal)
  assert.ok(h.clock.activeTimers().find((timer) => timer.delay === 250))
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    h.runtime.watchFile(h.session.id, filePath, 5, 'pre-aborted', controller.signal),
    (error) => error?.name === 'AbortError',
  )
  h.runtime.command(invocation(h.agent, ' off'))
  const result = await promise
  assert.equal(result.watched, true)
  assert.equal(result.changed, false)
  assert.equal(result.endedBy, 'stopped')
  assert.equal(result.path, filePath)
  assert.equal(result.reason, 'fast poll')
  assert.equal(run.waiters.size, 0)
  assert.equal(run.resting, null)
  assert.equal(h.clock.activeTimers().length, 0)
})

test('watchFile abort, dispose, and user inbox wake settle or reject and clean up all polling state', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-persistent-watch-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const filePath = path.join(directory, 'abort.txt')
  const signal = new AbortController().signal

  const aborted = setupRunning(t)
  const controller = new AbortController()
  const abortedRun = aborted.runtime.runs.get(aborted.session.id)
  const abortedPromise = aborted.runtime.watchFile(
    aborted.session.id,
    filePath,
    30,
    'abort watch',
    controller.signal,
  )
  controller.abort()
  await assert.rejects(abortedPromise, (error) => error?.name === 'AbortError')
  assert.equal(abortedRun.waiters.size, 0)
  assert.equal(abortedRun.resting, null)
  assert.equal(aborted.clock.activeTimers().length, 1)

  const disposed = setupRunning(t)
  const disposedRun = disposed.runtime.runs.get(disposed.session.id)
  const disposedPromise = disposed.runtime.watchFile(
    disposed.session.id,
    filePath,
    30,
    'dispose watch',
    signal,
  )
  disposed.runtime.dispose()
  const disposedResult = await disposedPromise
  assert.equal(disposedResult.watched, true)
  assert.equal(disposedResult.changed, false)
  assert.equal(disposedResult.endedBy, 'disposed')
  assert.equal(disposedRun.waiters.size, 0)
  assert.equal(disposed.clock.activeTimers().length, 0)

  const woken = setupRunning(t)
  const wokenRun = woken.runtime.runs.get(woken.session.id)
  const wokenPromise = woken.runtime.watchFile(
    woken.session.id,
    filePath,
    30,
    'user wake watch',
    signal,
  )
  addCandidate(woken, userMessage('watch-user-wake', { rpcId: 'rpc-watch-user-wake' }))
  const wokenResult = await wokenPromise
  assert.equal(wokenResult.watched, true)
  assert.equal(wokenResult.changed, false)
  assert.equal(wokenResult.endedBy, 'user')
  assert.equal(wokenResult.path, filePath)
  assert.equal(wokenRun.waiters.size, 0)
  assert.equal(wokenRun.resting, null)
  assert.equal(woken.clock.activeTimers().length, 1)
})

test('wrap-up defaults to five minutes before the deadline, marks clock and snapshot, and still expires at deadline', (t) => {
  const h = setupRunning(t, {
    config: { defaultBudget: '1h', wrapUpBefore: undefined },
  })
  assert.equal(h.runtime.wrapUpBeforeMs, 5 * 60_000)
  const run = h.runtime.runs.get(h.session.id)
  assert.equal(run.wrapUp, false)
  assert.equal(h.runtime.clock(h.session.id).wrapUp, false)
  const timers = h.clock.activeTimers()
  assert.equal(timers.length, 2)
  const wrapTimer = timers.find((timer) => timer.delay === HOUR - 5 * 60_000)
  const expiryTimer = timers.find((timer) => timer.delay === HOUR)
  assert.ok(wrapTimer)
  assert.ok(expiryTimer)

  h.clock.advance(HOUR - 5 * 60_000)
  h.clock.fireTimer(wrapTimer)
  assert.equal(run.wrapUp, true)
  assert.equal(h.runtime.clock(h.session.id).wrapUp, true)
  assert.equal(h.runtime.clock(h.session.id).remainingMs, 5 * 60_000)
  assert.equal(h.runtime.store.readSnapshot(h.session.id).wrapUp, true)

  h.clock.advance(5 * 60_000)
  h.clock.fireTimer(expiryTimer)
  assert.equal(run.phase, 'expired')
  assert.equal(h.runtime.store.readSnapshot(h.session.id).status, 'expired')
})

test('wrapUpBefore zero disables wrap-up and a budget shorter than wrapUpBefore never enters wrap-up', (t) => {
  const disabled = setupRunning(t, {
    config: { defaultBudget: '1h', wrapUpBefore: '0s' },
  })
  assert.equal(disabled.runtime.wrapUpBeforeMs, 0)
  assert.equal(disabled.clock.activeTimers().length, 1)
  assert.equal(disabled.clock.activeTimers()[0].delay, HOUR)
  assert.equal(disabled.runtime.clock(disabled.session.id).wrapUp, false)

  const short = setupRunning(t, {
    config: { defaultBudget: '1m', wrapUpBefore: '5m' },
  })
  assert.equal(short.clock.activeTimers().length, 1)
  assert.equal(short.clock.activeTimers()[0].delay, 60_000)
  const shortRun = short.runtime.runs.get(short.session.id)
  short.clock.advance(59_000)
  assert.equal(shortRun.wrapUp, false)
  assert.equal(short.runtime.clock(short.session.id).wrapUp, false)
})

test('pause clears the wrap-up timer and resume reschedules it against the new deadline', (t) => {
  const h = setupRunning(t, {
    config: { defaultBudget: '1h', wrapUpBefore: '5m' },
  })
  assert.equal(h.clock.activeTimers().length, 2)
  h.clock.advance(10_000)
  assert.equal(h.runtime.command(invocation(h.agent, ' pause')).kind, 'success')
  assert.equal(h.clock.activeTimers().length, 0)
  assert.equal(h.runtime.runs.get(h.session.id).wrapUp, false)
  h.clock.advance(50_000)
  assert.equal(h.runtime.command(invocation(h.agent, ' resume')).kind, 'success')
  const remaining = HOUR - 10_000
  const timers = h.clock.activeTimers()
  assert.equal(timers.length, 2)
  assert.equal(timers.find((timer) => timer.delay === remaining) !== undefined, true)
  assert.equal(
    timers.find((timer) => timer.delay === remaining - 5 * 60_000) !== undefined,
    true,
  )
  assert.equal(h.runtime.clock(h.session.id).wrapUp, false)
})

test('pause freezes remaining budget, disarms without pausing the goal, wakes waiters, and deactivates prompt tools', async (t) => {
  const h = setupRunning(t, { config: { defaultBudget: '1h' } })
  h.clock.advance(10_000)
  const run = h.runtime.runs.get(h.session.id)
  const cancelCalls = []
  h.agent.cancel = (...args) => {
    cancelCalls.push(args)
  }
  const waiting = h.runtime.wait(
    h.session.id,
    60,
    'pause waiter',
    new AbortController().signal,
  )
  assert.equal(h.clock.activeTimers().length, 2)
  const goalBefore = h.goals.currentGoal
  const result = h.runtime.command(invocation(h.agent, ' pause'))
  assert.equal(result.kind, 'success')
  assert.match(result.text, /paused/i)
  assert.equal(run.paused, true)
  assert.equal(run.phase, 'running')
  assert.equal(run.pausedRemainingMs, HOUR - 10_000)
  assert.equal(run.deadlineAt, START_NOW + HOUR)
  assert.equal(h.goals.currentGoal.phase, 'active')
  assert.equal(h.goals.currentGoal.activation, 'disarmed')
  assert.equal(h.goals.currentGoal.revision, goalBefore.revision)
  assert.equal(h.goals.pauseCalls.length, 0)
  assert.equal(h.goals.disarmCalls.length, 1)
  assert.equal(cancelCalls.length, 1)
  assert.deepEqual(cancelCalls[0][0], { kind: 'user' })
  assert.deepEqual(cancelCalls[0][1], { keepInbox: true })
  assert.equal(h.clock.activeTimers().length, 0)
  assert.deepEqual(await waiting, {
    waited: true,
    endedBy: 'paused',
    seconds: 60,
    reason: 'pause waiter',
  })
  assert.equal(run.resting, null)
  assert.equal(run.waiters.size, 0)
  assert.equal(h.runtime.isActive(h.session.id), false)
  assert.throws(() => h.runtime.clock(h.session.id), /active/i)
  const status = h.runtime.status(h.session.id)
  assert.equal(status.phase, 'running')
  assert.equal(status.paused, true)
  assert.equal(status.pausedRemainingMs, HOUR - 10_000)
  assert.equal(status.wrapUp, false)

  const snapshot = h.runtime.store.readSnapshot(h.session.id)
  assert.equal(snapshot.status, 'paused')
  assert.equal(snapshot.previousPhase, 'running')
  assert.equal(snapshot.paused, true)
  assert.equal(snapshot.pausedRemainingMs, HOUR - 10_000)
  assert.equal(snapshot.wrapUp, false)
  assert.ok(fs.readFileSync(run.statePath, 'utf8').includes('- status: paused'))
})

test('resume re-arms the goal, recomputes the deadline from frozen remaining budget, and restarts the expiry timer', (t) => {
  const h = setupRunning(t, { config: { defaultBudget: '1h' } })
  h.clock.advance(10_000)
  assert.equal(h.runtime.command(invocation(h.agent, ' pause')).kind, 'success')
  const goalBefore = h.goals.currentGoal
  h.clock.advance(50_000)
  const result = h.runtime.command(invocation(h.agent, ' resume'))
  assert.equal(result.kind, 'success')
  assert.match(result.text, /resumed|active/i)
  const run = h.runtime.runs.get(h.session.id)
  assert.equal(run.phase, 'running')
  assert.equal(run.paused, false)
  assert.equal(run.pausedRemainingMs, null)
  assert.equal(run.startedAt, START_NOW)
  assert.equal(run.deadlineAt, START_NOW + 60_000 + (HOUR - 10_000))
  assert.equal(h.goals.resumeCalls.length, 1)
  assert.deepEqual(h.goals.resumeCalls[0].ref, {
    id: goalBefore.id,
    revision: goalBefore.revision,
  })
  assert.equal(h.goals.currentGoal.phase, 'active')
  assert.equal(h.goals.currentGoal.activation, 'armed')
  assert.equal(run.goalRef.revision, h.goals.currentGoal.revision)
  const timers = h.clock.activeTimers()
  assert.equal(timers.length, 1)
  assert.equal(timers[0].delay, HOUR - 10_000)
  assert.equal(h.runtime.isActive(h.session.id), true)
  const clock = h.runtime.clock(h.session.id)
  assert.equal(clock.phase, 'running')
  assert.equal(clock.remainingMs, HOUR - 10_000)
  assert.equal(clock.wrapUp, false)
  const snapshot = h.runtime.store.readSnapshot(h.session.id)
  assert.equal(snapshot.status, 'running')
  assert.equal(snapshot.paused, false)
  assert.equal(snapshot.pausedRemainingMs, null)
  assert.equal(snapshot.deadlineAt, run.deadlineAt)
  assert.ok(fs.readFileSync(run.statePath, 'utf8').includes('- status: running'))
})

test('resume validates paused state and reports unavailable or complete goals without losing paused state or finalizing complete', (t) => {
  const notPaused = setupRunning(t)
  const notPausedResult = notPaused.runtime.command(invocation(notPaused.agent, ' resume'))
  assert.equal(notPausedResult.kind, 'error')
  assert.match(notPausedResult.text, /not paused/i)

  const missing = setupRunning(t)
  missing.clock.advance(5_000)
  assert.equal(missing.runtime.command(invocation(missing.agent, ' pause')).kind, 'success')
  missing.goals.currentGoal = undefined
  const missingResult = missing.runtime.command(invocation(missing.agent, ' resume'))
  assert.equal(missingResult.kind, 'error')
  assert.equal(missing.runtime.runs.get(missing.session.id).paused, true)
  assert.equal(missing.clock.activeTimers().length, 0)
  assert.equal(missing.runtime.store.readSnapshot(missing.session.id).status, 'paused')

  const pausedGoal = setupRunning(t)
  pausedGoal.clock.advance(5_000)
  assert.equal(pausedGoal.runtime.command(invocation(pausedGoal.agent, ' pause')).kind, 'success')
  pausedGoal.goals.currentGoal = { ...pausedGoal.goals.currentGoal, phase: 'paused' }
  const pausedGoalResult = pausedGoal.runtime.command(invocation(pausedGoal.agent, ' resume'))
  assert.equal(pausedGoalResult.kind, 'error')
  assert.equal(pausedGoal.runtime.runs.get(pausedGoal.session.id).paused, true)
  assert.equal(pausedGoal.goals.resumeCalls.length, 0)

  const resumeFails = runtimeHarness(t, {
    config: { defaultBudget: '1h' },
    resumeHook() {
      throw new Error('goal is exhausted')
    },
  })
  enable(resumeFails, ' on 1h')
  const message = userMessage('pause-resume-fail', { rpcId: 'rpc-pause-resume-fail' })
  addCandidate(resumeFails, message)
  commitUnfinishedTurn(resumeFails, message)
  resumeFails.queue.flush()
  resumeFails.clock.advance(3_000)
  assert.equal(resumeFails.runtime.command(invocation(resumeFails.agent, ' pause')).kind, 'success')
  resumeFails.clock.advance(7_000)
  const deadlineBefore = resumeFails.runtime.runs.get(resumeFails.session.id).deadlineAt
  const failResult = resumeFails.runtime.command(invocation(resumeFails.agent, ' resume'))
  assert.equal(failResult.kind, 'error')
  assert.match(failResult.text, /exhausted|resume/i)
  const stillPaused = resumeFails.runtime.runs.get(resumeFails.session.id)
  assert.equal(stillPaused.paused, true)
  assert.equal(stillPaused.deadlineAt, deadlineBefore)
  assert.equal(resumeFails.clock.activeTimers().length, 0)
  assert.equal(resumeFails.runtime.store.readSnapshot(resumeFails.session.id).status, 'paused')

  const complete = setupRunning(t)
  complete.clock.advance(5_000)
  assert.equal(complete.runtime.command(invocation(complete.agent, ' pause')).kind, 'success')
  complete.goals.currentGoal = {
    ...complete.goals.currentGoal,
    phase: 'complete',
    activation: 'disarmed',
  }
  const completeResult = complete.runtime.command(invocation(complete.agent, ' resume'))
  assert.equal(completeResult.kind, 'error')
  assert.match(completeResult.text, /complete/i)
  assert.equal(complete.runtime.runs.get(complete.session.id).phase, 'complete')
  assert.equal(complete.runtime.isActive(complete.session.id), false)
  assert.equal(complete.runtime.store.readSnapshot(complete.session.id).status, 'complete')
  assert.ok(fs.readFileSync(complete.runtime.runs.get(complete.session.id).statePath, 'utf8')
    .includes('- status: complete'))
})

test('resume timer scheduling failure keeps runtime and projection paused without calling goals.resume', async (t) => {
  const h = await setupCompositeRunning(t, { config: { defaultBudget: '1h' } })
  h.clock.advance(10_000)
  const paused = await executeThroughService(h, '/longturn pause')
  assert.equal(paused?.kind, 'success')
  const run = h.runtime.runs.get(h.session.id)
  const pausedView = { ...h.env.projectionView }
  assert.equal(pausedView.active, true)
  assert.equal(pausedView.paused, true)
  const deadlineBefore = run.deadlineAt
  const remainingBefore = run.pausedRemainingMs
  const snapshotBefore = h.runtime.store.readSnapshot(h.session.id)
  const stateBefore = fs.readFileSync(run.statePath, 'utf8')

  const originalSetTimeout = h.runtime.deps.setTimeout
  let attempts = 0
  h.runtime.deps.setTimeout = () => {
    attempts += 1
    throw new Error('resume timer unavailable')
  }
  let result
  try {
    result = await executeThroughService(h, '/longturn resume')
  } finally {
    h.runtime.deps.setTimeout = originalSetTimeout
  }
  assert.equal(result?.kind, 'error')
  assert.match(result.text, /resume timer unavailable|Failed to resume/i)
  assert.equal(attempts, 1)
  assert.equal(h.goals.resumeCalls.length, 0)
  assert.equal(run.paused, true)
  assert.equal(run.pausedRemainingMs, remainingBefore)
  assert.equal(run.deadlineAt, deadlineBefore)
  assert.equal(run.wrapUp, false)
  assert.equal(h.runtime.isActive(h.session.id), false)
  assert.equal(h.clock.activeTimers().length, 0)
  assert.deepEqual(h.env.projectionView, pausedView)
  assert.equal(h.env.projectionState.pendingCommandId, null)
  assert.deepEqual(h.runtime.store.readSnapshot(h.session.id), snapshotBefore)
  assert.equal(fs.readFileSync(run.statePath, 'utf8'), stateBefore)
})

test('goals.resume failure after timer scheduling clears provisional timers and restores paused runtime and projection', async (t) => {
  const h = await setupCompositeRunning(t, {
    config: { defaultBudget: '1h' },
    resumeHook() {
      throw new Error('goal resume rejected after timers')
    },
  })
  h.clock.advance(10_000)
  const paused = await executeThroughService(h, '/longturn pause')
  assert.equal(paused?.kind, 'success')
  const run = h.runtime.runs.get(h.session.id)
  const pausedView = { ...h.env.projectionView }
  const deadlineBefore = run.deadlineAt
  const remainingBefore = run.pausedRemainingMs
  const snapshotBefore = h.runtime.store.readSnapshot(h.session.id)
  const stateBefore = fs.readFileSync(run.statePath, 'utf8')
  const timerHistoryBefore = h.clock.timers.length

  const result = await executeThroughService(h, '/longturn resume')
  assert.equal(result?.kind, 'error')
  assert.match(result.text, /goal resume rejected after timers|Failed to resume/i)
  assert.equal(h.goals.resumeCalls.length, 1)
  const createdTimers = h.clock.timers.slice(timerHistoryBefore)
  assert.ok(createdTimers.length >= 1)
  assert.ok(createdTimers.every((timer) => timer.cleared))
  assert.equal(run.paused, true)
  assert.equal(run.pausedRemainingMs, remainingBefore)
  assert.equal(run.deadlineAt, deadlineBefore)
  assert.equal(run.wrapUp, false)
  assert.equal(h.runtime.isActive(h.session.id), false)
  assert.equal(h.clock.activeTimers().length, 0)
  assert.deepEqual(h.env.projectionView, pausedView)
  assert.equal(h.env.projectionState.pendingCommandId, null)
  assert.deepEqual(h.runtime.store.readSnapshot(h.session.id), snapshotBefore)
  assert.equal(fs.readFileSync(run.statePath, 'utf8'), stateBefore)
})

test('off while paused pauses the owned goal, finalizes stopped, and permits a later on', (t) => {
  const h = setupRunning(t, { config: { defaultBudget: '1h' } })
  h.clock.advance(5_000)
  assert.equal(h.runtime.command(invocation(h.agent, ' pause')).kind, 'success')
  const run = h.runtime.runs.get(h.session.id)
  const result = h.runtime.command(invocation(h.agent, ' off'))
  assert.equal(result.kind, 'success')
  assert.equal(run.phase, 'stopped')
  assert.equal(run.paused, false)
  assert.equal(h.goals.pauseCalls.length, 1)
  assert.equal(h.goals.currentGoal.phase, 'paused')
  assert.equal(h.clock.activeTimers().length, 0)
  assert.equal(h.runtime.isActive(h.session.id), false)
  assert.equal(h.clock.activeTimers().length, 0)
  assert.equal(h.runtime.store.readSnapshot(h.session.id).status, 'stopped')
  assert.ok(fs.readFileSync(run.statePath, 'utf8').includes('- status: stopped'))
  const again = h.runtime.command(invocation(h.agent, ' on 1h'))
  assert.equal(again.kind, 'success')
  assert.equal(h.runtime.runs.get(h.session.id).phase, 'armed')
  assert.equal(h.goals.currentGoal, undefined)
})

test('restoreSuspended rebuilds paused snapshots without rearming or scheduling timers, then resume works', async (t) => {
  const first = setupRunning(t, { config: { defaultBudget: '1h' } })
  first.clock.advance(10_000)
  assert.equal(first.runtime.command(invocation(first.agent, ' pause')).kind, 'success')
  const sharedRoot = first.runtime.store.root
  const pausedGoal = first.goals.currentGoal
  const pausedSnapshot = first.runtime.store.readSnapshot(first.session.id)
  assert.equal(pausedSnapshot.status, 'paused')

  const restarted = runtimeHarness(t, {
    config: { defaultBudget: '1h' },
    stateRoot: sharedRoot,
    agentAbsent: true,
  })
  restarted.goals.currentGoal = pausedGoal
  const controller = makeRestoreController(restarted)
  await restarted.runtime.restoreSuspended(controller)
  assert.deepEqual(controller.calls, [first.session.id])
  assert.equal(restarted.goals.resumeCalls.length, 0)
  const restored = restarted.runtime.runs.get(first.session.id)
  assert.notEqual(restored, undefined)
  assert.equal(restored.phase, 'running')
  assert.equal(restored.paused, true)
  assert.equal(restored.pausedRemainingMs, HOUR - 10_000)
  assert.equal(restored.deadlineAt, pausedSnapshot.deadlineAt)
  assert.equal(restarted.runtime.isActive(first.session.id), false)
  assert.equal(restarted.clock.activeTimers().length, 0)
  const restoredSnapshot = restarted.runtime.store.readSnapshot(first.session.id)
  assert.equal(restoredSnapshot.status, 'paused')
  assert.equal(restoredSnapshot.paused, true)
  assert.equal(restoredSnapshot.pausedRemainingMs, HOUR - 10_000)
  assert.ok(fs.readFileSync(restored.statePath, 'utf8').includes('- status: paused'))

  restarted.clock.advance(20_000)
  const result = restarted.runtime.command(invocation(restarted.agent, ' resume'))
  assert.equal(result.kind, 'success')
  assert.equal(restarted.goals.resumeCalls.length, 1)
  assert.equal(restored.paused, false)
  assert.equal(restored.deadlineAt, START_NOW + 20_000 + (HOUR - 10_000))
  assert.equal(restarted.clock.activeTimers().length, 1)
  assert.equal(restarted.runtime.isActive(first.session.id), true)
})

test('recoveredFromRestart marks restored running, armed, and paused runs but fresh on and terminal runs are false', async (t) => {
  const fresh = setupRunning(t, { config: { defaultBudget: '1h' } })
  const freshRun = fresh.runtime.runs.get(fresh.session.id)
  assert.equal(freshRun.recoveredFromRestart, false)
  assert.equal(fresh.runtime.clock(fresh.session.id).recoveredFromRestart, false)
  assert.equal(fresh.runtime.status(fresh.session.id).recoveredFromRestart, false)
  assert.equal(fresh.runtime.command(invocation(fresh.agent, ' off')).kind, 'success')
  assert.equal(freshRun.recoveredFromRestart, false)
  assert.equal(fresh.runtime.status(fresh.session.id).recoveredFromRestart, false)

  const running = runtimeHarness(t, { agentAbsent: true })
  makePersistedRunSnapshot(running)
  running.goals.currentGoal = makeRestoreGoal()
  const runningController = makeRestoreController(running)
  await running.runtime.restoreSuspended(runningController)
  const restoredRunning = running.runtime.runs.get(running.session.id)
  assert.equal(restoredRunning.recoveredFromRestart, true)
  assert.equal(running.runtime.clock(running.session.id).recoveredFromRestart, true)
  assert.equal(running.runtime.status(running.session.id).recoveredFromRestart, true)
  assert.equal(running.runtime.command(invocation(running.agent, ' pause')).kind, 'success')
  assert.equal(restoredRunning.recoveredFromRestart, true)
  assert.equal(running.runtime.status(running.session.id).recoveredFromRestart, true)
  assert.equal(running.runtime.command(invocation(running.agent, ' resume')).kind, 'success')
  assert.equal(running.runtime.clock(running.session.id).recoveredFromRestart, true)
  assert.equal(running.runtime.command(invocation(running.agent, ' off')).kind, 'success')
  assert.equal(restoredRunning.recoveredFromRestart, false)
  assert.equal(running.runtime.status(running.session.id).recoveredFromRestart, false)

  const armed = runtimeHarness(t, { agentAbsent: true })
  makePersistedRunSnapshot(armed, {
    status: 'armed',
    previousPhase: null,
    goalId: null,
    objective: null,
    checkpointText: null,
    checkpointUpdatedAt: null,
  })
  const armedController = makeRestoreController(armed)
  await armed.runtime.restoreSuspended(armedController)
  assert.equal(armed.runtime.runs.get(armed.session.id).recoveredFromRestart, true)
  assert.equal(armed.runtime.clock(armed.session.id).recoveredFromRestart, true)
  assert.equal(armed.runtime.status(armed.session.id).recoveredFromRestart, true)

  const paused = runtimeHarness(t, { agentAbsent: true })
  makePersistedRunSnapshot(paused, {
    status: 'paused',
    previousPhase: 'running',
    paused: true,
    pausedRemainingMs: 5_000,
  })
  paused.goals.currentGoal = makeRestoreGoal()
  const pausedController = makeRestoreController(paused)
  await paused.runtime.restoreSuspended(pausedController)
  const restoredPaused = paused.runtime.runs.get(paused.session.id)
  assert.equal(restoredPaused.recoveredFromRestart, true)
  assert.equal(restoredPaused.paused, true)
  assert.throws(() => paused.runtime.clock(paused.session.id), /active/i)
  assert.equal(paused.runtime.status(paused.session.id).recoveredFromRestart, true)
  assert.equal(paused.runtime.command(invocation(paused.agent, ' off')).kind, 'success')
  assert.equal(restoredPaused.recoveredFromRestart, false)
  assert.equal(paused.runtime.status(paused.session.id).recoveredFromRestart, false)
})

test('dispose while paused stores a suspended paused snapshot that restores without rearming', async (t) => {
  const first = setupRunning(t, { config: { defaultBudget: '1h' } })
  first.clock.advance(7_000)
  assert.equal(first.runtime.command(invocation(first.agent, ' pause')).kind, 'success')
  const root = first.runtime.store.root
  first.runtime.dispose()
  const suspended = first.runtime.store.readSnapshot(first.session.id)
  assert.equal(suspended.status, 'suspended')
  assert.equal(suspended.previousPhase, 'running')
  assert.equal(suspended.paused, true)
  assert.equal(suspended.pausedRemainingMs, HOUR - 7_000)

  const second = runtimeHarness(t, {
    config: { defaultBudget: '1h' },
    stateRoot: root,
    agentAbsent: true,
  })
  second.goals.currentGoal = first.goals.currentGoal
  const controller = makeRestoreController(second)
  await second.runtime.restoreSuspended(controller)
  assert.deepEqual(controller.calls, [first.session.id])
  assert.equal(second.goals.resumeCalls.length, 0)
  const restored = second.runtime.runs.get(first.session.id)
  assert.equal(restored.paused, true)
  assert.equal(restored.phase, 'running')
  assert.equal(restored.pausedRemainingMs, HOUR - 7_000)
  assert.equal(second.runtime.isActive(first.session.id), false)
  assert.equal(second.clock.activeTimers().length, 0)
  const snapshot = second.runtime.store.readSnapshot(first.session.id)
  assert.equal(snapshot.status, 'paused')
  assert.equal(snapshot.paused, true)
  assert.equal(snapshot.previousPhase, 'running')
})

test('terminal lifecycle finalizes the STATE.md status line', (t) => {
  const stopped = setupRunning(t)
  assert.equal(stopped.runtime.command(invocation(stopped.agent, ' off')).kind, 'success')
  assert.ok(
    fs.readFileSync(stopped.runtime.runs.get(stopped.session.id).statePath, 'utf8')
      .includes('- status: stopped'),
  )

  const expired = setupRunning(t, { config: { defaultBudget: '10s' } })
  const timer = expired.clock.nextTimer()
  expired.clock.advance(10 * SECOND)
  expired.clock.fireTimer(timer)
  assert.ok(
    fs.readFileSync(expired.runtime.runs.get(expired.session.id).statePath, 'utf8')
      .includes('- status: expired'),
  )

  const completed = setupRunning(t)
  completed.env.emit('goal/changed', {
    agent: completed.agent,
    change: { operation: 'complete', ref: { id: 'g1', revision: 2 } },
  })
  assert.ok(
    fs.readFileSync(completed.runtime.runs.get(completed.session.id).statePath, 'utf8')
      .includes('- status: complete'),
  )

  const failed = runtimeHarness(t, {
    createHook() {
      throw new Error('goal create failed for state test')
    },
  })
  enable(failed, ' on 1h')
  const failedRun = failed.runtime.runs.get(failed.session.id)
  const message = userMessage('state-failure-message', { rpcId: 'rpc-state-failure' })
  addCandidate(failed, message)
  commitUnfinishedTurn(failed, message)
  failed.queue.flush()
  assert.ok(fs.readFileSync(failedRun.statePath, 'utf8').includes('- status: stopped'))
})

test('wait sets resting, resolves on its timer, and cleans up timer and waiter state', async (t) => {
  const h = setupRunning(t, { config: { defaultBudget: '1h' } })
  const run = h.runtime.runs.get(h.session.id)
  const before = h.clock.activeTimers()
  const promise = h.runtime.wait(
    h.session.id,
    5,
    'poll build',
    new AbortController().signal,
  )
  assert.deepEqual(run.resting, {
    since: START_NOW,
    until: START_NOW + 5_000,
    reason: 'poll build',
  })
  assert.deepEqual(h.runtime.clock(h.session.id).resting, run.resting)
  const waitTimer = h.clock.activeTimers().find((timer) => !before.includes(timer))
  assert.equal(waitTimer.delay, 5_000)

  h.clock.advance(5_000)
  h.clock.fireTimer(waitTimer)
  const result = await promise
  assert.deepEqual(result, {
    waited: true,
    endedBy: 'timer',
    seconds: 5,
    reason: 'poll build',
  })
  assert.equal(run.resting, null)
  assert.equal(run.waiters.size, 0)
  assert.equal(h.runtime.clock(h.session.id).resting, null)
  assert.equal(h.clock.activeTimers().length, 1)
})

test('wait clamps to run.deadlineAt and resolves with endedBy deadline', async (t) => {
  const h = setupRunning(t, { config: { defaultBudget: '10s' } })
  const run = h.runtime.runs.get(h.session.id)
  const before = h.clock.activeTimers()
  const promise = h.runtime.wait(
    h.session.id,
    120,
    'wait past deadline',
    new AbortController().signal,
  )
  assert.deepEqual(run.resting, {
    since: START_NOW,
    until: START_NOW + 10 * SECOND,
    reason: 'wait past deadline',
  })
  const waitTimer = h.clock.activeTimers().find((timer) => !before.includes(timer))
  assert.equal(waitTimer.delay, 10 * SECOND)
  h.clock.advance(10 * SECOND)
  h.clock.fireTimer(waitTimer)
  assert.deepEqual(await promise, {
    waited: true,
    endedBy: 'deadline',
    seconds: 120,
    reason: 'wait past deadline',
  })
  assert.equal(run.resting, null)
  assert.equal(run.waiters.size, 0)
})

test('wait wakes on a real rpc user inbox message and ignores non-rpc or goal messages', async (t) => {
  const h = setupRunning(t)
  const run = h.runtime.runs.get(h.session.id)
  const promise = h.runtime.wait(
    h.session.id,
    60,
    'waiting for user',
    new AbortController().signal,
  )
  addCandidate(h, userMessage('no-rpc-wake', { rpcId: undefined }))
  addCandidate(h, userMessage('goal-rpc-wake', { kind: 'goal', rpcId: 'rpc-goal' }))
  assert.notEqual(run.resting, null)
  assert.equal(run.waiters.size, 1)

  addCandidate(h, userMessage('user-rpc-wake', { rpcId: 'rpc-wake' }))
  assert.deepEqual(await promise, {
    waited: true,
    endedBy: 'user',
    seconds: 60,
    reason: 'waiting for user',
  })
  assert.equal(run.resting, null)
  assert.equal(run.waiters.size, 0)
  assert.equal(h.clock.activeTimers().length, 1)
})

test('wait immediately returns waited:false for a user message inserted before Resting, then sleeps after claim', async (t) => {
  const h = setupRunning(t)
  const run = h.runtime.runs.get(h.session.id)
  assert.equal(run.resting, null)
  const message = userMessage('pre-wait-user', { rpcId: 'rpc-pre-wait' })
  addCandidate(h, message)
  assert.equal(run.pendingUserIds.has('pre-wait-user'), true)
  const baselineTimers = h.clock.activeTimers().length

  const immediate = await h.runtime.wait(
    h.session.id,
    30,
    'before wait',
    new AbortController().signal,
  )
  assert.deepEqual(immediate, {
    waited: false,
    endedBy: 'user',
    seconds: 30,
    reason: 'before wait',
  })
  assert.equal(run.resting, null)
  assert.equal(run.waiters.size, 0)
  assert.equal(h.clock.activeTimers().length, baselineTimers)

  h.env.emit('agent/inbox/claimed', { agent: h.agent, message })
  assert.equal(run.pendingUserIds.size, 0)
  const before = h.clock.activeTimers()
  const sleeping = h.runtime.wait(
    h.session.id,
    30,
    'after claim',
    new AbortController().signal,
  )
  assert.notEqual(run.resting, null)
  assert.equal(run.resting.reason, 'after claim')
  const waitTimer = h.clock.activeTimers().find((timer) => !before.includes(timer))
  assert.ok(waitTimer)
  h.clock.advance(30_000)
  h.clock.fireTimer(waitTimer)
  assert.deepEqual(await sleeping, {
    waited: true,
    endedBy: 'timer',
    seconds: 30,
    reason: 'after claim',
  })
  assert.equal(run.resting, null)
})

test('wait scans live agent inbox queues for untracked rpc user messages and ignores non-rpc messages', async (t) => {
  const h = setupRunning(t)
  const run = h.runtime.runs.get(h.session.id)
  const signal = new AbortController().signal

  const nextStepMessage = userMessage('queued-next-step', { rpcId: 'rpc-next-step' })
  h.agent.inbox.nextStep.push(nextStepMessage)
  const baselineTimers = h.clock.activeTimers().length
  assert.deepEqual(
    await h.runtime.wait(h.session.id, 30, 'queued step', signal),
    { waited: false, endedBy: 'user', seconds: 30, reason: 'queued step' },
  )
  assert.equal(run.resting, null)
  assert.equal(run.waiters.size, 0)
  assert.equal(h.clock.activeTimers().length, baselineTimers)
  assert.equal(run.pendingUserIds.has('queued-next-step'), true)
  h.agent.inbox.nextStep.length = 0
  h.env.emit('agent/inbox/claimed', { agent: h.agent, message: nextStepMessage })
  assert.equal(run.pendingUserIds.size, 0)

  const nextTurnMessage = userMessage('queued-next-turn', { rpcId: 'rpc-next-turn' })
  h.agent.inbox.nextTurn.push(nextTurnMessage)
  assert.deepEqual(
    await h.runtime.wait(h.session.id, 15, 'queued turn', signal),
    { waited: false, endedBy: 'user', seconds: 15, reason: 'queued turn' },
  )
  assert.equal(run.pendingUserIds.has('queued-next-turn'), true)
  h.agent.inbox.nextTurn.length = 0
  h.env.emit('agent/inbox/discarded', { agent: h.agent, message: nextTurnMessage })
  assert.equal(run.pendingUserIds.size, 0)

  h.agent.inbox.nextStep.push(userMessage('queued-no-rpc', { rpcId: undefined }))
  const before = h.clock.activeTimers()
  const sleeping = h.runtime.wait(h.session.id, 5, 'non-rpc sleep', signal)
  assert.notEqual(run.resting, null)
  const waitTimer = h.clock.activeTimers().find((timer) => !before.includes(timer))
  assert.ok(waitTimer)
  h.clock.advance(5_000)
  h.clock.fireTimer(waitTimer)
  assert.deepEqual(await sleeping, {
    waited: true,
    endedBy: 'timer',
    seconds: 5,
    reason: 'non-rpc sleep',
  })
  h.agent.inbox.nextStep.length = 0
})

test('discarded and consumed user messages no longer short-circuit wait', async (t) => {
  const h = setupRunning(t)
  const run = h.runtime.runs.get(h.session.id)
  const signal = new AbortController().signal
  const discarded = userMessage('discarded-before-wait', { rpcId: 'rpc-discarded' })
  addCandidate(h, discarded)
  assert.equal(run.pendingUserIds.has('discarded-before-wait'), true)
  h.env.emit('agent/inbox/discarded', { agent: h.agent, message: discarded })
  assert.equal(run.pendingUserIds.size, 0)

  const before = h.clock.activeTimers()
  const sleeping = h.runtime.wait(h.session.id, 5, 'after discard', signal)
  assert.notEqual(run.resting, null)
  const timer = h.clock.activeTimers().find((candidate) => !before.includes(candidate))
  assert.ok(timer)
  h.clock.advance(5_000)
  h.clock.fireTimer(timer)
  assert.deepEqual(await sleeping, {
    waited: true,
    endedBy: 'timer',
    seconds: 5,
    reason: 'after discard',
  })

  const consumed = userMessage('event-consumed', { rpcId: 'rpc-event-consumed' })
  addCandidate(h, consumed)
  assert.equal(run.pendingUserIds.has('event-consumed'), true)
  commitUnfinishedTurn(h, consumed)
  assert.equal(run.pendingUserIds.has('event-consumed'), false)
  assert.equal(run.resting, null)
})

test('a user inbox insertion during Resting still wakes sleeping waiters and records the pending id', async (t) => {
  const h = setupRunning(t)
  const run = h.runtime.runs.get(h.session.id)
  const waiting = h.runtime.wait(
    h.session.id,
    60,
    'sleeping',
    new AbortController().signal,
  )
  assert.notEqual(run.resting, null)
  assert.equal(run.waiters.size, 1)
  const message = userMessage('late-user', { rpcId: 'rpc-late' })
  addCandidate(h, message)
  assert.equal(run.pendingUserIds.has('late-user'), true)
  assert.deepEqual(await waiting, {
    waited: true,
    endedBy: 'user',
    seconds: 60,
    reason: 'sleeping',
  })
  assert.equal(run.resting, null)
  assert.equal(run.waiters.size, 0)
  assert.equal(run.pendingUserIds.has('late-user'), true)
  h.env.emit('agent/inbox/claimed', { agent: h.agent, message })
  assert.equal(run.pendingUserIds.size, 0)
})

test('wait rejects AbortError on abort and cleans up before or during rest', async (t) => {
  const h = setupRunning(t)
  const run = h.runtime.runs.get(h.session.id)
  const baselineTimers = h.clock.activeTimers().length
  const preAborted = new AbortController()
  preAborted.abort()
  await assert.rejects(
    h.runtime.wait(h.session.id, 5, 'pre-aborted', preAborted.signal),
    (error) => error?.name === 'AbortError',
  )
  assert.equal(run.resting, null)
  assert.equal(run.waiters.size, 0)
  assert.equal(h.clock.activeTimers().length, baselineTimers)

  const before = h.clock.activeTimers()
  const controller = new AbortController()
  const promise = h.runtime.wait(h.session.id, 30, 'abort me', controller.signal)
  const waitTimer = h.clock.activeTimers().find((timer) => !before.includes(timer))
  controller.abort()
  await assert.rejects(promise, (error) => error?.name === 'AbortError')
  assert.equal(run.resting, null)
  assert.equal(run.waiters.size, 0)
  assert.equal(waitTimer.cleared, true)
  assert.equal(h.clock.activeTimers().length, baselineTimers)
})

test('wait validation rejects invalid seconds or inactive sessions without state leaks', async (t) => {
  const h = setupRunning(t)
  const run = h.runtime.runs.get(h.session.id)
  const baselineTimers = h.clock.activeTimers().length
  for (const bad of [0, -1, 1.5, 86_401, '5', NaN, Infinity, undefined]) {
    await assert.rejects(
      h.runtime.wait(h.session.id, bad, 'bad seconds', new AbortController().signal),
      /seconds/i,
    )
  }
  assert.equal(run.resting, null)
  assert.equal(run.waiters.size, 0)
  assert.equal(h.clock.activeTimers().length, baselineTimers)

  h.runtime.command(invocation(h.agent, ' off'))
  await assert.rejects(
    h.runtime.wait(h.session.id, 5, 'too late', new AbortController().signal),
    /active/i,
  )
})

test('stop, expire, owner termination, failure, and dispose wake all waiters with endedBy', async (t) => {
  const stopped = setupRunning(t)
  const stopRun = stopped.runtime.runs.get(stopped.session.id)
  const stopBefore = stopped.clock.activeTimers()
  const stopWait = stopped.runtime.wait(
    stopped.session.id,
    60,
    'stop wait',
    new AbortController().signal,
  )
  const stopTimer = stopped.clock.activeTimers().find((timer) => !stopBefore.includes(timer))
  assert.equal(stopped.runtime.command(invocation(stopped.agent, ' off')).kind, 'success')
  assert.deepEqual(await stopWait, {
    waited: true,
    endedBy: 'stopped',
    seconds: 60,
    reason: 'stop wait',
  })
  assert.equal(stopTimer.cleared, true)
  assert.equal(stopRun.resting, null)
  assert.equal(stopRun.waiters.size, 0)

  const expired = setupRunning(t, { config: { defaultBudget: '10s' } })
  const expireRun = expired.runtime.runs.get(expired.session.id)
  const expireTimer = expired.clock.nextTimer()
  const expireBefore = expired.clock.activeTimers()
  const expireWait = expired.runtime.wait(
    expired.session.id,
    60,
    'expire wait',
    new AbortController().signal,
  )
  const expireWaitTimer = expired.clock.activeTimers().find(
    (timer) => !expireBefore.includes(timer),
  )
  expired.clock.advance(10 * SECOND)
  expired.clock.fireTimer(expireTimer)
  assert.deepEqual(await expireWait, {
    waited: true,
    endedBy: 'expired',
    seconds: 60,
    reason: 'expire wait',
  })
  assert.equal(expireWaitTimer.cleared, true)
  assert.equal(expireRun.waiters.size, 0)

  const completed = setupRunning(t)
  const completeRun = completed.runtime.runs.get(completed.session.id)
  const completeWait = completed.runtime.wait(
    completed.session.id,
    60,
    'complete wait',
    new AbortController().signal,
  )
  completed.env.emit('goal/changed', {
    agent: completed.agent,
    change: { operation: 'complete', ref: { id: 'g1', revision: 2 } },
  })
  assert.deepEqual(await completeWait, {
    waited: true,
    endedBy: 'complete',
    seconds: 60,
    reason: 'complete wait',
  })
  assert.equal(completeRun.waiters.size, 0)

  const failed = setupRunning(t)
  const failedRun = failed.runtime.runs.get(failed.session.id)
  const failedWait = failed.runtime.wait(
    failed.session.id,
    60,
    'fail wait',
    new AbortController().signal,
  )
  failed.runtime._failRun(failedRun, 'forced failure for waiter')
  assert.deepEqual(await failedWait, {
    waited: true,
    endedBy: 'stopped',
    seconds: 60,
    reason: 'fail wait',
  })
  assert.equal(failedRun.waiters.size, 0)

  const disposed = setupRunning(t)
  const disposeRun = disposed.runtime.runs.get(disposed.session.id)
  const disposeBefore = disposed.clock.activeTimers()
  const disposeWait = disposed.runtime.wait(
    disposed.session.id,
    60,
    'dispose wait',
    new AbortController().signal,
  )
  const disposeTimer = disposed.clock.activeTimers().find(
    (timer) => !disposeBefore.includes(timer),
  )
  disposed.runtime.dispose()
  assert.deepEqual(await disposeWait, {
    waited: true,
    endedBy: 'disposed',
    seconds: 60,
    reason: 'dispose wait',
  })
  assert.equal(disposeTimer.cleared, true)
  assert.equal(disposeRun.resting, null)
  assert.equal(disposeRun.waiters.size, 0)
  assert.ok(fs.readFileSync(disposeRun.statePath, 'utf8').includes('- status: suspended'))
})

test('multiple waiters coexist, clock tracks the earliest, and each timer cleans up independently', async (t) => {
  const h = setupRunning(t)
  const run = h.runtime.runs.get(h.session.id)
  const before = h.clock.activeTimers()
  const first = h.runtime.wait(
    h.session.id,
    5,
    'first waiter',
    new AbortController().signal,
  )
  const second = h.runtime.wait(
    h.session.id,
    10,
    'second waiter',
    new AbortController().signal,
  )
  assert.equal(run.waiters.size, 2)
  assert.deepEqual(run.resting, {
    since: START_NOW,
    until: START_NOW + 5_000,
    reason: 'first waiter',
  })
  const added = h.clock.activeTimers().filter((timer) => !before.includes(timer))
  const timer5 = added.find((timer) => timer.delay === 5_000)
  const timer10 = added.find((timer) => timer.delay === 10_000)
  assert.ok(timer5)
  assert.ok(timer10)

  h.clock.advance(5_000)
  h.clock.fireTimer(timer5)
  assert.deepEqual(await first, {
    waited: true,
    endedBy: 'timer',
    seconds: 5,
    reason: 'first waiter',
  })
  assert.equal(run.waiters.size, 1)
  assert.deepEqual(run.resting, {
    since: START_NOW,
    until: START_NOW + 10_000,
    reason: 'second waiter',
  })

  h.clock.advance(5_000)
  h.clock.fireTimer(timer10)
  assert.deepEqual(await second, {
    waited: true,
    endedBy: 'timer',
    seconds: 10,
    reason: 'second waiter',
  })
  assert.equal(run.resting, null)
  assert.equal(run.waiters.size, 0)
  assert.equal(h.clock.activeTimers().length, 1)
})

function applyPlugin(t, config = {}, envOptions = {}) {
  const env = createEnv(envOptions)
  const autoRoot = config.stateRoot === undefined ? makeTempStateRoot() : undefined
  const baseConfig = { autoResumeAfterRestart: true, wrapUpBefore: '0s', ...config }
  const effectiveConfig = autoRoot === undefined
    ? baseConfig
    : { ...baseConfig, stateRoot: autoRoot }
  t.after(async () => {
    const disposers = [...env.effectDisposers].reverse()
    env.effectDisposers.length = 0
    for (const disposer of disposers) {
      try {
        await disposer()
      } catch {
        // Cleanup failures are diagnosed by the plugin's own tests.
      }
    }
    if (autoRoot !== undefined) fs.rmSync(autoRoot, { recursive: true, force: true })
  })
  indexPlugin.apply(env.ctx, effectiveConfig)
  return env
}

test('index exports the required inject list and apply registers command, projection, prompt, and tools', (t) => {
  assert.deepEqual(indexPlugin.inject, [
    'commands',
    'systemPrompt',
    'goals',
    'agents',
    'sessionProjections',
    'tools',
    'llm',
  ])
  assert.equal(typeof indexPlugin.apply, 'function')

  const env = applyPlugin(t)
  assert.equal(env.registrations.commands.length, 1)
  const command = env.registrations.commands[0]
  assert.equal(command.name, 'longturn')
  assert.equal(
    command.description,
    'LongTurn: on [duration|auto] [text], off, pause, resume, wake, budget <duration|auto>, drop <id>, cleanup [days], status',
  )
  assert.notEqual(command.recordInput, false)
  assert.equal(typeof command.handler, 'function')

  assert.equal(env.registrations.projections.length, 1)
  const registeredProjection = env.registrations.projections[0]
  assert.notEqual(registeredProjection, persistentModeProjection)
  assert.equal(registeredProjection.key, 'longTurn')
  assert.equal(registeredProjection.stateVersion, 3)
  let projectionState = registeredProjection.init({}, 0)
  projectionState = registeredProjection.apply(
    projectionState,
    commandRun({ commandId: 'factory-on', args: ' on' }, 1_000),
  )
  projectionState = registeredProjection.apply(
    projectionState,
    commandDone('factory-on', 'success', {}, 1_000),
  )
  assert.equal(projectionState.view.budgetMs, 24 * HOUR)

  assert.equal(env.registrations.sections.length, 1)
  const section = env.registrations.sections[0]
  assert.equal(section.name, 'longturn:policy')
  assert.equal(section.order, 700)
  assert.equal(section.interpolate, false)
  assert.equal(typeof section.text, 'function')

  assert.deepEqual(
    env.registrations.tools.map((tool) => tool.name),
    [
      'longturn_clock',
      'longturn_checkpoint',
      'longturn_wait',
      'longturn_watch_file',
      'longturn_finish',
    ],
  )
  for (const tool of env.registrations.tools) {
    assert.equal(tool.host, 'independent')
    assert.equal(typeof tool.execute, 'function')
    assert.equal(typeof tool.output.render, 'function')
  }

  assert.equal(env.registrations.context.name, 'longturn:time')
  assert.equal(env.registrations.context.required, true)
  assert.equal(env.effectDisposers.length, 9)
  for (const disposer of env.effectDisposers) {
    assert.equal(typeof disposer, 'function')
    assert.equal(typeof disposer.then, 'undefined')
  }
})

test('index registers the owner HTTP control route and silent controls leave the session log untouched', async (t) => {
  const env = applyPlugin(t, { defaultBudget: '30m' }, { webServer: true })
  assert.equal(env.routes.length, 1)
  const route = env.routes[0]
  assert.equal(route.kind, 'exact')
  assert.equal(route.auth, 'required')
  assert.equal(route.path, '/longturn/control')
  const owner = { principal: { kind: 'owner' } }
  const response = () => ({
    status: null,
    headers: {},
    body: '',
    writableEnded: false,
    destroyed: false,
    setHeader(name, value) { this.headers[name] = value },
    writeHead(status, headers = {}) { this.status = status; Object.assign(this.headers, headers) },
    end(chunk = '') { this.body += String(chunk); this.writableEnded = true },
  })
  const post = {
    method: 'POST',
    url: '/longturn/control',
    headers: { 'content-type': 'application/json' },
    async *[Symbol.asyncIterator]() {
      yield Buffer.from(JSON.stringify({ sessionId: env.sessionId, action: 'on', budget: '30m' }))
    },
  }
  const armed = response()
  await route.handler(post, armed, owner)
  assert.equal(armed.status, 200)
  const armedBody = JSON.parse(armed.body)
  assert.equal(armedBody.ok, true)
  assert.equal(armedBody.result.kind, 'success')
  assert.equal(armedBody.mode.active, true)
  assert.equal(armedBody.mode.paused, false)
  assert.equal(armedBody.mode.budgetMs, 30 * 60 * 1000)
  assert.deepEqual(env.sessionLog, [], 'silent UI controls must not append command/run or command/done')
  assert.equal(env.projectionView.active, false, 'the log-only projection stays untouched until manual slash commands are used')

  const get = {
    method: 'GET',
    url: `/longturn/control?sessionId=${env.sessionId}`,
    headers: {},
    async *[Symbol.asyncIterator]() {},
  }
  const state = response()
  await route.handler(get, state, owner)
  assert.equal(state.status, 200)
  const stateBody = JSON.parse(state.body)
  assert.deepEqual(stateBody.mode, armedBody.mode)
  assert.deepEqual(env.sessionLog, [])
})

test('index registers the projection factory with the runtime default budget', (t) => {
  const env = applyPlugin(t, { defaultBudget: '45m' })
  const projection = env.registrations.projections[0]
  let state = projection.init({}, 0)
  state = projection.apply(
    state,
    commandRun({ commandId: 'custom-default-on', args: ' on' }, 1_000),
  )
  state = projection.apply(
    state,
    commandDone('custom-default-on', 'success', {}, 1_000),
  )
  const budgetMs = 45 * 60 * 1_000
  assert.equal(state.view.budgetMs, budgetMs)
  assert.equal(state.view.deadlineAt, 1_000 + budgetMs)
  assert.equal(state.view.startedAt, 1_000)
})

test('index prompt reflects runtime wrap-up status', async (t) => {
  const env = applyPlugin(t, {
    defaultBudget: '5m',
    wrapUpBefore: '5m',
  })
  const command = env.registrations.commands[0]
  const section = env.registrations.sections[0]
  const enabled = await command.handler(invocation(env.agent, ' on'))
  assert.equal(enabled.kind, 'success')
  const text = section.text({ session: env.session })
  assert.ok(text.includes('Wrap-up window'))
  assert.equal(text.includes('Plan the next steps against the remaining budget'), false)
  await command.handler(invocation(env.agent, ' off'))
})

test('index prompt is empty off-session and off-mode, then includes LongTurn and budget after on', async (t) => {
  const env = applyPlugin(t, {
    defaultBudget: '30s',
    defaultMaxGoalRounds: 17,
  })
  const command = env.registrations.commands[0]
  const section = env.registrations.sections[0]

  assert.equal(section.text({ session: env.session }), '')
  assert.equal(section.text({}), '')
  assert.equal(section.text(undefined), '')

  const on = await command.handler(invocation(env.agent, ' on'))
  assert.equal(on.kind, 'success')
  const activeText = section.text({ session: env.session })
  assert.match(activeText, /LongTurn/)
  assert.match(activeText, /Remaining budget: .+\. Rounds left: 17\./)
  assert.ok(activeText.includes('emulated orchestration'))
  assert.equal(activeText.includes('## Recovery after restart'), false)
  assert.equal(section.text({}), '')
  assert.equal(section.text({ session: { id: 'other-session' } }), '')

  const off = await command.handler(invocation(env.agent, ' off'))
  assert.deepEqual(off, { kind: 'success', text: 'LongTurn stopped.' })
  assert.equal(section.text({ session: env.session }), '')
})

test('index prompt stays active through the first user turn and clears when the goal completes', async (t) => {
  const env = applyPlugin(t, {
    defaultBudget: '1h',
    defaultMaxGoalRounds: 5,
  })
  const command = env.registrations.commands[0]
  const section = env.registrations.sections[0]
  await command.handler(invocation(env.agent, ' on'))
  const armedText = section.text({ session: env.session })
  assert.match(armedText, /Remaining budget: .+\. Rounds left: 5\./)

  const message = userMessage('index-message', {
    rpcId: 'index-rpc',
    content: [{ type: 'text', text: 'Index integration task' }],
  })
  env.emit('agent/inbox/inserted', { agent: env.agent, message })
  const messageEvent = sessionEvent(message)
  env.appendEvent(messageEvent)
  env.emit('session/event', env.session, messageEvent)
  assert.equal(env.goals.createCalls.length, 0)
  env.emit('session/event', env.session, turnEndSessionEvent())
  assert.match(section.text({ session: env.session }), /LongTurn/)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(env.goals.createCalls.length, 1)
  assert.equal(env.goals.createCalls[0].request.objective, 'Index integration task')

  env.emit('goal/changed', {
    agent: env.agent,
    change: {
      operation: 'complete',
      ref: { id: 'g1', revision: 2 },
      goal: { ...env.goals.currentGoal, revision: 2, phase: 'complete' },
    },
  })
  assert.equal(section.text({ session: env.session }), '')
})

test('index prompt reads live goal round progress through runtime.roundsLeft', async (t) => {
  const env = applyPlugin(t, {
    defaultBudget: '1h',
    defaultMaxGoalRounds: 9,
  })
  const command = env.registrations.commands[0]
  const section = env.registrations.sections[0]
  await command.handler(invocation(env.agent, ' on'))
  assert.match(section.text({ session: env.session }), /Rounds left: 9\./)

  const message = userMessage('index-rounds-message', {
    rpcId: 'index-rounds-rpc',
    content: [{ type: 'text', text: 'Rounds prompt task' }],
  })
  env.emit('agent/inbox/inserted', { agent: env.agent, message })
  const messageEvent = sessionEvent(message)
  env.appendEvent(messageEvent)
  env.emit('session/event', env.session, messageEvent)
  assert.equal(env.goals.createCalls.length, 0)
  env.emit('session/event', env.session, turnEndSessionEvent())
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(env.goals.createCalls.length, 1)
  assert.match(section.text({ session: env.session }), /Rounds left: 9\./)

  env.goals.currentGoal = { ...env.goals.currentGoal, roundsStarted: 4 }
  assert.match(section.text({ session: env.session }), /Rounds left: 5\./)
  env.goals.currentGoal = { ...env.goals.currentGoal, roundsStarted: 9 }
  assert.match(section.text({ session: env.session }), /Rounds left: 0\./)
  env.goals.currentGoal = { ...env.goals.currentGoal, roundsStarted: 12 }
  assert.match(section.text({ session: env.session }), /Rounds left: 0\./)
})

test('index prompt clears and projection turns Off when the driver disarms the live goal', async (t) => {
  const env = applyPlugin(t, {
    defaultBudget: '1h',
    defaultMaxGoalRounds: 5,
  })
  const section = env.registrations.sections[0]
  const signal = new AbortController().signal
  const enabled = await env.ctx.commands.execute(
    env.agent,
    '/longturn on',
    [],
    signal,
  )
  assert.equal(enabled?.result?.kind, 'success')
  assert.equal(env.projectionView.active, true)

  const message = userMessage('index-disarm-message', {
    rpcId: 'index-disarm-rpc',
    content: [{ type: 'text', text: 'Driver disarm task' }],
  })
  env.emit('agent/inbox/inserted', { agent: env.agent, message })
  const messageEvent = sessionEvent(message)
  env.appendEvent(messageEvent)
  env.emit('session/event', env.session, messageEvent)
  assert.equal(env.goals.createCalls.length, 0)
  env.emit('session/event', env.session, turnEndSessionEvent())
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(env.goals.createCalls.length, 1)
  assert.equal(env.projectionState.ownedGoalId, 'g1')
  assert.match(section.text({ session: env.session }), /LongTurn/)

  env.goals.disarm(env.agent)
  assert.equal(section.text({ session: env.session }), '')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(env.projectionView.active, false)
  assert.equal(env.projectionState.ownedGoalId, null)
})

test('index tools operate on the active runtime, inject checkpoints into prompt, and stop working when off', async (t) => {
  const env = applyPlugin(t, {
    defaultBudget: '1h',
    defaultMaxGoalRounds: 5,
  })
  const tools = Object.fromEntries(
    env.registrations.tools.map((tool) => [tool.name, tool]),
  )
  const signal = new AbortController().signal
  const enabled = await env.ctx.commands.execute(
    env.agent,
    '/longturn on',
    [],
    signal,
  )
  assert.equal(enabled?.result?.kind, 'success')

  const clockValue = await tools.longturn_clock.execute(
    {},
    { agent: env.agent, signal },
  )
  assert.equal(clockValue.phase, 'armed')
  assert.equal(clockValue.goalId, null)
  assert.equal(clockValue.roundsLeft, 5)
  assert.equal(clockValue.resting, null)
  assert.equal(typeof clockValue.statePath, 'string')
  assert.equal(env.registrations.sections[0].text({ session: env.session })
    .includes('## Saved progress checkpoint'), false)

  const checkpointValue = await tools.longturn_checkpoint.execute(
    { summary: '  tool checkpoint  ' },
    { agent: env.agent, signal },
  )
  assert.equal(checkpointValue.saved, true)
  assert.equal(typeof checkpointValue.checkpointUpdatedAt, 'number')
  const prompt = env.registrations.sections[0].text({ session: env.session })
  assert.ok(prompt.includes('## Saved progress checkpoint'))
  assert.ok(prompt.includes('tool checkpoint'))
  const persisted = fs.readFileSync(clockValue.statePath, 'utf8')
  assert.ok(persisted.includes('tool checkpoint'))
  assert.ok(persisted.includes('- status: armed'))

  const controller = new AbortController()
  const waiting = tools.longturn_wait.execute(
    { seconds: 30, reason: '  tool rest  ' },
    { agent: env.agent, signal: controller.signal },
  )
  const restingClock = await tools.longturn_clock.execute(
    {},
    { agent: env.agent, signal },
  )
  assert.equal(restingClock.resting.reason, 'tool rest')
  assert.equal(restingClock.resting.until - restingClock.resting.since, 30_000)
  controller.abort()
  await assert.rejects(waiting, (error) => error?.name === 'AbortError')
  assert.equal(
    (await tools.longturn_clock.execute({}, { agent: env.agent, signal })).resting,
    null,
  )

  const off = await env.ctx.commands.execute(
    env.agent,
    '/longturn off',
    [],
    signal,
  )
  assert.equal(off?.result?.kind, 'success')
  await assert.rejects(
    tools.longturn_clock.execute({}, { agent: env.agent, signal }),
    /active/i,
  )
  await assert.rejects(
    tools.longturn_checkpoint.execute(
      { summary: 'too late' },
      { agent: env.agent, signal },
    ),
    /active/i,
  )
  await assert.rejects(
    tools.longturn_wait.execute(
      { seconds: 1, reason: 'too late' },
      { agent: env.agent, signal },
    ),
    /active/i,
  )
  assert.ok(
    fs.readFileSync(clockValue.statePath, 'utf8').includes('- status: stopped'),
  )
})

test('index automatically restores suspended snapshots when ctx.get provides sessionController', async (t) => {
  const root = makeTempStateRoot()
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const store = new RunStore({ root })
  const now = Date.now()
  const seeded = {
    sessionId: SESSION_ID,
    status: 'suspended',
    previousPhase: 'armed',
    budgetMs: HOUR,
    startedAt: now,
    deadlineAt: now + HOUR,
    goalId: null,
    objective: null,
    checkpointText: 'restored checkpoint',
    checkpointUpdatedAt: now - 500,
    statePath: store.statePath(SESSION_ID),
    updatedAt: now - 500,
  }
  store.saveSnapshot(SESSION_ID, seeded)
  const controller = {
    calls: [],
    async resolveAgent(sessionId) {
      this.calls.push(sessionId)
      return { agent: { id: sessionId } }
    },
  }
  const env = applyPlugin(
    t,
    { stateRoot: root, defaultBudget: '1h' },
    {
      ctxGet(name) {
        return name === 'sessionController' ? controller : undefined
      },
    },
  )
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(controller.calls, [SESSION_ID])
  assert.equal(store.readSnapshot(SESSION_ID).status, 'armed')
  const prompt = env.registrations.sections[0].text({ session: env.session })
  assert.ok(prompt.includes('# LongTurn'))
  assert.ok(prompt.includes('## Saved progress checkpoint'))
  assert.ok(prompt.includes('restored checkpoint'))
  assert.ok(prompt.includes('emulated orchestration'))
  assert.ok(prompt.includes('## Recovery after restart'))
  assert.ok(prompt.includes('list_agents'))
  assert.ok(prompt.includes('team_task_list'))

  const disposers = [...env.effectDisposers].reverse()
  env.effectDisposers.length = 0
  for (const disposer of disposers) await disposer()
  assert.equal(store.readSnapshot(SESSION_ID).status, 'suspended')
  assert.equal(store.readSnapshot(SESSION_ID).previousPhase, 'armed')
})

test('index waits for an optional injected sessionController and never restores after cleanup', async (t) => {
  const root = makeTempStateRoot()
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const store = new RunStore({ root })
  const now = Date.now()
  const seeded = {
    sessionId: SESSION_ID,
    status: 'suspended',
    previousPhase: 'armed',
    budgetMs: HOUR,
    startedAt: now,
    deadlineAt: now + HOUR,
    goalId: null,
    objective: null,
    checkpointText: 'late restored checkpoint',
    checkpointUpdatedAt: now - 100,
    statePath: store.statePath(SESSION_ID),
    updatedAt: now - 100,
  }
  store.saveSnapshot(SESSION_ID, seeded)
  const injectCalls = []
  let injectedCallback
  let injectDisposeCount = 0
  const env = applyPlugin(
    t,
    { stateRoot: root },
    {
      ctxInject(dependencies, callback) {
        injectCalls.push(dependencies)
        injectedCallback = callback
        return {
          dispose() {
            injectDisposeCount += 1
          },
        }
      },
    },
  )
  assert.deepEqual(injectCalls, [['webServer'], ['sessionController']])
  assert.equal(typeof injectedCallback, 'function')
  assert.equal(store.readSnapshot(SESSION_ID).status, 'suspended')

  const controller = {
    calls: [],
    async resolveAgent(sessionId) {
      this.calls.push(sessionId)
      return { agent: { id: sessionId } }
    },
  }
  injectedCallback({ sessionController: controller })
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(controller.calls, [SESSION_ID])
  assert.equal(store.readSnapshot(SESSION_ID).status, 'armed')
  assert.ok(
    env.registrations.sections[0].text({ session: env.session })
      .includes('late restored checkpoint'),
  )

  const disposers = [...env.effectDisposers].reverse()
  env.effectDisposers.length = 0
  for (const disposer of disposers) await disposer()
  assert.equal(store.readSnapshot(SESSION_ID).status, 'suspended')
  assert.equal(injectDisposeCount, 2)

  const lateController = {
    calls: [],
    async resolveAgent(sessionId) {
      this.calls.push(sessionId)
      return { agent: { id: sessionId } }
    },
  }
  injectedCallback({ sessionController: lateController })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(lateController.calls.length, 0)
  assert.equal(store.readSnapshot(SESSION_ID).status, 'suspended')
})

test('projection registration rejections are caught and logged without failing plugin apply', async (t) => {
  const env = applyPlugin(t, {}, {
    registerProjection() {
      return Promise.reject(new Error('projection registration exploded'))
    },
  })
  await new Promise((resolve) => setImmediate(resolve))
  assert.match(warningText(env), /projection registration exploded/)
  assert.equal(env.registrations.commands.length, 1)
  assert.equal(env.registrations.sections.length, 1)
})

test('synchronous projection registration errors are caught and other registrations still apply', (t) => {
  let env
  assert.doesNotThrow(() => {
    env = applyPlugin(t, {}, {
      registerProjection() {
        throw new Error('synchronous projection explosion')
      },
    })
  })
  assert.match(warningText(env), /synchronous projection explosion/)
  assert.equal(env.registrations.commands.length, 1)
  assert.equal(env.registrations.sections.length, 1)
})

test('disposing the plugin effects removes command and prompt and disposes the runtime', async (t) => {
  const env = applyPlugin(t, { defaultBudget: '1h' })
  const command = env.registrations.commands[0]
  const section = env.registrations.sections[0]
  await command.handler(invocation(env.agent, ' on'))
  assert.match(section.text({ session: env.session }), /LongTurn/)
  assert.equal(env.handlers.get('longturn/active')(env.session.id), true)
  assert.equal(env.handlers.get('longturn/active')('other-session'), false)

  const disposers = [...env.effectDisposers].reverse()
  env.effectDisposers.length = 0
  for (const disposer of disposers) await disposer()

  assert.equal(env.disposeCounts.command, 1)
  assert.equal(env.disposeCounts.section, 1)
  assert.equal(env.disposeCounts.tools, 5)
  assert.equal(env.handlers.size, 0)
  assert.equal(section.text({ session: env.session }), '')
  const afterDispose = await command.handler(invocation(env.agent, ' status'))
  assert.deepEqual(afterDispose, {
    kind: 'error',
    text: 'LongTurn runtime is disposed',
  })
})

function createSubagentRecoveryServices(children, options = {}) {
  const calls = {
    list: [],
    observe: [],
    send: [],
    observationDisposed: [],
  }
  const subagents = {
    async listDescendants(rootId, signal) {
      calls.list.push({ rootId, signal })
      if (options.listHook) return options.listHook({ rootId, signal, calls })
      return children
    },
    async sendMessage(sender, target, content, sendOptions) {
      calls.send.push({ sender, target, content, options: sendOptions })
      if (options.sendHook) {
        return options.sendHook({ sender, target, content, sendOptions, calls })
      }
      return `message-${target}`
    },
  }
  const sessionQuery = {
    async observeSession(id, observeOptions = {}) {
      calls.observe.push({ id, signal: observeOptions.signal })
      if (options.observeHook) {
        return options.observeHook(id, observeOptions, calls)
      }
      const spec = options.observations?.[id] ?? {}
      const persistedEventCount = spec.persistedEventCount ?? 0
      const events = spec.events ?? Array.from(
        { length: persistedEventCount },
        (_, index) => ({ type: 'synthetic', seq: index }),
      )
      return {
        persistedEventCount,
        events,
        projections: {
          values: {
            subagentTiming: {
              lastTurnCompleted: spec.lastTurnCompleted,
            },
          },
        },
        [Symbol.dispose]() {
          calls.observationDisposed.push(id)
        },
      }
    },
  }
  return { calls, subagents, sessionQuery }
}

function ctxGetWithServices(services) {
  return (name) => {
    if (name === 'subagents') return services.subagents
    if (name === 'sessionQuery') return services.sessionQuery
    return undefined
  }
}

function subagentChild(id, overrides = {}) {
  return {
    kind: 'child',
    id,
    mode: 'continuable',
    parentId: 'session-persistent-test',
    parentSessionId: 'session-persistent-test',
    depth: 1,
    ...overrides,
  }
}

test('subagent lifecycle tracks direct and nested active ids, persists snapshots, removes on end, and clears terminal', (t) => {
  const h = setupRunning(t, { config: { defaultBudget: '1h' } })
  const run = h.runtime.runs.get(h.session.id)
  assert.ok(run.activeSubagentIds instanceof Set)
  assert.equal(run.activeSubagentIds.size, 0)

  h.env.emit('subagent/start', {
    runId: 'child-run-a',
    provider: 'mock',
    parentSessionId: h.session.id,
    id: 'child-a',
    local: true,
  })
  assert.deepEqual([...run.activeSubagentIds], ['child-a'])
  assert.deepEqual(h.runtime.store.readSnapshot(h.session.id).activeSubagentIds, ['child-a'])

  h.env.emit('subagent/start', {
    runId: 'grand-run',
    provider: 'mock',
    parentSessionId: 'child-a',
    id: 'grand-a',
    local: true,
  })
  h.env.emit('subagent/start', {
    runId: 'unrelated-run',
    provider: 'mock',
    parentSessionId: 'someone-else',
    id: 'unrelated-child',
    local: true,
  })
  h.env.emit('subagent/start', {
    runId: 'external-run',
    provider: 'remote',
    parentSessionId: h.session.id,
    id: 'external-child',
    local: false,
  })
  h.env.emit('subagent/start', {
    runId: 'missing-local-run',
    provider: 'mock',
    parentSessionId: h.session.id,
    id: 'missing-local-child',
  })
  assert.deepEqual([...run.activeSubagentIds], ['child-a', 'grand-a'])
  assert.deepEqual(
    h.runtime.store.readSnapshot(h.session.id).activeSubagentIds,
    ['child-a', 'grand-a'],
  )

  assert.equal(h.runtime.command(invocation(h.agent, ' pause')).kind, 'success')
  let snapshot = h.runtime.store.readSnapshot(h.session.id)
  assert.equal(snapshot.status, 'paused')
  assert.deepEqual(snapshot.activeSubagentIds, ['child-a', 'grand-a'])
  h.env.emit('subagent/end', {
    runId: 'grand-run',
    provider: 'mock',
    parentSessionId: 'child-a',
    id: 'grand-a',
    local: true,
  })
  snapshot = h.runtime.store.readSnapshot(h.session.id)
  assert.equal(snapshot.status, 'paused')
  assert.equal(snapshot.previousPhase, 'running')
  assert.deepEqual(snapshot.activeSubagentIds, ['child-a'])
  assert.equal(h.runtime.command(invocation(h.agent, ' resume')).kind, 'success')
  h.env.emit('subagent/end', { id: 'child-a' })
  assert.equal(run.activeSubagentIds.size, 0)
  assert.deepEqual(h.runtime.store.readSnapshot(h.session.id).activeSubagentIds, [])

  h.env.emit('subagent/start', {
    id: 'child-b',
    parentSessionId: h.session.id,
    local: true,
  })
  assert.deepEqual([...run.activeSubagentIds], ['child-b'])
  assert.equal(h.runtime.command(invocation(h.agent, ' off')).kind, 'success')
  assert.equal(run.activeSubagentIds.size, 0)
  snapshot = h.runtime.store.readSnapshot(h.session.id)
  assert.equal(snapshot.status, 'stopped')
  assert.deepEqual(snapshot.activeSubagentIds, [])
})

test('running restore cold-resumes only interrupted local continuable subagents before goals.resume and reports every skip', async (t) => {
  const children = [
    subagentChild('child-repair'),
    subagentChild('child-active'),
    subagentChild('child-completed'),
    subagentChild('child-live'),
    subagentChild('child-one-shot', { mode: 'one-shot' }),
    subagentChild('child-external', { mode: 'external' }),
    subagentChild('child-unknown', { mode: 'mystery' }),
    { kind: 'diagnostic', id: 'diag-row', message: 'unreadable catalog' },
    subagentChild('child-not-interrupted'),
  ]
  const order = []
  const services = createSubagentRecoveryServices(children, {
    observations: {
      'child-repair': {
        persistedEventCount: 2,
        events: [{ seq: 1 }, { seq: 2 }, { seq: 3, repair: true }, { seq: 4, repair: true }],
        lastTurnCompleted: false,
      },
      'child-active': { persistedEventCount: 1, lastTurnCompleted: false },
      'child-completed': { persistedEventCount: 0, lastTurnCompleted: true },
      'child-not-interrupted': { persistedEventCount: 0, lastTurnCompleted: false },
    },
    sendHook({ target }) {
      order.push(`send:${target}`)
    },
  })
  const h = runtimeHarness(t, {
    agentAbsent: true,
    ctxGet: ctxGetWithServices(services),
    resumeHook(_agent, _ref, goals) {
      order.push('goal-resume')
      const current = goals.currentGoal
      const view = {
        ...current,
        revision: current.revision + 1,
        phase: 'active',
        activation: 'armed',
      }
      goals.currentGoal = view
      return view
    },
  })
  makePersistedRunSnapshot(h, {
    activeSubagentIds: [
      'child-active',
      'child-completed',
      'child-one-shot',
      'child-external',
      'child-unknown',
    ],
  })
  h.goals.currentGoal = makeRestoreGoal()
  h.agents.set('child-live', { id: 'child-live' })
  const controller = makeRestoreController(h)
  const restoreReport = await h.runtime.restoreSuspended(controller)
  assert.deepEqual(restoreReport.restored, [h.session.id])
  const run = h.runtime.runs.get(h.session.id)
  assert.equal(run.recoveredFromRestart, true)
  assert.equal(run.phase, 'running')
  assert.deepEqual(order, ['send:child-repair', 'send:child-active', 'goal-resume'])
  assert.equal(h.goals.resumeCalls.length, 1)
  assert.equal(services.calls.list.length, 1)
  assert.equal(services.calls.list[0].rootId, h.session.id)
  assert.ok(services.calls.list[0].signal instanceof AbortSignal)
  assert.deepEqual(services.calls.send.map((call) => call.target), [
    'child-repair',
    'child-active',
  ])
  for (const sent of services.calls.send) {
    assert.equal(sent.sender, h.agent)
    assert.deepEqual(sent.content, [{
      type: 'text',
      text: '[LongTurn recovery] The host restarted while you were working and your previous turn was interrupted. Resume your assigned task from the saved conversation and current workspace. Re-check uncertain side effects before retrying; do not redo completed work. Report your result as usual.',
    }])
    assert.ok(sent.options.signal instanceof AbortSignal)
    assert.equal(sent.options.signal.aborted, false)
  }
  assert.deepEqual(services.calls.observe.map((call) => call.id), [
    'child-repair',
    'child-active',
    'child-completed',
    'child-not-interrupted',
  ])
  assert.deepEqual(services.calls.observationDisposed, [
    'child-repair',
    'child-active',
    'child-completed',
    'child-not-interrupted',
  ])
  assert.equal(run.lastSubagentRecovery.scanned, children.length)
  assert.deepEqual(run.lastSubagentRecovery.resumed, ['child-repair', 'child-active'])
  assert.deepEqual(run.lastSubagentRecovery.errors, [])
  const skipped = Object.fromEntries(
    run.lastSubagentRecovery.skipped.map((entry) => [entry.id ?? '(null)', entry.reason]),
  )
  assert.equal(skipped['child-completed'], 'completed')
  assert.equal(skipped['child-live'], 'live')
  assert.equal(skipped['child-one-shot'], 'one-shot')
  assert.equal(skipped['child-external'], 'external')
  assert.equal(skipped['child-unknown'], 'unsupported-mode')
  assert.equal(skipped['diag-row'], 'diagnostic')
  assert.equal(skipped['child-not-interrupted'], 'not-interrupted')
  assert.deepEqual([...run.recoveredSubagentIds], ['child-repair', 'child-active'])
  assert.deepEqual(
    [...run.activeSubagentIds],
    ['child-active', 'child-repair', 'child-live'],
  )
  assert.equal(run.activeSubagentIds.has('child-completed'), false)
  assert.equal(run.activeSubagentIds.has('child-one-shot'), false)
  assert.equal(run.activeSubagentIds.has('child-external'), false)
  assert.equal(run.activeSubagentIds.has('child-unknown'), false)
  assert.equal(run.activeSubagentIds.has('child-not-interrupted'), false)
  assert.equal(run.recoveryInFlight.size, 0)
  const status = h.runtime.status(h.session.id)
  assert.deepEqual(status.lastSubagentRecovery.resumed, ['child-repair', 'child-active'])
  assert.deepEqual(status.activeSubagentIds, ['child-active', 'child-repair', 'child-live'])
  assert.ok(status.recoveredSubagentIds.includes('child-active'))
  assert.deepEqual(
    h.runtime.store.readSnapshot(h.session.id).activeSubagentIds,
    ['child-active', 'child-repair', 'child-live'],
  )

  const rootAgent = h.agents.get(h.session.id)
  const repeated = await h.runtime.reconstructSubagents(run, rootAgent)
  assert.equal(services.calls.send.length, 2)
  assert.deepEqual(repeated.resumed, [])
  const repeatedSkips = Object.fromEntries(
    repeated.skipped.map((entry) => [entry.id ?? '(null)', entry.reason]),
  )
  assert.equal(repeatedSkips['child-repair'], 'already-recovered')
  assert.equal(repeatedSkips['child-active'], 'already-recovered')
})

test('restore falls back to snapshot-active ids without sessionQuery, skips without subagents, and honors config false', async (t) => {
  const fallbackChildren = [subagentChild('fallback-active'), subagentChild('fallback-repair')]
  const fallbackServices = createSubagentRecoveryServices(fallbackChildren, {
    observations: {
      'fallback-repair': {
        persistedEventCount: 0,
        events: [{ seq: 1, repair: true }],
        lastTurnCompleted: false,
      },
    },
  })
  fallbackServices.sessionQuery = undefined
  const fallback = runtimeHarness(t, {
    agentAbsent: true,
    ctxGet: ctxGetWithServices(fallbackServices),
  })
  makePersistedRunSnapshot(fallback, { activeSubagentIds: ['fallback-active'] })
  fallback.goals.currentGoal = makeRestoreGoal()
  await fallback.runtime.restoreSuspended(makeRestoreController(fallback))
  const fallbackRun = fallback.runtime.runs.get(fallback.session.id)
  assert.deepEqual(fallbackRun.lastSubagentRecovery.resumed, ['fallback-active'])
  assert.equal(fallbackServices.calls.observe.length, 0)
  assert.deepEqual(fallbackServices.calls.send.map((call) => call.target), ['fallback-active'])
  assert.equal(
    fallbackRun.lastSubagentRecovery.skipped.find((entry) => entry.id === 'fallback-repair')?.reason,
    'not-interrupted',
  )
  assert.equal(fallback.goals.resumeCalls.length, 1)

  const missing = runtimeHarness(t, { agentAbsent: true })
  makePersistedRunSnapshot(missing, { activeSubagentIds: ['orphan-child'] })
  missing.goals.currentGoal = makeRestoreGoal()
  await missing.runtime.restoreSuspended(makeRestoreController(missing))
  const missingRun = missing.runtime.runs.get(missing.session.id)
  assert.equal(missingRun.phase, 'running')
  assert.deepEqual([...missingRun.activeSubagentIds], ['orphan-child'])
  assert.deepEqual(missingRun.lastSubagentRecovery, {
    scanned: 0,
    resumed: [],
    skipped: [],
    errors: [],
  })
  assert.equal(missing.goals.resumeCalls.length, 1)

  const disabledServices = createSubagentRecoveryServices([subagentChild('disabled-child')])
  const disabled = runtimeHarness(t, {
    agentAbsent: true,
    ctxGet: ctxGetWithServices(disabledServices),
    config: { autoReconstructSubagents: false },
  })
  makePersistedRunSnapshot(disabled, { activeSubagentIds: ['disabled-child'] })
  disabled.goals.currentGoal = makeRestoreGoal()
  await disabled.runtime.restoreSuspended(makeRestoreController(disabled))
  const disabledRun = disabled.runtime.runs.get(disabled.session.id)
  assert.equal(disabledRun.phase, 'running')
  assert.equal(disabledServices.calls.list.length, 0)
  assert.equal(disabledServices.calls.send.length, 0)
  assert.deepEqual(disabledRun.lastSubagentRecovery.resumed, [])
  assert.equal(disabled.goals.resumeCalls.length, 1)
})

test('one subagent observation or send failure is reported without blocking other children or root restore', async (t) => {
  const children = [
    subagentChild('observe-fails'),
    subagentChild('send-fails'),
    subagentChild('send-succeeds'),
  ]
  const services = createSubagentRecoveryServices(children, {
    observeHook(id) {
      if (id === 'observe-fails') throw new Error('observation backend unavailable')
      return {
        persistedEventCount: 0,
        events: [],
        projections: { values: { subagentTiming: { lastTurnCompleted: false } } },
        [Symbol.dispose]() {
          services.calls.observationDisposed.push(id)
        },
      }
    },
    sendHook({ target }) {
      if (target === 'send-fails') throw new Error('cannot cold-resume broken child')
    },
  })
  const h = runtimeHarness(t, {
    agentAbsent: true,
    ctxGet: ctxGetWithServices(services),
  })
  makePersistedRunSnapshot(h, {
    activeSubagentIds: ['observe-fails', 'send-fails', 'send-succeeds'],
  })
  h.goals.currentGoal = makeRestoreGoal()
  await h.runtime.restoreSuspended(makeRestoreController(h))
  const run = h.runtime.runs.get(h.session.id)
  assert.equal(run.phase, 'running')
  assert.equal(h.goals.resumeCalls.length, 1)
  assert.deepEqual(run.lastSubagentRecovery.resumed, ['send-succeeds'])
  assert.deepEqual(
    run.lastSubagentRecovery.errors.map((entry) => entry.id).sort(),
    ['observe-fails', 'send-fails'],
  )
  assert.match(
    run.lastSubagentRecovery.errors.find((entry) => entry.id === 'observe-fails').message,
    /observation backend unavailable/,
  )
  assert.match(
    run.lastSubagentRecovery.errors.find((entry) => entry.id === 'send-fails').message,
    /cannot cold-resume broken child/,
  )
  assert.deepEqual([...run.recoveredSubagentIds], ['send-succeeds'])
  assert.equal(run.recoveryInFlight.size, 0)
  assert.ok(h.env.warnings.some((args) => args.some((arg) => String(arg).includes('send-fails'))))
})

test('paused restore waits to reconstruct until /longturn resume and sends the configured recovery message before rearming', async (t) => {
  const order = []
  const services = createSubagentRecoveryServices([subagentChild('paused-child')], {
    observations: {
      'paused-child': { persistedEventCount: 0, lastTurnCompleted: false },
    },
    sendHook({ target }) {
      order.push(`send:${target}`)
    },
  })
  const h = runtimeHarness(t, {
    agentAbsent: true,
    ctxGet: ctxGetWithServices(services),
    config: { subagentRecoveryMessage: 'Custom cold resume instruction.' },
    resumeHook(_agent, _ref, goals) {
      order.push('goal-resume')
      const current = goals.currentGoal
      const view = {
        ...current,
        revision: current.revision + 1,
        phase: 'active',
        activation: 'armed',
      }
      goals.currentGoal = view
      return view
    },
  })
  makePersistedRunSnapshot(h, {
    status: 'paused',
    previousPhase: 'running',
    paused: true,
    pausedRemainingMs: 5_000,
    activeSubagentIds: ['paused-child'],
  })
  h.goals.currentGoal = makeRestoreGoal()
  await h.runtime.restoreSuspended(makeRestoreController(h))
  const run = h.runtime.runs.get(h.session.id)
  assert.equal(run.paused, true)
  assert.equal(run.recoveredFromRestart, true)
  assert.deepEqual([...run.activeSubagentIds], ['paused-child'])
  assert.equal(services.calls.list.length, 0)
  assert.equal(services.calls.send.length, 0)
  assert.equal(h.goals.resumeCalls.length, 0)
  assert.equal(run.lastSubagentRecovery, null)

  const pending = h.runtime.command(invocation(h.agent, ' resume'))
  assert.equal(typeof pending?.then, 'function')
  const resumed = await pending
  assert.equal(resumed.kind, 'success', resumed.text)
  assert.deepEqual(order, ['send:paused-child', 'goal-resume'])
  assert.equal(services.calls.list.length, 1)
  assert.equal(services.calls.send.length, 1)
  assert.equal(services.calls.send[0].target, 'paused-child')
  assert.deepEqual(services.calls.send[0].content, [{
    type: 'text',
    text: 'Custom cold resume instruction.',
  }])
  assert.equal(h.goals.resumeCalls.length, 1)
  assert.equal(run.paused, false)
  assert.equal(run.phase, 'running')
  assert.deepEqual([...run.recoveredSubagentIds], ['paused-child'])
  assert.deepEqual(run.lastSubagentRecovery.resumed, ['paused-child'])
  assert.equal(h.runtime.status(h.session.id).lastSubagentRecovery.resumed[0], 'paused-child')
})

test('dispose aborts an in-flight subagent scan and prevents any later sendMessage', async (t) => {
  let entered
  const enteredPromise = new Promise((resolve) => {
    entered = resolve
  })
  let listSignal
  let listAborted = false
  const services = createSubagentRecoveryServices([subagentChild('pending-child')], {
    listHook({ signal }) {
      listSignal = signal
      entered()
      return new Promise((_resolve, reject) => {
        if (signal.aborted) {
          listAborted = true
          reject(new DOMException('aborted', 'AbortError'))
          return
        }
        signal.addEventListener('abort', () => {
          listAborted = true
          reject(new DOMException('aborted', 'AbortError'))
        }, { once: true })
      })
    },
  })
  const h = setupRunning(t, {
    config: { defaultBudget: '1h' },
    ctxGet: ctxGetWithServices(services),
  })
  const run = h.runtime.runs.get(h.session.id)
  run.activeSubagentIds.add('pending-child')
  const pending = h.runtime.reconstructSubagents(run, h.agent)
  await enteredPromise
  h.runtime.dispose()
  const report = await pending
  assert.equal(listAborted, true)
  assert.equal(listSignal.aborted, true)
  assert.equal(services.calls.send.length, 0)
  assert.deepEqual(report.resumed, [])
  assert.deepEqual(report.errors, [])
  assert.equal(run.recoveryInFlight.size, 0)
})

function createAbortGatedRecoveryServices() {
  let markEntered
  const entered = new Promise((resolve) => {
    markEntered = resolve
  })
  const state = { signal: null, aborted: false }
  const services = createSubagentRecoveryServices([], {
    listHook({ signal }) {
      state.signal = signal
      markEntered()
      return new Promise((_resolve, reject) => {
        const abort = () => {
          state.aborted = true
          const error = new Error('gated descendant scan aborted')
          error.name = 'AbortError'
          reject(error)
        }
        if (signal.aborted) abort()
        else signal.addEventListener('abort', abort, { once: true })
      })
    },
  })
  return { services, entered, state }
}

function activeProjectionState() {
  return {
    ...INITIAL_STATE,
    active: true,
    paused: false,
    startedAt: START_NOW,
    deadlineAt: START_NOW + HOUR,
    budgetMs: HOUR,
    ownedGoalId: 'g1',
    view: {
      active: true,
      paused: false,
      deadlineAt: START_NOW + HOUR,
      startedAt: START_NOW,
      budgetMs: HOUR,
    },
  }
}

test('concurrent /longturn resume calls await the same in-flight reconstruction and rearm the goal once', async (t) => {
  let releaseSend
  let markSendEntered
  const sendEntered = new Promise((resolve) => {
    markSendEntered = resolve
  })
  const sendGate = new Promise((resolve) => {
    releaseSend = resolve
  })
  const order = []
  const services = createSubagentRecoveryServices([subagentChild('concurrent-child')], {
    observations: {
      'concurrent-child': { persistedEventCount: 0, lastTurnCompleted: false },
    },
    async sendHook({ target }) {
      order.push(`send-start:${target}`)
      markSendEntered()
      await sendGate
      order.push(`send-done:${target}`)
      return 'accepted'
    },
  })
  const h = runtimeHarness(t, {
    agentAbsent: true,
    ctxGet: ctxGetWithServices(services),
    resumeHook(_agent, _ref, goals) {
      order.push('goal-resume')
      const current = goals.currentGoal
      const view = {
        ...current,
        revision: current.revision + 1,
        phase: 'active',
        activation: 'armed',
      }
      goals.currentGoal = view
      return view
    },
  })
  makePersistedRunSnapshot(h, {
    status: 'paused',
    previousPhase: 'running',
    paused: true,
    pausedRemainingMs: 5_000,
    activeSubagentIds: ['concurrent-child'],
  })
  h.goals.currentGoal = makeRestoreGoal()
  await h.runtime.restoreSuspended(makeRestoreController(h))
  const run = h.runtime.runs.get(h.session.id)
  assert.equal(run.paused, true)
  assert.equal(services.calls.send.length, 0)

  const first = h.runtime.command(invocation(h.agent, ' resume'))
  const second = h.runtime.command(invocation(h.agent, ' resume'))
  assert.equal(typeof first?.then, 'function')
  assert.equal(typeof second?.then, 'function')
  await sendEntered
  await settleAsync()
  assert.equal(services.calls.list.length, 1)
  assert.equal(services.calls.send.length, 1)
  assert.equal(h.goals.resumeCalls.length, 0)
  assert.equal(run.paused, true)

  releaseSend()
  const [firstResult, secondResult] = await Promise.all([first, second])
  assert.deepEqual(
    [firstResult.kind, secondResult.kind].sort(),
    ['error', 'success'],
  )
  assert.equal(firstResult.kind, 'success')
  assert.equal(secondResult.kind, 'error')
  assert.match(secondResult.text, /not paused/i)
  assert.deepEqual(order, [
    'send-start:concurrent-child',
    'send-done:concurrent-child',
    'goal-resume',
  ])
  assert.equal(services.calls.send.length, 1)
  assert.equal(h.goals.resumeCalls.length, 1)
  assert.equal(run.paused, false)
  assert.equal(run.phase, 'running')
  assert.deepEqual([...run.recoveredSubagentIds], ['concurrent-child'])
  assert.ok(run.activeSubagentIds.has('concurrent-child'))
})

test('gated running restore revalidates after reconstruction and never resumes a run paused during the wait', async (t) => {
  const gated = createAbortGatedRecoveryServices()
  const h = runtimeHarness(t, {
    agentAbsent: true,
    ctxGet: ctxGetWithServices(gated.services),
    config: { defaultBudget: '1h' },
  })
  registerCommandBridge(h)
  h.env.projectionState = activeProjectionState()
  makePersistedRunSnapshot(h, { activeSubagentIds: ['gate-child'] })
  h.goals.currentGoal = makeRestoreGoal()
  const restoring = h.runtime.restoreSuspended(makeRestoreController(h))
  await gated.entered
  const run = h.runtime.runs.get(h.session.id)
  assert.equal(run.phase, 'running')
  assert.equal(run.paused, false)
  assert.equal(run.recoveredFromRestart, true)

  const pauseResult = await executeThroughService(h, '/longturn pause')
  assert.equal(pauseResult?.kind, 'success', pauseResult?.text)
  const restoreReport = await restoring
  assert.deepEqual(restoreReport.restored, [])
  assert.deepEqual(restoreReport.skipped, [{ sessionId: h.session.id, reason: 'changed' }])
  assert.equal(gated.state.aborted, true)
  assert.equal(gated.services.calls.send.length, 0)
  assert.equal(h.goals.resumeCalls.length, 0)
  assert.equal(run.paused, true)
  assert.equal(run.phase, 'running')
  assert.equal(h.runtime.isActive(h.session.id), false)
  assert.equal(h.clock.activeTimers().length, 0)
  const snapshot = h.runtime.store.readSnapshot(h.session.id)
  assert.equal(snapshot.status, 'paused')
  assert.equal(snapshot.previousPhase, 'running')
  assert.deepEqual(snapshot.activeSubagentIds, ['gate-child'])
  assert.match(fs.readFileSync(run.statePath, 'utf8'), /- status: paused/)
  assert.equal(h.env.projectionView.active, true)
  assert.equal(h.env.projectionView.paused, true)
  assert.equal(h.env.projectionState.pendingCommandId, null)
})

test('gated running restore revalidates after reconstruction and does not rearm or overwrite an off run', async (t) => {
  const gated = createAbortGatedRecoveryServices()
  const h = runtimeHarness(t, {
    agentAbsent: true,
    ctxGet: ctxGetWithServices(gated.services),
    config: { defaultBudget: '1h' },
  })
  registerCommandBridge(h)
  h.env.projectionState = activeProjectionState()
  makePersistedRunSnapshot(h, { activeSubagentIds: ['gate-child'] })
  h.goals.currentGoal = makeRestoreGoal()
  const restoring = h.runtime.restoreSuspended(makeRestoreController(h))
  await gated.entered
  const run = h.runtime.runs.get(h.session.id)
  const offResult = await executeThroughService(h, '/longturn off')
  assert.equal(offResult?.kind, 'success', offResult?.text)
  const restoreReport = await restoring
  assert.deepEqual(restoreReport.restored, [])
  assert.deepEqual(restoreReport.skipped, [{ sessionId: h.session.id, reason: 'changed' }])
  assert.equal(gated.state.aborted, true)
  assert.equal(gated.services.calls.send.length, 0)
  assert.equal(h.goals.resumeCalls.length, 0)
  assert.equal(run.phase, 'stopped')
  assert.equal(run.recoveredFromRestart, false)
  assert.equal(run.activeSubagentIds.size, 0)
  assert.equal(h.clock.activeTimers().length, 0)
  const snapshot = h.runtime.store.readSnapshot(h.session.id)
  assert.equal(snapshot.status, 'stopped')
  assert.equal(snapshot.previousPhase, null)
  assert.deepEqual(snapshot.activeSubagentIds, [])
  assert.match(fs.readFileSync(run.statePath, 'utf8'), /- status: stopped/)
  assert.equal(h.env.projectionView.active, false)
})

test('gated running restore returns after dispose without rearming goals or rewriting suspended state', async (t) => {
  const gated = createAbortGatedRecoveryServices()
  const h = runtimeHarness(t, {
    agentAbsent: true,
    ctxGet: ctxGetWithServices(gated.services),
    config: { defaultBudget: '1h' },
  })
  makePersistedRunSnapshot(h, { activeSubagentIds: ['gate-child'] })
  h.goals.currentGoal = makeRestoreGoal()
  const restoring = h.runtime.restoreSuspended(makeRestoreController(h))
  await gated.entered
  const run = h.runtime.runs.get(h.session.id)
  h.runtime.dispose()
  const disposedSnapshot = h.runtime.store.readSnapshot(h.session.id)
  const disposedState = fs.readFileSync(run.statePath, 'utf8')
  assert.equal(disposedSnapshot.status, 'suspended')
  assert.equal(disposedSnapshot.previousPhase, 'running')
  const restoreReport = await restoring
  assert.deepEqual(restoreReport.restored, [])
  assert.equal(gated.state.aborted, true)
  assert.equal(gated.services.calls.send.length, 0)
  assert.equal(h.goals.resumeCalls.length, 0)
  assert.equal(h.runtime.runs.size, 0)
  assert.equal(h.clock.activeTimers().length, 0)
  assert.deepEqual(h.runtime.store.readSnapshot(h.session.id), disposedSnapshot)
  assert.equal(fs.readFileSync(run.statePath, 'utf8'), disposedState)
})

test('a successful query-backed scan prunes completed stale ids so later query-less fallback never sends to them', async (t) => {
  const services = createSubagentRecoveryServices(
    [subagentChild('stale-completed'), subagentChild('still-active')],
    {
      observations: {
        'stale-completed': { persistedEventCount: 0, lastTurnCompleted: true },
        'still-active': { persistedEventCount: 0, lastTurnCompleted: false },
      },
    },
  )
  const h = runtimeHarness(t, {
    agentAbsent: true,
    ctxGet: ctxGetWithServices(services),
  })
  makePersistedRunSnapshot(h, {
    activeSubagentIds: ['stale-completed', 'still-active'],
  })
  h.goals.currentGoal = makeRestoreGoal()
  await h.runtime.restoreSuspended(makeRestoreController(h))
  const run = h.runtime.runs.get(h.session.id)
  assert.deepEqual(services.calls.send.map((call) => call.target), ['still-active'])
  assert.deepEqual([...run.activeSubagentIds], ['still-active'])
  assert.deepEqual(
    h.runtime.store.readSnapshot(h.session.id).activeSubagentIds,
    ['still-active'],
  )

  services.sessionQuery = undefined
  const rootAgent = h.agents.get(h.session.id)
  const fallbackReport = await h.runtime.reconstructSubagents(run, rootAgent)
  assert.deepEqual(fallbackReport.resumed, [])
  assert.equal(services.calls.send.length, 1)
  assert.deepEqual(services.calls.send.map((call) => call.target), ['still-active'])
  assert.deepEqual([...run.activeSubagentIds], ['still-active'])
  assert.equal(
    fallbackReport.skipped.find((entry) => entry.id === 'stale-completed')?.reason,
    'not-interrupted',
  )
  assert.equal(
    fallbackReport.skipped.find((entry) => entry.id === 'still-active')?.reason,
    'already-recovered',
  )
  assert.deepEqual(
    h.runtime.store.readSnapshot(h.session.id).activeSubagentIds,
    ['still-active'],
  )
})

test('an early missing-service reconstruct releases its in-flight entry so a later injected service performs a real scan', async (t) => {
  const services = createSubagentRecoveryServices([subagentChild('late-child')], {
    observations: {
      'late-child': { persistedEventCount: 0, lastTurnCompleted: false },
    },
  })
  let injectedSubagents
  const h = setupRunning(t, {
    config: { defaultBudget: '1h' },
    ctxGet(name) {
      if (name === 'subagents') return injectedSubagents
      if (name === 'sessionQuery') return services.sessionQuery
      return undefined
    },
  })
  const run = h.runtime.runs.get(h.session.id)
  run.activeSubagentIds.add('late-child')

  const firstPromise = h.runtime.reconstructSubagents(run, h.agent)
  const firstReport = await firstPromise
  assert.deepEqual(firstReport, {
    scanned: 0,
    resumed: [],
    skipped: [],
    errors: [],
  })
  assert.equal(services.calls.list.length, 0)
  assert.equal(services.calls.send.length, 0)
  assert.equal(run.recoveredSubagentIds.size, 0)
  assert.equal(h.runtime._recoveryControllers.has(h.session.id), false)

  injectedSubagents = services.subagents
  const secondPromise = h.runtime.reconstructSubagents(run, h.agent)
  assert.notEqual(secondPromise, firstPromise)
  const secondReport = await secondPromise
  assert.equal(services.calls.list.length, 1)
  assert.equal(services.calls.list[0].rootId, h.session.id)
  assert.deepEqual(services.calls.send.map((call) => call.target), ['late-child'])
  assert.equal(secondReport.scanned, 1)
  assert.deepEqual(secondReport.resumed, ['late-child'])
  assert.deepEqual(secondReport.errors, [])
  assert.deepEqual([...run.recoveredSubagentIds], ['late-child'])
  assert.ok(run.activeSubagentIds.has('late-child'))
  assert.equal(h.runtime._recoveryControllers.has(h.session.id), false)
})

test('budget command updates an active armed run, recomputes wrap-up, and preserves checkpoint and tracked subagents', (t) => {
  const h = runtimeHarness(t, {
    config: { defaultBudget: '1h', wrapUpBefore: '5m' },
  })
  enable(h, ' on 1h')
  const run = h.runtime.runs.get(h.session.id)
  h.clock.advance(10 * MINUTE)
  h.runtime.checkpoint(h.session.id, 'armed budget checkpoint')
  h.env.emit('subagent/start', {
    id: 'child-armed-budget',
    parentSessionId: h.session.id,
    local: true,
  })
  const oldExpiry = run.timer
  const oldWrapUp = run.wrapUpTimer
  assert.ok(oldExpiry)
  assert.ok(oldWrapUp)
  const now = START_NOW + 10 * MINUTE
  const result = h.runtime.command(invocation(h.agent, ' budget 30m'))
  const deadline = now + 30 * MINUTE
  assert.deepEqual(result, {
    kind: 'success',
    text: `LongTurn budget updated. Remaining: 30m 00s. Deadline: ${new Date(deadline).toISOString()}.`,
  })
  assert.equal(run.phase, 'armed')
  assert.equal(run.paused, false)
  assert.equal(run.budgetMs, 30 * MINUTE)
  assert.equal(run.deadlineAt, deadline)
  assert.equal(run.startedAt, START_NOW)
  assert.equal(run.wrapUp, false)
  assert.equal(oldExpiry.cleared, true)
  assert.equal(oldWrapUp.cleared, true)
  assert.notEqual(run.timer, oldExpiry)
  assert.notEqual(run.wrapUpTimer, oldWrapUp)
  assert.deepEqual(
    h.clock.activeTimers().map((timer) => timer.delay).sort((a, b) => a - b),
    [25 * MINUTE, 30 * MINUTE],
  )
  const snapshot = h.runtime.store.readSnapshot(h.session.id)
  assert.equal(snapshot.status, 'armed')
  assert.equal(snapshot.budgetMs, 30 * MINUTE)
  assert.equal(snapshot.deadlineAt, deadline)
  assert.equal(snapshot.startedAt, START_NOW)
  assert.equal(snapshot.checkpointText, 'armed budget checkpoint')
  assert.deepEqual(snapshot.activeSubagentIds, ['child-armed-budget'])
  const stateText = fs.readFileSync(run.statePath, 'utf8')
  assert.match(stateText, /- status: armed/)
  assert.match(stateText, /armed budget checkpoint/)
  assert.ok(stateText.includes(new Date(deadline).toISOString()))
})

test('budget command updates an active running run without changing its start or progress metadata', (t) => {
  const h = setupRunning(t, {
    config: { defaultBudget: '1h', wrapUpBefore: '5m' },
  })
  const run = h.runtime.runs.get(h.session.id)
  h.clock.advance(5 * MINUTE)
  h.runtime.checkpoint(h.session.id, 'running budget checkpoint')
  h.env.emit('subagent/start', {
    id: 'child-running-budget',
    parentSessionId: h.session.id,
    local: true,
  })
  const oldExpiry = run.timer
  const oldWrapUp = run.wrapUpTimer
  const now = START_NOW + 5 * MINUTE
  const result = h.runtime.command(invocation(h.agent, ' budget 3d'))
  const deadline = now + 3 * DAY
  assert.deepEqual(result, {
    kind: 'success',
    text: `LongTurn budget updated. Remaining: 72h 00m. Deadline: ${new Date(deadline).toISOString()}.`,
  })
  assert.equal(run.phase, 'running')
  assert.equal(run.budgetMs, 3 * DAY)
  assert.equal(run.deadlineAt, deadline)
  assert.equal(run.startedAt, START_NOW)
  assert.equal(run.wrapUp, false)
  assert.equal(oldExpiry.cleared, true)
  assert.equal(oldWrapUp.cleared, true)
  assert.deepEqual(
    h.clock.activeTimers().map((timer) => timer.delay).sort((a, b) => a - b),
    [3 * DAY - 5 * MINUTE, 3 * DAY],
  )
  const snapshot = h.runtime.store.readSnapshot(h.session.id)
  assert.equal(snapshot.status, 'running')
  assert.equal(snapshot.budgetMs, 3 * DAY)
  assert.equal(snapshot.deadlineAt, deadline)
  assert.equal(snapshot.goalId, 'g1')
  assert.equal(snapshot.objective, 'Finish the task')
  assert.equal(snapshot.checkpointText, 'running budget checkpoint')
  assert.deepEqual(snapshot.activeSubagentIds, ['child-running-budget'])
  assert.equal(snapshot.recoveredFromRestart, undefined)
  assert.equal(run.recoveredFromRestart, false)
  const stateText = fs.readFileSync(run.statePath, 'utf8')
  assert.match(stateText, /- status: running/)
  assert.match(stateText, /running budget checkpoint/)
  assert.ok(stateText.includes(new Date(deadline).toISOString()))
})

test('budget command while paused changes budget and frozen remaining without timers, and resume uses the new duration', (t) => {
  const h = setupRunning(t, {
    config: { defaultBudget: '1h', wrapUpBefore: '5m' },
  })
  const run = h.runtime.runs.get(h.session.id)
  h.clock.advance(20 * MINUTE)
  h.runtime.checkpoint(h.session.id, 'paused budget checkpoint')
  h.env.emit('subagent/start', {
    id: 'child-paused-budget',
    parentSessionId: h.session.id,
    local: true,
  })
  assert.equal(h.runtime.command(invocation(h.agent, ' pause')).kind, 'success')
  const releasedAt = START_NOW + 20 * MINUTE
  const frozenDeadline = START_NOW + HOUR
  assert.equal(run.paused, true)
  assert.equal(run.deadlineAt, frozenDeadline)
  assert.equal(run.pausedRemainingMs, 40 * MINUTE)
  assert.equal(h.clock.activeTimers().length, 0)

  const invalid = h.runtime.command(invocation(h.agent, ' budget 0s'))
  assert.equal(invalid.kind, 'error')
  assert.equal(run.paused, true)
  assert.equal(run.budgetMs, HOUR)
  assert.equal(run.pausedRemainingMs, 40 * MINUTE)
  assert.equal(run.deadlineAt, frozenDeadline)
  assert.equal(h.clock.activeTimers().length, 0)

  const result = h.runtime.command(invocation(h.agent, ' budget 7d'))
  assert.deepEqual(result, {
    kind: 'success',
    text: `LongTurn budget updated. Remaining: 168h 00m. Deadline: ${new Date(frozenDeadline).toISOString()}.`,
  })
  assert.equal(run.paused, true)
  assert.equal(run.phase, 'running')
  assert.equal(run.budgetMs, 7 * DAY)
  assert.equal(run.pausedRemainingMs, 7 * DAY)
  assert.equal(run.deadlineAt, frozenDeadline)
  assert.equal(run.startedAt, START_NOW)
  assert.equal(h.clock.activeTimers().length, 0)
  const pausedSnapshot = h.runtime.store.readSnapshot(h.session.id)
  assert.equal(pausedSnapshot.status, 'paused')
  assert.equal(pausedSnapshot.previousPhase, 'running')
  assert.equal(pausedSnapshot.budgetMs, 7 * DAY)
  assert.equal(pausedSnapshot.pausedRemainingMs, 7 * DAY)
  assert.equal(pausedSnapshot.deadlineAt, frozenDeadline)
  assert.equal(pausedSnapshot.checkpointText, 'paused budget checkpoint')
  assert.deepEqual(pausedSnapshot.activeSubagentIds, ['child-paused-budget'])
  const pausedStateText = fs.readFileSync(run.statePath, 'utf8')
  assert.match(pausedStateText, /- status: paused/)
  assert.match(pausedStateText, /paused budget checkpoint/)
  assert.ok(pausedStateText.includes(new Date(frozenDeadline).toISOString()))

  const resumed = h.runtime.command(invocation(h.agent, ' resume'))
  assert.equal(Object.prototype.toString.call(resumed), '[object Object]')
  assert.equal(resumed.kind, 'success', resumed.text)
  const resumedDeadline = releasedAt + 7 * DAY
  assert.equal(run.paused, false)
  assert.equal(run.deadlineAt, resumedDeadline)
  assert.equal(run.budgetMs, 7 * DAY)
  assert.deepEqual(
    h.clock.activeTimers().map((timer) => timer.delay).sort((a, b) => a - b),
    [7 * DAY - 5 * MINUTE, 7 * DAY],
  )
  const runningSnapshot = h.runtime.store.readSnapshot(h.session.id)
  assert.equal(runningSnapshot.status, 'running')
  assert.equal(runningSnapshot.budgetMs, 7 * DAY)
  assert.equal(runningSnapshot.deadlineAt, resumedDeadline)
  assert.equal(runningSnapshot.paused, false)
  assert.deepEqual(runningSnapshot.activeSubagentIds, ['child-paused-budget'])
})

test('budget command rejects inactive sessions and malformed durations without touching run state, timers, or files', (t) => {
  const h = runtimeHarness(t, { config: { defaultBudget: '1h' } })
  for (const raw of ['budget 1h', 'budget 30m']) {
    assert.deepEqual(h.runtime.command(invocation(h.agent, raw)), {
      kind: 'error',
      text: 'LongTurn is not active. Turn it on first with /longturn on.',
    })
  }
  enable(h, ' on 1h')
  const run = h.runtime.runs.get(h.session.id)
  const oldTimer = run.timer
  h.runtime.checkpoint(h.session.id, 'budget invalid checkpoint')
  const snapshotBefore = h.runtime.store.readSnapshot(h.session.id)
  const stateBefore = fs.readFileSync(run.statePath, 'utf8')
  for (const raw of [
    'budget',
    'budget ',
    'budget nope',
    'budget 0s',
    'budget 1.5h',
    'budget 1 d',
    'budget 1.0d',
    'budget 1h extra',
    'budget -5m',
    'budget 24x',
  ]) {
    const result = h.runtime.command(invocation(h.agent, raw))
    assert.equal(result.kind, 'error', raw)
    assert.ok(result.text.length > 0)
    assert.equal(run.budgetMs, HOUR)
    assert.equal(run.deadlineAt, START_NOW + HOUR)
    assert.equal(run.startedAt, START_NOW)
    assert.equal(run.timer, oldTimer)
    assert.equal(oldTimer.cleared, false)
    assert.deepEqual(h.runtime.store.readSnapshot(h.session.id), snapshotBefore)
    assert.equal(fs.readFileSync(run.statePath, 'utf8'), stateBefore)
  }
  assert.equal(h.runtime.command(invocation(h.agent, ' off')).kind, 'success')
  assert.deepEqual(h.runtime.command(invocation(h.agent, ' budget 1h')), {
    kind: 'error',
    text: 'LongTurn is not active. Turn it on first with /longturn on.',
  })
})

test('budget command rolls back active deadline, wrap-up, and rescheduled timers when timer scheduling throws', (t) => {
  for (const failureCall of [1, 2]) {
    const h = setupRunning(t, {
      config: { defaultBudget: '1h', wrapUpBefore: '5m' },
    })
    h.clock.advance(10 * MINUTE)
    h.runtime.checkpoint(h.session.id, 'budget rollback checkpoint')
    const run = h.runtime.runs.get(h.session.id)
    const oldExpiry = run.timer
    const oldWrapUp = run.wrapUpTimer
    const snapshotBefore = h.runtime.store.readSnapshot(h.session.id)
    const stateBefore = fs.readFileSync(run.statePath, 'utf8')
    const originalSetTimeout = h.runtime.deps.setTimeout
    let calls = 0
    h.runtime.deps.setTimeout = (callback, delay) => {
      calls += 1
      if (calls === failureCall) {
        throw new Error(`budget timer failure ${failureCall}`)
      }
      return originalSetTimeout(callback, delay)
    }
    let result
    try {
      result = h.runtime.command(invocation(h.agent, ' budget 3h'))
    } finally {
      h.runtime.deps.setTimeout = originalSetTimeout
    }
    assert.equal(result.kind, 'error')
    assert.match(result.text, /budget timer failure/)
    assert.equal(run.budgetMs, HOUR)
    assert.equal(run.deadlineAt, START_NOW + HOUR)
    assert.equal(run.startedAt, START_NOW)
    assert.equal(run.wrapUp, false)
    assert.equal(run.paused, false)
    assert.equal(oldExpiry.cleared, true)
    assert.equal(oldWrapUp.cleared, true)
    assert.notEqual(run.timer, oldExpiry)
    assert.notEqual(run.wrapUpTimer, oldWrapUp)
    assert.deepEqual(
      h.clock.activeTimers().map((timer) => timer.delay).sort((a, b) => a - b),
      [45 * MINUTE, 50 * MINUTE],
    )
    assert.deepEqual(h.runtime.store.readSnapshot(h.session.id), snapshotBefore)
    assert.equal(fs.readFileSync(run.statePath, 'utf8'), stateBefore)
    assert.ok(h.env.warnings.some((args) => args.some((arg) => String(arg).includes('budget timer failure'))))
  }
})

test('restart parks a run until the owner resumes, keeping the checkpoint and outstanding time', async (t) => {
  for (const activation of ['disarmed', 'armed']) {
    const h = runtimeHarness(t, { agentAbsent: true, config: { autoResumeAfterRestart: undefined } })
    makePersistedRunSnapshot(h, { activeSubagentIds: ['child'] })
    h.goals.currentGoal = makeRestoreGoal({ activation })
    let recoveries = 0
    h.runtime.reconstructSubagents = async () => { recoveries++ }
    h.clock.advance(5 * MINUTE)
    await h.runtime.restoreSuspended(makeRestoreController(h))
    assert.equal(h.goals.resumeCalls.length, 0)
    assert.equal(recoveries, 0)
    assert.equal(h.goals.currentGoal.activation, 'disarmed')
    assert.equal(h.runtime.isActive(h.session.id), false)
    assert.equal(h.runtime.status(h.session.id).paused, true)
    assert.equal(h.clock.activeTimers().length, 0)
    assert.equal(h.runtime.checkpointText(h.session.id), 'Recovered checkpoint')
    assert.equal(h.runtime.store.readSnapshot(h.session.id).pausedRemainingMs, 55 * MINUTE)
    h.clock.advance(2 * HOUR)
    assert.equal((await h.runtime.command(invocation(h.agent, 'resume'))).kind, 'success')
    assert.equal(h.goals.resumeCalls.length, 1)
    assert.equal(h.runtime.clock(h.session.id).remainingMs, 55 * MINUTE)
  }
})

test('wake releases only this live session’s wait and preserves its deadline', async (t) => {
  const h = setupRunning(t)
  const before = h.runtime.clock(h.session.id)
  const wait = h.runtime.wait(h.session.id, 60, 'build')
  assert.equal(h.runtime.status(h.session.id).resting.reason, 'build')
  assert.equal(h.runtime.command(invocation({ id: h.session.id }, 'wake')).kind, 'error')
  assert.equal(h.runtime.command(invocation(h.agent, 'wake')).kind, 'success')
  assert.equal((await wait).endedBy, 'wake')
  assert.equal(h.runtime.clock(h.session.id).deadlineAt, before.deadlineAt)
  assert.equal(h.runtime.clock(h.session.id).resting, null)
  assert.equal(h.runtime.command(invocation(h.agent, 'wake')).kind, 'error')
})

test('three identical tool-free Goal replies pause only consecutive unsteered rounds', async (t) => {
  const h = setupRunning(t)
  const send = (event) => h.env.emit('session/event', h.session, event)
  let round = 0
  const reply = (interruption, text = 'Retrying.') => {
    round++
    const now = START_NOW + round * 10
    send(turnStartSessionEvent(now, round))
    send({ type: 'user/message', data: { source: { kind: 'goal', goalId: 'g1', revision: 1, round } } })
    if (interruption) send(interruption)
    send(assistantSessionEvent(text, now + 1, round))
    send(turnEndSessionEvent(now + 2, round))
  }
  reply()
  reply()
  reply({ type: 'tool/result' })
  reply()
  reply()
  reply({ type: 'user/message', data: { source: { kind: 'user', rpcId: 'r1' } } })
  reply(null, 'Different result')
  reply()
  reply()
  assert.equal(h.runtime.isActive(h.session.id), true)
  reply({ type: 'user/message', data: { source: { kind: 'other-plugin-context' } } })
  assert.equal(h.runtime.status(h.session.id).pauseReason, 'repeated-reply')
  assert.equal(h.goals.currentGoal.activation, 'disarmed')
  assert.equal(h.runtime.isActive(h.session.id), false)
  assert.equal((await h.runtime.resume(h.session.id)).kind, 'success')
  reply()
  assert.equal(h.runtime.isActive(h.session.id), true)
})

test('native Goal resume restarts the frozen budget without issuing a second resume', (t) => {
  const h = setupRunning(t, { config: { defaultBudget: '1h' } })
  h.clock.advance(12 * MINUTE)
  h.runtime.pause(h.session.id)
  h.clock.advance(2 * HOUR)
  const goal = h.goals.currentGoal
  h.goals.resume(h.agent, { id: goal.id, revision: goal.revision })
  assert.equal(h.goals.resumeCalls.length, 1)
  assert.equal(h.runtime.clock(h.session.id).remainingMs, 48 * MINUTE)
  assert.equal(h.runtime.isActive(h.session.id), true)
})


test('tool results keep productive work in the same turn beyond eight reminders', t => {
  const h = inlineRun(t)
  for (let step = 1; step <= 12; step++) {
    h.stopStep(step, 'Working through the checklist')
    h.event({ type: 'tool/result', data: { turn: 1, step } })
  }
  assert.equal(h.steering.length, 12)
  h.runtime.finish(h.agent.id, 'complete', '12 checks verified')
  h.stopStep(13, 'Delivered')
  h.event(turnEndSessionEvent())
  h.queue.flush()
  assert.equal(h.goals.createCalls.length, 0)
  assert.equal(h.runtime.status(h.agent.id).phase, 'complete')
})

test('auto refresh occurs once on active work, never on a status read, a pause or a fixed budget', t => {
  const h = inlineRun(t)
  const id = h.session.id
  assert.equal(h.runtime.command(invocation(h.agent, 'budget auto')).kind, 'success')
  const first = h.runtime.clock(id).deadlineAt
  assert.equal(first, START_NOW + 24 * HOUR)
  h.clock.advance(12 * HOUR)
  assert.equal(h.runtime.clock(id).deadlineAt, first)
  h.event({ type: 'step/start', data: { turn: 1, step: 2 } })
  const refreshed = h.runtime.clock(id).deadlineAt
  assert.equal(refreshed, first + 12 * HOUR)
  assert.equal(h.runtime.store.readSnapshot(id).deadlineAt, refreshed)
  h.clock.advance(500)
  const feedback = userMessage('correction', { content: [{ type: 'text', text: 'Use the Friday plan' }] })
  commitUserEvent(h, feedback)
  h.event({ type: 'compaction/end' })
  h.event({ type: 'step/start', data: { turn: 1, step: 3 } })
  assert.equal(h.runtime.clock(id).deadlineAt, refreshed)
  assert.match(h.runtime.timeContext(id), /Friday plan/)
  assert.ok(h.runtime.timeContext(id).includes(new Date(refreshed).toISOString()))
  assert.equal(h.runtime.command(invocation(h.agent, 'budget 24h')).kind, 'success')
  const fixed = h.runtime.clock(id).deadlineAt
  h.clock.advance(13 * HOUR)
  h.event({ type: 'step/start', data: { turn: 1, step: 4 } })
  assert.equal(h.runtime.clock(id).deadlineAt, fixed)
  h.runtime.pause(id)
  h.clock.advance(14 * HOUR)
  h.event({ type: 'step/start', data: { turn: 1, step: 5 } })
  assert.equal(h.runtime.status(id).deadlineAt, fixed)
  assert.equal(h.runtime.timeContext(id), '')
})

test('clock snapshots stay stable across quick steps and file waits yield to pending feedback', async t => {
  const h = inlineRun(t)
  const id = h.session.id
  h.clock.advance(60_000 - h.clock.now() % 60_000)
  const snapshot = h.runtime.timeContext(id)
  h.clock.advance(10_000)
  assert.equal(h.runtime.timeContext(id), snapshot)
  h.clock.advance(50_000)
  assert.notEqual(h.runtime.timeContext(id), snapshot)
  addCandidate(h, userMessage('do not wait'))
  const file = h.runtime.store.statePath(id)
  const result = await h.runtime.watchFile(id, file, 120, 'check the file')
  assert.deepEqual(result, { path: file, reason: 'check the file', watched: false, changed: false, elapsedMs: 0, endedBy: 'user' })
  assert.equal(h.runtime.status(id).resting, undefined)
})

test('a rolling wait keeps its scheduled check even when no model step runs for a day', async t => {
  const h = runtimeHarness(t)
  const id = h.session.id
  enable(h, ' on auto')
  assert.equal(h.clock.nextTimer().delay, 24 * HOUR)
  h.clock.advance(HOUR)
  h.env.emit('session/event', h.session, turnStartSessionEvent())
  const message = userMessage('original')
  addCandidate(h, message)
  commitUserEvent(h, message)
  h.queue.flush()
  assert.equal(h.runtime.clock(id).deadlineAt, START_NOW + 25 * HOUR)
  h.clock.advance(HOUR)
  const sleeping = h.runtime.wait(id, 86400, 'check tomorrow')
  const checkAt = START_NOW + 26 * HOUR
  assert.equal(h.runtime.status(id).resting.until, checkAt)
  const timer = h.clock.activeTimers().find(timer => timer.delay === 12 * HOUR)
  assert.ok(timer)
  h.clock.advance(11 * HOUR)
  h.clock.fireTimer(timer)
  assert.equal(h.runtime.clock(id).deadlineAt, START_NOW + 37 * HOUR)
  assert.equal(h.runtime.store.readSnapshot(id).pendingChecks[0].until, checkAt)
  assert.equal(h.goals.createCalls.length, 0)
  h.runtime.command(invocation(h.agent, 'budget 30m'))
  assert.equal(h.clock.activeTimers().some(timer => timer.delay === 12 * HOUR), false)
  h.clock.advance(HOUR / 2)
  h.clock.fireTimer(h.clock.activeTimers().find(timer => timer.delay === HOUR / 2))
  assert.equal((await sleeping).endedBy, 'expired')
  assert.equal(h.runtime.status(id).phase, 'expired')
})

test('cold restore preserves the outstanding check without spending a Goal round before it is due', async t => {
  const first = inlineRun(t)
  const id = first.session.id
  const waiting = first.runtime.wait(id, 60, 'CI pending', undefined, false,
    { stopWhen: 'all jobs finished', lastStatus: 'build passed', resultReady: true })
  first.runtime.dispose()
  assert.equal((await waiting).endedBy, 'disposed')
  const h = runtimeHarness(t, { store: first.runtime.store, agentAbsent: true, config: { autoResumeAfterRestart: false } })
  h.clock.advance(18_500)
  await h.runtime.restoreSuspended(makeRestoreController(h))
  assert.equal(h.runtime.status(id).paused, true)
  assert.equal(h.clock.activeTimers().length, 0)
  assert.equal((await h.runtime.resume(id)).kind, 'success')
  assert.equal(h.goals.createCalls.length, 0)
  assert.equal(h.runtime.status(id).resting.until, START_NOW + 60_000)
  assert.match(h.runtime.timeContext(id), /all jobs finished/)
  const timer = h.clock.activeTimers().find(timer => timer.delay === 41_500)
  assert.ok(timer)
  h.clock.advance(41_500)
  h.clock.fireTimer(timer)
  await settleAsync()
  assert.equal(h.goals.createCalls.length, 1)
  const snapshot = h.runtime.store.readSnapshot(id)
  assert.equal(snapshot.pendingChecks, undefined)
  assert.equal(snapshot.monitor.lastWake, 'timer')
  assert.equal(snapshot.monitor.resultReady, true)
  assert.equal(snapshot.monitor.lastStatus, 'build passed')
})

test('a changed file during downtime wakes the restored check immediately, without resetting its baseline', async t => {
  const first = inlineRun(t)
  const id = first.session.id
  const file = first.runtime.store.statePath(id) + '.signal'
  const pending = first.runtime.watchFile(id, file, 120, 'Wait for report', undefined, { stopWhen: 'report exists' })
  first.runtime.dispose()
  await pending
  fs.writeFileSync(file, 'ready')
  const h = runtimeHarness(t, { store: first.runtime.store, agentAbsent: true })
  await h.runtime.restoreSuspended(makeRestoreController(h))
  await settleAsync()
  assert.equal(h.runtime.status(id).monitor.lastWake, 'changed')
  assert.equal(h.goals.createCalls.length, 1)
  assert.equal(h.runtime.status(id).resting, undefined)
})

test('recovered Goal sleeps until woken and a later cancellation cannot re-arm it', async t => {
  const h = runtimeHarness(t, { agentAbsent: true })
  const id = h.session.id
  h.goals.currentGoal = makeRestoreGoal()
  makePersistedRunSnapshot(h, { pendingChecks: [{ until: START_NOW + 30_000, reason: 'Review' }] })
  await h.runtime.restoreSuspended(makeRestoreController(h))
  assert.equal(h.goals.resumeCalls.length, 0)
  assert.equal(h.runtime.status(id).resting.reason, 'Review')
  assert.equal(h.runtime.command(invocation(h.agent, 'wake')).kind, 'success')
  await settleAsync()
  assert.equal(h.goals.resumeCalls.length, 1)
  assert.equal(h.runtime.status(id).monitor.lastWake, 'wake')
  const waiting = h.runtime.wait(id, 20, 'Review')
  h.runtime.pause(id)
  await waiting
  await h.runtime.resume(id)
  assert.equal(h.runtime.status(id).resting.reason, 'Review')
  h.runtime.command(invocation(h.agent, 'off'))
  await settleAsync()
  assert.equal(h.goals.resumeCalls.length, 1)
  assert.equal(h.runtime.store.readSnapshot(id).pendingChecks, undefined)
})

function reviewHarness(t, objective, responses, options = {}) {
  const h = inlineRun(t, objective, options)
  const calls = []
  h.requests = calls
  h.agent.model = { current: () => ({ provider: 'selected', model: 'writer', reasoningEffort: 'medium' }) }
  h.ctx.llm = {
    async *stream(request) {
      calls.push(request)
      const response = responses.shift()
      if (typeof response === 'function') {
        await response(request)
        return
      }
      const text = typeof response === 'string' ? response : JSON.stringify(response)
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
  h.observe = (name, args, value, extra = {}) => h.env.emit('tools/result',
    { name, agent: h.agent, arguments: args, callId: 'result', ...extra }, { isError: false, value })
  h.endTurn = () => {
    h.event(turnEndSessionEvent())
    h.queue.flush()
    return h.runtime.status(h.session.id)
  }
  h.beforeStep = () => h.env.emit('agent/pre-step', {
    agent: h.agent, messages: [], signal: new AbortController().signal,
  }, async () => ({ kind: 'enter', messages: [], startsRequestSeries: true }))
  return h
}

const passVerdict = { decision: 'pass', open: [], reason: 'All requested information is in the answer' }

test('host blocks fabricated completion, observes actual exit status, and completes without finish tool or reviewer', async t => {
  const h = reviewHarness(t, '验收命令：npm test', [passVerdict])
  const id = h.session.id
  h.observe('bash', { command: 'npm test' }, { exitCode: 1 })
  assert.throws(() => h.runtime.finish(id, 'complete', 'tests passed'), /Missing verified evidence/)
  await h.stopStep(1, 'Tests passed')
  assert.match(h.steering[0].content[0].text, /npm test.*failed/)
  assert.equal(h.requests.length, 0)
  h.observe('bash', { command: 'npm test' }, { exitCode: 0 }, { agent: { ...h.agent } })
  assert.equal(h.runtime.status(id).work.passed, 0)
  h.observe('bash', { command: 'npm test' }, { exitCode: 0 })
  assert.equal(h.runtime.status(id).work.passed, 1)
  assert.match(h.runtime.clock(id, '#1').history, /npm test.*\nEvent 2 bash ok exit 0/)
  await h.stopStep(2, 'Tests passed')
  assert.equal(h.endTurn().phase, 'complete')
  assert.equal(h.requests.length, 0)
  assert.equal(h.goals.createCalls.length, 0)
})

test('plain model answers get a bounded review without tools, rejection reopens work, acceptance completes in one turn', async t => {
  const h = reviewHarness(t, 'Summarize the change.\nExplain the cause.', [
    { decision: 'revise', open: [2], reason: 'Explain the cause' }, passVerdict,
  ])
  await h.stopStep(1, 'I corrected the value.')
  assert.equal(h.steering.length, 1)
  assert.match(h.steering[0].content[0].text, /Explain the cause/)
  const req = h.requests[0]
  assert.equal(req.model, 'writer')
  assert.equal(req.provider, 'selected')
  assert.equal(req.reasoningEffort, 'medium')
  assert.equal(req.purpose, 'longturn-review')
  assert.equal(req.tools, undefined)
  assert.equal(req.messages.length, 1)
  assert.doesNotMatch(req.system, /longturn_finish/)
  await h.stopStep(2, 'I fixed the off-by-one error by replacing the inclusive bound.')
  assert.equal(h.endTurn().phase, 'complete')
  assert.equal(h.requests.length, 2)
  assert.equal(h.goals.createCalls.length, 0)
  const saved = h.runtime.store.readSnapshot(h.session.id)
  assert.ok(saved.work.items.every(i => i.state === 'reviewed'))
})

test('a new correction or cancellation invalidates an outstanding review without starting extra work', async t => {
  for (const action of ['steer', 'commit', 'withdraw', 'pause', 'stop', 'dispose']) {
    const h = reviewHarness(t, 'Summarize the result', [() => new Promise(() => {})])
    const id = h.session.id
    const run = h.runtime.runs.get(id)
    const task = h.stopStep(1, 'Here is the result')
    assert.equal(h.requests.length, 1)
    const signal = h.requests[0].signal
    if (action === 'steer' || action === 'commit') {
      const update = userMessage('change', { content: [{ type: 'text', text: '运行测试' }] })
      addCandidate(h, update)
      if (action === 'steer') await task
      commitUserEvent(h, update)
      assert.match(h.runtime.timeContext(id), /运行测试/)
      assert.equal(h.runtime.status(id).work.required, 1)
    }
    if (action === 'withdraw') h.runtime.command(invocation(h.agent, 'drop 1'))
    if (action === 'pause') h.runtime.pause(id)
    if (action === 'stop') h.runtime.command(invocation(h.agent, 'off'))
    if (action === 'dispose') h.runtime.dispose()
    await task
    assert.equal(run.work.lastReview, undefined)
    assert.equal(signal.aborted, true)
    assert.equal(h.steering.length, 0)
    assert.equal(run.finishIntent, null)
    assert.equal(h.goals.createCalls.length, 0)
  }
})

test('invalid reviews, including a timeout, cannot promote a model claim. Resume renews a bounded allowance', async t => {
  const h = reviewHarness(t, 'Summarize the result', ['not JSON', () => new Promise(() => {})],
    { config: { reviewLimit: 2 } })
  h.runtime.finish(h.agent.id, 'complete', 'first claim')
  await h.stopStep(1, 'Candidate A')
  assert.equal(h.runtime.runs.get(h.session.id).finishIntent, null)
  const pending = h.stopStep(2, 'Candidate B')
  h.clock.fireTimer(h.clock.activeTimers().find(timer => timer.delay === 30_000))
  await pending
  assert.equal(h.requests[1].signal.aborted, true)
  assert.equal(h.runtime.status(h.session.id).pauseReason, 'needs-review')
  assert.equal(h.runtime.status(h.session.id).work.reviews, 2)
  assert.equal(h.goals.createCalls.length, 0)
  await h.runtime.resume(h.session.id)
  assert.equal(h.runtime.status(h.session.id).work.reviews, 0)
})

test('repeated ineffective tools get an alternative strategy before pausing, never a silent model switch', async t => {
  const h = reviewHarness(t, 'run tests', [{ decision: 'revise', open: [1], reason: 'Check the fixture first.' }])
  for (let i = 1; i <= 5; i++) {
    h.observe('pwsh', { command: 'npm test' }, { exitCode: 1 })
    const next = await h.beforeStep()
    assert.equal(next.startsRequestSeries, true)
    if (i === 3) assert.match(h.runtime.timeContext(h.session.id), /Check the fixture first/)
  }
  assert.equal(h.requests.length, 1)
  assert.equal(h.runtime.status(h.session.id).pauseReason, 'no-progress')
  assert.equal(h.goals.createCalls.length, 0)
  assert.equal(h.runtime.store.readSnapshot(h.session.id).work.idle, 5)
})

test('work record survives restart with missing checks, and only the user can waive an obsolete check', async t => {
  const first = reviewHarness(t, 'Run tests', [])
  const id = first.session.id
  first.observe('bash', { command: 'pytest -q' }, { exitCode: 1 })
  first.runtime.dispose()
  const h = runtimeHarness(t, { store: first.runtime.store, agentAbsent: true, config: { autoResumeAfterRestart: false } })
  await h.runtime.restoreSuspended(makeRestoreController(h))
  assert.equal(h.runtime.status(id).work.state, 'failed')
  assert.match(h.runtime.command(invocation(h.agent, 'status')).text, /#1 \[failed\]/)
  assert.equal(h.runtime.command(invocation(h.agent, 'drop 1')).kind, 'success')
  assert.equal(h.runtime.status(id).work.required, 0)
  await h.runtime.resume(id)
  assert.match(h.runtime.timeContext(id), /Withdrawn checks/)
  assert.equal(h.runtime.store.readSnapshot(id).work.items[0].state, 'waived')
})
