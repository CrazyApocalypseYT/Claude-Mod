// Pure helpers: no `$`, so the tests can call them directly.

export type ClockTime = { hour: number; minute: number }

/** "07:00", "7:30", "23:15", "7am", "7:30pm". A bare number is refused (ambiguous). */
export const parseClock = (raw: string): ClockTime | undefined => {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(raw.trim())
  if (!m) return undefined
  const minutesText = m[2]
  const ampm = m[3]?.toLowerCase()
  if (minutesText === undefined && ampm === undefined) return undefined
  let hour = Number(m[1])
  const minute = minutesText === undefined ? 0 : Number(minutesText)
  if (minute > 59) return undefined
  if (ampm !== undefined) {
    if (hour < 1 || hour > 12) return undefined
    hour = (hour % 12) + (ampm === 'pm' ? 12 : 0)
  } else if (hour > 23) {
    return undefined
  }
  return { hour, minute }
}

export const formatClock = (t: ClockTime): string =>
  `${String(t.hour).padStart(2, '0')}:${String(t.minute).padStart(2, '0')}`

export const isValidTimeZone = (tz: string): boolean => {
  if (typeof Intl === 'undefined') return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

type Wall = { hour: number; minute: number; second: number }

/** The wall-clock time at `nowMs`, in `tz` (IANA) or the machine's local zone. */
export const wallClock = (nowMs: number, tz: string | null): Wall => {
  if (tz !== null && typeof Intl !== 'undefined') {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(new Date(nowMs))
    const get = (type: string) => Number(parts.find(p => p.type === type)?.value ?? 0)
    return { hour: get('hour') % 24, minute: get('minute'), second: get('second') }
  }
  const d = new Date(nowMs)
  return { hour: d.getHours(), minute: d.getMinutes(), second: d.getSeconds() }
}

/**
 * Epoch ms of the next time the wall clock reads `target` (always in the
 * future: a target equal to "now" means tomorrow). A DST change between now
 * and the target can shift the result by the size of that change.
 */
export const nextDeadline = (nowMs: number, target: ClockTime, tz: string | null): number => {
  const w = wallClock(nowMs, tz)
  let diffMin = target.hour * 60 + target.minute - (w.hour * 60 + w.minute)
  if (diffMin <= 0) diffMin += 24 * 60
  return nowMs + diffMin * 60_000 - w.second * 1000 - (nowMs % 1000)
}

export const formatDuration = (ms: number): string => {
  const totalMin = Math.max(0, Math.round(ms / 60_000))
  const h = Math.floor(totalMin / 60)
  const m = totalMin % 60
  return h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m`
}

// ---------- sub-project paths ----------

export const isValidName = (name: string): boolean => /^[A-Za-z0-9_-]{1,64}$/.test(name)

/** A relative folder inside the project: no absolute path, no `..`, no `~`. */
export const isSafeRelativePath = (path: string): boolean =>
  path !== '' &&
  !path.startsWith('/') &&
  !path.startsWith('~') &&
  !/^[A-Za-z]:/.test(path) &&
  !path.split(/[\\/]/).some(seg => seg === '..')

export const trimSlashes = (p: string): string => p.replace(/^\.\/+/, '').replace(/\/+$/, '')

export const isInside = (path: string, root: string): boolean =>
  path === root || path.startsWith(root.endsWith('/') ? root : root + '/')

/**
 * Best-effort check of a shell command run inside a sub-project. Returns the
 * reason it must be refused, or undefined. NOT a sandbox: a command can still
 * build a path at run time (variables, scripts, interpreters).
 */
export const bashEscape = (
  command: string,
  scope: { root: string; projectRoot: string },
  hasOwnGit: boolean,
): string | undefined => {
  if (/(^|[^A-Za-z0-9_.-])\.\.([\\/]|$|[\s'"`;|&)])/.test(command)) return 'it uses `..`'
  if (/(^|[\s'"=:(])~/.test(command) || /\$\{?HOME\b/.test(command)) return 'it refers to the home folder'
  if (/\$\{?(OLDPWD|PWD|CLAUDE_PROJECT_DIR)\b/.test(command)) return 'it reads a directory variable'
  if (!hasOwnGit && /(^|[\s;&|(])git(\s|$)/.test(command))
    return 'git would read the main project repository (the sub-project has no .git of its own)'
  for (const m of command.matchAll(/(?:^|[\s'"=:<>|;&(])(\/[^\s'"`;|&<>)]*)/g)) {
    const raw = m[1]
    if (raw === undefined) continue
    const p = raw.replace(/\/+$/, '') || '/'
    if (isInside(p, scope.root)) continue
    // An ancestor of the project (/, /home, ...) would list or search it.
    if (isInside(scope.projectRoot, p)) return `it names ${p}, which contains the main project`
    if (isInside(p, scope.projectRoot)) return `it names ${p}, which is outside the sub-project`
  }
  return undefined
}

export const shellQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`
