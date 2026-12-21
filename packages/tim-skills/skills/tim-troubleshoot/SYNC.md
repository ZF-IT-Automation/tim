# TIM sync problems

Device sync is optional. It runs from the `tim sync` commands in a shell and, after writes, inside the
TIM MCP server. Steps 1 and 2 change nothing; `tim doctor` is not that strict, it opens the database for
writing and drops acknowledged queue rows older than 7 days.

1. **Audit.** `tim sync audit --json` prints one JSON object. It opens the database read-only and never
   contacts the server. Read:
   - `connection.status`: `missing` or `disconnected` → sync is not set up on this machine. That is not
     a fault: stop, setting it up (`tim sync connect`) is the human's decision. `invalid_json` or
     `invalid_config` → `~/.tim/sync.json` is damaged: report it. `configured` → go on.
   - `state.status`: `available` with `cursorUsable: true` is healthy, `missing` before the first push or
     pull is normal. `unbound`, `mismatched_db`, `mismatched_server`, `mismatched_tenant`,
     `mismatched_file`, `mismatched_protocol`, `invalid_json`, `invalid_timestamp` → the state file does
     not fit this database and connection; push and pull refuse (table below).
   - `stagingEnabled: false` → local changes are not queued for sync at all, because
     `"sync": { "staging": false }` stands in `~/.tim/config.json`. `backlog.count` then proves nothing.
   - `backlog.count` and `backlog.oldestAgeMs`: changes waiting for a push, and the age of the oldest.
   - `state.lastPushError`, `state.lastPullError`: the last failure, e.g. `NETWORK (0)`, `UNAUTHORIZED (401)`.
   - `schemaCompatible: false` → the schema step of SKILL.md comes first.
   - `state.lastPushSuccess: null` → nothing from this database was pushed yet, and the first push sends
     every entry that is not marked secret. Do section 1 of the tim-secret-audit skill before step 3.
2. **Server.** `tim sync status` contacts the server: `Server: <url> (✓ reachable)` or `(✗ unreachable)`.
3. **Passphrase.** The sync passphrase is read from env `TIM_SYNC_PASSPHRASE`, the one for secret entries
   from `TIM_SECRET_PASSPHRASE`. You never see, print or guess a passphrase and never pass one as a flag
   (`--passphrase`, `--secret-passphrase`): flags end up in the transcript. Test presence only:
   `[ -n "$TIM_SYNC_PASSPHRASE" ] && echo set`
   - It has to be set in the process that syncs: your shell for `tim sync push` and `tim sync pull`, the
     `tim` entry of the host's MCP config for the automatic sync after writes, the `tim sync owner` process.
     A server without it skips sync silently and `backlog.count` grows.
   - Missing → the human sets it there and restarts that process.
   - A push with a wrong passphrase succeeds with exit 0 and stores records no other device can decrypt;
     their pulls fail from then on. So push only in a shell where the human set the variable.
4. **Retry once.** `tim sync push`, then `tim sync pull`, and `echo $?` after each. `tim sync owner --once`
   does both. Healthy output: `Pushed N records` and `Pulled N records, M conflicts`. Conflicts are
   normal: a pulled record was not newer than the local version, which stayed.

| Output | Exit | Meaning and action |
|---|---|---|
| `Not connected. Run: tim sync connect` | 1 | Sync is not set up. Stop; the human decides. |
| `Set TIM_SYNC_PASSPHRASE or pass --passphrase` | 1 | The variable is missing in this shell: step 3. |
| `Sync state <status> cannot supply a cursor. …` | 1 | State file from another database or connection. Ask the human, then `tim sync repair`: it prints `Sync state archived at <file>` and starts with an empty cursor, so the next pull fetches everything again. |
| `Cannot sync N secret entries: set TIM_SECRET_PASSPHRASE or pass --secret-passphrase` | 1 | The other entries went through, the secret ones wait. The human sets `TIM_SECRET_PASSPHRASE`. |
| `fetch failed`, or `Pushed N records (more queued — retry push)` | 2 | Incomplete: network, deadline, rate limit or a busy lock. Retry once later; still 2 with `✗ unreachable` in step 2 → report the server URL. |
| `Unauthorized`, or `(more queued — retry push)` | 3 | The server refuses the token or the quota (`lastPushError` says which). No retry helps: report it. |
| `Fatal: Unsupported state or unable to authenticate data` | 1 | A pulled record cannot be decrypted with this passphrase: it differs here or on the device that pushed. Stop and report. |
| `Sync owner already running` | 0 | A `tim sync owner` process syncs this database. Leave it running; `tim sync push` still works. |

The exit code decides between retry (2) and report (3): push prints the same `retry push` line for both.

Leave these alone: `tim sync disconnect`, the files `sync.json`, `sync-state.json`, `*.queue.json` and the
directory `sync-locks` under `~/.tim`, and the `staging` table. A lock file left by a dead process is
cleared by the next command.

Done when `tim sync audit --json` shows `"backlog":{"count":0,…}` and `null` for `lastPushError` and
`lastPullError`. Otherwise report from the audit `dbPath`, `connection.serverUrl`, `state.status`,
`backlog.count` and both errors, each command you ran with its exit code, and what is left for the human.
