# Task-aware bounded project briefings

GitHub [#34](https://github.com/ZF-IT-Automation/tim/issues/34). This document describes the additive MCP interfaces and how rendered briefing output is bounded. Token counts here are **approximate** — TIM uses a conservative UTF-8-byte heuristic, not an exact model tokenizer.

## Surfaces

Both tools accept the same optional parameters:

| Parameter | Type | Default | Notes |
|-----------|------|---------|-------|
| `tokenBudget` | integer 1–64000 | **12288** (12 KB) when omitted | Bounds the **rendered MCP text** for `tim_load_project` and `tim_preview_briefing` |
| `query` | string | none | Adds project-scoped task context extras; any word may match, best match first |
| `ftsQueryMode` | `literal` \| `or-terms` \| `ranked` | `ranked` | Deprecated, leave out. `literal` requires every word of `query` |

`tim_preview_briefing` still accepts deprecated `maxTokens` as an alias for `tokenBudget` (including historical `maxTokens: 0` to omit directive briefing content).

### `tim_load_project`

- Default rendered brief is bounded to **12 KB** (`briefing.maxTokens`, default 12288).
- With a briefing context (normal bind/load path), **Tasks** and **Overview** appear as index lines in the Sections block; their bodies are omitted because the **Now** block and Overview preview carry the essentials. Other sections render bodies under their headings.
- Explicit `sections: ["Tasks"]` (or any named section) always renders that section's body even in load mode.
- `budget` (existing) still limits how many child entries `loadProject` reads from the store; it is independent of `tokenBudget`.

Cross-project lookup is `tim_load_project` with `bind: false`. That call uses the same load layout and the same default **12 KB** budget, and it does not bind the session. The former `tim_read_project` tool (read-mode section bodies) is no longer registered.

### `tim_preview_briefing`

- Uses the same `tokenBudget` validation and default as load.
- Uses the same block priority selection and whole-response bounding as load (directive, briefing, query extras).
- Does **not** bind the session or write markers — preview remains read-only.

## Session-start hook budget

The text a session-start hook prints holds, in this order: the bound project; the title index; open work, warnings and related projects; and when to call `tim_load_project`. Its size is **not** controlled by `briefing.maxTokens` in config — that key bounds MCP project brief output only.

- **Title index**: the titles of the recorded entries, newest first, grouped as Rules, Global rules (`P0000/Rules`), Decisions, Facts and learnings (`Usage` and `Learnings`) and Open bugs. The agent looks the text up with `tim_search`. Left out: secret, deleted, irrelevant, suppressed, superseded (by link or by a title starting with `[superseded`) and expired entries, closed bugs, section placeholders.
- **Limit**: the whole text stays within 9,300 UTF-8 bytes (Claude Code cuts a hook text at 10,000 characters, Codex at about 10,000 bytes). Open work gets at most 1024 units (~4 KB), the index the rest, in equal shares per group; what a short group leaves goes to the others. Titles are whole (cut with `…` after 140 characters), and `+N more` counts what is missing in a group.
- **Loading the brief** is an offer: the turn-end hook records and binds the session without the call. The text keeps the order `ACTION: call tim_load_project` where only the call binds the session: a start where the turn-end hook finds no marker, Hermes, and `tim resolve-project --format directive`, which does not know its host. A project without recorded titles gets the order too.

## Priority and budgeting

Rendered output is assembled as priority-ordered blocks, then packed into `tokenBudget`:

1. **Header** — project label, meta, description, project summary (head-clamped when long)
2. **Now** — handoff note + top open tasks (load only, protected from trimming)
3. **Active rules** — Rules section content
4. **Recent session / handoff** — Recent Sessions block (newest substantive summaries)
5. **General sections** — Decisions, Ideas, Bugs, etc. (section heading + body)
6. **Task query extras** — only when `query` is set
7. **Log** — lowest priority; at most three preview lines plus an explicit omission marker

Reserved tiers (1–4) are allocated before Log volume can consume the budget.

When the budget is exhausted, omitted blocks are listed in a trailing `… briefing omissions:` line.

## Token estimation

```text
estimatedTokens = utf8ByteLength
```

Each UTF-8 byte consumes one budget unit. Unicode code points are never split.

## Validation errors

`tokenBudget` must be a finite **integer** in `1..64000`. Zero, negative, NaN, non-integer, and over-limit values return `isError: true` from MCP handlers. Invalid configured `briefing.maxTokens` values are clamped to 12288.

## Limitations

- Approximate token counts only; no model-specific tokenizer.
- Query extras use full-text search.
- Very small `tokenBudget` values may retain only header fragments plus omission markers.
- Entry-level `budget` truncation during `loadProject` can still occur before rendering; increase `budget` when drilling deep trees.

## Quality benchmark hook (#38)

Benchmark scenarios should call these tools with explicit `tokenBudget` and optional `query`, then measure rendered UTF-8 byte size and check expected strings (rules, urgent tasks, session handoff, query needles) against fixture gold labels.
