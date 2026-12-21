import test from 'node:test'
import assert from 'node:assert/strict'
import {
  registerNativePersistentAdapter,
  resolveNativePersistence,
  resetNativePersistentAdaptersForTests,
} from '../src/host/native-persistence.js'

test.afterEach(() => {
  resetNativePersistentAdaptersForTests()
})

test('native persistence defaults to an honest emulated result when no adapter is registered', () => {
  resetNativePersistentAdaptersForTests()
  assert.deepEqual(
    resolveNativePersistence({
      provider: 'deepseek',
      model: 'deepseek-chat',
      config: { defaultBudget: '24h' },
      objective: 'ship',
      budgetMs: 1_000,
      deadlineAt: 2_000,
      roundsLeft: 3,
    }),
    {
      native: false,
      mode: 'emulated',
      reason: 'no-native-adapter',
    },
  )
})

test('a supporting adapter resolves native mode, receives supports/overlay args, and returns its overlay', () => {
  const supportsCalls = []
  const overlayCalls = []
  const overlay = { reasoningEffort: 'max', nativeDeadlineMs: 2_000 }
  const id = registerNativePersistentAdapter({
    id: 'adapter-a',
    supports(args) {
      supportsCalls.push(args)
      return args.provider === 'provider-native' && args.model === 'model-native'
    },
    overlay(args) {
      overlayCalls.push(args)
      return overlay
    },
  })
  assert.equal(id, 'adapter-a')
  const config = { native: { mode: 'strict' } }
  const result = resolveNativePersistence({
    provider: 'provider-native',
    model: 'model-native',
    config,
    objective: 'Finish the migration',
    budgetMs: 90_000,
    deadlineAt: 2_000,
    roundsLeft: 7,
  })
  assert.deepEqual(result, {
    native: true,
    mode: 'native',
    adapterId: 'adapter-a',
    overlay,
  })
  assert.deepEqual(supportsCalls, [{
    provider: 'provider-native',
    model: 'model-native',
    config,
  }])
  assert.deepEqual(overlayCalls, [{
    provider: 'provider-native',
    model: 'model-native',
    config,
    objective: 'Finish the migration',
    budgetMs: 90_000,
    deadlineAt: 2_000,
    roundsLeft: 7,
  }])
  assert.equal(result.overlay, overlay)
})

test('unsupported adapters are skipped without calling overlay and first matching adapter wins', () => {
  const overlayCalls = []
  registerNativePersistentAdapter({
    id: 'first',
    supports() {
      return false
    },
    overlay(args) {
      overlayCalls.push({ adapter: 'first', args })
      return { selected: 'first' }
    },
  })
  registerNativePersistentAdapter({
    id: 'second',
    supports() {
      return true
    },
    overlay(args) {
      overlayCalls.push({ adapter: 'second', args })
      return { selected: 'second' }
    },
  })
  registerNativePersistentAdapter({
    id: 'third',
    supports() {
      return true
    },
    overlay() {
      overlayCalls.push({ adapter: 'third' })
      return { selected: 'third' }
    },
  })
  const result = resolveNativePersistence({ provider: 'p', model: 'm', config: {} })
  assert.equal(result.native, true)
  assert.equal(result.mode, 'native')
  assert.equal(result.adapterId, 'second')
  assert.deepEqual(result.overlay, { selected: 'second' })
  assert.equal(overlayCalls.length, 1)
  assert.equal(overlayCalls[0].adapter, 'second')

  resetNativePersistentAdaptersForTests()
  registerNativePersistentAdapter({
    id: 'mismatch',
    supports() {
      return false
    },
    overlay() {
      overlayCalls.push({ adapter: 'mismatch' })
      return { selected: 'mismatch' }
    },
  })
  assert.deepEqual(
    resolveNativePersistence({ provider: 'p', model: 'm', config: {} }),
    {
      native: false,
      mode: 'emulated',
      reason: 'no-native-adapter',
    },
  )
  assert.equal(overlayCalls.length, 1)
})

test('adapter registration validates the contract, rejects duplicate ids, and reset allows re-registration', () => {
  const valid = {
    id: 'valid-adapter',
    supports() {
      return true
    },
    overlay() {
      return { ok: true }
    },
  }
  for (const invalid of [
    null,
    undefined,
    {},
    { ...valid, id: '' },
    { ...valid, id: '   ' },
    { ...valid, id: 4 },
    { ...valid, supports: null },
    { ...valid, overlay: null },
  ]) {
    assert.throws(
      () => registerNativePersistentAdapter(invalid),
      /adapter|id|supports|overlay/i,
    )
  }
  registerNativePersistentAdapter(valid)
  assert.throws(
    () => registerNativePersistentAdapter({ ...valid, overlay: () => ({ other: true }) }),
    /duplicate|already|valid-adapter/i,
  )
  assert.equal(resolveNativePersistence({}).adapterId, 'valid-adapter')
  resetNativePersistentAdaptersForTests()
  assert.equal(
    resolveNativePersistence({}).native,
    false,
  )
  assert.equal(registerNativePersistentAdapter(valid), 'valid-adapter')
})

test('a matching adapter must return a plain overlay object', () => {
  for (const invalidOverlay of [null, undefined, [], 'native', 4]) {
    resetNativePersistentAdaptersForTests()
    registerNativePersistentAdapter({
      id: `bad-overlay-${String(invalidOverlay)}`,
      supports() {
        return true
      },
      overlay() {
        return invalidOverlay
      },
    })
    assert.throws(
      () => resolveNativePersistence({ provider: 'p', model: 'm', config: {} }),
      /overlay|plain object/i,
    )
  }
})

test('plain overlay objects include null-prototype objects', () => {
  registerNativePersistentAdapter({
    id: 'null-proto',
    supports() {
      return true
    },
    overlay() {
      return Object.assign(Object.create(null), { field: 'value' })
    },
  })
  const result = resolveNativePersistence({ provider: 'p', model: 'm', config: {} })
  assert.equal(result.native, true)
  assert.equal(result.overlay.field, 'value')
  assert.equal(Object.getPrototypeOf(result.overlay), null)
})
