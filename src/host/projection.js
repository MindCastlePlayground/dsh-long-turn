import { parseDurationMs } from './core.js'

const DEFAULT_BUDGET_MS = 24 * 60 * 60 * 1_000
const STATE_KEYS = [
  'active',
  'paused',
  'deadlineAt',
  'startedAt',
  'budgetMs',
  'pausedRemainingMs',
  'awaitingGoal',
  'ownedGoalId',
  'pendingCommandId',
  'pendingVerb',
  'pendingBudgetMs',
  'view',
]
const VIEW_KEYS = ['active', 'paused', 'deadlineAt', 'startedAt', 'budgetMs']
const PENDING_VERBS = new Set(['on', 'off', 'pause', 'resume', 'budget'])
const GOAL_TERMINAL_OPERATIONS = new Set(['pause', 'complete', 'block', 'clear'])

function isRecord(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function hasExactKeys(value, expected) {
  const keys = Object.keys(value)
  return keys.length === expected.length && expected.every((key) => Object.hasOwn(value, key))
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

function normalizeBudget(value) {
  return isFiniteNumber(value) && value > 0 ? value : DEFAULT_BUDGET_MS
}

function viewOf(state) {
  return {
    active: state.active,
    paused: state.paused,
    deadlineAt: state.deadlineAt,
    startedAt: state.startedAt,
    budgetMs: state.budgetMs,
  }
}

function initialState() {
  const state = {
    active: false,
    paused: false,
    deadlineAt: null,
    startedAt: null,
    budgetMs: null,
    pausedRemainingMs: null,
    awaitingGoal: false,
    ownedGoalId: null,
    pendingCommandId: null,
    pendingVerb: null,
    pendingBudgetMs: null,
    view: null,
  }
  state.view = viewOf(state)
  return state
}

function parseView(value) {
  if (
    !isRecord(value)
    || !hasExactKeys(value, VIEW_KEYS)
    || typeof value.active !== 'boolean'
    || typeof value.paused !== 'boolean'
  ) {
    throw new TypeError(
      'Invalid longTurn view: expected { active, paused, deadlineAt, startedAt, budgetMs }',
    )
  }
  if (!value.active) {
    if (
      value.paused
      || value.deadlineAt !== null
      || value.startedAt !== null
      || value.budgetMs !== null
    ) {
      throw new TypeError('Invalid longTurn view: inactive view must be unpaused with null timing')
    }
    return value
  }
  if (
    !isFiniteNumber(value.deadlineAt)
    || !isFiniteNumber(value.startedAt)
    || !isFiniteNumber(value.budgetMs)
    || value.budgetMs <= 0
    || value.deadlineAt < value.startedAt
  ) {
    throw new TypeError('Invalid longTurn view: active view needs finite timing')
  }
  return value
}

function parseState(value) {
  if (!isRecord(value) || !hasExactKeys(value, STATE_KEYS)) {
    throw new TypeError('Invalid longTurn state shape')
  }
  for (const key of ['active', 'paused', 'awaitingGoal']) {
    if (typeof value[key] !== 'boolean') {
      throw new TypeError(`Invalid longTurn state: ${key} must be a boolean`)
    }
  }
  const view = parseView(value.view)
  if (
    view.active !== value.active
    || view.paused !== value.paused
    || view.deadlineAt !== value.deadlineAt
    || view.startedAt !== value.startedAt
    || view.budgetMs !== value.budgetMs
  ) {
    throw new TypeError('Invalid longTurn state: view must match top-level run fields')
  }
  if (!value.active) {
    if (
      value.paused
      || value.deadlineAt !== null
      || value.startedAt !== null
      || value.budgetMs !== null
      || value.pausedRemainingMs !== null
      || value.awaitingGoal
      || value.ownedGoalId !== null
    ) {
      throw new TypeError('Invalid longTurn state: inactive state must have no run or goal data')
    }
  } else if (
    value.paused
      ? (!isFiniteNumber(value.pausedRemainingMs) || value.pausedRemainingMs < 0)
      : value.pausedRemainingMs !== null
  ) {
    throw new TypeError('Invalid longTurn state: pausedRemainingMs is inconsistent with paused')
  }
  if (value.ownedGoalId !== null && typeof value.ownedGoalId !== 'string') {
    throw new TypeError('Invalid longTurn state: ownedGoalId must be a string or null')
  }
  if (value.pendingCommandId === null) {
    if (value.pendingVerb !== null || value.pendingBudgetMs !== null) {
      throw new TypeError('Invalid longTurn state: pending fields are inconsistent')
    }
  } else {
    if (typeof value.pendingCommandId !== 'string') {
      throw new TypeError('Invalid longTurn state: pendingCommandId must be a string or null')
    }
    if (!PENDING_VERBS.has(value.pendingVerb)) {
      throw new TypeError('Invalid longTurn state: pendingVerb is invalid')
    }
    if (
      (value.pendingVerb === 'on' || value.pendingVerb === 'budget')
        ? value.pendingBudgetMs !== null && (!isFiniteNumber(value.pendingBudgetMs) || value.pendingBudgetMs <= 0)
        : value.pendingBudgetMs !== null
    ) {
      throw new TypeError('Invalid longTurn state: pendingBudgetMs is invalid')
    }
  }
  return value
}

function firstToken(args) {
  if (typeof args !== 'string') return ''
  const trimmed = args.trim()
  if (trimmed === '') return ''
  return trimmed.split(/\s+/u)[0]
}

function pendingOnBudget(args, defaultBudgetMs) {
  const parts = args.trim().split(/\s+/u)
  if (parts.length < 2 || parts[1] === 'text') return defaultBudgetMs
  try {
    return parts[1] === 'auto' ? 86_400_000 : parseDurationMs(parts[1])
  } catch {
    return null
  }
}

function pendingBudgetArg(args) {
  if (typeof args !== 'string') return null
  const parts = args.trim().split(/\s+/u)
  if (parts.length !== 2) return null
  try {
    return parts[1] === 'auto' ? 86_400_000 : parseDurationMs(parts[1])
  } catch {
    return null
  }
}

function clearPending(state) {
  if (
    state.pendingCommandId === null
    && state.pendingVerb === null
    && state.pendingBudgetMs === null
  ) {
    return state
  }
  return {
    ...state,
    pendingCommandId: null,
    pendingVerb: null,
    pendingBudgetMs: null,
  }
}

function goalIdFromEvent(data) {
  const candidates = [
    data?.goal?.id,
    data?.cleared?.id,
    data?.ref?.id,
    data?.goalId,
  ]
  for (const value of candidates) {
    if (typeof value === 'string') return value
  }
  return null
}

function applyEvent(state, event, defaultBudgetMs) {
  if (!event || typeof event.type !== 'string') return state

  if (event.type === 'command/run') {
    const data = event.data
    if (!data || data.name !== 'longturn') return state
    const verb = firstToken(data.args)
    if (!PENDING_VERBS.has(verb)) return state
    if (typeof data.commandId !== 'string') return state
    return {
      ...state,
      pendingCommandId: data.commandId,
      pendingVerb: verb,
      pendingBudgetMs: verb === 'on' && typeof data.args === 'string'
        ? pendingOnBudget(data.args, defaultBudgetMs)
        : verb === 'budget'
          ? pendingBudgetArg(data.args)
          : null,
    }
  }

  if (event.type === 'command/done') {
    const data = event.data
    if (!data || state.pendingCommandId === null || data.commandId !== state.pendingCommandId) {
      return state
    }
    if (data.kind !== 'success') return clearPending(state)
    const time = isFiniteNumber(event.time) ? event.time : 0
    const verb = state.pendingVerb
    if (verb === 'on') {
      const budgetMs = isFiniteNumber(state.pendingBudgetMs) && state.pendingBudgetMs > 0
        ? state.pendingBudgetMs
        : defaultBudgetMs
      const next = {
        ...state,
        active: true,
        paused: false,
        deadlineAt: time + budgetMs,
        startedAt: time,
        budgetMs,
        pausedRemainingMs: null,
        awaitingGoal: false,
        ownedGoalId: null,
        pendingCommandId: null,
        pendingVerb: null,
        pendingBudgetMs: null,
      }
      next.view = viewOf(next)
      return next
    }
    if (verb === 'off') return initialState()
    if (verb === 'pause') {
      if (!state.active || state.paused) return clearPending(state)
      const next = {
        ...state,
        paused: true,
        pausedRemainingMs: Math.max(0, state.deadlineAt - time),
        pendingCommandId: null,
        pendingVerb: null,
        pendingBudgetMs: null,
      }
      next.view = viewOf(next)
      return next
    }
    if (verb === 'resume') {
      if (!state.active || !state.paused) return clearPending(state)
      const remaining = isFiniteNumber(state.pausedRemainingMs) ? state.pausedRemainingMs : 0
      const next = {
        ...state,
        paused: false,
        deadlineAt: time + remaining,
        pausedRemainingMs: null,
        pendingCommandId: null,
        pendingVerb: null,
        pendingBudgetMs: null,
      }
      next.view = viewOf(next)
      return next
    }
    if (verb === 'budget') {
      const budgetMs = state.pendingBudgetMs
      if (!state.active || !isFiniteNumber(budgetMs) || budgetMs <= 0) {
        return clearPending(state)
      }
      const next = {
        ...state,
        budgetMs,
        ...(state.paused
          ? { pausedRemainingMs: budgetMs }
          : { deadlineAt: time + budgetMs }),
        pendingCommandId: null,
        pendingVerb: null,
        pendingBudgetMs: null,
      }
      next.view = viewOf(next)
      return next
    }
    return clearPending(state)
  }

  if (event.type === 'goal/change' && state.active === true) {
    const data = event.data
    const operation = data?.operation
    if (operation === 'create') {
      if (state.ownedGoalId !== null || state.awaitingGoal !== true) return state
      const goalId = goalIdFromEvent(data)
      if (goalId === null) return state
      return {
        ...state,
        ownedGoalId: goalId,
        awaitingGoal: false,
      }
    }
    if (GOAL_TERMINAL_OPERATIONS.has(operation)) {
      const goalId = goalIdFromEvent(data)
      if (state.ownedGoalId === null || goalId !== state.ownedGoalId) return state
      return initialState()
    }
  }

  if (
    event.type === 'user/message'
    && state.active === true
    && state.paused !== true
    && state.ownedGoalId === null
    && event.data?.source?.kind === 'user'
    && typeof event.data.source.rpcId === 'string'
  ) {
    if (state.awaitingGoal) return state
    return {
      ...state,
      awaitingGoal: true,
    }
  }

  return state
}

export function applyPersistentModeEvent(state, event, options = {}) {
  const configured = typeof options === 'number'
    ? options
    : (options && typeof options === 'object' ? options.defaultBudgetMs : undefined)
  return applyEvent(state, event, normalizeBudget(configured))
}

export function createPersistentModeProjection(options = {}) {
  const defaultBudgetMs = normalizeBudget(options?.defaultBudgetMs)
  return {
    key: 'longTurn',
    stateVersion: 3,
    stateSchema: {
      parse: parseState,
    },
    init() {
      return initialState()
    },
    apply(state, event) {
      return applyEvent(state, event, defaultBudgetMs)
    },
    wire: {
      viewSchema: {
        parse: parseView,
      },
      view(state) {
        return state.view
      },
    },
  }
}

export const persistentModeProjection = createPersistentModeProjection()
