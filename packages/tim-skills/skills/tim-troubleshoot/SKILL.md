---
name: tim-troubleshoot
description: Diagnoses and repairs a TIM installation that misbehaves - TIM tools missing in the host or failing, no project briefing at session start, exchanges or summaries not recorded, memory that looks empty although entries exist, the wrong project bound, TIM skills missing or listed twice, device sync errors. Runs tim doctor first, then one check per symptom, then the fix or a report to the human, and asks before anything destructive. Use when the user says "TIM is broken", "TIM geht nicht", "TIM findet nichts mehr", "why is there no briefing", "kein Briefing beim Start", "the TIM tools are gone", "TIM sync hängt", or right after installing or updating TIM to check a host. Search wording and saving entries belong to tim-using, a first project for a directory to tim-new-project, reporting a defect in TIM itself to tim-feedback.
---

# TIM troubleshoot
TIM is four parts that fail separately: the `tim` CLI, the MCP server a host starts (the `tim_*` tools), the
hooks a host runs (start briefing, exchange log), and the one database file all of them open. Look first,
change second. Ask the human before `tim migrate-schema`, `tim restore`, `tim sync repair`,
`tim sync disconnect`, a hand edit of `~/.tim/config.json` or of a host config, and any delete or move of
`tim.db`, a `.tim-project` or entries. `<host>` below is `claude`, `codex`, `cursor` or `hermes`.

1. **Look.** Run `tim doctor` in a shell and keep the output. `DB:` is the database the CLI and the hooks
   open; the sections `Harness DB paths:` and `Agent hooks:` appear only when a host config names TIM.
   - `Fatal: Schema is at v14, this build expects v15. Run "tim migrate-schema" …` → no part of TIM works
     until then. Ask the human, then run it: it prints `Migrated schema v14 → v15` and `Backup: <file>`.
   - `tim: command not found` → call `node <dir>/packages/tim-cli/dist/cli.js` in its place; `<dir>` is the
     part before `/packages/tim-mcp/dist/server.js` in `~/.tim/mcp.json`.
   - No shell → `tim_doctor({})` lacks bindings, hooks and host configs: ask the human to run `tim doctor`.
2. **Database first.** Entries you know exist are not found, a briefing carries the right label but another
   project's name, a `Stale TIM project marker` warning appeared, or `Harness DB paths:` has a `✗` line →
   follow [DATABASE.md](DATABASE.md) before any other fix: every fix below writes into the database in use.
3. **Symptom.** Run the check of its section below and apply the fix; a `Fix:` line in `tim doctor` is the
   fix for its section. Sync errors (in `Sync telemetry:`, from `tim sync push` or `pull`) → [SYNC.md](SYNC.md).
4. **Close.** Report symptom, cause, your changes and what is left for the human. After your own fix, first
   have the human restart the host (it reads MCP config, hooks and skills at start), then repeat the check
   that failed; done when it passes. The fix is theirs → done with the report, wait for them. TIM itself at
   fault (a command or tool fails or contradicts its own text) → after the report, use the tim-feedback skill.

## TIM tools missing or failing
The server lists 12 tools (a host may prefix the names): `tim_read`, `tim_write`, `tim_search`, `tim_update`,
`tim_verify`, `tim_delete`, `tim_doctor`, `tim_resume_topic`, `tim_preview_briefing`, `tim_move_entry`,
`tim_load_project`, `tim_show`. Any other `tim_*` tool is hidden by default: the human sets
`"mcp": { "tools": "all" }` in `~/.tim/config.json` (or env `TIM_MCP_TOOLS=all` for the server) and reconnects it.
- None of the 12 → the host did not start the server. `tim setup-agent --host <host> --dry-run` shows what
  it would write; without `--dry-run` it writes server entry, hooks and skill copies with current paths
  (`hermes`: no server entry, the human adds it). OpenCode and Gemini CLI: `tim init` writes the entry for
  every host it detects and prints `✓ Database kept: <path>`.
- Still none after the restart while `tim doctor` passes → the fault is in the host: report the config
  file the command wrote (`mcp.installed` in its output) and let the human check the host's MCP server list.

## No briefing at session start
Print what the start hook prints, up to the last paragraph, which a hook may word as an offer instead of `ACTION:`: `tim resolve-project --cwd "<session directory>" --walk-up --format directive`
- `TIM project marker detected … This session is bound to TIM project <P> — <name>.` → TIM can brief this
  directory, so the hook did not run. `Agent hooks:` in `tim doctor` shows `✗` or `⚠`, or is absent →
  `tim setup-agent --host <host>`, until it shows `✓ N TIM hook(s) can start`. OpenCode and Gemini CLI get
  no hooks: there, start every session with `tim_load_project({ label: "<P>" })`.
- No output → no `.tim-project` in this directory or above it → "Wrong project".
- `Stale TIM project marker …` → step 2. `TIM is not available in this session …` → step 1.

## Exchanges not recorded
`tim resolve-session` (Claude Code; elsewhere add `--session <id>`) prints the session's project label once
a turn is logged, else `TIM has no session <id> …`.
- Hooks do the logging: check `Agent hooks:` as above. OpenCode and Gemini CLI log nothing: save what
  matters with the tim-using skill and close with the tim-handoff skill.
- A turn is logged only when the session's directory or one above it holds `.tim-project`, or after
  `tim_load_project({ label: "<P>" })` ran in the session → call it; later turns are logged.
- Logged but not summarized (`pending` in `Memory exchanges:` stays above 0 for days, or `Summarizer:`
  shows `✗` or `⚠`) → the line under `Summarizer:` names cause and config change; the human decides.

## Wrong project
- A directory's project: `tim resolve-project --cwd "<dir>" --walk-up` prints the label, nothing without a
  marker, `P0007?` when the marker names a project the database lacks (step 2).
- The session belongs on another project → `tim_load_project({ label: "<P>" })` rebinds it; with
  `label: "<name>", bind: false` it only looks the label up by name.
- No marker, project exists → once the human named it: `tim bind-project --label <P> --cwd "<dir>"` prints
  `Wrote .tim-project → <P> at <dir>`. No project yet → the tim-new-project skill.
- `Fatal: A target-local project marker already exists … belongs to project <P>` → the human decides.
- `Bindings:` lines not ending in `bound`: `unbound` → `tim doctor --bind` writes the marker back;
  `path-missing`, `label-mismatch (marker <P>)` → report it; `no-path` → a project without a directory, fine.

## Skills missing or listed twice
TIM delivers its skills two ways: its MCP server serves them (Claude Code lists `tim:<name>`, OpenCode loads
them too) and `tim update-skills` copies them into every host's skills directory. The default in
`~/.tim/config.json` is `"skills": { "delivery": "both" }`; `"mcp"` and `"files"` are the other values.
- Missing → `tim update-skills` prints `✓ <skill> → <directory>` per copy; then restart the host.
- Twice (once as `<name>`, once as `tim:<name>`) → normal under `"both"` on Claude Code and OpenCode, same
  text. To end it the human picks `"mcp"` (TIM's copies on those two hosts go, other hosts keep files;
  `claude -p` and Agent-SDK apps load no MCP skills and then have none) or `"files"` (the server serves
  none), then `tim update-skills` and a restart.
