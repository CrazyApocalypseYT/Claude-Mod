import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Overnight, Scope } from '../types'
import {
  bashEscape,
  formatClock,
  formatDuration,
  isInside,
  isSafeRelativePath,
  isValidName,
  isValidTimeZone,
  nextDeadline,
  parseClock,
  shellQuote,
  trimSlashes,
  wallClock,
} from './lib'

type $ = EngineInterface

const P = 'subprojects-overnight'
const scopeAtom = atom({ plugin: 'subprojects-overnight', key: 'scope' } as const, null, { shape: 'scope-1' })
const overnightAtom = atom({ plugin: 'subprojects-overnight', key: 'overnight' } as const, null, { shape: 'overnight-2' })

const REGISTRY = '.claude/subprojects.json'
const MARKER = '.subproject.json'
const DONE_WORD = 'OVERNIGHT_DONE'
const READY_WORD = 'OVERNIGHT_READY'
const BRIEF_MAX = 6000
const endsWith = (text: string, word: string) => new RegExp(`(^|\\n)\\s*\\**${word}\\**\\s*$`).test(text.trim())
const TZ_STORE_KEY = 'overnight-default-tz'
const QUICK_TURN_MS = 15_000
const QUICK_TURNS_BEFORE_BACKOFF = 3
const BACKOFF_MS = 15 * 60_000
const ERROR_RETRY_MS = 5 * 60_000

type Registry = { version: 1; subprojects: Record<string, { path: string; createdAt: string }> }

// ---------------------------------------------------------------- helpers

const projectRoot = async ($: $): Promise<string> => {
  const root = await $.session.root()
  const st = await $.fs.stat(root, { resolve: true }).catch(() => undefined)
  return (st?.realPath ?? root).replace(/\/+$/, '')
}

const readRegistry = async ($: $, root: string): Promise<Registry> => {
  try {
    const parsed = JSON.parse(await $.fs.read(`${root}/${REGISTRY}`)) as Partial<Registry>
    return { version: 1, subprojects: parsed.subprojects ?? {} }
  } catch {
    return { version: 1, subprojects: {} }
  }
}

const writeRegistry = ($: $, root: string, reg: Registry) =>
  $.fs.write(`${root}/${REGISTRY}`, JSON.stringify(reg, null, 2) + '\n')

/** Where a tool's path lands, resolved, or undefined when it can't be placed. */
const placed = async ($: $, path: string): Promise<string | undefined> => {
  const cut = path.lastIndexOf('/')
  const name = path.slice(cut + 1)
  if (path.startsWith('~') || name === '' || name === '.' || name === '..') {
    const st = await $.fs.stat(path, { resolve: true }).catch(() => undefined)
    return st?.realPath
  }
  const own = await $.fs
    .stat(path, { resolve: true })
    .catch((no: Error) => (/ failed: ENOENT$/.test(no.message) ? undefined : {}))
  if (own) return (own as { realPath?: string }).realPath
  const folder = cut < 0 ? '.' : path.slice(0, cut + 1)
  const dir = await $.fs.stat(folder, { resolve: true }).catch(() => undefined)
  return dir?.realPath === undefined ? undefined : `${dir.realPath.replace(/\/$/, '')}/${name}`
}

const refreshStatus = async ($: $) => {
  const scope = await read($, scopeAtom)
  const run = await read($, overnightAtom)
  const bits: string[] = []
  if (scope) bits.push(`sub-project: ${scope.name}`)
  if (run) {
    const left = run.deadline - (await $.clock.now())
    bits.push(
      run.phase === 'questions'
        ? `overnight → ${run.until}: questions first — answer them, then it starts`
        : `overnight → ${run.until}${run.tz ? ` ${run.tz}` : ''} (${formatDuration(left)} left)`,
    )
  }
  $.ui.status(bits.length ? bits.join(' · ') : undefined)
}

/** For work started from a timer: a failure is shown instead of lost. */
const safely = ($: $, work: Promise<unknown>) => {
  work.catch((err: unknown) => $.ui.toast(`${P}: ${err instanceof Error ? err.message : String(err)}`))
}

/**
 * Submits a prompt just after the current hook returns. A command.run hook may
 * not submit itself: the prompt would wait on the turn that hook is holding.
 */
const submitAfterCommand = ($: $, text: string) => {
  $.clock.after(250, () => safely($, $.prompt.submit({ text })))
}

// ---------------------------------------------------------------- overnight

const questionsPrompt = (run: Overnight, now: number) =>
  [
    `[Overnight mode — preparation] The person wants you to work unattended until ${run.until}${run.tz ? ` (${run.tz})` : ''} (${formatDuration(run.deadline - now)} from now).`,
    `Task: ${run.task}`,
    '',
    'Before they leave, do NOT start the work yet. First:',
    '1. Study the task and look through the relevant parts of the project (read-only) so you understand what it involves.',
    '2. Ask the person, all at once, EVERY question whose answer you could need during the night: scope and priorities, ambiguous requirements, design choices, what is off limits, what "done" means, how to handle risky steps (deleting, pushing, installing, outside services), and anything else you would otherwise have to guess. Use the AskUserQuestion tool if you have it (several questions per call), otherwise a numbered list. Prefer one complete round of questions over many small ones.',
    `3. When you have every answer you need, write a short "Overnight brief": the plan, and each decision/answer in one line. End that reply with ${READY_WORD} on its own line. If there is truly nothing to ask, write the brief straight away and end with ${READY_WORD}.`,
    `Do not write ${READY_WORD} while you are still waiting for answers.`,
  ].join('\n')

const continuationPrompt = (run: Overnight, now: number) => {
  const w = wallClock(now, run.tz)
  const clock = formatClock({ hour: w.hour, minute: w.minute })
  return [
    `[Overnight mode — round ${run.round}] It is ${clock}${run.tz ? ` (${run.tz})` : ''}.`,
    `Keep working until ${run.until} (${formatDuration(run.deadline - now)} left).`,
    `Task: ${run.task}`,
    ...(run.brief ? ['Follow the Overnight brief agreed with the person (in your instructions).'] : []),
    'Pick the next most useful concrete step toward the task and do it. The person is away:',
    'do not ask them questions; make reasonable decisions and note them in your reply.',
    `If the task is fully complete and nothing useful is left, give a short summary and end with the word ${DONE_WORD} on its own line.`,
  ].join('\n')
}

const finishOvernight = async ($: $, why: string) => {
  const run = await read($, overnightAtom)
  await update($, overnightAtom, () => null)
  await refreshStatus($)
  if (!run) return
  const text = `Overnight run ended: ${why} (${run.round} round${run.round === 1 ? '' : 's'}).`
  $.ui.toast(text, { timeoutMs: 10_000 })
  void $.ui.notify(text, { title: 'Overnight' }).catch(() => undefined)
}

/** Ends the questions phase and starts the first unattended round. */
const startWork = async ($: $, brief: string) => {
  await update($, overnightAtom, r => (r ? { ...r, phase: 'working' as const, brief: brief.slice(0, BRIEF_MAX), round: 0, quickTurns: 0 } : r))
  $.ui.toast('Overnight: questions done — the unattended run starts now.', { timeoutMs: 8_000 })
  await nextRound($)
}

/** Starts the next round, or ends the run if its hour has come. */
const nextRound = async ($: $) => {
  const run = await read($, overnightAtom)
  if (!run) return
  const now = await $.clock.now()
  if (now >= run.deadline) return finishOvernight($, `reached ${run.until}`)
  const round = run.round + 1
  await update($, overnightAtom, r => (r ? { ...r, round } : r))
  await refreshStatus($)
  await $.prompt.submit({ text: continuationPrompt({ ...run, round }, now) })
}

// ---------------------------------------------------------------- register

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'subproject',
      description: 'Sub-projects: create, enter (scope Claude to one folder), exit, list, remove',
      argumentHint: 'create <name> [path] | enter <name> [--allow-bash] | exit | list | remove <name>',
    })
    await $.command.register({
      name: 'overnight',
      description: 'Keep Claude working until a set hour: /overnight 07:00 [--tz Europe/Rome] <task>',
      argumentHint: '<HH:MM|7am> [--tz Zone] <task> | status | stop',
    })
    // Keep the status line's countdown fresh; it stops at a reload and starts again here.
    $.clock.every(60_000, () => safely($, refreshStatus($)))
    await refreshStatus($)
    return next(e)
  })


  // ------------------------------------------------------------ /subproject
  on('command.run', { command: 'subproject' }, async ($, e) => {
    const [sub = 'status', ...rest] = e.args.trim().split(/\s+/).filter(Boolean)
    const root = await projectRoot($)
    const reg = await readRegistry($, root)
    const scope = await read($, scopeAtom)

    switch (sub) {
      case 'create': {
        const [name, rawPath] = rest
        if (!name || !isValidName(name))
          return { text: 'Usage: /subproject create <name> [path]  (name: letters, digits, - or _)' }
        if (scope) return { text: `You are inside sub-project "${scope.name}". Run /subproject exit first.` }
        if (reg.subprojects[name]) return { text: `Sub-project "${name}" already exists at ${reg.subprojects[name].path}.` }
        const rel = trimSlashes(rawPath ?? `subprojects/${name}`)
        if (!isSafeRelativePath(rel)) return { text: 'The path must be a folder inside the project (relative, no `..`).' }
        const createdAt = new Date(await $.clock.now()).toISOString()
        // Writing the marker creates the folder and its parents.
        await $.fs.write(`${root}/${rel}/${MARKER}`, JSON.stringify({ name, createdAt }, null, 2) + '\n')
        reg.subprojects[name] = { path: rel, createdAt }
        await writeRegistry($, root, reg)
        return {
          text: `Created sub-project "${name}" at ${rel}/.\nPut its files there, then run /subproject enter ${name} to scope Claude to it.`,
        }
      }

      case 'enter': {
        const name = rest.find(a => !a.startsWith('--'))
        const allowBash = rest.includes('--allow-bash')
        const entry = name ? reg.subprojects[name] : undefined
        if (!name || !entry) {
          const names = Object.keys(reg.subprojects)
          return { text: `Usage: /subproject enter <name> [--allow-bash]\nKnown: ${names.length ? names.join(', ') : '(none yet — /subproject create <name>)'}` }
        }
        const st = await $.fs.stat(`${root}/${entry.path}`, { resolve: true }).catch(() => undefined)
        if (!st || st.kind !== 'dir' || !st.realPath)
          return { text: `The folder ${entry.path}/ for "${name}" is missing.` }
        const next: Scope = { name, root: st.realPath.replace(/\/+$/, ''), projectRoot: root, allowBash }
        await update($, scopeAtom, () => next)
        await refreshStatus($)
        return {
          text:
            `Now inside sub-project "${name}" (${entry.path}/). Claude's file tools can only reach that folder.` +
            (allowBash
              ? '\nBash is ON with best-effort path checks — it is not a sandbox.'
              : '\nBash is OFF here (add --allow-bash to enable it with best-effort checks).') +
            '\n/subproject exit returns to the main project.',
          context: [
            `The session is now scoped to the sub-project "${name}" at ${next.root}. Only files inside that folder are available; ignore what you previously saw of the main project unless the person repeats it.`,
          ],
        }
      }

      case 'exit': {
        if (!scope) return { text: 'Already in the main project.' }
        await update($, scopeAtom, () => null)
        await refreshStatus($)
        return {
          text: `Left sub-project "${scope.name}". Back in the main project: everything is visible again.`,
          context: ['The session is back in the main project; every file of the project is available again.'],
        }
      }

      case 'list': {
        const names = Object.entries(reg.subprojects)
        if (!names.length) return { text: 'No sub-projects yet. Create one with /subproject create <name> [path].' }
        return {
          text: names
            .map(([n, v]) => `${scope?.name === n ? '▶' : '•'} ${n}  →  ${v.path}/`)
            .join('\n'),
        }
      }

      case 'remove': {
        const [name] = rest
        if (!name || !reg.subprojects[name]) return { text: 'Usage: /subproject remove <name>' }
        if (scope?.name === name) return { text: 'Run /subproject exit before removing the sub-project you are in.' }
        const path = reg.subprojects[name].path
        delete reg.subprojects[name]
        await writeRegistry($, root, reg)
        return { text: `Unregistered "${name}". Its folder ${path}/ and files were left untouched.` }
      }

      default:
        return {
          text: [
            scope ? `Current: sub-project "${scope.name}" (Bash ${scope.allowBash ? 'on' : 'off'})` : 'Current: main project (sees everything)',
            '',
            '/subproject create <name> [path]          make a sub-project folder (default subprojects/<name>)',
            '/subproject enter <name> [--allow-bash]   scope Claude to that folder',
            '/subproject exit                          back to the main project',
            '/subproject list                          list sub-projects',
            '/subproject remove <name>                 unregister (files are kept)',
          ].join('\n'),
        }
    }
  })

  // ------------------------------------------------------------ the guard
  on('tool.call', async ($, e, next) => {
    const scope = await read($, scopeAtom)
    if (!scope) return next(e)

    const deny = (why: string) => ({
      deny: `${P}: blocked — the session is scoped to sub-project "${scope.name}" (${scope.root}) and ${why}. Run /subproject exit to work on the main project.`,
    })
    const check = async (path: string | undefined) => {
      if (path === undefined) return undefined
      const real = await placed($, path)
      if (real === undefined) return deny(`${path} can't be resolved`)
      return isInside(real, scope.root) ? undefined : deny(`${path} is outside it`)
    }
    if ('_host' in e && typeof e._host === 'string' && e._host !== '')
      return deny('tool calls on another machine are not allowed in a sub-project')

    switch (e.tool) {
      case 'Read':
      case 'Write':
      case 'Edit':
        return (await check(e.file_path)) ?? next(e)
      case 'NotebookEdit':
        return (await check(e.notebook_path)) ?? next(e)
      case 'LSP':
        return (await check(e.filePath)) ?? next(e)
      case 'Bash': {
        if (!scope.allowBash) return deny('Bash is off here (enter with --allow-bash to allow it)')
        const hasOwnGit = await $.fs.exists(`${scope.root}/.git`).catch(() => false)
        const why = bashEscape(e.command, scope, hasOwnGit)
        if (why) return deny(why)
        return next({ ...e, command: `cd ${shellQuote(scope.root)} && ${e.command}` })
      }
      case 'Monitor':
        return deny('Monitor is not allowed in a sub-project')
      default: {
        // These tools exist only on some builds (PowerShell on Windows; Glob and
        // Grep where they are built in), so they are matched by name.
        const name = e.tool as string
        if (name === 'PowerShell') return deny('PowerShell is not allowed in a sub-project')
        if (name === 'Glob' || name === 'Grep') {
          const input = e as unknown as { pattern?: string; glob?: string; path?: string }
          const reaches = (p: string | undefined) =>
            p !== undefined && (p.startsWith('/') || p.startsWith('~') || /(^|\/)\.\.(\/|$)/.test(p))
          if (reaches(name === 'Glob' ? input.pattern : input.glob)) return deny(`the ${name} pattern reaches outside it`)
          if (input.path === undefined) return next({ ...e, path: scope.root } as typeof e)
          return (await check(input.path)) ?? next(e)
        }
        return next(e)
      }
    }
  }).catch(($, e, next) =>
    next.called ? next(e) : { deny: `${P}: the sub-project guard failed, so the call was blocked.` },
  )

  // ------------------------------------------------------------ system prompt
  on('prompt.compose', async ($, e, next) => {
    const { sections } = await next(e)
    const scope = await read($, scopeAtom)
    const run = await read($, overnightAtom)
    const extra = []
    if (scope)
      extra.push({
        id: `${P}:scope`,
        scope: 'session' as const,
        text: `# Sub-project scope\nThis session is scoped to the sub-project "${scope.name}" at ${scope.root}. Treat that folder as the whole project: only files inside it can be read, searched or written; tool calls outside it are blocked. ${scope.allowBash ? 'Bash runs from that folder with best-effort path checks.' : 'Bash is disabled.'}`,
      })
    if (run?.phase === 'questions')
      extra.push({
        id: `${P}:overnight`,
        scope: 'session' as const,
        text: `# Overnight mode — preparation\nThe person is about to leave you working unattended until ${run.until}${run.tz ? ` (${run.tz})` : ''}. Task: ${run.task}\nRight now your job is to ask them, in one complete round, every question you will need answered during the night, and not to start the work. When you have all the answers, write a short Overnight brief (plan + one line per decision) and end that reply with ${READY_WORD} on its own line.`,
      })
    if (run?.phase === 'working')
      extra.push({
        id: `${P}:overnight`,
        scope: 'session' as const,
        text:
          `# Overnight mode\nThe person started an unattended overnight run until ${run.until}${run.tz ? ` (${run.tz})` : ''}. Task: ${run.task}\nWork autonomously: the person is away, so never stop to ask them questions; use the brief below, and where it says nothing make a sensible decision and record it. Each time you finish, a new round starts automatically until the hour is reached. Only when the task is completely done and nothing useful remains, end your reply with ${DONE_WORD} on its own line.` +
          (run.brief ? `\n\n## Overnight brief (agreed with the person before they left)\n${run.brief}` : ''),
      })
    return extra.length ? { sections: [...sections, ...extra] } : { sections }
  })

  // ------------------------------------------------------------ /overnight
  on('command.run', { command: 'overnight' }, async ($, e) => {
    const words = e.args.trim().split(/\s+/).filter(Boolean)
    const first = words[0]?.toLowerCase()
    const current = await read($, overnightAtom)
    const now = await $.clock.now()

    if (first === 'stop' || first === 'cancel') {
      if (!current) return { text: 'No overnight run is active.' }
      await finishOvernight($, 'stopped with /overnight stop')
      return { text: 'Overnight run stopped. The turn in progress (if any) will finish normally.' }
    }
    if (first === undefined || first === 'status') {
      if (!current)
        return {
          text: 'No overnight run is active.\nStart one: /overnight 07:00 [--tz Europe/Rome] <what to work on>\nStop it: /overnight stop (or press Esc during a turn)',
        }
      return {
        text:
          current.phase === 'questions'
            ? `Overnight run until ${current.until}: still in the questions phase. Answer Claude's questions; it starts by itself once Claude has what it needs, or type /overnight go to start now.\nTask: ${current.task}`
            : `Overnight run until ${current.until}${current.tz ? ` ${current.tz}` : ''}: round ${current.round}, ${formatDuration(current.deadline - now)} left.\nTask: ${current.task}`,
      }
    }
    if (first === 'go' || first === 'start') {
      if (!current) return { text: 'No overnight run is active. Start one with /overnight 07:00 <task>.' }
      if (current.phase === 'working') return { text: 'The overnight run is already working.' }
      const round = 1
      const run: Overnight = { ...current, phase: 'working', round, quickTurns: 0 }
      await update($, overnightAtom, () => run)
      await refreshStatus($)
      submitAfterCommand(
        $,
        continuationPrompt({ ...run, round }, now) +
          '\nThe person skipped the rest of the questions: use what they already answered in this conversation and decide the rest yourself.',
      )
      return { text: 'Questions skipped — the unattended run starts now.' }
    }

    // /overnight <time> [--tz Zone] <task...>
    const target = parseClock(words[0] ?? '')
    if (!target)
      return { text: `"${words[0]}" is not a time. Use 24h HH:MM (07:00) or 7am / 6:30am.` }
    let rest = words.slice(1)
    let tz = ((await $.store.get(TZ_STORE_KEY)) as string | undefined) ?? null
    const tzAt = rest.indexOf('--tz')
    if (tzAt >= 0) {
      const zone = rest[tzAt + 1]
      if (!zone || !isValidTimeZone(zone))
        return { text: `"${zone ?? ''}" is not a time zone this environment knows. Use an IANA name such as Europe/Rome.` }
      tz = zone
      await $.store.set(TZ_STORE_KEY, zone)
      rest = [...rest.slice(0, tzAt), ...rest.slice(tzAt + 2)]
    }
    if (current) return { text: `An overnight run is already active (until ${current.until}). /overnight stop first.` }

    const task = rest.join(' ').trim() || 'Continue the work already in progress in this conversation.'
    const deadline = nextDeadline(now, target, tz)
    const run: Overnight = {
      deadline, until: formatClock(target), tz, task, round: 0, startedAt: now, quickTurns: 0, phase: 'questions', brief: '',
    }
    await update($, overnightAtom, () => run)
    await refreshStatus($)
    submitAfterCommand($, questionsPrompt(run, now))
    return {
      text:
        `Overnight run set until ${run.until}${tz ? ` (${tz})` : ' (this machine\'s local time — add --tz Europe/Rome to use your zone)'}, ${formatDuration(deadline - now)} from now.\n` +
        'First Claude studies the task and asks you everything it needs — stay for the questions. The unattended run starts by itself once it has its answers (or type /overnight go).\n' +
        'Stop any time with /overnight stop or Esc. Tip: use auto/bypass permission mode so no prompt waits for you during the night.',
    }
  })

  // Esc / Stop ends the run, so the person always has a way out.
  on('session.stop', async ($, e, next) => {
    const run = await read($, overnightAtom)
    if (run) await finishOvernight($, 'interrupted (Stop / Esc)')
    return next(e)
  })

  // Each finished main-loop turn starts the next round until the hour comes.
  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId !== undefined) return result
    const run = await read($, overnightAtom)
    if (!run) return result

    if (e.reason === 'aborted') {
      await finishOvernight($, 'interrupted')
      return result
    }
    if (e.reason === 'refusal') {
      await finishOvernight($, 'the model declined to continue')
      return result
    }
    if (run.phase === 'questions') {
      // Wait for the person's answers; start only once Claude says it is ready.
      if (e.reason === 'answer' && endsWith(e.answer, READY_WORD)) {
        const brief = e.answer.trim().replace(new RegExp(`\\**${READY_WORD}\\**\\s*$`), '').trim()
        $.clock.after(1_000, () => safely($, startWork($, brief)))
      } else if (e.reason === 'error') {
        $.ui.toast('Overnight: the questions turn hit an error. Reply to retry, or /overnight go to start anyway.')
      }
      return result
    }
    if (e.reason === 'answer' && endsWith(e.answer, DONE_WORD)) {
      await finishOvernight($, 'Claude reported the task complete')
      return result
    }
    const now = await $.clock.now()
    if (now >= run.deadline) {
      await finishOvernight($, `reached ${run.until}`)
      return result
    }

    if (e.reason === 'error') {
      $.ui.toast(`Overnight: the turn hit an error; retrying in ${formatDuration(ERROR_RETRY_MS)}.`)
      $.clock.after(ERROR_RETRY_MS, () => safely($, nextRound($)))
      return result
    }

    const quickTurns = e.durationMs < QUICK_TURN_MS ? run.quickTurns + 1 : 0
    await update($, overnightAtom, r => (r ? { ...r, quickTurns } : r))
    if (quickTurns >= QUICK_TURNS_BEFORE_BACKOFF) {
      await update($, overnightAtom, r => (r ? { ...r, quickTurns: 0 } : r))
      $.ui.toast(`Overnight: several very short rounds in a row; pausing ${formatDuration(BACKOFF_MS)}.`)
      $.clock.after(BACKOFF_MS, () => safely($, nextRound($)))
      return result
    }
    $.clock.after(1_000, () => safely($, nextRound($)))
    return result
  })
}
