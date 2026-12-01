# Claude-Mod

Mods for Claude Code.

| Mod | What it does |
| --- | --- |
| [subprojects-overnight](subprojects-overnight/) | `/subproject`: sub-project folders whose sessions can only see their own files. `/overnight`: asks every question it needs first, then keeps working until a chosen hour. |

Load a mod from a copy of this repository:

```bash
claude --plugin-dir subprojects-overnight
```
