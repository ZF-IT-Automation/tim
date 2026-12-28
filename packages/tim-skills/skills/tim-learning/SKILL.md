---
name: tim-learning
description: Records a failure and its cause as a learning in TIM, marked and worded so that TIM's guards warn the next agent before it runs the same action. Use right after a command, deploy, migration or tool call failed or did damage for a reason that was not obvious and the cause is now known, when the human points at a repeated mistake ("lesson learned", "never do that again", "that keeps happening", "das darf nicht nochmal passieren", "das passiert immer wieder", "schreib das als Learning auf"), and when a "TIM guard" warning turned out wrong or outdated. A defect in the project's code belongs to tim-using, a fault in TIM itself to tim-feedback.
---

# TIM learning

A learning is one TIM entry that says: this action fails this way, do that instead. TIM's guards (the
guard tool of step 4, the reminder a hook adds to a user prompt, the check a hook runs before a risky
Bash command) search the learnings of all projects for the words of the coming action and show a hit as
`TIM guard (learning): <title> [<id>] — <body or a part of it>`. They search only entries that carry the
marker of step 3: the same text in a Log entry, a note or a bug is never found.

`<P>` is the label of the project this session is bound to, like `P0042`: the session-start text names
it, else it is `"project"` in the `.tim-project` file of the working directory.

## 1. Decide whether it is a learning

Write one when all three hold:
- the action will be run again, by you or another agent, and can still fail the same way
- it failed or did damage for a reason that neither the command nor its output names
- you know the cause, or at least what to do instead

A cause that needs a code fix is a bug as well: file it as the tim-using skill says and still write
the learning. Not a learning:
- a slip, or an error whose message names its own fix → record nothing
- a rule for every session (style, language, branch policy) → `<P>/Rules`, see the tim-using skill
- TIM itself failed or misled you → the tim-feedback skill

## 2. Look for the same learning

One failure, one entry. Search all projects with two words of the command as it is typed:
`tim_search({ query: "npm AND publish", type: "learning" })`. A result about this failure → add to it with
`tim_update({ id: "<id>", append: "2026-12-21 again: <what was different>" })`, then go to step 4.

## 3. Write it

```
tim_write({ where: "<P>/Usage", tags: ["#npm", "#release"], metadata: { type: "learning" },
  title: "npm publish without npm run build ships an empty dist",
  content: "Run `npm run build` before `npm publish`, then check that `npm pack --dry-run` lists dist/.\n" +
    "Seen 2026-12-21: 1.4.0 from a fresh clone had no dist/, installs failed with `Cannot find module dist/index.js`.\n" +
    "Cause: dist/ is gitignored and no prepublishOnly script builds it. Holds for: this repo." })
```

- **Marker:** `metadata: { type: "learning" }`. The guards read an entry only when its `metadata.type`
  or `metadata.kind` is `error`, `learning` or `lesson`, or it has the tag `#error`, `#learning` or
  `#lesson`. `type: "learning"` is also what `tim_show({ what: "learnings" })` lists.
- **Title:** the command as typed (`npm publish`, `git push --force`, `systemctl restart`), then the
  symptom. A guard takes the words of the coming command that have three or more characters and needs
  two of them in the entry as whole words: `publishing` does not match `publish`, `pnpm` does not match
  `npm`. Another command that hits the same failure (`pnpm publish`) → write it into the body word for word.
- **Body:** the check before a Bash command shows its first 120 characters, so the first sentence says
  what to do instead. Then what happened (date, exact error text), the cause, and where it holds.
- **Scope:** the guards show a learning in every project. True in any repo → add the tag `#universal`,
  which ranks it higher elsewhere. True only here → the body says so.
- **Where:** `<P>/Usage`; the project brief then lists the title there. `section not found` → `<P>/Log`.
- `duplicate_suspected` → `tim_read({ id: "<candidate id>", include_body: true })`. A learning about
  this failure → append to it as in step 2. Anything else (a bug, a Log entry) → send the write again
  with `force: true` added and name the candidate's id in the body.

## 4. Check that the guards find it

Run the search of step 2 with two words the next agent's command will contain. `results` must hold your
entry's `id`: the marker is set and both words match. With `tim_guard` in your tool list, run the guards'
own lookup instead: `tim_guard({ action: "npm publish --access public", project: "<P>" })` must answer
`"status": "warnings"` with your `id` under `matches`. It is outside the default tool list: the human sets
`"mcp": { "tools": "all" }` in `~/.tim/config.json` or env `TIM_MCP_TOOLS=all`, then reconnects the TIM MCP server.

Not found → repair, then check again: `tim_update({ id: "<id>", metadata: { type: "learning" } })` sets
a missing marker, `tim_update({ id: "<id>", title: "<command> <symptom>" })` fixes the words.

Done when the check returns your `id`. Tell the human in one line what was recorded (title and id),
then return to the task. Ask the human only when the project label is unknown.

## A guard warning is wrong or outdated

`tim_read({ id: "<id in the warning>", include_body: true })`, then correct that entry. Imprecise →
`tim_update({ id: "<id>", title: "…" })` or `replace: [{ old: "…", new: "…" }]`, then step 4. No longer
true → `tim_update({ id: "<id>", irrelevant: true })` hides it from the guards; `irrelevant: false` restores it.
