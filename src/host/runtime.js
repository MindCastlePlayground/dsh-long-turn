import fs from 'node:fs'
import path from 'node:path'
import {
  HOUR,
  MINUTE,
  formatRemaining,
  parseDurationMs,
  remainingMs,
} from './core.js'
import { RunStore } from './store.js'

export const MAX_CHECKPOINT_LENGTH = 16_000
export const MAX_WAIT_SECONDS = 86_400

const RESTORABLE_SNAPSHOT_STATUSES = new Set(['armed', 'running', 'suspended', 'paused'])

const DEFAULT_BUDGET_MS = 24 * HOUR
const DAY = 24 * HOUR
const DEFAULT_WRAP_UP_BEFORE_MS = 5 * MINUTE
const DEFAULT_WATCH_INTERVAL_MS = 1_000
const DEFAULT_MAX_GOAL_ROUNDS = 64
const MAX_TIMEOUT_DELAY = 2_147_483_647
const EXPIRY_RETRY_DELAY_MS = 1_000
const ACTIVE_PHASES = new Set(['armed', 'running'])
const TERMINAL_PHASES = new Set(['expired', 'stopped', 'complete'])
const ATTACHMENT_OBJECTIVE = "Continue the task from the user's attachments."
const ASSISTANT_CHECKPOINT_LIMIT = 4_000
const USAGE = 'Usage: /persistent on [duration] | off | pause | resume | wake | budget <duration> | cleanup [days] | status'
const ALREADY_OFF = 'Persistent mode is already off.'
const STOPPED_TEXT = 'Persistent mode stopped.'
const DISPOSED_TEXT = 'Persistent mode runtime is disposed'
export const DEFAULT_SUBAGENT_RECOVERY_MESSAGE = '[Persistent Mode recovery] The host restarted while you were working and your previous turn was interrupted. Resume your assigned task from the saved conversation and current workspace. Re-check uncertain side effects before retrying; do not redo completed work. Report your result as usual.'

function isActivePhase(phase) {
  return ACTIVE_PHASES.has(phase)
}

function errorMessage(error) {
  if (error instanceof Error && error.message) return error.message
  if (typeof error === 'string' && error.length > 0) return error
  try {
    const text = String(error)
    return text.length > 0 ? text : 'Unknown error'
  } catch {
    return 'Unknown error'
  }
}

function errorCode(error) {
  return error && typeof error === 'object' && typeof error.code === 'string'
    ? error.code
    : null
}

function createAbortError() {
  const error = new Error('The wait was aborted')
  error.name = 'AbortError'
  return error
}

export class PersistentRuntime {
  constructor(ctx, config = {}, deps = {}) {
    this.ctx = ctx
    this.config = config ?? {}
    this.deps = {
      now: typeof deps.now === 'function' ? deps.now : () => Date.now(),
      setTimeout: typeof deps.setTimeout === 'function'
        ? deps.setTimeout
        : (callback, delay) => globalThis.setTimeout(callback, delay),
      clearTimeout: typeof deps.clearTimeout === 'function'
        ? deps.clearTimeout
        : (handle) => globalThis.clearTimeout(handle),
      queueMicrotask: typeof deps.queueMicrotask === 'function'
        ? deps.queueMicrotask
        : (callback) => globalThis.queueMicrotask(callback),
    }
    const stateRoot = this.config.stateRoot
      ?? this.config.storeRoot
      ?? this.config.root
      ?? deps.stateRoot
      ?? deps.root
    this.store = deps.store
      ?? deps.runStore
      ?? new RunStore(stateRoot === undefined ? {} : { root: stateRoot })
    this.runs = new Map()
    this._restoring = new Set()
    this._recoveryControllers = new Map()
    this.disposers = []
    this.disposed = false

    this.defaultBudgetMs = this._resolveDefaultBudget(this.config.defaultBudget)
    this.defaultMaxGoalRounds = this._resolveDefaultMaxGoalRounds(
      this.config.defaultMaxGoalRounds,
    )
    this.wrapUpBeforeMs = this._resolveWrapUpBefore(this.config.wrapUpBefore)
    this.watchIntervalMs = this._resolveWatchIntervalMs(this.config.watchIntervalMs)
    this.autoReconstructSubagents = this.config.autoReconstructSubagents !== false
    this.subagentRecoveryMessage = typeof this.config.subagentRecoveryMessage === 'string'
      && this.config.subagentRecoveryMessage.trim().length > 0
      ? this.config.subagentRecoveryMessage
      : DEFAULT_SUBAGENT_RECOVERY_MESSAGE
    this._attach()
  }

  _warn(message, error) {
    try {
      const logger = this.ctx?.logger
      if (!logger || typeof logger.warn !== 'function') return
      if (error === undefined) {
        logger.warn(`[dsh-persistent-mode] ${message}`)
      } else {
        logger.warn(`[dsh-persistent-mode] ${message}: ${errorMessage(error)}`, error)
      }
    } catch {
      // Logging must never break command, timer, or event handling.
    }
  }

  _resolveDefaultBudget(raw) {
    if (raw === undefined) return DEFAULT_BUDGET_MS
    if (typeof raw !== 'string' || raw.length === 0) {
      this._warn('Invalid defaultBudget config; falling back to 24h')
      return DEFAULT_BUDGET_MS
    }
    try {
      return parseDurationMs(raw)
    } catch (error) {
      this._warn('Invalid defaultBudget config; falling back to 24h', error)
      return DEFAULT_BUDGET_MS
    }
  }

  _resolveDefaultMaxGoalRounds(raw) {
    if (raw === undefined) return DEFAULT_MAX_GOAL_ROUNDS
    if (Number.isSafeInteger(raw) && raw > 0) return raw
    this._warn(`Invalid defaultMaxGoalRounds config; falling back to ${DEFAULT_MAX_GOAL_ROUNDS}`)
    return DEFAULT_MAX_GOAL_ROUNDS
  }

  _resolveWrapUpBefore(raw) {
    if (raw === undefined) return DEFAULT_WRAP_UP_BEFORE_MS
    if (raw === 0 || raw === '0' || raw === '0s') return 0
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw
    if (typeof raw === 'string' && raw.length > 0) {
      try {
        return parseDurationMs(raw)
      } catch (error) {
        this._warn('Invalid wrapUpBefore config; falling back to 5m', error)
        return DEFAULT_WRAP_UP_BEFORE_MS
      }
    }
    this._warn('Invalid wrapUpBefore config; falling back to 5m')
    return DEFAULT_WRAP_UP_BEFORE_MS
  }

  _resolveWatchIntervalMs(raw) {
    if (raw === undefined) return DEFAULT_WATCH_INTERVAL_MS
    if (Number.isFinite(raw) && raw > 0) return raw
    this._warn(`Invalid watchIntervalMs config; falling back to ${DEFAULT_WATCH_INTERVAL_MS}`)
    return DEFAULT_WATCH_INTERVAL_MS
  }

  _attach() {
    const on = this.ctx?.on
    if (typeof on !== 'function') return
    const bind = (event, handler) => {
      const wrapped = (...args) => {
        try {
          handler(...args)
        } catch (error) {
          this._warn(`Unhandled error while handling ${event}`, error)
        }
      }
      let disposer
      try {
        disposer = on.call(this.ctx, event, wrapped)
      } catch (error) {
        this._warn(`Failed to subscribe to ${event}`, error)
        return
      }
      if (typeof disposer === 'function') this.disposers.push(disposer)
    }

    bind('agent/inbox/inserted', (payload, maybeMessage) => {
      if (maybeMessage !== undefined) {
        this.onInboxInserted(payload, maybeMessage)
      } else {
        this.onInboxInserted(payload?.agent, payload?.message)
      }
    })
    bind('agent/inbox/discarded', (payload, maybeMessage) => {
      if (maybeMessage !== undefined) {
        this.onInboxDiscarded(payload, maybeMessage)
      } else {
        this.onInboxDiscarded(payload?.agent, payload?.message)
      }
    })
    bind('agent/inbox/claimed', (payload, maybeMessage) => {
      if (maybeMessage !== undefined) {
        this.onInboxClaimed(payload, maybeMessage)
      } else {
        this.onInboxClaimed(payload?.agent, payload?.message)
      }
    })
    bind('session/event', (session, event) => {
      this.onSessionEvent(session, event)
    })
    bind('goal/changed', (payload, maybeChange) => {
      if (maybeChange !== undefined) {
        this.onGoalChanged(payload, maybeChange)
      } else {
        this.onGoalChanged(payload?.agent, payload?.change)
      }
    })
    bind('goal/activation-changed', (payload) => {
      this.onGoalActivationChanged(payload)
    })
    bind('subagent/start', (payload) => {
      this.onSubagentStart(payload)
    })
    bind('subagent/end', (payload) => {
      this.onSubagentEnd(payload)
    })
  }

  _clearTimer(run) {
    const timer = run.timer
    if (timer === null || timer === undefined) return
    run.timer = null
    try {
      this.deps.clearTimeout(timer)
    } catch (error) {
      this._warn('Failed to clear the Persistent mode expiry timer', error)
    }
  }

  _clearWrapUpTimer(run) {
    const timer = run.wrapUpTimer
    if (timer === null || timer === undefined) return
    run.wrapUpTimer = null
    try {
      this.deps.clearTimeout(timer)
    } catch (error) {
      this._warn('Failed to clear the Persistent mode wrap-up timer', error)
    }
  }

  _scheduleWrapUp(run, options = {}) {
    const persist = options?.persist !== false
    const throwOnError = options?.throwOnError === true
    this._clearWrapUpTimer(run)
    if (this.disposed || !isActivePhase(run.phase) || run.paused) return
    if (this.runs.get(run.sessionId) !== run) return
    const before = this.wrapUpBeforeMs
    if (!(before > 0) || run.budgetMs < before) {
      run.wrapUp = false
      return
    }
    const now = this.deps.now()
    const wrapAt = run.deadlineAt - before
    if (now >= wrapAt) {
      if (!run.wrapUp) {
        run.wrapUp = true
        if (persist) this._writeSnapshot(run)
      }
      return
    }
    run.wrapUp = false
    const wait = Math.max(0, Math.min(wrapAt - now, MAX_TIMEOUT_DELAY))
    let handle
    try {
      handle = this.deps.setTimeout(() => {
        try {
          if (this.disposed || this.runs.get(run.sessionId) !== run) return
          if (!isActivePhase(run.phase) || run.paused) return
          const leftToWrap = run.deadlineAt - this.wrapUpBeforeMs - this.deps.now()
          if (leftToWrap <= 0) {
            if (!run.wrapUp) {
              run.wrapUp = true
              this._writeSnapshot(run)
            }
          } else {
            this._scheduleWrapUp(run)
          }
        } catch (error) {
          this._warn('Persistent mode wrap-up timer failed', error)
        }
      }, wait)
    } catch (error) {
      if (throwOnError) throw error
      this._warn('Failed to schedule Persistent mode wrap-up timer', error)
      return
    }
    if (
      run.wrapUpTimer === null
      && !this.disposed
      && this.runs.get(run.sessionId) === run
      && isActivePhase(run.phase)
      && !run.paused
    ) {
      run.wrapUpTimer = handle
    } else {
      try {
        this.deps.clearTimeout(handle)
      } catch (error) {
        this._warn('Failed to discard a stale Persistent mode wrap-up timer', error)
      }
    }
  }

  _scheduleExpiry(run, delay) {
    if (this.disposed || !isActivePhase(run.phase) || run.paused) return
    if (this.runs.get(run.sessionId) !== run) return
    this._clearTimer(run)

    const left = run.deadlineAt - this.deps.now()
    const requested = delay === undefined ? left : Math.min(delay, left)
    const wait = Math.max(0, Math.min(requested, MAX_TIMEOUT_DELAY))

    const handle = this.deps.setTimeout(() => {
      try {
        if (this.disposed || this.runs.get(run.sessionId) !== run) return
        if (!isActivePhase(run.phase) || run.paused) return
        const remaining = run.deadlineAt - this.deps.now()
        if (remaining <= 0) {
          this.expire(run.sessionId)
        } else {
          this._scheduleExpiry(run, remaining)
        }
      } catch (error) {
        this._warn('Persistent mode expiry timer failed', error)
      }
    }, wait)

    if (
      run.timer === null
      && !this.disposed
      && this.runs.get(run.sessionId) === run
      && isActivePhase(run.phase)
      && !run.paused
    ) {
      run.timer = handle
    } else {
      try {
        this.deps.clearTimeout(handle)
      } catch (error) {
        this._warn('Failed to discard a stale Persistent mode expiry timer', error)
      }
    }
  }

  _scheduleExpiryRetry(run) {
    if (this.disposed || !isActivePhase(run.phase) || run.paused) return
    if (this.runs.get(run.sessionId) !== run) return
    this._clearTimer(run)

    const handle = this.deps.setTimeout(() => {
      try {
        if (this.disposed || this.runs.get(run.sessionId) !== run) return
        if (!isActivePhase(run.phase) || run.paused) return
        const remaining = run.deadlineAt - this.deps.now()
        if (remaining > 0) {
          this._scheduleExpiry(run, remaining)
        } else {
          this.expire(run.sessionId)
        }
      } catch (error) {
        this._warn('Persistent mode expiry retry failed', error)
        if (this.runs.get(run.sessionId) === run && isActivePhase(run.phase) && !run.paused) {
          try {
            this._scheduleExpiryRetry(run)
          } catch (retryError) {
            this._warn('Failed to reschedule Persistent mode expiry retry', retryError)
          }
        }
      }
    }, EXPIRY_RETRY_DELAY_MS)

    if (
      run.timer === null
      && !this.disposed
      && this.runs.get(run.sessionId) === run
      && isActivePhase(run.phase)
      && !run.paused
    ) {
      run.timer = handle
    } else {
      try {
        this.deps.clearTimeout(handle)
      } catch (error) {
        this._warn('Failed to discard a stale Persistent mode expiry retry timer', error)
      }
    }
  }

  _statusText(sessionId) {
    const run = this.runs.get(sessionId)
    if (!run) return 'Persistent mode is off.'
    if (isActivePhase(run.phase) && !run.paused) this._refreshFromGoal(run)
    if (run.paused) {
      return [
        'Persistent mode is paused.',
        ...(run.pauseReason === 'repeated-reply' ? ['Three automatic rounds repeated a reply without using tools.'] : []),
        `Remaining: ${formatRemaining(run.pausedRemainingMs ?? 0)}.`,
        `Budget: ${formatRemaining(run.budgetMs)}.`,
        `Goal: ${run.goalId ?? 'none'}.`,
        `Rounds left: ${this.roundsLeft(sessionId)}.`,
      ].join(' ')
    }
    if (!isActivePhase(run.phase)) {
      let text = `Persistent mode is ${run.phase}.`
      if (run.goalId) text += ` Goal: ${run.goalId}.`
      text += ` Rounds left: ${this.roundsLeft(sessionId)}.`
      return text
    }
    const left = remainingMs(run, this.deps.now())
    const deadline = new Date(run.deadlineAt).toISOString()
    return [
      `Persistent mode is ${run.phase}.`,
      `Remaining: ${formatRemaining(left)}.`,
      `Deadline: ${deadline}.`,
      ...(run.resting ? [`Resting until ${new Date(run.resting.until).toISOString()}: ${run.resting.reason}`] : []),
      `Budget: ${formatRemaining(run.budgetMs)}.`,
      `Goal: ${run.goalId ?? 'none'}.`,
      `Rounds left: ${this.roundsLeft(sessionId)}.`,
    ].join(' ')
  }

  command(invocation) {
    try {
      if (this.disposed) return { kind: 'error', text: DISPOSED_TEXT }
      if (!invocation || !invocation.agent || typeof invocation.agent.id !== 'string') {
        return { kind: 'error', text: 'Invalid persistent command invocation.' }
      }
      const agent = invocation.agent
      const sessionId = agent.id
      const rawInput = typeof invocation.rawInput === 'string'
        ? invocation.rawInput.trim()
        : ''

      if (rawInput === '' || rawInput === 'status') {
        return { kind: 'success', text: this._statusText(sessionId) }
      }

      if (rawInput === 'off') {
        const run = this.runs.get(sessionId)
        if (!run) {
          return { kind: 'success', text: ALREADY_OFF }
        }
        if (!isActivePhase(run.phase)) {
          return { kind: 'success', text: `Persistent mode is ${run.phase}.` }
        }
        const stopped = this.stopRun(sessionId, 'stopped', { syncLog: false })
        if (!stopped) {
          const reason = this.runs.get(sessionId)?.lastError
          return {
            kind: 'error',
            text: reason
              ? `Failed to stop Persistent mode: ${reason}`
              : 'Failed to stop Persistent mode.',
          }
        }
        return { kind: 'success', text: STOPPED_TEXT }
      }

      if (rawInput === 'wake') {
        const run = this.runs.get(sessionId)
        if (!run?.resting || run.agent !== agent || !this.isActive(sessionId)) {
          return { kind: 'error', text: 'No active wait in this session.' }
        }
        this._wakeWaiters(run, 'wake')
        return { kind: 'success', text: 'Persistent wait interrupted.' }
      }

      if (rawInput === 'pause') return this.pause(sessionId)
      if (rawInput === 'resume') return this.resume(sessionId)

      const budgetMatch = /^budget\s+(\S+)$/.exec(rawInput)
      if (budgetMatch) {
        const run = this.runs.get(sessionId)
        if (!run || !isActivePhase(run.phase)) {
          return {
            kind: 'error',
            text: 'Persistent mode is not active. Turn it on first with /persistent on.',
          }
        }
        let duration
        try {
          duration = parseDurationMs(budgetMatch[1])
        } catch (error) {
          return { kind: 'error', text: errorMessage(error) }
        }
        return this.updateBudget(sessionId, duration)
      }

      if (rawInput === 'cleanup' || rawInput.startsWith('cleanup ')) {
        const cleanupMatch = /^cleanup(?:\s+(\S+))?$/.exec(rawInput)
        if (!cleanupMatch) return { kind: 'error', text: USAGE }
        const days = cleanupMatch[1] === undefined ? 30 : Number(cleanupMatch[1])
        if (!Number.isSafeInteger(days) || days < 0) {
          return {
            kind: 'error',
            text: 'Cleanup days must be a non-negative whole number.',
          }
        }
        return this.cleanupRuns(days)
      }

      const onMatch = /^on(?:\s+(\S+))?$/.exec(rawInput)
      if (!onMatch) return { kind: 'error', text: USAGE }

      const existingRun = this.runs.get(sessionId)
      if (existingRun && isActivePhase(existingRun.phase)) {
        return {
          kind: 'error',
          text: 'Persistent mode is already active. Turn it off first with /persistent off.',
        }
      }

      let budgetMs
      if (onMatch[1] === undefined) {
        budgetMs = this.defaultBudgetMs
      } else {
        try {
          budgetMs = parseDurationMs(onMatch[1])
        } catch (error) {
          return { kind: 'error', text: errorMessage(error) }
        }
      }

      if (this.ctx?.agents?.get?.(sessionId) !== agent) {
        return {
          kind: 'error',
          text: 'The session is no longer live; Persistent mode cannot be armed.',
        }
      }

      const existingGoal = this.ctx.goals.get(agent)
      if (existingGoal && existingGoal.phase !== 'complete') {
        const previousRun = this.runs.get(sessionId)
        const replaceableOwnedGoal = previousRun?.goalId === existingGoal.id
          && (existingGoal.phase === 'paused' || existingGoal.phase === 'blocked')
        if (!replaceableOwnedGoal) {
          return {
            kind: 'error',
            text: 'An unfinished goal already exists for this session. Complete or clear it before enabling Persistent mode.',
          }
        }
        try {
          this.ctx.goals.clear(agent, {
            id: existingGoal.id,
            revision: existingGoal.revision,
          })
        } catch (error) {
          return {
            kind: 'error',
            text: `Failed to clear the previous Persistent mode goal: ${errorMessage(error)}`,
          }
        }
      }

      const now = this.deps.now()
      const run = {
        sessionId,
        phase: 'armed',
        budgetMs,
        startedAt: now,
        deadlineAt: now + budgetMs,
        goalId: null,
        candidateIds: new Set(),
        timer: null,
        agent,
        lastError: null,
        offLogQueued: false,
        disarmedByGoal: false,
        objective: null,
        goalRef: null,
        statePath: this.store.statePath(sessionId),
        checkpointText: null,
        checkpointUpdatedAt: null,
        resting: null,
        waiters: new Set(),
        pendingUserIds: new Set(),
        paused: false,
        pausedRemainingMs: null,
        wrapUp: false,
        wrapUpTimer: null,
        lastAssistantText: null,
        lastAssistantAt: null,
        lastExplicitCheckpointAt: null,
        lastAutoCheckpointAt: null,
        explicitCheckpointThisTurn: false,
        currentTurn: null,
        recoveredFromRestart: false,
        activeSubagentIds: new Set(),
        recoveredSubagentIds: new Set(),
        recoveryInFlight: new Set(),
        lastSubagentRecovery: null,
      }
      this.runs.set(sessionId, run)
      try {
        this._scheduleExpiry(run, budgetMs)
      } catch (error) {
        run.phase = 'stopped'
        run.lastError = errorMessage(error)
        this.runs.delete(sessionId)
        this._warn('Failed to schedule Persistent mode expiry', error)
        return {
          kind: 'error',
          text: `Failed to schedule Persistent mode expiry: ${errorMessage(error)}`,
        }
      }
      this._scheduleWrapUp(run)
      this._writeSnapshot(run)

      return {
        kind: 'success',
        text: [
          'Persistent mode is armed.',
          `Remaining: ${formatRemaining(budgetMs)}.`,
          `Deadline: ${new Date(run.deadlineAt).toISOString()}.`,
          'Goal: none.',
        ].join(' '),
      }
    } catch (error) {
      return { kind: 'error', text: errorMessage(error) }
    }
  }

  updateBudget(sessionId, duration) {
    const run = this.runs.get(sessionId)
    if (!run || !isActivePhase(run.phase)) {
      return {
        kind: 'error',
        text: 'Persistent mode is not active. Turn it on first with /persistent on.',
      }
    }
    const successText = () => (
      `Persistent budget updated. Remaining: ${formatRemaining(duration)}. Deadline: ${new Date(run.deadlineAt).toISOString()}.`
    )
    if (run.paused) {
      run.budgetMs = duration
      run.pausedRemainingMs = duration
      run.lastError = null
      this._finalizeState(run, 'paused', { previousPhase: run.phase })
      return { kind: 'success', text: successText() }
    }

    const previous = {
      budgetMs: run.budgetMs,
      deadlineAt: run.deadlineAt,
      wrapUp: run.wrapUp,
      lastError: run.lastError,
    }
    const now = this.deps.now()
    this._clearTimer(run)
    this._clearWrapUpTimer(run)
    run.budgetMs = duration
    run.deadlineAt = now + duration
    run.lastError = null
    try {
      this._scheduleExpiry(run, duration)
      this._scheduleWrapUp(run, { persist: false, throwOnError: true })
    } catch (error) {
      this._clearTimer(run)
      this._clearWrapUpTimer(run)
      run.budgetMs = previous.budgetMs
      run.deadlineAt = previous.deadlineAt
      run.wrapUp = previous.wrapUp
      run.lastError = previous.lastError
      try {
        this._scheduleExpiry(run, Math.max(0, previous.deadlineAt - now))
      } catch (rollbackError) {
        this._warn('Failed to restore the Persistent mode expiry timer after budget failure', rollbackError)
      }
      try {
        this._scheduleWrapUp(run)
      } catch (rollbackError) {
        this._warn('Failed to restore the Persistent mode wrap-up timer after budget failure', rollbackError)
      }
      this._warn('Failed to schedule Persistent mode timers while updating budget', error)
      return {
        kind: 'error',
        text: `Failed to update Persistent budget: ${errorMessage(error)}`,
      }
    }
    this._finalizeState(run)
    return { kind: 'success', text: successText() }
  }

  pause(sessionId, reason = null) {
    const run = this.runs.get(sessionId)
    if (!run || !isActivePhase(run.phase)) {
      return { kind: 'error', text: 'Persistent mode is not active.' }
    }
    if (run.paused) {
      return { kind: 'error', text: 'Persistent mode is already paused.' }
    }
    this._abortSubagentRecovery(sessionId)
    const now = this.deps.now()
    const pausedRemainingMs = Math.max(0, run.deadlineAt - now)
    this._clearTimer(run)
    this._clearWrapUpTimer(run)
    run.paused = true
    run.pausedRemainingMs = pausedRemainingMs
    run.lastError = null

    let disarmError = null
    if (run.goalId && run.agent) {
      try {
        const live = this.ctx?.agents?.get?.(sessionId)
        if (live === run.agent) {
          const goal = this.ctx.goals.get(run.agent)
          if (
            goal
            && goal.id === run.goalId
            && goal.phase === 'active'
            && goal.activation !== 'disarmed'
          ) {
            this.ctx.goals.disarm(run.agent)
          }
        }
      } catch (error) {
        disarmError = error
      }
    }
    if (disarmError !== null) {
      run.paused = false
      run.pausedRemainingMs = null
      run.wrapUpTimer = null
      try {
        this._scheduleExpiry(run)
        this._scheduleWrapUp(run)
      } catch (error) {
        this._warn('Failed to reschedule timers after pause failure', error)
      }
      this._warn('Failed to disarm the goal while pausing Persistent mode', disarmError)
      return {
        kind: 'error',
        text: `Failed to pause Persistent mode: ${errorMessage(disarmError)}`,
      }
    }

    run.pauseReason = reason
    run.repeatedReply = null
    this._wakeWaiters(run, 'paused')
    this._finalizeState(run, 'paused', { previousPhase: run.phase })
    if (reason !== 'repeated-reply' && run.phase === 'running' && typeof run.agent?.cancel === 'function') {
      try {
        const pending = run.agent.cancel({ kind: 'user' }, { keepInbox: true })
        if (pending && typeof pending.catch === 'function') {
          pending.catch((error) => {
            this._warn('Failed to cancel the running turn while pausing Persistent mode', error)
          })
        }
      } catch (error) {
        this._warn('Failed to cancel the running turn while pausing Persistent mode', error)
      }
    }
    return {
      kind: 'success',
      text: `Persistent mode paused. Remaining: ${formatRemaining(pausedRemainingMs)}.`,
    }
  }

  _shouldReconstructSubagents(run) {
    if (!this.autoReconstructSubagents || this.disposed) return false
    if (!run || !(run.activeSubagentIds instanceof Set) || run.activeSubagentIds.size === 0) {
      return false
    }
    const subagents = this._optionalService('subagents')
    return Boolean(
      subagents
      && typeof subagents.listDescendants === 'function'
      && typeof subagents.sendMessage === 'function',
    )
  }

  resume(sessionId) {
    const run = this.runs.get(sessionId)
    if (
      !run
      || !isActivePhase(run.phase)
      || run.paused !== true
      || !this._shouldReconstructSubagents(run)
    ) {
      return this._resumeNow(sessionId)
    }
    return (async () => {
      try {
        await this.reconstructSubagents(run, run.agent)
      } catch (error) {
        this._warn('Subagent reconstruction failed before resuming Persistent mode', error)
      }
      if (this.disposed) {
        return { kind: 'error', text: DISPOSED_TEXT }
      }
      return this._resumeNow(sessionId)
    })()
  }

  _resumeNow(sessionId) {
    const run = this.runs.get(sessionId)
    if (!run || !isActivePhase(run.phase)) {
      return { kind: 'error', text: 'Persistent mode is not active.' }
    }
    if (!run.paused) {
      return { kind: 'error', text: 'Persistent mode is not paused.' }
    }

    let goal = null
    let agent = null
    if (run.goalId !== null && run.agent) {
      agent = run.agent
      let live
      try {
        live = this.ctx?.agents?.get?.(sessionId)
      } catch (error) {
        return {
          kind: 'error',
          text: `Failed to verify the live agent while resuming: ${errorMessage(error)}`,
        }
      }
      if (live !== agent) {
        return {
          kind: 'error',
          text: 'The session is no longer live; Persistent mode cannot resume.',
        }
      }
      try {
        goal = this.ctx.goals.get(agent)
      } catch (error) {
        return {
          kind: 'error',
          text: `Failed to inspect the goal while resuming: ${errorMessage(error)}`,
        }
      }
      if (!goal || goal.id !== run.goalId) {
        return {
          kind: 'error',
          text: 'The Persistent mode goal is missing; it cannot resume. Turn Persistent mode off instead.',
        }
      }
      if (goal.phase === 'complete') {
        this._terminateRun(run, 'complete')
        return {
          kind: 'error',
          text: 'The Persistent mode goal is complete; the run was finalized.',
        }
      }
      if (goal.phase !== 'active') {
        return {
          kind: 'error',
          text: `The Persistent mode goal is ${goal.phase}; it cannot resume.`,
        }
      }
    }

    const now = this.deps.now()
    const remaining = Number.isFinite(run.pausedRemainingMs)
      ? Math.max(0, run.pausedRemainingMs)
      : Math.max(0, run.deadlineAt - now)
    const previousDeadlineAt = run.deadlineAt
    const previousPausedRemainingMs = run.pausedRemainingMs
    const previousWrapUp = run.wrapUp
    const previousLastError = run.lastError
    run.paused = false
    run.pausedRemainingMs = null
    run.deadlineAt = now + remaining
    run.lastError = null
    const restorePaused = () => {
      this._clearTimer(run)
      this._clearWrapUpTimer(run)
      run.paused = true
      run.pausedRemainingMs = previousPausedRemainingMs
      run.deadlineAt = previousDeadlineAt
      run.wrapUp = previousWrapUp
      run.lastError = previousLastError
    }
    try {
      this._scheduleExpiry(run, remaining)
      this._scheduleWrapUp(run, { persist: false, throwOnError: true })
    } catch (error) {
      restorePaused()
      this._warn('Failed to schedule Persistent mode timers while resuming', error)
      return {
        kind: 'error',
        text: `Failed to resume Persistent mode: ${errorMessage(error)}`,
      }
    }

    let resumedGoal = goal
    if (goal !== null && goal.activation !== 'armed') {
      try {
        const resumed = this.ctx.goals.resume(agent, {
          id: goal.id,
          revision: goal.revision,
        })
        if (resumed && typeof resumed === 'object') resumedGoal = resumed
        else {
          try {
            const latest = this.ctx?.goals?.get?.(agent)
            if (latest && latest.id === run.goalId) resumedGoal = latest
          } catch {
            // Keep the active goal view returned before resume.
          }
        }
      } catch (error) {
        restorePaused()
        this._warn('Failed to resume the goal for Persistent mode', error)
        return {
          kind: 'error',
          text: `Failed to resume the Persistent mode goal: ${errorMessage(error)}`,
        }
      }
    }
    run.pauseReason = null
    if (resumedGoal !== null) {
      run.goalRef = { id: resumedGoal.id, revision: resumedGoal.revision }
      run.agent = agent
    }
    this._finalizeState(run)
    return {
      kind: 'success',
      text: `Persistent mode resumed. Remaining: ${formatRemaining(remaining)}.`,
    }
  }

  cleanupRuns(days) {
    try {
      const activeSessionIds = new Set([...this.runs.keys(), ...this._restoring])
      const outcome = this.store.cleanup({
        olderThanMs: days * DAY,
        now: this.deps.now(),
        activeSessionIds,
      })
      const removed = Array.isArray(outcome?.removed) ? outcome.removed : []
      const kept = Array.isArray(outcome?.kept) ? outcome.kept : []
      return {
        kind: 'success',
        text: [
          `Cleanup complete. Removed: ${removed.length}. Kept: ${kept.length}.`,
          removed.length > 0 ? `Removed runs: ${removed.join(', ')}.` : 'Removed runs: none.',
        ].join(' '),
      }
    } catch (error) {
      return { kind: 'error', text: `Cleanup failed: ${errorMessage(error)}` }
    }
  }

  _optionalService(name) {
    try {
      if (typeof this.ctx?.get === 'function') {
        const service = this.ctx.get(name)
        if (service !== undefined && service !== null) return service
      }
    } catch {
      // Optional services are best-effort capability seams.
    }
    try {
      const fallback = this.ctx?.[name]
      return fallback === undefined || fallback === null ? undefined : fallback
    } catch {
      return undefined
    }
  }

  _abortSubagentRecovery(sessionId) {
    const entry = this._recoveryControllers.get(sessionId)
    if (!entry) return
    this._recoveryControllers.delete(sessionId)
    try {
      entry.controller.abort()
    } catch {
      // Aborting an already-aborted signal is harmless.
    }
  }

  onSubagentStart(info) {
    if (this.disposed || !info || typeof info !== 'object') return
    if (typeof info.id !== 'string' || info.id.length === 0) return
    if (typeof info.parentSessionId !== 'string' || info.parentSessionId.length === 0) return
    if (info.local !== true) return
    for (const run of this.runs.values()) {
      if (!isActivePhase(run.phase)) continue
      if (!(run.activeSubagentIds instanceof Set)) continue
      const direct = info.parentSessionId === run.sessionId
      const nested = run.activeSubagentIds.has(info.parentSessionId)
        || run.recoveryInFlight?.has?.(info.parentSessionId) === true
      if (!direct && !nested) continue
      if (run.activeSubagentIds.has(info.id)) continue
      run.activeSubagentIds.add(info.id)
      this._writeSnapshot(run)
    }
  }

  onSubagentEnd(info) {
    if (this.disposed || !info || typeof info !== 'object') return
    if (typeof info.id !== 'string' || info.id.length === 0) return
    for (const run of this.runs.values()) {
      if (!isActivePhase(run.phase)) continue
      if (!(run.activeSubagentIds instanceof Set)) continue
      if (!run.activeSubagentIds.delete(info.id)) continue
      this._writeSnapshot(run)
    }
  }

  _emptySubagentRecoveryReport() {
    return { scanned: 0, resumed: [], skipped: [], errors: [] }
  }

  _disposeSubagentObservation(observation) {
    if (!observation) return
    try {
      if (typeof observation.dispose === 'function') {
        const result = observation.dispose()
        if (result && typeof result.catch === 'function') {
          result.catch((error) => this._warn('Failed to dispose a subagent observation', error))
        }
      } else if (typeof observation[Symbol.dispose] === 'function') {
        observation[Symbol.dispose]()
      }
    } catch (error) {
      this._warn('Failed to dispose a subagent observation', error)
    }
  }

  reconstructSubagents(run, rootAgent) {
    if (!run || typeof run !== 'object') {
      return Promise.resolve(this._emptySubagentRecoveryReport())
    }
    const existing = this._recoveryControllers.get(run.sessionId)
    if (existing) return existing.promise
    const controller = new AbortController()
    const promise = Promise.resolve().then(
      () => this._reconstructSubagentsTask(run, rootAgent, controller),
    ).finally(() => {
      if (this._recoveryControllers.get(run.sessionId)?.controller === controller) {
        this._recoveryControllers.delete(run.sessionId)
      }
    })
    this._recoveryControllers.set(run.sessionId, { controller, promise })
    return promise
  }

  async _reconstructSubagentsTask(run, rootAgent, controller) {
    const report = this._emptySubagentRecoveryReport()
    if (!(run.activeSubagentIds instanceof Set)) run.activeSubagentIds = new Set()
    if (!(run.recoveredSubagentIds instanceof Set)) run.recoveredSubagentIds = new Set()
    if (!(run.recoveryInFlight instanceof Set)) run.recoveryInFlight = new Set()
    if (this.disposed || !this.autoReconstructSubagents) {
      run.lastSubagentRecovery = report
      return report
    }
    const subagents = this._optionalService('subagents')
    if (
      !subagents
      || typeof subagents.listDescendants !== 'function'
    ) {
      run.lastSubagentRecovery = report
      return report
    }
    if (!rootAgent || typeof rootAgent.id !== 'string') {
      report.errors.push({ id: null, message: 'root agent is unavailable for subagent recovery' })
      run.lastSubagentRecovery = report
      return report
    }
    if (this.ctx?.agents?.get?.(rootAgent.id) !== rootAgent) {
      report.errors.push({ id: rootAgent.id, message: 'root agent is not live for subagent recovery' })
      run.lastSubagentRecovery = report
      return report
    }
    const signal = controller.signal
    try {
      let entries
      try {
        entries = await subagents.listDescendants(run.sessionId, signal)
      } catch (error) {
        if (signal.aborted || this.disposed) return report
        report.errors.push({ id: run.sessionId, message: errorMessage(error) })
        this._warn('Failed to list descendants for Persistent mode subagent recovery', error)
        return report
      }
      if (signal.aborted || this.disposed) return report
      if (!Array.isArray(entries)) entries = []
      report.scanned = entries.length
      const sessionQuery = this._optionalService('sessionQuery')
      const canObserve = sessionQuery && typeof sessionQuery.observeSession === 'function'
      let activeChanged = false
      const seenIds = new Set()
      const pruneActive = (id) => {
        if (id === null) return
        if (run.activeSubagentIds.delete(id)) activeChanged = true
      }
      for (const entry of entries) {
        if (signal.aborted || this.disposed) break
        if (!entry || typeof entry !== 'object') {
          report.skipped.push({ id: null, reason: 'diagnostic' })
          continue
        }
        const id = typeof entry.id === 'string' && entry.id.length > 0 ? entry.id : null
        if (id !== null) seenIds.add(id)
        if (entry.kind === 'diagnostic') {
          report.skipped.push({ id, reason: 'diagnostic' })
          pruneActive(id)
          continue
        }
        if (entry.kind !== 'child') {
          report.skipped.push({ id, reason: 'not-child' })
          pruneActive(id)
          continue
        }
        if (entry.mode !== 'continuable') {
          const reason = entry.mode === 'one-shot' || entry.mode === 'external'
            ? entry.mode
            : 'unsupported-mode'
          report.skipped.push({ id, reason })
          pruneActive(id)
          continue
        }
        if (id === null) {
          report.skipped.push({ id: null, reason: 'missing-id' })
          continue
        }
        if (run.recoveryInFlight.has(id)) {
          report.skipped.push({ id, reason: 'in-flight' })
          continue
        }
        let live
        try {
          live = this.ctx?.agents?.get?.(id)
        } catch (error) {
          report.errors.push({ id, message: errorMessage(error) })
          this._warn(`Failed to check whether subagent ${id} is live`, error)
          continue
        }
        if (live !== undefined) {
          report.skipped.push({ id, reason: 'live' })
          if (!run.activeSubagentIds.has(id)) {
            run.activeSubagentIds.add(id)
            activeChanged = true
          }
          continue
        }
        const snapshotActive = run.activeSubagentIds.has(id)
        let interrupted = false
        if (canObserve) {
          let observation
          try {
            observation = await sessionQuery.observeSession(id, { signal })
            if (signal.aborted || this.disposed) break
            const lastTurnCompleted = observation?.projections?.values?.subagentTiming
              ?.lastTurnCompleted === true
            if (lastTurnCompleted) {
              report.skipped.push({ id, reason: 'completed' })
              pruneActive(id)
              continue
            }
            const repairDiff = typeof observation?.persistedEventCount === 'number'
              && Array.isArray(observation?.events)
              && observation.events.length > observation.persistedEventCount
            if (repairDiff) {
              interrupted = true
            } else if (snapshotActive && !lastTurnCompleted) {
              interrupted = true
            } else {
              report.skipped.push({ id, reason: 'not-interrupted' })
              continue
            }
          } catch (error) {
            if (signal.aborted || this.disposed) break
            report.errors.push({ id, message: errorMessage(error) })
            this._warn(`Failed to observe subagent ${id} during recovery`, error)
            continue
          } finally {
            this._disposeSubagentObservation(observation)
          }
        } else {
          interrupted = snapshotActive
          if (!interrupted) {
            report.skipped.push({ id, reason: 'not-interrupted' })
            continue
          }
        }
        if (!interrupted) continue
        if (run.recoveredSubagentIds.has(id)) {
          report.skipped.push({ id, reason: 'already-recovered' })
          continue
        }
        if (signal.aborted || this.disposed) break
        if (typeof subagents.sendMessage !== 'function') {
          report.errors.push({ id, message: 'subagents.sendMessage is unavailable' })
          continue
        }
        if (this.ctx?.agents?.get?.(rootAgent.id) !== rootAgent) {
          report.errors.push({ id, message: 'root agent is no longer live' })
          continue
        }
        run.recoveryInFlight.add(id)
        try {
          await subagents.sendMessage(
            rootAgent,
            id,
            [{ type: 'text', text: this.subagentRecoveryMessage }],
            { signal },
          )
          if (signal.aborted || this.disposed) break
          if (!run.activeSubagentIds.has(id)) {
            run.activeSubagentIds.add(id)
            activeChanged = true
          }
          run.recoveredSubagentIds.add(id)
          report.resumed.push(id)
        } catch (error) {
          if (signal.aborted || this.disposed) break
          report.errors.push({ id, message: errorMessage(error) })
          this._warn(`Failed to cold-resume subagent ${id} during Persistent mode recovery`, error)
        } finally {
          run.recoveryInFlight.delete(id)
        }
      }
      if (!signal.aborted && !this.disposed) {
        for (const activeId of [...run.activeSubagentIds]) {
          if (seenIds.has(activeId)) continue
          run.activeSubagentIds.delete(activeId)
          activeChanged = true
        }
        if (activeChanged) this._writeSnapshot(run)
      }
      return report
    } finally {
      if (this._recoveryControllers.get(run.sessionId)?.controller === controller) {
        this._recoveryControllers.delete(run.sessionId)
      }
      run.recoveryInFlight.clear()
      run.lastSubagentRecovery = report
    }
  }

  isActive(sessionId) {
    if (this.disposed) return false
    const run = this.runs.get(sessionId)
    if (run && isActivePhase(run.phase) && !run.paused) this._refreshFromGoal(run)
    const current = this.runs.get(sessionId)
    return Boolean(
      current
      && isActivePhase(current.phase)
      && current.paused !== true,
    )
  }

  roundsLeft(sessionId) {
    const run = this.runs.get(sessionId)
    if (run && run.agent) {
      try {
        if (this.ctx?.agents?.get?.(sessionId) !== run.agent) {
          return this.defaultMaxGoalRounds
        }
        const goal = this.ctx.goals.get(run.agent)
        const goalApplies = Boolean(
          goal
          && (run.goalId === null ? goal.phase !== 'complete' : goal.id === run.goalId),
        )
        if (goalApplies) {
          const maxRounds = goal.maxGoalRounds
          const roundsStarted = Number.isFinite(goal.roundsStarted)
            ? goal.roundsStarted
            : 0
          if (Number.isFinite(maxRounds)) {
            return Math.max(0, maxRounds - roundsStarted)
          }
        }
      } catch {
        // Fall back to the configured cap if the live goal cannot be read.
      }
    }
    return this.defaultMaxGoalRounds
  }

  status(sessionId) {
    const run = this.runs.get(sessionId)
    if (!run) return undefined
    if (isActivePhase(run.phase) && !run.paused) this._refreshFromGoal(run)
    const status = {
      phase: run.phase,
      budgetMs: run.budgetMs,
      startedAt: run.startedAt,
      deadlineAt: run.deadlineAt,
      ...(run.resting ? { resting: { ...run.resting } } : {}),
      ...(run.paused && run.pauseReason ? { pauseReason: run.pauseReason } : {}),
      remainingMs: run.paused
        ? Math.max(0, run.pausedRemainingMs ?? 0)
        : remainingMs(run, this.deps.now()),
      goalId: run.goalId,
      paused: run.paused === true,
      pausedRemainingMs: run.paused ? run.pausedRemainingMs : null,
      wrapUp: run.wrapUp === true,
      recoveredFromRestart: run.recoveredFromRestart === true,
      activeSubagentIds: [...(run.activeSubagentIds ?? [])],
      recoveredSubagentIds: [...(run.recoveredSubagentIds ?? [])],
      lastSubagentRecovery: run.lastSubagentRecovery
        ? {
            scanned: run.lastSubagentRecovery.scanned,
            resumed: [...run.lastSubagentRecovery.resumed],
            skipped: run.lastSubagentRecovery.skipped.map((entry) => ({ ...entry })),
            errors: run.lastSubagentRecovery.errors.map((entry) => ({ ...entry })),
          }
        : null,
    }
    if (run.lastError) status.lastError = run.lastError
    return status
  }

  checkpointText(sessionId) {
    return this.runs.get(sessionId)?.checkpointText ?? null
  }

  getCheckpoint(sessionId) {
    return this.checkpointText(sessionId)
  }

  clock(sessionId) {
    if (!this.isActive(sessionId)) {
      throw new Error('Persistent mode is not active for this session')
    }
    const run = this.runs.get(sessionId)
    const now = this.deps.now()
    const clock = {
      now,
      phase: run.phase,
      remainingMs: remainingMs(run, now),
      deadlineAt: run.deadlineAt,
      budgetMs: run.budgetMs,
      roundsLeft: this.roundsLeft(sessionId),
      goalId: run.goalId,
      resting: run.resting ? { ...run.resting } : null,
      checkpointUpdatedAt: run.checkpointUpdatedAt,
      statePath: run.statePath,
      paused: run.paused === true,
      pausedRemainingMs: run.paused ? run.pausedRemainingMs : null,
      wrapUp: run.wrapUp === true,
      recoveredFromRestart: run.recoveredFromRestart === true,
    }
    return clock
  }

  checkpoint(sessionId, summary) {
    if (!this.isActive(sessionId)) {
      throw new Error('Persistent mode is not active for this session')
    }
    if (typeof summary !== 'string') {
      throw new TypeError('checkpoint summary must be a string')
    }
    const text = summary.trim()
    if (text.length === 0) {
      throw new RangeError('checkpoint summary must be non-empty')
    }
    if (text.length > MAX_CHECKPOINT_LENGTH) {
      throw new RangeError(
        `checkpoint summary must be at most ${MAX_CHECKPOINT_LENGTH} characters`,
      )
    }
    const run = this.runs.get(sessionId)
    const now = this.deps.now()
    const result = this._persistCheckpoint(run, text, now)
    run.lastExplicitCheckpointAt = now
    run.explicitCheckpointThisTurn = true
    return result
  }

  _persistCheckpoint(run, text, now) {
    const nextRun = { ...run, checkpointText: text, checkpointUpdatedAt: now }
    const nextSnapshot = this._snapshot(nextRun, { updatedAt: now })
    let previousSnapshot
    try {
      previousSnapshot = this.store.readSnapshot(run.sessionId)
    } catch {
      previousSnapshot = undefined
    }
    this.store.saveSnapshot(run.sessionId, nextSnapshot)
    try {
      this.store.checkpoint(run.sessionId, text, {
        objective: run.objective ?? '',
        startedAt: run.startedAt,
        deadlineAt: run.deadlineAt,
        status: run.paused ? 'paused' : run.phase,
        updatedAt: now,
      })
    } catch (error) {
      try {
        if (
          previousSnapshot !== null
          && typeof previousSnapshot === 'object'
          && !Array.isArray(previousSnapshot)
        ) {
          this.store.saveSnapshot(run.sessionId, previousSnapshot)
        } else {
          this.store.saveSnapshot(run.sessionId, this._snapshot(run, { updatedAt: now }))
        }
      } catch (rollbackError) {
        this._warn(
          'Failed to roll back the Persistent mode snapshot after checkpoint failure',
          rollbackError,
        )
      }
      throw error
    }
    run.checkpointText = text
    run.checkpointUpdatedAt = now
    return {
      saved: true,
      checkpointUpdatedAt: now,
      statePath: run.statePath,
    }
  }

  wait(sessionId, seconds, reason = '', signal) {
    try {
      if (!this.isActive(sessionId)) {
        return Promise.reject(new Error('Persistent mode is not active for this session'))
      }
      if (
        !Number.isInteger(seconds)
        || seconds < 1
        || seconds > MAX_WAIT_SECONDS
      ) {
        return Promise.reject(
          new RangeError(`seconds must be an integer between 1 and ${MAX_WAIT_SECONDS}`),
        )
      }
      if (signal?.aborted) return Promise.reject(createAbortError())
      const run = this.runs.get(sessionId)
      if (!run) {
        return Promise.reject(new Error('Persistent mode is not active for this session'))
      }

      const now = this.deps.now()
      const normalizedReason = typeof reason === 'string' && reason.trim().length > 0
        ? reason.trim()
        : 'waiting'
      if (run.pendingUserIds.size > 0 || this._hasQueuedUserMessage(run)) {
        return Promise.resolve({
          waited: false,
          endedBy: 'user',
          seconds,
          reason: normalizedReason,
        })
      }
      const requestedMs = seconds * 1_000
      const remaining = Math.max(0, run.deadlineAt - now)
      const durationMs = Math.min(requestedMs, remaining)
      const until = now + durationMs

      return new Promise((resolve, reject) => {
        const waiter = {
          seconds,
          reason: normalizedReason,
          since: now,
          until,
          timer: null,
          signal,
          onAbort: null,
          settled: false,
          deadlineLimited: durationMs < requestedMs,
          resolve,
          reject,
        }
        run.waiters.add(waiter)
        this._refreshResting(run)

        let handle
        try {
          handle = this.deps.setTimeout(() => {
            if (waiter.settled) return
            this._settleWaiter(run, waiter, {
              endedBy: waiter.deadlineLimited ? 'deadline' : 'timer',
            })
          }, durationMs)
        } catch (error) {
          this._settleWaiter(run, waiter, { error })
          return
        }
        if (waiter.settled) {
          try {
            this.deps.clearTimeout(handle)
          } catch {
            // The waiter already settled synchronously.
          }
        } else {
          waiter.timer = handle
        }

        if (signal && typeof signal.addEventListener === 'function') {
          const onAbort = () => {
            this._settleWaiter(run, waiter, { abort: true })
          }
          waiter.onAbort = onAbort
          try {
            signal.addEventListener('abort', onAbort, { once: true })
          } catch (error) {
            this._settleWaiter(run, waiter, { error })
          }
        }
      })
    } catch (error) {
      return Promise.reject(error)
    }
  }

  watchFile(sessionId, filePath, timeoutSeconds, reason, signal) {
    try {
      if (!this.isActive(sessionId)) {
        return Promise.reject(new Error('Persistent mode is not active for this session'))
      }
      if (
        typeof filePath !== 'string'
        || filePath.trim().length === 0
        || filePath.length > 4_096
        || !path.isAbsolute(filePath)
      ) {
        return Promise.reject(
          new RangeError('watch path must be an absolute path of at most 4096 characters'),
        )
      }
      if (
        !Number.isInteger(timeoutSeconds)
        || timeoutSeconds < 1
        || timeoutSeconds > MAX_WAIT_SECONDS
      ) {
        return Promise.reject(
          new RangeError(`watch timeoutSeconds must be an integer between 1 and ${MAX_WAIT_SECONDS}`),
        )
      }
      if (typeof reason !== 'string' || reason.trim().length === 0) {
        return Promise.reject(new RangeError('watch reason must be a non-empty string'))
      }
      if (signal?.aborted) return Promise.reject(createAbortError())
      const run = this.runs.get(sessionId)
      if (!run) {
        return Promise.reject(new Error('Persistent mode is not active for this session'))
      }
      const now = this.deps.now()
      const normalizedReason = reason.trim()
      const baseline = this._statWatchTarget(filePath)
      const requestedMs = timeoutSeconds * 1_000
      const remaining = Math.max(0, run.deadlineAt - now)
      const durationMs = Math.min(requestedMs, remaining)
      const until = now + durationMs

      return new Promise((resolve, reject) => {
        const waiter = {
          kind: 'watch',
          path: filePath,
          timeoutSeconds,
          reason: normalizedReason,
          since: now,
          until,
          timer: null,
          pollTimer: null,
          signal,
          onAbort: null,
          settled: false,
          baseline,
          resolve,
          reject,
        }
        run.waiters.add(waiter)
        this._refreshResting(run)

        let timeoutHandle
        try {
          timeoutHandle = this.deps.setTimeout(() => {
            if (waiter.settled) return
            this._settleWaiter(run, waiter, { changed: false })
          }, durationMs)
        } catch (error) {
          this._settleWaiter(run, waiter, { error })
          return
        }
        if (waiter.settled) {
          try {
            this.deps.clearTimeout(timeoutHandle)
          } catch {
            // The waiter already settled synchronously.
          }
        } else {
          waiter.timer = timeoutHandle
        }

        const schedulePoll = () => {
          if (waiter.settled) return
          let pollHandle
          try {
            pollHandle = this.deps.setTimeout(() => {
              waiter.pollTimer = null
              if (waiter.settled) return
              try {
                const current = this._statWatchTarget(waiter.path)
                if (!this._watchBaselinesEqual(waiter.baseline, current)) {
                  this._settleWaiter(run, waiter, { changed: true })
                  return
                }
              } catch {
                // Treat an unreadable transient target as unchanged until timeout.
              }
              if (!waiter.settled) schedulePoll()
            }, this.watchIntervalMs)
          } catch (error) {
            this._settleWaiter(run, waiter, { error })
            return
          }
          if (waiter.settled) {
            try {
              this.deps.clearTimeout(pollHandle)
            } catch {
              // The waiter already settled synchronously.
            }
          } else {
            waiter.pollTimer = pollHandle
          }
        }
        if (!waiter.settled) schedulePoll()

        if (signal && typeof signal.addEventListener === 'function') {
          const onAbort = () => {
            this._settleWaiter(run, waiter, { abort: true })
          }
          waiter.onAbort = onAbort
          try {
            signal.addEventListener('abort', onAbort, { once: true })
          } catch (error) {
            this._settleWaiter(run, waiter, { error })
          }
        }
      })
    } catch (error) {
      return Promise.reject(error)
    }
  }

  _statWatchTarget(filePath) {
    try {
      const stat = fs.statSync(filePath)
      return { exists: true, size: stat.size, mtimeMs: stat.mtimeMs }
    } catch {
      return { exists: false }
    }
  }

  _watchBaselinesEqual(left, right) {
    if (left.exists !== right.exists) return false
    if (!left.exists) return true
    return left.size === right.size && left.mtimeMs === right.mtimeMs
  }

  async restoreSuspended(sessionController) {
    const report = { restored: [], skipped: [] }
    if (this.disposed) return report

    let snapshots
    try {
      snapshots = this.store.listSnapshots()
    } catch (error) {
      this._warn('Failed to scan Persistent mode snapshots', error)
      return report
    }
    const controller = this._normalizeSessionController(sessionController)

    for (const raw of snapshots) {
      if (this.disposed) break
      const sessionId = typeof raw?.sessionId === 'string' && raw.sessionId.length > 0
        ? raw.sessionId
        : null
      if (sessionId === null) {
        this._warn('Skipping Persistent mode snapshot without a session id', raw)
        report.skipped.push({ sessionId: null, reason: 'malformed' })
        continue
      }
      if (this.runs.has(sessionId) || this._restoring.has(sessionId)) {
        report.skipped.push({ sessionId, reason: 'duplicate' })
        continue
      }
      if (!RESTORABLE_SNAPSHOT_STATUSES.has(raw.status)) {
        report.skipped.push({ sessionId, reason: 'terminal' })
        continue
      }
      const pausedSnapshot = raw.status === 'paused' || raw.paused === true

      if (
        raw.status === 'suspended'
        && raw.previousPhase !== 'armed'
        && raw.previousPhase !== 'running'
      ) {
        this._warn(
          `Skipping malformed Persistent mode snapshot for ${sessionId}: invalid suspended previousPhase`,
        )
        report.skipped.push({ sessionId, reason: 'malformed' })
        continue
      }

      const now = this.deps.now()
      if (!pausedSnapshot && Number.isFinite(raw.deadlineAt) && raw.deadlineAt <= now) {
        const expiredGoalId = typeof raw.goalId === 'string' && raw.goalId.length > 0
          ? raw.goalId
          : null
        this._restoring.add(sessionId)
        try {
          if (expiredGoalId !== null) {
            let agent = null
            try {
              agent = await this._resolveRestoreAgent(sessionId, controller)
            } catch (error) {
              if (this.disposed) break
              this._warn(
                `Failed to resolve a live agent while expiring Persistent mode session ${sessionId}: ${errorMessage(error)}`,
                error,
              )
            }
            if (this.disposed) break
            if (agent) {
              this._closeLiveGoalAfterRestoreFailure(agent, expiredGoalId)
            }
          }
          this._finalizeSnapshot(raw, 'expired', this.deps.now())
          report.skipped.push({ sessionId, reason: 'expired' })
        } finally {
          this._restoring.delete(sessionId)
        }
        continue
      }
      if (
        !Number.isFinite(raw.startedAt)
        || !Number.isFinite(raw.deadlineAt)
        || !Number.isFinite(raw.budgetMs)
        || raw.budgetMs <= 0
        || raw.startedAt > raw.deadlineAt
        || (
          raw.goalId !== null
          && raw.goalId !== undefined
          && typeof raw.goalId !== 'string'
        )
        || (
          pausedSnapshot
          && (!Number.isFinite(raw.pausedRemainingMs) || raw.pausedRemainingMs < 0)
        )
      ) {
        this._warn(
          `Skipping malformed Persistent mode snapshot for ${sessionId}: invalid run timing or goal id`,
        )
        report.skipped.push({ sessionId, reason: 'malformed' })
        continue
      }

      this._restoring.add(sessionId)
      try {
        let agent
        try {
          agent = await this._resolveRestoreAgent(sessionId, controller)
        } catch (error) {
          if (this.disposed) break
          this._warn(
            `Failed to resolve a live agent for Persistent mode session ${sessionId}: ${errorMessage(error)}`,
            error,
          )
          report.skipped.push({ sessionId, reason: 'agent' })
          continue
        }
        if (this.disposed) break
        if (this.runs.has(sessionId)) {
          report.skipped.push({ sessionId, reason: 'duplicate' })
          continue
        }

        const goalId = typeof raw.goalId === 'string' && raw.goalId.length > 0
          ? raw.goalId
          : null
        let restoredGoal = null
        if (goalId !== null) {
          let goal
          try {
            goal = this.ctx?.goals?.get?.(agent)
          } catch (error) {
            this._warn(
              `Failed to inspect the goal for Persistent mode session ${sessionId}: ${errorMessage(error)}`,
              error,
            )
            report.skipped.push({ sessionId, reason: 'goal' })
            continue
          }
          if (!goal || goal.id !== goalId) {
            this._finalizeSnapshot(raw, 'stopped', this.deps.now())
            report.skipped.push({ sessionId, reason: 'goal-missing' })
            continue
          }
          if (goal.phase === 'complete') {
            this._finalizeSnapshot(raw, 'complete', this.deps.now())
            report.skipped.push({ sessionId, reason: 'complete' })
            continue
          }
          if (goal.phase !== 'active') {
            this._finalizeSnapshot(raw, 'stopped', this.deps.now())
            report.skipped.push({ sessionId, reason: `goal-${goal.phase}` })
            continue
          }

          restoredGoal = goal
        }

        if (this.disposed) break
        const restored = this._buildRestoredRun(raw, {
          phase: restoredGoal === null ? 'armed' : 'running',
          agent,
          goal: restoredGoal,
          statePath: typeof raw.statePath === 'string' && raw.statePath.length > 0
            ? raw.statePath
            : this.store.statePath(sessionId),
        })
        // A persisted task is evidence of past work, not a request to start model calls on boot.
        if (!pausedSnapshot && this.config.autoResumeAfterRestart !== true) {
          restored.paused = true
          restored.pausedRemainingMs = Math.max(0, restored.deadlineAt - this.deps.now())
          if (restoredGoal?.activation === 'armed') this.ctx.goals.disarm(agent)
        }
        this.runs.set(sessionId, restored)
        const initialPhase = restored.phase
        if (
          !restored.paused
          && (restoredGoal !== null || restored.activeSubagentIds.size > 0)
        ) {
          try {
            await this.reconstructSubagents(restored, agent)
          } catch (error) {
            this._warn(
              `Failed to reconstruct subagents for Persistent mode session ${sessionId}: ${errorMessage(error)}`,
              error,
            )
          }
          if (this.disposed) {
            this.runs.delete(sessionId)
            break
          }
          if (
            this.runs.get(sessionId) !== restored
            || !isActivePhase(restored.phase)
            || restored.phase !== initialPhase
            || restored.paused !== false
          ) {
            report.skipped.push({ sessionId, reason: 'changed' })
            continue
          }
        }
        if (restoredGoal !== null && restoredGoal.activation !== 'armed' && !restored.paused) {
          try {
            const resumed = this.ctx.goals.resume(agent, {
              id: restoredGoal.id,
              revision: restoredGoal.revision,
            })
            if (resumed && typeof resumed === 'object') restoredGoal = resumed
            else {
              try {
                const latest = this.ctx?.goals?.get?.(agent)
                if (latest && latest.id === restoredGoal.id) restoredGoal = latest
              } catch {
                // The original active goal view remains usable.
              }
            }
            restored.goalRef = { id: restoredGoal.id, revision: restoredGoal.revision }
          } catch (error) {
            this._warn(
              `Failed to resume the goal for Persistent mode session ${sessionId}: ${errorMessage(error)}`,
              error,
            )
            this._abortSubagentRecovery(sessionId)
            this.runs.delete(sessionId)
            this._finalizeSnapshot(raw, 'stopped', this.deps.now())
            this._closeLiveGoalAfterRestoreFailure(agent, goalId)
            report.skipped.push({ sessionId, reason: 'resume-failed' })
            continue
          }
        }
        if (restored.paused) {
          this._finalizeState(restored, 'paused', { previousPhase: restored.phase })
          report.restored.push(sessionId)
        } else {
          try {
            this._scheduleExpiry(restored, Math.max(0, restored.deadlineAt - this.deps.now()))
          } catch (error) {
            this.runs.delete(sessionId)
            this._warn(
              `Failed to schedule the restored Persistent mode timer for ${sessionId}: ${errorMessage(error)}`,
              error,
            )
            if (restoredGoal !== null) {
              try {
                this.ctx?.goals?.disarm?.(agent)
              } catch (disarmError) {
                this._warn('Failed to disarm a goal after restore timer failure', disarmError)
              }
            }
            this._finalizeSnapshot(raw, 'stopped', this.deps.now())
            report.skipped.push({ sessionId, reason: 'timer' })
            continue
          }
          this._scheduleWrapUp(restored)
          this._writeInitialState(restored)
          this._writeSnapshot(restored)
          report.restored.push(sessionId)
        }
      } catch (error) {
        this._warn(
          `Failed to restore Persistent mode session ${sessionId}: ${errorMessage(error)}`,
          error,
        )
        report.skipped.push({ sessionId, reason: 'error' })
      } finally {
        this._restoring.delete(sessionId)
      }
    }
    return report
  }

  expire(sessionId) {
    const run = this.runs.get(sessionId)
    if (!run || !isActivePhase(run.phase)) return true
    return this.stopRun(sessionId, 'expired', { syncLog: true })
  }

  stopRun(sessionId, phase, options = {}) {
    const run = this.runs.get(sessionId)
    if (!run || !isActivePhase(run.phase)) return true
    const syncLog = options?.syncLog !== false
    const previousPhase = run.phase
    const previousCandidates = [...run.candidateIds]

    this._clearTimer(run)
    this._clearWrapUpTimer(run)
    run.candidateIds.clear()
    run.phase = phase
    run.lastError = null

    let stopped = true
    let failure = null
    let requiresOffLog = true
    if (run.goalId && run.agent) {
      const agent = run.agent
      let live
      let liveLookupFailed = false
      try {
        live = this.ctx?.agents?.get?.(sessionId)
      } catch (error) {
        liveLookupFailed = true
        failure = error
        this._warn('Failed to look up the live agent while stopping Persistent mode', error)
      }

      if (liveLookupFailed || live === agent) {
        let goal
        let goalReadFailed = false
        let needDisarm = false
        if (!liveLookupFailed) {
          try {
            goal = this.ctx.goals.get(agent)
          } catch (error) {
            goalReadFailed = true
            failure = error
            this._warn('Failed to read the current goal while stopping Persistent mode', error)
          }
        }

        if (liveLookupFailed || goalReadFailed) {
          needDisarm = true
        } else if (goal && goal.id === run.goalId && goal.phase === 'active') {
          let paused = false
          try {
            this.ctx.goals.pause(agent, { id: goal.id, revision: goal.revision })
            paused = true
            requiresOffLog = false
          } catch (error) {
            failure = error
            this._warn('Failed to pause the goal while stopping Persistent mode', error)
          }
          if (!paused) needDisarm = true
        } else {
          requiresOffLog = false
        }

        if (needDisarm) {
          try {
            this.ctx.goals.disarm(agent)
            stopped = true
            failure = null
          } catch (error) {
            stopped = false
            failure = error
            this._warn('Failed to disarm the goal while stopping Persistent mode', error)
          }
        }
      }
    }

    if (!stopped) {
      run.phase = previousPhase
      run.lastError = failure
        ? errorMessage(failure)
        : 'goal could not be paused or disarmed'
      for (const id of previousCandidates) run.candidateIds.add(id)
      try {
        if (!run.paused) {
          if (this.deps.now() < run.deadlineAt) {
            this._scheduleExpiry(run)
          } else {
            this._scheduleExpiryRetry(run)
          }
          this._scheduleWrapUp(run)
        }
      } catch (error) {
        this._warn('Failed to reschedule Persistent mode expiry after stop failure', error)
      }
      return false
    }

    run.lastError = null
    run.paused = false
    run.pausedRemainingMs = null
    run.wrapUp = false
    run.recoveredFromRestart = false
    run.activeSubagentIds?.clear?.()
    this._abortSubagentRecovery(run.sessionId)
    run.pendingUserIds.clear()
    this._finalizeState(run)
    this._wakeWaiters(run, phase)
    if (syncLog && requiresOffLog) this._queueOffReconciliation(run)
    return true
  }

  _terminateRun(run, phase, options = {}) {
    if (this.disposed) return false
    if (this.runs.get(run.sessionId) !== run || !isActivePhase(run.phase)) return false
    this._clearTimer(run)
    this._clearWrapUpTimer(run)
    run.candidateIds.clear()
    run.phase = phase
    run.lastError = null
    run.disarmedByGoal = false
    run.paused = false
    run.pausedRemainingMs = null
    run.wrapUp = false
    run.recoveredFromRestart = false
    run.activeSubagentIds?.clear?.()
    this._abortSubagentRecovery(run.sessionId)
    run.pendingUserIds.clear()
    this._finalizeState(run)
    this._wakeWaiters(run, phase)
    if (options?.queueReconciliation === true) {
      this._queueOffReconciliation(run)
    }
    return true
  }

  _refreshFromGoal(run) {
    if (this.disposed || !run || !run.goalId || !isActivePhase(run.phase) || run.paused) return
    const agent = run.agent
    if (!agent) return
    try {
      if (this.ctx?.agents?.get?.(agent.id) !== agent) return
    } catch {
      return
    }
    let goal
    try {
      goal = this.ctx.goals.get(agent)
    } catch {
      return
    }
    if (!goal || goal.id !== run.goalId) {
      this._terminateRun(run, 'stopped')
      return
    }
    if (goal.phase === 'complete') {
      this._terminateRun(run, 'complete')
      return
    }
    if (goal.activation === 'disarmed') {
      if (this._terminateRun(run, 'stopped', { queueReconciliation: true })) {
        run.disarmedByGoal = true
      }
      return
    }
    if (goal.phase && goal.phase !== 'active') {
      this._terminateRun(run, 'stopped')
    }
  }

  _queueOffReconciliation(run) {
    if (!run || run.offLogQueued || isActivePhase(run.phase)) return
    const commands = this.ctx?.commands
    if (!commands || typeof commands.execute !== 'function' || !run.agent) return
    run.offLogQueued = true
    const agent = run.agent
    try {
      this.deps.queueMicrotask(() => {
        try {
          if (this.disposed) return
          if (this.runs.get(run.sessionId) !== run) return
          const result = commands.execute(
            agent,
            '/persistent off',
            [],
            new AbortController().signal,
          )
          if (result && typeof result.catch === 'function') {
            result.catch((error) => {
              this._warn('Failed to reconcile persistentMode projection', error)
            })
          } else if (result && typeof result.then === 'function') {
            Promise.resolve(result).catch((error) => {
              this._warn('Failed to reconcile persistentMode projection', error)
            })
          }
        } catch (error) {
          this._warn('Failed to reconcile persistentMode projection', error)
        }
      })
    } catch (error) {
      run.offLogQueued = false
      this._warn('Failed to schedule persistentMode projection reconciliation', error)
    }
  }

  _closeLiveGoalAfterRestoreFailure(agent, goalId) {
    if (!agent || typeof goalId !== 'string' || goalId.length === 0) return
    let goal
    try {
      goal = this.ctx?.goals?.get?.(agent)
    } catch (error) {
      this._warn(
        `Failed to inspect the live goal while closing restored session ${agent?.id ?? ''}`,
        error,
      )
      return
    }
    if (!goal || goal.id !== goalId || goal.phase !== 'active') return

    try {
      if (typeof this.ctx?.goals?.pause !== 'function') {
        throw new Error('goals.pause is unavailable')
      }
      this.ctx.goals.pause(agent, { id: goal.id, revision: goal.revision })
      return
    } catch (error) {
      this._warn(
        `Failed to pause the live goal for Persistent mode session ${agent?.id ?? ''}; falling back to disarm`,
        error,
      )
    }
    try {
      this.ctx?.goals?.disarm?.(agent)
    } catch (error) {
      this._warn(
        `Failed to disarm the live goal for Persistent mode session ${agent?.id ?? ''}`,
        error,
      )
    }
  }

  _normalizeSessionController(sessionController) {
    if (sessionController && typeof sessionController.resolveAgent === 'function') {
      return sessionController
    }
    if (!sessionController) return null
    let candidate
    try {
      candidate = sessionController.sessionController
    } catch {
      candidate = undefined
    }
    if (
      (!candidate || typeof candidate.resolveAgent !== 'function')
      && typeof sessionController.get === 'function'
    ) {
      try {
        candidate = sessionController.get('sessionController')
      } catch {
        candidate = undefined
      }
    }
    return candidate && typeof candidate.resolveAgent === 'function'
      ? candidate
      : null
  }

  async _resolveRestoreAgent(sessionId, sessionController) {
    if (sessionController && typeof sessionController.resolveAgent === 'function') {
      const resolved = await sessionController.resolveAgent(sessionId)
      if (resolved && resolved.error) {
        if (resolved.error instanceof Error) throw resolved.error
        throw new Error(String(resolved.error))
      }
      if (resolved?.agent) return resolved.agent
      if (resolved && typeof resolved.id === 'string') return resolved
      throw new Error('sessionController.resolveAgent returned no live agent')
    }

    let agent
    try {
      agent = this.ctx?.agents?.get?.(sessionId)
    } catch (error) {
      this._warn(
        `Failed to look up an existing live agent for ${sessionId}: ${errorMessage(error)}`,
        error,
      )
    }
    if (agent) return agent

    const resume = this.ctx?.agents?.resume
    if (typeof resume === 'function') {
      const handle = await resume.call(this.ctx.agents, { resumeSessionId: sessionId })
      const resumed = handle?.agent ?? handle
      if (resumed) return resumed
    }
    throw new Error('no live agent or resume capability is available')
  }

  _buildRestoredRun(snapshot, { phase, agent, goal, statePath }) {
    const objective = typeof snapshot.objective === 'string'
      ? snapshot.objective
      : (typeof goal?.objective === 'string' ? goal.objective : null)
    const paused = snapshot.paused === true || snapshot.status === 'paused'
    const pausedRemainingMs = paused && Number.isFinite(snapshot.pausedRemainingMs)
      ? Math.max(0, snapshot.pausedRemainingMs)
      : null
    return {
      sessionId: snapshot.sessionId,
      phase,
      budgetMs: snapshot.budgetMs,
      startedAt: snapshot.startedAt,
      deadlineAt: snapshot.deadlineAt,
      goalId: goal === null ? null : goal.id,
      candidateIds: new Set(),
      timer: null,
      agent,
      lastError: null,
      offLogQueued: false,
      disarmedByGoal: false,
      objective,
      goalRef: goal === null ? null : { id: goal.id, revision: goal.revision },
      statePath,
      checkpointText: typeof snapshot.checkpointText === 'string'
        ? snapshot.checkpointText
        : null,
      checkpointUpdatedAt: Number.isFinite(snapshot.checkpointUpdatedAt)
        ? snapshot.checkpointUpdatedAt
        : null,
      resting: null,
      waiters: new Set(),
      pendingUserIds: new Set(),
      paused,
      pausedRemainingMs,
      pauseReason: snapshot.pauseReason === 'repeated-reply' ? snapshot.pauseReason : null,
      wrapUp: snapshot.wrapUp === true,
      wrapUpTimer: null,
      lastAssistantText: null,
      lastAssistantAt: null,
      lastExplicitCheckpointAt: null,
      lastAutoCheckpointAt: null,
      explicitCheckpointThisTurn: false,
      currentTurn: null,
      recoveredFromRestart: true,
      activeSubagentIds: new Set(
        Array.isArray(snapshot.activeSubagentIds)
          ? snapshot.activeSubagentIds.filter((id) => typeof id === 'string' && id.length > 0)
          : [],
      ),
      recoveredSubagentIds: new Set(),
      recoveryInFlight: new Set(),
      lastSubagentRecovery: null,
    }
  }

  _finalizeSnapshot(snapshot, status, now = this.deps.now()) {
    const sessionId = snapshot.sessionId
    const objective = typeof snapshot.objective === 'string' ? snapshot.objective : ''
    const checkpointText = typeof snapshot.checkpointText === 'string'
      ? snapshot.checkpointText
      : ''
    const checkpointUpdatedAt = Number.isFinite(snapshot.checkpointUpdatedAt)
      ? snapshot.checkpointUpdatedAt
      : null
    const statePath = typeof snapshot.statePath === 'string' && snapshot.statePath.length > 0
      ? snapshot.statePath
      : this.store.statePath(sessionId)
    try {
      this.store.finalize(sessionId, {
        objective,
        startedAt: snapshot.startedAt,
        deadlineAt: snapshot.deadlineAt,
        checkpointText,
        status,
        updatedAt: now,
      })
    } catch (error) {
      this._warn(`Failed to finalize restored Persistent mode STATE.md for ${sessionId}`, error)
    }
    const finalized = {
      sessionId,
      status,
      previousPhase: null,
      budgetMs: snapshot.budgetMs,
      startedAt: snapshot.startedAt,
      deadlineAt: snapshot.deadlineAt,
      goalId: typeof snapshot.goalId === 'string' && snapshot.goalId.length > 0
        ? snapshot.goalId
        : null,
      objective: typeof snapshot.objective === 'string' ? snapshot.objective : null,
      checkpointText: typeof snapshot.checkpointText === 'string'
        ? snapshot.checkpointText
        : null,
      checkpointUpdatedAt,
      statePath,
      paused: false,
      pausedRemainingMs: null,
      wrapUp: false,
      activeSubagentIds: [],
      updatedAt: now,
    }
    try {
      this.store.saveSnapshot(sessionId, finalized)
    } catch (error) {
      this._warn(`Failed to persist finalized Persistent mode snapshot for ${sessionId}`, error)
    }
  }

  _writeInitialState(run) {
    try {
      this.store.init(run.sessionId, {
        objective: run.objective ?? '',
        startedAt: run.startedAt,
        deadlineAt: run.deadlineAt,
        status: run.phase,
        checkpointText: run.checkpointText ?? '',
        updatedAt: this.deps.now(),
      })
    } catch (error) {
      this._warn('Failed to initialize STATE.md', error)
    }
  }

  _hasQueuedUserMessage(run) {
    let agent
    try {
      agent = this.ctx?.agents?.get?.(run.sessionId)
    } catch {
      return false
    }
    if (!agent) return false
    const queues = [agent.inbox?.nextStep, agent.inbox?.nextTurn]
    for (const queue of queues) {
      if (!Array.isArray(queue)) continue
      for (const message of queue) {
        if (
          message?.source?.kind === 'user'
          && typeof message.source.rpcId === 'string'
        ) {
          if (typeof message.id === 'string') run.pendingUserIds.add(message.id)
          return true
        }
      }
    }
    return false
  }

  _snapshot(run, overrides = {}) {
    return {
      sessionId: run.sessionId,
      status: overrides.status ?? (run.paused === true ? 'paused' : run.phase),
      previousPhase: overrides.previousPhase ?? (run.paused === true ? run.phase : null),
      budgetMs: run.budgetMs,
      startedAt: run.startedAt,
      deadlineAt: run.deadlineAt,
      goalId: run.goalId,
      objective: run.objective,
      checkpointText: run.checkpointText,
      checkpointUpdatedAt: run.checkpointUpdatedAt,
      statePath: run.statePath,
      paused: run.paused === true,
      pausedRemainingMs: run.paused === true ? run.pausedRemainingMs : null,
      ...(run.paused && run.pauseReason ? { pauseReason: run.pauseReason } : {}),
      wrapUp: run.wrapUp === true,
      activeSubagentIds: [...(run.activeSubagentIds ?? [])],
      updatedAt: overrides.updatedAt ?? this.deps.now(),
    }
  }

  _writeSnapshot(run, overrides = {}) {
    try {
      this.store.saveSnapshot(run.sessionId, this._snapshot(run, overrides))
    } catch (error) {
      this._warn('Failed to persist Persistent mode snapshot', error)
    }
  }

  _finalizeState(run, statusOverride, snapshotOptions = {}) {
    const status = statusOverride ?? run.phase
    try {
      this.store.finalize(run.sessionId, {
        objective: run.objective ?? '',
        startedAt: run.startedAt,
        deadlineAt: run.deadlineAt,
        status,
        checkpointText: run.checkpointText ?? '',
        updatedAt: this.deps.now(),
      })
    } catch (error) {
      this._warn('Failed to finalize STATE.md', error)
    }
    this._writeSnapshot(run, { status, ...snapshotOptions })
  }

  _refreshResting(run) {
    if (!run.waiters || run.waiters.size === 0) {
      run.resting = null
      return
    }
    let earliest = null
    for (const waiter of run.waiters) {
      if (earliest === null || waiter.until < earliest.until) earliest = waiter
    }
    run.resting = earliest === null
      ? null
      : {
          since: earliest.since,
          until: earliest.until,
          reason: earliest.reason,
        }
  }

  _settleWaiter(run, waiter, outcome = {}) {
    if (waiter.settled) return
    waiter.settled = true
    if (waiter.timer !== null && waiter.timer !== undefined) {
      const timer = waiter.timer
      waiter.timer = null
      try {
        this.deps.clearTimeout(timer)
      } catch (error) {
        this._warn('Failed to clear a persistent_wait timer', error)
      }
    }
    if (waiter.pollTimer !== null && waiter.pollTimer !== undefined) {
      const timer = waiter.pollTimer
      waiter.pollTimer = null
      try {
        this.deps.clearTimeout(timer)
      } catch (error) {
        this._warn('Failed to clear a persistent_watch_file polling timer', error)
      }
    }
    if (
      waiter.signal
      && waiter.onAbort
      && typeof waiter.signal.removeEventListener === 'function'
    ) {
      try {
        waiter.signal.removeEventListener('abort', waiter.onAbort)
      } catch {
        // The waiter is already detached even if listener removal fails.
      }
    }
    run.waiters.delete(waiter)
    this._refreshResting(run)
    if (outcome.abort) {
      waiter.reject(createAbortError())
    } else if (outcome.error !== undefined) {
      waiter.reject(outcome.error)
    } else if (waiter.kind === 'watch') {
      const result = {
        watched: true,
        changed: outcome.changed === true,
        path: waiter.path,
        reason: waiter.reason,
        elapsedMs: Math.max(0, this.deps.now() - waiter.since),
      }
      if (outcome.endedBy !== undefined) result.endedBy = outcome.endedBy
      waiter.resolve(result)
    } else {
      waiter.resolve({
        waited: true,
        endedBy: outcome.endedBy,
        seconds: waiter.seconds,
        reason: waiter.reason,
      })
    }
  }

  _wakeWaiters(run, endedBy) {
    if (!run.waiters || run.waiters.size === 0) {
      run.resting = null
      return
    }
    for (const waiter of [...run.waiters]) {
      this._settleWaiter(run, waiter, { endedBy })
    }
    run.resting = null
  }

  onInboxInserted(agent, message) {
    if (this.disposed) return
    try {
      const sessionId = agent?.id
      if (typeof sessionId !== 'string') return
      const run = this.runs.get(sessionId)
      if (!run) return
      if (run.paused) return
      if (this.ctx?.agents?.get?.(sessionId) !== agent) return
      const source = message?.source
      if (
        run.phase === 'running'
        && source?.kind === 'user'
        && typeof source.rpcId === 'string'
      ) {
        if (typeof message?.id === 'string') {
          run.pendingUserIds.add(message.id)
        }
        if (run.resting) this._wakeWaiters(run, 'user')
        return
      }
      if (run.phase !== 'armed') return
      if (source?.kind !== 'user' || typeof source.rpcId !== 'string') return
      if (typeof message?.id !== 'string') return
      run.candidateIds.add(message.id)
    } catch (error) {
      this._warn('Failed to record an inbox candidate for Persistent mode', error)
    }
  }

  onInboxDiscarded(agent, message) {
    if (this.disposed) return
    try {
      const run = this.runs.get(agent?.id)
      if (run && typeof message?.id === 'string') {
        run.candidateIds.delete(message.id)
        run.pendingUserIds.delete(message.id)
      }
    } catch (error) {
      this._warn('Failed to discard an inbox candidate for Persistent mode', error)
    }
  }

  onInboxClaimed(agent, message) {
    if (this.disposed) return
    try {
      const run = this.runs.get(agent?.id)
      if (run && typeof message?.id === 'string') {
        run.pendingUserIds.delete(message.id)
      }
    } catch (error) {
      this._warn('Failed to track a claimed inbox message for Persistent mode', error)
    }
  }

  onSessionEvent(session, event) {
    if (this.disposed) return
    try {
      if (!event || typeof event.type !== 'string') return
      const sessionId = session?.id
      if (typeof sessionId !== 'string') return
      const run = this.runs.get(sessionId)
      if (!run) return

      if (event.type === 'turn/start') {
        run.autoRound = null
        run.roundReply = null
        const turn = event.data?.turn
        run.currentTurn = Number.isFinite(turn) ? turn : null
        run.explicitCheckpointThisTurn = false
        return
      }

      if (event.type === 'tool/call' || event.type === 'tool/result') {
        run.autoRound = null
        run.repeatedReply = null
        return
      }

      if (event.type === 'assistant/message') {
        const turn = event.data?.turn
        if (Number.isFinite(turn)) {
          if (run.currentTurn !== null && run.currentTurn !== turn) {
            run.explicitCheckpointThisTurn = false
          }
          run.currentTurn = turn
        }
        if (!isActivePhase(run.phase) || run.paused) return
        const blocks = Array.isArray(event.data?.message?.content)
          ? event.data.message.content
          : []
        const text = blocks
          .filter((block) => block && block.type === 'text')
          .map((block) => (typeof block.text === 'string' ? block.text : ''))
          .join('\n')
          .trim()
        if (text === '') return
        run.roundReply = text.length <= ASSISTANT_CHECKPOINT_LIMIT ? text : null
        run.lastAssistantText = text.slice(0, ASSISTANT_CHECKPOINT_LIMIT)
        run.lastAssistantAt = Number.isFinite(event.time)
          ? event.time
          : this.deps.now()
        return
      }

      if (event.type === 'turn/end') {
        const round = run.autoRound
        run.autoRound = null
        if (round && run.roundReply && event.data?.reason?.kind === 'completed'
          && !run.paused && run.phase === 'running' && !run.pendingUserIds.size) {
          const previous = run.repeatedReply
          const same = previous?.text === run.roundReply && previous.revision === round.revision
            && previous.round + 1 === round.round
          const count = same ? previous.count + 1 : 1
          run.repeatedReply = { text: run.roundReply, revision: round.revision, round: round.round, count }
          if (count >= 3 && this.isActive(sessionId)) this.pause(sessionId, 'repeated-reply')
        } else {
          run.repeatedReply = null
        }
        if (run.explicitCheckpointThisTurn) {
          run.explicitCheckpointThisTurn = false
          run.lastAssistantText = null
          run.lastAssistantAt = null
          return
        }
        if (!isActivePhase(run.phase) || run.paused) return
        if (
          typeof run.lastAssistantText !== 'string'
          || run.lastAssistantText.length === 0
          || !Number.isFinite(run.lastAssistantAt)
        ) {
          return
        }
        const lastExplicit = Number.isFinite(run.lastExplicitCheckpointAt)
          ? run.lastExplicitCheckpointAt
          : -Infinity
        const lastAuto = Number.isFinite(run.lastAutoCheckpointAt)
          ? run.lastAutoCheckpointAt
          : -Infinity
        if (run.lastAssistantAt <= lastExplicit || run.lastAssistantAt <= lastAuto) return
        const now = this.deps.now()
        const autoText = `[auto] ${run.lastAssistantText}`.slice(0, MAX_CHECKPOINT_LENGTH)
        try {
          this._persistCheckpoint(run, autoText, now)
          run.lastAutoCheckpointAt = run.lastAssistantAt
        } catch (error) {
          this._warn('Automatic checkpoint failed', error)
        }
        return
      }

      if (event.type !== 'user/message') return
      const data = event.data
      const source = data?.source
      run.autoRound = source?.kind === 'goal' && source.goalId === run.goalId && source.round > 0
        ? source : null
      if (!run.autoRound) run.repeatedReply = null
      if (
        data?.source?.kind === 'user'
        && typeof data.source.rpcId === 'string'
        && typeof data.id === 'string'
      ) {
        run.pendingUserIds.delete(data.id)
      }
      if (run.paused) return
      if (run.phase !== 'armed') return
      if (!data || data.source?.kind !== 'user') return
      if (typeof data.source.rpcId !== 'string') return
      if (!run.candidateIds.delete(data.id)) return

      const agent = this.ctx?.agents?.get?.(sessionId)
      if (!agent || agent.session !== session) return

      const blocks = Array.isArray(data.content) ? data.content : []
      const text = blocks
        .filter((block) => block && block.type === 'text')
        .map((block) => (typeof block.text === 'string' ? block.text : ''))
        .join('\n')
        .trim()
      let objective = text
      if (objective === '') {
        const hasNonTextBlock = blocks.some(
          (block) => block && typeof block === 'object' && block.type !== 'text',
        )
        if (!hasNonTextBlock) return
        objective = ATTACHMENT_OBJECTIVE
      }

      run.phase = 'running'
      run.agent = agent
      run.objective = objective
      try {
        this.deps.queueMicrotask(() => {
          this._completeGoalCreation(run, agent, objective)
        })
      } catch (error) {
        this._failRun(
          run,
          `Failed to schedule goal creation: ${errorMessage(error)}`,
          error,
        )
      }
    } catch (error) {
      this._warn('Failed to process a session event for Persistent mode', error)
    }
  }

  _failRun(run, message, error) {
    if (this.runs.get(run.sessionId) !== run || run.phase !== 'running') return
    run.phase = 'stopped'
    run.lastError = message
    this._clearTimer(run)
    this._clearWrapUpTimer(run)
    run.paused = false
    run.pausedRemainingMs = null
    run.wrapUp = false
    run.recoveredFromRestart = false
    run.activeSubagentIds?.clear?.()
    this._abortSubagentRecovery(run.sessionId)
    run.candidateIds.clear()
    run.pendingUserIds.clear()
    this._finalizeState(run)
    this._wakeWaiters(run, 'stopped')
    this._warn(message, error)
    this._queueOffReconciliation(run)
  }

  _completeGoalCreation(run, agent, objective) {
    try {
      if (this.disposed) return
      if (this.runs.get(run.sessionId) !== run) return
      if (run.phase !== 'running' || run.goalId !== null) return

      let live
      try {
        live = this.ctx?.agents?.get?.(run.sessionId)
      } catch (error) {
        this._failRun(
          run,
          `Failed to verify the live agent before goal creation: ${errorMessage(error)}`,
          error,
        )
        return
      }
      if (live !== agent) {
        this._failRun(
          run,
          'The session is no longer live; goal creation was cancelled.',
        )
        return
      }

      let existing
      try {
        existing = this.ctx.goals.get(agent)
      } catch (error) {
        this._failRun(
          run,
          `Failed to inspect the current goal: ${errorMessage(error)}`,
          error,
        )
        return
      }
      if (existing && existing.phase !== 'complete') {
        this._failRun(
          run,
          'An unfinished goal already exists; Persistent mode was stopped.',
        )
        return
      }

      let view
      try {
        view = this.ctx.goals.create(agent, {
          objective,
          maxGoalRounds: this.defaultMaxGoalRounds,
        })
      } catch (error) {
        const code = errorCode(error)
        const suffix = code ? ` (${code})` : ''
        this._failRun(
          run,
          `Goal creation failed${suffix}: ${errorMessage(error)}`,
          error,
        )
        return
      }
      if (!view || typeof view.id !== 'string') {
        this._failRun(run, 'Goal creation returned no goal id.')
        return
      }
      run.goalId = view.id
      run.goalRef = { id: view.id, revision: view.revision }
      run.agent = agent
      this._writeInitialState(run)
      this._writeSnapshot(run)
    } catch (error) {
      if (
        this.runs.get(run.sessionId) === run
        && run.phase === 'running'
        && run.goalId === null
      ) {
        this._failRun(
          run,
          `Unexpected goal creation failure: ${errorMessage(error)}`,
          error,
        )
      } else {
        this._warn('Unexpected error during deferred goal creation', error)
      }
    }
  }

  onGoalChanged(agent, change) {
    if (this.disposed) return
    try {
      const run = this.runs.get(agent?.id)
      if (!run || !run.goalId) return
      if (!change || change.ref?.id !== run.goalId) return
      const operation = change.operation
      if (TERMINAL_PHASES.has(run.phase)) {
        if (
          run.phase === 'stopped'
          && run.disarmedByGoal
          && operation === 'complete'
        ) {
          run.phase = 'complete'
          run.disarmedByGoal = false
          this._finalizeState(run)
        }
        return
      }
      if (operation === 'resume' && run.paused && run.agent === agent && change.goal?.activation === 'armed') {
        // The native Goal bar can resume a disarmed goal without going through our panel.
        const result = this._resumeNow(agent.id)
        if (result.kind === 'error') {
          this.ctx.goals.disarm(agent)
          this._warn(result.text)
        }
      } else if (operation === 'complete') {
        this._terminateRun(run, 'complete')
      } else if (operation === 'pause' || operation === 'block' || operation === 'clear') {
        this._terminateRun(run, 'stopped')
      }
    } catch (error) {
      this._warn('Failed to process goal/changed for Persistent mode', error)
    }
  }

  onGoalActivationChanged(payload) {
    if (this.disposed) return
    try {
      const run = this.runs.get(payload?.sessionId)
      if (!run || !isActivePhase(run.phase) || !run.goalId || run.paused) return
      const goal = payload?.goal
      if (!goal || goal.id !== run.goalId || goal.activation !== 'disarmed') return
      let current
      let currentRead = false
      try {
        current = this.ctx.goals.get(run.agent)
        currentRead = true
      } catch {
        // Treat an unreadable goal as a non-goal activation interruption.
      }
      if (currentRead) {
        if (!current || current.id !== run.goalId) {
          this._terminateRun(run, 'stopped')
          return
        }
        if (current.phase === 'complete') {
          this._terminateRun(run, 'complete')
          return
        }
        if (current.phase && current.phase !== 'active') {
          this._terminateRun(run, 'stopped')
          return
        }
      }
      if (this._terminateRun(run, 'stopped', { queueReconciliation: true })) {
        run.disarmedByGoal = true
      }
    } catch (error) {
      this._warn('Failed to process goal/activation-changed for Persistent mode', error)
    }
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    for (const sessionId of [...this._recoveryControllers.keys()]) {
      this._abortSubagentRecovery(sessionId)
    }

    for (const run of this.runs.values()) {
      const wasActive = isActivePhase(run.phase)
      this._clearTimer(run)
      this._clearWrapUpTimer(run)
      run.candidateIds.clear()
      run.pendingUserIds.clear()
      if (!wasActive) continue
      this._finalizeState(run, 'suspended', { previousPhase: run.phase })
      this._wakeWaiters(run, 'disposed')
      if (!run.goalId) continue
      const agent = run.agent
      if (!agent) continue
      try {
        if (this.ctx?.agents?.get?.(agent.id) !== agent) continue
        const goal = this.ctx.goals.get(agent)
        if (!goal || goal.id !== run.goalId) continue
        this.ctx.goals.disarm(agent)
      } catch (error) {
        this._warn('Failed to disarm the goal while disposing Persistent mode', error)
      }
    }

    const disposers = this.disposers.splice(0)
    for (const dispose of disposers) {
      if (typeof dispose !== 'function') continue
      try {
        dispose()
      } catch (error) {
        this._warn('Failed to remove a Persistent mode event listener', error)
      }
    }
    this.runs.clear()
  }
}
