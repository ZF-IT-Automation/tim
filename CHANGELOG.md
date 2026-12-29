# Changelog

All notable changes to TIM are documented in this file.

## [Unreleased]

### Recall that shows what it knows (2026-12-28)

- **Session start lists what is recorded** — the start hook prints the titles of the project's rules, the global rules, its decisions, facts and learnings, and open bugs, newest first. The agent looks a text up with `tim_search` and a few words of the title. Secret, deleted, irrelevant, suppressed, superseded and expired entries and closed bugs are left out. The whole start text stays within 9,300 bytes, below the limits of Claude Code and Codex; `+N more` counts titles not shown.
- **The start text no longer orders `tim_load_project` first** — it offers the call for all open tasks, the last handoff and earlier sessions. The order stays where only that call binds the session (for example Hermes) and for projects without recorded titles.
- **Prompt reminders show whole entries, or say that they were cut** — a `TIM erinnert` line showed about 120 characters of an entry with no sign that the rest was missing, so agents took the fragment for the whole fact. An entry of up to 700 characters is now shown whole. A longer one shows the passage that best matches the prompt and ends in `[cut, whole entry: tim_read({ id: "<id>", include_body: true })]`. The same mark is on the prompt hook's `TIM guard` lines and on Interfaces passages. Reminders and guard lines together stay below 8,000 characters.
- **Prompt reminders skip empty sections and everything below a secret entry** — a project's untouched schema sections ("Known problems, workarounds, open issues.") are no longer recalled as memories.
- **Search takes any word** — `tim_search`, `tim_load_project({query})`, `tim_preview_briefing({query})` and `tim_resume_topic` no longer require every word of the query. Entries matching more and rarer words come first, so a plain sentence now finds the note it is about. `OR` and `prefix*` work; before, they silently returned nothing. `AND`, `"exact phrase"`, `title:word` and `tags:word` narrow a search. Anything else is searched as text and never causes a search error. Recorded chat turns come after entries and summaries, because they repeat a subject's words and would push the decision about it off the page; the task context of a briefing leaves them out.
- **`tim_resume_topic` takes a topic as 8-16 single words**, in the user's language and in English, and fills free places with up to six best-ranked sessions, marked `matches only some of the words`. They never displace a session that matches the tag or every word, and never supply the handoff note beside one. The view says how many more sessions share some of the words, and how many sessions have turns without a summary. With a Jev key, Jev still decides which of the loosely matching sessions are kept.
- **`tim_search` accepts `project` and `projectId` as `root`** — the filter was silently ignored before. `tim_remember` matches any word too, with turns last. `ftsQueryMode` on `tim_load_project` and `tim_preview_briefing` is deprecated and can be left out; `literal` still requires every word.
- **A title or query with a leading, trailing or doubled `AND`** no longer causes an error, also in the duplicate check of `tim_write`.

### Writes that did something else (2026-12-28)

- **MCP tools refuse unknown parameters** — a misspelt or invented parameter used to be dropped and the call reported success: `tim_update({id, status:"done"})` changed nothing, and `tim_move_entry({id, parentId})` moved the entry to the root. Every tool now answers with an error that names the unknown parameter, lists the valid ones and does nothing, also for fields inside `tim_write_many` entries. `metadata` stays free-form.
- **`tim_write` and `tim_write_many` refuse a `projectId` without a placement** — such entries were stored outside every project. The error shows the form to use, e.g. `where:"P0001/Decisions"`. A write that names no project at all works as before.
- **An entry can no longer be put below itself** — `tim_move_entry` under a descendant never finished and blocked the writes of every other session. It now fails with an error and changes nothing. `tim_rename_entry`, `tim_write` with an explicit id and the promotion of an idea are covered too. An entry that already sits in such a cycle can be moved out of it. Sync can still bring one in from two devices.
- **Sessions started below the project marker are recorded** — the start briefing said "bound to P0051", but the turns were dropped unless the agent called `tim_load_project`. Turn recording (Claude Code, Cursor, Codex), prompt recall and the Bash guard now find the project the way the start briefing does: the nearest `.tim-project` in the directory or above it. `.tim-ignore` still opts a directory out, and a marker in your home directory does not claim the directories below it.

### Summaries and restore (2026-12-28)

- **Failed summaries no longer count as done** — when no model in the summarizer chain answers, TIM stores nothing instead of the raw transcript, and the summarizer exits with code 2. The exchanges stay pending and are summarized once the chain works again. One batch that no model can summarize does not hold up the later ones. After a failed run TIM waits 15 minutes before it calls the chain for that session again. Sessions whose folder was deleted are summarized too; the idle sweep skipped them, and their backlog kept the outage warning on.
- **A model CLI that exits before it reads the prompt no longer kills the summarizer** — an unknown model or a missing login could break the pipe (`write EPIPE`), and the next CLI in the chain was never tried. `tim_remember` had the same gap.
- **`tim doctor`, `tim_doctor` and `tim_health` show the backlog** — how many exchanges wait after a failed summarizer run, since when, and the last error. Sessions the idle sweep gave up on are included; they used to read as fully covered.
- **Raw transcripts that older versions stored as summaries are replaced** — they no longer count as coverage, and the idle sweep summarizes those sessions again, at most three per pass. Expect extra model calls after the update if your chain was down for a while. Restart your agents and the HTTP daemon after the update: an old server process counts the same sessions as done, and the outage alert then switches back and forth.
- **`tim restore` keeps recent writes in its safety copy** — the copy made before the database is replaced (`~/.tim/snapshots/pre-restore-<ms>.db`) now includes what is still in the write-ahead log, and it is checked. If it cannot be made, for example because another program has the database locked, restore stops and changes nothing.
- **`tim restore` starts on a database with a damaged header** — every command, `tim restore` included, ended with a message that told you to run `tim restore`. All other commands and the MCP server still stop with that message.
- **`tim restore` checks the snapshot first** — a damaged one is refused before any server is stopped. A snapshot in a read-only folder is refused too, because SQLite needs a writable one: copy it first. A live database that is itself damaged is kept byte for byte next to the snapshots.

### Secret entries stay hidden (2026-12-22)

- **MCP tools no longer return the text of a secret entry** — an entry that is marked secret, or sits below one that is, comes back from `tim_read` and every other JSON tool as its id with `secret: true`. Search (also by tag), `tim_show`, project briefings, the session delta and section lists leave it out. Before, only full-text search and the CLI did. Read such an entry with `tim viewer --show-secrets`.
- **`tim export` and `tim_export` leave secret entries out** and report how many: `secret entries left out: N` in the text form, `secretOmitted` in the JSON result. A complete backup is `tim snapshot`.
- **`tim_update` with `metadata: { secret: true }` marks the whole subtree**, like `tim secret set`. Before, it marked one entry and left the ones below it in the search index and out of `tim secret list`.

### MCP revision 2026-07-28 (2026-12-21)

- **Both protocol generations on one server** — the MCP server runs on the MCP TypeScript SDK v2. A client that opens with `initialize` (any revision up to 2025-11-25) is served as before; a client that speaks revision 2026-07-28 gets `server/discover` and stateless requests. This holds for stdio and for the HTTP daemon. The installers register the stdio server, so no host needs reconfiguring.
- **HTTP daemon: `/mcp` replaces `/sse` and `/messages`** — `server.js --http` serves one stateless endpoint, `POST http://127.0.0.1:<port>/mcp`; the two old routes answer 404. Flags, environment variables and the default port 3847 are unchanged. Restart the daemon after updating: `tim viewer` now sends its tool calls and edits to `/mcp`, which a daemon still running the old build does not serve. A client you pointed at `/sse` by hand needs the new URL.
- **Tool names, descriptions and input schemas are unchanged.** A missing required parameter is reported with the same text as before. Other validation errors are worded by zod 4 and read differently.
- **Tool annotations** — `tools/list` marks 22 tools that write nothing to the database as read-only (`readOnlyHint`), the tools that delete or overwrite as destructive (`destructiveHint`), and the write tools that are safe to repeat as idempotent (`idempotentHint`). A host may use this to run read-only calls in parallel or to repeat a call after a reconnect. `tim_read` and `tim_search` are among them: the read counters they update are not counted as a write. The non-standard per-tool field `internal` is no longer sent.
- **`tools/list` may be cached for five minutes by 2026-07-28 clients** (`ttlMs: 300000`, `cacheScope: "public"`), so a change to `mcp.tools` or `remember.enabled` in `~/.tim/config.json` can take that long to show up there.

### Skills over MCP (2026-12-21)

- **The MCP server serves the eleven skills** through the MCP Skills extension (`io.modelcontextprotocol/skills`), on stdio and on `/mcp`, to 2026-07-28 and `initialize`-based clients: `skills/list` and `skills/get` with a digest per file, and every skill file as a `skill://<name>/<file>` resource. Claude Code lists them as `tim:<name>` (typed `/tim:<name>`); OpenCode loads them too. The server now advertises `resources` and `extensions` next to `tools`.
- **`skills.delivery` also sets the server side** — `"both"` (default) and `"mcp"` serve the skills, `"files"` advertises neither the extension nor resources. The server reads the value and the skill files when it starts: restart it (the HTTP daemon, or the agent for stdio) after an update, a skill file that changed on disk is refused until then. `"both"` stays the default because Claude Code loads MCP skills only from v2.1.331 on and over a 2026-07-28 connection, not in `claude -p`, not in surfaces built on the Agent SDK and not with a custom `ANTHROPIC_BASE_URL`; with `"both"`, Claude Code and OpenCode can list each skill twice, as `tim-using` and `tim:tim-using`, and `"mcp"` removes the file copies there.
- **Server `instructions`** — what TIM is, the working loop, where to look for questions about TIM itself and the skill names; unless the mode is `"files"`, also that a host listing no skills can read `skill://<name>/SKILL.md` with `resources/read`. This replaces the retired tim-explain skill.
- A missing or unreadable skills folder costs one line on stderr (`[tim-mcp] skills are not served: …`); the server starts and answers tools.
- `tim-mcp` depends on `tim-skills`.

### Skill set and installer (2026-12-21)

- **Eleven skills** — kept and rewritten: tim-continue, tim-handoff, tim-using, tim-new-project, tim-project-curate, tim-relate-projects, tim-cross-project, tim-secret-audit. New: tim-feedback, tim-learning, tim-troubleshoot. A skill is a folder, `SKILL.md` plus optional supporting files, and the folders in `packages/tim-skills/skills` are the only copy: the TypeScript mirror (`ALL_TIM_SKILLS`, `getSkill`, `listSkills`, one constant per skill) is gone, `tim-skills` exports `SKILLS_DIR` and `RETIRED_SKILLS`.
- **Ten skills retired** — dropped: tim-session-start, tim-hmem-import-audit, tim-mcp-smoke, tim-release-beta. Merged: tim-resume and tim-resume-topic into tim-continue; tim-remember into tim-using; tim-tag-inventory into tim-project-curate (`TAG-INVENTORY.md`); tim-sync-triage into tim-troubleshoot (`SYNC.md`); tim-explain into the MCP server's `instructions` text. **Run `tim update-skills` once; retired copies are removed.**
- **`tim update-skills` removes what TIM no longer ships** — every run (also `tim setup-agent --host` and tim-cli's postinstall) deletes a folder named like a retired skill from each host skill dir it handles, but only TIM's copy: a real directory whose `SKILL.md` frontmatter `name` equals the folder name. A symlink whose target exists, a folder without such a `SKILL.md` and your own skills stay. Output: `✓ <skill> → <path>` per copy, `✗ <skill> removed: <path>` per deleted folder; the `setup-agent` report carries `skills.copied`, `skills.removed` and `skills.skipped`.
- **`skills.delivery` in `~/.tim/config.json`** — `"both"` (default), `"mcp"` or `"files"`; any other value counts as `"both"`. With `"mcp"`, Claude Code and OpenCode get no skill files and TIM's copies of the current skills there are deleted under the same rule; Codex, Cursor, Hermes and Gemini CLI still get files. `"both"` and `"files"` copy to every host.
- **Skill entries that are symlinks** — a link under one of TIM's skill names whose target is gone (the target was a TIM copy that a run removed from another host) is replaced by a real folder where the host gets that skill as a file, and removed otherwise. `tim update-skills` handles Claude Code and OpenCode first, so in mode `"mcp"` a host whose skills dir or skill entries link into theirs ends up with its files. `tim setup-agent --host claude|opencode` handles that one host: a host linked into it has no TIM skills until `tim update-skills` runs.
- **The installer reads the installed `tim-skills` package** — it no longer looks for `packages/tim-skills/skills` below the current directory first, which made `tim update-skills` inside another TIM checkout or worktree install that checkout's skills.
- **The session-start directive names no skill** — the `ACTION:` line asks for `tim_load_project` and says the project is decided; "Then run the tim-session-start skill" and the hmem wording are gone. In "Meanwhile in related projects", `+N more` points to `tim_resume_topic({topic:"<topic>"})` instead of the slash command of a retired skill.
- **`tim setup-agent`** — `--dry-run` reports `would-copy` for Cursor, which the real run always did (it said `manual`), and `would-remove-copies` where `skills.delivery` leaves a host without files. `nextSteps` names `tim_doctor` and the tim-troubleshoot skill instead of the retired tim-mcp-smoke and the non-core `tim_stats`.
- **`tim project describe <label> "<text>"` with a label that matches no project is an error.** It used to take the label as part of the text and overwrite the description of the working directory's project. A first argument that is not shaped like a label (`P0001`) is still text when it names no project.
- **`tim project interfaces <P>` on a project without an Interfaces entry** prints its `No interfaces recorded …` hint on stderr, so `> file` followed by `--set-file file` no longer stores the hint as the entry.
- **`tim snapshot`, `tim restore` and `tim compact-error-log` use `dbPath` from `~/.tim/config.json`** when `TIM_DB_PATH` is not set, like every other command. They fell back to `~/.tim/tim.db` and so worked on a different file than the one TIM opens.
- **`tim doctor` leaves the Inbox `P0000` out of `Project schema:`** — it has its own layout. Once the first feedback draft or an unbound session had created it, doctor reported `P0000 Inbox — 23 missing: …` and `tim doctor --repair-schema` added the 23 project sections to it.
- `tim-skills` packs `dist/index.*` and the skill folders only, so a checkout built before this change does not ship the compiled TypeScript mirror that an incremental build leaves in `dist`.
- `tim doctor`'s schema hint says that `--repair-schema` also retitles mistitled sections; the usage text of `tim project` no longer carries private project names.

### Agent feedback nudge (2026-12-21)

- **Feedback line in Claude Code prompts** — the UserPromptSubmit hook appends one line after the `TIM erinnert` reminders: `TIM feedback check: if a TIM tool, skill, hook or briefing failed or misled you in this session, run the tim-feedback skill (it drafts a redacted report and asks the user before anything is posted to the public TIM issue tracker). Nothing went wrong: ignore this line and do not mention it.` It comes every `feedback.everyN` logged exchanges (default 30, once per count) and once per session when the context reaches `feedback.contextTokens` input tokens (default 120000: input, cache-creation and cache-read tokens of the last main-thread assistant record in the transcript). `0` turns either trigger off. With `feedback.autoPost: true` (default false) the line says to post without asking. The hook now writes its envelope when either reminders or the line exist; before, only when recall found something.
- **Who never gets it** — subagent prompts (`agent_id`), team-up workers, summarizer children, sessions without a project, prompts that are only harness blocks or command output, and installs with `hooks.promptSubmit.enabled: false`. An unreadable or changed transcript means no context nudge, never an error. What a session was already nudged for is kept in `tim-feedback-nudge-<session>.json` in the temp directory, not in TIM.
- **`P0000/Feedback` works on every install** — the first `tim_write({where: "P0000/Feedback"})` creates the Inbox and its `Feedback` section when they are missing. Nothing is created when the MCP server connects. The section has the fixed id `P0000-feedback`: devices that each create it share one row after sync, and a deleted or renamed one comes back on the next such write. A section that was moved out of the Inbox stays where it is.

### Agent feedback from P0083 (2026-12-03)

- **Out-of-date warning on state entries** — Interfaces, open tasks and open bugs carry a plain-words `warning` on `tim_read` (first field) when the project repo (`metadata.path` of the project root, no longer the MCP server's cwd) has more than 10 commits, or any commit and 14+ days, since the entry was last updated or `tim_verify`'d: `Possibly out of date: last updated <date> (<n> days ago), <c> commits in <repo> since. …`. The session-start briefing puts the same warning on the Interfaces line, and in_progress task lines get `· <c> commits since update`. Logs and decisions are dated history and never warn. `provenance_drift` changed meaning: it was the commit count since the hash stored at write time, counted in the server's cwd and never reset by an update; it is now `{commitsSince, since}` counted by time from the last update or verify. A partial update (`replace`/`append`) resets the whole entry's clock.
- **`tim_verify` is a core MCP tool** (twelve core tools) — the briefing's triage line named it, but core-only hosts could not call it. It takes one id or up to 50.
- **`tim_update` edits part of a body** — `replace: [{old, new}]` (each `old` must occur exactly once, else the call fails and nothing is written) and `append` (added after a blank line), applied inside the write transaction so two writers cannot lose each other's edit. Not combinable with `content`. A follow-up to an entry goes in `append` instead of a new entry.
- **`tim_update` with an id array** (up to 50) applies one metadata/tags/irrelevant patch to every entry, all or nothing; title, content and body edits stay single-entry.
- **Stale tasks collapse to one line** — up to 3 stale open tasks are listed oldest first under the triage line; more become `N stale open tasks (untouched since <date>), not listed. Bulk triage with the user: tim_show({what:"tasks", root, with:"stale,looks-done", limit:100}), then one call per verdict: …`. Removed: the daily rotating stale preview (briefing loop 2026-09-24, "every stale task comes up"); stale tasks are reached through the bulk listing instead. On P0083 (42 stale of 60 open) the stale part of the start directive drops from 4 lines / 731 characters to 1 line / 356 characters, and every listed call works on core-only hosts.
- **`tim_show` `with: "stale"`** — only open tasks untouched for 7+ project-work days.
- **Prompt reminders reach into the Interfaces entry** — the line of the project's Interfaces entry that best matches the prompt's specific terms is recalled as `TIM erinnert (Interfaces, updated <date>): <passage> [id]`. Before, Interfaces never ranked in the FTS top 12, long bodies were cut to their first 12 sentences, and Jev judged only the first 1,500 characters. Long bodies are now split by bullet, paragraph and line, and Jev and the excerpt see the best-matching passage.
- **`tim checkpoint` / `tim resolve-session` without `--session`** — both take the calling agent's session (`TIM_SESSION_ID`, then `CLAUDE_CODE_SESSION_ID`, both per process). The cwd session cache is a guess (another session in the same directory within the hour wins it): `checkpoint` refuses it and names the candidate, `resolve-session` reports it with `source: "guess: …"`. `checkpoint` prints one confirmation line naming session, source, project, note length and exchanges (`--json` for the old JSON output). An unknown session id is an error with exit code 1 (it was a silent no-op with exit 0), and an unbound session is an error in `resolve-session`.
- **`tim project interfaces`** prints the body alone on stdout and the id with an edit hint on stderr, so `> file` round-trips; `--set-file <file|->` reads a file or stdin (long text broke as an argv argument); a pasted header line is dropped.
- Skills tim-handoff, tim-session-start, tim-using, tim-relate-projects and tim-cross-project describe the new calls; tim-handoff no longer points at `~/.tim/claude-session`, which nothing writes.

### Removed (2026-10-09)

- **error_log compaction cron and the single-instance watchdog** — `tim-compact-error-log.sh` skipped every day (the resident `tim-mcp.service` counted as a writer), so `error_log` grew unbounded; `ErrorLogger.logError()` now trims at most two rows past the 10,000 cap per write (ring buffer, never a mass `DELETE`). `tim-single-instance-check.sh` failed every run (no user DBus under cron). TIM watchdog alerts (WAL, header, snapshot) now go to Telegram via `send-cron-telegram`; per-run logs are kept 14 days.
- **Hermes status bar** — `tim setup-hermes-statusline`, `tim statusline --format hermes`, the `cli.py` patch, `tim-hermes-statusline.sh` and doctor's "Hermes statusline" check. It patched Hermes' own source and never ran on the live install. `setup-agent --host hermes` now installs the skills and the `tim-hermes-session-cache.sh` pre_llm_call hook only. The Claude Code status line (`tim statusline`, `tim-statusline.sh`) stays.

### Caveman style for everything TIM stores (2026-10-04)

- **One rule, every writer** — `CAVEMAN_STYLE` (tim-core) goes into the batch, rollup, project-summary and compress prompts, placed next to the format part (at the top of a long prompt the model ignored it). `tim_write`/`tim_update` describe `content` with the one-line form; the tim-using, tim-handoff and tim-session-start skills say the same; a global rule in P0000/Rules reaches every briefing. Benni: briefings and entries are read by agents, almost never by people.
- **Measured** on 8 real batches (claude/haiku, 2 runs each): 9% shorter, markedly more hashes, numbers and commands per character; the 1200-character budget still caps length. New writes only — existing entries are not rewritten.

### Install and setup (2026-10-03)

- **One-command install** — `scripts/install.sh` (also `curl … | bash`) clones or fast-forwards TIM, builds it, links `tim` into `~/.local/bin`, runs `tim init` and connects every detected host (Claude Code, Codex, Cursor). Rerun to update; it repairs hook and MCP paths in place.
- **Hooks no longer need `tim` or node on PATH** — `setup-agent --host claude` wrote bare `tim hook …` commands, which exit 127 after a source install (no briefing, no capture, no recall — silently). All hosts now get quoted absolute node + `cli.js` commands. Codex/Cursor session start runs through the new `tim hook agent-session-start` instead of `bash tim-session-start.sh`, which broke on paths with spaces and needed jq.
- **Team-up workers keep the session-start briefing** — `claude-session-start` and `agent-session-start` run for `TEAMUP_WORKER=1` (read-only, as `tim-session-start.sh` always did); every other `tim hook` still no-ops for workers, and the summarizer process tree is skipped as before.
- **Reruns repair, never duplicate** — older TIM hook entries (bare `tim`, moved checkouts, an upgraded node, the checkout's own `tim-session-start.sh`, Codex `notify`) are rewritten in place per entry; other tools' hooks and matchers stay untouched.
- **`claude` as summarizer CLI** — isolated `claude -p` (no MCP servers, tools, hooks or saved session; not `--bare`, which refuses OAuth logins). Your user-level `CLAUDE.md` is still loaded into the call. `tim init` writes `[{cli: claude, model: haiku}]` when Claude Code is installed and no chain is configured; `doctor` names the same fix. A real batch prompt took ~11 s on haiku and parsed (substance line and tags).
- **`tim doctor` checks agent hooks** — every TIM hook in Claude, Codex (hooks.json and `notify`) and Cursor config is checked for files that no longer exist, a bare `tim` that is not on PATH, and a session-start script without jq; bare `tim` hooks that work today are flagged as fragile. Each finding names the `setup-agent` rerun that fixes it.
- **Sandbox release gate** — `scripts/sandbox/run.sh` installs a committed ref into a throwaway `node:22` container (source install into a path with a space; installer virgin/rerun/moved) and runs every host hook verbatim without node on PATH, plus an MCP round trip.

### Fixed (2026-10-03)

- `tim_show decisions`/`learnings` also find entries typed by `metadata.type` (the README's way); non-task entries no longer show a todo box.
- hmem import types a project's direct children as sections.
- New projects get English section descriptions; `tim_remember` parameters are described in English.
- `tim --version` and the MCP server report the package version; `tim init` says where the MCP config went and whether the database was kept or created; an unopenable database error names its path.
- Sync server: `X-Forwarded-For` is trusted only with `TIM_SYNC_TRUST_PROXY=1` (last hop), the registration limiter no longer grows without bound, the admin token is compared in constant time, and the server binds `127.0.0.1` by default (`TIM_SYNC_HOST`). See `docs/sync/self-hosting.md`.
- Dependencies: seven transitive advisories fixed by patch/minor updates, vitest 4.1.11 — `npm audit` reports 0 (#40).

### Added

- **`tim open-work`** — prints every project's open tasks, bugs and ideas as one JSON document: the read surface for outside tools (the team-up dashboard's TIM panel) so they never open the TIM database themselves. Open means a task that is not done/cancelled/closed/wontfix, a bug that is not closed, and an idea that is neither rejected nor already promoted to a task. Secret entries are left out.

### Removed

- Removed the vector index (FTS only); see docs/research/2026-09-multilingual-embeddings.md
- **`tim_read_project`** — removed from the MCP tool list. Cross-project reads use `tim_load_project(label, bind:false)`.

### Changed

- **Prompt reminders skip session summaries** — `TIM erinnert` no longer recalls `batch-summary` or `session-summary-root` entries. Their "Open: … not pushed" bullets are a past session's state and read as current open work (31% of reminders in the 2026-10-03 review; half of all reminder lines on 167 replayed real prompts were summaries). Curated entries fill the freed slots; session history stays in the briefing, `tim_resume_topic` and `tim_search`.
- **`tim_write` / `tim_update` return an ack, not the entry** — `tim_write` returns `{id, parentId, title, tags}`, `tim_update` returns `{id, title, updated}` plus the stored values of the metadata keys sent (and `tags` when patched); `warnings` stay. Echoing the full pretty-printed entry was about a third of TIM's in-context bytes per session (impact review 2026-10-03); a 900-character entry's response drops from 1,423 to ~150 bytes. `tim_read` returns the full entry.

### Changed — session-start briefing and open work (briefing loop, 2026-09-24)

- **Stale open work** — a task is stale after 7 days *of project work* (days with a logged exchange) without a touch, so a paused project does not age its backlog. A touch is a title/body/status change (`metadata.touched_at`), `tim_verify`, or new work logged under the task or pointing at it; reorders and bulk writes are not. Future clocks are capped at now; `touched_at`/`verified_at` are system-owned.
- **Nothing is hidden** — stale tasks sit under one triage instruction (done → status, still valid → `tim_verify`, obsolete only with evidence, unsure → ask the user); the preview rotates every work day so every stale task comes up; tasks that do not fit are counted; stale lines and `tim_show` lines carry the entry id.
- **Task detection** — a string id in `metadata.task` is a back-reference, not a task; legacy flags (`true`/`1`/`"true"`) map their top-level status. Converting a legacy flag to the object form carries status, priority and due over and removes the top-level copies; legacy tasks are then subject to the normal status-transition rules (e.g. `done` → `in_progress` is refused).
- **One priority scale** — `critical`=P0 > `high`=P1 > `medium`=P2 > `low`=P3 (`taskPriorityRank`), case-insensitive.
- **Merged projects** — entries in a tree retired by a project merge belong to the live merge target (chains followed).
- **Recall hook** — `TIM erinnert` no longer replays old chat turns or checkpoint echoes, and each line carries its date.
- **Session lists** — ordered by exchanges and handoffs only; multi-day sessions show `start – last`.

### Added

- **Memory quality evaluation** — bilingual, agent-authored fixtures compare no-memory, fixed-handoff and TIM against the same expected evidence and 4096-byte context budget. Reports expose misses, irrelevant evidence, costs and limitations; synthetic default runs do not claim real-model or agent-task quality. The optional real-provider path reports an explicit skip when unavailable.
- **Supersession recovery** — `tim_unlink` restores saved validity atomically and refuses conflicting edits or dependent supersession edges. Legacy edges require an explicit target-validity choice and preserve unknown source history.
- **Declared evidence and authority** — typed entry, session-sequence, Git and document sources; visibility-aware read projection; validation of caller patches without preventing unrelated edits to legacy metadata. Authority labels describe declarations, not authentication.
- **Temporal decisions** — half-open validity intervals, atomic same-project `supersedes` links, contradiction references and current/historical `asOf` retrieval. Timestamps are validated and compared as instants; historical body revisions are not reconstructed.
- **Task-aware project context** — scoped query extras, protected section selection and explicit conservative UTF-8-byte budgets for rendered MCP briefings.
- **Memory health** — observed flat/batched session coverage, pending/unknown work, embedding-index backlog and validated local sync telemetry shared across store, MCP and CLI diagnostics. Computing these diagnostics neither starts models nor contacts sync servers.
- **Independent semantic retrieval** — scoped vector candidates and hybrid union, injectable embedding providers, fingerprint-based freshness and compare-and-set background indexing. `searchWithSemantics()` returns entries and diagnostics together safely under concurrent requests; `lastSearchSemantic` is deprecated for concurrent consumers. MCP search retains its FTS default.

- **Topic recall** — past work is retrieved by topic instead of injected by recency.
  - The summarizer prompt now carries the tags the project has actually reused, frequency-ordered, with the instruction to reuse a fitting one verbatim before inventing a new one (`TimStore.projectTagVocabulary`, `UnsummarizedBatch.vocabulary`). A failed lookup leaves the prompt unchanged.
  - `aggregateSessionTags` uses a batch-count dependent bar — every content tag up to two batches, twice-seen from three on — so short sessions stop losing their topics.
  - `tim_search` accepts `tag` without `query`: a tag lookup returning everything carrying it, oldest first. With both, the tag stays a filter on the ranked results.
  - New MCP tool `tim_resume_topic(topic)` and skill `/tim-resume-topic`: batch summaries across the matching sessions in chronological order, the tasks/bugs/ideas on the same topic, and — from the newest matched session only — its handoff note and uncovered raw turns. A newest session without a note says so; it never falls back to an older one.
  - New skill `/tim-continue` renders the previous session's briefing on demand via `tim_preview_briefing`.

- **`sync.staging`** — a config switch that stops the sync outbox from being written on a machine that does not sync. Every local change stages a full snapshot of the entry, and staging rows only leave the table once a push acks them, so without a configured server the outbox grows by the payload of every write and nothing ever collects it: measured on 2026-08-12, `staging` held 10.7 MB against 4.8 MB of entry text in the entire database, 9.3 MB of it added by a single day of bulk re-tagging. Setting `sync.staging: false` suppresses the outbox inserts with a `BEFORE INSERT ... WHEN new.acked = 0` trigger rather than a check at each of the thirteen call sites across four packages; inbound records applied by a pull carry `acked = 1` and pass through untouched. Two consequences while it is off: `getStagingCursor()` (`MAX(rowid)`, read only by `tim_sync status`) reports 0, and turning staging back on stages only changes made from then on — everything already stored needs a one-time full mirror to reach the server.

- **`TimStore.purgeStaging(vacuum?)`** — drops the whole outbox, unacked rows included, and optionally reclaims the pages. `gcStaging` only ever collects what a push already acknowledged, which is the right rule while a server exists and no rule at all while none does. Correct only when the outbox has no destination: sync was never configured, or the database is about to be mirrored to a fresh server in one pass, which makes a per-change history pointless. `VACUUM` needs the database to itself and throws SQLITE_BUSY with another connection open, in which case the rows are still gone but the file keeps its size.

- **`.tim-ignore`** — a directory holding this file belongs to no project, and the marker walk-up stops there instead of inheriting a binding from a parent. For unattended runners (cronjobs under `$HOME`, benchmark repos) whose sessions are harness noise rather than project history.

### Changed

- **Tags name subjects, not activities.** The summarizer asked for "3-5 content hashtags" and said nothing about what a tag is; on a batch about one subject that forces padding, and padding is where one-off tags come from — 407 of the 509 distinct tags on batch summaries were used exactly once. It now asks for 1-3, requires at least one to name a feature, subsystem or subject that could have its own file or spec, and rules out containers and the project's own name. Activity is a closed list of four words (`#design #implementation #debugging #review`), at most one, because free-form activity words are where the drift actually lived: `#bugfix`, `#bugfixing`, `#bug-fixing` and `#codefix` all coexist in one project, as do seven spellings of managing skills.
- **The vocabulary hint no longer recommends bookkeeping.** `projectTagVocabulary` excludes the machine-stamped commit tags (`#commit` alone carries 229 entries in P0063 and headed the frequency-ordered list the prompt tells the model to prefer), and the summarizer path takes only tags used at least twice. The unfiltered histogram stays available to callers measuring drift.

- **The session briefing falls back to the batch summaries.** Its source cascade was the rollup on the Summary root, then the newest checkpoint's text, then the root's body — and if all three were empty it went to the raw turns, which are only the turns no summary covers. Measured across the 312 sessions that have batch summaries: 21 have no rollup, 13 of those have no usable checkpoint either, and for all 13 the raw tail is empty as well, because every exchange is already covered by a batch summary. Those 13 briefed completely empty while carrying up to 3010 characters of batch summaries that nothing ever read. The cascade now ends at the batch summaries, in the order they happened.

- **Topic recall renders one block per session, not per batch.** A batch is an artifact of the summarizing cadence — nobody worked "in batch 3" — and rendering batches separately reprinted a session's intermediate states as if each were its conclusion. Measured on the live view for "tim-viewer": one session contributed three batches, the third of which says outright that the earlier decisions are superseded, while the two superseded ones were rendered above it with equal authority. A reader who stops early reads decisions that were overturned in the same session. Each session now contributes its Summary root's rollup, which is written across all of that session's batches and has therefore already resolved the supersession; a Summary root is consequently a first-class hit rather than a footnote, since it carries the session's aggregated tags and matches topics its individual batches never spell out. The sessions whose Summary root is empty fall back to their matching batch summaries — 21 of 312 after the backfill — and the session line says which of the two it is showing. Measured: "tim-viewer" 9487 → 6276 characters, "summarizer" 19167 → 10485.

- **A session rollup no longer reads its batch summaries unbounded.** `buildSessionRollupPrompt` concatenated them raw; the worst of the 312 sessions that have batch summaries fed 52,617 characters into the model, on a path that runs at every session end. Each batch now gets an equal share of `ROLLUP_INPUT_MAX_CHARS` (20000) rather than the early batches being dropped to fit — a rollup accounts for the whole session, and the later batches assume the earlier ones.

- **Batch summaries have a length budget.** The prompt asked for themes, decisions and open items and said nothing about length, so the summaries drifted with the model: across the 445 in the live database the median is 915 characters, the top decile passes 2715 and the longest is 4953. Length only became a cost once summaries were read in bulk — a topic recall renders ten at once, and one call spent 33k characters. `BATCH_SUMMARY_MAX_CHARS` (1200) now goes into the prompt, together with what to sacrifice first: prose and detail, never a decision or an open item, since a model asked only to be shorter drops the structured tail that the next session actually reads. Readers cut at `BATCH_SUMMARY_RENDER_CHARS`, 20% above the budget, so a summary that obeyed the limit is never truncated; the cut falls on a line boundary, drops a heading it would otherwise leave empty, and names the `tim_read` that shows the rest.

- **`tim_resume_topic` takes a topic, not a tag.** Retrieval by tag alone required the caller to already know the name someone coined, and measured against the live database that is exactly what nobody knows: the viewer work is tagged `#tim-inspector`, so `#tim-viewer` returned nothing while full text found the same batch summaries by their bodies. It now searches the tag scan and FTS together and unions the results — the tag scan is exhaustive where the ranked search truncates, so neither replaces the other. Three details the union needed: raw exchanges are excluded in SQL rather than filtered afterwards, or `LIMIT` returns a page of untagged user turns instead of summaries; a hyphenated topic is split into its words, because FTS5 reads a quoted `"sync-server"` as an adjacent phrase and matched no batch summary in P0063 at all; and output is capped to the newest sessions (`limit`, default 10) but still rendered oldest first, with a line naming how many of how many were shown.

- **The automatic session start no longer injects past work.** `collectDirectiveBriefing` takes `includePastWork`: the two start-hook callers pass `false`, so a fresh session gets the project header, open work and the binding instruction; `tim_preview_briefing` passes `true`. The previous session used to be chosen by recency alone, which made it noise in every session about something else. Use `/tim-continue` for the last session, `/tim-resume-topic` for a subject.

- **`tim-hooks` spawn shims** — `buildSummarizerCommand` and `buildProjectSummaryCommand` now throw
  with a migration message instead of returning JSON that looked like a shell command. Use
  `buildSummarizerSpawnRequest` / `buildProjectSummarySpawnRequest` with `spawnSummarizer`.
- **`TimStore.read` tombstones** — with `showIrrelevant: true`, soft/hard-deleted rows are returned
  for inspection; default reads still return `null`.

### Fixed

- **No DDL on store open** — opening a store rewrote all FTS/staging triggers every time (DROP + CREATE), so each hook call bumped the schema cookie and invalidated other connections' prepared statements; the live cookie passed 557,000 and the DB header watchdog reported corruption every 15 minutes. Triggers are now rewritten only when missing or different, and the acked-staging cleanup takes the write lock only when there is something to delete. The DB header watchdog (now versioned in `scripts/cron/`) drops its schema-cookie ceiling — the cookie stays high and a restore resets it — and keeps the db_size/freelist checks that caught the June corruption.
- **Search status filter** — `tim_search` `status` now uses search-specific resolution
  (`resolveEntrySearchStatus`), not task-list display defaults. Plain notes without
  task/bug metadata no longer match `status:'todo'`; bug vocabulary (`fixed`,
  `documented`, `open`, …) is preserved for filtering. SQL and JS agree; filtering
  stays before candidate limits.
- **`tim_search` `root: 'all'`** — cross-project search no longer resolves `'all'` as a
  project name. `root: 'all'` and `root: ''` search every project; tag-only lookup shares
  the same rule.
- **Project-label prepend** — direct project hits from a label query now pass every
  supplied filter (scope, type, tag, status) before merging ahead of ranked results.
- **Uppercase AND queries** — unquoted uppercase `AND` in user FTS queries again means
  intersection (`foo AND bar`); lowercase `and`/`or` stay literal. OR/NOT/NEAR are not
  promoted to boolean operators in literal mode; use `or-terms` mode for generated prompt
  OR-chains.

### Changed

- **`tim_search` default `searchType`** — the MCP schema declares `'fts'` as the default
  and the handler now forwards it. Before #32 the handler ignored `searchType`, so store
  search defaulted to `'hybrid'`. This was an implementation/schema mismatch; MCP callers
  now get FTS-only ranking unless they pass `searchType: 'hybrid'` or `'vector'` explicitly.

- **Sync push secret boundary** — push and auto-push now treat inherited secret ancestry the same as
  `metadata.secret` on the row itself (`isSecret` walks parents). Retroactive marking of a parent as
  secret blocks future pushes of existing children, but cannot retract content already synced under the
  sync passphrase alone. Edge rows (ids and relation types only) still push without the secret
  passphrase.
- **Auto-push cooldown after partial secret block** — when non-secret rows push successfully but secret
  rows remain blocked, `autoPush` arms the 30 s cooldown and reports `partial-blocked` with the pushed
  count instead of retrying a full cycle on every MCP write.
- **`tim_health` counts live entries only** — `totalEntries` and broken-link detection exclude
  tombstone placeholder rows retained for replication history; only edges whose endpoint row is truly
  missing count as broken.
- **Session coverage gaps** — `deriveSessionCoverage` reports uncovered exchanges below a summary's
  `seq_from` and when summary ranges are invalid (`seq_from > seq_to`), not only the tail above
  `seq_to`.
- **Section read `depth: 1`** — `tim_read` with default `includeChildren` now returns `children: []`
  instead of omitting the key; usage telemetry records all descendant ids actually returned in nested
  reads.
- **Summarizer supervisor timeout** — the SIGKILL escalation timer is cleared when the child exits,
  avoiding pid-reuse kills of unrelated process groups.

- **Structural counts are taken by kind, not by tag.** A batch summary carries `#session-summary` as well as `#batch-summary`, so `searchByTag('#session-summary')` returns the session roots and their batches together. Several figures in this changelog and in the code comments around the summarizer were first measured that way and were inflated: 984 Summary roots where there are 385, 553 batch summaries where there are 445, 336 sessions with batch summaries where there are 312. The numbers above are the corrected ones, taken with `getByMetadataKind`. Nothing shipped was wrong — the 13 empty briefings and the one poisoned rollup are both confirmed by the clean measurement — but the denominators were.

- **The test suite no longer reads the developer's own TIM config.** `TimStore` and the hooks take their defaults from `~/.tim/config.json`, so the suite inherited whatever the machine it ran on had configured — setting `sync.staging: false` locally made 30 tests across 9 files fail, all of them asserting that a write leaves an outbox record. A setup file now points `HOME` at an empty directory (with `.tim` created, which every installed machine has) for the duration of the run. This replaces the `env HOME=$(mktemp -d)` prefix the test command carried by hand: the isolation belongs to the suite, not to whoever remembers to type it.

- **Both catch-up sweeps see every session.** `showAllUnsummarized` and `showUntagged` scanned `getByMetadataKind(KIND_SESSION, 100)`. The cap was invisible below a hundred sessions and silently blinded both once past it: at 377 sessions they could not see 277, including every session that had logged five or more exchanges and never been summarized.

- **The summarizer no longer logs its own prompts back into TIM.** Its process tree is marked with `TIM_SUMMARIZER=1`, and the hook entry points (`tim hook <sub>`, the start directive) no-op under that flag — the agent CLI the summarizer runs is otherwise a hook-registered session of its own, so its prompt was stored as a user exchange and fed the next summarizer run.

## [0.1.0-beta.1] — 2026-07-19

### Changed

- **Marker v3 (binding-only)** — `.tim-project` is now `{version, project}` only. Session id and counters live in the store (`resolveCurrentSession`, `deriveCounters`). Summarizer lock moved to `.tim/summarizer.lock`.
- **`tim bind-project`** — backfills `metadata.path` when absent and seeds per-device `project-path` inventory rows.
- **`tim doctor --bind`** — binding health report; opt-in flag binds only `unbound` findings via `recoverProjectBinding`.
- **hmem migration** — closes with per-project binding-state report; runbook/skills require bind-before-done (never hand-write markers).

## [0.1.0-beta.0] — 2026-07-19

First public beta. GitHub repo is public; npm packages publish under the `beta` dist-tag (`npm install tim-cli@beta`). Expect breaking changes.

### Added

- **Idea lifecycle & coding tasks** — ideas track `metadata.idea.status` with in-place promote to task when status → `planned`. Coding tasks add `subtype`, `commits`, `changes_pending` status, and `needs_review` filter on `getTasks` / `tim_show`.
- **Append-only task status history** — `metadata.task.history` is an append-only event log (ISO `at`, optional `by`/`note`); `metadata.task.status` caches the last entry. Coding `done` requires prior `reviewed` in history; `commits` and `pushed` status are required only when `metadata.task.vcs === 'git'` (worktree detection, not "git installed"). Replaces boolean `reviewed` gate.
- **Cross-tool session resumption (`/tim-resume`)** — `tim-store`: `resolveSessionAlias`, `SessionManager.resumeSession`, `listResumableSessions`, alias-transparent session APIs (`logExchange`, `showUnsummarized`, etc. resolve harness ids). `tim-mcp`: new tools `tim_resume_list`, `tim_session_resume`. `tim-skills`: new skill `tim-resume`.
- **Hybrid search** — `entry_vectors` table (migration v10, device-local), fastembed-based embedding hook (`tim-hooks`), three-signal re-rank in `search()` (FTS5 + cosine similarity + graph/usage/staleness boost). `TIM_EMBEDDING_DISABLED=1` disables entirely.
- **Summary-first reads** — `tim_read` returns `summary` by default (500 chars or `metadata.summary`); full content only with `include_body=true`.
- **Retrieval benchmark harness** — `runBenchmark()` with precision@3, recall@5, MRR; golden query suite in test.
- **`tim_load_project(bind:false)`** — read a project without binding the session; the canonical replacement for cross-project lookups previously done via `tim_read_project`. Also adds `sessionId` to `tim_load_project` (was already on the zod schema, now visible in ListTools).
- **`errorResult` helper** — every failure path in the MCP handler returns `isError:true` with a helpful text payload (e.g. `"Entry not found: NOPE-000"`, `"Project not found: P9999"`). Replaces the old `"null"` text returns and the silent text-only failure paths that broke JSON clients.
- **`Entry.updatedAt`** — top-level field on read/write responses; mirrors DB `updated_at` (bumps on content edits and on `tim_verify`).
- **`tim_verify`** — re-confirm entries as still valid without editing content; stamps `metadata.verified_at`, bumps `updated_at`, stages sync upsert.
- **Memory trust annotations on `tim_read`** — non-schema entries may include `stale` (`lastVerified`, `daysSince`) and/or `provenance_drift` (`commitsSince`) when age or git drift exceeds thresholds.
- **`HealthReport.staleEntries`** — count of unverified knowledge entries older than `TIM_STALE_DAYS` (default 90); surfaced in `tim_health` issues list.
- **Git commit provenance on `tim_write`** — best-effort `metadata.provenance` (`commit`, `branch`, `captured_at`) from agent cwd; set `TIM_PROVENANCE=0` to disable.
- **Write-time dedup on `tim_write`** — refuses near-duplicate knowledge titles (Jaccard ≥ 0.6, project-scoped when parent set) with `duplicate_suspected` + candidate list; `force:true` bypasses; `TIM_DEDUP_CHECK=0` disables; schema kinds exempt.
- **`SCHEMA_KINDS` moved to `tim-core`** — shared set of structural entry kinds (sessions, sections, tasks, …); exempt from staleness annotations and provenance capture.
- **Retrieval usage-feedback loop** — device-local `entry_usage` table records reads (`tim_read`, `tim_search`) and references (`tim_update`, `tim_link`, id cited in same-session `tim_write`); `search()` re-ranks with `position − 2·log2(1 + referenced)`; `TIM_USAGE_RANKING=0` disables the re-rank. The table is deliberately excluded from staging/sync/export (privacy — usage is a per-device relevance signal, not shared knowledge).
- **`tim_guard`** — pre-action check against negative memory (`kind` error/learning or `#error`/`#learning` tags); returns warnings with entry ids or `status: clear`.
- **`tim_delta`** — project diff since previous session (`created`/`updated`/`deleted`), default baseline = previous session `updatedAt`, 7-day fallback, 500-row cap; supplement to `tim_load_project`, not a replacement.

### Changed

- **Task status resolution (`tim_show`, project briefing badges)** — both renderers now share `resolveEntryTaskStatus()` and read only `metadata.task.status`. Legacy top-level `metadata.status` on task entries is ignored; entries with `{ task: true, status: 'done' }` appear as `[todo]` until migrated to `{ task: { status: 'done' } }`.
- **ListTools inputSchemas** — now derived from zod via `zod-to-json-schema`. Param descriptions ported verbatim; previously-invisible zod params (`tim_write.title`, `tim_session_start.tool`/`model`/`taskSummary`, `tim_move_entry.order`) are now visible.
- **`tim_read_project`** — description marked `[DEPRECATED — use tim_load_project with bind:false]`; handler unchanged for backward compatibility (still works as alias).

### Fixed

- **`.tim-project` in shared directories** — hooks never trust or write markers under `os.tmpdir()` or the filesystem root (cron cwd=`/tmp` was poisoning every walk-up under `/tmp`).
- **`tim_load_project(bind:false)` marker mutation** — marker sync runs only on binding loads; read-only loads leave existing markers byte-identical and create none when absent.
- **MCP test marker hygiene** — child servers use an isolated temp cwd so the suite no longer rewrites the repo checkout (or live `/tmp`) `.tim-project`.
- **Idea-promote / coding-task follow-ups** — vcs auto-detection before `pushed` gate; memoized caller project path; promote on metadata object (no write-path JSON roundtrip); shared Tasks retarget helper; `createProject` skips idea-promote; order recompute after promote retarget.
- **Usage ranking on label paths** — `tim_update`/`tim_link` now pass the store-resolved entry id to `markReferenced`, so usage feedback works when callers use hmem-style labels (e.g. `L0042`) instead of composite ids.
- **`tim_guard` German queries** — `searchFailures` splits action text on Unicode-aware word boundaries so umlauts (ü/ö/ä/ß) are not stripped before FTS lookup.
- **`tim_update` metadata** — partial metadata patches preserve system-managed fields (`verified_at`, `provenance`) and deep-merge `metadata.task` instead of replacing the whole object.
- **`tim_read` not-found paths** — used to return `JSON.stringify(null)` (text `"null"` without `isError:true`), which broke clients that grepped the response for content. Now returns `isError:true` with `"Entry not found: <id>"`.
- **`tim_load_project` / `tim_read_project` failure paths** — ambiguous alias, project not found, and load-gate rejection now return `isError:true`. Previously only `tim_load_project` ambiguous path returned `isError:true`; the others returned silent text-only responses.
- **`tim_sync` / `tim_lease` / `tim_import` failure paths** — sync-not-configured, sync-action-not-implemented, agent-not-registered, missing-grant-or-revoke, source-not-found now return `isError:true` instead of silent text.

### Deprecated

- **`tim_read_project`** — superseded by `tim_load_project(label, bind:false)`. Will be removed in a future release.

### Removed

- **`tim_rename_title`** — outright removal (breaking). Use `tim_update(id, title)` for title-only edits. The handler was a thin wrapper over `s.update(id, { title })` so all clients have a drop-in replacement.
- **`tim_tasks`** — outright removal (breaking). Use `tim_show(what="tasks", with="open,done,...")` for the same overview; status filtering moves from `status=` to `with=`.

### Changed

- **`tim_tasks`** — description marked `[DEPRECATED — use tim_show what='tasks']`; handler unchanged for backward compatibility.
