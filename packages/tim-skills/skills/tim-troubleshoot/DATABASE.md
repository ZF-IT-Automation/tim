# Which database does TIM open?

All TIM memory is one SQLite file. Each part of TIM picks its file by itself, and a path that has no file
yet gets a new, empty database without a message. Memory that "is gone" is almost always in another file
than the one a part of TIM opens.

- CLI and hooks: env `TIM_DB_PATH`, else `"dbPath"` in `~/.tim/config.json`, else `~/.tim/tim.db`.
- The MCP server of a host: `TIM_DB_PATH` in the `tim` entry of that host's MCP config. `tim setup-agent`
  and `tim init` write the CLI's path there.

1. **Collect the paths.**
   - the server of this session: the first line of `tim_doctor({})`, `TIM Doctor — <path>`
   - CLI and hooks: `DB: <path>` in `tim doctor`
   - the hosts' servers: `Harness DB paths:` in `tim doctor` says `✓ N config(s) point at this DB`, or has one
     line `✗ <config file> → <path>` per host config that names another file. No such section → no host
     config names a database.
2. **Judge the database in use.** It is not the one with the memory when one of these holds:
   - `Entries:` is far below what the project had. A new database has 0, one new project alone makes 25.
   - `Bindings:` says `(none)`, or lacks the project of this directory.
   - `tim doctor` prints `schema moved 0 → <N> at <date>` and the project is older than that date: the
     file was created then.
   - `tim_load_project({ label: "<P>", bind: false })` answers `Project not found: <P>`, or shows a brief
     headed with another project's name. `<P>` is the value of `"project"` in the directory's `.tim-project`.

   None holds and all paths of step 1 are the same → the database is right: back to step 3 of SKILL.md.
   An entry that a search misses is then a matter of search words (the tim-using skill);
   `tim_read({ project: "<P>", section: "Decisions" })` lists a section without matching any word.
3. **Find the file that holds the memory.** Candidates: every path from step 1, `~/.tim/tim.db`, the value
   of `"dbPath"` in `~/.tim/config.json`, the output of `echo "$TIM_DB_PATH"`, and the snapshots that
   `tim restore --list` prints (it only lists). `ls -la <path>` on each gives size and date. For each file
   that exists, `TIM_DB_PATH="<path>" tim stats` prints `"totalEntries"` and `"newestEntry"` (when its
   newest entry was created) and changes no entry; given a path without a file it creates an empty
   database there. `Fatal: Schema is at v<N> …` from it → an older TIM wrote that file: report the line
   and leave the file unmigrated. No candidate with entries → the memory is on another machine or lost.
4. **Fix or report.**
   - The CLI's database (the `DB:` line) holds the memory and a host opens another file (a `✗` line, or
     the first line of `tim_doctor` differs) → `tim setup-agent --host <host>` for `claude`, `codex` or
     `cursor`, `tim init` for OpenCode and Gemini CLI. `tim doctor` then says
     `✓ N config(s) point at this DB`. The human restarts that host.
   - The CLI's database is the empty or foreign one → stop. Which file is the memory is the human's
     decision. Report: the path TIM opens with its `Entries:` count and creation date, every candidate with
     size, date, `totalEntries` and `newestEntry`, and what leads TIM to the wrong file (`TIM_DB_PATH` in
     the environment, `dbPath`, or neither, in which case the default path holds a new file). Their options:
     - point TIM at the right file: `"dbPath": "<path>"` in `~/.tim/config.json`, or remove the stray
       `TIM_DB_PATH`; then `tim setup-agent --host <host>` for each host and a restart
     - bring a snapshot back with `tim restore --from <snapshot path> --db <path of the DB: line>`: it
       replaces that database and stops every running TIM server on the machine, so the human runs it
5. **Until the database is right**, leave every database file where it is: no copy, move, rename, merge or
   delete. Leave `.tim-project` alone as well: the `ACTION:` line of the stale-marker warning
   (`tim bind-project`, remove the file) fits only a stale marker, and here the marker is right and the
   database is wrong. Write no entry and create no project "again"; that splits the memory over two files.

Done after a fix: `tim_load_project({ label: "<P>", bind: false })` shows `<P> — <the project's name>` and
a search returns an entry you know. Done after a report: the human has it. Wait for their decision, and
run these two checks once they have acted.

The database is right (other projects and their entries are there) and the stale-marker warning stays →
the marker itself is stale, e.g. a repository cloned with someone else's `.tim-project`. The human names
the project and removes the file; then `tim bind-project --label <P> --cwd "<dir>"` writes the new marker.
