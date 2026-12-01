import { expect, test } from 'claude-code/testing'

const SCOPE = {
  value: {
    shape: 'scope-1',
    value: { name: 'a', root: '/p/subprojects/a', projectRoot: '/p', allowBash: false },
  },
  version: 1,
}

// Paths resolve to themselves; anything under /p exists.
const fsStat = (_: unknown, e: { path: string }) =>
  e.path.startsWith('/p')
    ? { value: { kind: 'file', size: 1, mtimeMs: 0, isLink: false, version: 1, realPath: e.path } }
    : { value: { kind: 'other', size: 0, mtimeMs: 0, isLink: true, version: 0 } }

test('inside a sub-project, files outside it are blocked and files inside pass', async ($, on) => {
  on('state.get', (_, e) => (e.key === 'scope' ? { value: SCOPE } : { value: { value: undefined, version: 0 } }))
  on('fs.stat', fsStat as never)
  on('tool.call', () => ({ result: {} }))

  const outside = await $.tool.call({ tool: 'Read', file_path: '/p/README.md' })
  expect('deny' in outside && String(outside.deny)).toMatch(/outside it/)

  const inside = await $.tool.call({ tool: 'Read', file_path: '/p/subprojects/a/notes.md' })
  expect('deny' in inside).toBe(false)

  const bash = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect('deny' in bash && String(bash.deny)).toMatch(/Bash is off/)
})

test('in the main project nothing is blocked', async ($, on) => {
  on('state.get', () => ({ value: { value: undefined, version: 0 } }))
  on('tool.call', () => ({ result: {} }))
  const r = await $.tool.call({ tool: 'Read', file_path: '/anything/at/all' })
  expect('deny' in r).toBe(false)
})
