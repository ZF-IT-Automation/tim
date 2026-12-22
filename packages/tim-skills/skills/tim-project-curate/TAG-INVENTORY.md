# Tag inventory

Find the tags of one project that name one subject twice and merge them: a tag lookup
(`tim_search({ tag })`, `with: "<tag>"` in `tim_show`) returns only the entries under the name
it was given. `<P>` is the project label. Write tags exactly as stored, with the `#`.

`tim_stats` and `tim_tag_rename` are outside the default tool list and have no CLI command. The
human enables them with `"mcp": { "tools": "all" }` in `~/.tim/config.json` or env
`TIM_MCP_TOOLS=all`, then reconnects the TIM MCP server. Steps 1 and 5 say what to do without them.

1. **List the tags.** `tim_stats({ root: "<P>", tags: true })` returns `tags.histogram` (every
   tag of the project with its count, most used first), `tags.distinct` and `tags.usedOnce`.
   Note both numbers for the report.
   Without it: take the tags from `tim_show({ what: "all", root: "<P>", limit: 100 })`, one line
   per entry with its tags after the title. That list is partial (100 entries at most, no
   session summaries); say so in the report.
2. **Group the names into families** that could mean one subject, and sort each family into one
   of three patterns:
   - Respelling or near-synonym: `#bugfix`, `#bugfixing`, `#bug-fixing`. Merge.
   - One subject at two widths: `#handoff` beside `#handoff-note`. Merge into what the entries
     mean, usually the narrower name.
   - Distinct subjects that share a head word: `#api-client`, `#api-server`. **Leave alone.**

   A tag used once is fine as long as it names a subject no other tag names. TIM itself sets
   `#curation`, `#decay`, `#duplicate`, `#entry`, `#schema`, `#section` and `#tim`: skip them;
   `distinct` and `usedOnce` still count them.
3. **Read before judging.** For each member of a family read two or three of its entries:
   `tim_search({ tag: "#syncing", root: "<P>" })` returns them with an excerpt. Always pass
   `root`: the same tag can mean something else in another project. The names alone do not
   separate the third pattern from the first two; merge only what the entries show to be one subject.
   A tag the human told you to leave out (it is on secret entries, step 1 of SKILL.md) is not
   searched: its family stays as it is and goes into the report as unchecked.
4. **Propose and wait.** Per family: each member with its count, the name that wins, and why.
   Also name the families you leave intact. Rename nothing before the human agrees: a merge
   changes how the project's history is found. Inside a project clean-up the proposal goes on
   that clean-up's one list.
5. **Rename**, once per retired name:
   ```
   tim_tag_rename({ oldTag: "#syncing", newTag: "#sync", project: "<P>" })
   ```
   It returns `updatedCount`. Always pass `project`: without it the tag is rewritten in every project.
   Without the tool: `tim_search({ tag: "#syncing", root: "<P>", topK: 100 })`, then for each hit
   `tim_update({ id: "<id>", tags: ["#sync", "#network"] })` with that hit's own tags, the retired
   name replaced by the winner and the winner listed once. `tags` replaces the whole list, so
   send every tag the entry keeps. Search again until it returns no hit.
6. **Log the merge** with the entry count from step 5:
   ```
   tim_write({ where: "<P>/Log", title: "<YYYY-MM-DD> Tag merge: syncing → sync",
     content: "Merged tag syncing into #sync (<count> entries). Same subject, respelling. Use #sync.",
     tags: ["#sync", "#tag-merge"] })
   ```
7. **Check.** `tim_search({ tag: "#syncing", root: "<P>" })` returns `"returned":0` for every
   retired name. With `tim_stats`, run step 1 again and note the new `distinct` and `usedOnce`.

Done when step 7 holds for every approved merge. Report the merges with their entry counts,
`distinct` and `usedOnce` before and after (or that the list was partial), and the families left
intact with the reason.
