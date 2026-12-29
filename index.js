import { PersistentRuntime } from './src/host/runtime.js'
import { createPersistentModeProjection } from './src/host/projection.js'
import { buildPersistentPrompt } from './src/host/prompt.js'
import { createPersistentToolDefinitions } from './src/host/tools.js'
import { formatRemaining } from './src/host/core.js'
import { createControlRoute } from './src/host/control.js'

export const name = 'longturn'
export const inject = [
  'commands',
  'systemPrompt',
  'goals',
  'agents',
  'sessionProjections',
  'tools',
  'llm',
]

function warn(ctx, message, error) {
  try {
    const logger = ctx?.logger
    if (!logger || typeof logger.warn !== 'function') return
    if (error === undefined) logger.warn(message)
    else {
      const detail = error instanceof Error ? error.message : String(error)
      logger.warn(`${message}: ${detail}`, error)
    }
  } catch {
    // A logging failure must not break plugin registration or command handling.
  }
}

function restoreWith(ctx, runtime, controller) {
  if (!controller || typeof controller.resolveAgent !== 'function') return
  try {
    const pending = runtime.restoreSuspended(controller)
    if (pending && typeof pending.catch === 'function') {
      pending.catch((error) => {
        warn(ctx, '[dsh-longturn] Failed to restore suspended runs', error)
      })
    }
  } catch (error) {
    warn(ctx, '[dsh-longturn] Failed to start restoring suspended runs', error)
  }
}

function startAutoRestore(ctx, runtime) {
  let controller
  try {
    if (typeof ctx?.get === 'function') controller = ctx.get('sessionController')
    if (!controller) controller = ctx?.sessionController
  } catch (error) {
    warn(ctx, '[dsh-longturn] Failed to look up sessionController for restore', error)
  }
  if (controller && typeof controller.resolveAgent === 'function') {
    restoreWith(ctx, runtime, controller)
    return null
  }
  if (typeof ctx?.inject !== 'function') return null
  try {
    const fiber = ctx.inject(['sessionController'], (scope) => {
      let scoped
      try {
        scoped = typeof scope?.get === 'function'
          ? scope.get('sessionController')
          : scope?.sessionController
        if (!scoped) scoped = scope?.sessionController
      } catch (error) {
        warn(ctx, '[dsh-longturn] Failed to resolve injected sessionController', error)
        return
      }
      restoreWith(ctx, runtime, scoped)
    })
    if (fiber && typeof fiber.then === 'function') {
      Promise.resolve(fiber).catch((error) => {
        if (!runtime.disposed) {
          warn(ctx, '[dsh-longturn] Failed to inject sessionController for restore', error)
        }
      })
    }
    return fiber ?? null
  } catch (error) {
    warn(ctx, '[dsh-longturn] Failed to inject sessionController for restore', error)
    return null
  }
}

function webServerOf(scope) {
  if (!scope) return null
  let server
  try {
    server = typeof scope.get === 'function' ? scope.get('webServer') : scope.webServer
  } catch {
    server = undefined
  }
  if (!server) {
    try {
      server = scope.webServer
    } catch {
      server = undefined
    }
  }
  return server && typeof server.register === 'function' ? server : null
}

function startControlRoute(ctx, runtime) {
  const install = (owner, server) => {
    try {
      const register = () => server.register(createControlRoute(runtime, ctx))
      if (owner && typeof owner.effect === 'function') {
        return owner.effect(register, 'dsh-longturn: owner-only control route')
      }
      return register()
    } catch (error) {
      warn(ctx, '[dsh-longturn] Failed to register the silent control route', error)
      return undefined
    }
  }
  const direct = webServerOf(ctx)
  if (direct) {
    install(ctx, direct)
    return null
  }
  if (typeof ctx?.inject !== 'function') return null
  try {
    const fiber = ctx.inject(['webServer'], (scope) => {
      const server = webServerOf(scope)
      if (server) install(scope, server)
    })
    if (fiber && typeof fiber.then === 'function') {
      Promise.resolve(fiber).catch((error) => {
        if (!runtime.disposed) {
          warn(ctx, '[dsh-longturn] Failed to inject webServer for the control route', error)
        }
      })
    }
    return fiber ?? null
  } catch (error) {
    warn(ctx, '[dsh-longturn] Failed to inject webServer for the control route', error)
    return null
  }
}

export function apply(ctx, config = {}) {
  const runtime = new PersistentRuntime(ctx, config)

  try {
    const registration = ctx.sessionProjections.register(
      createPersistentModeProjection({ defaultBudgetMs: runtime.defaultBudgetMs }),
    )
    if (registration && typeof registration.catch === 'function') {
      registration.catch((error) => {
        warn(ctx, '[dsh-longturn] Failed to register longTurn projection', error)
      })
    } else if (registration && typeof registration.then === 'function') {
      Promise.resolve(registration).catch((error) => {
        warn(ctx, '[dsh-longturn] Failed to register longTurn projection', error)
      })
    }
  } catch (error) {
    warn(ctx, '[dsh-longturn] Failed to register longTurn projection', error)
  }

  ctx.effect(() => ctx.commands.register({
    name: 'longturn',
    description: 'LongTurn: on [duration|auto] [text], off, pause, resume, wake, budget <duration|auto>, drop <id>, cleanup [days], status',
    handler: (invocation) => runtime.command(invocation),
  }))

  ctx.effect(() => ctx.systemPrompt.section({
    name: 'longturn:policy',
    order: 700,
    interpolate: false,
    text: (assembly) => {
      const session = assembly?.session
      if (!session || !runtime.isActive(session.id)) return ''
      const status = runtime.status(session.id)
      return buildPersistentPrompt({
        budgetLabel: formatRemaining(status?.remainingMs ?? 0),
        roundsLeft: runtime.roundsLeft(session.id),
        checkpoint: runtime.checkpointText(session.id),
        wrapUp: status?.wrapUp === true,
        recovered: status?.recoveredFromRestart === true,
      })
    },
  }))

  ctx.effect(() => ctx.systemPrompt.context({
    name: 'longturn:time',
    order: 700,
    required: true,
    interpolate: false,
    text: ({ session }) => session ? runtime.timeContext(session.id) : '',
  }))

  for (const tool of createPersistentToolDefinitions(runtime)) {
    ctx.effect(() => ctx.tools.register(tool))
  }

  let restoreFiber = null
  let controlFiber = null
  ctx.effect(() => () => {
    runtime.dispose()
    if (restoreFiber && typeof restoreFiber.dispose === 'function') {
      try {
        restoreFiber.dispose()
      } catch (error) {
        warn(ctx, '[dsh-longturn] Failed to dispose sessionController restore injection', error)
      }
    }
    if (controlFiber && typeof controlFiber.dispose === 'function') {
      try {
        controlFiber.dispose()
      } catch (error) {
        warn(ctx, '[dsh-longturn] Failed to dispose the control route injection', error)
      }
    }
  })

  controlFiber = startControlRoute(ctx, runtime)
  restoreFiber = startAutoRestore(ctx, runtime)
}
