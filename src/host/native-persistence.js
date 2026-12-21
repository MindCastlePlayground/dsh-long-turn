const adapters = new Map()

function isPlainRecord(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

export function registerNativePersistentAdapter(adapter) {
  if (!adapter || typeof adapter !== 'object' || Array.isArray(adapter)) {
    throw new TypeError('native persistence adapter must be an object')
  }
  if (typeof adapter.id !== 'string' || adapter.id.trim().length === 0) {
    throw new TypeError('native persistence adapter id must be a non-empty string')
  }
  if (typeof adapter.supports !== 'function') {
    throw new TypeError('native persistence adapter supports must be a function')
  }
  if (typeof adapter.overlay !== 'function') {
    throw new TypeError('native persistence adapter overlay must be a function')
  }
  const id = adapter.id.trim()
  if (adapters.has(id)) {
    throw new Error(`native persistence adapter already registered: ${id}`)
  }
  adapters.set(id, adapter)
  return id
}

export function resolveNativePersistence(input = {}) {
  const { provider, model, config } = input ?? {}
  for (const adapter of adapters.values()) {
    if (adapter.supports({ provider, model, config }) !== true) continue
    const id = adapter.id.trim()
    const overlay = adapter.overlay({
      provider,
      model,
      config,
      objective: input.objective,
      budgetMs: input.budgetMs,
      deadlineAt: input.deadlineAt,
      roundsLeft: input.roundsLeft,
    })
    if (!isPlainRecord(overlay)) {
      throw new TypeError(
        `native persistence adapter ${adapter.id} overlay must return a plain object`,
      )
    }
    return {
      native: true,
      mode: 'native',
      adapterId: id,
      overlay,
    }
  }
  return {
    native: false,
    mode: 'emulated',
    reason: 'no-native-adapter',
  }
}

export function resetNativePersistentAdaptersForTests() {
  adapters.clear()
}
