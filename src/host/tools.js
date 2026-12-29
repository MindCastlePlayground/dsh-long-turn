import path from 'node:path'
import { MAX_CHECKPOINT_LENGTH, MAX_WAIT_SECONDS } from './runtime.js'

export const PERSISTENT_TOOL_NAMES = [
  'longturn_clock',
  'longturn_checkpoint',
  'longturn_wait',
  'longturn_watch_file',
  'longturn_finish',
]

const renderJsonText = (_args, value) => [
  { type: 'text', text: JSON.stringify(value) },
]

function assertObjectArgs(args, toolName, allowedKeys) {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    throw new TypeError(`${toolName} arguments must be a JSON object`)
  }
  for (const key of Object.keys(args)) {
    if (!allowedKeys.has(key)) {
      throw new TypeError(`${toolName} does not accept argument "${key}"`)
    }
  }
}

function requireActiveSession(runtime, exec, toolName) {
  const agent = exec?.agent
  if (!agent || typeof agent.id !== 'string') {
    throw new Error(`${toolName} requires a live agent session`)
  }
  if (runtime?.ctx?.agents?.get?.(agent.id) !== agent) {
    throw new Error(`${toolName} requires the live agent session`)
  }
  if (!runtime.isActive(agent.id)) {
    throw new Error(`${toolName} requires LongTurn to be active for this session`)
  }
  return agent.id
}

const RESTING_SCHEMA = {
  oneOf: [
    { type: 'null' },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        since: { type: 'number' },
        until: { type: 'number' },
        reason: { type: 'string' },
      },
      required: ['since', 'until', 'reason'],
    },
  ],
}

const MONITOR_FIELDS = {
  stopWhen: { type: 'string', description: 'Observable condition for ending monitoring. Keep this unchanged between checks unless the user redirects you.' },
  lastStatus: { type: 'string', description: 'Last verified observation, including what to check next.' },
  resultReady: { type: 'boolean', description: 'True only after the usable result was shared with the user. Omit on later checks.' },
}

function monitorOptions(args) {
  const result = {}
  for (const key of ['stopWhen', 'lastStatus']) {
    const value = args[key]
    if (value === undefined) continue
    if (typeof value !== 'string' || !value.trim() || value.length > 1000) {
      throw new TypeError(key + ' must be a non-empty string of up to 1000 characters')
    }
    result[key] = value.trim()
  }
  if (args.resultReady !== undefined) {
    if (typeof args.resultReady !== 'boolean') throw new TypeError('resultReady must be a boolean')
    result.resultReady = args.resultReady
  }
  return result
}

const CLOCK_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    rolling: { type: 'boolean' },
    history: { type: 'string' },
    monitor: {
      type: 'object', additionalProperties: false,
      properties: {
        ...MONITOR_FIELDS, reason: { type: 'string' }, nextCheckAt: { type: 'number' },
        lastWake: { type: 'string' }, file: { type: 'string' },
      },
      required: ['reason'],
    },
    now: { type: 'number' },
    phase: { type: 'string' },
    remainingMs: { type: 'number' },
    deadlineAt: { type: 'number' },
    budgetMs: { type: 'number' },
    roundsLeft: { type: 'number' },
    goalId: {
      oneOf: [
        { type: 'string' },
        { type: 'null' },
      ],
    },
    resting: RESTING_SCHEMA,
    checkpointUpdatedAt: {
      oneOf: [
        { type: 'number' },
        { type: 'null' },
      ],
    },
    statePath: { type: 'string' },
    paused: { type: 'boolean' },
    pausedRemainingMs: {
      oneOf: [
        { type: 'number' },
        { type: 'null' },
      ],
    },
    wrapUp: { type: 'boolean' },
    recoveredFromRestart: { type: 'boolean' },
  },
  required: [
    'now',
    'phase',
    'remainingMs',
    'deadlineAt',
    'budgetMs',
    'roundsLeft',
    'goalId',
    'resting',
    'checkpointUpdatedAt',
    'statePath',
    'paused',
    'pausedRemainingMs',
    'wrapUp',
    'recoveredFromRestart',
  ],
}

const CHECKPOINT_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    saved: { type: 'boolean' },
    checkpointUpdatedAt: { type: 'number' },
    statePath: { type: 'string' },
  },
  required: ['saved', 'checkpointUpdatedAt', 'statePath'],
}

const WAIT_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    waited: { type: 'boolean' },
    endedBy: { type: 'string' },
    seconds: { type: 'integer' },
    reason: { type: 'string' },
  },
  required: ['waited', 'endedBy', 'seconds', 'reason'],
}

const WATCH_FILE_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    watched: { type: 'boolean' },
    changed: { type: 'boolean' },
    path: { type: 'string' },
    reason: { type: 'string' },
    elapsedMs: { type: 'number' },
    endedBy: { type: 'string' },
  },
  required: ['watched', 'changed', 'path', 'reason', 'elapsedMs'],
}

export function createPersistentClockTool(runtime) {
  return {
    name: 'longturn_clock',
    host: 'independent',
    description: 'Inspect LongTurn state: current phase, remaining budget, deadline, rounds left, Resting state, checkpoint timestamp, wrap-up mode, and the STATE.md path. Requires a live active LongTurn session.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string',
          description: 'Optional search (up to 160 characters) by requirement ID (#2), keyword, file or tool name. Returns saved summaries without raw tool output.' },
      },
      additionalProperties: false,
    },
    output: {
      schema: CLOCK_OUTPUT_SCHEMA,
      render: renderJsonText,
    },
    async execute(args, exec) {
      const sessionId = requireActiveSession(runtime, exec, 'longturn_clock')
      assertObjectArgs(args, 'longturn_clock', new Set(['query']))
      if (args.query !== undefined && (typeof args.query !== 'string' || !args.query.trim() || args.query.length > 160)) {
        throw new TypeError('query must be a non-empty string of up to 160 characters')
      }
      return runtime.clock(sessionId, args.query?.trim())
    },
  }
}

export function createPersistentCheckpointTool(runtime) {
  return {
    name: 'longturn_checkpoint',
    host: 'independent',
    description: 'Save a durable LongTurn progress checkpoint to STATE.md for later rounds. The summary is trimmed and must be non-empty and at most 16000 characters. Requires a live active LongTurn session.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        summary: {
          type: 'string',
          description: 'Concise durable progress, decisions, verification evidence, and next steps to preserve. Trimmed; 1 to 16000 characters.',
        },
      },
      required: ['summary'],
    },
    output: {
      schema: CHECKPOINT_OUTPUT_SCHEMA,
      render: renderJsonText,
    },
    async execute(args, exec) {
      const sessionId = requireActiveSession(runtime, exec, 'longturn_checkpoint')
      assertObjectArgs(args, 'longturn_checkpoint', new Set(['summary']))
      if (typeof args.summary !== 'string') {
        throw new TypeError('longturn_checkpoint summary must be a string')
      }
      const summary = args.summary.trim()
      if (summary.length === 0) {
        throw new RangeError('longturn_checkpoint summary must be non-empty')
      }
      if (summary.length > MAX_CHECKPOINT_LENGTH) {
        throw new RangeError(
          `longturn_checkpoint summary must be at most ${MAX_CHECKPOINT_LENGTH} characters`,
        )
      }
      return runtime.checkpoint(sessionId, summary)
    },
  }
}

export function createPersistentWaitTool(runtime) {
  return {
    name: 'longturn_wait',
    host: 'independent',
    description: 'Enter Resting in LongTurn without generating model calls. Waits for a timer, the remaining budget deadline, or a new real user message. seconds must be a whole number from 1 to 86400 and respects fixed deadlines. Requires a live active LongTurn session.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ...MONITOR_FIELDS,
        seconds: {
          type: 'integer',
          description: 'Whole seconds to rest, from 1 to 86400 inclusive. The wait is clamped to any fixed deadline.',
        },
        reason: {
          type: 'string',
          description: 'Short non-empty reason for Resting; shown by longturn_clock while waiting.',
        },
      },
      required: ['seconds', 'reason'],
    },
    output: {
      schema: WAIT_OUTPUT_SCHEMA,
      render: renderJsonText,
    },
    async execute(args, exec) {
      const sessionId = requireActiveSession(runtime, exec, 'longturn_wait')
      assertObjectArgs(args, 'longturn_wait', new Set(['seconds', 'reason', ...Object.keys(MONITOR_FIELDS)]))
      const seconds = args.seconds
      if (
        !Number.isInteger(seconds)
        || seconds < 1
        || seconds > MAX_WAIT_SECONDS
      ) {
        throw new RangeError(
          `longturn_wait seconds must be an integer between 1 and ${MAX_WAIT_SECONDS}`,
        )
      }
      if (typeof args.reason !== 'string') {
        throw new TypeError('longturn_wait reason must be a string')
      }
      const reason = args.reason.trim()
      if (reason.length === 0) {
        throw new RangeError('longturn_wait reason must be non-empty')
      }
      return runtime.wait(sessionId, seconds, reason, exec.signal, false, monitorOptions(args))
    },
  }
}

export function createPersistentWatchFileTool(runtime) {
  return {
    name: 'longturn_watch_file',
    host: 'independent',
    description: 'Enter Resting in LongTurn while watching one absolute file path for creation or change. Polls at the configured interval, resolves changed:true on appearance or change and changed:false on timeout, and wakes on user messages, pause, stop, expiry, or dispose. path must be absolute and at most 4096 characters; timeoutSeconds is a whole number from 1 to 86400; reason is required. Requires a live active LongTurn session.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ...MONITOR_FIELDS,
        path: {
          type: 'string',
          description: 'Absolute path of the file to watch, 1 to 4096 characters. A missing file is not an error and is watched until it appears.',
        },
        timeoutSeconds: {
          type: 'integer',
          description: 'Whole seconds to watch, from 1 to 86400 inclusive. The watch timeout is clamped to any fixed deadline.',
        },
        reason: {
          type: 'string',
          description: 'Short non-empty reason for Resting while watching; shown by longturn_clock.',
        },
      },
      required: ['path', 'timeoutSeconds', 'reason'],
    },
    output: {
      schema: WATCH_FILE_OUTPUT_SCHEMA,
      render: renderJsonText,
    },
    async execute(args, exec) {
      const sessionId = requireActiveSession(runtime, exec, 'longturn_watch_file')
      assertObjectArgs(
        args,
        'longturn_watch_file',
        new Set(['path', 'timeoutSeconds', 'reason', ...Object.keys(MONITOR_FIELDS)]),
      )
      if (
        typeof args.path !== 'string'
        || args.path.trim().length === 0
        || args.path.length > 4_096
        || !path.isAbsolute(args.path)
      ) {
        throw new RangeError('longturn_watch_file path must be an absolute path of at most 4096 characters')
      }
      const timeoutSeconds = args.timeoutSeconds
      if (
        !Number.isInteger(timeoutSeconds)
        || timeoutSeconds < 1
        || timeoutSeconds > MAX_WAIT_SECONDS
      ) {
        throw new RangeError(
          `longturn_watch_file timeoutSeconds must be an integer between 1 and ${MAX_WAIT_SECONDS}`,
        )
      }
      if (typeof args.reason !== 'string') {
        throw new TypeError('longturn_watch_file reason must be a string')
      }
      const reason = args.reason.trim()
      if (reason.length === 0) {
        throw new RangeError('longturn_watch_file reason must be non-empty')
      }
      return runtime.watchFile(sessionId, args.path, timeoutSeconds, reason, exec.signal, monitorOptions(args))
    },
  }
}

export function createPersistentFinishTool(runtime) {
  return {
    name: 'longturn_finish',
    host: 'independent',
    description: 'Finish this LongTurn task after verification, or report an external blocker. Call alone, then send the user the final result. No Goal id is needed.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        outcome: { type: 'string', enum: ['complete', 'blocked'] },
        summary: { type: 'string', description: 'Verification evidence or the missing input. At most 16000 characters.' },
      },
      required: ['outcome', 'summary'],
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: { outcome: { type: 'string' }, next: { type: 'string' } },
        required: ['outcome', 'next'],
      },
      render: renderJsonText,
    },
    async execute(args, exec) {
      const id = requireActiveSession(runtime, exec, 'longturn_finish')
      assertObjectArgs(args, 'longturn_finish', new Set(['outcome', 'summary']))
      return runtime.finish(id, args.outcome, args.summary)
    },
  }
}

export function createPersistentToolDefinitions(runtime) {
  return [
    createPersistentClockTool(runtime),
    createPersistentCheckpointTool(runtime),
    createPersistentWaitTool(runtime),
    createPersistentWatchFileTool(runtime),
    createPersistentFinishTool(runtime),
  ]
}

export function createPersistentTools(runtime) {
  return createPersistentToolDefinitions(runtime)
}

export default createPersistentToolDefinitions
