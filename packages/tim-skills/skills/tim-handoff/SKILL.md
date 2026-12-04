---
name: tim-handoff
description: Prep for /clear — save a handoff note via the tim CLI checkpoint, update the open tasks, then clear. Use before ending long sessions.
---

# TIM Handoff

Before `/clear`, leave a durable handoff so the next session starts better.

## Steps

1. **Git gate:** If you edited tracked files this session, ensure repos are clean (commit/stash) before handoff.
2. **Handoff note:** Write it as `done: … | wip: … | next: …` and save it with the CLI:
   ```
   tim checkpoint --handoff-note "done: … | wip: … | next: …"
   ```
   The CLI takes the session from the agent's environment (`TIM_SESSION_ID`, `CLAUDE_CODE_SESSION_ID`).
   Its last line says which got the note: `Checkpoint saved · session <id> (from …) · project <P> ·
   handoff note <n> chars`. Check that the project is the one you worked on. Without an id in the
   environment it refuses and names the last session started in this directory — a guess that may be
   another session's; pass `--session <id>` only when you know it is yours. Never take an id from a
   file or from "the newest session".
3. **Tasks:** Status and priority are a metadata patch: `tim_update({id, metadata:{task:{status:"done"}}})`,
   several tasks with one verdict in one call (`id: [ … ]`). Body text: `replace` / `append` (step 4).
4. **Interfaces:** If this session changed what the project exposes — CLI commands or flags, MCP
   tools, env vars, endpoints or ports, files other tools read — bring the project's Interfaces
   entry up to date. One fact → `tim_update({id, replace:[{old:"<exact passage>", new:"…"}]})`
   (fails, and writes nothing, unless `old` matches exactly once); a new topic → `append`. The id is on
   the first stderr line of `tim project interfaces`. A full rewrite: `tim project interfaces > f`,
   edit `f`, `tim project interfaces --set-file f` (creates the entry on first use). Done when the
   entry matches the code.
5. Tell the user to `/clear` when the checkpoint confirms.

## What must survive

The note is read by an agent with no memory of this session, so spend the words on what it cannot
reconstruct — not on a tidy summary:

- **Unpushed or uncommitted work**, by branch and commit, and whether CI has seen it.
- **A decision and why the alternative lost.** The next session will otherwise re-litigate it.
- **What is deliberately parked** and on whose word — mark anything waiting on the user, so the
  next agent does not "helpfully" start building it.
- **What was measured versus assumed.** A claim nobody verified must say so.
- **Backups and rollback paths** for anything destructive that was done.

Keep it dense, not long, in caveman style (terse fragments, ids/hashes exact): ≤ 600 characters, one line per `done`/`wip`/`next`. A new note replaces the old one; it is not a changelog. Do not duplicate the automatic checkpoint's summary of what was discussed —
that text is already rendered in the next briefing.
