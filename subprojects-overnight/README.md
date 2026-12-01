# subprojects-overnight

A Claude Code mod with two features.

## Install (all your sessions)

At the prompt of a Claude Code terminal session:

```
/plugin install subprojects-overnight --marketplace CrazyApocalypseYT/claude-mod
```

Answer `y` to add the marketplace, then pick the **user** scope so it loads in every session.

From a shell:

```bash
claude plugin install subprojects-overnight --marketplace CrazyApocalypseYT/claude-mod
```

In the desktop app: click + next to the prompt box → Plugins → Add marketplace `CrazyApocalypseYT/claude-mod` → Add plugin.

Update later with `claude plugin update subprojects-overnight`, then `/reload-plugins`.

To try a local copy instead: `claude --plugin-dir subprojects-overnight`.

## Sub-projects — `/subproject`

A sub-project is a folder inside your project. The **main project** sees every file
(nothing changes there). When you **enter** a sub-project, Claude's file tools can
only reach files inside that folder.

```
/subproject create <name> [path]          # makes the folder (default: subprojects/<name>)
/subproject enter <name> [--allow-bash]   # scope this session to that folder
/subproject exit                          # back to the main project
/subproject list
/subproject remove <name>                 # unregisters it; files are kept
```

Sub-projects are recorded in `.claude/subprojects.json`; each folder gets a `.subproject.json` marker.
The scope is per session (shown in the status line).

While inside a sub-project:
- `Read`, `Write`, `Edit`, `NotebookEdit`, `LSP`, `Glob`, `Grep` are checked against the folder (symlinks and `..` resolved). `Glob`/`Grep` with no path search the sub-project folder.
- `Bash` is **off** by default. With `--allow-bash` it runs from the sub-project folder with *best-effort* checks (no `..`, `~`, `$HOME`, paths into the main project, or `git` unless the sub-project has its own `.git`). **This is not a sandbox**: a script or interpreter can still build paths at run time.
- `Monitor` and `PowerShell` are blocked; calls on another machine (`_host`) are blocked.
- Subagents' tool calls go through the same check.

Not covered: MCP tools that read files themselves, project-level `CLAUDE.md` / memory already loaded into the system prompt, and what Claude saw before you entered the sub-project.

## Overnight — `/overnight`

Keeps Claude working, round after round, from now until the hour you set.

```
/overnight 07:00 refactor the inventory module and add tests
/overnight 6:30am --tz Europe/Rome finish the session-notes feature
/overnight go            # skip any remaining questions and start now
/overnight status
/overnight stop          # or press Esc / Stop during a turn
```

**Questions first.** Launching `/overnight` does not start the work. Claude first studies the task
and the project, then asks you — in one round, with the AskUserQuestion tool when available —
every question it could need during the night (scope, priorities, design choices, what's off limits,
risky steps, what "done" means). Answer them; Claude may ask follow-ups. When it has everything it
writes an **Overnight brief** (plan + one line per decision) ending with `OVERNIGHT_READY`, and the
unattended run starts on its own. The brief is kept and given to Claude in every round, so it
survives even if the conversation gets compacted. Nothing starts while it waits for your answers.

- The hour is the *next* time the clock reads it (today or tomorrow). Without `--tz` it uses the machine's clock (a cloud container is usually UTC); the last `--tz` you used is remembered.
- After every finished turn a new round is submitted with the task and the time left, until the hour is reached.
- It ends early if Claude ends a reply with `OVERNIGHT_DONE` (task complete), if you press Esc/Stop, or if the model refuses.
- An API error is retried after 5 minutes; three very short rounds in a row pause it for 15 minutes so it doesn't burn tokens spinning.
- Use an auto/bypass permission mode: a permission prompt waits for you and stalls the run.
- Every round costs tokens on your account.
