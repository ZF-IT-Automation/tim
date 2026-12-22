---
name: tim-relate-projects
description: Links two TIM projects that belong together and completes both sides with a description and a current Interfaces entry, so that each project's briefing lists the other and topic recall covers both. Also lists or removes such links. Use when the user says "link these projects", "relate A and B", "these two repos belong together", "verknüpfe die Projekte", "die beiden gehören zusammen", or asks which projects are related. A single task that touches another project needs no link and belongs to tim-cross-project.
---

# Relate two TIM projects

A link joins two projects in both directions until someone removes it. In each of the two, the
session-start text and `tim_load_project` then list the other under `── Related projects ──`,
`tim_resume_topic` also returns the other's sessions on a topic, and `tim_preview_briefing` adds
what the other did since this project's last session (`## Meanwhile in related projects`).

Link projects whose work keeps crossing, such as an API and its client. One task in another
project needs no link: use the tim-cross-project skill. The link is made by the `tim` CLI in a
shell. No shell, or `tim: command not found` → give the human the command of step 1 with both
names filled in, and stop.

## Steps

1. **Link.** Name each project by label (`P0001`) or name; case, `-`, `_` and spaces do not
   matter, and a part of a name matches too.
   ```
   tim project relate 'api-server' 'web-app'
   ```
   - `Related P0001 api-server ↔ P0002 web-app` or `Already related: …` → check that the line
     names the two projects the human means, and use its two labels in every later call.
     `Related` with a wrong project → `tim project unrelate` with the same two names, then
     link by label.
   - `No project matches "…"` or `"…" matches several projects` → nothing was linked. Take the
     label from the list printed under the message and run again. The project the human means
     is not in that list → ask.
2. **Look at both.** `tim_read({ id: "P0001", includeChildren: false })`, then the same for the
   other label. Note `metadata.path`, the project's directory, and whether
   `metadata.description` exists. No `path` → the project has no directory: its description
   comes from the human, and step 4 does not apply to it.
3. **Description.** `describe` replaces the description, so run it only for a project without
   one: one to three sentences on what the project is, from the README in its directory or the
   human's words (single-quoted: no apostrophes):
   ```
   tim project describe 'P0002' 'Browser client for the shop, catalog and checkout. All data comes from api-server.'
   ```
   The reply `Description set for P0002 web-app` names the project that got the text.
   `No project matches "…"` → nothing was set: correct the label. Another project there → the
   text went to that one (a first argument that is not `P` plus four digits counts as text for
   the working directory's project): run `describe` again for both.
4. **Interfaces.** The Interfaces entry is one entry per project that says what it offers to
   others. `tim project interfaces 'P0001'` prints it; run it for both labels.
   - `No interfaces recorded for …` → write it. Follow [INTERFACES.md](INTERFACES.md): who
     collects the facts, the shape of the text, the command that saves it.
   - A first line `<id> · P0001 api-server · …` and then the text, for the project your session
     works in → compare the text with the repo as it is now. Every command, endpoint, env var
     and file it names exists and nothing the project offers is missing →
     `tim_verify({ id: "<id>" })`. Anything else → write it again with INTERFACES.md.
   - The same output for the other project → keep it; step 5's `⚠` is its only staleness check.
5. **Check.** `tim_load_project({ label: "P0001", bind: false })`, then the same for the other
   label; `bind: false` leaves the session on its own project. Each result shows:
   - `── Related projects ──` and under it the other project with its description:
     `P0002 — web-app · <description> · tim_load_project({ label: "P0002", bind: false })`
   - above that block `Interfaces: tim_read("<id>") — what this project exposes; …`. With
     `⚠ Possibly out of date: … <n> commits in <dir> since …` after the dash → TIM counted
     commits in that directory since the entry was last saved or verified; it does not read the
     text. Write the entry again with INTERFACES.md. No `Interfaces:` line, or a `⚠` that stays,
     is right only for a project without a directory or with its Interfaces recorded as a task.
6. **Report, then stop.** Tell the human both labels and names, that each project's briefing
   now lists the other, and what is left open: an Interfaces entry recorded as a task, a
   description you had to guess.

## When CLI and MCP tools disagree

Signs: step 1 does not know a project that `tim_load_project` finds, step 2 finds no entry or
another name for a label, step 5 shows no `── Related projects ──` although step 1 printed
`Related …`. The CLI then uses another database than the MCP tools. The first line of
`tim_doctor({})` is `TIM Doctor — <db path>`. Run steps 1, 3 and 4 again with
`TIM_DB_PATH='<db path>'` in front of every `tim` command.

## List or remove links

- `tim project related 'P0001'` prints one line per linked project, or `No related projects for …`.
- `tim project unrelate 'P0001' 'P0002'` prints `Unrelated P0001 api-server ↔ P0002 web-app`.
  Descriptions and Interfaces entries stay as they are.
