import path from 'node:path'
import { MAX_CHECKPOINT_LENGTH, MAX_WAIT_SECONDS } from './runtime.js'

export const PERSISTENT_TOOL_NAMES = [
  'persistent_clock',
  'persistent_checkpoint',
  'persistent_wait',
  'persistent_watch_file',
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
    throw new Error(`${toolName} requires Persistent mode to be active for this session`)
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

const CLOCK_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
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
    name: 'persistent_clock',
    host: 'independent',
    description: 'Inspect Persistent Mode state: current phase, remaining budget, deadline, rounds left, Resting state, checkpoint timestamp, wrap-up mode, and the STATE.md path. Requires a live active Persistent Mode session.',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    output: {
      schema: CLOCK_OUTPUT_SCHEMA,
      render: renderJsonText,
    },
    async execute(args, exec) {
      const sessionId = requireActiveSession(runtime, exec, 'persistent_clock')
      assertObjectArgs(args, 'persistent_clock', new Set())
      return runtime.clock(sessionId)
    },
  }
}

export function createPersistentCheckpointTool(runtime) {
  return {
    name: 'persistent_checkpoint',
    host: 'independent',
    description: 'Save a durable Persistent Mode progress checkpoint to STATE.md for later rounds. The summary is trimmed and must be non-empty and at most 16000 characters. Requires a live active Persistent Mode session.',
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
      const sessionId = requireActiveSession(runtime, exec, 'persistent_checkpoint')
      assertObjectArgs(args, 'persistent_checkpoint', new Set(['summary']))
      if (typeof args.summary !== 'string') {
        throw new TypeError('persistent_checkpoint summary must be a string')
      }
      const summary = args.summary.trim()
      if (summary.length === 0) {
        throw new RangeError('persistent_checkpoint summary must be non-empty')
      }
      if (summary.length > MAX_CHECKPOINT_LENGTH) {
        throw new RangeError(
          `persistent_checkpoint summary must be at most ${MAX_CHECKPOINT_LENGTH} characters`,
        )
      }
      return runtime.checkpoint(sessionId, summary)
    },
  }
}

export function createPersistentWaitTool(runtime) {
  return {
    name: 'persistent_wait',
    host: 'independent',
    description: 'Enter Resting in Persistent Mode without generating model calls. Waits for a timer, the remaining budget deadline, or a new real user message. seconds must be a whole number from 1 to 86400 and is clamped to the run deadline. Requires a live active Persistent Mode session.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        seconds: {
          type: 'integer',
          description: 'Whole seconds to rest, from 1 to 86400 inclusive. The wait is clamped to the remaining budget deadline.',
        },
        reason: {
          type: 'string',
          description: 'Short non-empty reason for Resting; shown by persistent_clock while waiting.',
        },
      },
      required: ['seconds', 'reason'],
    },
    output: {
      schema: WAIT_OUTPUT_SCHEMA,
      render: renderJsonText,
    },
    async execute(args, exec) {
      const sessionId = requireActiveSession(runtime, exec, 'persistent_wait')
      assertObjectArgs(args, 'persistent_wait', new Set(['seconds', 'reason']))
      const seconds = args.seconds
      if (
        !Number.isInteger(seconds)
        || seconds < 1
        || seconds > MAX_WAIT_SECONDS
      ) {
        throw new RangeError(
          `persistent_wait seconds must be an integer between 1 and ${MAX_WAIT_SECONDS}`,
        )
      }
      if (typeof args.reason !== 'string') {
        throw new TypeError('persistent_wait reason must be a string')
      }
      const reason = args.reason.trim()
      if (reason.length === 0) {
        throw new RangeError('persistent_wait reason must be non-empty')
      }
      return runtime.wait(sessionId, seconds, reason, exec.signal)
    },
  }
}

export function createPersistentWatchFileTool(runtime) {
  return {
    name: 'persistent_watch_file',
    host: 'independent',
    description: 'Enter Resting in Persistent Mode while watching one absolute file path for creation or change. Polls at the configured interval, resolves changed:true on appearance or change and changed:false on timeout, and wakes on user messages, pause, stop, expiry, or dispose. path must be absolute and at most 4096 characters; timeoutSeconds is a whole number from 1 to 86400; reason is required. Requires a live active Persistent Mode session.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        path: {
          type: 'string',
          description: 'Absolute path of the file to watch, 1 to 4096 characters. A missing file is not an error and is watched until it appears.',
        },
        timeoutSeconds: {
          type: 'integer',
          description: 'Whole seconds to watch, from 1 to 86400 inclusive. The watch timeout is clamped to the remaining budget deadline.',
        },
        reason: {
          type: 'string',
          description: 'Short non-empty reason for Resting while watching; shown by persistent_clock.',
        },
      },
      required: ['path', 'timeoutSeconds', 'reason'],
    },
    output: {
      schema: WATCH_FILE_OUTPUT_SCHEMA,
      render: renderJsonText,
    },
    async execute(args, exec) {
      const sessionId = requireActiveSession(runtime, exec, 'persistent_watch_file')
      assertObjectArgs(
        args,
        'persistent_watch_file',
        new Set(['path', 'timeoutSeconds', 'reason']),
      )
      if (
        typeof args.path !== 'string'
        || args.path.trim().length === 0
        || args.path.length > 4_096
        || !path.isAbsolute(args.path)
      ) {
        throw new RangeError('persistent_watch_file path must be an absolute path of at most 4096 characters')
      }
      const timeoutSeconds = args.timeoutSeconds
      if (
        !Number.isInteger(timeoutSeconds)
        || timeoutSeconds < 1
        || timeoutSeconds > MAX_WAIT_SECONDS
      ) {
        throw new RangeError(
          `persistent_watch_file timeoutSeconds must be an integer between 1 and ${MAX_WAIT_SECONDS}`,
        )
      }
      if (typeof args.reason !== 'string') {
        throw new TypeError('persistent_watch_file reason must be a string')
      }
      const reason = args.reason.trim()
      if (reason.length === 0) {
        throw new RangeError('persistent_watch_file reason must be non-empty')
      }
      return runtime.watchFile(sessionId, args.path, timeoutSeconds, reason, exec.signal)
    },
  }
}

export function createPersistentToolDefinitions(runtime) {
  return [
    createPersistentClockTool(runtime),
    createPersistentCheckpointTool(runtime),
    createPersistentWaitTool(runtime),
    createPersistentWatchFileTool(runtime),
  ]
}

export function createPersistentTools(runtime) {
  return createPersistentToolDefinitions(runtime)
}

export default createPersistentToolDefinitions
