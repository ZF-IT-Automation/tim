# TIM capabilities and boundaries

Status: public beta. This page describes the current product, not a historical vision. See the [README](../README.md) for setup and comparisons, the [CLI reference](tim-cli-reference.md) for commands, and [GitHub Issues](https://github.com/ZF-IT-Automation/tim/issues) for implementation status.

## What TIM is for

TIM provides a persistent, local-first memory service for agents working across sessions and projects. Its main value is continuity: recover the decisions, constraints, failures and unfinished work behind a codebase instead of reconstructing them from scratch.

SQLite is the local system of record. MCP exposes agent-facing tools. The CLI provides setup, diagnostics, import/export and recovery. Hooks capture exchanges where the host integration supports them. A separately configured model chain produces summaries.

## Implemented feature groups

| Group | Capabilities | Practical boundary |
|---|---|---|
| Project knowledge | Project roots, structured sections, explicit binding, labels and aliases; rules, decisions and codebase notes. | Structure helps organization; it does not verify the truth of a note. |
| Work tracking | Tasks, nested status/priority metadata, bugs, ideas, ordering and commit links. Recurring reports share `metadata.series`; briefings show only the newest (`metadata.series_keep`, default 1). | This is memory around work, not a replacement for a team's issue tracker. |
| Sessions | Exchange logging, batch summaries, rollups, checkpoints, handoff, session resume and topic recall. | Automatic capture depends on host hooks. Summarizer availability and quality depend on the configured chain. |
| Briefing | Project loading, section/depth controls, summary-first reads, task-scoped query context, protected section shares and explicitly bounded preview/load text. | UTF-8 byte budgets are conservative estimates, not exact model token counts. See [briefing contracts](task-aware-briefing.md) for default/legacy behavior and tiny-budget limits. |
| Retrieval | SQLite FTS5, scoped search (`root`, `type`, `tag`, `status` before limits) and associative recall through a CLI model chain. | `tim_search`, the `query` of `tim_load_project` / `tim_preview_briefing` and `tim_resume_topic` match any word and rank by bm25; uppercase `AND` / `OR`, `"phrase"`, `word*`, `title:x` and `tags:x` work, everything else is literal. Whole words, no stemming, no synonyms. Generated prompt recall uses `or-terms` mode; the duplicate check requires every word. |
| Relationships | Explicit edges and tracing, including relationships between decisions, tasks and commits. | An edge records an assertion, not proof of causality. |
| Trust signals | Verification timestamps, staleness, best-effort Git provenance and typed declared entry/session/Git/document evidence. | [Evidence authority](memory-evidence.md) is a caller declaration, not authentication or fact verification. Source availability is not proof of truth. |
| Temporal decisions | Explicit validity intervals, same-project supersession, current/historical search and visible contradiction references. | [Temporal memory](temporal-memory.md) filters recorded intervals; it does not reconstruct every past body revision or resolve contradictory claims automatically. |
| Negative memory | Guard lookup for recorded failures/learnings, suppression and reversible irrelevant flags. | A clear guard result means no matching recorded warning, not permission to proceed. |
| Agent feedback | In Claude Code, a prompt line asks the agent to report a TIM tool, skill, hook or briefing that failed or misled it: every 30 logged exchanges and once per session at 120,000 context tokens (`feedback.everyN`, `feedback.contextTokens`). Drafts go to `P0000/Feedback`; the first write there creates the section, and a deleted or renamed one comes back on the next such write. | The line only asks. Nothing is posted to the public issue tracker without the user's yes unless `feedback.autoPost` is set. Other hosts get no nudge. |
| Skills | Eleven task guides: `tim-using`, `tim-continue`, `tim-handoff`, `tim-new-project`, `tim-project-curate`, `tim-relate-projects`, `tim-cross-project`, `tim-secret-audit`, `tim-learning`, `tim-feedback`, `tim-troubleshoot`. `tim update-skills` copies them into host skill directories and removes TIM's copies of retired ones, and the MCP server serves them through the Skills extension; see [Skill delivery](#skill-delivery). | A skill is guidance; the host decides when it loads, and the agent whether it follows. |
| Curation | Duplicate discovery, structural inspection, import audit, moves, tags and bulk operations. | Preview and back up before material restructuring. |
| Operations | Doctor, observed summary coverage, unknown/pending states, local sync telemetry, error statistics, viewer, snapshots and restore. | [Memory health](memory-health.md) does not contact sync servers. Database-opening migrations are a separate boundary. Verify recovery on an isolated copy; temporary snapshot storage is not durable backup. |
| Portability | hmem import/export and optional encrypted device sync. | Export policy and encryption are separate concerns; inspect secret-marked subtrees before sharing. |

## Storage and privacy

The local store and FTS retrieval do not require a hosted TIM account. Raw recorded exchanges remain available alongside derived summaries; summaries are lossy and should not replace source inspection.

Optional operations have different data flows:

- A configured summarizer or associative-recall CLI can send memory to its model provider.
- Sync sends encrypted envelopes to the configured service. The ordinary sync key and the additional secret passphrase represent distinct boundaries.
- Usage feedback is device-local ranking telemetry; it is not evidence that users on another device found an entry useful.

Secret-boundary enforcement and replicated delete ordering include reviewed corrections in [#28](https://github.com/ZF-IT-Automation/tim/issues/28) and [#27](https://github.com/ZF-IT-Automation/tim/issues/27). Final integration/publication status is tracked in the [implementation status](plans/2026-09-09-memory-program/IMPLEMENTATION-STATUS.md). Do not infer production readiness from the existence of an encryption feature.

## Public surfaces

Use MCP tools for project binding, reads/search, writes/updates, sessions, relationships and curation. Use the CLI for installation, host setup, operational diagnostics and recovery. Tool schemas and command help are the authoritative parameter reference; this page deliberately avoids a hard-coded tool count.

MCP clients list twelve core tools by default. `TIM_MCP_TOOLS=all`, or `"mcp": { "tools": "all" }` in `~/.tim/config.json`, lists every registered tool. A call to a tool that is not listed still runs.

Common entry points:

- `tim_load_project`: bind and load project context; use `bind:false` for a non-binding lookup.
- `tim_search`, `tim_read`, `tim_remember`: find candidates, inspect entries, or request associative recall.
- `tim_write`, `tim_update`, `tim_write_many`: record durable knowledge and maintain existing entries.
- `tim_resume_list`, `tim_session_resume`, `tim_resume_topic`: recover previous work.
- `tim_guard`, `tim_verify`, `tim_health`: surface known risks and maintain memory quality.

Connect through supported host setup for Claude Code, Codex, Cursor or Hermes, or configure an MCP client manually. An MCP connection alone does not install capture hooks.

The server's `instructions` tell the agent what TIM is, the working loop (bind a project, search and read before asking the human, record decisions, tasks and learnings as you go) and the names of the skills.

### Skill delivery

The eleven skills reach an agent as files in the host's skill directory and from the MCP server through the MCP Skills extension (`io.modelcontextprotocol/skills`): `skills/list` with a digest per file, every file readable as `skill://<name>/<file>` through `resources/read`, for 2026-07-28 and `initialize`-based clients alike. `skills.delivery` in `~/.tim/config.json` picks:

| Value | MCP server | Skill files |
|---|---|---|
| `"both"` (default) | Serves the skills. | On every host. |
| `"mcp"` | Serves the skills. | None on Claude Code and OpenCode, and TIM's copies there are deleted; on every other host. |
| `"files"` | Advertises neither the extension nor resources. | On every host. |

Any other value counts as `"both"`. The server reads the value and the skill files at start; a skill file that changes on disk later is refused until the server restarts.

- Claude Code lists an MCP skill as `tim:<name>` (typed `/tim:<name>`; `tim` is the name the server is registered under) and a file copy as `<name>`. With `"both"`, Claude Code and OpenCode can list each skill under both names.
- `"both"` is the default because of what MCP delivery does not reach: Claude Code needs v2.1.331 or newer and a 2026-07-28 connection, does not load MCP skills in `claude -p`, in surfaces built on the Agent SDK or with a custom `ANTHROPIC_BASE_URL`, and asks once per skill version before the model may load one on its own.
- Codex, Cursor, Hermes and Gemini CLI get files only. A host without skill support can still read `skill://<name>/SKILL.md`; the `instructions` say so unless the mode is `"files"`.
- A missing or unreadable skills folder costs one line on stderr; the server starts and answers tools without skills.

## Architecture

| Package | Responsibility |
|---|---|
| `tim-core` | Shared types, configuration and foundational contracts. |
| `tim-store` | SQLite persistence, retrieval and project/session operations. |
| `tim-mcp` | Agent-facing protocol and presentation. |
| `tim-cli` | Setup and operational commands. |
| `tim-hooks` | Host lifecycle integration and background trigger logic. |
| `tim-summarizer` | Summary processing and configured worker chains. |
| `tim-sync-client` | Client-side sync, encryption and retry handling. |
| `tim-sync-server` | Optional sync service. |
| `tim-migrate` | Import/export and migration workflows. |
| `tim-skills` | The eleven skill folders (`SKILL.md` plus supporting files) and their path; `tim update-skills` copies them to agent hosts and `tim-mcp` serves them. |
| `tim-quality-benchmark` | Development-only bilingual fixture evaluation using the store and MCP presentation paths. |

## Verification and current improvement program

Tests, build checks and type checking are useful evidence, not proof of summary quality, disaster recovery or deployment safety. Run verification in an isolated checkout: `npm test`, `npm run lint`, and `npm run test:build-pipeline`. Installation and the build-pipeline test clean generated output; do not run them against a live installation.

The [September 2026 improvement program](plans/2026-09-09-memory-program/README.md) tracks correctness fixes, evidence sources and authority, temporal validity, task-aware briefing, coverage diagnostics and bilingual retrieval evaluation. Features in that plan are not implied to be shipped by their inclusion here. A synthetic retrieval benchmark measures retrieval behavior, not real-world agent task success.

Run `npm run benchmark:memory-quality` after building an isolated checkout. The [benchmark contract](memory-quality-benchmark.md) describes the shared context budget, observed evidence scoring, synthetic provider and optional real-provider mode. Known dependency advisories remain a separate [upgrade follow-up](https://github.com/ZF-IT-Automation/tim/issues/40).

For migration, follow the [hmem runbook](hmem-to-tim-migration.md). For safe operational commands, consult the [CLI reference](tim-cli-reference.md). Historical design documents and old test counts are not a current capability contract.
