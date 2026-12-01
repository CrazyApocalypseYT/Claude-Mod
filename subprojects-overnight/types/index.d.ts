/** The sub-project this session is scoped to; null means the main project (sees everything). */
export type Scope = {
  name: string
  /** Absolute, resolved path of the sub-project folder. */
  root: string
  /** Absolute, resolved path of the main project. */
  projectRoot: string
  /** Whether Bash is allowed (best-effort path checks, not a sandbox). */
  allowBash: boolean
}

/** A running /overnight session. */
export type Overnight = {
  /** Epoch ms at which the run ends. */
  deadline: number
  /** The hour as typed, normalised to HH:MM. */
  until: string
  /** IANA time zone used to read `until`, or null for the machine's local time. */
  tz: string | null
  task: string
  round: number
  startedAt: number
  /** Consecutive very short turns, used to back off instead of spinning. */
  quickTurns: number
  /**
   * `questions`: Claude is studying the task and asking the person everything
   * it needs before they leave; `working`: the unattended rounds are running.
   */
  phase: 'questions' | 'working'
  /** The decisions and answers gathered in the questions phase. */
  brief: string
}

declare module 'claude-code' {
  interface PluginState {
    'subprojects-overnight': {
      scope: Shaped<Scope | null>
      overnight: Shaped<Overnight | null>
    }
  }
}
