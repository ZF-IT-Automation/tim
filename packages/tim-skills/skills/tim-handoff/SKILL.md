---
name: tim-handoff
description: Saves this session's state to TIM before its context is lost. Brings the project's open tasks up to date and writes the handoff note the next context starts from. Use when the user says "handoff", "Übergabe", "wrap up" or "ich mach gleich /clear", is about to start a fresh session or switch tools, or when the context is nearly full or about to be compacted ("compact?", "guter Zeitpunkt für compact?", "compact oder handoff + clear?").
---

# TIM handoff

Move what only this context knows into TIM, so a context with no memory of it can continue
without asking. `<P>` is the label of the project this session is bound to (like `P0042`): the
session-start text names it and every `tim_load_project` result starts with it.

- **The session ends** (fresh session, cleared context, tool switch): steps 1–5.
- **The session continues past a compaction or a nearly full context**: steps 1–4, then "Compaction".

## Steps

1. **Git state.** In each repo you changed: `git status --short --branch`, `git log --oneline -1`.
   Uncommitted and unpushed work stays as it is unless the user asks for a commit; the note names it.
2. **Tasks.** `tim_show({ what: "tasks", with: "open", root: "<P>" })` lists the open tasks; each
   line ends with the task id. Go through every line and record what this session changed. Use
   the status words below exactly: any other word is stored and leaves the task open. Unsure
   whether a task is finished: keep its status and name it in step 5.
   - finished: `tim_update({ id: ["<id>", "<id>"], metadata: { task: { status: "done" } } })`,
     all finished tasks in one call; dropped: the same with `"cancelled"`
   - started, unfinished: `tim_update({ id: "<id>", metadata: { task: { status: "in_progress" } },
     append: "<date> <what is done, what is left>" })`, one call per task
   - open work without a task: `tim_write({ where: "<P>/Tasks", title: "…", content: "<why, how to verify>" })`
3. **Lasting facts.** The note is one slot; the next note overwrites it. A decision or finding
   that must last gets its own entry first, e.g. `tim_write({ where: "<P>/Decisions", title: "…",
   content: "<choice, losing alternative, why>", metadata: { type: "decision" } })`, and the note
   cites its id. Did this session change what the project exposes (CLI flags, MCP tools, env vars, endpoints,
   files other tools read)? `tim project interfaces <P>` prints the Interfaces entry and the `tim_update` call
   that edits one fact in it. To rewrite it whole: `tim project interfaces <P> > /tmp/interfaces.md`, edit
   that file with your file tool, `tim project interfaces <P> --set-file /tmp/interfaces.md`.
4. **Handoff note.** Write it as "The note" below says, then save it from a shell:
   ```
   tim checkpoint --handoff-note "next: … | wip: … | done: …"
   ```
   - `Checkpoint saved · session <id> (from …) · project <P> · handoff note <n> chars · …`: saved.
     Another project in that line: `tim_load_project({ label: "<P>", sessionId: "<id>" })`, save again.
   - `No session id …` is normal outside Claude Code. Look your id up (a guessed id puts the note
     on another session): `tim_search({ query: "\"<a few consecutive words of an earlier user message in
     this conversation>\"", root: "<P>" })`, take the result that shows that message (`metadata.kind:
     "exchange"`), `tim_read({ id: "<its id>", includeChildren: false })`, read
     `metadata.sessionId`. Save again with `--session <that id>` added.
   - No such result for two different messages: this host logs no sessions, no note can be saved.
     Append its text to the task it continues (`tim_update` with `append`) and say so in step 5.
     No shell: hand the user the full `tim checkpoint --session <id> --handoff-note "…"` command.
5. **Report, then stop.** A few lines to the user: the task changes, that the note is saved, and
   what needs their decision before the context goes (uncommitted or unpushed work, tasks you
   could not classify). They can then start a fresh session (Claude Code: `/clear`; elsewhere a
   new session or chat). End the turn there.

## Compaction

The session continues, so step 5 changes:

- Asked "compact or fresh session?": answer in one line. The next step needs the same files, hypotheses
  or running jobs → compact. The work is finished, or the next task is elsewhere → handoff and a fresh session.
- You cannot start a compaction yourself. Tell the user the state is saved and give them this line
  for the compaction command where it takes instructions (Claude Code: `/compact <text>`), else
  as their first message afterwards:
  `After compaction: call tim_preview_briefing({ project: "<P>" }), read its "handoff:" line, call tim_read({ id: ["<each id it names>"], include_body: true }), continue with its next step.`
- Nobody asked and the context is nearly full: say in one line that the state is saved, then go on.

## The note

One line for a reader who knows nothing of this session: three `|`-separated parts, about 600
characters, terse fragments, exact hashes and paths. `tim_load_project` shows the next session
only the first 240 characters, so the order is fixed and the long entry ids go last:

- `next:` the next step, exact enough to start: file, command, task by title (the briefing lists
  open tasks with their ids). What waits on the user says so, and on whose word it was parked.
- `wip:` what is half-done and where it lives: branch, commit, uncommitted files, whether CI has seen it.
- `done:` only what `next` builds on, then the ids of entries to re-read (decision, spec).

Add where they exist: a decision and why the alternative lost, what was measured versus only
assumed, rollback paths for anything destructive. Before a compaction also: running background
jobs and how they report back, the user's decisions of this session. Leave out the recap of what
was discussed; TIM summarizes the session on its own.
