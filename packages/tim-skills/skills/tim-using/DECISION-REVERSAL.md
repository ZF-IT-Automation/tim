# Reversing a recorded decision

A decision recorded in TIM is replaced by a different choice. Both entries stay: the new one is
current, the old one ends and remains readable as history. `<P>` is the project label, `<old id>`
the id of the entry being replaced (from `tim_search` or the read of the `Decisions` section).

Only part of the old decision is replaced → first `tim_write` the part that still holds as its own
decision, then run the steps for the old entry. Unclear which case this is → ask the human first.

1. **Write the new decision.** Its body gives the new choice, the old choice as the alternative
   that lost, why it changed, and `Replaces <old id>`:
   ```
   tim_write({ where: "<P>/Decisions", title: "Cache search results in-process",
     content: "Per-worker LRU, TTL 5 min. Lost: Redis (extra service, 2 outages). Why: one worker now. Replaces <old id>.",
     tags: ["#cache", "#search"], metadata: { type: "decision" } })
   ```
   `duplicate_suspected` whose candidate is the old entry → repeat the same call with
   `force: true` added. The returned `id` is `<new id>`.
2. **End the old entry.** Its title and body stay as written; add the pointer and the end time:
   ```
   tim_update({ id: "<old id>", append: "Replaced 2026-12-21 by <new id>.",
     metadata: { temporal: { validUntil: "2026-12-21T15:04:00Z" } } })
   ```
   `validUntil` is the current time and needs a time zone (`Z` or `+01:00`). A time in the future
   keeps the old entry current until then.
3. **Check both sides.**
   - `tim_read({ id: "<old id>" })` shows `"temporal": { "state": "expired", … }`.
   - `tim_search({ query: "<one word that names the old choice>", root: "<P>", topK: 50 })`, here
     `"Redis"`, lists the new entry and no longer the old one.
4. **Follow through.** The other hits of that search mention the old choice; each shows the start
   of its body. Go through every task, bug and idea among them;
   `tim_read({ id: "<id>", include_body: true })` gives the full text and a bug's status, which
   the hit lacks. Still open and only makes sense under the old choice (here: a task to invalidate
   the Redis cache) → close it as "Change" in [SKILL.md](SKILL.md) shows. Still needed in changed
   form → `append` what changed. `Log` entries, other decisions and closed entries stay as written.

Done when both checks of step 3 hold and every task, bug and idea among the hits is closed,
updated, or independent of the old choice.

What later readers get: `tim_search` (by word or tag) returns only the new decision.
`tim_show({ what: "decisions" })`, the section read and the project brief still list the old
title; a read of it shows the expired state and the appended pointer.

Ended the wrong entry: `tim_update({ id: "<old id>", metadata: { temporal: { validUntil: "2999-01-01T00:00:00Z" } } })`
makes it current again. The field can be moved, not removed.
