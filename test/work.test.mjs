import test from 'node:test'
import assert from 'node:assert/strict'
import { addRequirements, checkSummary, describeWork, newWork, observeResult, openChecks, recoverWork, searchWork, waive, workContext, workView } from '../src/host/work.js'
import { parseReview, reviewWork } from '../src/host/review.js'

const call = (work, name, args, value, isError = false) =>
  observeResult(work, { name, arguments: args }, { isError, ...(isError ? { error: { code: 'INVALID_ARGUMENTS' } } : { value }) })
const shell = (work, command, exitCode, other = {}) => call(work, 'pwsh', { command }, { exitCode, ...other })
const write = (work, file_path, content = 'new contents') => call(work, 'write', { file_path, content }, { path: 'C:/project/' + file_path })

test('only actions before a reserved user decision need evidence now', () => {
  const work = newWork('先给方案，我确认后再修改 `config.json`，运行 `npm test`')
  assert.deepEqual(openChecks(work), [])
  assert.match(workContext(work), /我确认后再修改/)
  addRequirements(work, '现在修改 `config.json`，运行 `npm test`', true)
  assert.deepEqual(openChecks(work).map(item => item.kind).sort(), ['command', 'write'])
  const partial = newWork('创建 `receipt.txt`，等我确认后再修改 `config.json`')
  assert.deepEqual(openChecks(partial).map(item => item.label), ['receipt.txt'])
  assert.deepEqual(openChecks(newWork('修改 `config.json` 前等我确认')), [])
  assert.deepEqual(openChecks(newWork('edit `config.json` after I approve')), [])
})

test('only actual tool observations verify code and test requirements, including after compaction', () => {
  const work = newWork('1. 修改 @src/main.js@\n2. 运行 @npm test@\n3. 描述修正原因'.replaceAll('@', '\x60'))
  assert.deepEqual(work.items.map(i => i.kind), ['write', 'command', 'task'])
  call(work, 'longturn_checkpoint', { summary: 'npm test passed' }, {})
  shell(work, 'echo npm test', 0)
  assert.equal(openChecks(work).length, 2)
  write(work, 'other/main.js')
  assert.equal(openChecks(work).length, 2)
  write(work, 'src/main.js')
  assert.match(checkSummary(work), /npm test/)
  shell(work, 'npm test', 1)
  assert.equal(openChecks(work)[0].state, 'failed')
  shell(work, 'npm test', 0)
  assert.equal(openChecks(work).length, 0)
  write(work, 'src/main.js', 'another change')
  assert.equal(openChecks(work)[0].state, 'stale')
  const restored = recoverWork(JSON.parse(JSON.stringify(work)), 'original')
  assert.equal(openChecks(restored)[0].state, 'stale')
  shell(restored, 'npm test', 0)
  assert.equal(workView(restored).passed, 2)
  assert.match(workContext(restored), /描述修正原因/)
  assert.equal(workView(restored).tasks, 1)
})

test('rejects nonterminal, interrupted and fabricated command successes', () => {
  const work = newWork('验收命令：node verify.js')
  for (const v of [{}, { kind: 'background' }, { kind: 'promoted' }, { exitCode: null },
    { exitCode: 0, aborted: true }, { exitCode: 0, timedOut: true }, { exitCode: 0, signal: 'SIGTERM' },
    { exitCode: 0, sandbox: { denied: true } }, { exitCode: 12 }]) {
    call(work, 'bash', { command: 'node verify.js' }, v)
    assert.equal(openChecks(work).length, 1)
  }
  call(work, 'custom', { command: 'node verify.js' }, { exitCode: 0 })
  shell(work, 'node verify.js || true', 0)
  assert.equal(openChecks(work).length, 1)
  shell(work, 'node verify.js', 0)
  assert.equal(openChecks(work).length, 0)
})

test('negations, examples and code questions never become run requests', () => {
  for (const text of ['解释如何运行 @npm test@', '不用跑测试', '只读，分析如何修改 @README.md@',
    'Do not run tests', 'How to run @npm test@?', 'Example: run @pytest@']) {
    const work = newWork(text.replaceAll('@', '\x60'))
    assert.deepEqual(openChecks(work), [], text)
  }
})

test('recognizes ordinary test requests, supports explicit corrections and withdrawal', () => {
  for (const text of ['跑一下测试', '请运行单元测试', 'Run the tests', 'Pass all tests']) {
    const work = newWork(text)
    assert.equal(openChecks(work)[0].kind, 'test', text)
    for (const command of ['echo pytest', 'npm test || true', 'npm test; echo ok', 'pytest | tee log', 'node --test-nope']) {
      shell(work, command, 0)
      assert.equal(openChecks(work).length, 1)
    }
    shell(work, 'python -m pytest -q', 0)
    assert.equal(openChecks(work).length, 0)
  }
  const work = newWork('run @npm test@'.replaceAll('@', '\x60'))
  addRequirements(work, '不要再跑测试，给我说明', true)
  assert.deepEqual(openChecks(work), [])
  assert.equal(work.items[0].state, 'waived')
  addRequirements(work, '验收命令：node check.js', true)
  assert.ok(waive(work, work.items.at(-1).id))
  assert.equal(waive(work, 9999), false)
  assert.equal(waive(work, work.items.at(-1).id), false)
  assert.deepEqual(openChecks(work), [])
})

test('partial patches only prove the completed file operations, removal invalidates prior evidence', () => {
  const work = newWork('创建 @one.js@ 并创建 @two.js@'.replaceAll('@', '\x60'))
  call(work, 'apply_patch', {}, { operations: [
    { kind: 'add', path: 'one.js', status: 'completed' },
    { kind: 'add', path: 'two.js', status: 'failed' },
  ] })
  assert.equal(work.events[0].state, 'error')
  assert.deepEqual(openChecks(work).map(i => i.label), ['two.js'])
  call(work, 'apply_patch', {}, { operations: [
    { kind: 'move', path: 'one.js', destination: 'two.js', status: 'completed' },
  ] })
  assert.equal(openChecks(work)[0].state, 'stale')
  assert.equal(openChecks(work)[0].label, 'one.js')
})

test('repeated failures, reads and alternating calls exhaust idle allowance, changed evidence resets it', () => {
  const work = newWork('run tests')
  for (let i = 0; i < 3; i++) shell(work, 'npm test', 1, { elapsed: i, stdout: { text: 'now ' + i } })
  assert.equal(work.idle, 3)
  const read = file_path => call(work, 'read', { file_path }, { text: 'same' })
  read('a')
  assert.equal(work.idle, 0)
  read('b')
  for (let i = 0; i < 6; i++) read(i % 2 ? 'a' : 'b')
  assert.equal(work.idle, 6)
  call(work, 'read', { file_path: 'a' }, { text: 'changed' })
  assert.equal(work.idle, 0)
  shell(work, 'npm test', 0)
  assert.equal(work.idle, 0)
  for (let i = 0; i < 5; i++) call(work, 'longturn_checkpoint', { summary: String(i) }, {})
  assert.equal(work.idle, 5)
  call(work, 'longturn_wait', { seconds: 10 }, { endedBy: 'user' })
  assert.equal(work.idle, 5)
  for (let i = 0; i < 10; i++) {
    call(work, 'longturn_wait', { seconds: 10 }, { endedBy: 'timer' })
    read('a')
    assert.equal(work.idle, 0)
  }
  shell(work, 'cat file', 0, { stdout: { text: 'first observation' } })
  shell(work, 'cat file', 0, { stdout: { text: 'next observation' } })
  assert.equal(work.idle, 0)
})

test('bounded records omit raw tool data and select older evidence by open task', () => {
  const work = newWork('run tests')
  shell(work, 'npm test', 1, { stdout: { text: 'SECRET' } })
  for (let i = 0; i < 10; i++) call(work, 'read', { token: 'SECRET', file_path: 'a' + i }, { text: 'SECRET' })
  assert.ok(JSON.parse(workContext(work)).evidence.some(e => e.exit === 1))
  for (let i = 0; i < 100; i++) shell(work, 'echo SECRET' + i, 0)
  assert.equal(work.events.length, 48)
  assert.doesNotMatch(JSON.stringify(work) + describeWork(work), /SECRET/)
  const recovered = recoverWork({ version: 1, items: [{}] }, 'run tests')
  assert.equal(openChecks(recovered).length, 1)
})

test('independent reviewer needs a valid, complete tool-free answer and cannot approve its own open issues', async () => {
  const items = newWork('write a summary').items
  for (const text of ['pass', '{}', '{"decision":"pass","reason":"ok","open":[1]}',
    '{"decision":"revise","reason":"bad","open":[8]}', '{"decision":"pass","reason":"","open":[]}']) {
    assert.equal(parseReview(text, items), null)
  }
  const valid = '{"decision":"pass","reason":"addresses the question","open":[]}'
  assert.equal(parseReview(valid.replace('{', '{"decision":"revise",'), items), null)
  assert.equal(parseReview(valid, items).decision, 'pass')
  for (const kind of ['max-tokens', 'error', 'aborted', 'tool-calls']) {
    const llm = { async * stream() {
      yield { type: 'block-end', block: { type: 'text', text: valid } }
      yield { type: 'finish', reason: { kind } }
    } }
    assert.equal(await reviewWork({ llm, route: {}, run: { work: newWork('hello') }, signal: new AbortController().signal }), null)
  }
})

test('unquoted common runners require the requested command, and compound commands are not truncated', () => {
  for (const [text, command] of [
    ['请运行 npm test。', 'npm test'], ['run python -m pytest -q', 'python -m pytest -q'],
    ['跑一下 node --test test/main.js', 'node --test test/main.js'],
    ['验收命令：node prep.js; node check.js', 'node prep.js; node check.js'],
    ['执行 @node prep.js; node check.js@'.replaceAll('@', '\x60'), 'node prep.js; node check.js'],
  ]) {
    const work = newWork(text)
    assert.deepEqual(openChecks(work).map(i => i.label), [command])
    shell(work, 'npm run test', 0)
    assert.equal(openChecks(work).length, 1)
    shell(work, command, 0)
    assert.equal(openChecks(work).length, 0)
  }
  for (const text of ['run npm test and explain', 'please run pytest if possible', '例子\n~~~\n运行 npm test\n~~~']) {
    assert.equal(openChecks(newWork(text)).length, 0)
  }
})

test('focuses unresolved review items and retrieves evidence without replaying tool output', () => {
  const work = newWork('first\nsecond\n第三\n验收命令：node check.js')
  shell(work, 'node check.js', 0, { stdout: { text: 'PRIVATE' } })
  work.open = [3]
  assert.equal(JSON.parse(workContext(work, 1)).requirements[0].id, 3)
  assert.match(searchWork(work, 'CHECK.js'), /passed.*\nEvent 1 pwsh ok exit 0/)
  assert.doesNotMatch(searchWork(work, 'pwsh'), /PRIVATE/)
  waive(work, 3)
  assert.equal(work.open, undefined)
  assert.equal(JSON.parse(workContext(work)).withdrawn[0].id, 3)
})

test('review preserves delta-only text and rejects streams containing a tool call', async () => {
  const text = '{"decision":"pass","reason":"sufficient","open":[]}'
  for (const mode of ['delta', 'both', 'mixed']) {
    const llm = { async *stream() {
      yield { type: 'text-delta', index: 0, text: text.slice(0, 10) }
      yield { type: 'text-delta', index: 0, text: text.slice(10) }
      if (mode === 'both') yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      if (mode === 'mixed') yield { type: 'tool-call-delta', index: 1, name: 'write' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    } }
    const decision = await reviewWork({ llm, route: {}, run: { work: newWork('hi') }, signal: new AbortController().signal })
    assert.equal(decision?.decision, mode === 'mixed' ? undefined : 'pass')
  }
})

test('an absolute write verifies a relative target only against the execution directory', () => {
  const work = newWork('创建 @src/main.js@'.replaceAll('@', '\x60'))
  const absolute = 'C:/project/src/main.js'
  const exec = { name: 'write', arguments: { file_path: absolute } }
  const result = { isError: false, value: { path: absolute } }
  for (const cwd of [undefined, 'C:/other', 'C:/project/src']) {
    observeResult(work, exec, result, cwd)
    assert.equal(openChecks(work).length, 1)
  }
  observeResult(work, exec, result, 'c:\\project')
  assert.equal(openChecks(work).length, 0)
})
