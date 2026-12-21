import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { RunStore } from '../src/host/store.js'

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-persistent-store-'))
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

test('RunStore defaults under DSH_HOME or ~/.dsh and accepts a custom root', (t) => {
  const temp = makeTempDir(t)
  const fromEnv = new RunStore({ env: { DSH_HOME: temp }, homedir: 'C:\\fake-home' })
  assert.equal(fromEnv.root, path.join(temp, 'persistent-mode'))

  const fromHome = new RunStore({ env: {}, homedir: temp })
  assert.equal(fromHome.root, path.join(temp, '.dsh', 'persistent-mode'))

  const blankHome = new RunStore({ env: { DSH_HOME: '   ' }, homedir: temp })
  assert.equal(blankHome.root, path.join(temp, '.dsh', 'persistent-mode'))

  const custom = makeTempDir(t)
  assert.equal(new RunStore(custom).root, path.resolve(custom))
  assert.equal(new RunStore({ root: custom }).root, path.resolve(custom))
})

test('RunStore.statePath isolates sessions under the root with a safe STATE.md filename', (t) => {
  const root = makeTempDir(t)
  const store = new RunStore({ root })
  assert.equal(
    store.statePath('session-persistent-test'),
    path.join(root, 'session-persistent-test', 'STATE.md'),
  )
  assert.match(store.statePath('session/with unsafe:chars'), /STATE\.md$/)
  assert.equal(store.statePath('session/with unsafe:chars').includes(root), true)
  assert.equal(store.statePath('..').startsWith(root), true)
  assert.throws(() => store.statePath(''), /sessionId/i)
  assert.throws(() => store.statePath(null), /sessionId/i)
})

test('init writes session/objective/started/deadline and checkpoint/finalize update STATE.md', (t) => {
  const root = makeTempDir(t)
  const store = new RunStore({ root })
  const sessionId = 'store-session-1'
  const startedAt = 1_700_000_000_000
  const deadlineAt = startedAt + 3_600_000

  const file = store.init(sessionId, {
    objective: 'Ship the persistent store',
    startedAt,
    deadlineAt,
    updatedAt: startedAt,
  })
  assert.equal(file, store.statePath(sessionId))
  assert.equal(fs.existsSync(file), true)
  let text = fs.readFileSync(file, 'utf8')
  for (const needle of [
    '# Persistent Mode STATE',
    `- session: ${sessionId}`,
    '- status: running',
    '- objective: Ship the persistent store',
    new Date(startedAt).toISOString(),
    String(startedAt),
    new Date(deadlineAt).toISOString(),
    String(deadlineAt),
  ]) {
    assert.ok(text.includes(needle), `initial STATE missing ${needle}`)
  }
  assert.equal(text.includes('## Progress checkpoint'), true)
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['STATE.md'])

  const updatedAt = startedAt + 12_000
  store.checkpoint(sessionId, 'Tests passing; next wire tools.', { updatedAt, status: 'running' })
  text = fs.readFileSync(file, 'utf8')
  assert.ok(text.includes('Tests passing; next wire tools.'))
  assert.ok(text.includes('Ship the persistent store'))
  assert.ok(text.includes(new Date(updatedAt).toISOString()))

  store.checkpoint(sessionId, 'Second checkpoint', { updatedAt: updatedAt + 1_000 })
  text = fs.readFileSync(file, 'utf8')
  assert.ok(text.includes('Second checkpoint'))
  assert.equal(text.includes('Tests passing; next wire tools.'), false)

  store.finalize(sessionId, { status: 'complete', updatedAt: updatedAt + 2_000 })
  text = fs.readFileSync(file, 'utf8')
  assert.ok(text.includes('- status: complete'))
  assert.ok(text.includes('Second checkpoint'))
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['STATE.md'])
})

test('default checkpoint/finalize overloads and read return usable state', (t) => {
  const store = new RunStore({ root: makeTempDir(t) })
  const sessionId = 'store-session-2'
  store.init(sessionId, {
    objective: 'Keep metadata while checkpointing',
    startedAt: 100,
    deadlineAt: 200,
  })
  store.checkpoint(sessionId, 'No explicit metadata')
  let text = store.read(sessionId)
  assert.ok(text.includes('Keep metadata while checkpointing'))
  assert.ok(text.includes('No explicit metadata'))

  store.finalize(sessionId, 'blocked')
  text = store.read(sessionId)
  assert.ok(text.includes('- status: blocked'))
  assert.equal(typeof store.initialize, 'function')
  assert.equal(typeof store.updateCheckpoint, 'function')
})

test('RunStore surfaces write failures and leaves no temporary file behind', (t) => {
  const root = makeTempDir(t)
  const blocker = path.join(root, 'not-a-directory')
  fs.writeFileSync(blocker, 'file blocks mkdir')
  const store = new RunStore({ root: blocker })
  assert.throws(
    () => store.init('session-failure', {
      objective: 'Fail',
      startedAt: 1,
      deadlineAt: 2,
    }),
    /file blocks mkdir|ENOTDIR|EEXIST/i,
  )
  assert.deepEqual(fs.readdirSync(root), ['not-a-directory'])
})

test('RunStore snapshots use run.json, round-trip JSON, overwrite atomically, and read back', (t) => {
  const root = makeTempDir(t)
  const store = new RunStore({ root })
  const sessionId = 'snapshot-session'
  const snapshot = {
    sessionId,
    status: 'running',
    previousPhase: null,
    budgetMs: 3_600_000,
    startedAt: 1_700_000_000_000,
    deadlineAt: 1_700_003_600_000,
    goalId: 'g1',
    objective: 'Resume me after restart',
    checkpointText: 'Tests pass; continue.',
    checkpointUpdatedAt: 1_700_000_010_000,
    statePath: store.statePath(sessionId),
    updatedAt: 1_700_000_010_000,
  }
  assert.equal(
    store.snapshotPath(sessionId),
    path.join(root, sessionId, 'run.json'),
  )
  assert.equal(store.saveSnapshot(sessionId, snapshot), store.snapshotPath(sessionId))
  assert.deepEqual(store.readSnapshot(sessionId), snapshot)
  assert.deepEqual(fs.readdirSync(path.dirname(store.snapshotPath(sessionId))), ['run.json'])

  const updated = {
    ...snapshot,
    status: 'suspended',
    previousPhase: 'running',
    checkpointText: 'Updated snapshot',
    updatedAt: snapshot.updatedAt + 1_000,
  }
  store.saveSnapshot(sessionId, updated)
  assert.deepEqual(store.readSnapshot(sessionId), updated)
  assert.deepEqual(fs.readdirSync(path.dirname(store.snapshotPath(sessionId))), ['run.json'])
})

test('RunStore.listSnapshots reads root/*/run.json and ignores malformed or unrelated entries', (t) => {
  const root = makeTempDir(t)
  const store = new RunStore({ root })
  const first = {
    sessionId: 'snapshot-a',
    status: 'armed',
    deadlineAt: 10,
  }
  const second = {
    sessionId: 'snapshot-b',
    status: 'suspended',
    previousPhase: 'running',
    deadlineAt: 20,
  }
  store.saveSnapshot('snapshot-a', first)
  store.saveSnapshot('snapshot-b', second)
  fs.mkdirSync(path.join(root, 'malformed-json'))
  fs.writeFileSync(path.join(root, 'malformed-json', 'run.json'), '{not valid json')
  fs.mkdirSync(path.join(root, 'non-object'))
  fs.writeFileSync(path.join(root, 'non-object', 'run.json'), '["not", "snapshot"]')
  fs.writeFileSync(path.join(root, 'unrelated.txt'), 'ignored')
  fs.mkdirSync(path.join(root, 'empty-directory'))

  const listed = store.listSnapshots()
  assert.ok(Array.isArray(listed))
  assert.deepEqual(
    listed.map((snapshot) => snapshot.sessionId).sort(),
    ['snapshot-a', 'snapshot-b'],
  )
  assert.deepEqual(
    listed.find((snapshot) => snapshot.sessionId === 'snapshot-a'),
    first,
  )
  assert.deepEqual(
    listed.find((snapshot) => snapshot.sessionId === 'snapshot-b'),
    second,
  )
  assert.deepEqual(new RunStore({ root: path.join(root, 'missing-root') }).listSnapshots(), [])
})

test('RunStore snapshot writes reject non-objects and surface write failures without temp files', (t) => {
  const root = makeTempDir(t)
  const store = new RunStore({ root })
  assert.throws(() => store.saveSnapshot('bad-snapshot', null), /object|snapshot/i)
  assert.throws(() => store.saveSnapshot('bad-snapshot', []), /object|snapshot/i)
  const blocker = path.join(root, 'snapshot-blocker')
  fs.writeFileSync(blocker, 'not a directory')
  assert.throws(
    () => new RunStore({ root: blocker }).saveSnapshot('x', { sessionId: 'x', status: 'running' }),
    /not a directory|ENOTDIR|EEXIST/i,
  )
  assert.deepEqual(fs.readdirSync(root), ['snapshot-blocker'])
})

test('RunStore.cleanup removes only old terminal evidence and keeps active, nonterminal, recent, and malformed runs', (t) => {
  const root = makeTempDir(t)
  const store = new RunStore({ root })
  const now = 1_700_000_000_000
  const olderThanMs = 10_000
  const cutoff = now - olderThanMs
  const base = (sessionId, status, updatedAt) => ({
    sessionId,
    status,
    previousPhase: status === 'suspended' ? 'running' : null,
    budgetMs: 60_000,
    startedAt: updatedAt - 1_000,
    deadlineAt: updatedAt + 50_000,
    goalId: 'g1',
    objective: 'Cleanup',
    checkpointText: null,
    checkpointUpdatedAt: null,
    statePath: store.statePath(sessionId),
    updatedAt,
  })
  const snapshots = [
    base('old-complete', 'complete', cutoff - 1),
    base('old-stopped', 'stopped', cutoff),
    base('old-expired', 'expired', cutoff - 500),
    base('recent-complete', 'complete', cutoff + 1),
    base('running-old', 'running', cutoff - 1),
    base('armed-old', 'armed', cutoff - 1),
    base('paused-old', 'paused', cutoff - 1),
    base('suspended-old', 'suspended', cutoff - 1),
    base('active-current', 'complete', cutoff - 1),
  ]
  for (const snapshot of snapshots) {
    store.saveSnapshot(snapshot.sessionId, snapshot)
    fs.writeFileSync(snapshot.statePath, '# Persistent Mode STATE\n')
  }
  fs.mkdirSync(path.join(root, 'malformed-old'))
  fs.writeFileSync(path.join(root, 'malformed-old', 'run.json'), '{broken json')
  fs.writeFileSync(path.join(root, 'malformed-old', 'STATE.md'), 'malformed state')

  const result = store.cleanup({
    olderThanMs,
    now,
    activeSessionIds: ['active-current'],
  })
  assert.deepEqual([...result.removed].sort(), ['old-complete', 'old-expired', 'old-stopped'])
  for (const removed of result.removed) {
    assert.equal(fs.existsSync(path.join(root, removed)), false, removed)
  }
  for (const kept of [
    'recent-complete',
    'running-old',
    'armed-old',
    'paused-old',
    'suspended-old',
    'active-current',
    'malformed-old',
  ]) {
    assert.equal(fs.existsSync(path.join(root, kept, 'run.json')), true, kept)
    assert.ok(result.kept.includes(kept), kept)
  }
  assert.equal(fs.existsSync(store.statePath('recent-complete')), true)
  assert.equal(fs.existsSync(store.statePath('active-current')), true)
  assert.equal(result.removed.includes('active-current'), false)
})

test('RunStore.removeEvidence deletes run.json and STATE.md and leaves unrelated files', (t) => {
  const root = makeTempDir(t)
  const store = new RunStore({ root })
  const sessionId = 'remove-evidence'
  store.saveSnapshot(sessionId, { sessionId, status: 'stopped', updatedAt: 1 })
  fs.writeFileSync(store.statePath(sessionId), 'state')
  const extra = path.join(root, sessionId, 'notes.txt')
  fs.writeFileSync(extra, 'keep')
  assert.equal(store.removeEvidence(sessionId), true)
  assert.equal(fs.existsSync(store.snapshotPath(sessionId)), false)
  assert.equal(fs.existsSync(store.statePath(sessionId)), false)
  assert.equal(fs.existsSync(extra), true)
  assert.equal(store.removeEvidence('missing-session'), false)
})
