import { expect, mock, test } from 'claude-code/testing'

const START = Date.UTC(2026, 11, 1, 22, 0, 0)

const run = (deadline: number, phase: 'questions' | 'working' = 'working') => ({
  value: {
    shape: 'overnight-2',
    value: { deadline, until: '07:00', tz: 'UTC', task: 'write docs', round: 1, startedAt: START, quickTurns: 0, phase, brief: '' },
  },
  version: 1,
})

const turnEnd = (durationMs: number) => ({
  answer: 'did a step',
  durationMs,
  isAborted: false,
  turnId: 't1',
  reason: 'answer' as const,
})

test('before the hour, a finished turn starts the next round', async ($, on) => {
  const clock = mock.clock(on, { now: START })
  const prompts: string[] = []
  on('state.get', (_, e) =>
    e.key === 'overnight' ? { value: run(START + 9 * 3600_000) } : { value: { value: undefined, version: 0 } },
  )
  on('state.set', () => ({ value: { isSet: true, version: 2 } }))
  on('prompt.submit', (_, e) => (prompts.push(e.text), { text: e.text }))
  on('ui.status', () => ({ value: undefined }) as never)
  on('ui.toast', () => ({ value: undefined }) as never)
  on('ui.notify', () => ({ value: { isSent: false, reason: 'no-surface' } }) as never)
  on('turn.complete', () => ({ text: 'did a step' }))

  await $.turn.complete(turnEnd(60_000))
  await clock.advance(2_000)
  expect(prompts.length).toBe(1)
  expect(prompts[0]).toMatch(/Overnight mode — round 2/)
  expect(prompts[0]).toMatch(/write docs/)
})

test('at the hour, no further round is started', async ($, on) => {
  mock.clock(on, { now: START })
  const prompts: string[] = []
  on('state.get', (_, e) => (e.key === 'overnight' ? { value: run(START - 1) } : { value: { value: undefined, version: 0 } }))
  on('state.set', () => ({ value: { isSet: true, version: 2 } }))
  on('prompt.submit', (_, e) => (prompts.push(e.text), { text: e.text }))
  on('ui.status', () => ({ value: undefined }) as never)
  on('ui.toast', () => ({ value: undefined }) as never)
  on('ui.notify', () => ({ value: { isSent: false, reason: 'no-surface' } }) as never)
  on('turn.complete', () => ({ text: 'x' }))

  await $.turn.complete(turnEnd(60_000))
  expect(prompts.length).toBe(0)
})

test('OVERNIGHT_DONE ends the run early', async ($, on) => {
  const clock = mock.clock(on, { now: START })
  const prompts: string[] = []
  on('state.get', (_, e) =>
    e.key === 'overnight' ? { value: run(START + 9 * 3600_000) } : { value: { value: undefined, version: 0 } },
  )
  on('state.set', () => ({ value: { isSet: true, version: 2 } }))
  on('prompt.submit', (_, e) => (prompts.push(e.text), { text: e.text }))
  on('ui.status', () => ({ value: undefined }) as never)
  on('ui.toast', () => ({ value: undefined }) as never)
  on('ui.notify', () => ({ value: { isSent: false, reason: 'no-surface' } }) as never)
  on('turn.complete', () => ({ text: 'x' }))

  await $.turn.complete({ ...turnEnd(60_000), answer: 'All done.\nOVERNIGHT_DONE' })
  await clock.advance(5_000)
  expect(prompts.length).toBe(0)
})

test('questions phase: no round starts while Claude is still asking', async ($, on) => {
  const clock = mock.clock(on, { now: START })
  const prompts: string[] = []
  on('state.get', (_, e) =>
    e.key === 'overnight' ? { value: run(START + 9 * 3600_000, 'questions') } : { value: { value: undefined, version: 0 } },
  )
  on('state.set', () => ({ value: { isSet: true, version: 2 } }))
  on('prompt.submit', (_, e) => (prompts.push(e.text), { text: e.text }))
  on('ui.status', () => ({ value: undefined }) as never)
  on('ui.toast', () => ({ value: undefined }) as never)
  on('turn.complete', () => ({ text: 'x' }))

  await $.turn.complete({ ...turnEnd(60_000), answer: '1. Which module first?\n2. May I add dependencies?' })
  await clock.advance(60_000)
  expect(prompts.length).toBe(0)
})

test('questions phase: OVERNIGHT_READY stores the brief and starts round 1', async ($, on) => {
  const clock = mock.clock(on, { now: START })
  const prompts: string[] = []
  const writes: unknown[] = []
  // A state that keeps what the mod writes, as the engine does.
  let held = run(START + 9 * 3600_000, 'questions')
  on('state.get', (_, e) => (e.key === 'overnight' ? { value: held } : { value: { value: undefined, version: 0 } }))
  on('state.set', (_, e) => {
    writes.push(e.value)
    if (e.key === 'overnight') held = { value: e.value as never, version: held.version + 1 }
    return { value: { isSet: true, version: held.version } } as never
  })
  on('prompt.submit', (_, e) => (prompts.push(e.text), { text: e.text }))
  on('ui.status', () => ({ value: undefined }) as never)
  on('ui.toast', () => ({ value: undefined }) as never)
  on('turn.complete', () => ({ text: 'x' }))

  await $.turn.complete({ ...turnEnd(60_000), answer: 'Overnight brief:\n- start with docs/api\n- no new deps\nOVERNIGHT_READY' })
  await clock.advance(2_000)
  expect(JSON.stringify(writes)).toMatch(/"phase":"working"/)
  expect(JSON.stringify(writes)).toMatch(/no new deps/)
  expect(JSON.stringify(writes)).not.toMatch(/OVERNIGHT_READY/)
  expect(prompts.length).toBe(1)
  expect(prompts[0]).toMatch(/round 1\]/)
  expect(prompts[0]).toMatch(/Overnight brief/)
})

test('/overnight answers first and submits its prompt only after returning', async ($, on) => {
  const clock = mock.clock(on, { now: START })
  const prompts: string[] = []
  let held: unknown = { value: undefined, version: 0 }
  on('state.get', (_, e) => (e.key === 'overnight' ? { value: held } : { value: { value: undefined, version: 0 } }) as never)
  on('state.set', (_, e) => {
    if (e.key === 'overnight') held = { value: e.value, version: 2 }
    return { value: { isSet: true, version: 2 } } as never
  })
  on('store.get', () => ({ value: undefined }) as never)
  on('store.set', () => ({ value: undefined }) as never)
  on('prompt.submit', (_, e) => (prompts.push(e.text), { text: e.text }))
  on('ui.status', () => ({ value: undefined }) as never)
  on('command.run', () => ({ text: 'engine' }))

  const answer = await $.command.run({ command: 'overnight', args: '07:00 --tz UTC write docs' } as never)
  expect(answer.text).toMatch(/Overnight run set until 07:00/)
  // Submitting inside the command.run hook would wait on the turn it holds.
  expect(prompts.length).toBe(0)
  await clock.advance(1_000)
  expect(prompts.length).toBe(1)
  expect(prompts[0]).toMatch(/preparation/)
})
