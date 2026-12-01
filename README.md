# Claude-Mod

Mods for Claude Code.

| Mod | What it does |
| --- | --- |
| [subprojects-overnight](subprojects-overnight/) | `/subproject`: sub-project folders whose sessions can only see their own files. `/overnight`: asks every question it needs first, then keeps working until a chosen hour. |

## Install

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
