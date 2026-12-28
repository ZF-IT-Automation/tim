# TIM CLI Reference

TIM (Theoretically Infinite Memory) — a CLI tool for managing persistent AI agent memory
over SQLite. Built on an edge-and-tree knowledge model with FTS5 search, session tracking,
and o9k-sync distributed sync.

Workspace snapshot: 2026-07-09
Default DB: `~/.tim/tim.db` unless `TIM_DB_PATH` is set.

---

## Quick Start

```bash
# Check everything works
cd ~/projects/tim
node packages/tim-cli/dist/cli.js doctor

# See what project is bound to the current directory
node packages/tim-cli/dist/cli.js resolve-project --cwd .

# See status
node packages/tim-cli/dist/cli.js statusline
```

> **Alias:** If `tim` is on PATH (npm global install or symlink), just use `tim <cmd>`.
> Otherwise: `node /path/to/tim/packages/tim-cli/dist/cli.js <cmd>`.
> For this reference, all commands assume `tim` is on PATH.

---

## Command Overview (46 commands)

### Top-Level Summary

| # | Command | Description |
|---|---------|-------------|
| 1 | `tim init` | Initialize TIM — create DB, register agents, write MCP config |
| 2 | `tim doctor` | Run diagnostics — health check, broken links, orphans, top tags |
| 3 | `tim stats` | Show memory statistics — counts, depth distribution, top tags |
| 4 | `tim resolve-project` | Print bound project from nearest `.tim-project` marker |
| 5 | `tim resolve-session` | Print project_ref for a TIM session |
| 6 | `tim bind-project` | Safely recover a missing `.tim-project` for an existing project |
| 7 | `tim new-project` | Create a path-bound project with coordinated label allocation and marker publication |
| 8 | `tim project` | Relate projects, set their description and Interfaces entry |
| 9 | `tim record-commit` | Record a git commit to the project's Commits section |
| 10 | `tim hook session-start` | Start a new session |
| 11 | `tim hook session-end` | End a session and run checkpoint |
| 12 | `tim hook log` | Log a single exchange to a session |
| 13 | `tim checkpoint` | Manual checkpoint for a session |
| 14 | `tim rebalance` | Rebalance exchange batches at boundaries |
| 15 | `tim statusline` | One-line status text (shell prompt, Claude Code status line) |
| 16 | `tim export` | Export TIM DB to `.hmem` or text format |
| 17 | `tim import` | Import from `.hmem` file |
| 18 | `tim migrate-from-hmem` | Guided hmem-to-TIM migration with dry-run, snapshot, import, audit handoff |
| 19 | `tim migrate-schema` | Apply pending database schema migrations (explicit opt-in) |
| 20 | `tim migrate` | Metadata migrations (`tags-to-types`, `project-kind`, `retire-deprecated-tags`) |
| 21 | `tim reap-checkpoints` | Reap checkpoints whose session already has a summarizer rollup |
| 22 | `tim snapshot` | Snapshot live DB to `~/.tim/snapshots/` (SQLite backup) |
| 23 | `tim restore` | Restore DB from a snapshot |
| 24 | `tim compact-error-log` | Rebuild a bloated error_log; refuses while writers hold the DB |
| 25 | `tim release-check` | Verify release gates, beta smoke checks, and packaging safety |
| 26 | `tim setup-agent` | Install TIM MCP, skills, hooks, and smoke guidance for one agent host |
| 27 | `tim sync connect` | Connect to o9k-sync server |
| 28 | `tim sync disconnect` | Remove local sync configuration |
| 29 | `tim sync push` | Push unacked staging to server |
| 30 | `tim sync pull` | Pull remote changes |
| 31 | `tim sync owner` | Drain sync on an interval; one owner per database |
| 32 | `tim sync status` | Show sync configuration and health |
| 33 | `tim sync audit` | Read-only sync diagnostic (`--json`) |
| 34 | `tim sync repair` | Archive unbound state and write a new null cursor |
| 35 | `tim sync dev` | Start local dev sync server (port 3100) |
| 36 | `tim user init` | Create the human profile scaffold |
| 37 | `tim user profile` | Show the human profile tree summary |
| 38 | `tim update-skills` | Copy bundled TIM skills to detected agent hosts and remove retired ones |
| 39 | `tim root-entries` | List root entries |
| 40 | `tim consolidate` | Run memory consolidation |
| 41 | `tim secret` | Manage secret entry metadata |
| 42 | `tim viewer` | Browse the entry tree in a local web UI; move and soft-delete nodes |
| 43 | `tim sessions reap` | Reap empty session skeletons that never logged an exchange |
| 44 | `tim open-work` | Print every project's open tasks, bugs and ideas as JSON |
| 45 | `tim read` | Print entries with body and children as JSON |
| 46 | `tim --help` | Show top-level help |

---

## Detailed Command Reference

### 1. `tim init`

Initialize TIM (create DB, create tables, register agents, write MCP config,
pick a summarizer chain). **Idempotent-safe** — an existing DB is kept and its
health reported; a configured summarizer chain is never changed.

```
✓ Agent registered: "default"
✓ MCP config: Claude Code → <home>/.claude.json
✓ Summarizer chain: claude/haiku (Claude Code print mode) → <home>/.tim/config.json
✓ Database created: <home>/.tim/tim.db
✓ Health: 0 entries, FTS5=OK

TIM ready. Restart the connected agents to load it.
```

With no agent host detected, the MCP entry goes to `<home>/.tim/mcp.json`
instead and the last line names that file. The summarizer chain is only written
when Claude Code is on PATH and `config.json` has no chain yet.

**Note:** `tim init --help` prints usage and exits before any DB work.

**MCP config written to `~/.tim/mcp.json`:**
```json
{
  "mcpServers": {
    "tim": {
      "command": "npx",
      "args": ["tim-mcp"],
      "env": { "TIM_DB_PATH": "<home>/.tim/tim.db" }
    }
  }
}
```

**TIP:** Symlink or copy `~/.tim/mcp.json` into your MCP client config (Claude Code, Cursor, etc.)
to enable the TIM MCP tools. Clients list a core set by default (`tim_read`, `tim_search`, `tim_write`, `tim_update`, and the other core tools); `TIM_MCP_TOOLS=all` lists every registered tool.

---

### 2. `tim doctor`

Run diagnostics. Shows DB health, entry/edge counts, broken links, orphan entries,
top tags, per-project binding state, and whether Hermes statusline integration is installed.

**Flags:**

| Flag | Description |
|------|-------------|
| `--bind` | Opt-in: bind only `unbound` projects whose `metadata.path` exists on this device. Never overwrites a different marker or fixes `label-mismatch` / `path-missing`. |

**Full output** (`samples/tim-doctor.txt`):
```
═══ TIM Doctor ═══
DB: <home>/.tim/tim.db
Entries: 2750 | Edges: 10451
Confidence avg: 1.00
Broken links: 2
Orphan entries: 7201
FTS5: ✓
Agents: default
Oldest: 2026-05-25T10:16:17.080Z
Newest: 2026-06-17T07:54:40.556Z
Stale (>30d): 0

⚠ Issues:
  - 2 broken links
  - 7201 orphan entries

Top tags: #exchange(1258), #session-summary(448), #batch-summary(258), #session(189), #exchanges(186)

Bindings:
  P0062 /home/user/projects/tim bound
  P0063 /home/user/projects/other unbound
  P0064 no-path
```

With `--bind`, a `Bind:` section follows listing outcomes (`bound`, `already-bound`, or `failed`) for each `unbound` project that was eligible.

**What to watch for:**
- **Orphan entries** — entries with no parent edge. These accumulate during session checkpointing
  and are normal but indicate cleanup may help.
- **Broken links** — edges pointing to nonexistent entries. Should be fixed.
- **Stale count** — entries older than 30 days. High count means old memory isn't being pruned.

**Note:** `tim doctor --help` prints usage and exits before any DB work.

---

### 3. `tim stats`

JSON statistics about the database. Use with `jq` for filtering.

**Full output** (`samples/tim-stats.txt`):
```json
{
  "totalEntries": 2750,
  "totalEdges": 10451,
  "entriesByDepth": { "1": 15, "2": 62, "3": 505, "4": 378, "5": 1790 },
  "entriesByType": { "text": 2750 },
  "topTags": [
    { "tag": "#exchange", "count": 1258 },
    { "tag": "#session-summary", "count": 448 },
    ...
  ],
  "avgConfidence": 0.9998,
  "oldestEntry": "2026-05-25T10:16:17.080Z",
  "newestEntry": "2026-06-17T07:54:40.556Z",
  "staleCount": 0
}
```

**Common queries:**
```bash
tim stats | jq '.totalEntries'              # total entry count
tim stats | jq '.topTags[:5]'               # top 5 tags
tim stats | jq '.entriesByDepth'            # tree depth distribution
```

**Note:** `tim stats --help` prints usage and exits before any DB work.

---

### 4. `tim resolve-project --cwd <dir> [--format label|json|directive] [--walk-up]`

Find and return the project bound to a directory via `.tim-project` file.

**Flags:**

| Flag | Description |
|------|-------------|
| `--cwd <dir>` | Directory to search from (default: cwd) |
| `--walk-up` | Walk up directory tree to find `.tim-project` |
| `--format label` | Just the project label (e.g. `P9999`) — default |
| `--format json` | JSON with version, session, exchange count |
| `--format directive` | Full directive text for AI agent context injection |

**Examples:**
```bash
tim resolve-project --cwd ~/projects/tim
# Output: P9999

tim resolve-project --cwd ~/projects/tim --format json
# {"version":3,"project":"P9999"}

tim resolve-project --cwd ~/projects/tim --format directive
# 📍 TIM project marker detected (.tim-project in ...)
# This session is bound to TIM project P9999.
# ── Recorded in this project (titles only, newest first) ── ...
# ACTION: call tim_load_project(label="P9999") once to bind this session...
```

The start hooks (`tim hook claude-session-start`, `tim hook agent-session-start`) print the same text, but
only offer `tim_load_project` where a turn-end hook binds the session. Content and limits:
[Session-start hook budget](task-aware-briefing.md#session-start-hook-budget).

---

### 5. `tim resolve-session [--session <id>] [--cwd <dir>] [--format label|directive|json]`

Print the project a session is bound to. Without `--session` it takes the calling agent's session
(`TIM_SESSION_ID`, then `CLAUDE_CODE_SESSION_ID`). Without either, it falls back to `~/.tim/.session-cache`
(last session started in this exact directory within the hour) and labels the `source` as `guess: …`;
`--format json` names the `source`. An unknown or unbound session is an error on stderr with exit code 1.

```
Usage: tim resolve-session [--session <id>] [--cwd <dir>] [--format label|directive|json]
```

---

### 6. `tim bind-project --label <P00XX> [--cwd <dir>] [--session <id>]`

Safely recover a missing `.tim-project` marker for an existing project. The command
resolves the exact `P` label in the selected database before it writes anything. It
writes only when no target-local marker exists, is idempotent for the same label, and
never overwrites a marker owned by a different project.

Side effects on success:

- Writes a v3 marker: `{"version":3,"project":"P00XX"}` at `<cwd>/.tim-project`
- Backfills `metadata.path` on the project entry when absent
- Seeds or updates the per-device `project-path` inventory row for `<cwd>`

```
Usage: tim bind-project --label <P00XX> [--cwd <dir>] [--session <id>]
```

**Example:**
```bash
tim bind-project --label P0062 --cwd ~/projects/tim

# Select the exact database named by a partial-creation error:
TIM_DB_PATH='/exact/path/to/tim.db' tim bind-project --label P0062 --cwd ~/projects/tim
```

Project creation coordinates a database write with local marker publication, but it is
not cross-database/filesystem atomic. If creation reports a partial marker-publication
failure, use only its returned shell-quoted `tim bind-project` command with the same
configured database. A different existing local marker requires explicit reconciliation;
do not overwrite it.

---

### 7. `tim new-project --path <absolute-dir> --name <name>`

Preferred flow for creating a disk-backed TIM project. The command allocates a live
non-conflicting `P` label (retrying bounded concurrent collisions), creates the database
project, publishes `.tim-project`, initializes standard sections, and optionally runs
`git init`.

```bash
tim new-project --path /absolute/path/to/repository --name "Project name"
tim new-project -p /absolute/path/to/repository -n "Project name" --no-git --confirm
```

| Flag | Required | Description |
|------|----------|-------------|
| `--path <dir>`, `-p <dir>` | Yes | Repository/workspace path; `--path` must be absolute and cannot be the home directory or use shell shorthand |
| `--name <name>`, `-n <name>` | Yes | Non-empty project display name |
| `--no-git` | No | Do not initialize a Git repository |
| `--confirm` | No | Allow a non-empty directory without an interactive prompt |

Creation is coordinated, not a cross-database/filesystem transaction: the database
commit can succeed before local marker publication fails. In that case, run only the
exact returned recovery command. It includes a shell-quoted `TIM_DB_PATH` selecting the
same database used for creation. If a different marker already exists, reconcile it
explicitly; neither `new-project` nor recovery-only `bind-project` overwrites it.

---

### `tim project <relate|unrelate|related|describe|interfaces>`

```bash
tim project related [<P>]                       # neighbours (label, name, description)
tim project relate [<A>] <B>                    # symmetric related edge; A defaults to this directory's project
tim project unrelate [<A>] <B>
tim project describe [<P>] "<1-3 sentences>"    # metadata.description, shown in briefing lines
tim project interfaces [<P>]                    # print the Interfaces body to stdout; id + edit hint on stderr
tim project interfaces [<P>] --set-file <f|->   # replace / create it from a file or stdin (--set "<text>" also works)
```

One fact in the Interfaces entry → MCP `tim_update({id, replace:[{old, new}]})` or `append`; `--set-file` is for a full rewrite. `tim project interfaces > f`, edit, `--set-file f` round-trips (a pasted header line is dropped).

Projects are named by label, alias or name in any spelling. Agents maintain these; the Interfaces entry is refreshed in the `tim-handoff` step when a session changes what the project exposes.

### 8. `tim record-commit --cwd <dir> --hash <sha> --message <msg> [--diff <path>]`

Record a git commit to a project's Commits section in the TIM tree.
**WRITES to the DB** — `--help` prints usage and exits; run it only when you intend to record a real commit.

```
Usage: tim record-commit --cwd <dir> --hash <sha> --message <msg> [--diff <path>]

Note: Requires --hash and --message. Fails with "Project not found: P9999"
when run from a directory whose .tim-project points to a missing/unknown project.
```

**Flags:**

| Flag | Required | Description |
|------|----------|-------------|
| `--cwd <dir>` | Yes | Project directory with `.tim-project` |
| `--hash <sha>` | Yes | Git commit hash |
| `--message <msg>` | Yes | Commit message |
| `--diff <path>` | No | Path to diff file to attach |

---

### 9-11. `tim hook session-start` / `tim hook session-end` / `tim hook log`

Session lifecycle hooks for tracking agent work sessions in TIM.

**session-start:**
```
tim hook session-start --session <id> [--agent <name>] [--cwd <path>]
                       [--harness <h>] [--project <label>] [--tool <name>] [--model <name>]
```

**session-end:**
```
tim hook session-end --session <id>
```

**session-log:**
```
tim hook log --session <id> --user <text> --agent <text>
```

**Typical workflow:**
```bash
SESSION_ID=$(uuidgen)
tim hook session-start --session $SESSION_ID --agent "claude" --cwd . --harness "claude-code"
# ... agent does work ...
tim hook session-end --session $SESSION_ID
```

---

### 12. `tim checkpoint [--session <id>] [--handoff-note <text>] [--json]`

Manually trigger a checkpoint for a session — summarizes exchange batches and, with
`--handoff-note`, stores the note. Without `--session` it takes the calling agent's session
(`TIM_SESSION_ID`, then `CLAUDE_CODE_SESSION_ID`); it never writes to the session-cache guess, but names
that candidate in the error. Prints one confirmation line
(`Checkpoint saved · session <id> (from <source>) · project <P> · handoff note <n> chars · <m> exchanges`);
`--json` prints the full result. An unknown session is an error, never a silent no-op.

```
Usage: tim checkpoint [--session <id>] [--handoff-note <text>] [--json]
```

---

### 13. `tim rebalance --session <id>`

Rebalance exchange batches at boundary points — re-groups exchanges into
optimized batch sizes.

```
Usage: tim rebalance --session <id>
```

---

### 14. `tim statusline [--cwd <dir>] [--session <id>]`

Short status string for shell prompts or the Claude Code status line.

```
P9999 · 0/5 exchanges · summary in 5
```

---

### 16. `tim export <path> [--format hmem|text]`

Export database to `.hmem` or plain text format. Entries marked secret, and everything
below them, are left out; the output says how many (`secret entries left out: N`, or
`secretOmitted` in the JSON). Use `tim snapshot` for a complete backup.

```
Usage: tim export <path.hmem> [--format hmem|text]
```

---

### 17. `tim import <path> [--dry-run] [--deduplicate] [--repair-flags] [--no-snapshot-check]`

Import from a `.hmem` file into the live database.

```
Usage: tim import <path.hmem> [--dry-run] [--deduplicate] [--repair-flags] [--no-snapshot-check]
```

**Flags:**

| Flag | Description |
|------|-------------|
| `--dry-run` | Preview import without writing |
| `--deduplicate` | Skip entries that already exist |
| `--repair-flags` | Repair already-imported hmem rows whose flags/tags were corrupted by an earlier migration |
| `--no-snapshot-check` | Bypass the live-import snapshot acknowledgement gate |

For hmem-to-TIM migrations, agents should follow
[`docs/hmem-to-tim-migration.md`](hmem-to-tim-migration.md) before writing to
the live TIM database.

---

### 18. `tim migrate-from-hmem <path.hmem> [--deduplicate] [--no-deduplicate] [--dry-run]`

Guided hmem-to-TIM migration for agents. It inspects the source, performs a dry
run, snapshots the TIM database before writing, imports, runs a health check,
and prints the MCP `tim_import_audit` handoff.

```bash
tim migrate-from-hmem /path/to/source.hmem --dry-run
tim migrate-from-hmem /path/to/source.hmem
```

**Flags:**

| Flag | Description |
|------|-------------|
| `--dry-run` | Inspect manifest and run import preview only |
| `--deduplicate` | Merge/skip matching imported labels; default |
| `--no-deduplicate` | Disable dedupe when the user explicitly wants collision remaps |

Use this command for normal hmem user migrations. Use `tim import` directly only
for focused repair or lower-level migration work.

---

### 19. `tim migrate-schema`

Apply pending database schema migrations. Opening a store no longer upgrades
silently — this is the explicit opt-in. Prints from/to versions, how many
migrations ran, and the pre-migration backup path.

```bash
tim migrate-schema
```

---

### 20. `tim migrate tags-to-types [--dry-run] [--sample-limit N]`

One-time migration: convert legacy `#rule` and `#human` tags into `metadata.type`
fields. Uses heuristics to detect the correct type.

```
tim migrate <subcommand>
  tags-to-types   Convert legacy #rule / #human tags to metadata.type
                  [--dry-run] [--sample-limit N]
```

**Example:**
```bash
tim migrate tags-to-types --dry-run --sample-limit 3
# [tim] migrate tags-to-types — DRY RUN. 0 entries would be migrated.
```

**Output shows:**
- `scanned` — how many entries were scanned
- `migrated` — how many were actually changed (type set and tag removed)
- `skipped` — entries that didn't match #rule or #human
- `sampleChanges` — up to N examples of what changed

---

### 20. `tim snapshot`

Create a safe backup of the live TIM database to `~/.tim/snapshots/`.
Uses SQLite backup API (safe for live DB — no corruption risk).

```
snapshot: ~/.tim/snapshots/tim-20260617-0956.db (67072000 bytes, 141ms)
{
  "ok": true,
  "target": "~/.tim/snapshots/tim-20260617-0956.db",
  "bytes": 67072000,
  "durationMs": 141,
  "pruned": 0
}
```

**TIP:** Run before risky operations (migrations, large imports).

---

### 21. `tim restore [--from <path>] [--list] [--dry-run] [--force]`

Restore TIM DB from a snapshot. Has a safety guard — refuses to overwrite a DB
modified within the last 60 minutes unless `--force` is passed.

```
restore: refusing to overwrite DB modified 38m ago (safety threshold 60m)
current db: <home>/.tim/tim.db
use --force to override (NOT recommended unless you know what you are doing)
```

The snapshot is checked first (`quick_check`); a damaged one stops the restore
before anything changes. The live DB is then copied to
`~/.tim/snapshots/pre-restore-<ms>.db`, including writes still in its WAL, and that
copy is checked too. If it cannot be made, for example because another program has the
DB locked, the restore stops and the live DB stays as it was. To undo a restore: `tim restore --force --from <that file>`. A live DB
that is itself damaged is kept byte for byte (`.db` and `.db-wal`) instead. The copy
is skipped, with a warning, when it would leave less than 1 GB free or the live DB
is over 512 MB and over four times the size of the snapshot.

**Flags:**

| Flag | Description |
|------|-------------|
| `--from <path>` | Snapshot file to restore from |
| `--list` | List available snapshots without restoring |
| `--dry-run` | Show what would happen without writing |
| `--force` | Override the 60-minute safety guard |

---

### 21b. `tim compact-error-log [--db <path>] [--max-entries <n>] [--vacuum] [--dry-run]`

Rebuild `error_log` to the newest N rows (default 10_000) without a
multi-million-row DELETE. Requires exclusive maintenance, fail-closed writer
verification, and (when `--vacuum` is set) free-space preflight. Refuses
while any `tim-mcp` writer holds the DB. Routine growth needs no maintenance:
every write trims at most two rows past the cap (ring buffer). This command is
for a table that is already far past it — run it in a maintenance window.

```
tim compact-error-log --vacuum
{"ok":true,"db":"<home>/.tim/tim.db","kept":10000,"vacuumed":true}
```

---

### 22. `tim release-check [--beta] [--json] [--skip-tests true]`

Run the release gate sequence before tagging or packaging.

**Beta mode** adds the smoke checks after the core build/test/pack gates.
`--skip-tests true` keeps the expensive `npm test` gate out of a fast preflight
when you already ran it.

**JSON output** (`samples/tim-release-check-beta.json`):
```json
{
  "status": "OK",
  "blockers": [],
  "results": [
    { "id": "git-clean", "ok": true, "detail": "clean" },
    { "id": "build", "ok": true, "detail": "ok" },
    { "id": "tests", "ok": true, "detail": "ok" },
    { "id": "pack", "ok": true, "detail": "ok" },
    { "id": "cli-smoke", "ok": true, "detail": "ok" },
    { "id": "mcp-smoke", "ok": true, "detail": "ok" },
    { "id": "large-files", "ok": true, "detail": "ok" },
    { "id": "git-clean-after", "ok": true, "detail": "clean" }
  ]
}
```

**Note:** `tim release-check --help` prints usage and exits before any DB work.

---

### 23. `tim setup-agent --host claude|codex|cursor|hermes [--dry-run]`

Install TIM for one agent host. The command prints a JSON report covering MCP
config, copied and removed skills, host hooks, and a doctor-style smoke status.

```bash
tim setup-agent --host codex --dry-run
tim setup-agent --host codex
```

**Host behavior:**

| Host | MCP | Skills | Hooks |
|------|-----|--------|-------|
| `claude` | Writes Claude Code JSON MCP config | Copies bundled TIM skills to `~/.claude/skills` | SessionStart, UserPromptSubmit, Stop and SessionEnd in `~/.claude/settings.json` |
| `codex` | Writes `[mcp_servers.tim]` to `~/.codex/config.toml` with backup | Copies bundled TIM skills to `$CODEX_HOME/skills` or `~/.codex/skills` | `notify` in `config.toml` (exchange logging) and a SessionStart hook in `hooks.json` (needs Codex hook trust) |
| `cursor` | Writes Cursor JSON MCP config | Copies bundled TIM skills to `~/.cursor/skills` | `sessionStart`, `stop` and `sessionEnd` in `~/.cursor/hooks.json` |
| `hermes` | Reports manual MCP guidance | Copies bundled TIM skills to `~/.hermes/skills` | Links and registers the `tim-hermes-session-cache.sh` pre_llm_call hook |

Hook commands spell out the absolute node binary and `cli.js`, so they work
without `tim` or node on the PATH a host gives its hooks. Rerunning setup-agent
after moving the checkout or upgrading node rewrites older TIM hook entries in
place; other tools' hooks and matchers are left untouched.

The skills step follows the rules of `tim update-skills` (section 32) for that one
host: TIM's copies of retired skills are removed, and with `"skills": { "delivery": "mcp" }`
the `claude` host gets no skill files and TIM's existing copies there are removed. The
report lists the result under `skills.copied`, `skills.removed` and `skills.skipped`.

Use `--dry-run` first when configuring a real user environment. It does not
open or create the TIM DB. Its `skills.action` is `would-copy` or, where the real run
copies nothing, `would-remove-copies`.

---

### 24-29. `tim sync` Subcommands

Distributed sync for multi-device TIM setups.

**`tim sync connect`**
Connects to an o9k-sync server (prompts for URL).
```
Sync server URL [http://localhost:3100]:
```

**`tim sync disconnect`**
Remove the local `sync.json` and sync-state configuration. This disconnects the
device locally; it does not delete remote data.

**`tim sync push`**
Push unacknowledged staging changes to the server.
Requires `TIM_SYNC_PASSPHRASE` env var or `--passphrase`.
Secret-marked entries additionally require `TIM_SECRET_PASSPHRASE` or
`--secret-passphrase`; without it, non-secret entries still push but secret
entries are blocked with an error.

**`tim sync pull`**
Pull remote changes from the server.
Requires `TIM_SYNC_PASSPHRASE` env var or `--passphrase`.
`TIM_SECRET_PASSPHRASE` or `--secret-passphrase` is optional; without it,
encrypted secret payloads arrive as local placeholders (title `🔒 [secret]`).

**`tim sync owner`**
Drain push and pull on an interval while holding the per-database owner lock.
Does not install or start a service. A second live owner exits 0.
`--once` runs a single cycle. `--interval` defaults to 30000 ms and `--deadline`
defaults to 20000 ms per cycle. Exit 3 on permanent auth or quota failure.

**`tim sync status`**
Show sync configuration and health:
```
═══ TIM Sync Status ═══
Server:  (✗ unreachable)
User:
File ID:
Device ID: 5c180443-ffb1-4d35-beaa-508850bace5d
Unacked staging: 7281
Last push: 2026-06-17T07:35:19.297Z
Last pull: 2026-06-17T07:35:19.338Z
Cursor: 1
Config: <home>/.tim/sync.json
```

**`tim sync audit --json`**
Read-only diagnostic for the selected database (`TIM_DB_PATH` or config `dbPath`).
Prints one JSON object: canonical db path, schema compatibility, whether the
staging outbox trigger is enabled, backlog count and oldest age, queue bytes,
last attempt/success/error, and connection identity (server, tenant, file,
protocol generation). The token and salt are omitted. The command does not
migrate, change triggers, staging, usage, config, state, or queue files.

**`tim sync repair`**
Archive `sync-state.json` when it is legacy or bound to a different database,
server, tenant, file, or protocol generation, then write a new bound state with
a null cursor. The archive keeps the old cursor and timestamps as evidence.
Repair does not copy that cursor and does not contact the server. Refuses when
config is missing, a disconnected placeholder, or schema-invalid.

**`tim sync dev`**
Start a local dev sync server on port 3100.
Fails with `EADDRINUSE` if one is already running.

---

### 30. `tim user init`

Create or repair the `H0000` human-profile scaffold in the selected TIM database.
This writes to the database and then prints the canonical profile sections.

### 31. `tim user profile`

Read and print the human-profile tree summary from the selected TIM database.

### 32. `tim update-skills`

Copy the bundled TIM skills to the skill directory of every detected agent host and
remove TIM's copies of skills it no longer ships. This mutates host configuration
directories; use `tim setup-agent --host <host> --dry-run` when you need a non-mutating
installation preview. tim-cli's `postinstall` runs the same step.

A skill is a folder: `SKILL.md` plus optional supporting files. The source is the
`skills/` folder of the installed `tim-skills` package. A host counts as detected when
its configuration directory exists:

| Host | Skill directory |
|------|-----------------|
| Claude Code | `~/.claude/skills` |
| Codex | `$CODEX_HOME/skills` or `~/.codex/skills` |
| Hermes | `~/.hermes/skills` |
| Cursor | `~/.cursor/skills` |
| OpenCode | `~/.config/opencode/skills` |
| Gemini CLI | `~/.gemini/skills` |

**Pruning.** On every run, in each of these directories, a folder named like a retired
skill is deleted when it is TIM's copy: a real directory whose `SKILL.md` frontmatter
`name` equals the folder name. A symlink whose target exists, a folder without such a
`SKILL.md` and every skill TIM never shipped stay untouched; a symlink whose target is gone
is removed, or replaced by a real folder where the host gets that skill as a file. Retired names: `tim-session-start`,
`tim-hmem-import-audit`, `tim-mcp-smoke`, `tim-release-beta`, `tim-resume`,
`tim-resume-topic`, `tim-remember`, `tim-tag-inventory`, `tim-explain`, `tim-sync-triage`.

**`skills.delivery`** in `~/.tim/config.json` (`"skills": { "delivery": "mcp" }`). The
TIM MCP server also serves the skills, through the MCP Skills extension
(`io.modelcontextprotocol/skills`); this key sets both sides:

| Value | Skill files | TIM MCP server |
|-------|-------------|----------------|
| `"both"` (default) | Copied to every detected host. | Serves the skills. |
| `"mcp"` | Not copied to Claude Code and OpenCode, which load skills from an MCP server; TIM's copies of the current skills there are deleted under the same rule as retired ones. Copied to every other detected host. | Serves the skills. |
| `"files"` | Copied to every detected host. | Does not advertise skills. |

Any other value counts as `"both"`. `tim update-skills` applies the value to the files;
the MCP server reads it, and the skill files, when it starts.

- **Names.** A file copy is listed as `tim-using`. Claude Code lists a skill from the MCP
  server registered as `tim` as `tim:tim-using`, typed `/tim:tim-using`. With `"both"`,
  Claude Code and OpenCode can list each skill under both names.
- **Limits of MCP delivery**, the reason `"both"` is the default: Claude Code needs
  v2.1.331 or newer and a 2026-07-28 connection; it does not load MCP skills in
  `claude -p`, in surfaces built on the Agent SDK, or with a custom `ANTHROPIC_BASE_URL`;
  and it asks once per skill version before the model may load one on its own.
- **Codex, Cursor, Hermes and Gemini CLI** load no skills from an MCP server and get
  files in every mode.

Output: `✓ <skill> → <path>` per copy, `✗ <skill> removed: <path>` per deleted folder,
`⊘ <reason>` for a host that got no files.

### 33. `tim root-entries [--type <type>] [--tag '#tag'] [--format json|text]`

List root/top-level entries filtered by `metadata.type` (preferred) or a legacy
`#type` tag (deprecated alias, auto-normalized with a warning).

### 34. `tim consolidate <find-duplicates|find-decay|...> --project <P00XX>`

Run a memory-consolidation subcommand (duplicate/decay candidate discovery, etc.)
against one project's entries.

### 35. `tim secret <set|status|...> <id>`

Manage the `metadata.secret` marker on an entry subtree — set the secret boundary
(one-directional: there is no unset), list marked entries, and check whether an entry
inherits secrecy from an ancestor. MCP tools return a marked entry as its id with
`secret: true` and leave it out of search, lists and briefings.

### 36. `tim viewer [--port <number>] [--host 127.0.0.1] [--db <path>] [--show-secrets]`

Start a local HTTP server (default port 7373, loopback only) serving a
self-contained browser UI over the entry tree. The viewer's own database
handle is opened read-only, so browsing can never mutate memory. Unlike the
MCP project renderer the viewer applies no child cap, no token budget and no
truncation, and it renders nodes whose `render_depth` is 0 — `render_depth`
is shown as data instead. Secret subtrees are structure-only unless
`--show-secrets` is passed.

Structure edits — move a node, soft-delete a node or a subtree — are available
from the node pane and go out as `POST /api/mutate`, forwarded to the MCP
HTTP daemon (`server.js --http`) at `http://127.0.0.1:<TIM_MCP_PORT>/mcp`
(default port 3847), which owns the writable store. Three guards apply:
only `tim_move_entry`, `tim_delete` and `tim_update_many` may be called (none
of them can change what an entry says), the request must be same-origin, and
the MCP server must be working on the very database the viewer is showing —
otherwise the edit is refused with 409 rather than landing in another
database. Deletes are soft (`irrelevant`), reversible via "show deleted", and
they sync like any other change.

Deleting a node with children asks first, because a delete does not cascade:
either the children are moved up to the deleted node's parent, or the whole
subtree is flagged. There is no third option that leaves them reachable.

### 37. `tim open-work`

Print every project's open tasks, bugs and ideas as one JSON document — the read
surface outside tools use instead of opening the TIM database themselves. Open
means: a task whose status is not done/cancelled/closed/wontfix, a bug that is
not closed, and an idea that is neither rejected nor already promoted to a task.
Secret entries are left out.

```json
{
  "projects": [{ "label": "P0073", "title": "team-up" }],
  "items": [
    { "id": "ubun-0927-ns-01M3…", "kind": "task", "title": "…", "status": "todo",
      "priority": "P2", "project": "P0073" }
  ]
}
```

---

### 38. `tim read <id>... [--json]`

Print entries in full as a JSON array, one result per id, in the order given — the
companion to `open-work` for outside tools that hand a task to a model (team-up
usage-spender). Ids may be entry ids or labels. `body` is the entry's content
followed by its children (three levels, as `##`/`###`/`####` headings), capped at
20,000 characters (`truncated: true` when cut). Secret entries come back as
`{"id", "error": "secret"}` and secret children are left out; unknown or deleted
ids as `{"id", "error": "not_found"}`. `--json` is accepted; the output is always JSON.

```json
[
  { "id": "ubun-1009-ns-01M4…", "title": "…", "kind": "task", "status": "todo",
    "priority": "P1", "project": "P0073", "tags": ["#usage-spender"],
    "body": "Why: …\n\n## Step one\n\n…", "truncated": false },
  { "id": "nope", "error": "not_found" }
]
```

---

### 39. `tim --help`

Print the top-level command inventory without opening the TIM database.

---

## Smoke-Test Outputs

All outputs saved under `samples/`:

| File | Command | Lines |
|------|---------|-------|
| `samples/tim-doctor.txt` | `tim doctor` | 19 |
| `samples/tim-stats.txt` | `tim stats` | 100 |
| `samples/tim-resolve-project.txt` | `tim resolve-project --cwd ~/projects/tim` | 1 |
| `samples/tim-statusline.txt` | `tim statusline` | 1 |
| `samples/tim-snapshot.txt` | `tim snapshot` | 8 |
| `samples/tim-sync-status.txt` | `tim sync status` | 10 |
| `samples/tim-migrate-tags-to-types.txt` | `tim migrate tags-to-types --dry-run --sample-limit 3` | 7 |
| `samples/tim-resolve-session-help.txt` | `tim resolve-session --help` | 1 |
| `samples/tim-record-commit-help.txt` | `tim record-commit --help` | 3 |
| `samples/tim-bind-project-help.txt` | `tim bind-project --help` | 1 |
| `samples/tim-release-check-beta.json` | `tim release-check --beta --json` | 46 |
| `samples/tim-export-help.txt` | `tim export --help` | 1 |
| `samples/tim-import-help.txt` | `tim import --help` | 1 |
| `samples/tim-hook-help.txt` | `tim hook --help` | 5 |
| `samples/tim-restore-help.txt` | `tim restore --help` | 5 |

---

## Common Workflows

### How to record a commit

```bash
# 1. Commit your changes in git
git add -A
git commit -m "fix(parser): handle edge case in depth calculation"

# 2. Record in TIM
HASH=$(git rev-parse HEAD)
MSG=$(git log --format=%s -1)
tim record-commit --cwd . --hash "$HASH" --message "$MSG"
```

**Pitfall:** `tim record-commit` requires that the `.tim-project` in the cwd
point to a valid project entry. If the project doesn't exist in the DB, it fails
with `Project not found: PXXXX`.

### How to check what project is bound

```bash
# Simple label output
tim resolve-project --cwd .

# JSON with full state
tim resolve-project --cwd . --format json

# Walk up the tree to find the project marker
tim resolve-project --walk-up
```

The project marker file `.tim-project` is JSON with v3 shape:

```json
{"version":3,"project":"P9999"}
```

Session counters and batch state live in the TIM database, not in the marker.
TIM walks up from your current directory looking for this file.

The summarizer process lock lives at `.tim/summarizer.lock` (per repository cwd),
not beside the marker. It uses the same TTL semantics as the legacy
`.tim-project.lock` file, which is ignored after marker slimming.

### How to recover a missing project marker

```bash
# Recover the marker for an exact live project label
tim bind-project --label P0062 --cwd ~/projects/tim

# Or with a session
tim bind-project --label P0062 --session <session-id>
```

This resolves the exact label in the selected database and writes `.tim-project` only
when the directory has no marker. Repeating it for the same label is idempotent. It
never replaces a different local marker; reconcile that conflict explicitly instead.

### How to read a specific entry

`tim read <id> --json` prints an entry with its children (see above). For
anything richer — edges, history, depth control — use the TIM MCP tools.
Configure your MCP client with `~/.tim/mcp.json`:

```json
{
  "mcpServers": {
    "tim": {
      "command": "npx",
      "args": ["tim-mcp"],
      "env": { "TIM_DB_PATH": "<home>/.tim/tim.db" }
    }
  }
}
```

Then call from your MCP client:
```
tim_read(id="01KV...")
tim_load_project(label="P0062")
tim_search(query="something specific")
```

### How to search

Again, search is primarily an MCP tool, but you can use `tim doctor` and
`tim stats` to discover tags and navigate the data:

```bash
# See all available tags
tim stats | jq '.topTags'

# Use the MCP tools via a configured client:
#   tim_search(query="bug fix", root="P0062")
#   tim_search(tag="#exchange", topK=10)
```

### How to write a new entry

Writing is MCP-only via `tim_write`. The CLI does not have a direct `tim write`
command (designed as an orchestration tool, not a manual editor).

### Health check before starting work

```bash
# Quick health overview
tim doctor

# Database stats
tim stats | jq '{entries: .totalEntries, edges: .totalEdges, oldest: .oldestEntry}'

# Verify safe state
tim snapshot   # backup before risky operations
```

### Session lifecycle (for automated workflows)

```bash
SESSION_ID=$(uuidgen)

# Start session
tim hook session-start --session $SESSION_ID --agent "claude" --cwd . --harness "claude-code"

# ... agent works, logging exchanges via MCP ...

# End session (triggers checkpoint + summary)
tim hook session-end --session $SESSION_ID

# Check result
tim resolve-session --session $SESSION_ID --format json
```

---

## Tips & Gotchas

### Important Gotchas

1. **`--help` is now intercepted for the core DB-opening commands.** `init`,
   `doctor`, `stats`, `import`, `export`, `record-commit`, `checkpoint`,
   `rebalance`, `snapshot`, `restore`, `root-entries`, and `statusline` print
   usage and exit before touching the database. `sync dev` still executes
   immediately.

2. **`tim sync dev` may crash** with `EADDRINUSE` if a dev server is already running
   on port 3100.

3. **`tim record-commit` writes to the DB.** It is still a mutating command, but
   `--help` now stops before the DB opens. You still need a valid project binding
   when you actually run it.

4. **`tim restore` has a 60-minute safety window.** If the DB was modified in the
   last 60 minutes, it refuses to restore unless `--force` is passed.

5. **Orphan entries in `tim doctor` are normal** — they accumulate from session
   checkpointing. 7201 orphans with 2750 entries isn't unusual.

### Environment Variables

| Variable | Used By | Description |
|----------|---------|-------------|
| `TIM_DB_PATH` | MCP & CLI | Override DB location (default: `~/.tim/tim.db`) |
| `TIM_SYNC_PASSPHRASE` | `sync push/pull` | Passphrase for sync authentication |
| `TIM_SECRET_PASSPHRASE` | `sync push/pull` | Extra passphrase for secret entry inner encryption (required to push secrets) |

### Paths & Locations

| Path | Description |
|------|-------------|
| `~/.tim/tim.db` | Main TIM database (SQLite) |
| `~/.tim/mcp.json` | MCP server config for npx tim-mcp |
| `~/.tim/sync.json` | Sync configuration |
| `~/.tim/snapshots/` | Snapshot backup location |
| `~/.tim/projects/<label>.json` | Per-project cache (created by MCP) |
| `packages/tim-cli/dist/cli.js` | CLI entry point |
| `packages/tim-mcp/dist/server.js` | MCP server entry point |

### Format Flags

Commands that support `--format`:

| Command | Formats |
|---------|---------|
| `resolve-project` | `label` (default), `json`, `directive` |
| `resolve-session` | `label`, `directive`, `json` |
| `statusline` | none (text only) |
| `export` | `hmem` (default), `text` |

### Quick Reference Card

```
Diagnostics:    tim doctor, tim stats
Navigation:     tim resolve-project, tim resolve-session
Binding:        tim bind-project
Recording:      tim record-commit
Sessions:       tim hook session-start/end, tim checkpoint, tim rebalance
Status:         tim statusline
Data Mgmt:      tim export, tim import, tim migrate
Safety:         tim snapshot, tim restore
Sync:           tim sync {connect,push,pull,owner,status,dev}
Setup:          tim init, tim setup-agent
```

---

*Generated 2026-06-17 from live TIM DB (2750 entries).*
*Commit: 4457f44 (feature/tim-update-title-fix)*
