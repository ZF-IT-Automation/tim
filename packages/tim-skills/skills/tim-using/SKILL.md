---
name: tim-using
description: Gives the everyday rules for TIM project memory - which section an entry belongs to, how to write it so later sessions can use it, how to look up what is already recorded, and how to change an entry. Use when saving a decision, bug, task, idea or finished work ("save this to TIM", "notier das", "halt das fest", "file a bug", "leg einen Task an"), when a question may already be answered in TIM and should be searched before asking the human ("what did we decide about …", "haben wir das schon entschieden?"), when a task or bug changes status, and when a recorded decision is changed or reversed ("doch anders", "wir machen das jetzt so"). Lessons from failures belong to tim-learning, the history of earlier sessions to tim-continue.
---

# Using TIM

`<P>` is the project label, like `P0042`: the session-start text names it (`bound to TIM project …`),
else it is `"project"` in the `.tim-project` file of the working directory; neither → ask the human
(a new project: the tim-new-project skill). It also lists titles of rules, decisions, learnings and bugs: get the text
with `tim_search` before you act on one (global rules: without `root`; an excerpt ending in `…` is cut: `tim_read({ id: "<id>", include_body: true })`). `tim_load_project({ label: "<P>" })` binds the session and returns the full brief;
call it when the start text says ACTION or is missing, or to continue earlier work. Write each decision, bug, task and finished piece of work when it happens; nothing else saves it.

## Save

| You have | `where` | `metadata` |
|---|---|---|
| a decision | `<P>/Decisions` | `{ type: "decision" }` |
| a bug you will not fix now | `<P>/Bugs` | `{ bug: { status: "open", severity: "medium" } }` (low, medium, high, critical) |
| work for later | `<P>/Tasks` | `{ task: { status: "todo", priority: "medium" } }` (high, medium, low) |
| an idea nobody committed to | `<P>/Ideas` | none |
| a finished piece of work | `<P>/Log` | none; one entry per piece, title starts with the date |
| a standing rule, a how-to, a fact about the code | `<P>/Rules`, `<P>/Usage`, `<P>/Codebase` | none |
| a lesson from a failure or correction | use the tim-learning skill | |

```
tim_write({ where: "<P>/Decisions", title: "Cache search results in Redis",
  content: "Redis, TTL 5 min. Lost: in-process LRU (not shared by workers). Why: 3 workers, one cache.",
  tags: ["#cache", "#search"], metadata: { type: "decision" } })
```

- Always pass `where`: without it the entry lands outside every project. A wrong section name
  fails and lists the project's sections; a subsection of one takes `parentId` instead of `where`.
- Title: the subject in a few words. Status, priority and severity stay in `metadata`; lists print them.
- Body: conclusion first, since lists and search show only its start. A decision gives the choice,
  the alternative that lost, and why. Use the language of the project's entries.
- `tags`: two or more topic tags, reusing those on related entries; fewer are padded with `#entry` and `#tim`.
- Result: the new `id`. `duplicate_suspected` names a similar entry: the same thing → change that one;
  a different thing, or a decision your entry reverses → repeat the call with `force: true`. Another error →
  nothing was saved: retry, then tell the human it is unsaved; a note in a repo file is invisible to later sessions.

## Change

Pass one of these to `tim_update({ id: "<id>", … })`:
- follow-up: `append: "2026-12-21 build 117 live"`; one wrong passage: `replace: [{ old: "TTL 5 min", new: "TTL 10 min" }]`
- whole body: `content`, only after `tim_read({ id: "<id>", include_body: true })` (a plain read returns a summary)
- task started, finished or dropped, the moment it happens: `metadata: { task: { status: "in_progress" } }`,
  `"done"`, `"cancelled"`; any other word is stored and leaves the task open
- bug fixed: `metadata: { bug: { status: "fixed", commit: "<sha>", severity: "medium" } }`. `bug` is
  replaced whole, so resend `severity`. Closed without a fix: `"documented"`, `"wontfix"` or `"duplicate"`, no `commit`
- entry no longer applies: `irrelevant: true` hides it from every search, list and read; `irrelevant: false` restores it

## Look up before asking the human

- by id: `tim_read({ id: "<id>", include_body: true })`; a whole section: `tim_read({ project: "<P>", section: "Decisions" })`
- open tasks: `tim_show({ what: "tasks", root: "<P>", with: "open" })`; open bugs, ideas: `what: "bugs"`, `what: "ideas"`
- a subject, by words or by tag: `tim_search({ query: "cache stale TTL", root: "<P>" })`, `tim_search({ tag: "#cache", root: "<P>" })`
- recorded failures before a risky step (deploy, migration, bulk delete): `tim_show({ what: "learnings",
  root: "all", with: "<word for the step>" })`, then `what: "errors"`; an empty list means nothing recorded, not safe
- what earlier sessions did on a subject: the tim-continue skill

`tim_search` takes any word and ranks entries matching more and rarer words first, recorded chat turns last: put 8-16 words into one query, the
terms the entry would use, synonyms, English and the human's language. Words match whole; `cach*` covers `cache` and
`caching`. To narrow: `"exact phrase"`, `word1 AND word2`, `title:word`, `tags:word`. Late hits may share one word only:
judge them by their text. Without `root` it covers all projects. No fitting hit → other words once, then the section read.
Still nothing → ask the human and say what you searched.

`tim_remember({ query: "…" })` is listed only after the human sets `"mcp": { "tools": "all" }` in `~/.tim/config.json`
or env `TIM_MCP_TOOLS=all` and reconnects the TIM MCP server. It runs the word search over all projects
and has a model rank the hits by meaning, for one model call. Unranked when `fallback_used` in the result is not `"none"`.

## A recorded decision changes

- A detail changes, the choice stands → `replace` on the entry; it stays the one current decision.
- Void, nothing takes its place → `tim_update({ id: "<id>", irrelevant: true })`.
- Reversed, another choice now holds → a new entry names the old one and the old one ends but
  stays readable. Follow [DECISION-REVERSAL.md](DECISION-REVERSAL.md) step by step.

Done when the call returned an `id` (write) or `updated` (change). Ask the human when the lookups
found nothing, when two current entries contradict each other, or when the project label is unknown.
