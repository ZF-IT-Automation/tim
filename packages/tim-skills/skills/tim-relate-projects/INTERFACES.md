# Writing a project's Interfaces entry

The entry tells agents in other projects what this project offers, so they can use it without
reading its code. It describes the present state: on the day it is saved, every line is true of
the repo. Below, `P0001 api-server` is the project the entry is for and `P0002 web-app` the
project it was linked to.

1. **Who collects.** The project your session works in: you, with steps 2–4. Any other project
   is surveyed from inside its own directory, where its rules and briefing load: start a
   read-only worker there as the tim-cross-project skill describes, with steps 2 and 3 copied
   into its prompt. The worker reports the finished text; you save it with step 4.
   You cannot start a worker → record the gap in that project and return to step 5 of the skill:
   ```
   tim_write({ where: "P0001/Tasks", title: "Write the Interfaces entry",
     content: "Linked to P0002 web-app, Interfaces entry missing or out of date. Collect it from the repo, save with: tim project interfaces P0001 --set-file <file>",
     tags: ["#interfaces", "#web-app"], metadata: { task: { status: "todo", priority: "medium" } } })
   ```
2. **Collect from the repo.** Read the README, the `--help` output of its commands, the route
   table, the places where the code reads env vars, the files it writes for other tools. A fact
   you only remember is checked in the repo before it goes in.
3. **Shape.** First line: directory, date, commit (`git -C <dir> log --oneline -1`; no git
   repository → directory and date). Then one heading per kind of interface the project has
   (CLI, MCP tools, HTTP API, Env, Files), one line per item saying what it does. Last heading:
   `Touchpoints with <other project>`, what the two use of each other and where in the code.
   ```
   Repo: /home/me/code/api-server · 2026-12-21 · commit 3f2a9c1

   HTTP API
   - `GET /orders/<id>` returns one order as JSON
   - `POST /orders` creates an order, needs `Authorization: Bearer <token>`

   Env
   - `API_PORT` port to listen on (default 8080)

   Touchpoints with web-app
   - web-app calls both endpoints from its `src/api.ts`; a changed response shape breaks it
   ```
4. **Save.** Put the text into a file outside the repo with your file-writing tool. A shell
   heredoc has to be quoted (`<<'EOF'`), or the shell expands the backticks and `$`.
   ```
   tim project interfaces 'P0001' --set-file /tmp/interfaces-P0001.md
   ```
   `Interfaces set for P0001 api-server: <id> (<n> chars)` → saved. The file replaced the whole
   entry and can be deleted.
