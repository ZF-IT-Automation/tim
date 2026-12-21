---
name: tim-cross-project
description: Handles a task that needs a change or research in another TIM project than the one this session is bound to (its code, CLI, API, MCP tools, files or env). Reads the other project's memory and Interfaces entry without re-binding the session, hands the work on its files to a worker started in that project's directory, and records the result there. Use when the task or the user says "that has to change in the other repo", "the API project needs a new field", "what does <other project> expose", "das muss im anderen Repo geändert werden", "schau im Backend-Projekt nach", or when the Related projects block of a briefing points here. Linking two projects for good belongs to tim-relate-projects.
---

# Work that needs another TIM project

A session belongs to the project its directory is bound to. Work in another project splits in two:

- **This session** reads the other project's TIM memory and records the result.
- **A worker started in the other project's directory** reads and edits the files there, under
  that repository's own instructions and tests. This session never opens those files.

Example: a session bound to `P0001 web-app` needs a new API field from `P0002 api-server`.

## Steps

1. **Read the other project from here.**
   ```
   tim_load_project({ label: "P0002", bind: false })
   ```
   `bind: false` keeps the session on its own project; without it the session moves to
   `P0002`. A project name works as `label` too. `Project not found: …` → ask the human.
   The result has a line `Interfaces: tim_read("<id>") — …`. That entry says what the project
   offers to others (commands, endpoints, env vars, files). Read it in full:
   `tim_read({ id: "<id>", include_body: true })`. No `content` in the reply → parameter misspelt.
   - `⚠` in the line → the entry may be behind the code: tell the worker to check it.
   - No `Interfaces:` line → no entry yet: the worker reports what the project offers.
   - Earlier work on the subject: `tim_search({ query: "orders currency", root: "P0002" })`.
   - The memory already answers the need → use it and stop. No worker.
2. **Find its directory**: `metadata.path` in `tim_read({ id: "P0002", includeChildren: false })`.
   No `path`, or no such directory on this machine → ask the human where the repository is.
3. **Write the worker's prompt.** The worker knows nothing of this session. The prompt carries
   directory, goal, the Interfaces lines the change touches (copied), shape wanted, rules, done:
   ```
   Work only in /home/me/code/api-server. Read its AGENTS.md, CLAUDE.md or README.md first.
   Goal: GET /orders/<id> also returns `currency` (ISO 4217). web-app needs it to format totals.
   Today, from the project's Interfaces entry:
   - `GET /orders/<id>` returns one order as JSON: `{ id, status, total }` (total in cents)
   Wanted: `{ id, status, total, currency }`, existing fields unchanged.
   Rules: commit on a new branch, do not merge or push. Uncommitted changes in tracked files
   that are not yours → stop and report. TIM: write nothing, I record the result, and load the
   project only as tim_load_project({ label: "P0002", bind: false }), which leaves my session alone.
   Done: tests pass. Report branch, commit, test result and the Interfaces lines as they now read.
   ```
   Research only → the rules start `Rules: change no file.`, the TIM sentence stays, and `Done`
   asks for the facts found, each with file and line.
4. **Start the worker in that directory** with what the host has for a second agent that takes
   a working directory: a subagent, a background agent, another CLI session. Wait for its report.
   - The worker stops over someone else's uncommitted work → start it again in a copy, with
     `<copy>` as its directory: `git -C <directory> worktree add <copy> -b <branch>`, then copy
     the untracked `<directory>/.tim-project` into `<copy>`, which binds its session to `P0002`.
   - The host has no such agent → file the prompt as a task in the other project, tell the
     human to open a session in that directory (its briefing shows the task), and stop:
     ```
     tim_write({ where: "P0002/Tasks", title: "Add currency to GET /orders/<id>",
       content: "<the prompt>", tags: ["#api", "#orders"],
       metadata: { task: { status: "todo", priority: "medium" } } })
     ```
5. **Record the report in the other project.** Whether and how the branch is merged is the
   human's decision: give them branch, commit and test result, and ask. Failing tests, or a
   change that breaks other users of the interface → say so first; record what they decide.
   - Merged → the Interfaces entry gets the new fact, and the date and commit in its first line
     become today's date and the new commit; the Log gets one entry:
     ```
     tim_update({ id: "<id>", replace: [
       { old: "`{ id, status, total }`", new: "`{ id, status, total, currency }`" },
       { old: "2026-11-30 · commit 7e5f7a3", new: "2026-12-21 · commit 3f2a9c1" }] })
     tim_write({ where: "P0002/Log", title: "2026-12-21 GET /orders/<id> returns currency",
       content: "For P0001 web-app. Commit 3f2a9c1.", tags: ["#api", "#orders"] })
     ```
     `append: "<text>"` in place of `replace` adds text at the entry's end. No entry existed →
     in a shell, `tim project interfaces 'P0002' --set-file <file>`, the reported text in `<file>`.
   - Not merged → a task as in step 4, titled `Merge branch <branch>`, with the reported
     Interfaces lines in its content. The Interfaces entry stays as it is until the merge.
   - Research only → `tim_update` the Interfaces entry where the report corrects it.
6. **Go on in the own project** once the other project has the new interface.

Done: the other project's memory states the new fact or holds the task for it, the human knows
the branch and commit, and the session is still bound to its own project.
