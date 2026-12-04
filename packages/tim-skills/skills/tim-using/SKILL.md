---
name: tim-using
description: When to write, read, or search TIM — one example each.
---

# tim-using

| Goal | Tool | Example |
|------|------|---------|
| Save new fact/task/idea | `tim_write` | `tim_write({ where: "P0063/Ideas", title: "Cache layer", content: "...", tags: ["#tim"] })` |
| Known label/id, need body | `tim_read` | `tim_read({ id: "P0063" })` or `tim_read({ id: "L0042", depth: 2 })` |
| Keyword lookup | `tim_search` | `tim_search({ query: "sqlite WAL", topK: 10 })` |
| Change one passage | `tim_update` | `tim_update({ id, replace: [{ old: "deploy f1c7884", new: "deploy f47e8ee0" }] })` |
| Follow-up to an entry | `tim_update` | `tim_update({ id, append: "14:02 build 117 live" })` |
| Still true, unchanged | `tim_verify` | `tim_verify({ id: ["…", "…"] })` |

Rules:
- `tim_write` = create only. Edit → `tim_update`: `replace` a passage (exactly one match, else nothing
  is written), `append` text, or `content` for the whole body (tim_read first).
- A follow-up to an entry you wrote earlier (same topic, same day) → `append` to it, not a new entry
  with the context restated.
- One verdict for many tasks (done, obsolete) → one `tim_update` with `id: [ … ]` and the metadata patch.
- `duplicate_suspected` → read candidate, extend via `tim_update`, don't `force:true` blindly.
- Topic tags only (#tim). Status/priority → `metadata.task`.

## Writing so the session-start brief stays useful

Every entry you write is read later as a one-line preview by an agent that knows nothing else.
The brief can only be as good as these entries.

- **Title** ≤ 80 chars, names the subject. Status/severity go in `metadata.task`/metadata, never in the title — the renderer prints them.
- **Caveman style.** Agents read TIM, people rarely: terse fragments, every word carries information. Drop articles, filler, hedging, restated context; use → = + /. Code, paths, ids, hashes, numbers exact.
- **First body line is the conclusion.** Previews show ~500 chars; reasoning comes after.
- **One language per project** — the language of its Overview. Don't switch mid-project.
- **Put it in an existing section** (`where: "P0063/Bugs"`, `/Decisions`, `/Log`, `/Ideas`). Never create new direct children of the project root.
- **Decisions** = the choice + the alternative that lost + why. **Log** = one dated entry per finished piece of work, not per step.
- **Keep state where it lives.** Finishing a task → set its status now. The Overview's `State` line changes → update it now.
- **A failed write is not done.** If a TIM call fails (e.g. `Transport closed`), retry, or tell the user it is unsaved. Do not park memory in repo files like `HANDOFF.md` — the next brief cannot see them.
