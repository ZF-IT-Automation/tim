---
name: tim-project-curate
description: Cleans up the structure of one TIM project. Finds entries filed in the wrong section or loose under the project root, missing, duplicate or empty sections, empty stub entries and tags that name one subject twice, then repairs them by moving, retyping, deleting and merging. Deletes and merges wait for the human's go-ahead. Use when the user asks to clean up, tidy or curate a project or its tags ("räum P0063 auf", "Projekt aufräumen", "Tags aufräumen", "clean up the project", "too many tags", "same topic under two tags"), when a write fails with `ambiguous section`, or when `tim doctor` reports missing, mistitled or unexpected custom sections. Where a single new entry belongs is covered by tim-using, sync or connection failures by tim-troubleshoot.
---

# TIM project curate

Bring one project to its target layout: every deviation ends up fixed or named in the report.
`<P>` is the project label, like `P0042`: the human names it, else it is `"project"` in the
`.tim-project` file of the working directory. One project per run. The Inbox `P0000` and the
human profile `H0000` have their own layout: leave them as they are. Every step uses the default
TIM tools or the `tim` CLI in a shell. Only the tag inventory can use two more tools; its file
says how to get them and what to do without them.

## 1. Check the shell and back up

```
tim doctor --project <P>
tim snapshot
tim secret list
```

From doctor keep the `DB:` path, the number after `Orphan entries:` and the line under
`Project schema:`. `tim_doctor({})` must print the same DB path in its first line. Another path,
or no shell with `tim` → stop and tell the human. `tim snapshot` prints `snapshot: <file>`: the
state before your changes, which the human can bring back with `tim restore`. `tim secret list`
prints rows, not `No secret entries.` → step 2 and the tag inventory would read those entries' text: show
the human the rows, ask which sections and tags hold them, leave those out and report them as unchecked.

## 2. Survey

1. `tim_load_project({ label: "<P>", bind: false, depth: 1 })`. Its block `── Sections (N) ──`
   lists the children of the project root as `Title — tim_read("<id>")`; Sessions, Commits and
   often Overview are left out. The footer must say `truncated: false`, else add `budget: 1000`.
2. `tim_read({ id: ["<id>", "<id>"] })` with the listed ids, up to 50 per call, plus
   `tim_read({ project: "<P>", section: "Overview" })`. Each section comes back with `metadata`,
   `summary`, `tags` and `children` (its entries, same fields). Too large → fewer ids per call.
3. Read [TARGET-STATE.md](TARGET-STATE.md) and hold the survey against every rule in it. Write
   one finding per deviation: rule, `id`, title, fix from step 3 or 5. None → say so and stop.

## 3. Fix what loses nothing

- **Schema line says `missing` or `mistitled`:** `tim doctor --repair-schema --project <P>` adds and
  retitles canonical sections and prints `✓ <P>: added …`. Keep `--project`: without it every project is repaired.
- **Entry in the wrong section, or loose under the root:** move it, then give it the markers
  of its new section (rule C3 in TARGET-STATE.md). A decision found under Tasks:
  ```
  tim_move_entry({ id: "<entry id>", newParentId: "<id of the Decisions section>" })
  tim_update({ id: "<entry id>", metadata: { type: "decision", task: null } })
  ```
  The move alone leaves it listed as an open task. `newParentId` is the section's `id`; a title
  or label fails with `Parent not found`. Not sure what an entry is → list it in step 4.

## 4. Ask before deleting or merging

The survey shows two tag names for one subject (`#sync` and `#syncing`), or the human asked for
the tags → do steps 1 to 3 of [TAG-INVENTORY.md](TAG-INVENTORY.md) now. Then show the human one
list: every delete and every merge of sections, entries and tags, each with `id` or tag name,
title and what will happen to it. Wait for the answer. A delete or merge the human already
ordered in the request ("delete the empty Scratchpad section") is approved.

## 5. Delete and merge what was approved

- **Duplicate section:** keep the one whose `metadata` has `label`, else the one with the older `createdAt`.
  `tim_move_entry` each child of the other into it, then `tim_delete({ id: "<id of the emptied section>" })`.
- **Empty custom section, stub entry:** `tim_delete({ id: "<id>" })`.
- **Two entries on the same thing:** `tim_read({ id: ["<a>", "<b>"], include_body: true })`, add
  what only the newer one says to the older one with `tim_update({ id: "<older>", append: "…" })`,
  then `tim_delete({ id: "<newer>" })`.
- **Tag merge:** steps 5 to 7 of TAG-INVENTORY.md.

`tim_delete({ id })` hides an entry and `tim_update({ id: "<id>", irrelevant: false })` brings it
back. Leave `hard` unset: a hard delete is final and cuts off every entry below the deleted one.

## 6. Verify and report

Rerun `tim doctor --project <P>` and the `tim_load_project` call. Done when the schema line reads
`✓ complete` (followed by `custom (kept): …` only for sections kept on purpose), `Orphan entries:`
is the number from step 1, and every finding is fixed or listed as left. Report what changed
with ids, what was left and why, the rules you could not check, and the snapshot file.
