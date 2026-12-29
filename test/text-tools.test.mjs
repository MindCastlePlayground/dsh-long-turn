import test from 'node:test'
import assert from 'node:assert/strict'
import { interceptStream, parseAction, textRequest } from '../src/host/text-tools.js'

const tools = [{ name: 'read', parameters: { type: 'object', required: ['file_path'] }, description: 'Read a file' }]
const action = token => JSON.stringify({ longturn_call: token, name: 'read', arguments: { file_path: 'demo.txt' } })
const request = {
  provider: 'local', model: 'small', sessionId: 's', reasoningEffort: 'medium',
  tools, toolHistory: { tools, updates: [] },
  messages: [
    { role: 'user', content: [{ type: 'text', text: 'Read demo.txt' }] },
    { role: 'assistant', source: { kind: 'model', replayState: { private: true } }, content: [
      { type: 'reasoning', text: 'internal' },
      { type: 'tool-call', id: 'read-1', name: 'read', arguments: '{"file_path":"demo.txt"}' },
    ] },
    { role: 'tool', toolCallId: 'read-1', content: [{ type: 'text', text: 'a line' }] },
    { role: 'developer', content: [{ type: 'tool-addition', toolName: 'read' }] },
  ],
}
const makeRuntime = (generate, config = {}) => {
  const run = { sessionId: 's', pendingUserIds: new Set(), textTools: true, currentStep: 1 }
  return {
    run, config, runs: new Map([['s', run]]), supervisor: { active: r => r === run },
    _hasQueuedUserMessage: () => false,
    ctx: { llm: { stream: generate } },
  }
}

test('text projection preserves selected model, content and schema while removing native tool protocol and replay state', () => {
  const projected = textRequest(request, 'token')
  assert.equal(projected.provider, request.provider)
  assert.equal(projected.model, request.model)
  assert.equal(projected.reasoningEffort, 'medium')
  assert.equal(projected.purpose, 'longturn-text')
  assert.equal('tools' in projected, false)
  assert.equal('toolHistory' in projected, false)
  assert.deepEqual(projected.messages.map(m => m.role), ['user', 'assistant', 'user', 'user'])
  assert.equal(request.messages[2].role, 'tool')
  const content = JSON.stringify(projected.messages)
  assert.match(content, /read-1/)
  assert.match(content, /a line/)
  assert.match(content, /file_path/)
  assert.doesNotMatch(content, /internal|private|tool-addition/)
})

test('only a single exact currently advertised action is eligible', () => {
  const valid = action('token')
  for (const text of ['preface ' + valid, valid + '\n' + valid, valid.replace('read', 'write'),
    valid.replace('token', 'old'), '{}', valid.slice(0, -1),
    valid.replace('{', '{"name":"write",'), valid.replace('"file_path":', '"file_path":"other","file_path":'),
    valid.replace('"demo.txt"', '1e999'), valid.replace('"demo.txt"', '9007199254740993'), '~~~json\n' + valid + '\n~~~',
    '{"longturn_call":"token","name":"read","arguments":[]}', valid.replace('{', '{"other":1,')]) {
    assert.equal(parseAction(text, 'token', tools), null)
  }
  assert.equal(parseAction(valid, 'token', tools).name, 'read')
  const escaped = JSON.stringify({ longturn_call: 'token', name: 'read', arguments: { list: [{ file: 'a":b' }] } })
  assert.equal(parseAction(escaped, 'token', tools).name, 'read')
})

test('converts fragmented text into a regular DSH tool call, retaining usage but no provider replay', async () => {
  const runtime = makeRuntime(async function* (req) {
    const token = req.messages.at(-1).content[0].text.match(/"longturn_call":"(\w+)"/)[1]
    const text = action(token)
    yield { type: 'block-start', index: 0, blockType: 'text' }
    for (const ch of text) yield { type: 'text-delta', index: 0, text: ch }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'usage', usage: { inputTokens: 4 } }
    yield { type: 'finish', reason: { kind: 'stop' }, replayState: { raw: 'original' } }
  })
  const chunks = await Array.fromAsync(interceptStream(runtime, request, assert.fail))
  assert.deepEqual(chunks.map(c => c.type), ['block-start', 'tool-call-delta', 'block-end', 'usage', 'finish'])
  assert.equal(chunks[2].block.type, 'tool-call')
  assert.equal(chunks[2].block.name, 'read')
  assert.deepEqual(JSON.parse(chunks[2].block.arguments), { file_path: 'demo.txt' })
  assert.equal(chunks[2].block.id, chunks[1].id)
  assert.equal(chunks[4].reason.kind, 'tool-calls')
  assert.equal('replayState' in chunks[4], false)
})

test('auxiliary requests, other sessions, disabled mode and ordinary answers pass without conversion', async () => {
  const chunks = [{ type: 'text-delta', text: 'Hello', index: 0 }, { type: 'finish', reason: { kind: 'stop' } }]
  const runtime = makeRuntime(async function* () { yield* chunks })
  for (const change of [{ sessionId: 'other' }, { purpose: 'longturn-review' }, { purpose: 'compaction' }, { tools: [] }]) {
    assert.equal(interceptStream(runtime, { ...request, ...change }, () => 'native'), 'native')
  }
  runtime.run.textTools = false
  assert.equal(interceptStream(runtime, request, () => 'native'), 'native')
  runtime.config.textOnlyModels = ['local/small']
  assert.deepEqual(await Array.fromAsync(interceptStream(runtime, request, assert.fail)), chunks)
})

test('never acts on a truncated, aborted, superseded or quoted request', async () => {
  for (const reason of ['max-tokens', 'aborted', 'feedback', 'quoted', 'new-step', 'committed', 'mismatch']) {
    const runtime = makeRuntime(async function* (req) {
      const token = req.messages.at(-1).content[0].text.match(/"longturn_call":"(\w+)"/)[1]
      const text = (reason === 'quoted' ? 'Example: ' : '') + action(token)
      yield { type: 'text-delta', index: 0, text }
      if (reason === 'feedback') runtime.run.pendingUserIds.add('update')
      if (reason === 'new-step') runtime.run.currentStep++
      if (reason === 'committed') runtime.run.reviewGeneration = 1
      if (reason === 'mismatch') yield { type: 'block-end', index: 0, block: { type: 'text', text: text.replace('demo.txt', 'other.txt') } }
      yield { type: 'finish', reason: { kind: ['max-tokens', 'aborted'].includes(reason) ? reason : 'stop' } }
    })
    const chunks = await Array.fromAsync(interceptStream(runtime, request, assert.fail))
    assert.equal(chunks.some(c => c.type === 'tool-call-delta'), false)
  }
})

test('a verified write or exact command gets a delivery step without tools, even on the native route', async () => {
  for (const textTools of [true, false]) {
    const seen = []
    const runtime = makeRuntime(async function* (req) {
      seen.push(req)
      yield { type: 'finish', reason: { kind: 'stop' } }
    })
    runtime.run.textTools = textTools
    runtime.run.work = { items: [{ kind: 'write', state: 'passed' }], events: [{ state: 'ok' }] }
    await Array.fromAsync(interceptStream(runtime, request, assert.fail))
    assert.equal(seen[0].purpose, 'longturn-delivery')
    assert.equal(seen[0].tools, undefined)
    assert.equal(seen[0].toolHistory, undefined)
    assert.equal(seen[0].messages.some(m => m.role === 'tool'), false)
    assert.equal(seen[0].messages.some(m => JSON.stringify(m).includes('longturn_call')), false)
    assert.equal(seen[0].model, request.model)
    assert.equal(seen[0].reasoningEffort, request.reasoningEffort)
    assert.equal(request.tools.length, 1)
    runtime.ctx.llm.stream = async function* () { yield { type: 'block-start', blockType: 'tool-call' } }
    await assert.rejects(Array.fromAsync(interceptStream(runtime, request, assert.fail)), /Unexpected tool call/)
  }
})

test('never withdraws tools while feedback, monitoring, tests, or open-ended work remains', () => {
  const runtime = makeRuntime(assert.fail)
  runtime.run.textTools = false
  const work = { items: [{ kind: 'command', state: 'passed' }], events: [{ state: 'ok' }] }
  runtime.run.work = work
  runtime.run.pendingUserIds.add('message')
  assert.equal(interceptStream(runtime, request, () => 'native'), 'native')
  runtime.run.pendingUserIds.clear()
  runtime.run.monitor = { reason: 'check later' }
  assert.equal(interceptStream(runtime, request, () => 'native'), 'native')
  runtime.run.monitor = null
  for (const item of [{ kind: 'task', state: 'pending' }, { kind: 'command', state: 'stale' }, { kind: 'test', state: 'passed' }]) {
    runtime.run.work = { ...work, items: [...work.items, item] }
    assert.equal(interceptStream(runtime, request, () => 'native'), 'native')
  }
})
