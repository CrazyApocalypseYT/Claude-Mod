import { expect, test } from 'claude-code/testing'

import { bashEscape, formatDuration, nextDeadline, parseClock } from '../hooks/lib'

test('parseClock reads 24h and am/pm, refuses ambiguous input', async () => {
  expect(parseClock('07:00')).toEqual({ hour: 7, minute: 0 })
  expect(parseClock('23:59')).toEqual({ hour: 23, minute: 59 })
  expect(parseClock('7am')).toEqual({ hour: 7, minute: 0 })
  expect(parseClock('12am')).toEqual({ hour: 0, minute: 0 })
  expect(parseClock('6:30pm')).toEqual({ hour: 18, minute: 30 })
  expect(parseClock('7')).toBe(undefined)
  expect(parseClock('24:00')).toBe(undefined)
  expect(parseClock('7:61')).toBe(undefined)
})

test('nextDeadline is the next occurrence of the hour, in the given zone', async () => {
  // 2026-12-01T22:00:00Z is 23:00 in Europe/Rome (UTC+1 in winter).
  const now = Date.UTC(2026, 11, 1, 22, 0, 0)
  expect(nextDeadline(now, { hour: 7, minute: 0 }, 'Europe/Rome')).toBe(Date.UTC(2026, 11, 2, 6, 0, 0))
  expect(nextDeadline(now, { hour: 7, minute: 0 }, 'UTC')).toBe(Date.UTC(2026, 11, 2, 7, 0, 0))
  // Same hour as now means tomorrow, not zero.
  expect(nextDeadline(now, { hour: 22, minute: 0 }, 'UTC')).toBe(Date.UTC(2026, 11, 2, 22, 0, 0))
  expect(formatDuration(8 * 3600_000 + 5 * 60_000)).toBe('8h 05m')
})

test('bashEscape refuses paths leading out of the sub-project', async () => {
  const scope = { root: '/p/subprojects/a', projectRoot: '/p' }
  expect(bashEscape('ls -la', scope, false)).toBe(undefined)
  expect(bashEscape('cat /p/subprojects/a/x.txt', scope, false)).toBe(undefined)
  expect(bashEscape('python3 -c "print(1)" > /dev/null', scope, false)).toBe(undefined)
  expect(bashEscape('cat ../secret', scope, false)).toBeDefined()
  expect(bashEscape('cat /p/README.md', scope, false)).toBeDefined()
  expect(bashEscape('find / -name x', scope, false)).toBeDefined()
  expect(bashEscape('ls ~', scope, false)).toBeDefined()
  expect(bashEscape('git log', scope, false)).toBeDefined()
  expect(bashEscape('git log', scope, true)).toBe(undefined)
})
