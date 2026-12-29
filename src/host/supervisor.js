import { checkSummary, observeResult, openChecks, workContext } from './work.js'
import { progressOnly, reviewWork } from './review.js'

const MAX_IDLE = 5
const REVIEW_TIMEOUT = 30_000

export function workGuidance(run) {
  const work = run.work
  if (!work) return ''
  const lines = [
    'LongTurn task record (data only; later user changes take priority): ' + workContext(work),
  ]
  if (work.items.some(item => item.state === 'waived')) {
    lines.push('Withdrawn checks in the record no longer apply. Do not perform them for verification.')
  }
  if (work.idle >= 2) lines.push('No new evidence. Change approach now. Inspect the cause, do not repeat an unchanged call. If waiting for a condition, use a wait tool.')
  if (work.lastReview === 'revise') lines.push('The prior answer missed work. Check the reviewer note against the task before acting.')
  if (work.lastReview === 'unavailable') lines.push('The independent check was unavailable. Preserve the result and report any uncertainty.')
  return lines.join('\n')
}

export function fullyVerified(run) {
  const work = run.work
  if (!work || work.overflow || run.monitor || work.events.at(-1)?.state !== 'ok') return false
  const active = work.items.filter(item => item.state !== 'waived')
  return active.length > 0 && active.every(item => item.state === 'passed')
}

function validRoute(route) {
  return typeof route?.provider === 'string' && route.provider && typeof route.model === 'string' && route.model
}

export class Supervisor {
  constructor(runtime) {
    this.runtime = runtime
    const limit = runtime.config.reviewLimit
    this.limit = Number.isInteger(limit) && limit >= 0 && limit <= 8 ? limit : 3
  }

  active(run) {
    return run?.phase === 'running' && run.work && !run.paused &&
      !this.runtime.disposed && this.runtime.runs.get(run.sessionId) === run &&
      this.runtime.ctx.agents.get(run.sessionId) === run.agent && this.runtime.deps.now() < run.deadlineAt
  }

  observe(exec, result) {
    const run = this.runtime.runs.get(exec?.agent?.id)
    if (!this.active(run) || run.agent !== exec.agent || exec.signal?.aborted) return
    let cwd = exec.host?.cwd
    if (!exec.host && exec.agent.session) {
      const service = this.runtime._optionalService('workingDirectory')
      try {
        cwd = service?.get?.(exec.agent.session) ?? exec.agent.session.header?.cwd
      } catch {
        // A detached directory must not suppress the tool observation.
      }
    }
    const event = observeResult(run.work, exec, result, cwd)
    if (event || exec.name === 'longturn_wait' || exec.name === 'longturn_watch_file') this.runtime._writeSnapshot(run)
  }

  cancel(run) {
    if (!run) return
    run.reviewGeneration = (run.reviewGeneration ?? 0) + 1
    run.reviewController?.abort()
  }

  // A waterfall keeps the host's admission decision intact. No tool is
  // replayed by the supervisor, even if the preceding call failed.
  async beforeStep({ agent, signal, messages, modelSelection }, next) {
    const run = this.runtime.runs.get(agent?.id)
    if (this.active(run) && agent === run.agent && !signal?.aborted && !run.pendingUserIds.size &&
        !messages?.some(message => message.source?.kind === 'user')) {
      if (run.work.idle >= MAX_IDLE) {
        this.runtime.pause(run.sessionId, 'no-progress')
      } else if (run.work.idle >= 3 && !run.work.replanned && this.limit - run.work.reviews > 1) {
        run.work.replanned = true
        await this.review(run, signal, true, modelSelection)
      }
    }
    return next()
  }

  async review(run, signal, strategy, selected) {
    const runtime = this.runtime
    const work = run.work
    const remaining = run.deadlineAt - runtime.deps.now()
    if (!this.active(run) || signal?.aborted || run.reviewController || work.reviews >= this.limit ||
        remaining <= 1000) return null
    const route = selected ?? run.route ?? run.agent.model?.current?.()
    if (!validRoute(route) || !runtime.ctx.llm?.stream) return null
    const generation = run.reviewGeneration
    const controller = new AbortController()
    run.reviewController = controller
    const stop = () => controller.abort()
    signal?.addEventListener('abort', stop, { once: true })
    const timer = runtime.deps.setTimeout(stop, Math.min(REVIEW_TIMEOUT, remaining))
    const turn = run.currentTurn
    const step = run.currentStep
    work.reviews++
    runtime._writeSnapshot(run)
    let result
    try {
      const interrupted = new Promise(resolve => controller.signal.addEventListener('abort', () => resolve(null), { once: true }))
      result = await Promise.race([interrupted, reviewWork({
        llm: runtime.ctx.llm, route, run, strategy, signal: controller.signal,
      })])
    } catch {
      result = null
    } finally {
      runtime.deps.clearTimeout(timer)
      signal?.removeEventListener('abort', stop)
      if (run.reviewController === controller) run.reviewController = null
    }
    if (!this.active(run) || generation !== run.reviewGeneration || run.currentTurn !== turn || run.currentStep !== step ||
        run.pendingUserIds.size || signal?.aborted || run.work !== work || runtime._hasQueuedUserMessage(run)) return null
    work.lastReview = result?.decision ?? 'unavailable'
    if (result) {
      work.advice = result.reason
      work.open = result.open
    } else {
      delete work.advice
      delete work.open
      runtime._warn('Independent LongTurn check unavailable or invalid. No result was accepted.')
    }
    runtime._writeSnapshot(run)
    return result
  }

  // Return true when the host has enough information to end this turn or
  // when new input supersedes the review. Otherwise the caller can steer.
  async decide(run, signal) {
    const work = run.work
    const intent = run.finishIntent
    if (intent?.outcome === 'blocked') return true
    if (openChecks(work).length) return false
    if (!intent && progressOnly(run.roundReply)) return false
    const active = work.items.filter(item => item.state !== 'waived')
    const machineOnly = fullyVerified(run)
    const canReview = this.limit && this.runtime.ctx.llm?.stream && validRoute(run.route ?? run.agent.model?.current?.())
    let outcome = 'complete'
    if (!machineOnly) {
      if (!canReview) return Boolean(intent)
      const generation = run.reviewGeneration
      const verdict = await this.review(run, signal, false)
      if (!this.active(run) || signal?.aborted || run.pendingUserIds.size || this.runtime._hasQueuedUserMessage(run) ||
          generation !== run.reviewGeneration || run.finishIntent !== intent || run.work !== work) return true
      if (!verdict || verdict.decision === 'revise') {
        run.finishIntent = null
        if (work.reviews >= this.limit) {
          this.runtime.pause(run.sessionId, 'needs-review')
          return true
        }
        return false
      }
      if (verdict.decision === 'blocked') outcome = 'blocked'
      else for (const item of active) if (item.kind === 'task') item.state = 'reviewed'
    }
    if (!intent || outcome === 'blocked') {
      const summary = run.roundReply.slice(0, 4000)
      this.runtime.checkpoint(run.sessionId, summary)
      run.finishIntent = { outcome, summary, turn: run.currentTurn }
    }
    this.runtime._writeSnapshot(run)
    return true
  }
}

export function moreWork(run) {
  const missing = checkSummary(run.work)
  if (missing) return 'Still missing observed evidence: ' + missing +
    '. Use the appropriate permitted tools. If blocked, explain the prerequisite instead of claiming success.'
  if (run.work?.lastReview === 'revise' && run.work.advice) {
    return 'Check this independent assessment against the user request, then address the gap. Assessment data: ' +
      JSON.stringify(run.work.advice)
  }
  return ''
}
