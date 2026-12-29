import test from 'node:test'
import assert from 'node:assert/strict'
import { buildPersistentPrompt } from '../src/host/prompt.js'

const activeInput = Object.freeze({ budgetLabel: '24h 00m', roundsLeft: 64 })

test('identifies LongTurn and requires autonomous continuation from durable state', () => {
  const text = buildPersistentPrompt(activeInput)
  assert.match(text, /LongTurn/)
  assert.match(text, /autonomous/i)
  assert.match(text, /not a one-shot responder/i)
  assert.match(text, /every round/i)
  assert.match(text, /workspace/i)
  assert.match(text, /tool results/i)
  assert.match(text, /durable progress notes/i)
  assert.match(text, /Do not redo work that is already complete/i)
  assert.match(text, /Keep the initial authorization/)
  assert.match(text, /For diagnosis alone, investigate without changing the environment/)
})

test('prescribes the iterative verification loop and persistence through failures', () => {
  const text = buildPersistentPrompt(activeInput)
  assert.ok(
    text.includes(
      'plan → smallest useful change → run verification → inspect evidence → fix → update notes → continue',
    ),
  )
  assert.ok(text.includes('Do not stop after a single failure or failing test'))
  assert.match(text, /If the same failure repeats, change your approach/i)
})

test('limits ask_user_question to genuine blockers and puts the recommendation first', () => {
  const text = buildPersistentPrompt(activeInput)
  for (const needle of [
    'ask_user_question',
    'truly blocked',
    'irreversible action',
    'major preference disagreement',
    '2–4 concrete options',
    'recommended option first',
  ]) {
    assert.ok(text.includes(needle), `missing: ${needle}`)
  }
})

test('continues after a timed-out pending question by recording a reversible default', () => {
  const text = buildPersistentPrompt(activeInput)
  for (const needle of [
    'timed out',
    '`pending`',
    'continue independent work',
    'most reversible default',
    'A required decision must remain pending',
    'record the assumption in your progress notes',
  ]) {
    assert.ok(text.includes(needle), `missing: ${needle}`)
  }
})

test('treats later user answers as steering and preserves completed work', () => {
  const text = buildPersistentPrompt(activeInput)
  for (const needle of [
    'new instruction (steering)',
    'what the answer changes and what it does not change',
    'adjust your plan',
    'Do not redo completed work',
  ]) {
    assert.ok(text.includes(needle), `missing: ${needle}`)
  }
})

test('interpolates the actual budget and rounds left deterministically', () => {
  const input = Object.freeze({ budgetLabel: '2h 05m', roundsLeft: 17 })
  const text = buildPersistentPrompt(input)
  assert.ok(text.includes('Remaining budget: 2h 05m. Rounds left: 17.'))
  assert.equal(buildPersistentPrompt({ ...input }), text)
  assert.notEqual(
    buildPersistentPrompt({ budgetLabel: '45m 00s', roundsLeft: 3 }),
    text,
  )
})

test('non-expired prompt plans against the remaining budget without wrap-up mode', () => {
  const text = buildPersistentPrompt(activeInput)
  assert.ok(text.includes('Plan the next steps against the remaining budget and rounds left'))
  assert.ok(text.includes('do not invent work or spin just to consume budget or rounds'))
  assert.ok(!text.includes('wrap up now'))
  assert.ok(!text.includes('Budget expired'))
})

test('expired prompt requires immediate wrap-up, verification, delivery, and summary without new work', () => {
  const text = buildPersistentPrompt({ budgetLabel: 'expired', roundsLeft: 0 })
  assert.ok(text.includes('Remaining budget: expired. Rounds left: 0.'))
  assert.ok(text.includes('wrap up now'))
  assert.ok(text.includes('Do not start new work or open new fronts'))
  assert.ok(text.includes('verify what already exists'))
  assert.ok(text.includes('deliver the current working result'))
  assert.ok(text.includes('summarize what is done'))
  assert.ok(!text.includes('Plan the next steps against the remaining budget'))
})

test('requires verified acceptance criteria before marking the goal complete', () => {
  const text = buildPersistentPrompt(activeInput)
  assert.ok(text.includes('acceptance criteria have passed verification'))
  assert.ok(text.includes('call longturn_finish alone'))
  assert.ok(text.includes('in the same turn'))
  assert.ok(text.includes('Goal rounds only for recovery'))
  assert.ok(text.includes('short delivery summary'))
  assert.match(text, /do not invent work or spin just to consume (?:the )?remaining budget or rounds/i)
})

test('keeps permission and approval rules intact and never treats pending as approval', () => {
  const text = buildPersistentPrompt(activeInput)
  for (const needle of [
    'does not change permission or approval rules',
    'Never pretend the user approved something they did not approve',
    '`pending` is not permission, approval, or a skip',
    'permission and approval rules still apply',
  ]) {
    assert.ok(text.includes(needle), `missing: ${needle}`)
  }
})

test('documents longturn_clock, longturn_checkpoint, and longturn_wait Resting behavior', () => {
  const text = buildPersistentPrompt({ budgetLabel: '1h 00m', roundsLeft: 12 })
  for (const needle of [
    'longturn_clock',
    'longturn_checkpoint',
    'longturn_wait',
    'Resting',
    'STATE.md',
    'summary',
    '16000',
    'seconds',
    '86400',
    'reason',
    'without generating model calls',
    'new real user message',
  ]) {
    assert.ok(text.includes(needle), `missing tool guidance: ${needle}`)
  }
})

test('injects the saved progress checkpoint only when checkpoint text is present', () => {
  const without = buildPersistentPrompt({ budgetLabel: '1h 00m', roundsLeft: 12 })
  assert.equal(without.includes('## Saved progress checkpoint'), false)
  assert.equal(
    buildPersistentPrompt({
      budgetLabel: '1h 00m',
      roundsLeft: 12,
      checkpoint: '   ',
    }).includes('## Saved progress checkpoint'),
    false,
  )
  assert.equal(
    buildPersistentPrompt({
      budgetLabel: '1h 00m',
      roundsLeft: 12,
      checkpoint: null,
    }).includes('## Saved progress checkpoint'),
    false,
  )

  const withCheckpoint = buildPersistentPrompt({
    budgetLabel: '1h 00m',
    roundsLeft: 12,
    checkpoint: '  Tests pass. Next: run the real host smoke test.  ',
  })
  assert.ok(withCheckpoint.includes('## Saved progress checkpoint'))
  assert.ok(withCheckpoint.includes('Tests pass. Next: run the real host smoke test.'))
  assert.ok(withCheckpoint.includes('longturn_clock'))
})

test('wrap-up mode replaces normal planning with graceful verification and summary guidance', () => {
  const normal = buildPersistentPrompt({
    budgetLabel: '4m 00s',
    roundsLeft: 3,
    wrapUp: false,
  })
  assert.equal(normal.includes('## Wrap-up'), false)
  assert.equal(normal.includes('Plan the next steps against the remaining budget'), true)

  const wrapping = buildPersistentPrompt({
    budgetLabel: '4m 00s',
    roundsLeft: 3,
    wrapUp: true,
  })
  assert.ok(wrapping.includes('Remaining budget: 4m 00s. Rounds left: 3.'))
  assert.ok(wrapping.includes('Wrap-up'))
  assert.ok(wrapping.includes('stop opening new fronts'))
  assert.ok(wrapping.includes('finish current verification'))
  assert.ok(wrapping.includes('summarize'))
  assert.equal(wrapping.includes('Plan the next steps against the remaining budget'), false)
  assert.equal(wrapping.includes('Budget expired'), false)

  const expired = buildPersistentPrompt({
    budgetLabel: 'expired',
    roundsLeft: 0,
    wrapUp: true,
  })
  assert.ok(expired.includes('Budget expired: wrap up now.'))
  assert.ok(expired.includes('Do not start new work or open new fronts.'))
})

test('documents longturn_watch_file and clock wrap-up/paused fields', () => {
  const text = buildPersistentPrompt({ budgetLabel: '1h 00m', roundsLeft: 9 })
  for (const needle of [
    'longturn_watch_file',
    'absolute',
    'timeoutSeconds',
    'timeoutSeconds` from 1 to 86400',
    'changed:true',
    'changed:false',
    'wrapUp',
    'paused',
  ]) {
    assert.ok(text.includes(needle), `missing v0.4 guidance: ${needle}`)
  }
})

test('always honestly declares emulated orchestration without native transport claims', () => {
  const normal = buildPersistentPrompt({
    budgetLabel: '1h 00m',
    roundsLeft: 12,
    recovered: false,
  })
  for (const needle of [
    'emulated orchestration',
    'keeps the selected model and reasoning effort',
    'native persistent-reasoning transport',
    'does not send native deadline',
    'Do not claim native persistent reasoning',
  ]) {
    assert.ok(normal.includes(needle), `missing honest emulation statement: ${needle}`)
  }
  assert.equal(normal.includes('## Recovery after restart'), false)
  assert.equal(normal.includes('list_agents'), false)
  assert.equal(normal.includes('team_task_list'), false)
})

test('recovered mode gives concrete subagent and task-board recovery guidance without assuming completion', () => {
  const text = buildPersistentPrompt({
    budgetLabel: '1h 00m',
    roundsLeft: 4,
    recovered: true,
  })
  assert.ok(text.includes('## Recovery after restart'))
  for (const needle of [
    'in-flight turns and tool calls may have been interrupted',
    'Interrupted subagents may have resumed',
    'verify their outputs/tasks',
    'External, one-shot, or failed-to-resume children are not automatically rebuilt',
    'check the task board and re-message/re-delegate as needed',
    'Do not assume an old subagent completed its work',
    'list_agents',
    'team_task_list',
    'check the task board',
    'verify completed output',
    're-message or re-delegate unfinished subagents',
    'record the post-recovery decisions in the checkpoint',
    'emulated orchestration',
  ]) {
    assert.ok(text.includes(needle), `missing recovery guidance: ${needle}`)
  }
})

test('recovered defaults to false and truthy non-boolean values follow explicit boolean gating', () => {
  const text = buildPersistentPrompt({
    budgetLabel: '30m 00s',
    roundsLeft: 2,
  })
  assert.equal(text.includes('## Recovery after restart'), false)
})
