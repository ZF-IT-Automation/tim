---
name: tim-new-project
description: Creates a new TIM project, either bound to a repository or directory (writes its .tim-project marker) or memory-only when the user explicitly wants a project without a directory. Use when the user asks to create, set up or register a project in TIM, e.g. "leg ein TIM-Projekt für ~/code/foo an", "neues TIM-Projekt anlegen", "ein Projekt nur für Notizen, ohne Repo", "create a TIM project", "track this repo in TIM", or wants a project of its own for work that so far ran in the Inbox (P0000) or in a directory without a marker. Also use when tim new-project refuses (directory already bound, path is a file, missing name).
---

# TIM new project

A TIM project is a memory root with a label like `P0042`. A **bound** project belongs to one
directory, which carries a `.tim-project` marker file. A **memory-only** project has no directory.

- The user names a repository or directory → bound: every step, with 4a.
- The user rules a directory out ("ohne Repo", "only for notes") → memory-only: skip step 2, with 4b.
- Neither → ask which directory and offer the working directory. Memory-only is the user's
  decision, never the fallback for a directory you do not know.

1. **Database.** The first line of `tim_doctor({})` is `TIM Doctor — <db path>`. Every `tim`
   command below starts with `TIM_DB_PATH='<db path>'`, so the CLI writes to the database the MCP
   tools read. `ls '<db path>'` fails → the database is on another machine: stop, tell the user.
2. **Directory.** Get the absolute path `<abs dir>`, e.g. `cd ~/code/foo && pwd -P`; the CLI
   refuses `~`, `$VAR`, relative paths and the home directory itself. `cd` fails → the directory
   does not exist and step 4a would create it: ask the user first. Then look for a marker:
   ```
   TIM_DB_PATH='<db path>' tim resolve-project --cwd '<abs dir>' --walk-up
   ```
   No output → free, go on. A label (`P0007` or `P0007?`) → the directory or one above it already
   belongs to a project: tell the user which one and stop until they decide.
3. **Not there yet?** `<name>` is what the user called the project, else the directory's base
   name (`foo`). Memory-only without a name → ask the user for one. Call
   `tim_load_project({ label: "<name>", bind: false })`:
   - `Project not found: <name>` → go on.
   - A brief headed `P0007 — …`, or `'<name>' matches P0007 (…), P0008 (…)`: the lookup also
     matches parts of names, so compare. Another project → go on. The project the user means →
     report it and create nothing. If they want `<abs dir>` tied to it, bind instead of creating:
     `TIM_DB_PATH='<db path>' tim bind-project --label 'P0007' --cwd '<abs dir>'`
4. **Create.** Single-quote every value.
   - **4a, bound:**
     ```
     TIM_DB_PATH='<db path>' tim new-project --path '<abs dir>' --name '<name>' --confirm --no-git
     ```
     `--confirm` is required once the directory holds files; they stay untouched. Without
     `--no-git` the CLI runs `git init` where no `.git` exists: drop the flag only when the user
     wants a new git repository. Success prints `✓ Created project P0002 "<name>" at <abs dir>`;
     `P0002` is the new label. Any other outcome: "Refusals" below.
   - **4b, memory-only:** the CLI cannot do this. The tool `tim_create_project` can, but the
     server hides it by default. Not among your tools → ask the user to set
     `"mcp": { "tools": "all" }` in `~/.tim/config.json` (or env `TIM_MCP_TOOLS=all` for the TIM
     MCP server) and to reconnect the server. Then:
     `tim_create_project({ label: "P0001", title: "<name>", memoryOnly: true })`
     Always pass `memoryOnly: true`: without it the server binds its own working directory.
     `label` is only a start value; a taken label moves to the next free one. The result shows
     `"mode": "memory-only"` and the new label in `metadata.label`.
5. **Describe.** Take both texts from the repository's README or from the user's words.
   - `TIM_DB_PATH='<db path>' tim project describe 'P0002' '<1–3 sentences: what the project is>'`
     prints `Description set for P0002 <name>`. Briefings of related projects show this text.
   - The paragraph that opens this project's briefing:
     `tim_read({ project: "P0002", section: "Overview" })`, take `section.id`, then
     `tim_update({ id: "<section.id>", content: "<what it is, why it exists, current state>" })`
6. **Bind and report.** This session continues on the new project →
   `tim_load_project({ label: "P0002" })` binds it; otherwise leave the session where it is.
   Tell the user the label, the name, and the directory or "memory-only". Bound, in a git
   repository: `.tim-project` is now an untracked file; committing or ignoring it is their call.
   Memory-only: no marker exists, so later sessions reach the project only through
   `tim_load_project` with its label.

Done when `tim_load_project({ label: "P0002", bind: false })` shows `P0002 — <name>` above your
Overview paragraph and, for a bound project, the `resolve-project` command of step 2 prints `P0002`.

## Refusals

`tim new-project` created nothing unless its message says so. Fix the cause, then run 4a again.
- `--name is required and must be non-empty` → pass `--name '<name>'`.
- `Invalid --path: existing target must be a directory` → the path is a file. Use the directory
  the user means, normally the repository root above the file; unsure → ask.
- `Path already bound to P0007` → the directory has a `.tim-project`. Leave the file as it is.
  `tim_load_project({ label: "P0007", bind: false })` finds the project → it is this directory's
  project: report it, done. `Project not found`, or `bound to unknown` → the marker is stale or
  damaged: show the user the output of `cat '<abs dir>/.tim-project'`; removing it is their call.
- `was created in the database, but` → the project exists. Run the `tim bind-project` command
  the message gives; another `new-project` would add a duplicate. No command in it → ask the user.
- `tim: command not found` → the CLI is not on this shell's PATH: tell the user and stop.
