import { createHash } from 'node:crypto'
import path from 'node:path'

// Only user text creates requirements. A check describes evidence to observe,
// never a command to run. Free-form goals stay separate from machine checks.
const MAX_ITEMS = 48
const MAX_EVENTS = 48
const SHELL = new Set(['bash', 'pwsh', 'shell', 'run_command', 'exec_command'])
const WRITERS = new Set(['write', 'edit', 'write_file', 'edit_file', 'apply_patch'])
const WAIT = new Set(['longturn_wait', 'longturn_watch_file'])
const METADATA = new Set(['longturn_checkpoint', 'longturn_clock', 'longturn_finish', 'todo_write'])
const TEST = /^(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test(?::[\w-]+)?|(?:npx\s+)?(?:vitest|jest|mocha|playwright\s+test)|node\s+--test|pytest|python(?:3(?:\.\d+)?)?(?:\s+-[BIu]+)*\s+-m\s+(?:pytest|unittest)|(?:cargo|go|dotnet|gradle|mvn)\s+test|(?:\.\/)?gradlew\s+test)(?:\s|$)/i
const NEGATIVE = /无需|不用|不要|不必|禁止|不允许|先不|不(?:再|能|得)?(?:运行|执行|修改|写入|创建|测试)|只读|仅分析|如何|举例|例如|假如|如果|[?？]|\b(?:skip|avoid|without|never|do not|don't|no need|example|if|how to|read.only)\b/i
const TEST_REQUEST = /(?:跑(?:一下|一遍|完|通)?|运行|执行|通过)(?:所有|相关|全部|现有|对应|单元|自动化|集成|回归|项目的)*测试(?!用例的|报告|文件|脚本的|环境)|\b(?:run|pass|rerun)\s+(?:the\s+|all\s+|unit\s+|existing\s+|integration\s+|project\s+)*tests?\b/i
const QUOTED_COMMAND = /(?:执行|运行|跑(?:一下)?|\b(?:run|execute)\s+)\s*[:：]?\s*\x60([^\x60\n]{1,380})\x60/gi
const QUOTED_FILE = /(?:新增|创建|写入|修改|更新|编辑|新建|\b(?:write|create|edit|update|modify)\s+)\s*(?:文件|file\s+)?\s*\x60([^\x60\n]{1,320})\x60/gi
// Future actions behind a user decision belong in the task description.
const DEFERRED = /(?:等|待)我(?:明确)?(?:确认|批准|同意)|我(?:确认|批准|同意)(?:方案)?(?:后|再|才)|\b(?:after|once|until) I (?:approve|confirm)\b/i
// Keep a complete shell expression intact. Only infer an unquoted test
// command when it fills the line and all following tokens look like options or paths.
const SIMPLE_TEST = /^(?:(?:请|然后|再|并|please\s+)?(?:执行|运行|跑(?:一下)?|(?:run|execute)\s+))\s*[:：]?\s*([a-z0-9_.\/-]+(?:\s+[\w./:@=-]+)*)[。.]?$/i
const DIRECT_COMMAND = /^(?:验收命令|测试命令|check command|test command)\s*[:：]\s*(.+)$/i
const compact = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n)
const fileKey = s => path.posix.normalize(s.replaceAll('\\', '/')).replace(/^([A-Z]):/, (_, d) => d.toLowerCase() + ':')
const digest = value => createHash('sha256').update(JSON.stringify(value) ?? '').digest('hex').slice(0, 20)
const testCommand = command => TEST.test(command) && !/[;&|\n\r<>$\x60]/.test(command)

export function newWork(objective, feedback) {
  const work = { version: 1, items: [], events: [], serial: 0, idle: 0, reviews: 0 }
  addRequirements(work, objective)
  if (feedback) addRequirements(work, feedback, true)
  return work
}

export function recoverWork(saved, objective, feedback) {
  if (!objective) return null
  if (saved?.version !== 1 || !Array.isArray(saved.items) || !Array.isArray(saved.events) ||
      !saved.items.every(item => typeof item?.label === 'string' && ['task','command','test','write'].includes(item.kind)
        && Number.isInteger(item.id) && ['pending','passed','reviewed','stale','failed','waived'].includes(item.state)) ||
      !saved.events.every(event => typeof event?.tool === 'string' && typeof event.key === 'string') ||
      ![saved.serial, saved.idle, saved.reviews].every(n => Number.isSafeInteger(n) && n >= 0)) {
    return newWork(objective, feedback)
  }
  // Never resume an in-flight review or promote a candidate after restart.
  return { ...saved, items: saved.items.slice(0, MAX_ITEMS), events: saved.events.slice(-MAX_EVENTS) }
}

function clearAdvice(work) {
  delete work.replanned
  delete work.advice
  delete work.lastReview
  delete work.open
}

function addItem(work, kind, label) {
  if (work.items.some(item => item.kind === kind && item.label === label && item.state !== 'waived')) return
  if (work.items.length >= MAX_ITEMS) {
    work.overflow = true
    return
  }
  work.items.push({ id: work.items.length + 1, kind, label, state: 'pending' })
}

export function addRequirements(work, text, feedback = false) {
  if (!text?.trim()) return
  if (feedback) {
    work.idle = 0
    clearAdvice(work)
    for (const item of work.items) {
      if (item.state === 'reviewed') item.state = 'pending'
      if (item.state === 'waived') continue
      if (/(?:取消|不用|无需|不要|不再)(?:再)?(?:运行|执行|跑)?(?:单元)?测试|\bskip (?:the )?tests?\b/i.test(text)
          && (item.kind === 'test' || item.kind === 'command' && testCommand(item.label))) item.state = 'waived'
    }
  }
  const lines = text.split(/\r?\n/).map(line => line.trim()
    .replace(/^(?:[-*•]\s*(?:\[[ xX]\]\s*)?|\d+[.)、]\s*)/, '')).filter(Boolean)
  let fenced = false
  for (const line of lines) {
    if (/^(?:\x60{3}|~~~)/.test(line)) {
      fenced = !fenced
      continue
    }
    if (fenced) continue
    if (/^(?:验收条件|验收要求|任务|requirements|acceptance criteria)\s*[:：]$/i.test(line)) continue
    let rest = line
    const command = DIRECT_COMMAND.exec(line)?.[1]?.trim().replace(/^\x60(.+)\x60$/, '$1')
    if (command && command.length <= 380) {
      addItem(work, 'command', command)
      continue
    }
    const gate = line.search(DEFERRED)
    const boundary = gate > 0 && !/[，。；,;!]\s*$/.test(line.slice(0, gate)) ? 0 : gate
    const deferred = boundary < 0 ? '' : line.slice(boundary)
    if (!NEGATIVE.test(line)) {
      if (deferred) rest = line.slice(0, boundary)
      const simple = SIMPLE_TEST.exec(line)?.[1]?.replace(/\.$/, '')
      if (simple && simple.length <= 380 && testCommand(simple)) {
        const head = TEST.exec(simple)[0]
        const tail = simple.slice(head.length).trim()
        if (!tail || tail.split(/\s+/).every(part => /^[-.\/]|[.\/:]/.test(part))) {
          addItem(work, 'command', simple)
          continue
        }
      }
      rest = rest.replace(QUOTED_COMMAND, (_, cmd) => {
        addItem(work, 'command', cmd.trim())
        return ''
      }).replace(QUOTED_FILE, (raw, target) => {
        if (!/\.\w{1,16}$/.test(target) || /[*?]/.test(target)) return raw
        addItem(work, 'write', fileKey(target))
        return ''
      })
      if (TEST_REQUEST.test(rest)) {
        addItem(work, 'test', 'tests')
        rest = rest.replace(TEST_REQUEST, '')
      }
      rest += deferred
    }
    rest = rest.replace(/^\s*(?:请|please\b|然后|之后|并且|并|再|以及|and\b|then\b|[，,、。.;；:：\s])+/i, '').trim()
    if (rest) addItem(work, 'task', compact(rest, 420))
  }
}

export const openChecks = work => (work?.items ?? []).filter(item =>
  item.kind !== 'task' && item.state !== 'passed' && item.state !== 'waived')

export function checkSummary(work) {
  if (!work) return ''
  return openChecks(work).slice(0, 4).map(item =>
    '#' + item.id + ' ' + item.kind + ' ' + compact(item.label, 128) + ' (' + item.state + ')').join(', ')
}

export function waive(work, id) {
  const item = work?.items.find(i => i.id === id)
  if (!item || item.state === 'waived') return false
  item.state = 'waived'
  work.idle = 0
  clearAdvice(work)
  return true
}

function fileChanges(tool, args, value, ok) {
  if (tool === 'apply_patch') {
    const changes = []
    for (const op of value?.operations ?? []) {
      if (op.status !== 'completed' || !op.path) continue
      changes.push({ file: fileKey(op.path), deleted: op.kind === 'delete' || op.kind === 'move' })
      if (op.destination) changes.push({ file: fileKey(op.destination) })
    }
    return changes
  }
  const writing = WRITERS.has(tool) || tool === 'str_replace_editor' && ['insert', 'str_replace', 'create'].includes(args.command)
  if (!writing || !ok) return []
  return [...new Set([args.file_path, args.path, value?.path].filter(s => typeof s === 'string' && s))]
    .map(s => ({ file: fileKey(s) }))
}

function verdict(tool, result) {
  const v = result.value
  if (result.isError) return 'error'
  if (v?.aborted || v?.timedOut || v?.stopped || v?.signal || v?.sandbox?.denied || v?.cancelled ||
      v?.success === false || v?.ok === false) return 'error'
  if (tool === 'apply_patch' && (!Array.isArray(v?.operations) ||
      !v.operations.length || v.operations.some(op => op.status !== 'completed'))) return 'error'
  if (SHELL.has(tool)) {
    if (['promoted', 'background'].includes(v?.kind)) return 'pending'
    return v?.exitCode === 0 ? 'ok' : 'error'
  }
  return 'ok'
}

// Do not persist tool arguments, file contents, credentials or shell output.
// A digest groups repeated attempts even if elapsed time and call ids change.
function signature(exec, result, state, command) {
  const v = result.value
  const args = exec.arguments ?? {}
  if (SHELL.has(exec.name)) {
    // A changed read may be useful. Diagnostic timestamps on the same failure are not.
    const output = state === 'ok' && !testCommand(command) ? v?.stdout?.text ?? v?.stdout : null
    return digest([exec.name, command, args.workdir ?? v?.cwd, state, v?.exitCode, output])
  }
  if (METADATA.has(exec.name)) return digest([exec.name, state])
  const output = state === 'error' ? result.error?.code :
    WRITERS.has(exec.name) ? null : v?.content ?? v?.text ?? v
  return digest([exec.name, args, state, output])
}

function sameFile(actual, expected, cwd) {
  if (actual === expected) return true
  if (!cwd || typeof cwd !== 'string') return false
  const root = fileKey(cwd)
  const windows = /^[a-z]:\//.test(root)
  if (!windows && !root.startsWith('/')) return false
  const absolute = file => file.startsWith('/') || /^[a-z]:\//.test(file) ? file : fileKey(root + '/' + file)
  return windows ? absolute(actual).toLowerCase() === absolute(expected).toLowerCase()
    : absolute(actual) === absolute(expected)
}

function updateChecks(work, event, command, changes, cwd) {
  let moved = false
  for (const item of work.items) {
    if (item.state === 'waived' || item.kind === 'task') continue
    let state
    if (item.kind === 'write') {
      const change = changes.findLast(c => sameFile(c.file, item.label, cwd))
      if (change) state = change.deleted ? 'stale' : 'passed'
    } else if (changes.length && item.state === 'passed') {
      state = 'stale'
    } else if (command && (item.kind === 'test' ? testCommand(command) : item.label === command)) {
      state = event.state === 'ok' ? 'passed' : event.state === 'pending' ? 'pending' : 'failed'
    }
    if (!state) continue
    if (state === 'passed' && item.state !== state) moved = true
    item.state = state
    item.event = event.id
  }
  return moved
}

export function observeResult(work, exec, result, cwd) {
  const tool = exec.name
  if (typeof tool !== 'string' || !result || typeof result.isError !== 'boolean') return
  if (WAIT.has(tool) && !result.isError) {
    const value = result.value
    if (value?.changed || value?.endedBy === 'timer' || value?.watched && !value.endedBy) {
      // Rechecking an unchanged observation after a scheduled wait is useful.
      work.idle = 0
      work.waitBoundary = work.serial
      delete work.replanned
    }
    return
  }
  if (tool === 'longturn_finish' && !result.isError) return
  const args = exec.arguments ?? {}
  const command = SHELL.has(tool) && typeof args.command === 'string' ? args.command.trim() : ''
  const state = verdict(tool, result)
  const changes = fileChanges(tool, args, result.value, state === 'ok')
  const event = {
    id: ++work.serial, tool: compact(tool, 72), state,
    key: signature(exec, result, state, command),
  }
  if (Number.isInteger(result.value?.exitCode)) event.exit = result.value.exitCode
  if (state === 'error' && typeof result.error?.code === 'string') event.code = compact(result.error.code, 60)
  if (changes.length) event.files = [...new Set(changes.map(c => path.posix.basename(c.file)))].slice(0, 4).map(s => compact(s, 80))
  const moved = updateChecks(work, event, command, changes, cwd)
  const repeated = work.events.slice(-8).some(e => e.key === event.key && e.id > (work.waitBoundary ?? 0))
  const useful = moved || state === 'ok' && !repeated && !METADATA.has(tool)
  if (useful) {
    work.idle = 0
    if (work.replanned) clearAdvice(work)
  } else if (state === 'error' || repeated || METADATA.has(tool)) {
    work.idle++
  }
  work.events.push(event)
  if (work.events.length > MAX_EVENTS) work.events.shift()
  return event
}

export function workView(work) {
  if (!work) return null
  const active = work.items.filter(i => i.state !== 'waived')
  const checks = active.filter(i => i.kind !== 'task')
  const next = openChecks(work)[0]
  const last = work.events.at(-1)
  return {
    passed: checks.filter(i => i.state === 'passed').length,
    required: checks.length,
    tasks: active.length - checks.length,
    reviews: work.reviews,
    idle: work.idle,
    ...(next ? { next: compact(next.label, 96), state: next.state, id: next.id } : {}),
    ...(last ? { last: last.tool, result: last.state, exit: last.exit } : {}),
    ...(work.lastReview ? { review: work.lastReview } : {}),
  }
}

// Recent attempts plus older evidence attached to the active checklist survive
// compaction without replaying full transcripts or untrusted tool output.
export function workContext(work, limit = 8) {
  if (!work) return ''
  const active = work.items.filter(item => item.state !== 'waived')
  const focus = active.filter(i => work.open?.includes(i.id))
  const entries = [...new Set([...focus, ...openChecks(work), ...active.filter(i => i.kind === 'task'),
    ...active.filter(i => i.state === 'passed')])].slice(0, limit)
  const selected = new Set(entries.map(item => item.event))
  const evidence = work.events.filter(e => selected.has(e.id) || e.id > work.serial - 4)
    .map(({ key, ...event }) => event)
  const data = {
    requirements: entries.map(i => ({ ...i, label: compact(i.label, 190) })),
    ...(work.items.some(i => i.state === 'waived') ? {
      withdrawn: work.items.filter(i => i.state === 'waived').map(i => ({ id: i.id, label: compact(i.label, 150) })),
    } : {}),
    ...(entries.length < active.length || work.overflow ? { more: true } : {}),
    evidence,
    ...(work.advice ? { reviewerNote: work.advice } : {}),
    ...(work.idle >= 2 ? { unproductiveAttempts: work.idle } : {}),
  }
  return JSON.stringify(data)
}

export function searchWork(work, query) {
  if (!work) return ''
  const term = query.trim().toLowerCase()
  const items = work.items.filter(item => '#' + item.id === term || item.label.toLowerCase().includes(term))
  const linked = new Set(items.map(item => item.event))
  const events = work.events.filter(e => linked.has(e.id) || e.tool.toLowerCase().includes(term) ||
    e.files?.some(file => file.toLowerCase().includes(term)))
  return [...items.slice(0, 12).map(describeItem), ...events.slice(-12).map(e =>
    'Event ' + e.id + ' ' + e.tool + ' ' + e.state + (e.exit !== undefined ? ' exit ' + e.exit : '') +
    (e.files ? ' ' + e.files.join(', ') : ''))].join('\n') || 'No matching saved checks or observations.'
}

function describeItem(i) {
  return '#' + i.id + ' [' + i.state + '] ' + i.kind + ' ' + compact(i.label, 380) +
    (i.event ? ' (event ' + i.event + ')' : '')
}

export function describeWork(work) {
  if (!work) return ''
  const lines = work.items.map(describeItem)
  return ['Checks and tasks:', ...lines, 'Reviews: ' + work.reviews + '. Unproductive attempts: ' + work.idle + '.',
    ...(work.lastReview ? ['Last review: ' + work.lastReview + (work.advice ? ' — ' + compact(work.advice, 420) : '')] : []),
    ...(work.overflow ? ['Some additional requirements remain in the original request.'] : [])].join('\n')
}
