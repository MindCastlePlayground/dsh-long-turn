import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

let tempSequence = 0

function sessionSegment(sessionId) {
  if (typeof sessionId !== 'string' || sessionId.length === 0) {
    throw new TypeError('sessionId must be a non-empty string')
  }
  return encodeURIComponent(sessionId).replace(
    /[.!'()*~]/gu,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  )
}

function formatTime(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return `${new Date(value).toISOString()} (${value})`
  }
  if (typeof value === 'string' && value.length > 0) return value
  return ''
}

function renderState(sessionId, state) {
  return [
    '# Persistent Mode STATE',
    '',
    `- session: ${sessionId}`,
    `- status: ${state.status ?? 'running'}`,
    `- objective: ${state.objective ?? ''}`,
    `- started: ${formatTime(state.startedAt)}`,
    `- deadline: ${formatTime(state.deadlineAt)}`,
    `- updatedAt: ${formatTime(state.updatedAt)}`,
    '',
    '## Progress checkpoint',
    '',
    state.checkpointText ?? '',
    '',
  ].join('\n')
}

export class RunStore {
  constructor(options = {}) {
    const config = typeof options === 'string'
      ? { root: options }
      : (options ?? {})
    this.root = config.root !== undefined && config.root !== null && config.root !== ''
      ? path.resolve(String(config.root))
      : RunStore.defaultRoot(
          config.env ?? process.env,
          config.homedir ?? os.homedir(),
        )
    this._records = new Map()
  }

  static defaultRoot(env = process.env, homedir = os.homedir()) {
    const configured = typeof env?.DSH_HOME === 'string' && env.DSH_HOME.trim().length > 0
      ? env.DSH_HOME.trim()
      : path.join(homedir, '.dsh')
    return path.join(path.resolve(configured), 'persistent-mode')
  }

  statePath(sessionId) {
    return path.join(this.root, sessionSegment(sessionId), 'STATE.md')
  }

  snapshotPath(sessionId) {
    return path.join(this.root, sessionSegment(sessionId), 'run.json')
  }

  pathFor(sessionId) {
    return this.statePath(sessionId)
  }

  read(sessionId) {
    return fs.readFileSync(this.statePath(sessionId), 'utf8')
  }

  readSnapshot(sessionId) {
    return JSON.parse(fs.readFileSync(this.snapshotPath(sessionId), 'utf8'))
  }

  saveSnapshot(sessionId, snapshot) {
    if (snapshot === null || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
      throw new TypeError('snapshot must be a JSON object')
    }
    const file = this.snapshotPath(sessionId)
    const content = `${JSON.stringify(snapshot, null, 2)}\n`
    this._writeAtomic(file, content, 'run.json')
    return file
  }

  listSnapshots() {
    let entries
    try {
      entries = fs.readdirSync(this.root, { withFileTypes: true })
    } catch {
      return []
    }
    const snapshots = []
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const file = path.join(this.root, entry.name, 'run.json')
      try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
        if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
          snapshots.push(parsed)
        }
      } catch {
        // Missing, unreadable, or malformed snapshots are ignored.
      }
    }
    return snapshots
  }

  removeEvidence(sessionId) {
    return this._removeEvidenceDirectory(path.dirname(this.statePath(sessionId)))
  }

  cleanup({
    olderThanMs = 30 * 24 * 60 * 60 * 1_000,
    now = Date.now(),
    activeSessionIds = [],
  } = {}) {
    if (!Number.isFinite(olderThanMs) || olderThanMs < 0) {
      throw new RangeError('olderThanMs must be a non-negative finite number')
    }
    if (!Number.isFinite(now)) {
      throw new RangeError('now must be a finite number')
    }
    const active = new Set(activeSessionIds ?? [])
    const cutoff = now - olderThanMs
    const terminal = new Set(['complete', 'stopped', 'expired'])
    const removed = []
    const kept = []
    let entries
    try {
      entries = fs.readdirSync(this.root, { withFileTypes: true })
    } catch {
      return { removed, kept }
    }
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const directory = path.join(this.root, entry.name)
      const runPath = path.join(directory, 'run.json')
      let raw
      try {
        raw = fs.readFileSync(runPath, 'utf8')
      } catch {
        continue
      }
      let snapshot
      try {
        snapshot = JSON.parse(raw)
      } catch {
        kept.push(entry.name)
        continue
      }
      if (snapshot === null || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
        kept.push(entry.name)
        continue
      }
      const sessionId = typeof snapshot.sessionId === 'string' && snapshot.sessionId.length > 0
        ? snapshot.sessionId
        : null
      const label = sessionId ?? entry.name
      if (
        sessionId === null
        || !terminal.has(snapshot.status)
        || !Number.isFinite(snapshot.updatedAt)
        || snapshot.updatedAt > cutoff
        || active.has(sessionId)
        || active.has(entry.name)
      ) {
        kept.push(label)
        continue
      }
      try {
        this._removeEvidenceDirectory(directory)
        removed.push(label)
      } catch {
        kept.push(label)
      }
    }
    return { removed, kept }
  }

  write(sessionId, state = {}) {
    const previous = this._records.get(sessionId) ?? {}
    const next = { ...previous, ...state }
    const file = this.statePath(sessionId)
    const content = renderState(sessionId, next)
    this._writeAtomic(file, content)
    this._records.set(sessionId, next)
    return file
  }

  init(sessionId, info = {}) {
    return this.write(sessionId, {
      objective: '',
      checkpointText: '',
      ...info,
      status: info.status ?? 'running',
    })
  }

  initialize(sessionId, info = {}) {
    return this.init(sessionId, info)
  }

  checkpoint(sessionId, summary, info = {}) {
    if (typeof summary !== 'string') {
      throw new TypeError('checkpoint summary must be a string')
    }
    const details = typeof info === 'number'
      ? { updatedAt: info }
      : (typeof info === 'string' ? { status: info } : (info ?? {}))
    return this.write(sessionId, {
      ...details,
      checkpointText: summary,
    })
  }

  writeCheckpoint(sessionId, summary, info = {}) {
    return this.checkpoint(sessionId, summary, info)
  }

  updateCheckpoint(sessionId, summary, info = {}) {
    return this.checkpoint(sessionId, summary, info)
  }

  finalize(sessionId, info = {}) {
    const details = typeof info === 'string'
      ? { status: info }
      : (info ?? {})
    return this.write(sessionId, {
      ...details,
      status: details.status ?? details.phase ?? 'stopped',
    })
  }

  _writeAtomic(file, content, fileLabel = 'STATE.md') {
    const directory = path.dirname(file)
    fs.mkdirSync(directory, { recursive: true })
    const temp = path.join(
      directory,
      `.${fileLabel}.${process.pid}.${++tempSequence}.tmp`,
    )
    try {
      fs.writeFileSync(temp, content, { encoding: 'utf8', flag: 'wx' })
      fs.renameSync(temp, file)
    } catch (error) {
      try {
        fs.rmSync(temp, { force: true })
      } catch {
        // Best-effort cleanup; preserve the original write failure.
      }
      throw error
    }
  }

  _removeEvidenceDirectory(directory) {
    let removed = false
    for (const name of ['run.json', 'STATE.md']) {
      try {
        fs.unlinkSync(path.join(directory, name))
        removed = true
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error
      }
    }
    try {
      fs.rmdirSync(directory)
    } catch {
      // Keep a directory that still contains unrelated files.
    }
    return removed
  }
}
