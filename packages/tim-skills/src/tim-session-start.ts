export const TIM_SESSION_START_SKILL = {
  name: 'tim-session-start',
  description: 'TIM session lifecycle — start, bind project, log exchanges.',
  content: `# tim-session-start

## Session lifecycle
1. **Start** — the host hook does this. From a shell: \`tim hook session-start --session <id> [--project <label>] [--cwd <path>] [--harness <name>]\`.
   It returns the session node and binds the project when \`--project\` or a cwd \`.tim-project\` is present.
2. **Load brief** — \`tim_load_project({ label: "P0063", bind: true, sessionId })\`
   Loading another project re-binds the session there (follow the work); an unbound session binds on its first \`tim_write\`. Cross-project read without re-binding → \`bind: false\`. Related neighbours appear as one line each in the brief and in the start directive.
3. **End** — the harness session-end hook checkpoints automatically. To leave a note yourself, use
   the CLI: \`tim checkpoint --handoff-note "…"\`. It finds this session itself; its last line names
   the session and project that got the note.

## Warnings in the briefing and on reads
- \`Possibly out of date: … N commits in <repo> since\` (Interfaces, open tasks, open bugs) — the repo
  moved after the entry was last updated or verified. Check its claims against the code before
  relying on them: still true → \`tim_verify({id})\`; changed → \`tim_update\` with \`replace\`/\`append\`.
- \`· N commits since update\` on an in_progress task line — same meaning; its status text may be old.
- \`N stale open tasks … not listed\` — offer the user one bulk triage pass: list them with
  \`tim_show({what:"tasks", root, with:"stale,looks-done", limit:100})\`, let the user say which are
  done, obsolete or still valid, then one call per verdict (\`tim_update({id:[…], …})\`,
  \`tim_verify({id:[…]})\`). Do not close tasks on your own judgement.

## Hooks (automatic)
- SessionStart briefing may include delta + update line (no extra calls).
- The UserPromptSubmit hook injects retrieval context. Do not call it yourself.
- Installed Claude hooks log exchanges automatically — do not call internal logging tools.

## Writing
Entries, notes, handoffs: caveman style — terse fragments, no articles/filler/hedging; code, paths, ids, hashes, numbers exact.

## Inbox fallback (P0000)
If no project bound, response includes ACTION to \`tim_load_project\` a real project.
`,
};
